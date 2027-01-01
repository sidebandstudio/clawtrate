// What a person copies from rendered Markdown pastes with its form (#1370): beside the plain
// text, a clean HTML form, so a document or a mail keeps its headings, lists, emphasis, code and
// tables, and never the app's colours, fonts, classes or backgrounds. The form is built from a
// fixed list of plain kinds, as new markup: from the parsed Markdown for a whole file, and, for a
// selection, from the selected part's own kinds as the reader drew them. Nothing from the source
// or the page is carried as markup or as an attribute but one checked web address; no style,
// class, id, script, frame, data address or handler, and nothing a pasting app would fetch: a
// picture becomes its text alternative, a diagram its source as code. A character that would turn
// the direction of what follows is written as its code (`⟨U+202E⟩`), as the app shows it.

import {
  MAX_COPY_BUILD_MS,
  MAX_COPY_FORM_NODES,
  MAX_COPY_HTML_CHARS,
  MAX_MARKDOWN_NESTING,
  MAX_PREVIEW_CHARS,
} from "@clawtrate/core";
import { endBareAddresses } from "@clawtrate/engine/bare-addresses";
import { breakTags } from "@clawtrate/engine/reply-tags";
import type { Nodes, Parent, PhrasingContent, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "@clawtrate/engine/gfm";
import { addressBeside, isFileLink } from "./link-paths.ts";
import { inLines, LINES } from "./message-lines.ts";
import { nestingOf } from "./work/artifact.ts";
import { shownText } from "./work/chart.ts";
import { cutBlocks } from "./work/code-lines.ts";

/**
 * The most text a clean form is built for: the length a Markdown file is parsed at for its
 * preview. Past it, a copy is its plain text alone, which is the whole of it.
 */
export const MAX_RICH_COPY_CHARS = MAX_PREVIEW_CHARS;

/** When a build on the page's thread must be done by (`performance.now()`), while one runs. */
let until = Infinity;

/** Stop a build on the page's thread that has run past its time. */
function inTime() {
  if (performance.now() > until) throw new Error("past its time");
}

/**
 * A clean form as built, or null when building it fails, takes longer than `ms`, or is longer
 * than one copy carries (`MAX_COPY_HTML_CHARS`): a copy is then its plain text alone, as ever.
 * Copy never fails for it.
 */
function built(build: () => string, ms = Infinity): string | null {
  until = performance.now() + ms;
  try {
    const html = build();
    return html.length > MAX_COPY_HTML_CHARS ? null : html;
  } catch {
    return null;
  } finally {
    until = Infinity;
  }
}

/** Text as HTML character data, a direction-turning character written as its code. */
const textOf = (text: string) =>
  shownText(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** An address a link may keep: a whole `http` or `https` one, with no user name or password. */
export function webAddress(href: string | null | undefined): string | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  return url.href;
}

const tag = (name: string, inner: string) => `<${name}>${inner}</${name}>`;
/** An ordered list's opening, its first number kept unless it is the usual 1. */
const listOpen = (start: number) =>
  Number.isSafeInteger(start) && start !== 1 ? `<ol start="${start}">` : "<ol>";
const link = (href: string | null, inner: string) =>
  href ? `<a href="${textOf(href)}">${inner}</a>` : inner;

// From the parsed Markdown -----------------------------------------------------------------

/** The addresses the file's definitions give its reference links, while its form is built. */
let addresses: ReadonlyMap<string, string> = new Map();

/** Each definition's address by its identifier, the first of each as the reader takes it. */
function definitionsOf(tree: Root): Map<string, string> {
  const found = new Map<string, string>();
  const stack: Nodes[] = [tree];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.type === "definition") {
      if (!found.has(node.identifier)) found.set(node.identifier, node.url);
    } else if ("children" in node) stack.push(...[...node.children].reverse());
  }
  return found;
}

const wordsOf = (node: Nodes): string =>
  "value" in node ? node.value : "children" in node ? node.children.map(wordsOf).join("") : "";

/** A link of the Markdown. One that opens nothing has its address after its words, as in the chat. */
function linkTo(url: string, node: Parent & Nodes): string {
  const words = link(webAddress(url), childrenOf(node));
  const beside = addressBeside(url, wordsOf(node));
  if (beside === null) return words;
  return `${words} (${isFileLink(url) ? tag("code", textOf(beside)) : textOf(beside)})`;
}

const childrenOf = (node: Parent, tight = false): string =>
  node.children.map((child) => fromNode(child, tight)).join("");

/** One node of the Markdown, as the clean form has it. `tight`: a list item's lone paragraphs. */
function fromNode(node: Nodes, tight = false): string {
  switch (node.type) {
    case "root":
      return childrenOf(node);
    case "paragraph":
      return tight ? childrenOf(node) : tag("p", childrenOf(node));
    case "heading":
      return tag(`h${node.depth}`, childrenOf(node));
    case "text":
      return textOf(node.value);
    // One written as a pair of tags in a reply keeps its kind, where the clean form has that kind.
    case "emphasis": {
      const kind = KINDS[(node.data?.hName ?? "em").toUpperCase()];
      return kind ? tag(kind, childrenOf(node)) : childrenOf(node);
    }
    case "strong":
      return tag("strong", childrenOf(node));
    case "delete":
      return tag("del", childrenOf(node));
    case "inlineCode":
      return tag("code", textOf(node.value));
    // A diagram's block is code too: its source.
    case "code":
      return tag("pre", tag("code", textOf(node.value)));
    case "list": {
      const items = node.children.map((item) => fromNode(item, !node.spread)).join("");
      return node.ordered ? `${listOpen(node.start ?? 1)}${items}</ol>` : tag("ul", items);
    }
    case "listItem": {
      const box = node.checked === true ? "[x] " : node.checked === false ? "[ ] " : "";
      return tag("li", box + childrenOf(node, tight && !node.spread));
    }
    case "blockquote":
      return tag("blockquote", childrenOf(node));
    case "table": {
      const [head, ...rows] = node.children;
      const row = (cells: Parent, cell: "th" | "td") =>
        tag("tr", cells.children.map((each) => tag(cell, childrenOf(each as Parent))).join(""));
      return tag(
        "table",
        (head ? tag("thead", row(head, "th")) : "") +
          (rows.length ? tag("tbody", rows.map((each) => row(each, "td")).join("")) : ""),
      );
    }
    case "thematicBreak":
      return "<hr>";
    case "break":
      return "<br>";
    case "link":
      return linkTo(node.url, node);
    // A picture, here or by reference, is its text alternative: nothing a pasting app fetches.
    case "image":
    case "imageReference":
      return node.alt ? textOf(node.alt) : "";
    // A reference link's address is its definition's, checked as any link's.
    case "linkReference":
      return linkTo(addresses.get(node.identifier) ?? "", node);
    case "footnoteReference":
      return textOf(`[${node.label ?? node.identifier}]`);
    case "footnoteDefinition":
      return tag("p", textOf(`[${node.label ?? node.identifier}]`)) + childrenOf(node);
    // Raw HTML that `readTags` left is never drawn, so it is not copied; nor are definitions.
    case "html":
    case "definition":
      return "";
    default:
      return "children" in node ? childrenOf(node as Parent) : "";
  }
}

/** A paragraph's words with each line end in them a break. */
const broken = (nodes: PhrasingContent[]): PhrasingContent[] =>
  nodes.flatMap((node): PhrasingContent[] => {
    if ("children" in node)
      return [{ ...node, children: broken(node.children) } as PhrasingContent];
    if (node.type !== "text") return [node];
    return node.value
      .split(/\r\n|\r|\n/)
      .flatMap((value, at) => [
        ...(at ? [{ type: "break" as const }] : []),
        { type: "text" as const, value },
      ]);
  });

/**
 * A Markdown text's clean form, or null past `MAX_RICH_COPY_CHARS`, or nested deeper than the
 * preview draws (`MAX_MARKDOWN_NESTING`, counted before anything is parsed: parsing such a text
 * can take seconds, then fail), or when building it fails. `readTags`: how the chat shows the tags
 * in it (`readReplyTags` for a bot's reply,
 * `typedMarkup` for a person's own words); without it they are left out, but for a
 * line break.
 * `lines`: a message’s lines as the chat draws them (`drawLines`). `typed`: a person’s own.
 */
export function htmlOfMarkdown(
  markdown: string,
  readTags: (tree: Root, source: string) => void = breakTags,
  typed = false,
  lines = typed,
): string | null {
  if (markdown.length > MAX_RICH_COPY_CHARS) return null;
  if (nestingOf(markdown) > MAX_MARKDOWN_NESTING) return null;
  return built(() => {
    const tree: Root = fromMarkdown(markdown, {
      extensions: [gfm()],
      mdastExtensions: [gfmFromMarkdown()],
    });
    endBareAddresses(tree);
    readTags(tree, markdown);
    addresses = definitionsOf(tree);
    try {
      return tree.children
        .map((node) =>
          fromNode(
            lines && inLines(node, markdown, typed)
              ? { ...node, children: broken(node.children) }
              : node,
          ),
        )
        .join("");
    } finally {
      addresses = new Map();
    }
  });
}

// From a selection of what the reader drew -----------------------------------------------------

/** The kinds of node a selection holds, by their numbers, so nothing here needs a page's globals. */
const ELEMENT = 1;
const TEXT = 3;
const FRAGMENT = 11;
const isElement = (node: Node): node is Element => node.nodeType === ELEMENT;

/** The page's kinds that are a plain kind of the clean form, and what each is called there. */
const KINDS: Record<string, string> = {
  H1: "h1",
  H2: "h2",
  H3: "h3",
  H4: "h4",
  H5: "h5",
  H6: "h6",
  P: "p",
  UL: "ul",
  OL: "ol",
  LI: "li",
  BLOCKQUOTE: "blockquote",
  TABLE: "table",
  THEAD: "thead",
  TBODY: "tbody",
  TR: "tr",
  TH: "th",
  TD: "td",
  EM: "em",
  I: "em",
  STRONG: "strong",
  B: "strong",
  DEL: "del",
  S: "del",
  SUP: "sup",
  SUB: "sub",
  CODE: "code",
};

/** The kinds whose text runs on a line: a line break inside one is a space. */
const INLINE = new Set([
  "P",
  "LI",
  "TD",
  "TH",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "EM",
  "I",
  "STRONG",
  "B",
  "DEL",
  "S",
  "SUP",
  "SUB",
  "A",
  "CODE",
  "SPAN",
]);

/** What is drawn only for the app: buttons, a disclosure's label, hidden and decorative parts. */
const NEVER = new Set(["BUTTON", "SUMMARY", "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG"]);

/** A file's, a chat's or a setting's name among a message's words, drawn as a button or a chip. */
const NAMES = ".reply-file-link, .thread-link, .thread-link-open, .link-button";

/** A code block's text: its lines, without their numbers. */
function codeText(element: Element | DocumentFragment): string {
  const lines = element.querySelectorAll(".lc");
  if (lines.length > 0) return [...lines].map((line) => line.textContent ?? "").join("\n");
  return plainText(element);
}

/** An element's text, without what it hides from a reader. */
function plainText(node: Node): string {
  if (node.nodeType === TEXT) return node.textContent ?? "";
  if (node.nodeType !== ELEMENT && node.nodeType !== FRAGMENT) return "";
  if (isElement(node) && hidden(node)) return "";
  return [...node.childNodes].map(plainText).join("");
}

const hidden = (element: Element) =>
  (NEVER.has(element.tagName.toUpperCase()) && !element.matches(NAMES)) ||
  element.getAttribute("aria-hidden") === "true" ||
  element.hasAttribute("hidden") ||
  element.classList.contains("visually-hidden");

/** A drag that stops before the diagram's source keeps the label without copying its button. */
function diagramLabel(part: Element | DocumentFragment): string {
  const alt = part.querySelector(".md-diagram-open img")?.getAttribute("alt");
  return alt ? tag("p", textOf(alt)) : "";
}

/**
 * One node of the selected part, as the clean form has it. `inCell`: inside a table's cell;
 * `lines`: in a paragraph whose line breaks are drawn as lines.
 */
function fromDom(node: Node, inCell = false, lines = false): string {
  if (node.nodeType === TEXT) {
    const text = node.textContent ?? "";
    if (lines) return cellOf(text);
    // The line breaks the renderer leaves between blocks are no text of the file's.
    if (/^\s*\n\s*$/.test(text)) {
      const parent = node.parentNode;
      const inline =
        parent !== null && isElement(parent) && INLINE.has(parent.tagName.toUpperCase());
      return inline ? " " : "";
    }
    return textOf(text);
  }
  if (node.nodeType === FRAGMENT)
    return [...node.childNodes].map((child) => fromDom(child, inCell, lines)).join("");
  if (!isElement(node) || hidden(node)) return "";
  inTime();
  const name = node.tagName.toUpperCase();
  const inLine = lines || node.classList.contains(LINES);
  const inner = () => [...node.childNodes].map((child) => fromDom(child, inCell, inLine)).join("");
  if (name === "FIGURE" && node.classList.contains("md-diagram"))
    return inner() || diagramLabel(node);
  if (name === "IMG") {
    const alt = node.getAttribute("alt");
    return alt ? textOf(alt) : "";
  }
  if (name === "PRE") return tag("pre", tag("code", textOf(codeText(node))));
  if (name === "BR") return "<br>";
  if (name === "HR") return "<hr>";
  if (name === "INPUT")
    return node.getAttribute("type") === "checkbox"
      ? (node as HTMLInputElement).checked || node.hasAttribute("checked")
        ? "[x] "
        : "[ ] "
      : "";
  if (name === "A") return link(webAddress(node.getAttribute("href")), inner());
  // A table inside a table's cell is its text: a pasted table stays one table.
  if (inCell && ["TABLE", "THEAD", "TBODY", "TR", "TH", "TD"].includes(name))
    return [...node.childNodes].map((child) => fromDom(child, true)).join(" ");
  const kind = KINDS[name];
  if (!kind) return inner();
  if (kind === "td" || kind === "th")
    return tag(kind, [...node.childNodes].map((child) => fromDom(child, true)).join(""));
  if (kind === "ol") return `${listOpen(startOf(node))}${inner()}</ol>`;
  return tag(kind, inner());
}

/** An ordered list's first number, as its `start` gives it. */
function startOf(list: Element): number {
  const value = list.getAttribute("start")?.trim() ?? "";
  return /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 1;
}

/** The number of an ordered list's item that holds `node`: the list's start, counted on. */
function numberOf(list: Element, node: Node): number {
  let number = startOf(list);
  for (const item of list.children) {
    if (item.tagName.toUpperCase() !== "LI") continue;
    if (item.contains(node)) return number;
    number += 1;
  }
  return startOf(list);
}

/** Whether a selection goes past the lines a code block shows, not just to the end of the last one. */
function goesPast(range: Range, pre: Element): boolean {
  const shown = document.createRange();
  shown.selectNodeContents(pre);
  if (range.compareBoundaryPoints(Range.END_TO_END, shown) <= 0) return false;
  if (range.compareBoundaryPoints(Range.START_TO_START, shown) <= 0) return true;
  const after = range.cloneRange();
  after.setStartAfter(pre.parentElement!);
  return after.toString().trim() !== "";
}

/**
 * Reads a selection with all it stands for: until `read` returns, a name drawn as a chip runs in its
 * line, and a code block cut short that is selected past its shown lines has every line.
 */
export function readInFull<T>(range: Range, within: Element, read: () => T): T {
  const undo: (() => void)[] = [];
  for (const name of within.querySelectorAll<HTMLElement>(NAMES)) {
    if (!range.intersectsNode(name)) continue;
    const { display } = name.style;
    name.style.display = "inline";
    undo.push(() => (name.style.display = display));
  }
  for (const pre of within.querySelectorAll("pre")) {
    const whole = cutBlocks.get(pre)?.text.replace(/\n$/, "");
    if (whole === undefined || !range.intersectsNode(pre) || !goesPast(range, pre)) continue;
    const rest = document.createTextNode(whole.slice(pre.textContent.length));
    pre.firstElementChild!.append(rest);
    undo.push(() => rest.remove());
  }
  try {
    return read();
  } finally {
    for (const each of undo) each();
  }
}

/**
 * A selection's plain text as the browser's own copy writes it: as `Selection.toString()`, but
 * with each picture's text alternative where the picture is, and a no-break space as a space. The
 * alternatives are put in for the moment it is read and taken out again.
 */
export function plainOfSelection(selection: Selection): string {
  const range = selection.rangeCount === 1 ? selection.getRangeAt(0) : null;
  const root = range?.commonAncestorContainer;
  const pictures =
    range && root && isElement(root)
      ? [...root.querySelectorAll("img")].filter(
          (img) => range.intersectsNode(img) && img.getAttribute("alt"),
        )
      : [];
  const stand = pictures.map((img) => {
    const text = img.ownerDocument.createTextNode(img.getAttribute("alt")!);
    // A range ending just after the picture would leave text inserted there outside it.
    img.before(text);
    return text;
  });
  try {
    // Chromium keeps the start of a mouse drag tied to the picture even after the range
    // includes its new text. Set the same endpoints again, keeping a backwards drag backwards.
    if (stand.length && range?.startContainer.childNodes[range.startOffset] === stand[0])
      selection.setBaseAndExtent(
        selection.anchorNode!,
        selection.anchorOffset,
        selection.focusNode!,
        selection.focusOffset,
      );
    // A no-break space is a space, as the browser's own copy writes it.
    return selection.toString().replaceAll("\u00a0", " ");
  } finally {
    for (const text of stand) text.remove();
  }
}

/**
 * A selected part of rendered Markdown's clean form: its plain kinds as the reader drew them,
 * or null past `MAX_RICH_COPY_CHARS` of plain text, past `MAX_COPY_BUILD_MS`, or when building it
 * fails. `within`: the selection's range in the page and the rendered Markdown's box.
 */
export function htmlOfSelection(
  fragment: DocumentFragment,
  plain: string,
  within?: { range: Range; root: Node },
): string | null {
  if (plain.length > MAX_RICH_COPY_CHARS) return null;
  return built(() => {
    const at = within?.range.commonAncestorContainer ?? null;
    const { startContainer, startOffset } = within?.range ?? {};
    // Where the selection starts: the node there, or the text it starts in.
    const start =
      startContainer && startContainer.nodeType !== TEXT
        ? (startContainer.childNodes[startOffset ?? 0] ?? startContainer)
        : startContainer;
    // An ordered list the selection starts inside numbers on from the item it starts at: the
    // copied part's first lists are the copies of those around where it starts, outer first.
    const path: Node[] = [];
    for (let node = start ?? null; node && node !== at; node = node.parentNode) path.unshift(node);
    let copy = fragment.firstChild;
    for (const original of path) {
      if (!copy || copy.nodeName !== original.nodeName) break;
      if (isElement(original) && isElement(copy) && original.tagName.toUpperCase() === "OL")
        copy.setAttribute("start", String(numberOf(original, start!)));
      copy = copy.firstChild;
    }
    // What holds the selection, up to the rendered Markdown's box: its plain kinds, inner first.
    const holders: Element[] = [];
    for (let node = at; node && node !== within?.root; node = node.parentNode)
      if (isElement(node)) holders.push(node);
    const code = holders.findIndex((each) => each.tagName.toUpperCase() === "PRE");
    const lines = holders.some((each) => each.classList.contains(LINES));
    let html =
      code === -1
        ? fromDom(fragment, false, lines)
        : tag("pre", tag("code", textOf(codeText(fragment))));
    // A selection inside the figure can clone just its button, leaving the figure here.
    if (!html && at && isElement(at) && at.classList.contains("md-diagram"))
      html = diagramLabel(fragment);
    for (const holder of holders.slice(code + 1)) {
      const name = holder.tagName.toUpperCase();
      if (name === "A") html = link(webAddress(holder.getAttribute("href")), html);
      else if (name === "OL") html = `${listOpen(numberOf(holder, start!))}${html}</ol>`;
      else if (KINDS[name]) html = tag(KINDS[name], html);
    }
    return html;
  }, MAX_COPY_BUILD_MS);
}

/** Three clicks on a paragraph or an item select up to the start of the next, and nothing of it. */
function withoutNext(selected: Range): Range {
  const range = selected.cloneRange();
  while (!range.collapsed) {
    const { endContainer: at, endOffset } = range;
    const before = at.nodeType === ELEMENT ? at.childNodes[endOffset - 1] : undefined;
    if (endOffset === 0) range.setEndBefore(at);
    else if (before?.nodeType === TEXT && !before.nodeValue!.trim())
      range.setEnd(at, endOffset - 1);
    else break;
  }
  return range;
}

/**
 * The clean form of what a range selects in rendered Markdown (`root`): none for a selection of
 * more than `MAX_COPY_FORM_NODES` nodes, counted before anything is copied, so the copy that is
 * built stays within its time; otherwise as `htmlOfSelection`.
 */
export function formOfSelection(selected: Range, plain: string, root: Node): string | null {
  if (plain.length > MAX_RICH_COPY_CHARS) return null;
  const range = withoutNext(selected);
  const { startContainer, startOffset } = range;
  const start =
    startContainer.nodeType === TEXT
      ? startContainer
      : (startContainer.childNodes[startOffset] ?? startContainer);
  // Where it ends: its last node, or the first node after it. Each is found once, so the count
  // costs a step a node.
  const { endContainer, endOffset } = range;
  let last: Node | null = null;
  let after: Node | null = null;
  if (endContainer.nodeType === TEXT || !endContainer.hasChildNodes()) last = endContainer;
  else if (endOffset < endContainer.childNodes.length) after = endContainer.childNodes[endOffset]!;
  else for (last = endContainer; last.lastChild;) last = last.lastChild;
  const walker = root.ownerDocument!.createTreeWalker(range.commonAncestorContainer);
  walker.currentNode = start;
  let count = 0;
  for (let node: Node | null = start; node && node !== after; node = walker.nextNode()) {
    count += 1;
    if (count > MAX_COPY_FORM_NODES) return null;
    if (node === last) break;
  }
  return htmlOfSelection(range.cloneContents(), plain, { range, root });
}

// From a table's cells ---------------------------------------------------------------------

/** Text in the clean form, a cell's or a message's own lines: its line breaks kept. */
const cellOf = (cell: string) => textOf(cell).replace(/\r\n|\r|\n/g, "<br>");

/** Text as one paragraph: its line breaks kept. */
export const htmlParagraph = (text: string) => tag("p", cellOf(text));

/** A passage a person quoted, as a quote of one paragraph. */
export const htmlQuote = (text: string) => tag("blockquote", htmlParagraph(text));

/**
 * Cells as a table, a heading row first when there is one; null past `MAX_COPY_HTML_CHARS`, past
 * `MAX_COPY_BUILD_MS`, or when building it fails.
 */
export function htmlTable(head: string[] | null, rows: string[][]): string | null {
  return built(() => {
    // One row can exceed the whole copy. Check the clock once per ordinary row and at
    // intervals within large ones, even when the text all belongs to one cell.
    const chunk = 8_192;
    let html = "<table>";
    let checked = html.length;
    const append = (part: string) => {
      if (html.length + part.length > MAX_COPY_HTML_CHARS) throw new Error("table too long");
      html += part;
      if (html.length - checked >= chunk) {
        inTime();
        checked = html.length;
      }
    };
    const row = (cells: string[], cell: "th" | "td") => {
      append("<tr>");
      for (let text of cells) {
        append(`<${cell}>`);
        while (text.length > chunk) {
          // Keep a CRLF together so it still gives one line break.
          const end = text[chunk - 1] === "\r" && text[chunk] === "\n" ? chunk + 1 : chunk;
          append(cellOf(text.slice(0, end)));
          text = text.slice(end);
        }
        append(cellOf(text));
        append(`</${cell}>`);
      }
      append("</tr>");
      inTime();
      checked = html.length;
    };
    if (head) {
      append("<thead>");
      row(head, "th");
      append("</thead>");
    }
    append("<tbody>");
    for (const cells of rows) row(cells, "td");
    return html + "</tbody></table>";
  }, MAX_COPY_BUILD_MS);
}
