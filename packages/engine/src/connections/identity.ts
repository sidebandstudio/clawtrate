import { createHash, createPublicKey, verify } from "node:crypto";
import { mailbox } from "./record.ts";

export class IdentityUnavailable extends Error {}

const issuer = "https://accounts.google.com";

function decode(part: string) {
  return JSON.parse(Buffer.from(part, "base64url").toString()) as Record<string, unknown>;
}

/** Verify a fresh ID token with the provider's keys. Never follow a URL supplied by the token. */
export async function googleIdentity(
  token: unknown,
  clientId: string,
  nonce: string,
  getKeys: () => Promise<Response>,
) {
  if (typeof token !== "string" || token.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token))
    throw new IdentityUnavailable();
  const [header, payload, signature] = token.split(".") as [string, string, string];
  const { alg, kid, crit } = decode(header);
  if (alg !== "RS256" || typeof kid !== "string" || !kid || crit !== undefined)
    throw new IdentityUnavailable();
  const response = await getKeys();
  if (!response.ok) throw new IdentityUnavailable();
  const { keys } = (await response.json()) as {
    keys: { kty: string; n: string; e: string; kid: string; alg: string; use: string }[];
  };
  const key = keys.find(
    (k) => k.kid === kid && k.alg === "RS256" && k.use === "sig" && k.kty === "RSA",
  );
  if (
    !key ||
    !verify(
      "RSA-SHA256",
      Buffer.from(header + "." + payload),
      createPublicKey({ format: "jwk", key }),
      Buffer.from(signature, "base64url"),
    )
  )
    throw new IdentityUnavailable();
  const claims = decode(payload);
  const { iss, aud, exp, azp, sub, email } = claims;
  if (
    (iss !== issuer && iss !== "accounts.google.com") ||
    aud !== clientId ||
    (azp !== undefined && azp !== clientId) ||
    typeof exp !== "number" ||
    !Number.isSafeInteger(exp) ||
    exp <= Date.now() / 1000 ||
    claims.nonce !== nonce ||
    typeof sub !== "string" ||
    !/^[\x21-\x7e]{1,255}$/.test(sub) ||
    claims.email_verified !== true ||
    !mailbox(email)
  )
    throw new IdentityUnavailable();

  return {
    address: email.toLowerCase(),
    subjectKey: createHash("sha256")
      .update(issuer + "\0" + sub)
      .digest("hex"),
  };
}
