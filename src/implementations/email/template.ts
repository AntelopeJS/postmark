import type {
  BatchEmailMessage,
  EmailParams,
  EmailResponse,
  InlineTemplate,
  JsonObject,
  ProviderTemplate,
  TemplateEmailParams,
} from "@antelopejs/interface-email";

import { extractEmail, toList } from "./recipients";
import {
  Refusal,
  createErrorResponse,
  createSuccessResponse,
} from "./responses";

export function isProviderTemplate(
  template: ProviderTemplate | InlineTemplate,
): template is ProviderTemplate {
  return "id" in template && template.id !== undefined;
}

/** `values` over `defaults`: a value left undefined takes the default. */
export function withDefaults<T extends BatchEmailMessage | JsonObject>(
  values: T,
  defaults: Partial<T> | undefined,
): T {
  const given = Object.entries(values).filter(
    ([, value]) => value !== undefined,
  );
  return { ...values, ...defaults, ...Object.fromEntries(given) };
}

export function buildInlineTemplateEmailParams(
  params: TemplateEmailParams,
  template: InlineTemplate,
  content: string,
): EmailParams {
  const emailParams: EmailParams = { ...params, subject: params.subject ?? "" };
  if (template.type === "html") {
    emailParams.html = content;
  } else {
    emailParams.text = content;
  }
  return emailParams;
}

export function personalize(
  params: TemplateEmailParams,
): TemplateEmailParams[] {
  const personal = new Map(Object.entries(params.recipientVariables ?? {}));
  if (personal.size === 0) return [params];

  const recipients = toList(params.to);
  const emails = new Set(recipients.map(extractEmail));
  const stranger = [...personal.keys()].find((email) => !emails.has(email));
  if (stranger !== undefined) {
    throw new Refusal(
      "INVALID_RECIPIENT_VARIABLES",
      "recipientVariables",
      `recipientVariables names "${stranger}", which is not in "to"`,
    );
  }

  const copies = [...toList(params.cc), ...toList(params.bcc)];
  if (recipients.length > 1 && copies.length > 0) {
    throw new Refusal(
      "INVALID_RECIPIENT_VARIABLES",
      "recipientVariables",
      "recipientVariables sends one message per recipient, so each cc and bcc address would get every one of them",
    );
  }

  return recipients.map((to) => ({
    ...params,
    to,
    variables: withDefaults(
      personal.get(extractEmail(to)) ?? {},
      params.variables,
    ),
  }));
}

export function summarize(
  recipients: string[],
  responses: EmailResponse[],
): EmailResponse {
  const failures = responses.filter(({ success }) => !success);
  const [first] = failures;
  if (!first) return createSuccessResponse();

  const reasons = responses
    .map(
      ({ error }, index) => error && `${recipients[index]}: ${error.message}`,
    )
    .filter(Boolean)
    .join("; ");
  const isTotal = failures.length === responses.length;
  const summary = createErrorResponse(
    isTotal ? (first.error?.code ?? "SEND_FAILED") : "PARTIAL_FAILURE",
    `${failures.length} of ${responses.length} messages failed. ${reasons}`,
    isTotal && failures.every(({ error }) => error?.retryable === true),
  );
  const isUnknown = failures.some(({ status }) => status === "unknown");
  return isUnknown ? { ...summary, status: "unknown" } : summary;
}
