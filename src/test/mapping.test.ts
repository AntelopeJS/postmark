import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  type EmailParams,
  GetCapabilities,
  Send,
  SendTemplate,
  type TemplateEmailParams,
} from "@antelopejs/interface-email";

import { listen } from "./stand-in/server";
import { useStandIn } from "./use-stand-in";

const TO = "receiver@example.com";
const FROM = '"Suite" <sender@example.com>';
const BASE = { to: TO, subject: "Hi", text: "Hello" } satisfies EmailParams;

describe("What Postmark receives", () => {
  const standIn = useStandIn();
  const lastMessage = () => standIn().api.received.at(-1)?.messages[0];

  it("fails when Send loses or renames an option", async () => {
    await Send({
      ...BASE,
      to: [TO, { email: "ada@example.com", name: 'Ada "A", L' }],
      cc: "cc@example.com",
      bcc: "bcc@example.com",
      replyTo: ["one@example.com", "two@example.com"],
      html: "<p>Hello</p>",
      messageId: "<own@example.com>",
      inReplyTo: "<first@example.com>",
      references: ["<first@example.com>", "<second@example.com>"],
      priority: "high",
      tags: ["welcome"],
      metadata: { orderId: "12345" },
      tracking: { opens: true, clicks: false },
      providerOptions: { messageStream: "broadcast" },
    });

    assert.deepEqual(lastMessage(), {
      From: FROM,
      To: `${TO},"Ada \\"A\\", L" <ada@example.com>`,
      Cc: "cc@example.com",
      Bcc: "bcc@example.com",
      ReplyTo: "one@example.com,two@example.com",
      Subject: "Hi",
      TextBody: "Hello",
      HtmlBody: "<p>Hello</p>",
      Tag: "welcome",
      Metadata: { orderId: "12345" },
      MessageStream: "broadcast",
      TrackOpens: true,
      TrackLinks: "None",
      Headers: [
        { Name: "X-Priority", Value: "1" },
        { Name: "Importance", Value: "high" },
        { Name: "Message-ID", Value: "<own@example.com>" },
        { Name: "In-Reply-To", Value: "<first@example.com>" },
        {
          Name: "References",
          Value: "<first@example.com> <second@example.com>",
        },
      ],
    });
  });

  it("fails when a plain message sets options the caller left to the server", async () => {
    await Send(BASE);

    assert.deepEqual(lastMessage(), {
      From: FROM,
      To: TO,
      Subject: "Hi",
      TextBody: "Hello",
    });
  });

  it("fails when tracking.disabled leaves a tracker on", async () => {
    await Send({ ...BASE, tracking: { disabled: true, opens: true } });

    const sent = lastMessage();
    assert.deepEqual(sent, { ...sent, TrackOpens: false, TrackLinks: "None" });
  });

  it("fails when the configured stream wins over the message's, or is ignored", async () => {
    standIn().configure({ messageStream: "broadcast" });
    await Send(BASE);
    assert.equal(lastMessage()?.MessageStream, "broadcast");

    await Send({ ...BASE, providerOptions: { messageStream: "outbound" } });
    assert.equal(lastMessage()?.MessageStream, "outbound");
  });

  it("fails when an attachment kind loses its bytes, type or content ID", async () => {
    const bytes = Buffer.from([0, 255, 128, 10]);
    const files = createServer((_, response) => response.end(bytes));
    const url = await listen(files);
    await Send({
      ...BASE,
      attachments: [
        { filename: "a", content: bytes, contentType: "image/png", cid: "a" },
        { filename: "b", content: "AP+ACg==", encoding: "base64" },
        { filename: "c", path: "package.json" },
        { filename: "d", url },
      ],
    });
    files.close();

    const attachments = lastMessage()?.Attachments ?? [];
    const ContentType = "application/octet-stream";
    assert.deepEqual(attachments[0], {
      Name: "a",
      Content: "AP+ACg==",
      ContentType: "image/png",
      ContentID: "cid:a",
    });
    assert.deepEqual(attachments[1], {
      Name: "b",
      Content: "AP+ACg==",
      ContentType,
    });
    assert.match(
      Buffer.from(attachments[2]?.Content ?? "", "base64").toString(),
      /"name": "@antelopejs\/postmark"/,
    );
    assert.deepEqual(attachments[3], {
      Name: "d",
      Content: "AP+ACg==",
      ContentType,
    });
  });
});

describe("Attachments with a source left undefined", () => {
  const standIn = useStandIn();

  it("fails when the undefined source is read instead of the given one", async () => {
    const files = createServer((_, response) => response.end("from url"));
    const url = await listen(files);
    const content = Buffer.from("from content");
    const attachments = [
      { filename: "a", content, url: undefined },
      { filename: "b", content, path: undefined },
      { filename: "c", url, path: undefined },
    ];

    const response = await Send({ ...BASE, attachments });
    files.close();

    assert.equal(response.error, undefined);
    const [sent] = standIn().api.accepted;
    assert.deepEqual(
      sent?.Attachments?.map(({ Content }) =>
        Buffer.from(Content ?? "", "base64").toString(),
      ),
      ["from content", "from content", "from url"],
    );
  });
});

describe("What Postmark receives for a template", () => {
  const standIn = useStandIn();
  const lastMessage = () => standIn().api.received.at(-1)?.messages[0];

  it("fails when a hosted template is named by the wrong field, or without its model", async () => {
    await SendTemplate({ to: TO, template: { id: "1234" } });
    assert.deepEqual(lastMessage(), {
      From: FROM,
      To: TO,
      TemplateId: 1234,
      TemplateModel: {},
    });

    await SendTemplate({
      to: TO,
      template: { id: "welcome" },
      variables: { user: { name: "Ada" } },
    });
    assert.deepEqual(lastMessage(), {
      From: FROM,
      To: TO,
      TemplateAlias: "welcome",
      TemplateModel: { user: { name: "Ada" } },
    });
    assert.equal(standIn().api.received.at(-1)?.path, "/email/withTemplate");
  });

  it("fails when an inline template is rendered into the wrong body", async () => {
    const params = { to: TO, subject: "Hi", variables: { name: "Ada" } };
    await SendTemplate({
      ...params,
      template: { content: "Hello {{ name }}", type: "text" },
    });
    assert.deepEqual(lastMessage(), {
      From: FROM,
      To: TO,
      Subject: "Hi",
      TextBody: "Hello Ada",
    });

    await SendTemplate({
      ...params,
      template: { content: "<b>{{ name }}</b>", type: "html" },
    });
    assert.equal(lastMessage()?.HtmlBody, "<b>Ada</b>");
  });

  it("fails when an inline template with an undefined id is taken for a hosted one", async () => {
    const template = { content: "Hello", type: "text", id: undefined } as const;

    const response = await SendTemplate({ to: TO, subject: "Hi", template });

    assert.equal(response.error, undefined);
    assert.equal(standIn().api.received[0]?.path, "/email");
    assert.equal(lastMessage()?.TextBody, "Hello");
  });
});

describe("Personalized templates", () => {
  const standIn = useStandIn();
  const params: TemplateEmailParams = {
    to: ["ada@example.com", "bob@example.com"],
    template: { id: "welcome" },
    variables: { week: "12", name: "you" },
    recipientVariables: { "ada@example.com": { name: "Ada" } },
  };

  it("fails when a recipient gets another one's variables, or a request of its own", async () => {
    const response = await SendTemplate(params);

    assert.equal(response.success, true);
    assert.equal(standIn().api.received.length, 1);
    assert.equal(standIn().api.received[0]?.path, "/email/batchWithTemplates");
    assert.deepEqual(
      standIn().api.accepted.map(({ TemplateModel, To }) => [
        To,
        TemplateModel,
      ]),
      [
        ["ada@example.com", { week: "12", name: "Ada" }],
        ["bob@example.com", { week: "12", name: "you" }],
      ],
    );
  });

  it("fails when a recipient variable left undefined blanks the shared one", async () => {
    await SendTemplate({
      ...params,
      recipientVariables: {
        "ada@example.com": { name: undefined, week: "13" },
        "bob@example.com": { name: "Bob" },
      },
    });

    assert.deepEqual(
      standIn().api.accepted.map(({ TemplateModel }) => TemplateModel),
      [
        { week: "13", name: "you" },
        { week: "12", name: "Bob" },
      ],
    );
  });

  it("fails when a partial failure looks like a success, or like something to retry", async () => {
    const response = await SendTemplate({
      ...params,
      to: ["ada@example.com", "inactive@example.com"],
    });

    assert.deepEqual(
      [response.success, response.error?.code, response.error?.retryable],
      [false, "PARTIAL_FAILURE", false],
    );
    assert.match(
      response.error?.message ?? "",
      /^1 of 2 messages failed\. inactive@example\.com: You tried/,
    );
  });

  it("fails when variables for an address that is not a recipient go unnoticed", async () => {
    const response = await SendTemplate({
      ...params,
      recipientVariables: { "Ada@example.com": { name: "Ada" } },
    });

    assert.equal(response.error?.code, "INVALID_RECIPIENT_VARIABLES");
    assert.equal(standIn().api.received.length, 0);
  });
});

describe("Options Postmark cannot honour", () => {
  const standIn = useStandIn();
  const hosted = { to: TO, template: { id: "welcome" } };

  const cases: [string, () => ReturnType<typeof Send>][] = [
    [
      "schedule",
      () => Send({ ...BASE, schedule: { sendAt: "2027-01-01T00:00:00Z" } }),
    ],
    ["tags", () => Send({ ...BASE, tags: ["one", "two"] })],
    [
      "tracking.trackingDomain",
      () => Send({ ...BASE, tracking: { trackingDomain: "t.example.com" } }),
    ],
    [
      "providerOptions.ipPool",
      () => Send({ ...BASE, providerOptions: { ipPool: "main" } }),
    ],
    [
      "providerOptions.messageStream",
      () => Send({ ...BASE, providerOptions: { messageStream: 7 } }),
    ],
    ["subject", () => SendTemplate({ ...hosted, subject: "Override" })],
    [
      "template.version",
      () =>
        SendTemplate({ ...hosted, template: { id: "welcome", version: "3" } }),
    ],
  ];

  for (const [field, send] of cases) {
    it(`fails when ${field} is dropped and the message sent without it`, async () => {
      const { error, success } = await send();

      assert.deepEqual(
        [success, error?.code, error?.field, error?.retryable],
        [false, "UNSUPPORTED_OPTION", field, false],
      );
      assert.equal(standIn().api.received.length, 0);
    });
  }

  it("fails when GetCapabilities claims a feature Send refuses, or hides one it applies", async () => {
    const { features } = await GetCapabilities();

    assert.deepEqual(features, {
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
    });
  });
});

describe("Messages refused before they are sent", () => {
  const standIn = useStandIn();

  it("fails when one address can carry a second recipient past the whitelist", async () => {
    standIn().configure({ emailWhitelist: ["@example\\.com$"] });

    const response = await Send({
      ...BASE,
      to: "victim@elsewhere.org,me@example.com",
    });

    assert.equal(response.error?.code, "INVALID_ADDRESS");
    assert.equal(standIn().api.received.length, 0);
  });

  it("fails when the whitelist drops an address the module cannot read, and reports a success", async () => {
    standIn().configure({ emailWhitelist: ["@example\\.com$"] });
    const named = "Ada <ada@example.com>";

    const responses = [
      await Send({ ...BASE, to: named }),
      await Send({ ...BASE, cc: named }),
      await Send({ ...BASE, bcc: named }),
    ];

    assert.deepEqual(
      responses.map(({ error, success }) => [
        success,
        error?.code,
        error?.field,
      ]),
      [
        [false, "INVALID_ADDRESS", "to"],
        [false, "INVALID_ADDRESS", "cc"],
        [false, "INVALID_ADDRESS", "bcc"],
      ],
    );
    assert.equal(standIn().api.received.length, 0);
  });

  it("fails when a display name can add a header to the message", async () => {
    const name = "Ada\r\nBcc: victim@elsewhere.org";

    const response = await Send({ ...BASE, to: { email: TO, name } });

    assert.equal(response.error?.code, "INVALID_ADDRESS");
    assert.equal(standIn().api.received.length, 0);
  });

  it("fails when the whitelist lets a copy through, or sends to nobody", async () => {
    standIn().configure({ emailWhitelist: ["@example\\.com$"] });

    await Send({ ...BASE, cc: "a@elsewhere.org", bcc: "b@example.com" });
    const [sent] = standIn().api.accepted;
    assert.deepEqual(
      [sent?.To, sent?.Cc, sent?.Bcc],
      [TO, undefined, "b@example.com"],
    );

    const skipped = await Send({ ...BASE, to: "a@elsewhere.org" });
    assert.deepEqual([skipped.success, skipped.messageId], [true, undefined]);
    assert.equal(standIn().api.received.length, 1);
  });

  it("fails when a message goes out without a sender", async () => {
    standIn().configure({ defaultSender: undefined });

    const response = await Send(BASE);

    assert.equal(response.error?.code, "MISSING_SENDER");
    assert.equal(standIn().api.received.length, 0);
  });

  it("fails when a download follows a redirect", async () => {
    const requested: (string | undefined)[] = [];
    const files = createServer(({ url }, response) => {
      requested.push(url);
      if (url === "/moved") response.writeHead(302, { location: "/file" });
      response.end("file");
    });
    const url = `${await listen(files)}/moved`;

    const response = await Send({
      ...BASE,
      attachments: [{ filename: "a.txt", url }],
    });
    files.close();

    assert.equal(response.error?.code, "ATTACHMENT_FAILED");
    assert.match(response.error.message, /HTTP 302/);
    assert.deepEqual(requested, ["/moved"]);
    assert.equal(standIn().api.received.length, 0);
  });

  it("fails when a download that can never succeed is reported as retryable, or a passing failure as final", async () => {
    const files = createServer(({ url }, response) => {
      response.writeHead(Number(url?.slice(1))).end();
    });
    const origin = await listen(files);
    const cases: [string, boolean][] = [
      [`${origin}/302`, false],
      [`${origin}/404`, false],
      ["not a url", false],
      ["ftp://127.0.0.1/a.txt", false],
      [`${origin}/408`, true],
      [`${origin}/429`, true],
      [`${origin}/500`, true],
      ["http://127.0.0.1:1/gone.txt", true],
    ];

    const results: [string, boolean | undefined][] = [];
    for (const [url] of cases) {
      const attachments = [{ filename: "a.txt", url }];
      const { error } = await Send({ ...BASE, attachments });
      results.push([url, error?.retryable]);
    }
    files.close();

    assert.deepEqual(results, cases);
  });

  it("fails when a message goes out without an attachment that could not be read", async () => {
    const attachments = [
      { filename: "gone.txt", path: "no/such/file" },
      { filename: "gone.txt", url: "http://127.0.0.1:1/gone.txt" },
      { filename: "big.txt", path: "/dev/zero" },
    ];

    for (const attachment of attachments) {
      const response = await Send({ ...BASE, attachments: [attachment] });
      assert.equal(response.error?.code, "ATTACHMENT_FAILED");
    }
    const inline = {
      filename: "logo.png",
      content: Buffer.from("x"),
      inline: true,
    };
    const response = await Send({ ...BASE, attachments: [inline] });
    assert.equal(response.error?.code, "INVALID_ATTACHMENT");
    assert.equal(standIn().api.received.length, 0);
  });
});
