// A notification's brief (docs/design/push.md, 3.2 and option B): a few of the bot's own words,
// sealed to the phone's key in the Web Push format (RFC 8291, `aes128gcm`), so the sender and
// Apple carry only ciphertext. No model is asked for it.
import {
  createCipheriv,
  createECDH,
  ECDH,
  hkdfSync,
  randomBytes,
  type ECDH as Ecdh,
} from "node:crypto";
import type { StateView, StoredEvent } from "../types.ts";
import type { PushKind } from "./push.ts";

/** The phone's key for its briefs, as Web Push names it: base64url, with no padding. */
export interface PushKey {
  /** Its P-256 public key, uncompressed: 65 bytes. */
  p256dh: string;
  /** Its auth secret: 16 bytes. */
  auth: string;
}

/** A brief is cut to this many characters, and to this many bytes so the body keeps its bound. */
export const BRIEF_MAX_CHARS = 120;
export const BRIEF_MAX_BYTES = 480;
/** RFC 8188's record size: one record holds the whole brief. */
const RECORD_SIZE = 4096;

const BASE64URL = /^[A-Za-z0-9_-]+$/;

const bytesOf = (value: unknown, length: number): Buffer | undefined => {
  if (typeof value !== "string" || !BASE64URL.test(value)) return undefined;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === length && bytes.toString("base64url") === value ? bytes : undefined;
};

/** The key in a `device.push.set` payload: undefined when it is not one a brief can be sealed to. */
export function pushKeyFrom(value: unknown): PushKey | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { p256dh, auth, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return undefined;
  const point = bytesOf(p256dh, 65);
  if (point === undefined || bytesOf(auth, 16) === undefined) return undefined;
  try {
    // Throws for bytes that are not a point on the curve.
    ECDH.convertKey(point, "prime256v1");
  } catch {
    return undefined;
  }
  return { p256dh: p256dh as string, auth: auth as string };
}

const freshKey = (): Ecdh => {
  const own = createECDH("prime256v1");
  own.generateKeys();
  return own;
};

const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer =>
  Buffer.from(hkdfSync("sha256", ikm, salt, info, length));

/**
 * `text` sealed to `key`, RFC 8291's body as base64url: the salt, the record size and the
 * engine's one-time public key, then the one record. `own` and `salt` are fresh for each brief;
 * a test gives the RFC's to check its example.
 */
export function sealBrief(
  key: PushKey,
  text: string,
  own: Ecdh = freshKey(),
  salt: Buffer = randomBytes(16),
): string {
  const theirs = Buffer.from(key.p256dh, "base64url");
  const ours = own.getPublicKey();
  const secret = own.computeSecret(theirs);
  const ikm = hkdf(
    Buffer.from(key.auth, "base64url"),
    secret,
    Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours]),
    32,
  );
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // 0x02 marks the last record, with no padding after it.
  const sealed = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(text, "utf8"), Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(ours.length, 20);
  return Buffer.concat([header, ours, sealed]).toString("base64url");
}

// Cleanup runs synchronously while the engine handles a notification.
const MAX_SOURCE_CHARS = 8192;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Markdown's marks, controls, bidi marks and line breaks out, and runs of space made one: the
 * words as a locked screen should read them.
 */
function plain(text: string): string {
  return (
    text
      .slice(0, MAX_SOURCE_CHARS)
      .split("\n")
      .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/u, ""))
      .join(" ")
      // Stop at the next opener so malformed links cannot rescan the same suffix.
      .replace(/!?\[([^[\]]*)\]\([^[)]*\)/gu, "$1")
      .replace(/(\*\*|__|~~|`+)/gu, "")
      .replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim()
  );
}

/** Whole characters only, at most BRIEF_MAX_CHARS of them and BRIEF_MAX_BYTES, an ellipsis ending one cut. */
function cut(text: string): string {
  const all = [...graphemes.segment(text)].map(({ segment }) => segment);
  if (all.length <= BRIEF_MAX_CHARS && Buffer.byteLength(text) <= BRIEF_MAX_BYTES) return text;
  const kept = all.slice(0, BRIEF_MAX_CHARS - 1);
  while (Buffer.byteLength(`${kept.join("")}…`) > BRIEF_MAX_BYTES) kept.pop();
  return `${kept.join("").trimEnd()}…`;
}

/** The first sentence of `text`, plain: up to its first `.`, `!`, `?` or `…` before a space or the end. */
function firstSentence(text: string): string {
  const words = plain(text);
  return /^.*?[.!?…](?=\s|$)/u.exec(words)?.[0] ?? words;
}

/**
 * The brief for the moment `event` is, of `kind`: a reply's first sentence for a finished turn, the
 * routine's name before it for a routine's, and a question's first line. None for an approval,
 * whose plain words the app makes from its call, nor for a failure, whose words come from the
 * agent or a provider and can hold anything.
 */
export function briefOf(event: StoredEvent, state: StateView, kind: PushKind): string | undefined {
  const { payload } = event;
  let text: string | undefined;
  if (kind === "question" && typeof payload.prompt === "string") {
    for (const line of payload.prompt.slice(0, MAX_SOURCE_CHARS).split("\n")) {
      text = plain(line);
      if (text) break;
    }
  }
  if (kind === "finished" || kind === "routine") {
    const turn = typeof payload.turnId === "string" ? state.turn(payload.turnId) : undefined;
    const reply =
      turn &&
      state
        .messages(turn.taskId)
        .findLast(
          (each) => each.role === "bot" && each.turnId === turn.id && each.text.trim() !== "",
        );
    text = reply === undefined ? undefined : firstSentence(reply.text);
    const checkInId = turn && state.message(turn.messageId)?.checkInId;
    const routine = checkInId == null ? undefined : state.checkIn(checkInId);
    if (kind === "routine" && routine !== undefined && text !== undefined) {
      text = `${plain(routine.name)}: ${text}`;
    }
  }
  return text === undefined || text === "" ? undefined : cut(text);
}
