// Apple's push service over HTTP/2 with token auth: an ES256 JWT from the team's .p8 key, made
// again before Apple's hour runs out and no more often than Apple allows.
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { connect, constants, type ClientHttp2Session } from "node:http2";
import type { ApnsEnvironment } from "./store.ts";

/** The app's bundle id. */
export const APNS_TOPIC = "dev.clawtrate.mobile";
export const APNS_ORIGINS: Record<ApnsEnvironment, string> = {
  production: "https://api.push.apple.com",
  development: "https://api.sandbox.push.apple.com",
};
/** Apple refuses a token older than an hour, and one made again within 20 minutes. */
export const APNS_TOKEN_MS = 50 * 60_000;
/** A push APNs has not answered by then counts as no answer. */
export const APNS_TIMEOUT_MS = 10_000;

export interface ApnsKey {
  /** The .p8 key, PEM. */
  pem: string;
  keyId: string;
  teamId: string;
}

/** APNs's status and its `reason`, or no status when it gave no answer. */
export interface ApnsAnswer {
  status?: number;
  reason?: string;
}

export interface Apns {
  send(
    token: string,
    environment: ApnsEnvironment,
    payload: object,
    type: "alert" | "widgets" | "liveactivity",
    priority: 5 | 10,
  ): Promise<ApnsAnswer>;
  close(): void;
}

export interface ApnsOptions {
  key: ApnsKey;
  /** Where each environment's pushes go: Apple's, unless a stand-in's is given. */
  origins?: Record<ApnsEnvironment, string>;
  now?: () => number;
}

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function createApns(options: ApnsOptions): Apns {
  const { key, origins = APNS_ORIGINS, now = Date.now } = options;
  const privateKey: KeyObject = createPrivateKey(key.pem);
  let jwt: { value: string; madeAt: number } | undefined;
  const sessions = new Map<string, ClientHttp2Session>();

  const bearer = (): string => {
    const at = now();
    if (jwt === undefined || at - jwt.madeAt >= APNS_TOKEN_MS) {
      const unsigned = `${base64url({ alg: "ES256", kid: key.keyId })}.${base64url({ iss: key.teamId, iat: Math.floor(at / 1000) })}`;
      const signature = sign("sha256", Buffer.from(unsigned), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      });
      jwt = { value: `${unsigned}.${signature.toString("base64url")}`, madeAt: at };
    }
    return jwt.value;
  };

  // One connection per origin, as Apple asks, made again once it closes or fails.
  const session = (origin: string): ClientHttp2Session => {
    const open = sessions.get(origin);
    if (open !== undefined && !open.closed && !open.destroyed) return open;
    const made = connect(origin);
    made.on("error", () => {});
    made.on("close", () => sessions.get(origin) === made && sessions.delete(origin));
    sessions.set(origin, made);
    return made;
  };

  return {
    send(token, environment, payload, type, priority) {
      return new Promise((resolve) => {
        let stream;
        try {
          stream = session(origins[environment]).request({
            [constants.HTTP2_HEADER_METHOD]: "POST",
            [constants.HTTP2_HEADER_PATH]: `/3/device/${token}`,
            authorization: `bearer ${bearer()}`,
            "apns-topic": type === "alert" ? APNS_TOPIC : `${APNS_TOPIC}.push-type.${type}`,
            "apns-push-type": type,
            "apns-priority": String(priority),
            "content-type": "application/json",
          });
        } catch {
          return resolve({});
        }
        stream.setTimeout(APNS_TIMEOUT_MS, () => stream.close(constants.NGHTTP2_CANCEL));
        let status: number | undefined;
        const pieces: Buffer[] = [];
        stream.on("response", (headers) => (status = Number(headers[":status"])));
        stream.on("data", (piece: Buffer) => pieces.length < 8 && pieces.push(piece));
        stream.on("error", () => {});
        stream.on("close", () => {
          if (status === undefined) return resolve({});
          let reason: unknown;
          try {
            reason = (JSON.parse(Buffer.concat(pieces).toString("utf8")) as { reason?: unknown })
              .reason;
          } catch {
            // A 200 has no body.
          }
          resolve(typeof reason === "string" ? { status, reason } : { status });
        });
        stream.end(JSON.stringify(payload));
      });
    },
    close() {
      for (const open of sessions.values()) open.close();
      sessions.clear();
    },
  };
}
