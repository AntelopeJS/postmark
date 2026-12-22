import { promisify } from "node:util";
import { execFile } from "node:child_process";

import { SCENARIOS, type Scenario } from "./sides";
import {
  API_MS,
  ROUND_TRIP_MS,
  type SlowPostmark,
  startSlowPostmark,
} from "./network";

interface ClientRun {
  accepted: number;
  cpuMs: number;
  elapsedMs: number;
}

interface Run extends ClientRun {
  opened: number;
  peak: number;
}

const RUNS = 7;

function isClientRun(value: unknown): value is ClientRun {
  return (
    typeof value === "object" &&
    value !== null &&
    "accepted" in value &&
    typeof value.accepted === "number" &&
    "cpuMs" in value &&
    typeof value.cpuMs === "number" &&
    "elapsedMs" in value &&
    typeof value.elapsedMs === "number"
  );
}

async function runClient(
  title: string,
  side: string,
  baseUrl: string,
): Promise<void> {
  const scenario = SCENARIOS.find((one) => one.title === title);
  if (!scenario) throw new Error(`No scenario named ${title}`);

  const cpu = process.cpuUsage();
  const startedAt = performance.now();
  const accepted = await scenario.run(side, baseUrl);
  const elapsedMs = performance.now() - startedAt;
  const { system, user } = process.cpuUsage(cpu);
  const run: ClientRun = { accepted, elapsedMs, cpuMs: (system + user) / 1000 };
  process.stdout.write(JSON.stringify(run));
}

async function measure(
  { messages, title }: Scenario,
  side: string,
  { api, baseUrl, certificatePath, connections }: SlowPostmark,
): Promise<Run> {
  const acceptedBefore = api.accepted.length;
  connections.opened = 0;
  connections.peak = connections.open;

  const { stdout } = await promisify(execFile)(
    process.execPath,
    [__filename, title, side, baseUrl],
    { env: { ...process.env, NODE_EXTRA_CA_CERTS: certificatePath } },
  );
  const run: unknown = JSON.parse(stdout);
  const received = api.accepted.length - acceptedBefore;
  if (!isClientRun(run) || run.accepted !== messages || received !== messages) {
    throw new Error(
      `${title}, ${side}: Postmark received ${received} of ${messages} messages, and the client answered ${stdout}`,
    );
  }
  return { ...run, opened: connections.opened, peak: connections.peak };
}

function summarize(values: number[]): string {
  const sorted = values.map(Math.round).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  return `${median} (${sorted[0]} to ${sorted.at(-1)})`;
}

async function compare(
  scenario: Scenario,
  postmark: SlowPostmark,
): Promise<void> {
  const runs = new Map<string, Run[]>(scenario.sides.map((side) => [side, []]));
  for (let round = 0; round < RUNS; round += 1) {
    for (const [side, done] of runs) {
      done.push(await measure(scenario, side, postmark));
    }
  }

  const rows = [...runs].map(([side, done]) =>
    [
      side,
      summarize(done.map(({ elapsedMs }) => elapsedMs)),
      summarize(done.map(({ cpuMs }) => cpuMs)),
      summarize(done.map(({ opened }) => opened)),
      summarize(done.map(({ peak }) => peak)),
    ].join(" | "),
  );
  process.stdout.write(
    `\n${scenario.title}\n\n| | Elapsed ms | Client CPU ms | Connections opened | Most open at once |\n| --- | --- | --- | --- | --- |\n| ${rows.join(" |\n| ")} |\n`,
  );
}

async function runBenchmark(): Promise<void> {
  const postmark = await startSlowPostmark();
  process.stdout.write(
    `Node ${process.version}, median (range) of ${RUNS} runs per side, ${ROUND_TRIP_MS} ms round trip, ${API_MS} ms in the API\n`,
  );
  for (const scenario of SCENARIOS) {
    await compare(scenario, postmark);
  }
  await postmark.close();
}

const [title, side, baseUrl] = process.argv.slice(2);
void (title && side && baseUrl
  ? runClient(title, side, baseUrl)
  : runBenchmark());
