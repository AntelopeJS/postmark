import { createReadStream } from "node:fs";
import type {
  Attachment,
  Base64Attachment,
  EmailParams,
  PathAttachment,
  UrlAttachment,
} from "@antelopejs/interface-email";

import { HTTP_TOO_MANY_REQUESTS, getClient } from "./client";
import { HTTP_SERVER_ERROR_MIN, Refusal } from "./responses";

export interface PostmarkAttachment {
  Name: string;
  Content: string;
  ContentType: string;
  ContentID?: string;
}

/** Loads an attachment for Postmark, which takes base64 content only and fetches nothing itself. */
export type AttachmentLoader = (
  attachment: Attachment,
) => Promise<PostmarkAttachment>;

/** Postmark's 10 MB message limit counts base64, which turns 3 bytes into 4 characters. */
export const MAX_ATTACHMENT_BYTES = 7_500_000;

/** Postmark refuses an attachment without a content type. */
const DEFAULT_CONTENT_TYPE = "application/octet-stream";

const WEB_PROTOCOLS = new Set(["http:", "https:"]);
const HTTP_REQUEST_TIMEOUT = 408;
const PASSING_REFUSALS = new Set([
  HTTP_REQUEST_TIMEOUT,
  HTTP_TOO_MANY_REQUESTS,
]);

async function readAll(
  source: AsyncIterable<Uint8Array>,
  filename: string,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    if (size > MAX_ATTACHMENT_BYTES) {
      throw new Refusal(
        "ATTACHMENT_FAILED",
        "attachments",
        `Attachment "${filename}" is larger than ${MAX_ATTACHMENT_BYTES} bytes, the most a Postmark message can carry`,
      );
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("base64");
}

async function readFile(attachment: PathAttachment): Promise<string> {
  const { filename, path } = attachment;
  return readAll(createReadStream(path), filename).catch((cause: unknown) => {
    if (cause instanceof Refusal) throw cause;
    throw new Refusal(
      "ATTACHMENT_FAILED",
      "attachments",
      `Attachment "${filename}" could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  });
}

async function download(attachment: UrlAttachment): Promise<string> {
  const { filename, url } = attachment;
  const refuse = (reason: string, retryable: boolean) =>
    new Refusal(
      "ATTACHMENT_FAILED",
      "attachments",
      `Attachment "${filename}" could not be downloaded: ${reason}`,
      retryable,
    );

  try {
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(getClient().timeoutMs),
    });
    if (!response.ok || !response.body) {
      const { status } = response;
      throw refuse(
        `HTTP ${status}`,
        status >= HTTP_SERVER_ERROR_MIN || PASSING_REFUSALS.has(status),
      );
    }
    return await readAll(response.body, filename);
  } catch (cause) {
    if (cause instanceof Refusal) throw cause;
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw refuse(reason, WEB_PROTOCOLS.has(URL.parse(url)?.protocol ?? ""));
  }
}

function isPathAttachment(
  attachment: Attachment,
): attachment is PathAttachment {
  return "path" in attachment && attachment.path !== undefined;
}

function isUrlAttachment(attachment: Attachment): attachment is UrlAttachment {
  return "url" in attachment && attachment.url !== undefined;
}

function isBase64Attachment(
  attachment: Attachment,
): attachment is Base64Attachment {
  return "encoding" in attachment && attachment.encoding === "base64";
}

async function readContent(attachment: Attachment): Promise<string> {
  if (isPathAttachment(attachment)) return readFile(attachment);
  if (isUrlAttachment(attachment)) return download(attachment);
  if (isBase64Attachment(attachment)) return attachment.content;
  return attachment.content.toString("base64");
}

export async function loadAttachment(
  attachment: Attachment,
): Promise<PostmarkAttachment> {
  const { cid, contentType, filename, inline } = attachment;
  if (inline && !cid) {
    throw new Refusal(
      "INVALID_ATTACHMENT",
      "attachments",
      `Inline attachment "${filename}" needs a cid, which the HTML body references as cid:<cid>`,
    );
  }

  const loaded: PostmarkAttachment = {
    Name: filename,
    Content: await readContent(attachment),
    ContentType: contentType ?? DEFAULT_CONTENT_TYPE,
  };
  if (cid) loaded.ContentID = `cid:${cid}`;
  return loaded;
}

export function createSharedAttachmentLoader(
  messages: Pick<EmailParams, "attachments">[],
): AttachmentLoader {
  const seen = new Set<Attachment>();
  const shared = new Set<Attachment>();
  for (const attachment of messages.flatMap((one) => one.attachments ?? [])) {
    (seen.has(attachment) ? shared : seen).add(attachment);
  }

  const loading = new Map<Attachment, Promise<PostmarkAttachment>>();
  return (attachment) => {
    if (!shared.has(attachment)) return loadAttachment(attachment);
    const known = loading.get(attachment) ?? loadAttachment(attachment);
    loading.set(attachment, known);
    return known;
  };
}
