// A web address as a person reads it before a bot may open it: the site it leads to is never cut
// and never in letters that look like others, and the rest stands as it was asked for. Read by the
// platform's own `URL`, on the Mac, on the iPhone and in the engine. This file imports nothing, so
// the engine takes it alone.

/** An address in three parts, which joined are the whole of it. */
export type WebAddress = {
  /** "https://", with a name and password that stand before an `@`. */
  before: string;
  /** The host it leads to, in its plain form ("xn--…"), with a port other than the usual one. */
  site: string;
  /** Its path, query and fragment, as asked for. */
  after: string;
};

/** The longest name a site can have. */
const SITE_MAX_CHARS = 253;
/** The fewest characters kept of what stands before the site, and of what follows it. */
const SIDE_MIN_CHARS = 16;

/**
 * The parts of a web address, which leads where the platform's `URL` says; null for text that can't
 * be read as one.
 */
export function webAddress(text: string): WebAddress | null {
  // Breaks and tabs in an address, and controls and spaces around it, are no part of where it leads.
  // The ones at the end are looked for only from where they begin, so a long gap is read once.
  const typed = text
    // eslint-disable-next-line no-control-regex
    .replace(/^[\u0000-\u0020]+|(?<![\u0000-\u0020])[\u0000-\u0020]+$|[\t\n\r]/gu, "");
  const after = /^https?:[\\/]*[^\\/?#]*(.*)$/isu.exec(typed)?.[1];
  if (after === undefined) return null;
  let url: URL;
  try {
    url = new URL(typed);
  } catch {
    return null;
  }
  if (url.hostname.length > SITE_MAX_CHARS) return null;
  const password = url.password && `:${url.password}`;
  const user = url.username || password ? `${url.username}${password}@` : "";
  return { before: `${url.protocol}//${user}`, site: url.host, after };
}

/**
 * An address cut to `max` characters: a longer one has "…" for the middle of what follows the site,
 * and of what stands before it. The site is always whole, with `SIDE_MIN_CHARS` at each side of it,
 * so a long one takes more than `max`.
 */
export function shortAddress({ before, site, after }: WebAddress, max: number): string {
  const room = max - site.length;
  const start = cutMiddle(before, Math.max(SIDE_MIN_CHARS, Math.floor(room / 3)));
  return `${start}${site}${cutMiddle(after, Math.max(SIDE_MIN_CHARS, room - start.length))}`;
}

/** A character's code, as `shownExactly` writes it, or one character. */
const PARTS = /\[U\+[0-9A-F]{4,6}\]|./gsu;
/** The longest of those: "[U+10FFFF]". */
const CODE_MAX_CHARS = 10;

/** Text in at most `max` characters, with "…" for its middle; a character's code stays whole. */
export function cutMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const parts = text.match(PARTS) ?? [];
  const end = Math.floor((max - 1) / 2);
  const start = fitting(parts, max - 1 - end);
  return `${start.join("")}…${fitting(parts.reverse(), end).reverse().join("")}`;
}

/** The start of a text in at most `max` characters, "…" after it; a character's code stays whole. */
export function cutEnd(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${fitting(text.slice(0, max + CODE_MAX_CHARS).match(PARTS) ?? [], max - 1).join("")}…`;
}

/** The first of `parts` that together are at most `max` characters. */
function fitting(parts: readonly string[], max: number): string[] {
  let length = 0;
  const count = parts.findIndex((part) => (length += part.length) > max);
  return parts.slice(0, count === -1 ? parts.length : count);
}
