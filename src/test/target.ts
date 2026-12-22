import type { EmailClientConfig } from "../implementations/email/client";
import { StandIn } from "./stand-in/server";
import { SERVER } from "./stand-in/rules";
import { setConfig } from "../implementations/email/client";

/** Accepted and validated by Postmark on `/email` and `/email/batch` only, and never delivered. */
const PUBLIC_TEST_TOKEN = "POSTMARK_API_TEST";
const LIVE_BASE_URL = "https://api.postmarkapp.com";

export interface Target {
  config: EmailClientConfig;
  hasStreamsAndTemplates: boolean;
  templateAlias: string | undefined;
  templateId: string | undefined;
  stop: () => Promise<void>;
}

export const SENDER = { email: "sender@example.com", name: "Suite" };

export function configureStandIn(
  baseUrl: string,
  overrides: Partial<EmailClientConfig> = {},
): EmailClientConfig {
  const config: EmailClientConfig = {
    serverToken: SERVER.token,
    defaultSender: SENDER,
    baseUrl,
    ...overrides,
  };
  setConfig(config);
  return config;
}

function isSandbox(value: unknown): value is { DeliveryType: "Sandbox" } {
  return (
    typeof value === "object" &&
    value !== null &&
    "DeliveryType" in value &&
    value.DeliveryType === "Sandbox"
  );
}

async function assertSandbox(serverToken: string): Promise<void> {
  const response = await fetch(`${LIVE_BASE_URL}/server`, {
    headers: {
      accept: "application/json",
      "x-postmark-server-token": serverToken,
    },
  });
  if (!isSandbox(await response.json())) {
    throw new Error(
      "POSTMARK_TEST_SERVER_TOKEN is not the token of a Sandbox server; refusing to send real email",
    );
  }
}

export async function openTarget(): Promise<Target> {
  const serverToken = process.env.POSTMARK_TEST_SERVER_TOKEN;
  if (!serverToken) {
    const standIn = new StandIn();
    return {
      config: configureStandIn(await standIn.start()),
      hasStreamsAndTemplates: true,
      templateAlias: SERVER.templateAlias,
      templateId: String(SERVER.templateId),
      stop: () => standIn.stop(),
    };
  }

  const hasStreamsAndTemplates = serverToken !== PUBLIC_TEST_TOKEN;
  if (hasStreamsAndTemplates) await assertSandbox(serverToken);
  const config = configureStandIn(LIVE_BASE_URL, {
    serverToken,
    defaultSender: process.env.POSTMARK_TEST_SENDER ?? SENDER,
  });
  return {
    config,
    hasStreamsAndTemplates,
    templateAlias: process.env.POSTMARK_TEST_TEMPLATE_ALIAS,
    templateId: process.env.POSTMARK_TEST_TEMPLATE_ID,
    stop: () => Promise.resolve(),
  };
}
