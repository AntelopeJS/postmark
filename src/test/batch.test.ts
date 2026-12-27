import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  type BatchEmailMessage,
  type BatchEmailResponse,
  SendBatch,
} from "@antelopejs/interface-email";

import { useStandIn } from "./use-stand-in";
import { DOCUMENTED_FAULTS, listen } from "./stand-in/server";

function messages(count: number): BatchEmailMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    to: `r${index}@example.com`,
    subject: `Message ${index}`,
    text: "Hello",
    batchId: `id-${index}`,
  }));
}

function codes(result: BatchEmailResponse): (string | undefined)[] {
  return [...new Set(result.responses.map(({ error }) => error?.code))];
}

describe("SendBatch", () => {
  const standIn = useStandIn();

  it("fails when a batch over the limit is sent whole, or one message at a time", async () => {
    const result = await SendBatch({ messages: messages(1201) });

    const { accepted, received } = standIn().api;
    assert.deepEqual(
      received.map(({ path }) => path),
      ["/email/batch", "/email/batch", "/email/batch"],
    );
    assert.deepEqual(
      received.map((request) => request.messages.length).sort((a, b) => a - b),
      [201, 500, 500],
    );
    assert.equal(new Set(accepted.map(({ To }) => To)).size, 1201);
    assert.deepEqual([result.success, result.successful], [true, 1201]);
  });

  it("fails when a failure in a later request is given an index of the first", async () => {
    const batch = messages(1100).map((message, index) =>
      index === 3 || index === 777 || index === 1099
        ? { ...message, to: "inactive@example.com" }
        : message,
    );

    const result = await SendBatch({ messages: batch });

    assert.deepEqual(
      result.responses
        .filter(({ success }) => !success)
        .map(({ batchId, error, index, recipient }) => [
          index,
          batchId,
          recipient,
          error?.code,
        ]),
      [3, 777, 1099].map((index) => [
        index,
        `id-${index}`,
        "inactive@example.com",
        "INACTIVE_RECIPIENT",
      ]),
    );
    assert.deepEqual([result.successful, result.failed], [1097, 3]);
    assert(result.responses.every(({ index }, position) => index === position));
  });

  it("fails when a batch under 500 messages goes over the 50 MB request limit", async () => {
    const content = Buffer.alloc(6_000_000);
    const batch = messages(8).map((message) => ({
      ...message,
      attachments: [{ filename: "a.txt", content }],
    }));

    const result = await SendBatch({ messages: batch });

    assert.equal(result.successful, 8);
    assert.deepEqual(
      standIn()
        .api.received.map((request) => request.messages.length)
        .sort((a, b) => a - b),
      [2, 6],
    );
  });

  it("fails when an option Postmark cannot honour in one message stops the others", async () => {
    const [first, second, third] = messages(3);
    assert(first && second && third);

    const result = await SendBatch({
      messages: [first, { ...second, tags: ["a", "b"] }, third],
    });

    assert.deepEqual(
      result.responses.map(({ error }) => error?.code),
      [undefined, "UNSUPPORTED_OPTION", undefined],
    );
    assert.equal(standIn().api.accepted.length, 2);
  });

  it("fails when defaults override a message, or a shared attachment is fetched per message", async () => {
    let downloads = 0;
    const files = createServer((_, response) => {
      downloads += 1;
      response.end("shared");
    });
    const url = await listen(files);

    await SendBatch({
      defaults: {
        from: "news@example.com",
        subject: "Default",
        tags: ["news"],
        attachments: [{ filename: "a.txt", url }],
      },
      messages: [
        {
          to: "a@example.com",
          subject: "Own",
          text: "x",
          from: "a@example.com",
        },
        ...messages(30),
      ],
    });
    files.close();

    const [own, other] = standIn().api.accepted;
    assert.deepEqual(
      [own?.From, own?.Subject, own?.Tag],
      ["a@example.com", "Own", "news"],
    );
    assert.equal(other?.From, "news@example.com");
    assert.equal(downloads, 1);
  });

  it("fails when an option left undefined on a message erases the default", async () => {
    await SendBatch({
      defaults: { from: "news@example.com", tags: ["news"] },
      messages: messages(1).map((message) => ({
        ...message,
        from: undefined,
        tags: undefined,
      })),
    });

    const [sent] = standIn().api.accepted;
    assert.deepEqual([sent?.From, sent?.Tag], ["news@example.com", "news"]);
  });
});

describe("SendBatch when a request fails", () => {
  const standIn = useStandIn();

  it("fails when continueOnError false sends a message after the first failure", async () => {
    const batch = messages(4);
    batch[1] = { ...batch[1], to: "inactive@example.com", subject: "1" };

    const result = await SendBatch({ messages: batch, continueOnError: false });

    assert.deepEqual(
      result.responses.map(({ error }) => error?.code),
      [undefined, "INACTIVE_RECIPIENT", "NOT_SENT", "NOT_SENT"],
    );
    assert.equal(standIn().api.received.length, 2);
  });

  it("fails when messages of an unanswered request are retried or called unsent", async () => {
    standIn().configure({ maxConnections: 2 });
    standIn().api.failNext({ kind: "drop" });

    const result = await SendBatch({ messages: messages(1000) });

    const { accepted, received } = standIn().api;
    assert.equal(received.length, 1);
    assert.equal(accepted.length, 500);
    const at = (index: number) => {
      const response = result.responses[index];
      return [
        response?.status,
        response?.error?.code,
        response?.error?.retryable,
      ];
    };
    assert.deepEqual(at(0), ["unknown", "UNKNOWN_OUTCOME", false]);
    assert.deepEqual(at(499), ["unknown", "UNKNOWN_OUTCOME", false]);
    assert.deepEqual(at(500), ["failed", "NOT_SENT", true]);
    assert.deepEqual(at(999), ["failed", "NOT_SENT", true]);
  });

  it("fails when a batch keeps calling an API that refuses every request", async () => {
    const { api, configure } = standIn();
    configure({ serverToken: "wrong", maxConnections: 2 });
    const refused = await SendBatch({ messages: messages(5000) });
    assert.deepEqual(codes(refused), ["INVALID_API_KEY"]);
    assert.equal(api.received.length, 1);

    configure({ maxConnections: 2 });
    api.failAlways(DOCUMENTED_FAULTS.maintenance.fault);
    const offline = await SendBatch({ messages: messages(5000) });
    assert.deepEqual(codes(offline), ["SERVICE_UNAVAILABLE"]);
    assert.equal(api.received.length, 2);
  });

  it("fails when Postmark leaves a message out of its answer and it counts as sent", async () => {
    standIn().api.failNext({
      kind: "answer",
      status: 200,
      body: '[{"ErrorCode":0,"Message":"OK","MessageID":"only-one"}]',
    });

    const result = await SendBatch({ messages: messages(2) });

    assert.deepEqual(
      result.responses.map(({ status }) => status),
      ["queued", "unknown"],
    );
  });
});
