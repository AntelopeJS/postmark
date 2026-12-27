import {
  type BatchEmailMessage,
  type BatchEmailMessageResponse,
  type BatchEmailParams,
  type BatchEmailResponse,
  type EmailParams,
  type EmailResponse,
  type ProviderCapabilities,
  type TemplateEmailParams,
  renderInlineTemplate,
} from "@antelopejs/interface-email";

import { post } from "./client";
import { buildEmail, buildTemplateEmail } from "./message";
import { applyWhitelist, getFirstRecipient } from "./recipients";
import {
  type AttachmentLoader,
  MAX_ATTACHMENT_BYTES,
  createSharedAttachmentLoader,
  loadAttachment,
} from "./attachments";
import {
  buildInlineTemplateEmailParams,
  isProviderTemplate,
  personalize,
  summarize,
} from "./template";
import {
  PROVIDER_NAME,
  createNotSentResponse,
  createPreparationErrorResponse,
  createReplyResponse,
  createSuccessResponse,
} from "./responses";
import {
  EMAIL_BATCH,
  type PrepareMessage,
  type Prepared,
  TEMPLATE_BATCH,
  isJson,
  sendInBatches,
} from "./batch";

const EMAIL_PATH = "/email";
const TEMPLATE_PATH = "/email/withTemplate";

const PROVIDER_CAPABILITIES: ProviderCapabilities = {
  name: PROVIDER_NAME,
  maxRecipients: 50,
  maxAttachmentSize: MAX_ATTACHMENT_BYTES,
  maxEmailSize: 10_000_000,
  features: {
    batch: true,
    templates: true,
    providerTemplates: true,
    scheduling: false,
    openTracking: true,
    clickTracking: true,
    inlineAttachments: true,
    tags: true,
    metadata: true,
    priority: true,
  },
};

async function prepareEmail(
  params: EmailParams,
  load: AttachmentLoader,
): Promise<Prepared> {
  try {
    const allowed = applyWhitelist(params);
    return allowed ? await buildEmail(allowed, load) : createSuccessResponse();
  } catch (cause) {
    return createPreparationErrorResponse(cause);
  }
}

async function prepareTemplateEmail(
  params: TemplateEmailParams,
  load: AttachmentLoader,
): Promise<Prepared> {
  try {
    const { template } = params;
    if (!isProviderTemplate(template)) {
      const content = renderInlineTemplate(
        template.content,
        params.variables ?? {},
      );
      return await prepareEmail(
        buildInlineTemplateEmailParams(params, template, content),
        load,
      );
    }

    const allowed = applyWhitelist(params);
    return allowed
      ? await buildTemplateEmail(allowed, template, load)
      : createSuccessResponse();
  } catch (cause) {
    return createPreparationErrorResponse(cause);
  }
}

async function submit(
  path: string,
  prepared: Prepared,
): Promise<EmailResponse> {
  return isJson(prepared)
    ? createReplyResponse(await post(path, prepared))
    : prepared;
}

/** Sends one message at a time: Postmark's batch call goes on after a failed message, so it cannot stop at one. */
async function sendUntilFailure(
  messages: PrepareMessage[],
): Promise<EmailResponse[]> {
  const responses: EmailResponse[] = [];
  let hasFailed = false;

  for (const prepare of messages) {
    const response: EmailResponse = hasFailed
      ? createNotSentResponse("an earlier message of the batch failed")
      : await submit(EMAIL_PATH, await prepare());
    hasFailed ||= !response.success;
    responses.push(response);
  }
  return responses;
}

export async function Send(params: EmailParams): Promise<EmailResponse> {
  return submit(EMAIL_PATH, await prepareEmail(params, loadAttachment));
}

function withDefaults(
  message: BatchEmailMessage,
  defaults: BatchEmailParams["defaults"],
): BatchEmailMessage {
  const given = Object.entries(message).filter(
    ([, value]) => value !== undefined,
  );
  return { ...message, ...defaults, ...Object.fromEntries(given) };
}

export async function SendBatch(
  params: BatchEmailParams,
): Promise<BatchEmailResponse> {
  const messages = params.messages.map((message) =>
    withDefaults(message, params.defaults),
  );
  const load = createSharedAttachmentLoader(messages);
  const prepared = messages.map((message) => () => prepareEmail(message, load));
  const results =
    params.continueOnError === false
      ? await sendUntilFailure(prepared)
      : await sendInBatches(EMAIL_BATCH, prepared);

  const responses = results.map(
    (response, index): BatchEmailMessageResponse => ({
      ...response,
      index,
      batchId: messages[index]?.batchId,
      recipient: getFirstRecipient(messages[index]?.to ?? []),
    }),
  );
  const successful = responses.filter(({ success }) => success).length;
  return {
    success: successful === responses.length,
    total: responses.length,
    successful,
    failed: responses.length - successful,
    responses,
  };
}

export async function SendTemplate(
  params: TemplateEmailParams,
): Promise<EmailResponse> {
  const isHosted = isProviderTemplate(params.template);
  let messages: TemplateEmailParams[];
  try {
    messages = personalize(params);
  } catch (cause) {
    return createPreparationErrorResponse(cause);
  }

  const load = createSharedAttachmentLoader(messages);
  const [only, ...others] = messages;
  if (only && others.length === 0) {
    return submit(
      isHosted ? TEMPLATE_PATH : EMAIL_PATH,
      await prepareTemplateEmail(only, load),
    );
  }

  const responses = await sendInBatches(
    isHosted ? TEMPLATE_BATCH : EMAIL_BATCH,
    messages.map((message) => () => prepareTemplateEmail(message, load)),
  );
  return summarize(
    messages.map(({ to }) => getFirstRecipient(to)),
    responses,
  );
}

export function GetCapabilities(): Promise<ProviderCapabilities> {
  return Promise.resolve(PROVIDER_CAPABILITIES);
}
