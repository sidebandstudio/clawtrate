// A gateway for the Windows launch check to pair the packaged app with, since no development
// gateway runs on Windows (docs/decisions.md, the Windows job in CI). The test that starts it
// owns it: it listens on loopback, on a port the system picks, until that test closes it. It
// speaks the frames the pinned client expects (`FakeGateway`) and pairs as a gateway in token
// mode does: a new device brings the gateway's token and signs the connect with the key whose
// public half it sends, waits for an approval, and is given a device token; with that token
// alone it connects again. It proves the app's side of pairing, not OpenClaw's.
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import type { EventEmitter } from "node:events";
import { once } from "node:events";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FakeGateway, helloOk, type Reply } from "../packages/core/test/fake-gateway.ts";

/** The parts of `ws` used here, from the desktop app's dependencies: the checkout's root has none. */
type Peer = EventEmitter & { send(data: string): void; terminate(): void };
type Server = EventEmitter & { clients: Set<Peer>; address(): AddressInfo; close(): void };
const { WebSocketServer } = createRequire(
  join(import.meta.dirname, "../apps/desktop/package.json"),
)("ws") as { WebSocketServer: new (options: { host: string; port: number }) => Server };

/** A connect's params, as the app sent them. */
export type Connect = {
  client?: { id?: string; mode?: string; platform?: string; deviceFamily?: string };
  role?: string;
  scopes?: string[];
  device?: {
    id?: string;
    publicKey?: string;
    signature?: string;
    signedAt?: number;
    nonce?: string;
  };
  auth?: { token?: string; deviceToken?: string; bootstrapToken?: string };
};

/** A device's request to pair, held until it is approved. */
export type PairingRequest = {
  requestId: string;
  deviceId: string;
  publicKey: string;
  scopes: string[];
};

/** A connect as the stand-in saw it, naming its credentials by kind and never by value. */
export type SeenConnect = {
  /** The id the device sent: its public key's SHA-256, no secret. */
  deviceId: string | null;
  scopes: string[];
  credentials: string[];
  outcome: "hello" | "pairing required" | "refused";
};

/** The nonce of `FakeGateway`'s challenge, the same on every socket. */
const NONCE = "nonce-1";

/** Why a connect's device proof fails, or null: its id is its key's digest, and its key signed it. */
function deviceProblem({ client, role, scopes, device, auth }: Connect): string | null {
  if (
    !device?.id ||
    !device.publicKey ||
    !device.signature ||
    !Number.isSafeInteger(device.signedAt)
  )
    return "no device proof";
  if (device.nonce !== NONCE) return "a nonce this gateway did not send";
  const raw = Buffer.from(device.publicKey, "base64url");
  if (device.id !== createHash("sha256").update(raw).digest("hex"))
    return "a device id that is not its key's digest";
  // The pinned client's v3 device payload, rebuilt from what the connect says.
  const lower = (value?: string) => (value ?? "").trim().toLowerCase();
  const payload = [
    "v3",
    device.id,
    client?.id,
    client?.mode,
    role,
    (scopes ?? []).join(","),
    String(device.signedAt),
    auth?.bootstrapToken || auth?.token || auth?.deviceToken || "",
    device.nonce,
    lower(client?.platform),
    lower(client?.deviceFamily),
  ].join("|");
  try {
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: device.publicKey },
      format: "jwk",
    });
    if (verify(null, Buffer.from(payload), key, Buffer.from(device.signature, "base64url")))
      return null;
  } catch {
    return "a key that is not an Ed25519 public key";
  }
  return "a signature that does not verify";
}

export async function standInGateway() {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const url = `ws://127.0.0.1:${server.address().port}`;
  /** The gateway's token, which a new device brings to pair. */
  const token = randomBytes(24).toString("base64url");
  const requests = new Map<string, PairingRequest>();
  const approved = new Set<string>();
  /** Each paired device's token and the scopes it was granted, by device id. */
  const paired = new Map<string, { token: string; scopes: string[] }>();
  /** Why each refused connect was refused. */
  const refusals: string[] = [];
  /** What each connect carried and how it was answered, with no credential's value. */
  const seen: SeenConnect[] = [];
  const gateway = new FakeGateway();
  const answer = (connect: Connect): Reply => {
    const refuse = (message: string): Reply => {
      refusals.push(message);
      return { ok: false, error: { code: "INVALID_REQUEST", message } };
    };
    const problem = deviceProblem(connect);
    if (problem) return refuse(problem);
    const deviceId = connect.device!.id!;
    const own = paired.get(deviceId);
    if (connect.auth?.deviceToken !== undefined) {
      if (connect.auth.deviceToken !== own?.token)
        return refuse("a device token this gateway did not issue");
      return { ok: true, payload: helloOk(own.scopes, own.token) };
    }
    if (connect.auth?.token !== token) return refuse("not this gateway's token");
    if (own) return { ok: true, payload: helloOk(own.scopes, own.token) };
    const request = requests.get(deviceId);
    if (request && approved.has(request.requestId)) {
      const granted = { token: randomBytes(24).toString("base64url"), scopes: request.scopes };
      paired.set(deviceId, granted);
      requests.delete(deviceId);
      return { ok: true, payload: helloOk(granted.scopes, granted.token) };
    }
    const waiting = request ?? {
      requestId: randomBytes(8).toString("hex"),
      deviceId,
      publicKey: connect.device!.publicKey!,
      scopes: [...(connect.scopes ?? [])],
    };
    requests.set(deviceId, waiting);
    return {
      ok: false,
      error: {
        code: "NOT_PAIRED",
        message: "device pairing required",
        details: {
          code: "PAIRING_REQUIRED",
          reason: "not-paired",
          requestId: waiting.requestId,
          deviceId,
          requestedRole: "operator",
          requestedScopes: waiting.scopes,
        },
      },
    };
  };
  gateway.connectReply = (params): Reply => {
    const connect = params as Connect;
    // Named before the answer, which may give this device its token.
    const given = paired.get(connect.device?.id ?? "")?.token;
    const credentials = [
      ...(connect.auth?.token === undefined
        ? []
        : [connect.auth.token === token ? "gateway token" : "a token that isn't the gateway's"]),
      ...(connect.auth?.deviceToken === undefined
        ? []
        : [
            connect.auth.deviceToken === given
              ? "device token it gave this device"
              : "device token it never gave this device",
          ]),
      ...(connect.auth?.bootstrapToken === undefined ? [] : ["bootstrap token"]),
    ];
    const reply = answer(connect);
    seen.push({
      deviceId: connect.device?.id ?? null,
      scopes: [...(connect.scopes ?? [])],
      credentials,
      outcome: reply.ok
        ? "hello"
        : reply.error.code === "NOT_PAIRED"
          ? "pairing required"
          : "refused",
    });
    return reply;
  };
  server.on("connection", (peer: Peer) => {
    const socket = gateway.createWebSocket(url);
    socket.onmessage = ({ data }) => peer.send(String(data));
    peer.on("message", (data: Buffer) => socket.send(data.toString()));
    peer.on("close", () => socket.close());
  });
  return {
    url,
    token,
    /** Each connect in the order it came: what it carried and how it was answered. */
    seen,
    refusals,
    /** The requests waiting for an approval. */
    requests: () => [...requests.values()],
    approve(requestId: string) {
      if (![...requests.values()].some((request) => request.requestId === requestId))
        throw new Error(`no pairing request ${requestId} is waiting`);
      approved.add(requestId);
    },
    /** The device token given to the device, if it paired: for a test to tamper with, never to show. */
    deviceToken: (deviceId: string) => paired.get(deviceId)?.token ?? null,
    async close() {
      for (const peer of server.clients) peer.terminate();
      const closed = once(server, "close");
      server.close();
      await closed;
    },
  };
}

export type StandInGateway = Awaited<ReturnType<typeof standInGateway>>;

// What the check reads of a copy of the app it paired, once the copy has quit.

/**
 * The encodings `tokenFiles` looks for. The stand-in's tokens are base64url, so their UTF-8 bytes
 * are also their ASCII, Latin-1, JSON-string and percent-encoded bytes. A token kept compressed
 * (LevelDB's Snappy-compressed tables, for one), encrypted, hashed or base64-wrapped is not found.
 */
export const TOKEN_ENCODINGS = {
  "utf-8": (value: string) => Buffer.from(value, "utf8"),
  "utf-16le": (value: string) => Buffer.from(value, "utf16le"),
  "utf-16be": (value: string) => Buffer.from(value, "utf16le").swap16(),
};

/**
 * Every regular file under `root`, by its path from there with forward slashes, and those that
 * hold `value` in one of `TOKEN_ENCODINGS`, each once, with the first encoding found and never
 * the value. Bytes are matched at any offset, so UTF-16 text can also match the other byte order.
 * Links are not followed, so nothing outside `root` is read.
 */
export function tokenFiles(root: string, value: string): { scanned: string[]; found: string[] } {
  const patterns = Object.entries(TOKEN_ENCODINGS).map(
    ([name, encode]) => [name, encode(value)] as const,
  );
  const scanned: string[] = [];
  const found: string[] = [];
  const visit = (relative: string) => {
    const path = join(root, relative);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(relative ? `${relative}/${name}` : name);
      return;
    }
    if (!stat.isFile()) return;
    scanned.push(relative);
    const bytes = readFileSync(path);
    const match = patterns.find(([, pattern]) => bytes.includes(pattern));
    if (match) found.push(`${relative} (${match[0]})`);
  };
  visit("");
  return { scanned, found };
}

/** The device id of the key in a PEM file: the SHA-256 of its raw Ed25519 public key. */
export function deviceIdOf(pemFile: string): string {
  const spki = createPublicKey(readFileSync(pemFile, "utf8")).export({
    type: "spki",
    format: "der",
  });
  return createHash("sha256").update(spki.subarray(-32)).digest("hex");
}

/** " (CODE)" for an error whose code is a bare system name, else nothing: its text may name paths. */
export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]*$/.test(code) ? ` (${code})` : "";
}

/**
 * Waits until `end`, a `performance.now()` time, for `list` to name no process, and returns what
 * its last answer named. Each look may take only the time left, its own subprocess included, and
 * each pause of up to 200 ms only what is left after it, so the wait is over by `end`. A look that
 * runs out of time is tried again while time is left; any other failure ends the wait. A failure
 * is named by its error code alone, since its text may name paths. Ends nothing and never throws.
 */
export async function survivorsBy(
  end: number,
  list: (timeout: number) => number[],
): Promise<{ left: number[] | null; problem: string | null }> {
  let left: number[] | null = null;
  let problem: string | null = null;
  for (;;) {
    const look = Math.floor(end - performance.now());
    if (look < 1) break;
    try {
      left = list(look);
      problem = null;
      if (left.length === 0) break;
    } catch (error) {
      problem = `the process list could not be read${codeOf(error)}`;
      if ((error as NodeJS.ErrnoException).code !== "ETIMEDOUT") break;
    }
    const pause = Math.floor(end - performance.now());
    if (pause < 1) break;
    await sleep(Math.min(200, pause));
  }
  return {
    left,
    problem: problem ?? (left === null ? "no time was left to read the process list" : null),
  };
}
