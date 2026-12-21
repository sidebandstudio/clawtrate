// The Windows feed: the update feed's format with the product and the platform added, served with
// an Ed25519 signature over its exact bytes beside it, as the engine's feed is. The Windows
// installer carries no publisher signature, so the app installs only what a feed signed by one of
// its keys names. docs/decisions.md, "Updates and release signing", has the rules.

import { createPublicKey, verify } from "node:crypto";
import { APP_ID } from "../identity.ts";

/** The only file a Windows feed names. */
export const WINDOWS_FEED_PLATFORM = "win-x64";
/** A signature file holds one base64 Ed25519 signature, 88 characters, and may end in a newline. */
export const MAX_SIGNATURE_BYTES = 128;

/** The signature's address: the feed's own, with `.sig` added to its path. */
export function signatureAddress(feed: URL): URL {
  const url = new URL(feed);
  url.pathname += ".sig";
  return url;
}

/** Whether `signature` is one Ed25519 signature over `feed`'s exact bytes by one of `keys`. */
export function feedSignatureValid(
  feed: Buffer,
  signature: Buffer,
  keys: readonly string[],
): boolean {
  const base64 = signature.toString("latin1").replace(/\n$/, "");
  if (!/^[A-Za-z0-9+/]{86}==$/.test(base64)) return false;
  const raw = Buffer.from(base64, "base64");
  return keys.some((key) => {
    try {
      return verify(null, feed, createPublicKey(key), raw);
    } catch {
      return false;
    }
  });
}

/**
 * What a signed feed adds to the shared format: this product, this platform, and exactly one
 * file, this platform's. The rest is the shared parser's (feed.ts).
 */
export function windowsFeedFieldsValid(text: string): boolean {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return false;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const { product, platform, files } = raw as Record<string, unknown>;
  if (product !== APP_ID || platform !== WINDOWS_FEED_PLATFORM) return false;
  if (typeof files !== "object" || files === null || Array.isArray(files)) return false;
  const names = Object.keys(files);
  return names.length === 1 && names[0] === WINDOWS_FEED_PLATFORM;
}
