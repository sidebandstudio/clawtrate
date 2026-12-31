// What the service and the listener say to each other. The listener is a small program on a machine
// of its own: it holds Discord's bot login and the one connection that hears mentions and direct
// messages, which the service can't keep open. It opens one WebSocket to the service, one JSON
// frame a message, and shows who it is by signing the service's first frame.
//
// Both sides read every frame through the checks here. The service can ask for the few calls of
// `ListenerCall` and for no other one, and never sees the login. No frame is kept or logged.
import { CHAT_FILE_MAX_BYTES, CHAT_FILES_MAX, CHAT_PROTOCOL } from "@clawtrate/core";
import { fileName } from "../files.ts";
import type { CallAnswer } from "../slack.ts";
import { record } from "../slack.ts";

export const LISTENER_PATH = "/listener";
export const LISTENER_FRAME_MAX_BYTES = 64 * 1024;
/** The listener says this now and then, and the service answers `PONG` without waking up. */
export const PING = "ping";
export const PONG = "pong";
/** Discord's own bounds: one message as the app posts it, as a person writes it, and a thread's name. */
export const CONTENT_MAX = 2_000;
const TEXT_MAX = 4_000;
const NAME_MAX = 100;

export const listenerSignInText = ({ origin, nonce }: { origin: string; nonce: string }): string =>
  `clawtrate chat listener ${CHAT_PROTOCOL}\n${origin}\n${nonce}`;

/** An attachment as Discord describes it. Its address is read by the service alone. */
export interface HeardFile {
  id: string;
  filename: string;
  content_type: string;
  size: number;
  url: string;
}
/** One on a message that another one answers: only named. */
export type QuotedFile = Pick<HeardFile, "id" | "filename">;
/** A mention of the app in a server, or a direct message to it. */
export interface Heard {
  id: string;
  user: string;
  channel: string;
  /** Null for a direct message. */
  server: string | null;
  /** That channel is a thread already, so none can be opened in it. */
  thread?: true;
  /** Without the mention of the app itself. */
  text: string;
  files: HeardFile[];
  /** The files of the message it answers, and whether the same person wrote that one. */
  quoted?: { own: boolean; files: QuotedFile[] };
  /** The words and files are of a message the person forwarded, so they are someone else's. */
  forwarded?: true;
}

/** One of those that its person deleted soon after, by its ids. */
export type Deleted = Pick<Heard, "id" | "user" | "channel" | "server">;

export type Button =
  | {
      press: "stop" | "see" | "new-chat";
      /** The thread for Stop, the card for the others. */
      id: string;
    }
  /** To the service's page that opens Clawtrate. The listener makes its address, from its own. */
  | { press: "open"; linkBot?: true };
/** Everything the service may ask of Discord through the bot login. */
export type ListenerCall =
  | { call: "thread"; channel: string; message: string; name: string }
  /**
   * `hourly`: a line for this person, who gets one an hour. Only the listener remembers it.
   * `nonce`: the same one again within a few minutes gives the message it made, and makes none.
   */
  | {
      call: "post";
      channel: string;
      content: string;
      button?: Button;
      hourly?: string;
      nonce?: string;
    }
  | { call: "edit"; channel: string; message: string; content: string; button?: Button }
  | { call: "remove"; channel: string; message: string }
  /** What a server is called. Answered with its `name`, where the app was added to it. */
  | { call: "server"; server: string }
  /** The file follows in binary frames, each a `pieceOf` this call. */
  | { call: "file"; channel: string; name: string; size: number };

export type FromListener =
  | { t: "listener"; protocol: number; signature: string }
  | { t: "heard"; message: Heard }
  | { t: "deleted"; message: Deleted }
  | { t: "answer"; id: string; answer: CallAnswer }
  /** One piece of the file has left the listener, so another one may come. */
  | { t: "more"; id: string };
export type ToListener =
  | { t: "hello"; protocol: number; origin: string; nonce: string }
  | { t: "ready" }
  /** The message is recorded: it needn't come again. Of a deleted one, the id is its `deletedId`. */
  | { t: "taken"; id: string }
  | { t: "call"; id: string; call: ListenerCall }
  /** The rest of the file won't come. */
  | { t: "cut"; id: string };

export const FILE_PIECE = 64 * 1024;
/** How many pieces of one file may be on their way at once. */
export const FILE_WINDOW = 8;
export const MAX_FILES = 32;
/** The length of a file call's id: `randomToken(12)`. */
const FILE_ID = 16;
/** A piece as it travels: the id of its call, then its bytes. */
export function pieceOf(id: string, bytes: Uint8Array): Uint8Array {
  const frame = new Uint8Array(FILE_ID + bytes.length);
  frame.set(new TextEncoder().encode(id));
  frame.set(bytes, FILE_ID);
  return frame;
}
export const readPiece = (frame: Uint8Array): { id: string; bytes: Uint8Array } => ({
  id: new TextDecoder().decode(frame.subarray(0, FILE_ID)),
  bytes: frame.subarray(FILE_ID),
});

/** Of everybody together, as the service takes it. The listener stays below. */
export const HEARD_A_MINUTE = 1_200;

/** One of Discord's ids: a number of its own, never anything a person wrote. */
export const snowflake = (value: unknown): value is string =>
  typeof value === "string" && /^\d{1,20}$/.test(value);
/** When it was made, which each of those ids says. */
export const madeAt = (id: string): number => Number(BigInt(id) >> 22n) + 1_420_070_400_000;
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;

const cut = (value: unknown, max: number): string =>
  typeof value === "string" ? value.slice(0, max) : "";

function fileOf(value: unknown): HeardFile[] {
  const { id, filename, content_type, size, url } = record(value) ?? {};
  if (!snowflake(id) || !Number.isSafeInteger(size) || !text(url, 2_048)) return [];
  return [
    {
      id,
      filename: cut(filename, 255),
      content_type: cut(content_type, 127),
      size: size as number,
      url,
    },
  ];
}
export const filesOf = (value: unknown): HeardFile[] =>
  Array.isArray(value) ? value.slice(0, CHAT_FILES_MAX).flatMap(fileOf) : [];

export const quotedOf = (value: unknown): QuotedFile[] =>
  Array.isArray(value)
    ? value.slice(0, CHAT_FILES_MAX).flatMap((one) => {
        const { id, filename } = record(one) ?? {};
        return snowflake(id) ? [{ id, filename: cut(filename, 255) }] : [];
      })
    : [];

export function heardOf(value: unknown): Heard | null {
  const heard = record(value) ?? {};
  const { id, user, channel, server, thread, text: words, files, forwarded } = heard;
  if (!snowflake(id) || !snowflake(user) || !snowflake(channel) || !text(words, TEXT_MAX))
    return null;
  if (server !== null && !snowflake(server)) return null;
  const answered = record(heard.quoted);
  const named = quotedOf(answered?.files);
  return {
    id,
    user,
    channel,
    server,
    ...(thread === true && { thread }),
    text: words,
    files: filesOf(files),
    ...(named.length > 0 && { quoted: { own: answered?.own === true, files: named } }),
    ...(forwarded === true && { forwarded }),
  };
}

export function deletedOf(value: unknown): Deleted | null {
  const { id, user, channel, server } = record(value) ?? {};
  if (!snowflake(id) || !snowflake(user) || !snowflake(channel)) return null;
  return server === null || snowflake(server) ? { id, user, channel, server } : null;
}
export const deletedId = ({ id }: Pick<Deleted, "id">): string => `deleted-${id}`;

/** A call on the list, with nothing else in it, or null. */
export function callOf(value: unknown): ListenerCall | null {
  const given = record(value) ?? {};
  const { call, channel, message, name, content, button, server, size, hourly, nonce } = given;
  if (call === "server") return snowflake(server) ? { call, server } : null;
  if (!snowflake(channel)) return null;
  if (call === "post" || call === "edit") {
    if (!text(content, CONTENT_MAX) || content.trim() === "") return null;
    const shown = button === undefined ? undefined : buttonOf(button);
    if (shown === null) return null;
    const what = { channel, content, ...(shown && { button: shown }) };
    if (call === "post") {
      if (hourly !== undefined && !snowflake(hourly)) return null;
      if (nonce !== undefined && !isNonce(nonce)) return null;
      return { call, ...what, ...(hourly && { hourly }), ...(nonce && { nonce }) };
    }
    return snowflake(message) ? { call, message, ...what } : null;
  }
  if (call === "file")
    return text(name, 255) &&
      fileName(encodeURIComponent(name)) === name &&
      Number.isSafeInteger(size) &&
      (size as number) > 0 &&
      (size as number) <= CHAT_FILE_MAX_BYTES.discord
      ? { call, channel, name, size: size as number }
      : null;
  if (!snowflake(message)) return null;
  if (call === "remove") return { call, channel, message };
  return call === "thread" && text(name, NAME_MAX) && name.trim() !== ""
    ? { call, channel, message, name }
    : null;
}
/** Discord takes 25 characters. */
const isNonce = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,25}$/.test(value);
function buttonOf(value: unknown): Button | null {
  const { press, id, linkBot } = record(value) ?? {};
  if (press === "open") return linkBot === true ? { press, linkBot: true } : { press };
  return (press === "stop" || press === "see" || press === "new-chat") &&
    typeof id === "string" &&
    /^[A-Za-z0-9_-]{1,64}$/.test(id)
    ? { press, id }
    : null;
}
