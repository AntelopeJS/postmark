import type { EmailResponse } from "@antelopejs/interface-email";

import { type Reply, getClient, post } from "./client";
import {
  createNotSentResponse,
  createReplyResponse,
  createVerdictResponse,
} from "./responses";

export type Prepared = string | EmailResponse;

export type PrepareMessage = () => Promise<Prepared>;

/** A Postmark endpoint that takes several messages and answers one verdict per message, in the same order. */
export interface BatchEndpoint {
  path: string;
  wrap: (messages: string[]) => string;
}

interface BatchItem {
  index: number;
  json: string;
}

type Responses = (EmailResponse | undefined)[];

export const EMAIL_BATCH: BatchEndpoint = {
  path: "/email/batch",
  wrap: (messages) => `[${messages.join(",")}]`,
};

export const TEMPLATE_BATCH: BatchEndpoint = {
  path: "/email/batchWithTemplates",
  wrap: (messages) => `{"Messages":[${messages.join(",")}]}`,
};

const MAX_REQUEST_MESSAGES = 500;
const MAX_REQUEST_BYTES = 50_000_000;
const PREPARED_AT_ONCE = 10;

const CONTENT_FAULTS = new Set([413, 422]);

export function isJson(prepared: Prepared): prepared is string {
  return typeof prepared === "string";
}

async function* packRequests(
  endpoint: BatchEndpoint,
  messages: PrepareMessage[],
  responses: Responses,
): AsyncGenerator<BatchItem[], void> {
  const emptyBytes = Buffer.byteLength(endpoint.wrap([]));
  let items: BatchItem[] = [];
  let bytes = emptyBytes;

  for (let start = 0; start < messages.length; start += PREPARED_AT_ONCE) {
    const group = messages.slice(start, start + PREPARED_AT_ONCE);
    const prepared = await Promise.all(group.map((prepare) => prepare()));

    for (const [position, json] of prepared.entries()) {
      const index = start + position;
      if (!isJson(json)) {
        responses[index] = json;
        continue;
      }

      const size = Buffer.byteLength(json) + 1;
      const isFull =
        items.length === MAX_REQUEST_MESSAGES ||
        bytes + size > MAX_REQUEST_BYTES;
      if (isFull && items.length > 0) {
        yield items;
        items = [];
        bytes = emptyBytes;
      }
      items.push({ index, json });
      bytes += size;
    }
  }

  if (items.length > 0) yield items;
}

function settleRequest(
  items: BatchItem[],
  reply: Reply,
  responses: Responses,
): EmailResponse | undefined {
  if (reply.kind === "answered" && Array.isArray(reply.body)) {
    for (const [position, { index }] of items.entries()) {
      responses[index] = createVerdictResponse(
        reply.status,
        reply.body[position],
      );
    }
    return undefined;
  }

  const response = createReplyResponse(reply);
  for (const { index } of items) {
    responses[index] = response;
  }
  return reply.kind === "answered" && CONTENT_FAULTS.has(reply.status)
    ? undefined
    : response;
}

function createStoppedResponse(
  cause: EmailResponse | undefined,
): EmailResponse {
  return cause && cause.status !== "unknown"
    ? cause
    : createNotSentResponse("an earlier request of the batch got no answer");
}

export async function sendInBatches(
  endpoint: BatchEndpoint,
  messages: PrepareMessage[],
): Promise<EmailResponse[]> {
  const responses: Responses = messages.map(() => undefined);
  const requests = packRequests(endpoint, messages, responses);
  const batchConnections = Math.max(
    1,
    Math.floor(getClient().maxConnections / 2),
  );
  let stoppedBy: EmailResponse | undefined;

  const work = async () => {
    while (!stoppedBy) {
      const { value: items } = await requests.next();
      if (!items || stoppedBy) return;

      const body = endpoint.wrap(items.map(({ json }) => json));
      const reply = await post(endpoint.path, body);
      stoppedBy = settleRequest(items, reply, responses) ?? stoppedBy;
    }
  };
  await Promise.all(Array.from({ length: batchConnections }, work));

  return responses.map(
    (response) => response ?? createStoppedResponse(stoppedBy),
  );
}
