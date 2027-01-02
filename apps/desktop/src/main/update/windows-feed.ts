// The signed feeds: the update feed's format with the product and the platform added, served with
// an Ed25519 signature over its exact bytes beside it and both in one file, as the engine's feed is.
// Windows and Linux builds read one each. The Windows installer carries no publisher signature, so
// the app installs only what a feed signed by one of its keys names. A Linux build installs nothing:
// its feed only tells it a newer version exists. docs/decisions.md, "Updates and release signing"
// and "Updates on Linux", has the rules.
//
// readSignedFeed is the one check of a signed feed's bytes. The app reads its feed with it, and
// the site's build imports it, so the site never serves a feed the app would refuse.

import { createPublicKey, verify } from "node:crypto";
// The Site and Windows beta workflows run this reader without installing packages.
import { MAX_FEED_BYTES } from "../../../../../packages/engine/src/desktop-transfer.ts";
import { APP_ID } from "../identity.ts";
import { isLinuxKey, type FileKey } from "./feed.ts";

/** The only file a Windows feed names. */
export const WINDOWS_FEED_PLATFORM = "win-x64";
/** The platform a Linux feed names, with a package for each processor a Linux build is made for. */
export const LINUX_FEED_PLATFORM = "linux";
export type SignedFeedPlatform = typeof WINDOWS_FEED_PLATFORM | typeof LINUX_FEED_PLATFORM;
/** A signature file holds one base64 Ed25519 signature, 88 characters, and may end in a newline. */
export const MAX_SIGNATURE_BYTES = 128;
/** Every field a signed feed has, and no other. */
const ROOT_FIELDS = ["format", "product", "platform", "track", "version", "releaseDate", "files"];
const FILE_FIELDS = ["url", "size", "sha512"];

/** The signature's address: the feed's own, with `.sig` added to its path. */
export function signatureAddress(feed: URL): URL {
  const url = new URL(feed);
  url.pathname += ".sig";
  return url;
}

/**
 * The one file that holds a feed and its signature, beside a feed called `feed.json`; undefined for
 * a feed of any other name. The site's cache keeps each file for itself, so for some minutes after
 * a release two files can come from two releases. This one can't.
 */
export function signedFeedAddress(feed: URL): URL | undefined {
  if (!feed.pathname.endsWith("/feed.json")) return undefined;
  const url = new URL(feed);
  url.pathname = `${feed.pathname.slice(0, -".json".length)}.signed`;
  return url;
}

/** That file's bytes: the signature, one line break and the feed's exact bytes. */
export function signedFeed(feed: Buffer, signature: Buffer): Buffer {
  const line = signature.toString("latin1").replace(/\n$/, "");
  return Buffer.concat([Buffer.from(`${line}\n`, "latin1"), feed]);
}

/** Its two parts, unchecked. Without a line break where the signature ends, the signature is empty. */
export function splitSignedFeed(file: Buffer): { feed: Buffer; signature: Buffer } {
  const end = file.subarray(0, MAX_SIGNATURE_BYTES).indexOf("\n");
  return { signature: file.subarray(0, Math.max(end, 0)), feed: file.subarray(end + 1) };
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

export type SignedFeedRead =
  | { readonly ok: true; readonly text: string }
  | {
      readonly ok: false;
      readonly cause: "too-large" | "feed-signature-refused" | "malformed-feed";
    };

/**
 * The signed feed a system reads, by its file's key, and so the feed that may name that file: none
 * for a Mac, which reads the unsigned one.
 */
export function signedFeedPlatform(key: string | null): SignedFeedPlatform | null {
  if (key === WINDOWS_FEED_PLATFORM) return WINDOWS_FEED_PLATFORM;
  return isLinuxKey(key) ? LINUX_FEED_PLATFORM : null;
}

/**
 * The whole check of a signed feed's bytes and its signature, for the system whose file `key`
 * names: at most the app's feed limit, signed by one of `keys`, UTF-8 without a byte order mark,
 * and exactly a signed feed's fields: this product, the platform of this system's feed, and only
 * that platform's files, each with exactly its address, size and
 * SHA-512. A Windows feed names its one file. A Linux feed names a package for one processor or
 * both. The values of the shared fields are the shared parser's to check (feed.ts, parseFeed),
 * after this.
 */
export function readSignedFeed(
  feed: Buffer,
  signature: Buffer,
  keys: readonly string[],
  key: FileKey | null,
): SignedFeedRead {
  if (feed.length > MAX_FEED_BYTES) return { ok: false, cause: "too-large" };
  if (!feedSignatureValid(feed, signature, keys))
    return { ok: false, cause: "feed-signature-refused" };
  const malformed = { ok: false, cause: "malformed-feed" } as const;
  const platform = signedFeedPlatform(key);
  if (!platform || !key) return malformed;
  let text: string;
  let raw: unknown;
  try {
    // ignoreBOM keeps a byte order mark in the text, where JSON.parse refuses it.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(feed);
    raw = JSON.parse(text);
  } catch {
    return malformed;
  }
  if (!exactly(raw, ROOT_FIELDS)) return malformed;
  if (raw.product !== APP_ID || raw.platform !== platform) return malformed;
  const files = raw.files;
  // A Windows feed names its one file. A Linux feed names at least one package, and may lack this
  // processor's, which then reads as up to date or as no file for this system (parseFeed).
  if (!isObject(files) || Object.keys(files).length === 0) return malformed;
  if (platform === WINDOWS_FEED_PLATFORM && !Object.hasOwn(files, key)) return malformed;
  for (const [name, file] of Object.entries(files))
    if (signedFeedPlatform(name) !== platform || !exactly(file, FILE_FIELDS)) return malformed;
  return { ok: true, text };
}

/** The Windows feed's check: readSignedFeed for the one Windows file. */
export function readWindowsFeed(
  feed: Buffer,
  signature: Buffer,
  keys: readonly string[],
): SignedFeedRead {
  return readSignedFeed(feed, signature, keys, WINDOWS_FEED_PLATFORM);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `value` is a plain object with exactly the fields `names`. */
function exactly(value: unknown, names: readonly string[]): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length === names.length && names.every((name) => Object.hasOwn(value, name));
}

/**
 * Whether a feed's text carries a field only a signed feed has. A reader without the release keys
 * refuses such a feed before it compares versions.
 */
export function namesSignedFeedFields(text: string): boolean {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return false;
  }
  return (
    typeof raw === "object" &&
    raw !== null &&
    (Object.hasOwn(raw, "product") || Object.hasOwn(raw, "platform"))
  );
}
