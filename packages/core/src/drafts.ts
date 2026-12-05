// A draft a bot writes for its person to send somewhere else (a post, a reply, an email, a
// message), marked in the reply's own text so it reads as plain text wherever the reply is seen,
// and drawn by Clawtrate as a card of what it will be. The guide teaches the shape
// (`guide-text.ts`):
//
//   Draft reply for X
//
//   In reply to Rin Okabe (@rin)
//
//   > Most apps are a chat box glued to someone else's work.
//
//   Fair. Mine sits on two open projects and says so.
//
//   End draft
//
// The opening line names the kind and, after "for", the place. Each kind takes its own fields in
// this order and no others: a reply "In reply to <who>", then the lines it answers as "> " lines
// if the bot has them; an email "To:" then "Subject:"; a message "To:"; a post none. The draft
// runs from there to a line "End draft". Blank lines between the parts read well as plain text
// and are not required.
//
// What the bot wrote is untrusted. This is an allowlist of exactly those shapes: anything else
// (another field, a missing one, a block inside a fenced code block, one with no end, one past a
// bound) stays the ordinary text it was. Each field is one line of plain text, drawn as text and
// never as Markdown; the kind is one of the four this module names.
//
// Whether a draft was discarded lives on its message, as the person's own reaction
// (`DRAFT_DISCARD_EMOJI`), so it comes back with the conversation on every device: discarding is
// one reaction added, bringing it back one removed. It is per message, so drafts in one reply
// fold together; the guide asks for one draft a reply.

import { utf8Bytes } from "./bytes.ts";
import type { MessageReaction } from "./types.ts";

export type DraftKind = "post" | "reply" | "email" | "message";

export type Draft = {
  kind: DraftKind;
  /** Where it is going, as the bot named it ("X", "the forum"); null when it named none. */
  place: string | null;
  /** A reply's author: a name, a handle ("@rin"), or both. Null for any other kind. */
  replyTo: { name: string | null; handle: string | null } | null;
  /** The text a reply answers, as far as the bot gave it; null when it gave none. */
  quote: string | null;
  /** An email's or a message's recipient; null for a post or a reply. */
  to: string | null;
  /** An email's subject; null for any other kind. */
  subject: string | null;
  /** The draft, exactly as written: what Copy copies. */
  body: string;
};

export type DraftPart = { type: "text"; text: string } | { type: "draft"; draft: Draft };

/** The longest block taken as a draft, in UTF-8 bytes, its first and last lines included. */
export const MAX_DRAFT_BYTES = 8192;
/** The longest field (the place, a recipient, a subject, who a reply answers), in characters. */
export const MAX_DRAFT_FIELD_CHARS = 200;
/** The longest text a reply answers, in characters. */
export const MAX_DRAFT_QUOTE_CHARS = 2048;

/** The reaction that says the person discarded the drafts in a message. */
export const DRAFT_DISCARD_EMOJI = "🗑️";

/** The words a draft card says, wherever it is drawn. */
export const DRAFT_WORDS = {
  draft: "Draft",
  notSent: "Not sent",
  discarded: "Discarded",
  folded: "Draft discarded",
  you: "You",
  to: "To",
  subject: "Subject",
  discard: "Discard",
  bringBack: "Bring back",
  copy: "Copy",
  copied: "Copied",
} as const;

const KINDS: Record<DraftKind, string> = {
  post: "Post",
  reply: "Reply",
  email: "Email",
  message: "Message",
};

const OPENING = /^(\*\*)?Draft (post|reply|email|message)(?: for (\S.*?))?\1$/;
const CLOSING = /^(\*\*)?End draft\1$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HANDLE = /^@[\w.-]+(?:@[\w.-]+)?$/;
/** Characters no field may hold: control, format (but the joiners in an emoji) and separators. */
const UNSHOWN = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]|(?!\p{Join_Control})\p{Cf}/u;

/** A line as matched: without the CR of a CRLF ending or trailing spaces. */
const bare = (line: string) => line.replace(/\s+$/, "");
const blank = (line: string) => line.trim() === "";
/** One line of plain text within the field bound, or null. */
const field = (value: string | undefined): string | null => {
  const text = value?.trim() ?? "";
  return text && text.length <= MAX_DRAFT_FIELD_CHARS && !UNSHOWN.test(text) ? text : null;
};

/** Who a reply answers: "Name (@handle)", "@handle" or "Name". */
function author(text: string): { name: string | null; handle: string | null } {
  const both = /^(.+?) \((@\S+)\)$/.exec(text);
  if (both && HANDLE.test(both[2]!)) return { name: both[1]!, handle: both[2]! };
  if (HANDLE.test(text)) return { name: null, handle: text };
  return { name: text, handle: null };
}

/**
 * The draft of the lines between an opening line and "End draft", or null when they are not
 * exactly the shape its kind takes.
 */
function draftOf(kind: DraftKind, place: string | null, lines: string[]): Draft | null {
  let at = 0;
  const skipBlank = () => {
    while (at < lines.length && blank(lines[at]!)) at += 1;
  };
  /** The value of the next non-blank line when it is `label` and a value, or null. */
  const take = (label: string): string | null => {
    skipBlank();
    const line = bare(lines[at] ?? "");
    if (!line.startsWith(label)) return null;
    at += 1;
    return field(line.slice(label.length));
  };
  const draft: Draft = {
    kind,
    place,
    replyTo: null,
    quote: null,
    to: null,
    subject: null,
    body: "",
  };
  if (kind === "reply") {
    const who = take("In reply to ");
    if (who === null) return null;
    draft.replyTo = author(who);
    skipBlank();
    const quoted: string[] = [];
    while (at < lines.length && /^>( |$)/.test(bare(lines[at]!)))
      quoted.push(bare(lines[at++]!).replace(/^> ?/, ""));
    if (quoted.length > 0) {
      const quote = quoted.join("\n").trim();
      if (!quote || quote.length > MAX_DRAFT_QUOTE_CHARS) return null;
      draft.quote = quote;
    }
  } else if (kind === "email" || kind === "message") {
    draft.to = take("To: ");
    if (draft.to === null) return null;
    if (kind === "email") {
      draft.subject = take("Subject: ");
      if (draft.subject === null) return null;
    }
  }
  const rest = lines.slice(at);
  while (rest.length > 0 && blank(rest[0]!)) rest.shift();
  while (rest.length > 0 && blank(rest[rest.length - 1]!)) rest.pop();
  if (rest.length === 0) return null;
  // Exactly as written, line endings and all, but the CR a CRLF leaves before "End draft".
  draft.body = rest.join("\n").replace(/\r$/, "");
  return draft;
}

/**
 * A reply's text as its parts: the ordinary text, and each draft marked in it, in order. Text
 * with no draft is one text part; the text parts, joined with the drafts' blocks, are the text.
 */
export function splitDrafts(text: string): DraftPart[] {
  const lines = text.split("\n");
  const parts: DraftPart[] = [];
  let from = 0;
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = bare(lines[i]!);
    const fenced = FENCE.exec(line);
    if (fence !== null) {
      if (fenced && fenced[1]!.startsWith(fence) && line.trim() === fenced[1]) fence = null;
      continue;
    }
    if (fenced) {
      fence = fenced[1]!;
      continue;
    }
    const opening = OPENING.exec(line);
    if (!opening) continue;
    const place = opening[3] === undefined ? null : field(opening[3]);
    if (opening[3] !== undefined && place === null) continue;
    // Its end: the first "End draft" after it, with no other opening line or fence between. An
    // opening line inside it makes all of it, to that end, ordinary text.
    let end = -1;
    let nested = false;
    for (let j = i + 1; j < lines.length; j += 1) {
      const inner = bare(lines[j]!);
      if (CLOSING.test(inner)) {
        end = j;
        break;
      }
      if (FENCE.test(inner)) break;
      if (OPENING.test(inner)) nested = true;
    }
    if (nested && end >= 0) i = end;
    if (nested || end < 0) continue;
    const block = lines.slice(i, end + 1).join("\n");
    if (utf8Bytes(block).length > MAX_DRAFT_BYTES) continue;
    const draft = draftOf(opening[2] as DraftKind, place, lines.slice(i + 1, end));
    if (!draft) continue;
    if (i > from) parts.push({ type: "text", text: lines.slice(from, i).join("\n") });
    parts.push({ type: "draft", draft });
    from = end + 1;
    i = end;
  }
  if (from < lines.length) {
    const rest = lines.slice(from).join("\n");
    if (rest || parts.length === 0) parts.push({ type: "text", text: rest });
  }
  return parts;
}

/** Whether a message holds a draft. */
export const holdsDraft = (text: string): boolean =>
  splitDrafts(text).some((part) => part.type === "draft");

/** Whether the person discarded a message's drafts: their own discard reaction is on it. */
export const draftDiscarded = (reactions: readonly MessageReaction[] | undefined): boolean =>
  reactions?.some((each) => each.emoji === DRAFT_DISCARD_EMOJI && each.mine) ?? false;

/** Who a reply answers, as its card names them: the handle, else the name. */
const answered = (draft: Draft) => draft.replyTo?.handle ?? draft.replyTo?.name ?? null;

/** The card's top line after "Draft": "Reply on X", "Email". */
export function draftHead(draft: Draft): string {
  return draft.place ? `${KINDS[draft.kind]} on ${draft.place}` : KINDS[draft.kind];
}

/** The grey words after "You" above the draft: "replying to @rin" for a reply; else none. */
export function draftReplying(draft: Draft): string | null {
  const who = answered(draft);
  return draft.kind === "reply" && who ? `replying to ${who}` : null;
}

/** What a folded card names after "Draft discarded": "reply to @rin", "email to Dana". */
export function draftFoldedName(draft: Draft): string {
  const kind = draft.kind;
  const who = kind === "reply" ? answered(draft) : draft.to;
  if (who) return `${kind} to ${who}`;
  return draft.place ? `${kind} on ${draft.place}` : kind;
}

/** Places with a limit Clawtrate counts as the place does: by its name as the bot gave it. */
const LIMITS: Record<string, { limit: number; count: (text: string) => number | null }> = {
  x: { limit: 280, count: xLength },
  twitter: { limit: 280, count: xLength },
  bluesky: { limit: 300, count: graphemes },
};

/** The draft's length against its place's limit, where the place has one; else null. */
export function draftLength(draft: Draft): { used: number; limit: number } | null {
  if (draft.kind !== "post" && draft.kind !== "reply") return null;
  const place = LIMITS[draft.place?.toLowerCase() ?? ""];
  const used = place?.count(draft.body) ?? null;
  return place && used !== null ? { used, limit: place.limit } : null;
}

/** "164 of 280 characters". */
export const draftLengthWords = ({ used, limit }: { used: number; limit: number }): string =>
  `${used.toLocaleString("en-US")} of ${limit.toLocaleString("en-US")} characters`;

const segmenter = () =>
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/** Characters as a person sees them (Bluesky's count); null where they can't be told apart. */
function graphemes(text: string): number | null {
  const each = segmenter();
  return each ? [...each.segment(text)].length : null;
}

/** A code point X counts as one; every other counts as two. */
const light = (code: number) =>
  code <= 4351 ||
  (code >= 8192 && code <= 8205) ||
  (code >= 8208 && code <= 8223) ||
  (code >= 8242 && code <= 8247);
const URL = /https?:\/\/\S+/g;

/**
 * Length as X counts it: a link 23, an emoji 2, a character in its light ranges 1, any other 2.
 * A link written without "http" is counted by its characters.
 */
function xLength(text: string): number | null {
  const each = segmenter();
  if (!each) return null;
  let length = 0;
  const rest = text.replace(URL, () => {
    length += 23;
    return "";
  });
  for (const { segment } of each.segment(rest)) {
    if (/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(segment)) {
      length += 2;
      continue;
    }
    for (const char of segment) {
      const code = char.codePointAt(0)!;
      length += light(code) ? 1 : 2;
    }
  }
  return length;
}
