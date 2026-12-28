import assert from "node:assert/strict";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { setFlagsFromString } from "node:v8";
import { Send, SendBatch } from "@antelopejs/interface-email";

import { useStandIn } from "./use-stand-in";
import { DOCUMENTED_FAULTS, listen } from "./stand-in/server";
import { construct } from "../index";

const MESSAGE = { to: "receiver@example.com", subject: "Hi", text: "Hello" };
const TIMEOUT_MS = 300;
const SLACK_MS = 2000;

async function timed<T>(run: () => Promise<T>): Promise<[T, number]> {
  const startedAt = performance.now();
  const result = await run();
  return [result, performance.now() - startedAt];
}

function sendMany(count: number) {
  return Promise.all(Array.from({ length: count }, () => Send(MESSAGE)));
}

function isFunction(value: unknown): value is () => void {
  return typeof value === "function";
}

function liveHeapBytes(): number {
  setFlagsFromString("--expose-gc");
  const collect: unknown = runInNewContext("gc");
  assert(isFunction(collect));
  collect();
  return process.memoryUsage().heapUsed;
}

describe("Configuration limits", () => {
  const MAX_TIMER_MS = 2_147_483_647;
  const standIn = useStandIn();

  for (const [key, values] of [
    ["timeoutMs", [0, -1, 1.5, Number.NaN, MAX_TIMER_MS + 1]],
    ["maxConnections", [0, -1, 1.5, Number.NaN]],
  ] as const) {
    it(`fails when a ${key} no send can work with is accepted at the start`, async () => {
      for (const value of values) {
        await assert.rejects(
          construct({ serverToken: "token", [key]: value }),
          new RegExp(`${key} must be a whole number from 1 to `),
          `${key}: ${value}`,
        );
      }
    });
  }

  it("fails when the longest timeout or a single connection is refused", async () => {
    standIn().configure({ timeoutMs: MAX_TIMER_MS, maxConnections: 1 });

    const { success } = await Send(MESSAGE);

    assert(success);
  });
});

describe("Connections", () => {
  const standIn = useStandIn();

  it("fails when sends one after the other open a connection each", async () => {
    for (let index = 0; index < 20; index += 1) {
      await Send(MESSAGE);
    }

    const { received } = standIn().api;
    assert.equal(received.length, 20);
    assert.equal(new Set(received.map(({ connection }) => connection)).size, 1);
  });

  it("fails when a burst opens more connections than Postmark allows one IP", async () => {
    standIn().api.latencyMs = 5;

    const responses = await sendMany(200);

    assert(responses.every(({ success }) => success));
    assert.equal(standIn().api.peakConnections, 10);
    const { received } = standIn().api;
    assert.equal(
      new Set(received.map(({ connection }) => connection)).size,
      10,
    );
  });

  it("fails when a batch takes every connection and holds up single sends", async () => {
    standIn().api.latencyMs = 50;

    await SendBatch({
      messages: Array.from({ length: 5000 }, () => MESSAGE),
    });

    assert.equal(standIn().api.peakConnections, 5);
  });
});

describe("Memory", () => {
  const standIn = useStandIn();

  it("fails when an answered send stays in memory until its timeout", async () => {
    const forgetful = createHttpServer((request, response) => {
      request.resume().on("end", () => {
        response.end('{"ErrorCode":0,"Message":"OK"}');
      });
    });
    standIn().configure({ baseUrl: await listen(forgetful) });
    const before = liveHeapBytes();

    for (let index = 0; index < 40; index += 1) {
      const text = String(index % 10).repeat(1_000_000);
      const { success } = await Send({ ...MESSAGE, text });
      assert(success);
    }

    const grown = liveHeapBytes() - before;
    forgetful.close();
    assert(grown < 10_000_000, `40 MB of sends left ${grown} bytes`);
  });
});

describe("Failing API", () => {
  const standIn = useStandIn();

  it("fails when a message Postmark refused for its rate is not sent again", async () => {
    const { fault } = DOCUMENTED_FAULTS.rateLimited;
    standIn().api.failNext(fault, fault);

    const response = await Send(MESSAGE);

    assert.equal(response.success, true);
    assert.equal(standIn().api.received.length, 3);
    assert.equal(standIn().api.accepted.length, 1);
  });

  it("fails when a lasting rate limit is retried forever", async () => {
    standIn().api.failAlways(DOCUMENTED_FAULTS.rateLimited.fault);

    const { error, status } = await Send(MESSAGE);

    assert.deepEqual(
      [status, error?.code, error?.retryable],
      ["failed", "RATE_LIMITED", true],
    );
    assert.equal(standIn().api.received.length, 3);
  });

  it("fails when the wait after a rate limit outlives the timeout", async () => {
    standIn().configure({ timeoutMs: TIMEOUT_MS });
    standIn().api.failAlways(DOCUMENTED_FAULTS.rateLimited.fault);

    const [response, elapsed] = await timed(() => Send(MESSAGE));

    assert.equal(response.error?.code, "RATE_LIMITED");
    assert.equal(standIn().api.received.length, 1);
    assert(elapsed < TIMEOUT_MS + SLACK_MS, `took ${elapsed} ms`);
  });

  for (const [name, fault] of [
    ["a dropped connection", { kind: "drop" }],
    ["a server error", DOCUMENTED_FAULTS.serverError.fault],
    ["a gateway error page", { kind: "answer", status: 502, body: "<html>" }],
    ["an unreadable success", { kind: "answer", status: 200, body: "{" }],
  ] as const) {
    it(`fails when ${name} is retried, or reported as a clean failure`, async () => {
      standIn().api.failNext(fault);

      const { error, status, success } = await Send(MESSAGE);

      assert.deepEqual(
        [success, status, error?.code, error?.retryable],
        [false, "unknown", "UNKNOWN_OUTCOME", false],
      );
      assert.equal(standIn().api.received.length, 1);
    });
  }

  it("fails when planned maintenance is reported as an unknown outcome", async () => {
    standIn().api.failNext(DOCUMENTED_FAULTS.maintenance.fault);

    const { error, status } = await Send(MESSAGE);

    assert.deepEqual(
      [status, error?.code, error?.retryable],
      ["failed", "SERVICE_UNAVAILABLE", true],
    );
  });

  it("fails when a silent API holds a send, or the sends queued behind it, past the timeout", async () => {
    standIn().configure({ timeoutMs: TIMEOUT_MS, maxConnections: 1 });
    standIn().api.failAlways({ kind: "hang" });

    const [[first, queued], elapsed] = await timed(() => sendMany(2));

    assert.equal(first?.error?.code, "UNKNOWN_OUTCOME");
    assert.deepEqual(
      [queued?.error?.code, queued?.error?.retryable],
      ["NOT_SENT", true],
    );
    assert.equal(standIn().api.accepted.length, 1);
    assert(elapsed < TIMEOUT_MS + SLACK_MS, `took ${elapsed} ms`);
  });

  it("fails when a rate-limited send that queues again waits for a newer one to expire", async () => {
    standIn().configure({ timeoutMs: 1000, maxConnections: 1 });
    standIn().api.failNext(DOCUMENTED_FAULTS.rateLimited.fault);
    standIn().api.failAlways({ kind: "hang" });
    const settled: string[] = [];

    const older = Send(MESSAGE).then(() => settled.push("older"));
    await delay(400);
    const newer = Send(MESSAGE).then(() => settled.push("newer"));
    await Promise.all([older, newer]);

    assert.deepEqual(settled, ["older", "newer"]);
  });

  it("fails when a silent API holds a batch for one timeout per request", async () => {
    standIn().configure({ timeoutMs: TIMEOUT_MS });
    standIn().api.failAlways({ kind: "hang" });

    const [result, elapsed] = await timed(() =>
      SendBatch({ messages: Array.from({ length: 20_000 }, () => MESSAGE) }),
    );

    assert.equal(result.failed, 20_000);
    assert.equal(standIn().api.received.length, 5);
    assert(elapsed < TIMEOUT_MS + SLACK_MS, `took ${elapsed} ms`);
  });

  it("fails when an unreachable API is reported as an unknown outcome", async () => {
    standIn().configure({ baseUrl: "http://127.0.0.1:1" });

    const { error, status } = await Send(MESSAGE);

    assert.deepEqual(
      [status, error?.code, error?.retryable],
      ["failed", "NOT_SENT", true],
    );
  });

  it("fails when a token no request can carry stops the first send instead of the start", async () => {
    await assert.rejects(construct({ serverToken: "token\n" }), {
      code: "ERR_INVALID_CHAR",
    });
  });

  it("fails when a refused TLS handshake is reported as an unknown outcome", async () => {
    const plain = createServer((socket) => socket.end("not TLS"));
    const url = await listen(plain);
    standIn().configure({ baseUrl: url.replace("http:", "https:") });

    const { error } = await Send(MESSAGE);
    plain.close();

    assert.equal(error?.code, "NOT_SENT");
  });
});
