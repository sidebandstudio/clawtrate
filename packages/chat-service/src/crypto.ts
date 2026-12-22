// The service's cryptography, on WebCrypto alone so that it runs the same on every host.
import { sha256Hex, toBase64, fromBase64, utf8Bytes } from "@clawtrate/core";

const text = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

export const base64url = (bytes: Uint8Array): string =>
  toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
export function fromBase64url(value: string): Bytes | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const plain = value.replaceAll("-", "+").replaceAll("_", "/");
  const bytes = fromBase64(plain.padEnd(Math.ceil(plain.length / 4) * 4, "="));
  return bytes && new Uint8Array(bytes);
}
function fromHex(value: string): Bytes | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) return null;
  return Uint8Array.from(value.match(/../g)!, (pair) => Number.parseInt(pair, 16));
}

/** `size` random bytes, base64url. */
export const randomToken = (size = 32): string =>
  base64url(crypto.getRandomValues(new Uint8Array(size)));
/** What the store keeps of a one-use secret, and of an id it only has to recognize. */
export const digest = (value: string): string => sha256Hex(utf8Bytes(value));

/** Slack's `v0=` signature over the raw body. WebCrypto compares it in constant time. */
export async function slackSigned(
  secret: string,
  timestamp: string,
  body: Bytes,
  signature: string,
): Promise<boolean> {
  const given = signature.startsWith("v0=") ? fromHex(signature.slice(3)) : null;
  if (!given) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    text.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify("HMAC", key, given, after(`v0:${timestamp}:`, body));
}

async function ed25519(key: Bytes | null, signature: Bytes | null, signed: Bytes) {
  if (key?.length !== 32 || signature?.length !== 64) return false;
  try {
    const made = await crypto.subtle.importKey("raw", key, "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", made, signature, signed);
  } catch {
    // Bytes that are no point on the curve.
    return false;
  }
}
export const engineSigned = (key: string, signature: string, signed: string): Promise<boolean> =>
  ed25519(fromBase64url(key), fromBase64url(signature), text.encode(signed));
/** Discord's signature over the timestamp and the raw body, with the app's own key in hex. */
export function discordSigned(
  key: string,
  timestamp: string,
  body: Bytes,
  signature: string,
): Promise<boolean> {
  return ed25519(fromHex(key), fromHex(signature), after(timestamp, body));
}
/** `head`, then the raw bytes. */
function after(head: string, body: Bytes): Bytes {
  const start = text.encode(head);
  const all = new Uint8Array(start.length + body.length);
  all.set(start);
  all.set(body, start.length);
  return all;
}

export interface Seal {
  /** Sealed for `owner` alone: opening it for another one fails. */
  close(plain: string, owner: string): Promise<string>;
  open(sealed: string, owner: string): Promise<string | null>;
}
/** AES-256-GCM under `key`, 32 bytes in base64url, which only the host's settings hold. */
export function createSeal(key: string): Seal {
  const raw = fromBase64url(key);
  if (raw?.length !== 32) throw new Error("CHAT_SEAL_KEY is not 32 bytes in base64url.");
  const made = crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return {
    async close(plain, owner) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: text.encode(owner) },
        await made,
        text.encode(plain),
      );
      return `${base64url(iv)}.${base64url(new Uint8Array(sealed))}`;
    },
    async open(sealed, owner) {
      const [iv, body] = sealed.split(".").map(fromBase64url);
      if (!iv || !body) return null;
      try {
        return new TextDecoder().decode(
          await crypto.subtle.decrypt(
            { name: "AES-GCM", iv, additionalData: text.encode(owner) },
            await made,
            body,
          ),
        );
      } catch {
        return null;
      }
    },
  };
}
