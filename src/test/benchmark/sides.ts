import https from "node:https";
import { ServerClient } from "postmark";
import type { EmailParams } from "@antelopejs/interface-email";

import { SERVER } from "../stand-in/rules";
import { setConfig } from "../../implementations/email/client";
import { Send, SendBatch } from "../../implementations/email";

const TEXT = "Hello ".repeat(400);
const WIRE_MESSAGE = {
  From: "sender@example.com",
  To: "receiver@example.com",
  Subject: "Benchmark",
  TextBody: TEXT,
};
const MESSAGE: EmailParams = {
  from: WIRE_MESSAGE.From,
  to: WIRE_MESSAGE.To,
  subject: WIRE_MESSAGE.Subject,
  text: TEXT,
};
const HEADERS = {
  accept: "application/json",
  "content-type": "application/json",
  "x-postmark-server-token": SERVER.token,
};
const MODULE_CONNECTIONS = 10;

type SendOne = () => Promise<boolean>;

function useModule(baseUrl: string, maxConnections: number): void {
  setConfig({ serverToken: SERVER.token, baseUrl, maxConnections });
}

const CLIENTS = new Map<string, (baseUrl: string) => SendOne>([
  [
    "this module",
    (baseUrl) => {
      useModule(baseUrl, MODULE_CONNECTIONS);
      return async () => (await Send(MESSAGE)).success;
    },
  ],
  [
    "official client",
    (baseUrl) => {
      const requestHost = new URL(baseUrl).host;
      const client = new ServerClient(SERVER.token, { requestHost });
      return async () => (await client.sendEmail(WIRE_MESSAGE)).ErrorCode === 0;
    },
  ],
  [
    "fetch",
    (baseUrl) => async () => {
      const response = await fetch(`${baseUrl}/email`, {
        method: "POST",
        headers: HEADERS,
        body: JSON.stringify(WIRE_MESSAGE),
      });
      await response.text();
      return response.ok;
    },
  ],
  [
    "a connection per send",
    (baseUrl) => () =>
      new Promise((resolve, reject) => {
        const request = https.request(`${baseUrl}/email`, {
          method: "POST",
          agent: false,
          headers: HEADERS,
        });
        request.on("error", reject);
        request.on("response", (response) => {
          response.resume();
          response.on("end", () => {
            resolve(response.statusCode === 200);
          });
        });
        request.end(JSON.stringify(WIRE_MESSAGE));
      }),
  ],
]);

function openClient(name: string, baseUrl: string): SendOne {
  const open = CLIENTS.get(name);
  if (!open) throw new Error(`No client named ${name}`);
  return open(baseUrl);
}

async function sendAtOnce(send: SendOne, count: number): Promise<number> {
  const accepted = await Promise.all(Array.from({ length: count }, send));
  return accepted.filter(Boolean).length;
}

async function sendBatch(count: number): Promise<number> {
  const messages = Array.from({ length: count }, () => MESSAGE);
  return (await SendBatch({ messages })).successful;
}

export interface Scenario {
  title: string;
  messages: number;
  sides: string[];
  run: (side: string, baseUrl: string) => Promise<number>;
}

export const SCENARIOS: Scenario[] = [
  {
    title: "20 sends, one after the other",
    messages: 20,
    sides: [...CLIENTS.keys()],
    async run(side, baseUrl) {
      const send = openClient(side, baseUrl);
      let accepted = 0;
      for (let index = 0; index < this.messages; index += 1) {
        accepted += Number(await send());
      }
      return accepted;
    },
  },
  {
    title: "300 sends at once",
    messages: 300,
    sides: ["this module", "official client", "fetch"],
    run(side, baseUrl) {
      return sendAtOnce(openClient(side, baseUrl), this.messages);
    },
  },
  {
    title: "SendBatch of 10,000 messages, by requests in flight",
    messages: 10_000,
    sides: ["1", "2", "5", "10"],
    run(side, baseUrl) {
      useModule(baseUrl, Number(side) * 2);
      return sendBatch(this.messages);
    },
  },
  {
    title: "500 messages, the native batch call against single sends",
    messages: 500,
    sides: ["SendBatch", "Send"],
    run(side, baseUrl) {
      const send = openClient("this module", baseUrl);
      return side === "SendBatch"
        ? sendBatch(this.messages)
        : sendAtOnce(send, this.messages);
    },
  },
];
