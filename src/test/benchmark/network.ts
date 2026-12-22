import net from "node:net";
import tls from "node:tls";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";

import { StandIn, listen } from "../stand-in/server";

/**
 * From an Amp orb on 2026-12-22, `curl` took 118 ms to open a TCP and TLS 1.3 connection to
 * api.postmarkapp.com, which is two round trips, then 58 ms per request.
 */
export const ROUND_TRIP_MS = 50;
export const API_MS = 8;

export interface SlowPostmark {
  api: StandIn;
  baseUrl: string;
  certificatePath: string;
  connections: { open: number; opened: number; peak: number };
  close: () => Promise<void>;
}

const NO_DELAY = { noDelay: true };

function connect(port: number): net.Socket {
  return net.connect({ port, host: "127.0.0.1", ...NO_DELAY });
}

function delayBytes(
  source: net.Socket,
  target: net.Socket,
  firstExtraMs = 0,
): void {
  let extraMs = firstExtraMs;
  source.on("data", (chunk) => {
    setTimeout(() => target.write(chunk), ROUND_TRIP_MS / 2 + extraMs);
    extraMs = 0;
  });
  source.on("end", () => setTimeout(() => target.end(), ROUND_TRIP_MS / 2));
  source.on("error", () => target.destroy());
}

function createCertificate(keyPath: string, certificatePath: string): void {
  const subject = "/CN=localhost -addext subjectAltName=DNS:localhost";
  const options = `req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj ${subject}`;
  execFileSync(
    "openssl",
    [...options.split(" "), "-keyout", keyPath, "-out", certificatePath],
    { stdio: "ignore" },
  );
}

export async function startSlowPostmark(): Promise<SlowPostmark> {
  const folder = await mkdtemp(join(tmpdir(), "postmark-benchmark-"));
  const keyPath = join(folder, "key.pem");
  const certificatePath = join(folder, "certificate.pem");
  createCertificate(keyPath, certificatePath);

  const api = new StandIn();
  api.latencyMs = API_MS;
  const apiPort = Number(new URL(await api.start()).port);
  const credentials = {
    ...NO_DELAY,
    key: await readFile(keyPath),
    cert: await readFile(certificatePath),
  };
  const secure = tls.createServer(credentials, (socket) => {
    const upstream = connect(apiPort);
    socket.pipe(upstream).pipe(socket);
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
  });
  const securePort = Number(new URL(await listen(secure)).port);

  const connections = { open: 0, opened: 0, peak: 0 };
  const network = net.createServer(NO_DELAY, (client) => {
    connections.open += 1;
    connections.opened += 1;
    connections.peak = Math.max(connections.peak, connections.open);
    client.on("close", () => {
      connections.open -= 1;
    });
    const server = connect(securePort);
    delayBytes(client, server, ROUND_TRIP_MS);
    delayBytes(server, client);
  });
  const { port } = new URL(await listen(network));

  return {
    api,
    certificatePath,
    connections,
    baseUrl: `https://localhost:${port}`,
    async close() {
      network.close();
      secure.close();
      await api.stop();
      await rm(folder, { recursive: true });
    },
  };
}
