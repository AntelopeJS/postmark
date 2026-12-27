import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  type Attachment,
  type EmailResponse,
  GetCapabilities,
  Send,
  SendBatch,
  SendTemplate,
} from "@antelopejs/interface-email";

import { listen } from "./stand-in/server";
import { type Target, openTarget } from "./target";
import { setConfig } from "../implementations/email/client";

const TO = "receiver@example.com";
const PNG = Buffer.from("not really a png");

let target: Target;

function assertAccepted(response: EmailResponse): void {
  assert.equal(response.error, undefined);
  assert.equal(response.success, true);
  assert.equal(response.status, "queued");
  assert.equal(response.provider, "postmark");
  assert.match(response.messageId ?? "", /^[\da-f-]{36}$/);
}

function useTarget(): void {
  before(async () => {
    target = await openTarget();
  });

  beforeEach(() => {
    setConfig(target.config);
  });

  after(() => target?.stop());
}

describe("Postmark contract", () => {
  useTarget();

  it("fails when Postmark refuses a message that uses every supported option", async () => {
    assertAccepted(
      await Send({
        to: [TO, { email: "ada@example.com", name: 'Ada "A", Lovelace' }],
        cc: "cc@example.com",
        bcc: ["bcc@example.com"],
        replyTo: ["one@example.com", "two@example.com"],
        subject: "Contract",
        text: "Hello",
        html: '<p>Hello</p><img src="cid:logo">',
        attachments: [
          { filename: "logo.png", content: PNG, cid: "logo", inline: true },
        ],
        messageId: "<contract@example.com>",
        inReplyTo: "<first@example.com>",
        references: ["<first@example.com>", "<second@example.com>"],
        priority: "high",
        tags: ["contract"],
        metadata: { orderId: "12345" },
        tracking: { opens: true, clicks: true },
        providerOptions: { messageStream: "outbound" },
      }),
    );
  });

  it("fails when an attachment kind reaches Postmark as something it refuses", async () => {
    const files = createServer((_, response) => response.end(PNG));
    const url = await listen(files);
    const folder = await mkdtemp(join(tmpdir(), "postmark-"));
    const path = join(folder, "report.txt");
    await writeFile(path, PNG);
    const attachments: Attachment[] = [
      { filename: "buffer.txt", content: PNG },
      {
        filename: "base64.txt",
        content: PNG.toString("base64"),
        encoding: "base64",
      },
      { filename: "path.txt", path },
      { filename: "url.txt", url },
    ];

    const response = await Send({
      to: TO,
      subject: "Files",
      text: "x",
      attachments,
    });
    files.close();
    await rm(folder, { recursive: true });

    assertAccepted(response);
  });

  it("fails when a batch blames the wrong message for a refusal", async () => {
    const result = await SendBatch({
      defaults: { text: "Hello" },
      messages: [
        { to: TO, subject: "0", batchId: "a" },
        { to: "not-an-address", subject: "1", batchId: "b" },
        { to: TO, subject: "2", batchId: "c" },
        { to: TO, subject: "3", batchId: "d", text: "" },
        { to: TO, subject: "4", batchId: "e" },
      ],
    });

    assert.deepEqual(
      result.responses.map(({ batchId, error, index, success }) => [
        index,
        batchId,
        success,
        error?.code,
      ]),
      [
        [0, "a", true, undefined],
        [1, "b", false, "POSTMARK_300"],
        [2, "c", true, undefined],
        [3, "d", false, "POSTMARK_300"],
        [4, "e", true, undefined],
      ],
    );
    assert.deepEqual(
      [result.success, result.total, result.successful, result.failed],
      [false, 5, 3, 2],
    );
  });

  it("fails when an invalid token is reported as anything a retry could fix", async () => {
    setConfig({ ...target.config, serverToken: "wrong-token" });

    const { error, status, success } = await Send({
      to: TO,
      subject: "Token",
      text: "x",
    });

    assert.deepEqual(
      [success, status, error?.code, error?.retryable],
      [false, "failed", "INVALID_API_KEY", false],
    );
  });

  it("fails when maxRecipients is not the last count Postmark accepts", async () => {
    const { maxRecipients = 0 } = await GetCapabilities();
    const crowd = (size: number) =>
      Array.from({ length: size }, (_, index) => `r${index}@example.com`);
    const send = (to: string[]) => Send({ to, subject: "Crowd", text: "x" });

    assertAccepted(await send(crowd(maxRecipients)));
    const refused = await send(crowd(maxRecipients + 1));
    assert.equal(refused.error?.code, "POSTMARK_300");
  });

  it("fails when metadata over Postmark's limits is cut instead of refused", async () => {
    const response = await Send({
      to: TO,
      subject: "Metadata",
      text: "x",
      metadata: { note: "v".repeat(81) },
    });

    assert.equal(response.error?.code, "POSTMARK_300");
    assert.match(response.error?.message ?? "", /80 characters/);
  });
});

describe("Postmark contract for broken text", () => {
  useTarget();

  it("fails when an emoji cut in half in one message fails the others", async () => {
    const half = "\u{1F600}".slice(0, 1);
    const message = { to: TO, subject: "Emoji", text: "\u{1F600} \\ud83d" };

    const { responses } = await SendBatch({
      messages: [
        message,
        { ...message, subject: half },
        { ...message, metadata: { note: `\\${half}` } },
        { ...message, metadata: { [half]: "note" } },
        message,
      ],
    });

    const refused = "INVALID_MESSAGE";
    assert.deepEqual(
      responses.map(({ error }) => error?.code),
      [undefined, refused, refused, refused, undefined],
    );
  });
});

describe("Postmark contract for templates and streams", () => {
  useTarget();

  it("fails when a message to nobody is reported as sent", async () => {
    const response = await Send({ to: [], subject: "Nobody", text: "x" });

    assert.equal(response.error?.code, "POSTMARK_300");
  });

  it("fails when an inline template is not rendered before it is sent", async () => {
    assertAccepted(
      await SendTemplate({
        to: TO,
        subject: "Inline",
        template: { content: "<p>Hello {{ name }}</p>", type: "html" },
        variables: { name: "Ada" },
      }),
    );
  });

  it("fails when an unknown message stream is dropped in favour of the default", async function () {
    if (!target.hasStreamsAndTemplates) this.skip();

    const response = await Send({
      to: TO,
      subject: "Stream",
      text: "x",
      providerOptions: { messageStream: "no-such-stream" },
    });

    assert.equal(response.error?.code, "POSTMARK_1235");
  });

  for (const [kind, read] of [
    ["alias", (one: Target) => one.templateAlias],
    ["numeric ID", (one: Target) => one.templateId],
  ] as const) {
    it(`fails when a hosted template cannot be named by its ${kind}`, async function () {
      const id = read(target);
      if (!id) this.skip();

      assertAccepted(
        await SendTemplate({
          to: TO,
          template: { id },
          variables: { name: "Ada" },
        }),
      );
    });
  }

  it("fails when one recipient of a personalized hosted template is left out", async function () {
    const id = target.templateAlias;
    if (!id) this.skip();

    const response = await SendTemplate({
      to: [TO, "ada@example.com"],
      template: { id },
      recipientVariables: { "ada@example.com": { name: "Ada" } },
    });

    assert.deepEqual([response.success, response.error], [true, undefined]);
  });

  it("fails when an unknown hosted template is reported as sent", async function () {
    if (!target.hasStreamsAndTemplates) this.skip();

    const response = await SendTemplate({
      to: TO,
      template: { id: "no-such-template" },
    });

    assert.equal(response.error?.code, "POSTMARK_1101");
  });
});
