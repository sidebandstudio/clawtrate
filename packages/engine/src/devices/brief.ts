// A notification's brief (docs/design/push.md, 3.2 and option B): the bot's words,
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
import { win32 } from "node:path";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { RequestAction } from "../wire/frames.ts";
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
export const BRIEF_MAX_CHARS = 1500;
// With 103 bytes of Web Push overhead this fills the sender's 2,304 base64url characters.
export const BRIEF_MAX_BYTES = 1625;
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
  text: string | Buffer,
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
    cipher.update(
      Buffer.concat([typeof text === "string" ? Buffer.from(text) : text, Buffer.from([2])]),
    ),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(Math.max(RECORD_SIZE, sealed.length + 1), 16);
  header.writeUInt8(ours.length, 20);
  return Buffer.concat([header, ours, sealed]).toString("base64url");
}

// Cleanup runs synchronously while the engine handles a notification.
const MAX_SOURCE_CHARS = 8192;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function plain(text: string): string {
  const end =
    text.length > MAX_SOURCE_CHARS
      ? graphemes.segment(text).containing(MAX_SOURCE_CHARS)!.index
      : text.length;
  const source = text.slice(0, end).replace(/\r\n/g, "\n").replaceAll("\0", " ");
  const stack: Nodes[] = [];
  try {
    stack.push(
      fromMarkdown(source, {
        extensions: [gfm()],
        mdastExtensions: [gfmFromMarkdown()],
      }),
    );
  } catch {
    // Deeply nested Markdown can exhaust the parser's stack. Keep the fixed alert.
    return "";
  }
  let words = "";
  let line = 1;
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type === "footnoteDefinition") continue;
    if (node.type === "text" || node.type === "inlineCode" || node.type === "code") {
      const start = node.position!.start.line;
      if (start > line) words += start - line > 1 ? "\n\n" : "\n";
      words += node.value;
      line = node.position!.end.line;
    } else if (node.type === "html" && /^<br\s*\/?>$/i.test(node.value)) {
      words += "\n";
    } else if ("children" in node) {
      if (node.type === "tableCell") words += " ";
      for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
    }
  }
  const clean = words
    .replace(/(?!\n)[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, " ")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return clean && end < text.length ? clean + "…" : clean;
}

function cut(text: string): string {
  let bytes = 0;
  let count = 0;
  let end = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    bytes += Buffer.byteLength(segment);
    count++;
    if (bytes > BRIEF_MAX_BYTES || count > BRIEF_MAX_CHARS)
      return text.slice(0, end).trimEnd() + "…";
    if (bytes + Buffer.byteLength("…") <= BRIEF_MAX_BYTES && count < BRIEF_MAX_CHARS)
      end = index + segment.length;
  }
  return text;
}

// Prompts, commands, tool labels and reasons can all contain arguments or credentials.
function approval(action: RequestAction | undefined): string {
  switch (action?.kind) {
    case "command":
      return "Wants to run a command";
    case "file_change": {
      const paths = action.paths;
      if (!paths?.length) return "Wants to change files";
      if (paths.length > 1) return `Wants to change ${paths.length} files`;
      const name = win32.basename(paths[0]!);
      return /^[\p{L}\p{N}_.-]+$/u.test(name) ? `Wants to edit ${name}` : "Wants to edit a file";
    }
    case "tool":
      return "Wants to use a tool";
    case "access":
      // Never who it is to or what it says: only its card shows the email.
      if (action.mail !== undefined) return "Wants to send an email";
      if (action.draft !== undefined) return "Needs your approval.";
      if (action.computer === "consent")
        return `Wants to ${action.macLevel === "view" ? "see" : "use"} the Mac it runs on`;
      if (action.macBlocked !== undefined) return "Can't use the Mac it runs on yet";
      if (action.macControl !== undefined) return "Wants to control the Mac it runs on";
      if (action.computer === "accessibility") return "Needs Accessibility permission";
      if (action.computer === "recording") return "Needs Screen Recording permission";
      return "Wants to get more access";
    default:
      return "Needs your approval.";
  }
}

export function briefOf(event: StoredEvent, state: StateView, kind: PushKind): string | undefined {
  const { payload } = event;
  let text: string | undefined;
  if (kind === "approval") text = approval(payload.action as RequestAction | undefined);
  if (kind === "question" && typeof payload.prompt === "string") text = plain(payload.prompt);
  if (kind === "finished" || kind === "routine") {
    const turn = typeof payload.turnId === "string" ? state.turn(payload.turnId) : undefined;
    const reply =
      turn &&
      state
        .messages(turn.taskId)
        .findLast(
          (each) => each.role === "bot" && each.turnId === turn.id && each.text.trim() !== "",
        );
    text = reply === undefined ? undefined : plain(reply.text);
    const checkInId = turn && state.message(turn.messageId)?.checkInId;
    const routine = checkInId == null ? undefined : state.checkIn(checkInId);
    if (kind === "routine" && routine !== undefined && text) {
      const name = plain(routine.name);
      if (name) text = `${name}: ${text}`;
    }
  }
  return text === undefined || text === "" ? undefined : cut(text);
}
