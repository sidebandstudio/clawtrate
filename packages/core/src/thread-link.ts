// A thread's link, `clawtrate://thread/<gateway identity>/<session key>`, written into text as a
// Markdown link with the thread's title: `[Weekend trip](clawtrate://thread/<64 hex>/agent:pip:…)`.
// On the engine the identity is the engine's id, a lower-case UUID, and the key is the task's id.
// The tail is the gateway's own session key, so whoever has the link has the key and nothing
// else is kept: a key the gateway makes (`agent:<bot>:dashboard:<uuid>`, `agent:<bot>:main`)
// stands in it unchanged, and only a character a link can't carry is written as a UTF-8 escape.
// A link is untrusted input, as `chat-link.ts`'s are: one not exactly this shape is plain text,
// the gateway part only says where the thread lives, and opening one is the same act as pressing
// that thread in the list, offered only for a thread the list holds on that same gateway.
//
// The title as a link's text is ported (MIT; THIRD_PARTY_NOTICES.md).

import { utf8Bytes } from "./bytes.ts";
import { trimTyped } from "./quotes.ts";
import type { Task } from "./types.ts";

/** What every thread link starts with. */
export const THREAD_LINK_PREFIX = "clawtrate://thread/";
/** The longest link accepted, in ASCII bytes. */
export const MAX_THREAD_LINK_BYTES = 8192;

/** A thread link's two parts: the gateway's identity, and the thread's session key as the gateway gives it. */
export type ThreadLink = { gateway: string; key: string };

/** A gateway's identity (64 hex) or an engine's id (a lower-case UUID). */
const GATEWAY_ID =
  /^(?:[0-9a-f]{64}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
/** Characters a key keeps as they are in a link: they need no escape in a URL or a Markdown link. */
const KEPT = /^[A-Za-z0-9._~:@+-]$/;
const TAIL = /^(?:[A-Za-z0-9._~:@+-]|%[0-9A-F]{2})+$/;

/** The key as a link writes it: each byte of a character outside `KEPT` as `%XX`, upper case. */
function encodeKey(key: string): string {
  let out = "";
  for (const char of key) {
    if (KEPT.test(char)) out += char;
    else
      for (const byte of utf8Bytes(char))
        out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** Whether every UTF-16 surrogate in a text is half of a pair: only such a text has UTF-8 bytes. */
const wellFormed = (text: string) =>
  [...text].every((char) => char.length === 2 || !/[\uD800-\uDFFF]/.test(char));

/** A thread's link, or null for a gateway identity or key that can't be one. */
export function threadLinkHref(link: ThreadLink): string | null {
  if (!GATEWAY_ID.test(link.gateway) || link.key === "" || !wellFormed(link.key)) return null;
  const href = `${THREAD_LINK_PREFIX}${link.gateway}/${encodeKey(link.key)}`;
  return href.length > MAX_THREAD_LINK_BYTES ? null : href;
}

/**
 * The parts of a link written exactly as `threadLinkHref` writes it, or null: any other spelling
 * of the same key (an escape it doesn't write, lower-case hex), a missing or extra part, or an
 * escape that isn't UTF-8, is not a thread link.
 */
export function parseThreadLink(href: string): ThreadLink | null {
  if (href.length > MAX_THREAD_LINK_BYTES || !href.startsWith(THREAD_LINK_PREFIX)) return null;
  const rest = href.slice(THREAD_LINK_PREFIX.length);
  const slash = rest.indexOf("/");
  const gateway = rest.slice(0, slash);
  const tail = rest.slice(slash + 1);
  if (slash < 0 || !GATEWAY_ID.test(gateway) || !TAIL.test(tail)) return null;
  let key: string;
  try {
    key = decodeURIComponent(tail);
  } catch {
    return null;
  }
  return encodeKey(key) === tail ? { gateway, key } : null;
}

/**
 * A title as a Markdown link's text: letters, marks and digits of any script, spaces, and
 * `. , : ; ' " - ( ) / & + # @ % ? = $`. Every other character is a space, spaces run together:
 * what may stay is listed, so no character nobody thought of can end the link or take it over.
 * The text is only a caption for the raw message; a chip shows the task's title now.
 */
function linkLabel(title: string): string {
  return title
    .replace(/[^\p{L}\p{M}\p{N} .,:;'"\-()/&+#@%?=$]/gu, " ")
    .replace(/ +/g, " ")
    .trim();
}

/** What a thread link reads as where its title can't be had. */
export const UNTITLED_THREAD = "Task";

/** The link as text: a Markdown link with the thread's title, or null when it can't be written. */
export function threadLinkMarkdown(link: ThreadLink, title: string): string | null {
  const href = threadLinkHref(link);
  return href === null ? null : `[${linkLabel(title) || UNTITLED_THREAD}](${href})`;
}

/**
 * A thread's link written as `threadLinkMarkdown` writes it, and nothing else, read back: its link
 * and its title. Null for any other text.
 */
export function parseThreadLinkMarkdown(text: string): { link: ThreadLink; title: string } | null {
  const found = /^\[([^[\]\\\r\n]*)\]\(([^()\s]+)\)$/.exec(text);
  const link = found ? parseThreadLink(found[2]!) : null;
  if (!found || !link) return null;
  const title = found[1]!;
  return threadLinkMarkdown(link, title) === text ? { link, title } : null;
}

/** A task a message links: its link, and the title written as the link's text. */
export type LinkedThread = { link: ThreadLink; title: string };

/**
 * A message's words with the threads it links after them, each as its Markdown link: after, so a
 * command the words start with stays first. A thread whose link can't be written is left out.
 */
export function withThreadLinks(words: string, threads: readonly LinkedThread[]): string {
  const links = threads.flatMap(({ link, title }) => threadLinkMarkdown(link, title) ?? []);
  if (links.length === 0) return words;
  const said = trimTyped(words);
  return said ? `${said}\n\n${links.join(" ")}` : links.join(" ");
}

/** A link written as `threadLinkMarkdown` writes it, and a run of them, as `withThreadLinks` does. */
const LINK = String.raw`\[[^[\]\\\r\n]*\]\([^()\s]+\)`;
const LINKS_AFTER = new RegExp(String.raw`(?:^|\n\n)(${LINK}(?: ${LINK})*)$`);

/**
 * A message's words as they were before `withThreadLinks`: only a last run of links goes, each to
 * one of `keys`, the threads the message links, so a link pasted into the words stays in them.
 */
export function withoutThreadLinks(text: string, keys: readonly string[]): string {
  const tail = LINKS_AFTER.exec(text);
  const links = tail?.[1]!.match(new RegExp(LINK, "g")) ?? [];
  const chips = links.every((each) => keys.includes(parseThreadLinkMarkdown(each)?.link.key ?? ""));
  return tail && chips ? text.slice(0, tail.index) : text;
}

/** The drag data a thread's row carries: its Markdown link, which `parseThreadLinkMarkdown` reads. */
export const THREAD_DRAG_TYPE = "application/x-clawtrate-thread";

/** A listed task's link as text, on the gateway of that identity; null while it has none. */
export function taskLinkMarkdown(
  task: Pick<Task, "key" | "title">,
  gatewayId: string | null,
): string | null {
  return gatewayId === null
    ? null
    : threadLinkMarkdown({ gateway: gatewayId, key: task.key }, task.title);
}

/** What a chip says for a link it can't open. */
export const THREAD_LINK_WORDS = {
  gone: "No longer available",
  elsewhere: "On another gateway",
  /** `elsewhere` on the engine: another computer's engine. */
  computer: "On another computer",
} as const;

/**
 * How a link in a message is drawn. `open`: a thread the list holds on the connected gateway, with
 * its title now (a rename shows) and the key the list presses. `gone`: on this gateway, not in its
 * list. `elsewhere`: another gateway's, or the connected one's identity isn't known. Both of those
 * keep the title the link was written with, and open nothing.
 */
export type ThreadChip =
  | { state: "open"; key: string; botId: string; title: string }
  | { state: "gone" | "elsewhere"; title: string };

/** The chip for a link, from the connected gateway's identity and the tasks its list holds. */
export function threadChip(
  link: ThreadLink,
  writtenTitle: string,
  gatewayId: string | null,
  tasks: readonly Pick<Task, "key" | "botId" | "title">[],
): ThreadChip {
  const title = linkLabel(writtenTitle) || UNTITLED_THREAD;
  if (gatewayId === null || link.gateway !== gatewayId) return { state: "elsewhere", title };
  const task = tasks.find((each) => each.key === link.key);
  return task
    ? { state: "open", key: task.key, botId: task.botId, title: task.title || title }
    : { state: "gone", title };
}
