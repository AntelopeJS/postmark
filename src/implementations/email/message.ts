import type {
  EmailParams,
  EmailPriority,
  JsonObject,
  JsonValue,
  TemplateEmailParams,
  TrackingOptions,
} from "@antelopejs/interface-email";

import { getClient } from "./client";
import { Refusal } from "./responses";
import type { AttachmentLoader, PostmarkAttachment } from "./attachments";
import { formatAddresses, formatSender, toList } from "./recipients";

interface PostmarkHeader {
  Name: string;
  Value: string;
}

interface Tracking {
  TrackOpens?: boolean;
  TrackLinks?: "None" | "HtmlAndText";
}

interface PostmarkEnvelope extends Tracking {
  From: string;
  To: string;
  Cc?: string;
  Bcc?: string;
  ReplyTo?: string;
  Tag?: string;
  Metadata?: Record<string, string>;
  Headers?: PostmarkHeader[];
  Attachments?: PostmarkAttachment[];
  MessageStream?: string;
}

type EnvelopeParams = Omit<EmailParams, "subject" | "text" | "html">;

/** Postmark has no priority field, so the priority travels as the headers mail clients read. */
const PRIORITY_HEADERS: Record<EmailPriority, PostmarkHeader[]> = {
  high: [
    { Name: "X-Priority", Value: "1" },
    { Name: "Importance", Value: "high" },
  ],
  normal: [],
  low: [
    { Name: "X-Priority", Value: "5" },
    { Name: "Importance", Value: "low" },
  ],
};

const STREAM_OPTION = "messageStream";

/**
 * How `JSON.stringify` writes half of a surrogate pair. Postmark refuses a whole batch request, or answers 500,
 * when one of its messages holds one (observed 2026-12-27).
 */
const LONE_SURROGATE = /(?<!\\)(?:\\\\)*\\ud[89a-f]/;

function refuseBrokenText(json: string): string {
  if (LONE_SURROGATE.test(json)) {
    throw new Error(
      "A text of the message holds half of a character, such as an emoji cut by slice()",
    );
  }
  return json;
}

function refuseUnsupported(field: string, message: string): never {
  throw new Refusal("UNSUPPORTED_OPTION", field, message);
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function mapMessageStream(options: JsonObject | undefined): string | undefined {
  for (const [name, value] of Object.entries(options ?? {})) {
    if (name !== STREAM_OPTION && value !== undefined) {
      refuseUnsupported(
        `providerOptions.${name}`,
        `Unknown provider option "${name}": this module reads only ${STREAM_OPTION}`,
      );
    }
  }

  const stream = options?.[STREAM_OPTION];
  if (stream === undefined) return getClient().config.messageStream;
  if (isText(stream)) return stream;
  return refuseUnsupported(
    `providerOptions.${STREAM_OPTION}`,
    `${STREAM_OPTION} must be the ID of a Postmark message stream`,
  );
}

function mapTracking(tracking: TrackingOptions | undefined): Tracking {
  if (!tracking) return {};
  if (tracking.trackingDomain !== undefined) {
    refuseUnsupported(
      "tracking.trackingDomain",
      "Postmark sets the tracking domain on the sending domain, not on a message",
    );
  }
  if (tracking.disabled) return { TrackOpens: false, TrackLinks: "None" };

  const mapped: Tracking = {};
  if (tracking.opens !== undefined) mapped.TrackOpens = tracking.opens;
  if (tracking.clicks !== undefined) {
    mapped.TrackLinks = tracking.clicks ? "HtmlAndText" : "None";
  }
  return mapped;
}

function mapTag(tags: string[] | undefined): string | undefined {
  if (tags && tags.length > 1) {
    refuseUnsupported(
      "tags",
      `Postmark takes one tag per message, got ${tags.length}. Put the others in metadata`,
    );
  }
  return tags?.[0];
}

function mapHeaders(params: EnvelopeParams): PostmarkHeader[] {
  const headers = [...PRIORITY_HEADERS[params.priority ?? "normal"]];
  const references = toList(params.references);

  if (params.messageId) {
    headers.push({ Name: "Message-ID", Value: params.messageId });
  }
  if (params.inReplyTo) {
    headers.push({ Name: "In-Reply-To", Value: params.inReplyTo });
  }
  if (references.length > 0) {
    headers.push({ Name: "References", Value: references.join(" ") });
  }
  return headers;
}

async function buildEnvelope(
  params: EnvelopeParams,
  load: AttachmentLoader,
): Promise<PostmarkEnvelope> {
  if (params.schedule?.sendAt !== undefined) {
    refuseUnsupported(
      "schedule",
      "Postmark cannot schedule a message. Call the module when the message is due",
    );
  }

  const headers = mapHeaders(params);
  const envelope: PostmarkEnvelope = {
    From: formatSender(params.from),
    To: formatAddresses(params.to, "to") ?? "",
    Cc: formatAddresses(params.cc, "cc"),
    Bcc: formatAddresses(params.bcc, "bcc"),
    ReplyTo: formatAddresses(params.replyTo, "replyTo"),
    Tag: mapTag(params.tags),
    Metadata: params.metadata,
    MessageStream: mapMessageStream(params.providerOptions),
    ...mapTracking(params.tracking),
  };
  if (headers.length > 0) envelope.Headers = headers;
  if (params.attachments && params.attachments.length > 0) {
    envelope.Attachments = await Promise.all(params.attachments.map(load));
  }
  return envelope;
}

export async function buildEmail(
  params: EmailParams,
  load: AttachmentLoader,
): Promise<string> {
  return refuseBrokenText(
    JSON.stringify({
      ...(await buildEnvelope(params, load)),
      Subject: params.subject,
      TextBody: params.text,
      HtmlBody: params.html,
    }),
  );
}

export async function buildTemplateEmail(
  params: TemplateEmailParams,
  template: { id: string; version?: string },
  load: AttachmentLoader,
): Promise<string> {
  if (params.subject !== undefined) {
    refuseUnsupported(
      "subject",
      "Postmark takes the subject from the hosted template. Put a variable in the template's subject",
    );
  }
  if (template.version !== undefined) {
    refuseUnsupported(
      "template.version",
      "Postmark keeps no template versions. Give each version its own alias",
    );
  }

  const envelope = await buildEnvelope(params, load);
  const TemplateModel = params.variables ?? {};
  return refuseBrokenText(
    /^\d+$/.test(template.id)
      ? JSON.stringify({
          ...envelope,
          TemplateId: Number(template.id),
          TemplateModel,
        })
      : JSON.stringify({
          ...envelope,
          TemplateAlias: template.id,
          TemplateModel,
        }),
  );
}
