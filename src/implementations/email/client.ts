import http from "node:http";
import https from "node:https";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import type { EmailAddress } from "@antelopejs/interface-email";

export interface EmailClientConfig {
  /** Server API token, from the API Tokens tab of the Postmark server. */
  serverToken: string;
  /** Sender of a message that names none. Postmark requires a confirmed sender signature or domain. */
  defaultSender?: EmailAddress;
  /** Regular expressions; a recipient that matches none is left out. Omitted or empty allows everyone. */
  emailWhitelist?: string[];
  /** Message stream of a message that names none. Postmark's own default is `outbound`. */
  messageStream?: string;
  /** Longest time one API call may take, in milliseconds, with its rate-limit retries and its wait for a connection. Default 60 seconds. */
  timeoutMs?: number;
  /** Most connections open to Postmark at once. Default 10, which Postmark documents as the most one IP may hold. */
  maxConnections?: number;
  /** API origin. Default `https://api.postmarkapp.com`. */
  baseUrl?: string;
}

export interface Verdict {
  ErrorCode: number;
  Message: string;
  MessageID?: string;
}

export type Reply =
  | { kind: "answered"; status: number; body: Verdict | Verdict[] | undefined }
  | { kind: "unsent"; reason: string }
  | { kind: "unanswered"; reason: string };

interface Client {
  config: EmailClientConfig;
  timeoutMs: number;
  maxConnections: number;
  baseUrl: string;
  whitelist: RegExp[];
  transport: typeof http | typeof https;
  agent: http.Agent;
}

export const HTTP_TOO_MANY_REQUESTS = 429;

const TOKEN_HEADER = "x-postmark-server-token";
const DEFAULT_BASE_URL = "https://api.postmarkapp.com";
const DEFAULT_TIMEOUT_MS = 60_000;
/** The longest delay of a Node.js timer. A longer one fires after 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;
const DEFAULT_MAX_CONNECTIONS = 10;
/** Postmark closed an idle connection after 90 seconds (observed 2026-12-22); closing first never writes to a dead one. */
const IDLE_CONNECTION_MS = 60_000;
const RATE_LIMIT_ATTEMPTS = 3;
const RATE_LIMIT_DELAY_MS = 500;

let client: Client | undefined;

export function getClient(): Client {
  if (!client) {
    throw new Error("Email client config not initialized");
  }
  return client;
}

function checkLimit(
  key: "maxConnections" | "timeoutMs",
  value: number,
  max: number,
): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(
      `[postmark/email] Invalid config: ${key} must be a whole number from 1 to ${max}`,
    );
  }
  return value;
}

export function setConfig(config: EmailClientConfig): void {
  http.validateHeaderValue(TOKEN_HEADER, config.serverToken);
  const baseUrl = config.baseUrl ?? DEFAULT_BASE_URL;
  const timeoutMs = checkLimit(
    "timeoutMs",
    config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    MAX_TIMER_MS,
  );
  const maxConnections = checkLimit(
    "maxConnections",
    config.maxConnections ?? DEFAULT_MAX_CONNECTIONS,
    Number.MAX_SAFE_INTEGER,
  );
  const transport = new URL(baseUrl).protocol === "http:" ? http : https;
  const whitelist = (config.emailWhitelist ?? []).map(
    (pattern) => new RegExp(pattern),
  );

  client = {
    config,
    baseUrl,
    maxConnections,
    transport,
    whitelist,
    timeoutMs,
    agent: new transport.Agent({
      keepAlive: true,
      maxSockets: maxConnections,
      timeout: IDLE_CONNECTION_MS,
    }),
  };
}

function isVerdict(value: unknown): value is Verdict {
  return (
    typeof value === "object" &&
    value !== null &&
    "ErrorCode" in value &&
    typeof value.ErrorCode === "number" &&
    "Message" in value &&
    typeof value.Message === "string" &&
    (!("MessageID" in value) || typeof value.MessageID === "string")
  );
}

function isVerdictList(value: unknown): value is Verdict[] {
  return Array.isArray(value) && value.every(isVerdict);
}

function parseBody(json: string): Verdict | Verdict[] | undefined {
  try {
    const body: unknown = JSON.parse(json);
    return isVerdict(body) || isVerdictList(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

function exchange(
  path: string,
  json: string,
  signal: AbortSignal,
): Promise<Reply> {
  const { agent, baseUrl, config, timeoutMs, transport } = getClient();

  return new Promise((resolve) => {
    let isSent = false;
    const settle = (reply: Reply) => {
      signal.removeEventListener("abort", expire);
      resolve(reply);
    };
    const fail = (reason: string) => {
      settle({ kind: isSent ? "unanswered" : "unsent", reason });
    };
    const failWith = (error: NodeJS.ErrnoException) => {
      fail(error.message || (error.code ?? error.name));
    };
    const expire = () => {
      fail(`no answer within ${timeoutMs} ms`);
    };

    signal.addEventListener("abort", expire, { once: true });
    if (signal.aborted) {
      expire();
      return;
    }

    const request = transport.request(new URL(path, baseUrl), {
      method: "POST",
      agent,
      signal,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        [TOKEN_HEADER]: config.serverToken,
      },
    });
    request.on("finish", () => {
      isSent = true;
    });
    request.on("error", failWith);
    request.on("response", (response) => {
      text(response).then((body) => {
        const status = response.statusCode ?? 0;
        settle({ kind: "answered", status, body: parseBody(body) });
      }, failWith);
    });
    request.end(json);
  });
}

/**
 * Posts `json` to Postmark and never throws. Only a 429 is retried: Postmark refused that request, so
 * sending it again cannot duplicate a message. Postmark has no idempotency key, so nothing else is.
 */
export async function post(path: string, json: string): Promise<Reply> {
  const signal = AbortSignal.timeout(getClient().timeoutMs);

  for (let attempt = 1; ; attempt += 1) {
    const reply = await exchange(path, json, signal);
    const isRateLimited =
      reply.kind === "answered" && reply.status === HTTP_TOO_MANY_REQUESTS;
    if (!isRateLimited || attempt === RATE_LIMIT_ATTEMPTS) {
      return reply;
    }

    const pause = RATE_LIMIT_DELAY_MS * 2 ** (attempt - 1);
    const isInTime = await delay(pause, true, { signal }).catch(() => false);
    if (!isInTime) {
      return reply;
    }
  }
}
