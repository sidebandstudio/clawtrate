// The sender on Node: the handler served by `node:http`, its addresses kept in `node:sqlite`, and
// APNs's key and ids read from the environment at start. Run as a program, it starts with the
// process's environment and says on which port it listens.
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { createApns, type ApnsKey } from "./apns.ts";
import { createHandler, type Handler } from "./handler.ts";
import { openStore } from "./store.ts";

/** The settings a start needs, each named in the line that refuses a start without it. */
export const REQUIRED_SETTINGS = [
  "CLAWTRATE_PUSH_APNS_KEY_FILE",
  "CLAWTRATE_PUSH_APNS_KEY_ID",
  "CLAWTRATE_PUSH_APNS_TEAM_ID",
  "CLAWTRATE_PUSH_DATABASE",
] as const;
/** A stand-in APNs for both environments, for local runs: https, or http to a loopback literal. */
export const APNS_ORIGIN_SETTING = "CLAWTRATE_PUSH_APNS_ORIGIN";
export const PORT_SETTING = "CLAWTRATE_PUSH_PORT";
export const DEFAULT_PORT = 8787;

export class SettingError extends Error {
  override name = "SettingError";
}

export interface RunningSender {
  port: number;
  close(): Promise<void>;
}

function setting(env: NodeJS.ProcessEnv, name: (typeof REQUIRED_SETTINGS)[number]): string {
  const value = env[name]?.trim();
  if (!value) throw new SettingError(`${name} is not set; the push sender can't start without it.`);
  return value;
}

function standInOrigin(value: string): string {
  const url = URL.parse(value);
  if (
    url?.protocol === "https:" ||
    (url?.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))
  )
    return url.origin;
  throw new SettingError(`${APNS_ORIGIN_SETTING} must be https, or http to a loopback address.`);
}

function toRequest(request: IncomingMessage): Request {
  return new Request(new URL(request.url ?? "/", "http://sender.invalid"), {
    method: "POST",
    headers: Object.entries(request.headers).flatMap(([name, value]) =>
      typeof value === "string" ? [[name, value] as [string, string]] : [],
    ),
    body: Readable.toWeb(request) as ReadableStream,
    duplex: "half",
  });
}

const LOOPBACK_PEERS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * Who a request is from, for the registration limits. Behind the TLS proxy on the same machine,
 * every peer is that proxy, so the phone is the last entry the proxy put in `X-Forwarded-For`
 * (anything before it is what the phone itself sent). A peer that isn't on loopback, or a request
 * with no such header, is its own client.
 */
export function clientOf(peer: string, forwardedFor: string | string[] | undefined): string {
  if (!LOOPBACK_PEERS.has(peer)) return peer;
  const header = Array.isArray(forwardedFor) ? forwardedFor.join(",") : forwardedFor;
  return header?.split(",").at(-1)?.trim() || peer;
}

/** Serves `handler` on loopback at `port` (0 for any free one). */
export function serve(handler: Handler, port: number): Promise<RunningSender> {
  const server = createServer((request, response) => {
    const client = clientOf(request.socket.remoteAddress ?? "", request.headers["x-forwarded-for"]);
    // Both routes take only POST. Answered here, before a `Request` is built: it throws on methods
    // `node:http` still passes on, such as TRACE, and a throw here would stop the process.
    if (request.method !== "POST") {
      response.writeHead(405).end();
      return;
    }
    Promise.resolve()
      .then(() => handler(toRequest(request), client))
      .then(async (answer) => {
        response.writeHead(answer.status, Object.fromEntries(answer.headers));
        response.end(Buffer.from(await answer.arrayBuffer()));
      })
      .catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    // shortcut: loopback only, for a TLS proxy in front; widen once hosting is decided.
    server.listen(port, "127.0.0.1", () =>
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      }),
    );
  });
}

/** Starts the sender from `env`; a missing or unusable setting throws a SettingError naming it. */
export async function startSender(
  env: NodeJS.ProcessEnv,
  log: (line: string) => void,
): Promise<RunningSender> {
  const keyFile = setting(env, "CLAWTRATE_PUSH_APNS_KEY_FILE");
  const keyId = setting(env, "CLAWTRATE_PUSH_APNS_KEY_ID");
  const teamId = setting(env, "CLAWTRATE_PUSH_APNS_TEAM_ID");
  const database = setting(env, "CLAWTRATE_PUSH_DATABASE");
  const originValue = env[APNS_ORIGIN_SETTING]?.trim();
  const origin = originValue ? standInOrigin(originValue) : undefined;
  const portValue = env[PORT_SETTING]?.trim();
  const port = portValue ? Number(portValue) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new SettingError(`${PORT_SETTING} is not a port.`);
  let apns;
  try {
    const key: ApnsKey = { pem: readFileSync(keyFile, "utf8"), keyId, teamId };
    apns = createApns({
      key,
      ...(origin && { origins: { development: origin, production: origin } }),
    });
  } catch {
    throw new SettingError("CLAWTRATE_PUSH_APNS_KEY_FILE names no readable .p8 key.");
  }
  const store = openStore(database);
  const running = await serve(createHandler({ store, apns, log }), port);
  log(`The push sender listens on port ${running.port}.`);
  return {
    port: running.port,
    close: async () => {
      await running.close();
      apns.close();
      store.close();
    },
  };
}

if (import.meta.main) {
  const log = (line: string) => process.stdout.write(`${line}\n`);
  try {
    const running = await startSender(process.env, log);
    for (const signal of ["SIGINT", "SIGTERM"] as const)
      process.once(signal, () => void running.close().then(() => process.exit(0)));
  } catch (error) {
    process.stderr.write(`${error instanceof SettingError ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
