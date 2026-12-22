import type { Verdict } from "../../implementations/email/client";

const DOCS = "https://postmarkapp.com/developer";
const SUPPORT = "https://postmarkapp.com/support/article";

export interface WireMessage {
  From?: string;
  To?: string;
  Cc?: string;
  Bcc?: string;
  Subject?: string;
  TextBody?: string;
  HtmlBody?: string;
  Tag?: string;
  Metadata?: Record<string, string>;
  Attachments?: { Name: string; Content?: string; ContentType?: string }[];
  TrackLinks?: string;
  MessageStream?: string;
  TemplateId?: number;
  TemplateAlias?: string;
  TemplateModel?: object;
}

interface Rule {
  source: string;
  code: number;
  refuse: (message: WireMessage) => string | undefined;
}

export const SERVER = {
  token: "stand-in-server-token",
  streams: new Set(["outbound", "broadcast"]),
  templateAlias: "welcome",
  templateId: 1234,
  inactive: "inactive@example.com",
};

const FORBIDDEN_FILES =
  /\.(?:vbs|exe|bin|bat|chm|com|cpl|crt|hlp|hta|inf|ins|isp|jse|lnk|mdb|pcd|pif|reg|scr|sct|shs|vbe|vba|wsf|wsh|wsl|msc|msi|msp|mst)$/i;
const LINK_TRACKING = new Set(["None", "HtmlAndText", "HtmlOnly", "TextOnly"]);

function splitAddresses(list: string | undefined): string[] {
  return (list ?? "").match(/(?:"(?:\\.|[^"\\])*"|[^,"])+/g) ?? [];
}

function isBase64(content: string): boolean {
  return Buffer.from(content, "base64").toString("base64") === content;
}

function recipients(message: WireMessage): string[] {
  return [message.To, message.Cc, message.Bcc].flatMap(splitAddresses);
}

function isTemplated(message: WireMessage): boolean {
  return (
    message.TemplateId !== undefined || message.TemplateAlias !== undefined
  );
}

function hasContent(message: WireMessage): boolean {
  return Boolean(message.TextBody) || Boolean(message.HtmlBody);
}

/** Where the documentation gives a limit but no wording, the wording is what Postmark answered to `POSTMARK_API_TEST` on 2026-12-22. */
const COMMON_RULES: Rule[] = [
  {
    source: `${DOCS}/api/overview#error-codes`,
    code: 300,
    refuse: (message) =>
      recipients(message).length > 0 ? undefined : "Zero recipients specified.",
  },
  {
    source: `${DOCS}/api/overview#error-codes`,
    code: 300,
    refuse: (message) => {
      const illegal = recipients(message).find((one) => !one.includes("@"));
      return (
        illegal &&
        `Error parsing 'To': Illegal email address '${illegal}'. It must contain the '@' symbol.`
      );
    },
  },
  {
    source: `${DOCS}/api/email-api#send-a-single-email`,
    code: 300,
    refuse: (message) =>
      recipients(message).length > 50
        ? "Maximum of 50 recipients allowed per email message."
        : undefined,
  },
  {
    source: `${SUPPORT}/1125-custom-metadata-faq`,
    code: 300,
    refuse: ({ Metadata }) =>
      Object.keys(Metadata ?? {}).length > 10
        ? "Maximum of 10 metadata fields allowed per email message."
        : undefined,
  },
  {
    source: `${SUPPORT}/1125-custom-metadata-faq`,
    code: 300,
    refuse: ({ Metadata }) =>
      Object.entries(Metadata ?? {}).some(
        ([name, value]) => name.length > 20 || value.length > 80,
      )
        ? "Invalid metadata content. Field names are limited to 20 characters and field values are limited to 80 characters in length."
        : undefined,
  },
  {
    source: `${DOCS}/api/email-api#send-a-single-email`,
    code: 300,
    refuse: ({ Tag }) =>
      (Tag ?? "").length > 1000
        ? "Invalid 'Tag' value. It should be up to 1000 characters in length."
        : undefined,
  },
  {
    source: `${DOCS}/api/email-api#send-a-single-email`,
    code: 300,
    refuse: ({ TrackLinks }) =>
      TrackLinks === undefined || LINK_TRACKING.has(TrackLinks)
        ? undefined
        : "The value for 'TrackLinks' is not valid.",
  },
  {
    source: `${DOCS}/user-guide/send-email-with-api/send-a-single-email#attachments`,
    code: 411,
    refuse: ({ Attachments }) => {
      const forbidden = Attachments?.find(({ Name }) =>
        FORBIDDEN_FILES.test(Name),
      );
      return (
        forbidden && `Attachment file type not allowed: '${forbidden.Name}'.`
      );
    },
  },
  {
    source: `${DOCS}/user-guide/send-email-with-api/send-a-single-email#attachments`,
    code: 300,
    refuse: ({ Attachments }) =>
      Attachments?.some(({ ContentType }) => !ContentType)
        ? "You must provide attachment ContentType values."
        : undefined,
  },
  {
    source: `${DOCS}/user-guide/send-email-with-api/send-a-single-email#attachments`,
    code: 300,
    refuse: ({ Attachments }) =>
      Attachments?.some(({ Content }) => !isBase64(Content ?? "%"))
        ? "Invalid attachment content - illegal base64 string."
        : undefined,
  },
  {
    source: `${DOCS}/api/overview#error-codes`,
    code: 1235,
    refuse: ({ MessageStream }) =>
      SERVER.streams.has(MessageStream ?? "outbound")
        ? undefined
        : "The stream provided does not exist on this server.",
  },
  {
    source: `${DOCS}/api/email-api#send-batch-emails`,
    code: 406,
    refuse: (message) =>
      recipients(message).includes(SERVER.inactive)
        ? `You tried to send to a recipient that has been marked as inactive. Found inactive addresses: ${SERVER.inactive}.`
        : undefined,
  },
];

const EMAIL_RULES: Rule[] = [
  ...COMMON_RULES,
  {
    source: `${DOCS}/api/email-api#send-a-single-email`,
    code: 300,
    refuse: (message) =>
      hasContent(message)
        ? undefined
        : "Provide either 'TextBody' or 'HtmlBody' (or both).",
  },
];

const TEMPLATE_RULES: Rule[] = [
  ...COMMON_RULES,
  {
    source: `${DOCS}/api/overview#error-codes`,
    code: 1101,
    refuse: ({ TemplateAlias, TemplateId }) =>
      TemplateId === SERVER.templateId || TemplateAlias === SERVER.templateAlias
        ? undefined
        : "The Template's 'TemplateId' or 'Alias' associated with this request is not valid or was not found.",
  },
  {
    source: `${DOCS}/api/templates-api#email-with-template`,
    code: 1120,
    refuse: ({ TemplateModel }) =>
      TemplateModel ? undefined : "A 'TemplateModel' is required.",
  },
  {
    source: `${DOCS}/api/overview#error-codes`,
    code: 1123,
    refuse: (message) =>
      isTemplated(message) && (hasContent(message) || message.Subject)
        ? "A templated message cannot set 'Subject', 'HtmlBody' or 'TextBody'."
        : undefined,
  },
];

export function judge(
  message: WireMessage,
  isTemplateEndpoint: boolean,
): Verdict | undefined {
  const rules = isTemplateEndpoint ? TEMPLATE_RULES : EMAIL_RULES;
  for (const { code, refuse } of rules) {
    const reason = refuse(message);
    if (reason) return { ErrorCode: code, Message: reason };
  }
  return undefined;
}
