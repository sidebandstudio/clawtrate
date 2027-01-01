// The bot's markdown, read by the same parser family the desktop's renderer
// uses (micromark and mdast, with GitHub's extensions: tables, strikethrough,
// autolinks), and reduced to the few blocks and inlines the iOS bubble draws.
// Raw HTML is shown as text, but for a line break and plain decorations (`readReplyTags`), and never
// interpreted. A link opens in the system
// browser, and only when it is an http or https address that parses with no
// user name or password; any other is its text, but for a link to a file the bot handed, which
// opens that file (`file-links.ts`). A link opens at once and shows its own words. One to this
// iPhone or the person's own network says so beside it, and one that may pass for another
// address shows its host beside it, in ASCII. VoiceOver reads every link's host with its words.
// Pure, so the unit tests cover it.

import {
  loopbackHost,
  parseThreadLink,
  parseThreadLinkMarkdown,
  readsRightToLeft,
  THREAD_LINK_PREFIX,
  type ThreadLink,
} from "@clawtrate/core";
import type { Nodes, PhrasingContent, Root, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "../../../packages/engine/src/gfm.ts";
import { endBareAddresses } from "../../../packages/engine/src/bare-addresses.ts";
import { questionTree } from "../../../packages/engine/src/question-words.ts";
import { readReplyTags } from "../../../packages/engine/src/reply-tags.ts";
import { addressBeside, isFileLink } from "../../../packages/ui/src/link-paths.ts";
import { inLines } from "../../../packages/ui/src/message-lines.ts";
import { FILE_LINK } from "./file-links.ts";
import { REDACTED } from "./host/secrets.ts";

export type Inline =
  /** `mark`: inside the passage a sent quote jumped to, highlighted for a moment. */
  | { t: "text"; text: string; mark?: true }
  | { t: "strong"; children: Inline[] }
  | { t: "em"; children: Inline[] }
  | { t: "del"; children: Inline[] }
  | { t: "code"; text: string; mark?: true }
  | { t: "thread"; link: ThreadLink; title: string }
  /** A link to a file the bot handed (`file-links.ts`): it never leaves the app. */
  | { t: "file"; url: string; children: Inline[] }
  | {
      t: "link";
      url: string;
      /** The destination's host in ASCII, a look-alike's included, which the screen shows. */
      host: string;
      /** The visible text is the address itself, its host written as the screen would show it. */
      plain: boolean;
      /** Where the host is when it isn't out on the internet. */
      place: LinkPlace | null;
      children: Inline[];
    }
  /**
   * Where a link that opens nothing goes, a footnote's number, a picture's description, an
   * exponent's "^", or a tag shown as text: shown (`shownBeside`), but not counted among the words a
   * quote takes.
   */
  | { t: "beside"; text: string }
  | { t: "break" };

export type Block = (
  | { t: "p"; children: Inline[] }
  | { t: "h"; depth: number; children: Inline[] }
  /** `boxes`: whether each item of a task list is done, or null for one with no box. */
  | {
      t: "list";
      ordered: boolean;
      start: number;
      items: Block[][];
      boxes: (boolean | null)[];
    }
  | { t: "code"; text: string }
  | { t: "quote"; children: Block[] }
  | { t: "rule" }
  | { t: "table"; header: Inline[][]; rows: Inline[][][] }
) & {
  /** A footnote, or raw HTML the bot wrote outside a fence: a quote's place doesn't count it. */
  uncounted?: true;
};

/**
 * A link's address when it may open: http or https, it parses with a host, and it carries no
 * user name or password (docs/decisions.md, "User names and passwords in an address").
 */
export function openableUrl(url: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  return (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    parsed.host !== "" &&
    parsed.username === "" &&
    parsed.password === ""
    ? parsed
    : null;
}

/**
 * Whether a link's visible text is its own address (an autolink, or the address written out),
 * with the host written as the screen would show it. Text whose host is in other letters, a
 * look-alike's, or another spelling of the same address, is not its address.
 */
function shownAddress(text: string, destination: URL): boolean {
  const label = text.trim();
  const source =
    openableUrl(label) ??
    (/^www\./i.test(label) ? openableUrl(`${destination.protocol}//${label}`) : null);
  return source?.href === destination.href && writtenHost(label) === destination.hostname;
}

/**
 * Whether a link may pass for another address: its host is in other letters (an `xn--` label), or
 * its words are written as an address that isn't its own.
 */
function passesForAnother(link: Extract<Inline, { t: "link" }>): boolean {
  if (link.plain) return false;
  const words = inlineText(link.children).trim();
  return /(^|\.)xn--/i.test(link.host) || openableUrl(words) !== null || /^www\./i.test(words);
}

/**
 * The host as an address is written: after the scheme and any user name, before the port and
 * path. Only ASCII letters are lowered: any other letter, such as the Kelvin sign that the URL
 * parser and `toLowerCase` both turn into "k", stays as written, so it never matches a parsed host.
 */
function writtenHost(address: string): string {
  const authority = address.replace(/^[a-z][a-z\d+.-]*:\/\//i, "").split(/[/?#\\]/, 1)[0]!;
  return authority
    .slice(authority.lastIndexOf("@") + 1)
    .replace(/:\d*$/, "")
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

/** Where a link goes when it isn't out on the internet: this iPhone, or the person's own network. */
export type LinkPlace = "device" | "network";

/**
 * IPv4 ranges that aren't global unicast: IANA's special-purpose entries not marked globally
 * reachable, multicast and the reserved block, as a first address's parts and a prefix length.
 * Parts, not dotted, so no tracked file writes a private address out (test/addresses.test.ts).
 */
const NOT_GLOBAL_V4: [number[], number][] = [
  [[0, 0, 0, 0], 8], // this network
  [[10, 0, 0, 0], 8], // private
  [[100, 64, 0, 0], 10], // shared
  [[127, 0, 0, 0], 8], // loopback
  [[169, 254, 0, 0], 16], // link-local
  [[172, 16, 0, 0], 12], // private
  [[192, 0, 0, 0], 24], // IETF protocol assignments, but for .9 and .10
  [[192, 0, 2, 0], 24], // documentation
  [[192, 88, 99, 0], 24], // the retired 6to4 relay
  [[192, 168, 0, 0], 16], // private
  [[198, 18, 0, 0], 15], // benchmarking
  [[198, 51, 100, 0], 24], // documentation
  [[203, 0, 113, 0], 24], // documentation
  [[224, 0, 0, 0], 4], // multicast
  [[240, 0, 0, 0], 4], // reserved, the broadcast address included
];

function v4Number(parts: number[]): number {
  return parts.reduce((n, part) => n * 256 + part, 0);
}

function globalV4(parts: number[]): boolean {
  const address = v4Number(parts);
  // Two addresses in 192.0.0/24 are marked globally reachable.
  if (parts[0] === 192 && parts[1] === 0 && parts[2] === 0 && (parts[3] === 9 || parts[3] === 10))
    return true;
  return !NOT_GLOBAL_V4.some(([first, bits]) => {
    const size = 2 ** (32 - bits);
    return Math.floor(address / size) === Math.floor(v4Number(first) / size);
  });
}

/** An IPv6 address as the parser writes it, without brackets, as its eight groups. */
function v6Groups(text: string): number[] | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groups = (part: string) => (part === "" ? [] : part.split(":").map((g) => parseInt(g, 16)));
  const head = groups(halves[0]!);
  const tail = halves.length === 2 ? groups(halves[1]!) : [];
  const zeros = 8 - head.length - tail.length;
  if (halves.length === 1 ? zeros !== 0 : zeros < 1) return null;
  return [...head, ...Array<number>(zeros).fill(0), ...tail];
}

/**
 * Whether an IPv6 address is global unicast: in 2000::/3 and in no special-purpose entry there
 * that isn't marked globally reachable. Outside 2000::/3 are the unique-local, link-local,
 * multicast, NAT64 (64:ff9b::/96, refused by docs/decisions.md) and discard ranges. IPv4 written
 * as IPv6 is judged as IPv4.
 */
function globalV6(g: number[]): boolean {
  const [a, b, c] = g as [number, number, number];
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff)
    return globalV4([g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255]);
  if ((a & 0xe000) !== 0x2000) return false;
  if (a === 0x2002) return false; // 6to4
  if (a === 0x3fff && b < 0x1000) return false; // documentation, 3fff::/20
  if (a === 0x2001 && b === 0xdb8) return false; // documentation
  if (a === 0x2001 && b < 0x200) {
    // IETF protocol assignments, 2001::/23, but for the entries marked globally reachable.
    const anycast = b === 1 && g.slice(2, 7).every((x) => x === 0) && g[7]! >= 1 && g[7]! <= 3;
    return anycast || b === 3 || (b === 4 && c === 0x112) || b >> 4 === 2 || b >> 4 === 3;
  }
  return true;
}

/**
 * Where a link's host is, from the host as parsed and with no lookup (docs/decisions.md, "The
 * person's own network"): this iPhone for loopback, and the person's own network for any other
 * IP address that isn't global unicast, IPv4 written as IPv6 included, a .local name and a name
 * without a dot. One final dot is ignored.
 */
export function linkPlace(url: URL): LinkPlace | null {
  if (loopbackHost(url.hostname)) return "device";
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) {
    const groups = v6Groups(host.slice(1, -1));
    return groups && globalV6(groups) ? null : "network";
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) return globalV4(v4.slice(1, 5).map(Number)) ? null : "network";
  return host === "local" || host.endsWith(".local") || !host.includes(".") ? "network" : null;
}

/** The plain text of inlines. `redact`: with what the app adds as the screen shows it. */
export function inlineText(nodes: Inline[], redact?: (text: string) => string): string {
  return nodes
    .map((node) => {
      switch (node.t) {
        case "text":
        case "code":
          return node.text;
        case "beside":
          return redact ? shownBeside(node.text, redact) : node.text;
        case "thread":
          return redact ? redact(node.title) : node.title;
        case "break":
          return " ";
        default:
          return inlineText(node.children, redact);
      }
    })
    .join("");
}

/** Whether a block's words are read from right to left: not its code, chats' titles or the app's own. */
export function blockReadsRightToLeft(block: Block): boolean {
  const inlines = (block: Block): Inline[] => {
    switch (block.t) {
      case "p":
      case "h":
        return block.children;
      case "list":
        return block.items.flat().flatMap(inlines);
      case "quote":
        return block.children.flatMap(inlines);
      case "table":
        return [block.header, ...block.rows].flat(2);
      default:
        return [];
    }
  };
  const words = (nodes: Inline[]): Inline[] =>
    nodes.flatMap((node) =>
      ["code", "thread", "beside"].includes(node.t)
        ? []
        : "children" in node
          ? words(node.children)
          : [node],
    );
  return readsRightToLeft(inlineText(words(inlines(block))));
}

function textOf(node: Nodes): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  if ("children" in node) return (node.children as Nodes[]).map(textOf).join("");
  return "";
}

/**
 * Embeddings, overrides and isolates (U+202A to U+202E, U+2066 to U+2069). A link's own words
 * carry none, so no direction the bot set in them runs on into the host shown beside them.
 */
const DIRECTION_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

type ThreadInline = Extract<Inline, { t: "thread" }>;

function threadInline(node: Extract<Nodes, { type: "link" }>, source: string): ThreadInline | null {
  const link = parseThreadLink(node.url);
  if (!link) return null;
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  // A copied caption is literal, even when it spells a Markdown character reference.
  const copied =
    start !== undefined && end !== undefined
      ? parseThreadLinkMarkdown(source.slice(start, end))
      : null;
  return {
    t: "thread",
    link,
    title: copied?.title ?? textOf(node).replace(DIRECTION_CONTROLS, ""),
  };
}

function withoutDirectionControls(nodes: Inline[]): Inline[] {
  return nodes.map((node): Inline => {
    switch (node.t) {
      case "text":
      case "code":
      case "beside":
        return { ...node, text: node.text.replace(DIRECTION_CONTROLS, "") };
      case "strong":
      case "em":
      case "del":
      case "link":
      case "file":
        return { ...node, children: withoutDirectionControls(node.children) };
      default:
        return node;
    }
  });
}

/** A word joiner: no width, and no line break where it stands. */
export const LINK_JOINER = "\u2060";

/**
 * A word joiner between two links with nothing between them. iOS makes one VoiceOver element of
 * each run of text with the link role, so two links side by side would be one element naming
 * both; text without the role between them keeps each its own, and the joiner shows nothing.
 */
function linksApart(nodes: Inline[]): Inline[] {
  let afterLink = false;
  const walk = (list: Inline[]): Inline[] =>
    list.flatMap((node): Inline[] => {
      switch (node.t) {
        case "link":
        case "file": {
          const out: Inline[] = afterLink ? [{ t: "text", text: LINK_JOINER }, node] : [node];
          afterLink = true;
          return out;
        }
        case "strong":
        case "em":
        case "del":
          return [{ ...node, children: walk(node.children) }];
        case "text":
          if (node.text !== "") afterLink = false;
          return [node];
        default:
          afterLink = false;
          return [node];
      }
    });
  return walk(nodes);
}

/** A block's inlines: links side by side kept apart for VoiceOver. */
function blockInlines(nodes: PhrasingContent[], source: string): Inline[] {
  return linksApart(inlines(nodes, source));
}

/** A single line break in the source is a space, or a line where `lines`; after a break, nothing. */
function flowing(nodes: Inline[], lines = false): Inline[] {
  let broken = false;
  const walk = (list: Inline[]): Inline[] =>
    list.map((node) => {
      if ("children" in node) return { ...node, children: walk(node.children) };
      const after = broken;
      broken = node.t === "break";
      if (node.t !== "text" && node.t !== "beside") return node;
      // The parser has taken the spaces around a line break already.
      let text = after ? node.text.replace(/^(?:\r\n|\r|\n)/, "") : node.text;
      if (!lines) text = text.replace(/\r\n|\r|\n/g, " ");
      return { ...node, text };
    });
  return walk(nodes);
}

// The passage to highlight while `parseMarkdown` runs, which is synchronous: threading it through
// every block and inline would touch each call below for one caller.
let marking: { start: number; end: number } | null = null;

/** A text node's inlines, the part of it inside `marking` marked. */
function markedText(node: Extract<PhrasingContent, { type: "text" }>, source: string): Inline[] {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (!marking || start === undefined || end === undefined)
    return [{ t: "text", text: node.value }];
  const from = Math.max(marking.start, start);
  const to = Math.min(marking.end, end);
  if (from >= to) return [{ t: "text", text: node.value }];
  // An escape or a character reference moves the words off their source: all of it is marked.
  if (source.slice(start, end) !== node.value) return [{ t: "text", text: node.value, mark: true }];
  const parts: Inline[] = [
    { t: "text", text: node.value.slice(0, from - start) },
    { t: "text", text: node.value.slice(from - start, to - start), mark: true },
    { t: "text", text: node.value.slice(to - start) },
  ];
  return parts.filter((part) => part.t === "text" && part.text !== "");
}

const marked = (node: PhrasingContent) =>
  !!marking &&
  (node.position?.start.offset ?? Infinity) < marking.end &&
  (node.position?.end.offset ?? -Infinity) > marking.start;

/**
 * Raised words in a line that can't raise them: 10³ is "10^3", never "103". Words of two letters or
 * more, as in 4th, and a sign such as ® only end the word before them.
 */
function raised(children: Inline[]): Inline[] {
  const words = inlineText(children);
  if (!words || /^(?:\p{L}{2,}|\p{So})$/u.test(words)) return children;
  const sum = /.[-+−*/^ ]./u.test(words);
  return [
    { t: "beside", text: sum ? "^(" : "^" },
    ...children,
    ...(sum ? [{ t: "beside" as const, text: ")" }] : []),
  ];
}

function inlines(nodes: PhrasingContent[], source: string): Inline[] {
  return nodes.flatMap((node): Inline[] => {
    switch (node.type) {
      case "text":
        return markedText(node, source);
      case "strong":
        return [{ t: "strong", children: inlines(node.children, source) }];
      case "emphasis": {
        // A tag, as `readReplyTags` left it: shown as text, or what a pair of them does.
        const tag = node.data as { hName?: string; hProperties?: object } | undefined;
        if (tag?.hProperties) return [{ t: "beside", text: textOf(node) }];
        const children = inlines(node.children, source);
        const name = tag?.hName ?? "em";
        if (name === "em" || name === "i") return [{ t: "em", children }];
        if (name === "strong" || name === "b") return [{ t: "strong", children }];
        if (name === "sup") return raised(children);
        return name === "s" || name === "del" ? [{ t: "del", children }] : children;
      }
      case "delete":
        return [{ t: "del", children: inlines(node.children, source) }];
      case "inlineCode":
        return [{ t: "code", text: node.value, ...(marked(node) && { mark: true as const }) }];
      case "break":
        return [{ t: "break" }];
      case "link": {
        const thread = threadInline(node, source);
        if (thread) return [thread];
        if (node.url.startsWith(FILE_LINK))
          return [
            {
              t: "file",
              url: node.url,
              children: withoutDirectionControls(inlines(node.children, source)),
            },
          ];
        const url = openableUrl(node.url);
        if (!url) {
          const beside = addressBeside(node.url, textOf(node));
          return [
            ...inlines(node.children, source),
            ...(beside === null
              ? []
              : [{ t: "beside" as const, text: ` (${beside.replace(DIRECTION_CONTROLS, "")})` }]),
          ];
        }
        const children = withoutDirectionControls(inlines(node.children, source));
        return [
          {
            t: "link",
            url: url.href,
            host: url.host,
            plain: shownAddress(inlineText(children), url),
            place: linkPlace(url),
            children,
          },
        ];
      }
      case "image":
        return node.alt ? [{ t: "beside", text: node.alt }] : [];
      case "footnoteReference":
        return [{ t: "beside", text: `[${node.label ?? node.identifier}]` }];
      default:
        // Anything else: its text, never markup.
        return [{ t: "text", text: textOf(node) }];
    }
  });
}

/** `top`: a reply's own paragraphs, whose lines can be lines (`inLines`); those inside others wrap. */
function blocks(nodes: RootContent[], source: string, top = false): Block[] {
  return nodes.flatMap((node): Block[] => {
    switch (node.type) {
      case "paragraph":
        return [
          {
            t: "p",
            children: flowing(
              blockInlines(node.children, source),
              top && inLines(node, source, false),
            ),
          },
        ];
      case "heading":
        return [
          { t: "h", depth: node.depth, children: flowing(blockInlines(node.children, source)) },
        ];
      case "list":
        return [
          {
            t: "list",
            ordered: node.ordered === true,
            start: node.start ?? 1,
            items: node.children.map((item) => blocks(item.children, source)),
            boxes: node.children.map((item) => item.checked ?? null),
          },
        ];
      case "code":
        return [
          {
            t: "code",
            text: node.value,
            ...(node.data && "hProperties" in node.data && { uncounted: true as const }),
          },
        ];
      case "blockquote":
        return [{ t: "quote", children: blocks(node.children, source) }];
      case "thematicBreak":
        return [{ t: "rule" }];
      case "table": {
        const [head, ...body] = node.children;
        const cells = (row: typeof head) =>
          row ? row.children.map((cell) => flowing(blockInlines(cell.children, source))) : [];
        return [{ t: "table", header: cells(head), rows: body.map(cells) }];
      }
      // A comment on lines of its own, the one raw HTML `readReplyTags` leaves.
      case "html":
        return [{ t: "p", children: [{ t: "beside", text: node.value }] }];
      case "footnoteDefinition": {
        const note = blocks(node.children, source);
        const number = `[${node.label ?? node.identifier}]`;
        if (note[0]?.t === "p") note[0].children.unshift({ t: "beside", text: `${number} ` });
        else if (note.length > 0)
          note.unshift({ t: "p", children: [{ t: "beside", text: number }] });
        return note.map((block) => ({ ...block, uncounted: true }));
      }
      default: {
        const text = textOf(node);
        return text.trim() ? [{ t: "p", children: [{ t: "text", text }] }] : [];
      }
    }
  });
}

/** What stands before a list's item, with its space: its box, its number or a bullet. */
export function itemMarker(list: Extract<Block, { t: "list" }>, index: number): string {
  const done = list.boxes[index] ?? null;
  // The selector keeps iOS from drawing the box as an emoji.
  if (done !== null) return done ? "\u2611\ufe0e " : "\u2610\ufe0e ";
  return list.ordered ? `${list.start + index}. ` : "\u2022 ";
}

/** Gives each reference link or picture (`[1]`, with `[1]: https://…` below) its address. */
function resolveReferences(tree: Root, source: string) {
  if (!source.includes("]:")) return;
  const urls = new Map<string, string>();
  const references: Extract<Nodes, { type: "linkReference" | "imageReference" }>[] = [];
  const visit = (node: Nodes) => {
    if (node.type === "definition" && !urls.has(node.identifier))
      urls.set(node.identifier, node.url);
    if (node.type === "linkReference" || node.type === "imageReference") references.push(node);
    if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(tree);
  for (const node of references)
    Object.assign(node, {
      type: node.type === "linkReference" ? "link" : "image",
      url: urls.get(node.identifier) ?? "",
    });
}

/** The line under words that makes them a heading, or is a list's next mark still being written. */
const UNDERLINE = /\n[ \t>]*[-=]+[ \t]*$/;

/** While a reply comes in, words above a last line of only "-" are no heading yet. */
function noHeadingYet(tree: Root, source: string) {
  if (!UNDERLINE.test(source)) return;
  for (let node: Nodes | undefined = tree; node;) {
    if (
      node.type === "heading" &&
      UNDERLINE.test(source.slice(node.position?.start.offset, node.position?.end.offset))
    )
      Object.assign(node, { type: "paragraph" });
    node = "children" in node ? node.children.at(-1) : undefined;
  }
}

/** `whole`: the reply, where `source` leaves out lines of code it had before. */
function replyBlocks(tree: Root, source: string, whole = source): Block[] {
  endBareAddresses(tree);
  readReplyTags(tree, whole);
  resolveReferences(tree, source);
  return blocks(tree.children, source, true);
}

const GFM_EXTENSIONS = [gfm()];
const GFM_MDAST_EXTENSIONS = [gfmFromMarkdown()];
const MARKDOWN_CACHE_MAX = 300;
const MARKDOWN_CACHE_MAX_CHARS = 8_192;
const markdownCache = new Map<string, Block[]>();
// Plain single-line text without markdown syntax, HTML entities, or URLs/emails.
const PLAIN_TEXT = /^[^\r\n*_~`\\[\]<>&#!|:@]+$/;
const PLAIN_TEXT_BLOCK_START = /^[-+*>=#\d\s]/;
const PLAIN_TEXT_WWW = /\bwww\./i;

function isPlainParagraph(text: string): boolean {
  if (text.length === 0) return false;
  if (text.charCodeAt(text.length - 1) <= 32) return false;
  if (PLAIN_TEXT_BLOCK_START.test(text)) return false;
  if (!PLAIN_TEXT.test(text)) return false;
  return !PLAIN_TEXT_WWW.test(text);
}

/** `mark`: where in `text` a sent quote's passage is (`passageRange`), to highlight it. */
export function parseMarkdown(
  text: string,
  mark: { start: number; end: number } | null = null,
): Block[] {
  if (mark === null) {
    const cached = markdownCache.get(text);
    if (cached !== undefined) {
      markdownCache.delete(text);
      markdownCache.set(text, cached);
      return cached;
    }
    if (isPlainParagraph(text)) {
      const result: Block[] = [{ t: "p", children: [{ t: "text", text }] }];
      if (text.length <= MARKDOWN_CACHE_MAX_CHARS) {
        markdownCache.set(text, result);
        if (markdownCache.size > MARKDOWN_CACHE_MAX) {
          const oldest = markdownCache.keys().next().value;
          if (oldest !== undefined) markdownCache.delete(oldest);
        }
      }
      return result;
    }
  }
  marking = mark;
  try {
    const result = replyBlocks(markdownTree(text), text);
    if (mark === null && text.length <= MARKDOWN_CACHE_MAX_CHARS) {
      markdownCache.set(text, result);
      if (markdownCache.size > MARKDOWN_CACHE_MAX) {
        const oldest = markdownCache.keys().next().value;
        if (oldest !== undefined) markdownCache.delete(oldest);
      }
    }
    return result;
  } finally {
    marking = null;
  }
}

/**
 * A bot's question as its card draws it: only what can stand inside a line (`questionTree`), each
 * paragraph read as a message's, a blank line between two. Null when the parser can't read it.
 */
export function questionInlines(text: string): Inline[] | null {
  const tree = questionTree(text);
  if (tree === null) return null;
  return tree.children.flatMap((block, at): Inline[] => [
    ...(at === 0 ? [] : [{ t: "text" as const, text: "\n\n" }]),
    ...(block.type === "paragraph"
      ? blockInlines(block.children, text)
      : [{ t: "text" as const, text: textOf(block) }]),
  ]);
}

function markdownTree(text: string) {
  return fromMarkdown(text, { extensions: GFM_EXTENSIONS, mdastExtensions: GFM_MDAST_EXTENSIONS });
}

/**
 * Keep complete lines of fenced code out of the next parse of this reply. A file's path waits for
 * the reply's end: only then does the engine say which files it handed over, and those show none.
 */
export function createStreamingMarkdown() {
  let last: { text: string; source: string; code: string[] } | undefined;
  return (text: string): Block[] => {
    // Compare the scrubbed reply. A correction, including a newly hidden credential,
    // can invalidate even the first line of a block.
    const previous = last && text.slice(0, last.text.length) === last.text ? last : undefined;
    last = undefined;
    if (
      !previous &&
      !text.includes("```") &&
      !text.includes("~~~") &&
      !text.includes("]") &&
      !UNDERLINE.test(text)
    )
      return parseMarkdown(text);
    const source = previous ? previous.source + text.slice(previous.text.length) : text;
    const tree = markdownTree(source);
    const code: string[] = [];
    let short = "";
    let from = 0;
    const visit = (node: Nodes) => {
      if ("url" in node && !node.url.startsWith(FILE_LINK) && isFileLink(node.url)) node.url = "";
      if ("children" in node) {
        for (const child of node.children) visit(child);
        return;
      }
      if (node.type !== "code") return;
      const start = node.position?.start.offset;
      if (start === undefined || !/^(?:```|~~~)/.test(source.slice(start, start + 3))) return;
      const kept = previous?.code[code.length] ?? "";
      // mdast removes container prefixes and indentation, but preserves line breaks.
      // Leave a complete line before the moving tail: a partial closing fence can
      // still become code, and mdast drops the newline just before a closing fence.
      const lines = node.value.split("\n");
      let prefix = "";
      if (lines.length > 2 && !/\r(?!\n)/.test(source.slice(start, node.position?.end.offset))) {
        const body = source.indexOf("\n", start) + 1;
        let end = body;
        for (let i = 0; i < lines.length - 2; i++) end = source.indexOf("\n", end) + 1;
        short += source.slice(from, body);
        from = end;
        prefix = lines.slice(0, -2).join("\n") + "\n";
      }
      code.push(kept + prefix);
      node.value = kept + node.value;
    };
    visit(tree);
    if (from || previous) last = { text, source: short + source.slice(from), code };
    noHeadingYet(tree, source);
    return replyBlocks(tree, source, text);
  };
}

/** In sent text, replace thread links alone. All surrounding words keep their original spelling. */
export function sentThreadLinks(text: string): Inline[] | null {
  if (!text.includes(THREAD_LINK_PREFIX)) return null;
  const result: Inline[] = [];
  let end = 0;
  const visit = (node: Nodes) => {
    if (node.type === "link" && node.position) {
      const thread = threadInline(node, text);
      if (thread) {
        const start = node.position.start.offset!;
        if (start > end) result.push({ t: "text", text: text.slice(end, start) });
        result.push(thread);
        end = node.position.end.offset!;
        return;
      }
    }
    if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(markdownTree(text));
  if (result.length === 0) return null;
  if (end < text.length) result.push({ t: "text", text: text.slice(end) });
  return result;
}

/**
 * A table column's width bounds, in points at the default text size: a narrow column still reads,
 * a wide one wraps.
 */
export const COLUMN_WIDTH = { min: 72, max: 240 } as const;

/**
 * Each column's width, the same in every row: its longest cell's text at an
 * average glyph width of the font size's 0.55, plus the cell's 16 points of
 * padding, within COLUMN_WIDTH. Every cell of a column gets that width, so
 * the columns line up and nothing is measured against an unbounded width.
 * The text and the bounds grow with the person's text size (`fontScale`): a
 * column holds the same words at every size, and the table scrolls sideways.
 * No column is wider than `visible`, the reply's width on screen, so a cell's
 * line reads without scrolling.
 */
export function columnWidths(
  table: Extract<Block, { t: "table" }>,
  fontSize: number,
  fontScale: number,
  visible: number,
): number[] {
  const rows = [table.header, ...table.rows];
  const columns = Math.max(0, ...rows.map((row) => row.length));
  const max = Math.min(COLUMN_WIDTH.max * fontScale, visible);
  return Array.from({ length: columns }, (_, k) => {
    const longest = Math.max(0, ...rows.map((row) => inlineText(row[k] ?? []).length));
    const width = Math.ceil(longest * fontSize * fontScale * 0.55) + 16;
    return Math.min(max, Math.max(COLUMN_WIDTH.min * fontScale, width));
  });
}

/** The words beside a link, and on the sheet a long press shows. */
export const LINK_WORDS = {
  /** Beside a link to this iPhone or to the person's own network, read before it is chosen. */
  place: { device: "this iPhone", network: "your network" },
  /** The sheet's title, over the full address. */
  outside: "Opens outside Clawtrate",
  copy: "Copy",
  close: "Close",
} as const;

/**
 * Where a link goes, in words: the host when the text isn't the address, and where the host is
 * when it is this iPhone or the person's network. Null when there is nothing to add.
 */
export function besideLink(link: Extract<Inline, { t: "link" }>): string | null {
  const parts = [link.plain ? null : link.host, link.place ? LINK_WORDS.place[link.place] : null];
  const shown = parts.filter((part) => part !== null);
  return shown.length > 0 ? shown.join(", ") : null;
}

/**
 * What follows a link's text on the screen, only for a link to this iPhone or the person's
 * network, or one that may pass for another: a space, then what `besideLink` says in parentheses,
 * isolated left to right (U+2066 to U+2069), so a direction set before it, in the link's words or
 * the text around them, can't reverse the host it shows.
 */
export function besideShown(link: Extract<Inline, { t: "link" }>): string | null {
  if (link.place === null && !passesForAnother(link)) return null;
  const beside = besideLink(link);
  return beside === null ? null : ` \u2066(${beside})\u2069`;
}

/**
 * A run of text as VoiceOver reads it, each link's words followed by `besideLink` in parentheses,
 * since iOS names a link inside text by its words and takes no label or hint for it. Null when no
 * link adds anything. A link whose address carries a credential is its text, as on the screen.
 */
export function spokenText(nodes: Inline[], redact: (text: string) => string): string | null {
  let added = false;
  const read = (nodes: Inline[]): string =>
    nodes
      .map((node) => {
        switch (node.t) {
          case "text":
          case "code":
            return node.text;
          case "break":
            return "\n";
          case "thread":
            return redact(node.title);
          case "beside":
            return shownBeside(node.text, redact);
          case "link": {
            const beside = carriesCredential(node.url, redact) ? null : besideLink(node);
            if (beside === null) return read(node.children);
            added = true;
            return `${read(node.children)} (${beside})`;
          }
          default:
            return read(node.children);
        }
      })
      .join("");
  const spoken = read(nodes);
  return added ? spoken : null;
}

/**
 * Text with each run of `%XX` escapes decoded on its own, so a malformed escape in one place
 * can't keep the rest from decoding. A run that isn't valid UTF-8 has its ASCII escapes decoded
 * one by one and its others left as written.
 */
function decodeRuns(text: string, decode: (escaped: string) => string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    try {
      return decode(run);
    } catch {
      return run.replace(/%[0-7][0-9a-f]/gi, (escape) => decode(escape));
    }
  });
}

/**
 * Whether an address carries a credential this device holds, or one already scrubbed, as written
 * or decoded: by `decodeURI`, and by `decodeURIComponent`, which also decodes `%40`, `%2F`, `%3A`
 * and the other reserved characters. Such a link is never handed to the system.
 */
export function carriesCredential(url: string, redact: (text: string) => string): boolean {
  const forms = [url, decodeRuns(url, decodeURI), decodeRuns(url, decodeURIComponent)];
  return forms.some((form) => redact(form) !== form || form.includes(REDACTED));
}

/**
 * Words the app adds (`beside`) as they may show and be read: each credential in them is scrubbed,
 * also where only decoding the address gives it.
 */
export function shownBeside(text: string, redact: (text: string) => string): string {
  let shown = redact(text);
  for (const decode of [decodeURI, decodeURIComponent]) {
    const form = decodeRuns(shown, decode);
    const safe = redact(form);
    if (safe !== form) shown = safe;
  }
  return shown;
}

/**
 * A message's text as its bubble may show it, for Copy, Select Text and a reply's line: its
 * Markdown as written, every credential this device holds scrubbed out, and each link, picture or
 * link definition whose address carries one (`carriesCredential`) cut to what the bubble shows of
 * it: a link's own text, a picture's description, nothing of a definition. What is kept goes
 * through the same checks again: a picture in the link is cut as any other, and its text, as an
 * autolink's address is, is cut where it carries a credential; a description is scrubbed once
 * decoded from its character references.
 */
export function shownSource(text: string, redact: (text: string) => string): string {
  const source = redact(text);
  const tree = markdownTree(source);
  const cuts: Array<{ start: number; end: number; kept: string }> = [];
  const walk = (node: Nodes, kept = false) => {
    const at = node.position;
    if (
      kept &&
      node.type === "text" &&
      at?.start.offset !== undefined &&
      at.end.offset !== undefined &&
      carriesCredential(node.value, redact)
    ) {
      cuts.push({ start: at.start.offset, end: at.end.offset, kept: "" });
      return;
    }
    if (
      (node.type === "link" || node.type === "image" || node.type === "definition") &&
      at?.start.offset !== undefined &&
      at.end.offset !== undefined &&
      carriesCredential(node.url, redact)
    ) {
      const first = node.type === "link" ? node.children[0]?.position : undefined;
      const last = node.type === "link" ? node.children.at(-1)?.position : undefined;
      if (
        node.type === "link" &&
        first?.start.offset !== undefined &&
        last?.end.offset !== undefined
      ) {
        cuts.push({ start: at.start.offset, end: first.start.offset, kept: "" });
        for (const child of node.children) walk(child, true);
        cuts.push({ start: last.end.offset, end: at.end.offset, kept: "" });
        return;
      }
      const shown = node.type === "image" ? redact(node.alt ?? "") : "";
      cuts.push({ start: at.start.offset, end: at.end.offset, kept: shown });
      return;
    }
    if ("children" in node) for (const child of node.children as Nodes[]) walk(child, kept);
  };
  walk(tree);
  let shown = source;
  for (const cut of cuts.reverse())
    shown = shown.slice(0, cut.start) + cut.kept + shown.slice(cut.end);
  return shown;
}
