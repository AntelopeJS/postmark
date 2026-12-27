import type { EmailResponse } from "@antelopejs/interface-email";

import { HTTP_TOO_MANY_REQUESTS, type Reply, type Verdict } from "./client";

export const PROVIDER_NAME = "postmark";

const HTTP_SUCCESS_MAX = 299;
export const HTTP_SERVER_ERROR_MIN = 500;

const ACCEPTED = 0;
const INVALID_TOKEN = 10;
const MAINTENANCE = 100;
const INTERNAL_ERROR = 101;
const INACTIVE_RECIPIENT = 406;

type RefusalCode =
  | "ATTACHMENT_FAILED"
  | "INVALID_ADDRESS"
  | "INVALID_ATTACHMENT"
  | "INVALID_RECIPIENT_VARIABLES"
  | "MISSING_SENDER"
  | "UNSUPPORTED_OPTION";

export class Refusal extends Error {
  constructor(
    readonly code: RefusalCode,
    readonly field: string,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "Refusal";
  }
}

export function createSuccessResponse(messageId?: string): EmailResponse {
  return {
    success: true,
    status: "queued",
    messageId,
    timestamp: new Date(),
    provider: PROVIDER_NAME,
  };
}

export function createErrorResponse(
  code: string,
  message: string,
  retryable: boolean,
): EmailResponse {
  return {
    success: false,
    status: "failed",
    error: { code, message, retryable },
    timestamp: new Date(),
    provider: PROVIDER_NAME,
  };
}

function createUnknownResponse(reason: string): EmailResponse {
  return {
    ...createErrorResponse(
      "UNKNOWN_OUTCOME",
      `Postmark may or may not have accepted the message: ${reason}`,
      false,
    ),
    status: "unknown",
  };
}

export function createNotSentResponse(reason: string): EmailResponse {
  return createErrorResponse(
    "NOT_SENT",
    `The message was not sent: ${reason}`,
    true,
  );
}

export function createPreparationErrorResponse(cause: unknown): EmailResponse {
  if (!(cause instanceof Refusal)) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return createErrorResponse("INVALID_MESSAGE", message, false);
  }

  const { code, field, message, retryable } = cause;
  return {
    ...createErrorResponse(code, message, false),
    error: { code, field, message, retryable },
  };
}

export function createVerdictResponse(
  status: number,
  verdict: Verdict | undefined,
): EmailResponse {
  const code = verdict?.ErrorCode;
  const message = verdict?.Message ?? `HTTP ${status}`;

  if (status === HTTP_TOO_MANY_REQUESTS) {
    return createErrorResponse("RATE_LIMITED", message, true);
  }
  if (code === MAINTENANCE) {
    return createErrorResponse("SERVICE_UNAVAILABLE", message, true);
  }
  if (status >= HTTP_SERVER_ERROR_MIN || code === INTERNAL_ERROR) {
    return createUnknownResponse(message);
  }
  if (status <= HTTP_SUCCESS_MAX) {
    if (!verdict) return createUnknownResponse("the answer was unreadable");
    if (code === ACCEPTED) return createSuccessResponse(verdict.MessageID);
  }
  if (code === INVALID_TOKEN) {
    return createErrorResponse("INVALID_API_KEY", message, false);
  }
  if (code === INACTIVE_RECIPIENT) {
    return createErrorResponse("INACTIVE_RECIPIENT", message, false);
  }
  return createErrorResponse(
    code === undefined ? `HTTP_${status}` : `POSTMARK_${code}`,
    message,
    false,
  );
}

export function createReplyResponse(reply: Reply): EmailResponse {
  if (reply.kind === "unsent") return createNotSentResponse(reply.reason);
  if (reply.kind === "unanswered") return createUnknownResponse(reply.reason);

  const verdict = Array.isArray(reply.body) ? undefined : reply.body;
  return createVerdictResponse(reply.status, verdict);
}
