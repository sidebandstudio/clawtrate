// What a person copies from rendered Markdown pastes with its form (#1370): beside the plain
// text, a clean HTML form, so a document or a mail keeps its headings, lists, emphasis, code and
// tables, and never the app's colours, fonts, classes or backgrounds. The form is built from a
// fixed list of plain kinds, as new markup: from the parsed Markdown for a whole file, and, for a
// selection, from the selected part's own kinds as the reader drew them. Nothing from the source
// or the page is carried as markup or as an attribute but one checked web address; no style,
// class, id, script, frame, data address or handler, and nothing a pasting app would fetch: a
// picture becomes its text alternative, a diagram its source as code. A character that would turn
// the direction of what follows is written as its code (`⟨U+202E⟩`), as the app shows it.

import { MAX_COPY_HTML_CHARS, MAX_PREVIEW_CHARS } from "@clawtrate/core";
import type { Nodes, Parent, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import { shownText } from "./work/chart.ts";

/**
 * The most text a clean form is built for: the length a Markdown file is parsed at for its
 * preview. Past it, a copy is its plain text alone, which is the whole of it.
 */
export const MAX_RICH_COPY_CHARS = MAX_PREVIEW_CHARS;

/** A clean form as built, or null when it is longer than one copy carries (`MAX_COPY_HTML_CHARS`). */
const carried = (html: string): string | null => (html.length > MAX_COPY_HTML_CHARS ? null : html);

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
const link = (href: string | null, inner: string) =>
  href ? `<a href="${textOf(href)}">${inner}</a>` : inner;

// From the parsed Markdown -----------------------------------------------------------------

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
    case "emphasis":
      return tag("em", childrenOf(node));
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
      const start =
        node.ordered && Number.isSafeInteger(node.start) && node.start !== 1
          ? ` start="${node.start}"`
          : "";
      const name = node.ordered ? "ol" : "ul";
      return `<${name}${start}>${node.children.map((item) => fromNode(item, !node.spread)).join("")}</${name}>`;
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
      return link(webAddress(node.url), childrenOf(node));
    // A picture, here or by reference, is its text alternative: nothing a pasting app fetches.
    case "image":
    case "imageReference":
      return node.alt ? textOf(node.alt) : "";
    case "linkReference":
      return childrenOf(node);
    case "footnoteReference":
      return textOf(`[${node.label ?? node.identifier}]`);
    case "footnoteDefinition":
      return tag("p", textOf(`[${node.label ?? node.identifier}]`)) + childrenOf(node);
    // Raw HTML is never drawn by the reader, so it is not copied; nor are definitions.
    case "html":
    case "definition":
      return "";
    default:
      return "children" in node ? childrenOf(node as Parent) : "";
  }
}

/** A Markdown text's clean form, or null past `MAX_RICH_COPY_CHARS`. */
export function htmlOfMarkdown(markdown: string): string | null {
  if (markdown.length > MAX_RICH_COPY_CHARS) return null;
  const tree: Root = fromMarkdown(markdown, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  });
  return carried(fromNode(tree));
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
  "A",
  "CODE",
  "SPAN",
]);

/** What is drawn only for the app: buttons, a disclosure's label, hidden and decorative parts. */
const NEVER = new Set(["BUTTON", "SUMMARY", "SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG"]);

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
  NEVER.has(element.tagName.toUpperCase()) ||
  element.getAttribute("aria-hidden") === "true" ||
  element.hasAttribute("hidden") ||
  element.classList.contains("visually-hidden");

/** One node of the selected part, as the clean form has it. `inCell`: inside a table's cell. */
function fromDom(node: Node, inCell = false): string {
  if (node.nodeType === TEXT) {
    const text = node.textContent ?? "";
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
    return [...node.childNodes].map((child) => fromDom(child, inCell)).join("");
  if (!isElement(node) || hidden(node)) return "";
  const name = node.tagName.toUpperCase();
  const inner = () => [...node.childNodes].map((child) => fromDom(child, inCell)).join("");
  // A picture is its text alternative. (A diagram's picture is in a button, never copied; its
  // source, drawn as code under it, is what a selection of it gives.)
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
  if (kind === "ol") {
    const start = Number(node.getAttribute("start"));
    return `<ol${Number.isSafeInteger(start) && start > 1 ? ` start="${start}"` : ""}>${inner()}</ol>`;
  }
  return tag(kind, inner());
}

/**
 * A selection's plain text as the browser's own copy writes it: as `Selection.toString()`, but
 * with each picture's text alternative where the picture is. The alternatives are put in for the
 * moment it is read and taken out again.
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
    img.after(text);
    return text;
  });
  try {
    return selection.toString();
  } finally {
    for (const text of stand) text.remove();
  }
}

/**
 * A selected part of rendered Markdown's clean form: its plain kinds as the reader drew them,
 * or null past `MAX_RICH_COPY_CHARS` of plain text.
 */
export function htmlOfSelection(
  fragment: DocumentFragment,
  plain: string,
  within?: { at: Node; root: Node },
): string | null {
  if (plain.length > MAX_RICH_COPY_CHARS) return null;
  // What holds the selection, up to the rendered Markdown's box: its plain kinds, inner first.
  const holders: Element[] = [];
  for (let at: Node | null = within?.at ?? null; at && at !== within?.root; at = at.parentNode)
    if (isElement(at)) holders.push(at);
  const code = holders.findIndex((each) => each.tagName.toUpperCase() === "PRE");
  let html = code === -1 ? fromDom(fragment) : tag("pre", tag("code", textOf(codeText(fragment))));
  for (const holder of holders.slice(code + 1)) {
    const kind = KINDS[holder.tagName.toUpperCase()];
    if (kind && kind !== "code") html = tag(kind, html);
  }
  return carried(html);
}

// From a table's cells ---------------------------------------------------------------------

/** A cell's text in the clean form: its line breaks kept. */
const cellOf = (cell: string) => textOf(cell).replace(/\r\n|\r|\n/g, "<br>");

/** Cells as a table, a heading row first when there is one; null past `MAX_COPY_HTML_CHARS`. */
export function htmlTable(head: string[] | null, rows: string[][]): string | null {
  const row = (cells: string[], cell: "th" | "td") =>
    tag("tr", cells.map((each) => tag(cell, cellOf(each))).join(""));
  return carried(
    tag(
      "table",
      (head ? tag("thead", row(head, "th")) : "") +
        tag("tbody", rows.map((each) => row(each, "td")).join("")),
    ),
  );
}
