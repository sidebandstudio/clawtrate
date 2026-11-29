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
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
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
  const gateway = new FakeGateway();
  gateway.connectReply = (params): Reply => {
    const connect = params as Connect;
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
  server.on("connection", (peer: Peer) => {
    const socket = gateway.createWebSocket(url);
    socket.onmessage = ({ data }) => peer.send(String(data));
    peer.on("message", (data: Buffer) => socket.send(data.toString()));
    peer.on("close", () => socket.close());
  });
  return {
    url,
    token,
    /** Each connect's params, in the order they came. */
    connects: gateway.connects as Connect[],
    refusals,
    /** The requests waiting for an approval. */
    requests: () => [...requests.values()],
    approve(requestId: string) {
      if (![...requests.values()].some((request) => request.requestId === requestId))
        throw new Error(`no pairing request ${requestId} is waiting`);
      approved.add(requestId);
    },
    /** The device token given to the device, if it paired. */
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
