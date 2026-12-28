import { Logging } from "@antelopejs/interface-core/logging";
import type {
  EmailAddress,
  EmailAddressObject,
  EmailParams,
} from "@antelopejs/interface-email";

import { getClient } from "./client";
import { Refusal } from "./responses";

type Recipients = Pick<EmailParams, "to" | "cc" | "bcc">;

/** Characters that would let one address smuggle in a second one, or a display name past the whitelist. */
const ADDRESS_BREAKERS = /[\s,;<>"]/;

/** Postmark accepts a display name with one (observed 2026-12-22) and does not document what it then sends. */
const LINE_BREAK = /[\r\n]/;

function isPlainAddress(address: EmailAddress): address is string {
  return typeof address === "string";
}

function toAddressObject(address: EmailAddress): EmailAddressObject {
  return isPlainAddress(address) ? { email: address } : address;
}

export function toList<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

export function extractEmail(address: EmailAddress): string {
  return toAddressObject(address).email;
}

export function getFirstRecipient(to: EmailAddress | EmailAddress[]): string {
  const [first] = toList(to);
  return first === undefined ? "" : extractEmail(first);
}

function readAddress(address: EmailAddress, field: string): EmailAddressObject {
  const { email, name } = toAddressObject(address);
  if (ADDRESS_BREAKERS.test(email)) {
    throw new Refusal(
      "INVALID_ADDRESS",
      field,
      `"${email}" is not a single email address. Pass a display name as { email, name } and several addresses as an array`,
    );
  }
  if (name && LINE_BREAK.test(name)) {
    throw new Refusal(
      "INVALID_ADDRESS",
      field,
      `The display name of "${email}" holds a line break, which could add a header to the message`,
    );
  }
  return { email, name };
}

function formatAddress(address: EmailAddress, field: string): string {
  const { email, name } = readAddress(address, field);
  return name ? `"${name.replace(/[\\"]/g, "\\$&")}" <${email}>` : email;
}

export function formatAddresses(
  addresses: EmailAddress | EmailAddress[] | undefined,
  field: string,
): string | undefined {
  const formatted = toList(addresses).map((item) => formatAddress(item, field));
  return formatted.length > 0 ? formatted.join(",") : undefined;
}

export function formatSender(from: EmailAddress | undefined): string {
  const sender = from ?? getClient().config.defaultSender;
  if (sender === undefined) {
    throw new Refusal(
      "MISSING_SENDER",
      "from",
      "No sender address provided and no default sender configured",
    );
  }
  return formatAddress(sender, "from");
}

export function applyWhitelist<T extends Recipients>(params: T): T | undefined {
  const { whitelist } = getClient();
  if (whitelist.length === 0) {
    return params;
  }

  const keepAllowed = (field: keyof Recipients) =>
    toList(params[field]).filter((address) => {
      const { email } = readAddress(address, field);
      const isAllowed = whitelist.some((pattern) => pattern.test(email));
      if (!isAllowed) {
        Logging.Warn(
          `[postmark/email] Recipient "${email}" filtered by whitelist`,
        );
      }
      return isAllowed;
    });

  const to = keepAllowed("to");
  if (to.length === 0 && toList(params.to).length > 0) {
    Logging.Warn(
      "[postmark/email] All recipients filtered by whitelist, skipping message",
    );
    return undefined;
  }
  return {
    ...params,
    to,
    cc: keepAllowed("cc"),
    bcc: keepAllowed("bcc"),
  };
}
