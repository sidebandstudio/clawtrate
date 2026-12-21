import { createHash } from "node:crypto";
import { mailbox } from "./record.ts";

/** At most this many events a call returns. */
export const MAX_EVENTS = 50;
/** At most this many messages a search returns. */
export const MAX_MESSAGES = 20;
/** A title, subject, place, sender or snippet is cut to this many characters. */
export const FIELD_CHARS = 200;
/** A message's body or an event's description is cut to this many characters. */
export const BODY_CHARS = 16_000;
/** Each recipient list a call returns or a draft takes holds at most this many addresses. */
export const MAX_ADDRESSES = 20;
/** A reply from Google is read up to this many bytes; a longer one fails. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const origins = {
  calendar: "https://www.googleapis.com/calendar/v3",
  gmail: "https://gmail.googleapis.com/gmail/v1",
};

/** Google answered with an error status, or with something the engine will not read. */
export class GoogleRefused extends Error {
  readonly status: number;
  constructor(status: number) {
    super();
    this.status = status;
  }
}

/** An id the bot passes, put into a path. Never a dot segment or a separator. */
export const googleId = (value: string): boolean =>
  /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,1023}$/.test(value);

/** Untrusted text as plain data: no control or format character but line breaks, cut to `max`. */
export function cut(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const clean = value
    .replace(/\r\n?/g, "\n")
    .replace(/[^\P{Cc}\n\t]|\p{Cf}/gu, "")
    .trim();
  const chars = Array.from(clean);
  return chars.length <= max ? clean : `${chars.slice(0, max - 1).join("")}…`;
}

async function bounded(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new GoogleRefused(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new GoogleRefused(0);
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new GoogleRefused(0);
  }
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** A start or end as Google gives it: a time, or a date for an all-day event. */
const when = (value: unknown) => {
  const { dateTime, date } = record(value);
  return cut(dateTime, 64) || cut(date, 32);
};

const header = (headers: unknown, name: string) =>
  list(headers)
    .map(record)
    .find((each) => typeof each.name === "string" && each.name.toLowerCase() === name)?.value;

/** Base64url text decoded in its charset; one this engine doesn't know reads as UTF-8. */
function decoded(data: unknown, charset = "utf-8"): string {
  if (typeof data !== "string" || !/^[A-Za-z0-9_=-]*$/.test(data)) return "";
  const bytes = Buffer.from(data, "base64url");
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/** A file sent with the message, named or marked as one: never the message's own text. */
function attached(part: Record<string, unknown>): boolean {
  if (typeof part.filename === "string" && part.filename !== "") return true;
  const disposition = header(part.headers, "content-disposition");
  return typeof disposition === "string" && /^\s*attachment\b/i.test(disposition);
}

/** One of the message's own text parts: in the message itself (`data`), or stored apart (`stored`). */
interface TextPart {
  html: boolean;
  charset: string;
  data?: string;
  stored?: string;
}

function textPart(part: Record<string, unknown>, html: boolean): TextPart {
  const type = header(part.headers, "content-type");
  const named =
    typeof type === "string" ? /charset\s*=\s*"?([A-Za-z0-9_.:-]{1,40})/i.exec(type) : null;
  const body = record(part.body);
  const stored = body.attachmentId;
  // Text in the message itself, else text Gmail stores apart: an empty `data` beside an
  // attachment id is the stored kind, and a part with neither has no text to give.
  return {
    html,
    charset: named?.[1] ?? "utf-8",
    ...(typeof body.data === "string" && body.data !== ""
      ? { data: body.data }
      : typeof stored === "string" && googleId(stored)
        ? { stored }
        : {}),
  };
}

/**
 * The message's own text part: its first plain-text part, else its first HTML part, preferring one
 * whose text is in the message itself to one Gmail stores apart. A file sent with the message is
 * never its text, and neither is anything inside one. Parts nest at most 8 deep, 50 to a part.
 */
function textOf(payload: unknown): TextPart | undefined {
  const found: Partial<Record<"plain" | "html" | "storedPlain" | "storedHtml", TextPart>> = {};
  const walk = (part: Record<string, unknown>, depth: number) => {
    if (attached(part)) return;
    const type = typeof part.mimeType === "string" ? part.mimeType.toLowerCase() : "";
    if (type === "text/plain" || type === "text/html") {
      const html = type === "text/html";
      const text = textPart(part, html);
      if (text.data !== undefined) found[html ? "html" : "plain"] ??= text;
      else if (text.stored !== undefined) found[html ? "storedHtml" : "storedPlain"] ??= text;
      return;
    }
    if (depth >= 8) return;
    for (const child of list(part.parts).slice(0, 50)) walk(record(child), depth + 1);
  };
  walk(record(payload), 0);
  return found.plain ?? found.html ?? found.storedPlain ?? found.storedHtml;
}

const ENTITIES: Record<string, string> = {
  "&nbsp;": " ",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&amp;": "&",
};

/**
 * HTML as plain text, in one pass: each tag a space, a line break or a paragraph's end a new line,
 * and a script or style dropped with what it holds. An unclosed tag, script or style ends the text.
 */
function htmlText(html: string): string {
  // Only A to Z folded, so every offset in `lower` is the same in `html`: a full lowercasing can
  // lengthen the text (İ becomes two characters) and move a tag out from under its index.
  const lower = html.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));
  let text = "";
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      text += html.slice(at);
      break;
    }
    text += html.slice(at, open);
    const close = html.indexOf(">", open + 1);
    if (close === -1) break;
    const inside = lower.slice(open + 1, close);
    const closing = inside.startsWith("/");
    const name = /^\/?\s*([a-z0-9]*)/.exec(inside)?.[1] ?? "";
    at = close + 1;
    if (!closing && (name === "script" || name === "style")) {
      // Its end: the next "<" followed by "/" and its name, found without spelling out a tag.
      let end = lower.indexOf("<", at);
      while (end !== -1 && !(lower[end + 1] === "/" && lower.startsWith(name, end + 2)))
        end = lower.indexOf("<", end + 1);
      if (end === -1) break;
      const after = html.indexOf(">", end);
      at = after === -1 ? html.length : after + 1;
      text += " ";
    } else text += name === "br" || (closing && name === "p") ? "\n" : " ";
  }
  return text
    .replace(/&(?:nbsp|lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity]!)
    .replace(/[ \t]+/g, " ");
}

/** A header value in RFC 2047 encoded words, each within 75 characters, when it is not ASCII. */
function encodedHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const words: string[] = [];
  let word = "";
  for (const char of value) {
    if (Buffer.byteLength(word + char) > 45) {
      words.push(word);
      word = "";
    }
    word += char;
  }
  if (word) words.push(word);
  return words.map((each) => `=?UTF-8?B?${Buffer.from(each).toString("base64")}?=`).join("\r\n ");
}

export interface DraftInput {
  to: readonly string[];
  cc?: readonly string[] | undefined;
  subject: string;
  body: string;
}

/** The draft's message as Gmail's raw field takes it; undefined when an address is not simple. */
export function draftMessage({ to, cc = [], subject, body }: DraftInput): string | undefined {
  const addresses = [...to, ...cc];
  if (!to.length || addresses.length > MAX_ADDRESSES || !addresses.every(mailbox)) return undefined;
  const text = Buffer.from(body.replace(/\r?\n/g, "\r\n")).toString("base64");
  const lines = [
    `To: ${to.join(", ")}`,
    ...(cc.length ? [`Cc: ${cc.join(", ")}`] : []),
    `Subject: ${encodedHeader(subject.replace(/[\r\n]+/g, " "))}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    ...(text.match(/.{1,76}/g) ?? []),
  ];
  return Buffer.from(lines.join("\r\n")).toString("base64url");
}

/** One file that goes with an email: its name, its type and its bytes. */
export interface MailFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

export interface MailInput {
  from: string;
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
  subject: string;
  body: string;
  files: readonly MailFile[];
}

/** Base64 text in lines of 76 characters, as a message body carries it. */
const lines76 = (bytes: Uint8Array): string[] =>
  Buffer.from(bytes)
    .toString("base64")
    .match(/.{1,76}/g) ?? [];

/** A file's name as a quoted header value: plain ASCII as it is, anything else RFC 2231 encoded. */
function fileName(name: string): string {
  const clean = name.replace(/[\r\n"\\]/g, "_");
  if (/^[\x20-\x7e]*$/.test(clean)) return `filename="${clean}"`;
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16)}`,
  );
  return `filename*=UTF-8''${encoded}`;
}

/**
 * The email exactly as it would go, in Gmail's raw form, and the SHA-256 of that whole message:
 * the same input always gives the same message, so its digest names it. Undefined when an address
 * is not simple, or when it is to nobody.
 */
export function mailMessage(input: MailInput): { raw: string; digest: string } | undefined {
  const { from, to, cc, bcc, subject, body, files } = input;
  const addresses = [...to, ...cc, ...bcc];
  if (!to.length || addresses.length > MAX_ADDRESSES || !addresses.every(mailbox) || !mailbox(from))
    return undefined;
  const text = lines76(Buffer.from(body.replace(/\r?\n/g, "\r\n")));
  const textPart = [
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    ...text,
  ];
  const head = [
    `From: ${from}`,
    `To: ${to.join(", ")}`,
    ...(cc.length ? [`Cc: ${cc.join(", ")}`] : []),
    ...(bcc.length ? [`Bcc: ${bcc.join(", ")}`] : []),
    `Subject: ${encodedHeader(subject.replace(/[\r\n]+/g, " "))}`,
    "MIME-Version: 1.0",
  ];
  let message: string[];
  if (files.length === 0) message = [...head, ...textPart];
  else {
    // Made from the message's own content, so the same email is always the same bytes.
    const parts = createHash("sha256").update(JSON.stringify([head, text]));
    for (const file of files) parts.update(file.name).update(file.type).update(file.bytes);
    const boundary = `clawtrate-${parts.digest("hex").slice(0, 32)}`;
    message = [
      ...head,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      ...textPart,
      ...files.flatMap((file) => [
        `--${boundary}`,
        `Content-Type: ${file.type}`,
        "Content-Transfer-Encoding: base64",
        `Content-Disposition: attachment; ${fileName(file.name)}`,
        "",
        ...lines76(file.bytes),
      ]),
      `--${boundary}--`,
    ];
  }
  const bytes = Buffer.from(message.join("\r\n"));
  return {
    raw: bytes.toString("base64url"),
    digest: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** Gmail answered a send, but not with the message it sent: whether it went is not known. */
export class SendUnconfirmed extends Error {}

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  location: string;
  description?: string;
  attendees?: string[];
}

export interface MailMessage {
  id: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  snippet?: string;
  body?: string;
}

/** Each call takes the access token it uses. The test server replaces both origins together. */
export function googleApi(testOrigin?: string) {
  if (testOrigin !== undefined && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(testOrigin))
    throw new Error();
  async function call(
    api: keyof typeof origins,
    path: string,
    access: string,
    signal: AbortSignal,
    body?: unknown,
  ) {
    const base = testOrigin ? testOrigin + new URL(origins[api]).pathname : origins[api];
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${access}`,
        ...(body !== undefined && { "content-type": "application/json" }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new GoogleRefused(response.status);
    }
    return record(await bounded(response));
  }

  const event = (item: unknown, full: boolean): CalendarEvent => {
    const each = record(item);
    return {
      id: cut(each.id, 1024),
      title: cut(each.summary, FIELD_CHARS),
      start: when(each.start),
      end: when(each.end),
      location: cut(each.location, FIELD_CHARS),
      ...(full && {
        description: cut(each.description, BODY_CHARS),
        attendees: list(each.attendees)
          .slice(0, MAX_ADDRESSES)
          .map((one) => cut(record(one).email, FIELD_CHARS))
          .filter(Boolean),
      }),
    };
  };

  const message = (item: Record<string, unknown>) => {
    const headers = record(item.payload).headers;
    return {
      id: cut(item.id, 1024),
      from: cut(header(headers, "from"), FIELD_CHARS),
      to: cut(header(headers, "to"), FIELD_CHARS),
      subject: cut(header(headers, "subject"), FIELD_CHARS),
      date: cut(header(headers, "date"), 64),
    };
  };

  return {
    async events(
      access: string,
      range: { from: string; to: string; query?: string | undefined; max: number },
      signal: AbortSignal,
    ): Promise<CalendarEvent[]> {
      const query = new URLSearchParams({
        timeMin: range.from,
        timeMax: range.to,
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: String(range.max),
        ...(range.query && { q: range.query }),
      });
      const data = await call("calendar", `/calendars/primary/events?${query}`, access, signal);
      return list(data.items)
        .slice(0, range.max)
        .map((item) => event(item, false));
    },
    async event(access: string, id: string, signal: AbortSignal): Promise<CalendarEvent> {
      if (!googleId(id)) throw new GoogleRefused(404);
      const path = `/calendars/primary/events/${encodeURIComponent(id)}`;
      return event(await call("calendar", path, access, signal), true);
    },
    /** One request finds the ids, then one per message reads its headers. */
    async search(
      access: () => Promise<string>,
      search: { query: string; max: number },
      signal: AbortSignal,
    ): Promise<MailMessage[]> {
      const query = new URLSearchParams({ q: search.query, maxResults: String(search.max) });
      const found = await call("gmail", `/users/me/messages?${query}`, await access(), signal);
      const ids = list(found.messages)
        .slice(0, search.max)
        .map((each) => record(each).id)
        .filter((id): id is string => typeof id === "string" && googleId(id));
      const messages: MailMessage[] = [];
      for (const id of ids) {
        const metadata = new URLSearchParams({ format: "metadata" });
        for (const name of ["From", "To", "Subject", "Date"])
          metadata.append("metadataHeaders", name);
        const path = `/users/me/messages/${encodeURIComponent(id)}?${metadata}`;
        const item = await call("gmail", path, await access(), signal);
        messages.push({ ...message(item), snippet: cut(item.snippet, FIELD_CHARS) });
      }
      return messages;
    },
    /** The message, then, when its own text is stored apart, that text: never a file sent with it. */
    async message(
      access: () => Promise<string>,
      id: string,
      signal: AbortSignal,
    ): Promise<MailMessage> {
      if (!googleId(id)) throw new GoogleRefused(404);
      const path = `/users/me/messages/${encodeURIComponent(id)}`;
      const item = await call("gmail", `${path}?format=full`, await access(), signal);
      const part = textOf(item.payload);
      let data = part?.data;
      if (part?.stored !== undefined) {
        const stored = `${path}/attachments/${encodeURIComponent(part.stored)}`;
        const answer = await call("gmail", stored, await access(), signal);
        if (typeof answer.data !== "string") throw new GoogleRefused(0);
        data = answer.data;
      }
      const words = part ? decoded(data, part.charset) : "";
      return { ...message(item), body: cut(part?.html ? htmlText(words) : words, BODY_CHARS) };
    },
    /** Only Gmail's drafts create call. It never sends. */
    async draft(access: string, raw: string, signal: AbortSignal): Promise<void> {
      await call("gmail", "/users/me/drafts", access, signal, { message: { raw } });
    },
    /**
     * Gmail's send, once, for a message the person approved: the sent message's id, Gmail's own
     * receipt. An error status throws `GoogleRefused`; an answer without the sent message's id,
     * or one that can't be read, throws `SendUnconfirmed`. Any other failure is passed on as it
     * came. Nothing here sends again.
     */
    async send(access: string, raw: string, signal: AbortSignal): Promise<string> {
      let sent: Record<string, unknown>;
      try {
        sent = await call("gmail", "/users/me/messages/send", access, signal, { raw });
      } catch (error) {
        // An answer that came with a success status but could not be read.
        if (error instanceof GoogleRefused && error.status === 0) throw new SendUnconfirmed();
        throw error;
      }
      if (typeof sent.id !== "string" || !googleId(sent.id)) throw new SendUnconfirmed();
      return sent.id;
    },
  };
}

export type GoogleApi = ReturnType<typeof googleApi>;
