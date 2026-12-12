// A stand-in for Apple's push service: HTTP/2 in the clear on loopback, with a throwaway P-256 key
// made for each run. It checks each push's JWT against that key, keeps every push it took, and
// answers 200, or what it was told to answer next.
import { generateKeyPairSync, verify, type KeyObject } from "node:crypto";
import { createServer, type Http2Server, type ServerHttp2Session } from "node:http2";
import type { AddressInfo } from "node:net";
import type { ApnsKey } from "../src/apns.ts";

export interface Pushed {
  token: string;
  headers: Record<string, string>;
  payload: Record<string, unknown>;
  /** The JWT's claims, when its signature checked out against the stand-in's key. */
  claims?: { iss: string; iat: number };
}

function claimsOf(authorization: string | undefined, publicKey: KeyObject, keyId: string) {
  const [header, claims, signature] = authorization?.replace(/^bearer /, "").split(".") ?? [];
  if (header === undefined || claims === undefined || signature === undefined) return undefined;
  const decoded = JSON.parse(Buffer.from(header, "base64url").toString()) as Record<string, string>;
  if (decoded.alg !== "ES256" || decoded.kid !== keyId) return undefined;
  const signed = verify(
    "sha256",
    Buffer.from(`${header}.${claims}`),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
  return signed
    ? (JSON.parse(Buffer.from(claims, "base64url").toString()) as Pushed["claims"])
    : undefined;
}

/** `onPush` is told of each push as it is taken. */
export async function standInApns(onPush: (push: Pushed) => void = () => {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const key: ApnsKey = {
    pem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    keyId: "STANDIN123",
    teamId: "TEAMSTANDIN",
  };
  const pushed: Pushed[] = [];
  const told: { status: number; reason?: string }[] = [];
  const server: Http2Server = createServer((request, response) => {
    const pieces: Buffer[] = [];
    request.on("data", (piece: Buffer) => pieces.push(piece));
    request.on("end", () => {
      const headers = Object.fromEntries(
        Object.entries(request.headers).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
      const claims = claimsOf(headers.authorization, publicKey, key.keyId);
      const push: Pushed = {
        token: request.url.replace(/^\/3\/device\//, ""),
        headers,
        payload: JSON.parse(Buffer.concat(pieces).toString("utf8")) as Record<string, unknown>,
        ...(claims && { claims }),
      };
      pushed.push(push);
      onPush(push);
      const next =
        told.shift() ??
        (claims ? { status: 200 } : { status: 403, reason: "InvalidProviderToken" });
      response.writeHead(next.status, { "apns-id": "00000000-0000-0000-0000-000000000000" });
      response.end(next.reason === undefined ? "" : JSON.stringify({ reason: next.reason }));
    });
  });
  const sessions = new Set<ServerHttp2Session>();
  server.on("session", (session: ServerHttp2Session) => {
    sessions.add(session);
    session.on("close", () => sessions.delete(session));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    key,
    origins: { development: origin, production: origin },
    origin,
    /** Every push taken, in order. */
    pushed,
    /** The next push is answered `status`, with `reason` as APNs gives it. */
    answerNext: (status: number, reason?: string) =>
      void told.push(reason === undefined ? { status } : { status, reason }),
    close: () =>
      new Promise<void>((resolve) => {
        for (const session of sessions) session.destroy();
        server.close(() => resolve());
      }),
  };
}

export type StandInApns = Awaited<ReturnType<typeof standInApns>>;
