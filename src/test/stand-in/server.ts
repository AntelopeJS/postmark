import { randomUUID } from "node:crypto";
import type { AddressInfo, Server as NetServer, Socket } from "node:net";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import {
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
} from "node:http";

import type { Verdict } from "../../implementations/email/client";
import { SERVER, type WireMessage, judge } from "./rules";

export interface Received {
  path: string;
  headers: IncomingHttpHeaders;
  messages: WireMessage[];
  connection: number;
}

/**
 * A way for the API to fail. `drop` accepts the messages, then closes the connection without an answer.
 * `hang` accepts them and never answers.
 */
export type Fault =
  | { kind: "answer"; status: number; body: string }
  | { kind: "drop" }
  | { kind: "hang" };

const OVERVIEW = "https://postmarkapp.com/developer/api/overview";

export const DOCUMENTED_FAULTS = {
  rateLimited: {
    source: `${OVERVIEW}#response-codes`,
    fault: { kind: "answer", status: 429, body: "" },
  },
  maintenance: {
    source: `${OVERVIEW}#error-codes`,
    fault: {
      kind: "answer",
      status: 503,
      body: '{"ErrorCode":100,"Message":"The Postmark API is offline for maintenance."}',
    },
  },
  serverError: {
    source: `${OVERVIEW}#response-codes`,
    fault: {
      kind: "answer",
      status: 500,
      body: '{"ErrorCode":101,"Message":"You encountered an error that should not have occurred."}',
    },
  },
} satisfies Record<string, { source: string; fault: Fault }>;

/** Request limits: https://postmarkapp.com/support/article/1056-what-are-the-attachment-and-email-size-limits */
const MAX_MESSAGE_BYTES = 10_000_000;
const MAX_BATCH_BYTES = 50_000_000;
/** https://postmarkapp.com/developer/api/email-api#send-batch-emails */
const MAX_BATCH_MESSAGES = 500;

interface Answer {
  status: number;
  body: Verdict | Verdict[];
}

function refusal(status: number, code: number, reason: string): Answer {
  return { status, body: { ErrorCode: code, Message: reason } };
}

function isMessageList(value: unknown): value is WireMessage[] {
  return Array.isArray(value);
}

function isMessage(value: unknown): value is WireMessage {
  return typeof value === "object" && value !== null;
}

function isTemplateBatch(value: unknown): value is { Messages: WireMessage[] } {
  return (
    typeof value === "object" &&
    value !== null &&
    "Messages" in value &&
    isMessageList(value.Messages)
  );
}

function isBoundAddress(
  address: AddressInfo | string | null,
): address is AddressInfo {
  return typeof address === "object" && address !== null;
}

export async function listen(server: NetServer): Promise<string> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!isBoundAddress(address)) throw new Error("The server has no port");
  return `http://127.0.0.1:${address.port}`;
}

function readMessages(json: string): WireMessage[] {
  const body: unknown = JSON.parse(json);
  if (isMessageList(body)) return body;
  if (isTemplateBatch(body)) return body.Messages;
  return isMessage(body) ? [body] : [];
}

export class StandIn {
  readonly received: Received[] = [];
  readonly accepted: WireMessage[] = [];
  latencyMs = 0;
  peakConnections = 0;
  private readonly server: Server;
  private readonly connections = new Map<Socket, number>();
  private connectionCount = 0;
  private faults: Fault[] = [];
  private lastingFault: Fault | undefined;

  constructor() {
    this.server = createServer((request, response) => {
      this.serve(request, response).catch((error: unknown) => {
        const crash = refusal(
          500,
          101,
          `The stand-in crashed: ${String(error)}`,
        );
        response.writeHead(crash.status).end(JSON.stringify(crash.body));
      });
    });
    this.server.on("connection", (socket) => {
      this.connectionCount += 1;
      this.connections.set(socket, this.connectionCount);
      this.peakConnections = Math.max(
        this.peakConnections,
        this.connections.size,
      );
      socket.on("close", () => this.connections.delete(socket));
    });
  }

  start(): Promise<string> {
    return listen(this.server);
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => {
      this.server.close(resolve);
    });
  }

  failNext(...faults: Fault[]): void {
    this.faults.push(...faults);
  }

  failAlways(fault: Fault): void {
    this.lastingFault = fault;
  }

  private async serve(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const path = request.url ?? "";
    const json = await text(request);
    const messages = readMessages(json);
    this.received.push({
      path,
      headers: request.headers,
      messages,
      connection: this.connections.get(request.socket) ?? 0,
    });
    if (this.latencyMs > 0) await delay(this.latencyMs);

    const fault = this.faults.shift() ?? this.lastingFault;
    if (fault?.kind === "answer") {
      response.writeHead(fault.status).end(fault.body);
      return;
    }

    const { body, status } = this.answer(request, json, messages);
    if (fault?.kind === "drop") {
      request.socket.destroy();
    } else if (!fault) {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    }
  }

  /** Whole-request checks: https://postmarkapp.com/developer/api/overview#response-codes */
  private answer(
    { headers, url }: IncomingMessage,
    json: string,
    messages: WireMessage[],
  ): Answer {
    if (headers["x-postmark-server-token"] !== SERVER.token) {
      return refusal(401, 10, "Request does not contain a valid Server token.");
    }

    const bytes = Buffer.byteLength(json);
    switch (url) {
      case "/email":
      case "/email/withTemplate": {
        if (bytes > MAX_MESSAGE_BYTES) return refusal(413, 0, "Too large.");
        const verdict = this.settle(messages[0] ?? {}, url !== "/email");
        return { status: verdict.ErrorCode === 0 ? 200 : 422, body: verdict };
      }
      case "/email/batch":
      case "/email/batchWithTemplates": {
        if (bytes > MAX_BATCH_BYTES) return refusal(413, 0, "Too large.");
        if (messages.length > MAX_BATCH_MESSAGES) {
          return refusal(
            422,
            410,
            "You may only send up to 500 messages in a single batched request.",
          );
        }
        const isTemplateEndpoint = url !== "/email/batch";
        return {
          status: 200,
          body: messages.map((one) => this.settle(one, isTemplateEndpoint)),
        };
      }
      default:
        return refusal(404, 0, "Not found.");
    }
  }

  private settle(message: WireMessage, isTemplateEndpoint: boolean): Verdict {
    const refused = judge(message, isTemplateEndpoint);
    if (refused) return refused;
    this.accepted.push(message);
    return { ErrorCode: 0, Message: "OK", MessageID: randomUUID() };
  }
}
