import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { inTurns } from "../bots/files.ts";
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
/** At most this many of the files sent with one message are named. */
const MAX_FILES = 50;
/** A reply from Google is read up to this many bytes; a longer one fails. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

const origins = {
  // Google's own server for AI tools. The engine is no general client of it: each read is one POST
  // that calls one tool of `CalendarTool`, and one answer.
  calendar: "https://calendarmcp.googleapis.com/mcp/v1",
  gmail: "https://gmail.googleapis.com/gmail/v1",
  // Takes the message itself, not as base64 in JSON: up to 36,700,160 bytes (`mediaUpload` in
  // Gmail's discovery document), with the same permission as the address above.
  gmailUpload: "https://gmail.googleapis.com/upload/gmail/v1",
};

/** The only tools of Google's Calendar server the engine calls. */
type CalendarTool = "list_events" | "get_event";
/** Every kind of event: left out, Google gives no working locations and no birthdays. */
const EVENT_TYPES = [
  "DEFAULT",
  "OUT_OF_OFFICE",
  "FOCUS_TIME",
  "WORKING_LOCATION",
  "BIRTHDAY",
  "FROM_GMAIL",
];

/** Google answered with an error status, or with something the engine will not read. */
export class GoogleRefused extends Error {
  readonly status: number;
  constructor(status: number) {
    super();
    this.status = status;
  }
}

/** Google's own daily limit for Clawtrate is used up. */
export class GoogleDayUsedUp extends Error {}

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
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    if (!response.headers.get("content-type")?.startsWith("text/event-stream"))
      return JSON.parse(text);
    // One message, its data on one line or several.
    const data = text.split(/\r\n|\r|\n/).filter((line) => line.startsWith("data:"));
    return JSON.parse(data.map((line) => line.slice("data:".length)).join("\n"));
  } catch {
    throw new GoogleRefused(0);
  }
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * The limits Google's error names, in `google.rpc.ErrorInfo` or `google.rpc.QuotaFailure`: one for
 * a whole day says so in its name (`A_DAY`), and any other may be over in a minute.
 */
const limitsIn = (answer: unknown): string[] =>
  list(record(record(answer).error).details)
    .map(record)
    .flatMap((detail) => [
      record(detail.metadata).quota_limit,
      ...list(detail.violations).map((each) => record(each).quotaId),
    ])
    .filter((limit) => typeof limit === "string");
const A_DAY = /per[-_ ]?day/i;

/** A start or end as Google gives it: a time, or a date for an all-day event. */
const when = (value: unknown) => {
  const { dateTime, date } = record(value);
  return cut(dateTime, 64) || cut(date, 32);
};
/**
 * The same of a single event, which Google gives in UTC with the time zone it was made in beside it:
 * as that zone's clock shows it, with its offset. One that says no offset stays as it is.
 */
const whenThere = (value: unknown) => {
  const { dateTime, timeZone } = record(value);
  if (typeof dateTime !== "string" || typeof timeZone !== "string") return when(value);
  if (!/(?:Z|[+-]\d\d:\d\d)$/i.test(dateTime)) return when(value);
  try {
    const at = new Date(dateTime);
    const zone = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
      .formatToParts(at)
      .find(({ type }) => type === "timeZoneName")!.value;
    // This locale writes them as 2026-12-31 09:00:00.
    const clock = { timeZone, dateStyle: "short", timeStyle: "medium" } as const;
    const [day, time] = new Intl.DateTimeFormat("sv-SE", clock).format(at).split(" ");
    return `${day}T${time}${zone.slice("GMT".length) || "+00:00"}`;
  } catch {
    // A time or a zone that isn't one.
    return when(value);
  }
};

/**
 * A Gmail search with each day in it as the second it begins on this computer's clock, as Gmail's
 * own search box means it. Gmail's API reads a date as midnight Pacific time instead:
 * https://developers.google.com/workspace/gmail/api/guides/filtering
 */
const daysHere = (query: string): string =>
  query.replace(
    /\b(after|before):(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?![\d/-])/gi,
    (_, operator: string, year: string, month: string, day: string) =>
      `${operator}:${new Date(Number(year), Number(month) - 1, Number(day)).getTime() / 1000}`,
  );

const header = (headers: unknown, name: string) =>
  list(headers)
    .map(record)
    .find((each) => typeof each.name === "string" && each.name.toLowerCase() === name)?.value;

/**
 * Base64url text decoded in its charset; one this engine doesn't know reads as UTF-8. `inline`: text
 * in the message itself, which Gmail has turned into UTF-8 while its header still names the sender's
 * charset. Text it stores apart comes as the sender wrote it.
 */
function decoded(data: unknown, charset: string, inline: boolean): string {
  if (typeof data !== "string" || !/^[A-Za-z0-9_=-]*$/.test(data)) return "";
  const bytes = Buffer.from(data, "base64url");
  if (inline && isUtf8(bytes)) return bytes.toString("utf8");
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

/** One of the message's own text parts, as written, or where Gmail stores it apart (`stored`). */
interface TextPart {
  html: boolean;
  charset: string;
  text: string;
  stored?: string;
}

/** The number of each address that a message's text links to. */
type Links = Map<string, number>;

const plain = (words: string, html: boolean, links: Links = new Map()) =>
  cut(html ? htmlText(words, links) : words, Infinity);

function textPart(part: Record<string, unknown>, html: boolean): TextPart {
  const type = header(part.headers, "content-type");
  const named =
    typeof type === "string" ? /charset\s*=\s*"?([A-Za-z0-9_.:-]{1,40})/i.exec(type) : null;
  const charset = named?.[1] ?? "utf-8";
  const { data, attachmentId } = record(part.body);
  // An empty `data` beside an attachment id is the stored kind.
  const stored = !data && typeof attachmentId === "string" && googleId(attachmentId);
  return {
    html,
    charset,
    text: decoded(data, charset, true),
    ...(stored && { stored: attachmentId }),
  };
}

/**
 * The message's own text, in order: a picture between two paragraphs parts them. Of a
 * `multipart/alternative`, whose parts are one text in several forms, the first plain one that says
 * anything, else the first HTML one, preferring text in the message itself to text Gmail stores
 * apart. A file sent with the message is never its text, and neither is anything inside one. Parts
 * nest at most 8 deep, 50 to a part.
 */
function textsOf(part: Record<string, unknown>, depth = 0): TextPart[] {
  if (attached(part)) return [];
  const type = typeof part.mimeType === "string" ? part.mimeType.toLowerCase() : "";
  if (type === "text/plain" || type === "text/html") {
    const own = textPart(part, type === "text/html");
    return plain(own.text, own.html) || own.stored ? [own] : [];
  }
  if (depth >= 8) return [];
  const parts = list(part.parts)
    .slice(0, 50)
    .map((child) => textsOf(record(child), depth + 1))
    .filter((texts) => texts.length > 0);
  if (type !== "multipart/alternative") return parts.flat();
  const rank = (texts: TextPart[]) =>
    (texts.some(({ stored }) => stored) ? 2 : 0) + (texts.some(({ html }) => html) ? 1 : 0);
  return parts.sort((one, other) => rank(one) - rank(other))[0] ?? [];
}

/** The files sent with a message, as far in as its text is looked for. */
function filesOf(part: Record<string, unknown>, depth = 0): string[] {
  if (attached(part)) return [cut(part.filename, FIELD_CHARS) || cut(part.mimeType, FIELD_CHARS)];
  if (depth >= 8) return [];
  return list(part.parts).flatMap((child) => filesOf(record(child), depth + 1));
}

/** The names HTML gives U+00A0 to U+00FF, in their order. */
const LATIN =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn " +
  "sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave " +
  "Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml " +
  "ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN " +
  "szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute " +
  "icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml " +
  "yacute thorn yuml";
/** The other names mail uses. One that isn't here stays as it is written. */
const ENTITIES = new Map<string, string>([
  ...LATIN.split(" ").map((name, at): [string, string] => [name, String.fromCharCode(0xa0 + at)]),
  ...Object.entries({
    ...{ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" },
    ...{ ndash: "–", mdash: "—", hellip: "…", bull: "•", minus: "−", euro: "€", trade: "™" },
    ...{ lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„" },
    ...{ lsaquo: "‹", rsaquo: "›", prime: "′", Prime: "″", dagger: "†", Dagger: "‡" },
    ...{ larr: "←", uarr: "↑", rarr: "→", darr: "↓", le: "≤", ge: "≥", ne: "≠", infin: "∞" },
    ...{ OElig: "Œ", oelig: "œ", Scaron: "Š", scaron: "š", Yuml: "Ÿ", hearts: "♥" },
    ...{ ensp: " ", emsp: " ", thinsp: " ", zwnj: "", zwj: "", lrm: "", rlm: "" },
  }),
]);

/** Text with each character that HTML writes as a code put back, once: `&amp;lt;` is `&lt;`. */
const unescaped = (text: string) =>
  text.replace(/&(?:#(\d+);?|#x([\da-f]+);?|([a-z]+\d*);)/gi, (whole, ten, sixteen, name) => {
    if (name) return ENTITIES.get(name) ?? whole;
    const code = ten ? Number(ten) : parseInt(sixteen, 16);
    // HTML reads these as the characters Windows has there, such as 146 for ’.
    if (code >= 0x80 && code < 0xa0)
      return new TextDecoder("windows-1252").decode(Uint8Array.of(code));
    return code > 0x10ffff ? whole : String.fromCodePoint(code);
  });

/** What begins and ends on a line of its own. */
const BLOCK =
  /^(?:address|article|blockquote|center|d[dlt]|div|footer|form|h[1-6r]|header|li|main|nav|ol|p|pre|section|table|tr|ul)$/;

/** An address without what people leave out when they write it. */
const bare = (address: string) =>
  address
    .replace(/^https?:\/\//i, "")
    .replace(/\/$/, "")
    .toLowerCase();

/** A tag's attribute, the first of that name: never one written inside another's value. */
const attribute = (tag: string, name: string) => {
  const inside = tag.replace(/^<[^\s/]*/, "");
  for (const [, key, ...values] of inside.matchAll(
    /([^\s=>"'/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
  ))
    if (key!.toLowerCase() === name)
      return unescaped(values.find((value) => value !== undefined) ?? "")
        .replace(/\s+/g, " ")
        .trim();
  return "";
};

/** Where the tag that opens at `open` ends: a ">" in an attribute's quotes is not its end. */
function tagEnd(html: string, open: number): number {
  const mark = />|=\s*(["'])/g;
  mark.lastIndex = open;
  for (let found = mark.exec(html); found; found = mark.exec(html)) {
    if (found[1] === undefined) return found.index;
    const quote = html.indexOf(found[1], mark.lastIndex);
    // Never closed: a ">" ends it after all, or every word after it would be lost.
    if (quote === -1) return html.indexOf(">", open);
    mark.lastIndex = quote + 1;
  }
  return -1;
}

/**
 * HTML as plain text, in one pass: a line for each block, a picture as the words it has for who
 * can't see it, and nothing of a comment, script, style or title. An unclosed one ends the text, as
 * an unclosed tag does. A link has a number after its words, from `links`, which gets its address.
 */
function htmlText(html: string, links: Links): string {
  // Only A to Z folded, so every offset in `lower` is the same in `html`: a full lowercasing can
  // lengthen the text (İ becomes two characters) and move a tag out from under its index.
  const lower = html.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));
  const lines: string[] = [];
  let line = "";
  let link: { address: string; words: string } | undefined;
  let pre = false;
  let at = 0;
  const say = (words: string) => {
    line += words;
    if (link) link.words += words;
  };
  const words = (from: number, to: number) => {
    const raw = html.slice(from, to);
    // A line's end in the source is only a space, but where the text is laid out already.
    if (!pre) return say(unescaped(raw.replace(/\s+/g, " ")));
    raw.split(/\r\n?|\n/).forEach((each, index) => {
      if (index > 0) endLine(true);
      say(unescaped(each));
    });
  };
  const endLine = (blank: boolean) => {
    // Newsletters fill the line under their subject with characters nobody sees.
    const seen = line.replace(/[\p{Cf}\u034f]/gu, "");
    const said = pre ? seen.trimEnd() : seen.replace(/\s+/g, " ").trim();
    if (said || (blank && lines.at(-1) !== "")) lines.push(said);
    line = "";
  };
  const endLink = () => {
    const said = link?.words.trim();
    // Words that are the address already say where it goes.
    if (link && said && bare(said) !== bare(link.address)) {
      const number = links.get(link.address) ?? links.size + 1;
      links.set(link.address, number);
      // A link around a whole block ends after the block's last line.
      if (line.trim() || lines.length === 0) line += ` [${number}]`;
      else lines.push(`${lines.pop()} [${number}]`);
    }
    link = undefined;
  };
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      words(at, html.length);
      break;
    }
    words(at, open);
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      if (end === -1) break;
      at = end + 3;
      continue;
    }
    if (!/[a-z/!?]/.test(lower[open + 1] ?? "")) {
      // No tag begins so: it is the sign a person wrote.
      say("<");
      at = open + 1;
      continue;
    }
    const close = tagEnd(html, open);
    if (close === -1) break;
    const inside = lower.slice(open + 1, close);
    const closing = inside.startsWith("/");
    const name = /^\/?\s*([a-z0-9]*)/.exec(inside)?.[1] ?? "";
    at = close + 1;
    if (!closing && (name === "script" || name === "style" || name === "title")) {
      // Its end: the next "<" followed by "/" and its name, found without spelling out a tag.
      let end = lower.indexOf("<", at);
      while (end !== -1 && !(lower[end + 1] === "/" && lower.startsWith(name, end + 2)))
        end = lower.indexOf("<", end + 1);
      if (end === -1) break;
      const after = html.indexOf(">", end);
      at = after === -1 ? html.length : after + 1;
      say(" ");
    } else if (name === "a") {
      endLink();
      const address = closing ? "" : attribute(html.slice(open, close), "href");
      if (/^https?:\/\/\S+$/i.test(address)) link = { address, words: "" };
    } else if (name === "img") say(` ${attribute(html.slice(open, close), "alt")} `);
    else if (name === "br") endLine(true);
    else if (BLOCK.test(name)) {
      endLine(false);
      if (name === "pre") pre = !closing;
    }
    // Two cells of a row are two words; the bold half of a word is not.
    else if (name === "td" || name === "th") say(" ");
  }
  endLink();
  endLine(false);
  return lines.join("\n");
}

/**
 * A message's text with the addresses it links to under it, so that the long ones of a newsletter
 * never push its words past the limit.
 */
function withAddresses(words: string, links: Links): string {
  if (links.size === 0) return cut(words, BODY_CHARS);
  // Room for the line that says how many are missing. A number cut in half names no link.
  let text = cut(words, BODY_CHARS - 60).replace(/ ?\[\d*…$/, "…");
  let left = 0;
  for (const [address, number] of links) {
    const listed = `\n[${number}] ${address}`;
    if (text.length + listed.length > BODY_CHARS - 60) left++;
    else text += listed;
  }
  return left ? `${text}\n(${left} more link addresses don't fit here.)` : text;
}

/** RFC 5322 section 2.1.1: a line MUST be at most 998 characters, and SHOULD be at most 78. */
const LINE_CHARS = 78;

/**
 * A list of addresses as one header field, folded between addresses, never inside one, so each line
 * stays within 78 characters (RFC 5322 sections 2.1.1 and 2.2.3, with the folding white space that
 * section 3.4 allows around each comma). An address too long for that has a line to itself: at
 * most 254 characters, well within the 998 every mail service takes.
 */
function addressHeader(name: string, addresses: readonly string[]): string {
  const lines: string[] = [];
  let line = `${name}:`;
  addresses.forEach((address, index) => {
    const item = index < addresses.length - 1 ? `${address},` : address;
    if (index > 0 && line.length + 1 + item.length > LINE_CHARS) {
      lines.push(line);
      line = "";
    }
    line += ` ${item}`;
  });
  return [...lines, line].join("\r\n");
}

/**
 * A subject in RFC 2047 encoded words when it is not ASCII or holds `=?`: written plain, words that
 * look encoded would be read as something else. RFC 2047 section 2 keeps each line that holds an
 * encoded word within 76 characters, and the first line holds `Subject: ` too. A plain subject is
 * at most 300 characters, within 998.
 */
function encodedHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value) && !value.includes("=?")) return value;
  // `=?UTF-8?B?` and `?=` take 12 characters, and every 3 bytes take 4 in base64: 39 bytes make a
  // line of 73 after `Subject: `, and 45 bytes one of 73 after the folding space.
  const words: string[] = [];
  let word = "";
  for (const char of value) {
    if (Buffer.byteLength(word + char) > (words.length ? 45 : 39)) {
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
    addressHeader("To", to),
    ...(cc.length ? [addressHeader("Cc", cc)] : []),
    `Subject: ${encodedHeader(subject.replace(/[\r\n]+/g, " "))}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    ...(text.match(/.{1,76}/g) ?? []),
  ];
  return Buffer.from(lines.join("\r\n")).toString("base64url");
}

export interface MailInput {
  from: string;
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
  subject: string;
  body: string;
}

/**
 * The lines of the email's own header fields, and those of its text with the fields that say how it
 * is written. Undefined when an address is not simple, or when it is to nobody.
 */
function mailLines(input: MailInput): { head: string[]; text: string[] } | undefined {
  const { from, to, cc, bcc, subject, body } = input;
  const addresses = [...to, ...cc, ...bcc];
  if (!to.length || addresses.length > MAX_ADDRESSES || !addresses.every(mailbox) || !mailbox(from))
    return undefined;
  const head = [
    `From: ${from}`,
    addressHeader("To", to),
    ...(cc.length ? [addressHeader("Cc", cc)] : []),
    ...(bcc.length ? [addressHeader("Bcc", bcc)] : []),
    `Subject: ${encodedHeader(subject.replace(/[\r\n]+/g, " "))}`,
    "MIME-Version: 1.0",
  ];
  const text = [
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    ...base64Lines(Buffer.from(body.replace(/\r?\n/g, "\r\n"))),
  ];
  return { head, text };
}

/** Bytes in base64, in lines of 76 characters, the most RFC 2045 section 6.8 allows. */
const base64Lines = (bytes: Buffer): string[] => bytes.toString("base64").match(/.{1,76}/g) ?? [];

/**
 * The email exactly as it would go, in Gmail's raw form, and the SHA-256 of that whole message:
 * the same input always gives the same message, so its digest names it. Undefined when an address
 * is not simple, or when it is to nobody.
 */
export function mailMessage(input: MailInput): { raw: string; digest: string } | undefined {
  const lines = mailLines(input);
  if (!lines) return undefined;
  const bytes = Buffer.from([...lines.head, ...lines.text].join("\r\n"));
  return {
    raw: bytes.toString("base64url"),
    digest: createHash("sha256").update(bytes).digest("hex"),
  };
}

/** A file an email carries, whole. */
export interface MailFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

/**
 * What stands between the parts of an email with files. Every part is in base64, which has no `-`,
 * so no line of one can be read as this. It is always the same, as the same input has to give the
 * same message.
 */
const BOUNDARY = "=_part";
/** How much of a file one step encodes and digests: whole base64 lines of 57 bytes. */
const PIECE_BYTES = 57 * 8192;

/**
 * A file's name as its part gives it: plain when it is short and has only characters that mean
 * nothing here, else in UTF-8 as RFC 2231 writes it, a few characters to a line. A line break or a
 * quote in a name never reaches the message as one.
 */
function fileNameField(name: string): string {
  if (/^[\w ().,+-]{1,60}$/.test(name)) return ` filename="${name}"`;
  const lines: string[] = [];
  let line = "";
  for (const char of name.toWellFormed()) {
    const written = /^[\w.-]$/.test(char)
      ? char
      : Array.from(Buffer.from(char), (byte) => `%${byte.toString(16).padStart(2, "0")}`)
          .join("")
          .toUpperCase();
    if (line.length + written.length > 54) {
      lines.push(line);
      line = "";
    }
    line += written;
  }
  if (lines.length === 0) return ` filename*=UTF-8''${line}`;
  return [...lines, line]
    .map((each, n) => ` filename*${n}*=${n === 0 ? "UTF-8''" : ""}${each}`)
    .join(";\r\n");
}

/**
 * A file's type as its part gives it. A message or a set of parts may not be written in base64
 * (RFC 2045 section 6.4), so a saved email goes as plain bytes, as does a type that is not simple.
 */
const fileType = (type: string): string =>
  /^(?!message\/|multipart\/)[a-z0-9]+\/[a-z0-9.+-]{1,100}$/i.test(type)
    ? type
    : "application/octet-stream";

function* messageWithFiles(
  input: MailInput,
  files: readonly MailFile[],
): Generator<void, { message: Buffer; digest: string } | undefined> {
  const lines = mailLines(input);
  if (!lines) return undefined;
  const { head, text } = lines;
  const hash = createHash("sha256");
  const pieces: Buffer[] = [];
  const add = (words: string) => {
    const piece = Buffer.from(words);
    hash.update(piece);
    pieces.push(piece);
  };
  add(
    [
      ...head,
      `Content-Type: multipart/mixed; boundary="${BOUNDARY}"`,
      "",
      `--${BOUNDARY}`,
      ...text,
    ].join("\r\n"),
  );
  for (const { name, type, bytes } of files) {
    add(
      [
        "",
        `--${BOUNDARY}`,
        `Content-Type: ${fileType(type)}`,
        "Content-Transfer-Encoding: base64",
        "Content-Disposition: attachment;",
        fileNameField(name),
        "",
        "",
      ].join("\r\n"),
    );
    const whole = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = 0; at < whole.length; at += PIECE_BYTES) {
      if (at > 0) add("\r\n");
      add(base64Lines(whole.subarray(at, at + PIECE_BYTES)).join("\r\n"));
      yield;
    }
  }
  add(`\r\n--${BOUNDARY}--\r\n`);
  return { message: Buffer.concat(pieces), digest: hash.digest("hex") };
}

/**
 * The email with its files exactly as it would go, and the SHA-256 of that whole message, as
 * `mailMessage` gives one without: the same words and the same files, with the same names in the
 * same order, always give the same message. A large one takes a while, so it is made a piece at a
 * time and the engine goes on with other work in between. Undefined as for `mailMessage`.
 */
export const mailMessageWithFiles = (input: MailInput, files: readonly MailFile[]) =>
  inTurns(messageWithFiles(input, files));

/** Gmail answered a send, but not with the message it sent: whether it went is not known. */
export class SendUnconfirmed extends Error {}

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  location: string;
  /** Said only where they hold: this account declined it, it blocks no time, it is off. */
  declined?: true;
  free?: true;
  cancelled?: true;
  description?: string;
  attendees?: string[];
  /** The guest entries Google gave that `attendees` leaves out: past its most, or no address. */
  attendees_left_out?: number;
  /** This account may not see the other guests, so Google may have given it none but itself. */
  attendees_hidden?: true;
}

export interface MailMessage {
  id: string;
  from: string;
  to: string;
  /** These two only of one message, where it has them. */
  cc?: string;
  reply_to?: string;
  subject: string;
  date: string;
  snippet?: string;
  body?: string;
  /** The names of the files sent with it, or a nameless one's type. Only of one message. */
  files?: string[];
  files_left_out?: number;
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
    // A whole message for Gmail's upload address, up to 36 MB: a second more for each 150 KB.
    const upload = Buffer.isBuffer(body) ? (body as Buffer<ArrayBuffer>) : undefined;
    const base = testOrigin ? testOrigin + new URL(origins[api]).pathname : origins[api];
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${access}`,
        ...(body !== undefined && {
          "content-type": upload ? "message/rfc822" : "application/json",
        }),
        ...(api === "calendar" && { accept: "application/json, text/event-stream" }),
      },
      ...(body !== undefined && { body: upload ?? JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(15_000 + Math.ceil((upload?.length ?? 0) / 150)),
      ]),
    });
    if (!response.ok) {
      if (api === "calendar" && [403, 429].includes(response.status)) {
        const limits = limitsIn(await bounded(response).catch(() => undefined));
        if (limits.some((limit) => A_DAY.test(limit))) throw new GoogleDayUsedUp();
        // Google may send either status for a limit.
        if (limits.length > 0) throw new GoogleRefused(429);
      } else await response.body?.cancel();
      throw new GoogleRefused(response.status);
    }
    return record(await bounded(response));
  }

  /**
   * One call of one tool: what it gives as `structuredContent`. A tool that failed says so with
   * `isError` in an answer with a success status, and why only in words, which nobody is told.
   */
  async function calendar(
    tool: CalendarTool,
    input: Record<string, unknown>,
    access: string,
    signal: AbortSignal,
  ) {
    const body = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: tool, arguments: input },
    };
    const result = record((await call("calendar", "", access, signal, body)).result);
    if (result.isError === true) {
      const words = list(result.content)
        .map((part) => record(part).text)
        .join("\n");
      if (tool === "get_event" && /not (?:be )?found/i.test(words)) throw new GoogleRefused(404);
      throw new GoogleRefused(/permission|insufficient/i.test(words) ? 403 : 0);
    }
    const { structuredContent } = result;
    if (typeof structuredContent !== "object" || structuredContent === null)
      throw new GoogleRefused(0);
    return record(structuredContent);
  }

  const event = (item: unknown, full: boolean): CalendarEvent => {
    const each = record(item);
    const time = full ? whenThere : when;
    const guests = list(each.attendees);
    const hidden =
      record(each.guestPermissions).guestsCanSeeGuests === false &&
      record(each.organizer).self !== true;
    const attendees = guests
      .slice(0, MAX_ADDRESSES)
      .map((one) => cut(record(one).email, FIELD_CHARS))
      .filter(Boolean);
    return {
      id: cut(each.id, 1024),
      title: cut(each.summary, FIELD_CHARS),
      start: time(each.start),
      end: time(each.end),
      location: cut(each.location, FIELD_CHARS),
      ...(guests
        .map(record)
        .some((one) => one.self === true && one.responseStatus === "declined") && {
        declined: true as const,
      }),
      ...(each.availability === "AVAILABILITY_FREE" && { free: true as const }),
      ...(each.status === "cancelled" && { cancelled: true as const }),
      ...(full && {
        description: cut(each.description, BODY_CHARS),
        attendees,
        attendees_left_out: guests.length - attendees.length,
        ...(hidden && { attendees_hidden: true as const }),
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
    /**
     * UTC times, as `toISOString` writes them. `received`: how many events Google gave. `more`: the
     * range may hold others, as it gave as many as were asked for, or says there is a next page.
     */
    async events(
      access: () => Promise<string>,
      range: { from: string; to: string; query?: string | undefined; max: number },
      signal: AbortSignal,
    ): Promise<{ events: CalendarEvent[]; received: number; more: boolean }> {
      // Each time with its offset is one instant, whatever the calendar's time zone. A `timeZone`
      // beside them could change the zone of the times that come back.
      const instant = (time: string) => `${time.slice(0, 19)}+00:00`;
      const input = {
        startTime: instant(range.from),
        endTime: instant(range.to),
        eventType: EVENT_TYPES,
        orderBy: "startTime",
        pageSize: range.max,
        ...(range.query && { fullText: range.query }),
      };
      const data = await calendar("list_events", input, await access(), signal);
      const received = list(data.events);
      const items = received.slice(0, range.max);
      // A series instead of its events has the dates of its first one: never told as this range's.
      if (
        items.map(record).some((each) => list(each.recurrence).length > 0 && !each.recurringEventId)
      )
        throw new GoogleRefused(0);
      return {
        events: items.map((item) => event(item, false)),
        received: received.length,
        more: received.length >= range.max || Boolean(data.nextPageToken),
      };
    },
    async event(
      access: () => Promise<string>,
      id: string,
      signal: AbortSignal,
    ): Promise<CalendarEvent> {
      if (!googleId(id)) throw new GoogleRefused(404);
      return event(await calendar("get_event", { eventId: id }, await access(), signal), true);
    },
    /**
     * One request finds the ids, then one per message reads its headers. `more`: Gmail has others
     * that match.
     */
    async search(
      access: () => Promise<string>,
      search: { query: string; max: number },
      signal: AbortSignal,
    ): Promise<{ messages: MailMessage[]; more: boolean }> {
      const q = daysHere(search.query);
      const query = new URLSearchParams({ q, maxResults: String(search.max) });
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
        messages.push({
          ...message(item),
          snippet: cut(unescaped(String(item.snippet ?? "")), FIELD_CHARS),
        });
      }
      return { messages, more: Boolean(found.nextPageToken) };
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
      const headers = record(item.payload).headers;
      const cc = cut(header(headers, "cc"), FIELD_CHARS);
      const replyTo = cut(header(headers, "reply-to"), FIELD_CHARS);
      const texts = textsOf(record(item.payload));
      const files = filesOf(record(item.payload));
      const links: Links = new Map();
      let body = texts
        .map(({ text, html }) => plain(text, html, links))
        .filter(Boolean)
        .join("\n");
      const [part] = texts;
      if (!body && part?.stored !== undefined) {
        const stored = `${path}/attachments/${encodeURIComponent(part.stored)}`;
        const answer = await call("gmail", stored, await access(), signal);
        if (typeof answer.data !== "string") throw new GoogleRefused(0);
        body = plain(decoded(answer.data, part.charset, false), part.html, links);
      }
      return {
        ...message(item),
        ...(cc && { cc }),
        ...(replyTo && { reply_to: replyTo }),
        body: withAddresses(body, links),
        ...(files.length > 0 && { files: files.slice(0, MAX_FILES) }),
        ...(files.length > MAX_FILES && { files_left_out: files.length - MAX_FILES }),
      };
    },
    /** Only Gmail's drafts create call. It never sends. */
    async draft(access: string, raw: string, signal: AbortSignal): Promise<void> {
      await call("gmail", "/users/me/drafts", access, signal, { message: { raw } });
    },
    /**
     * Gmail's send, once, for a message the person approved, in its raw form or, with files, as the
     * message itself (`mailMessageWithFiles`), which goes to the upload address: the sent message's
     * id, Gmail's own receipt. An error status throws `GoogleRefused`; an answer without the sent
     * message's id, or one that can't be read, throws `SendUnconfirmed`. Any other failure is passed
     * on as it came. Nothing here sends again.
     */
    async send(access: string, message: string | Buffer, signal: AbortSignal): Promise<string> {
      let sent: Record<string, unknown>;
      try {
        const path = "/users/me/messages/send";
        sent =
          typeof message === "string"
            ? await call("gmail", path, access, signal, { raw: message })
            : await call("gmailUpload", `${path}?uploadType=media`, access, signal, message);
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
