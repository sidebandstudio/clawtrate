// The XML of a Word document's parts (F-650), read by a strict reader of the app's own that runs
// in the page or a worker and needs no DOM. It reads elements, attributes, text and CDATA. A
// document that declares a DOCTYPE is refused before it is read, so no entity can be declared,
// expanded or loaded: the only references are XML's five (`&lt;` and the rest) and numeric
// characters, and any other `&name;` refuses the part. Comments and processing instructions are
// skipped. Past `MAX_DOCX_XML_DEPTH` levels it is refused. Names are mapped to the short prefix of
// their namespace's address (`w:`, `r:`, `a:`…), whatever prefix the file chose; an element in a
// namespace not on the list keeps `?:` and is never drawn.

import { MAX_DOCX_XML_ATTRIBUTES, MAX_DOCX_XML_DEPTH, MAX_DOCX_XML_NODES } from "@clawtrate/core";

export type XmlNode = {
  name: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
};

/** Why a part isn't read. */
export class XmlRefused extends Error {}

/** Namespace addresses, transitional and strict, and the short prefix each is read under. */
const NAMESPACES: Record<string, string> = {
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main": "w",
  "http://purl.oclc.org/ooxml/wordprocessingml/main": "w",
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships": "r",
  "http://purl.oclc.org/ooxml/officeDocument/relationships": "r",
  "http://schemas.openxmlformats.org/drawingml/2006/main": "a",
  "http://purl.oclc.org/ooxml/drawingml/main": "a",
  "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing": "wp",
  "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing": "wp",
  "http://schemas.openxmlformats.org/drawingml/2006/picture": "pic",
  "http://purl.oclc.org/ooxml/drawingml/picture": "pic",
  "http://schemas.openxmlformats.org/drawingml/2006/chart": "c",
  "http://purl.oclc.org/ooxml/drawingml/chart": "c",
  "http://schemas.openxmlformats.org/drawingml/2006/diagram": "dgm",
  "http://purl.oclc.org/ooxml/drawingml/diagram": "dgm",
  "http://schemas.openxmlformats.org/officeDocument/2006/math": "m",
  "http://purl.oclc.org/ooxml/officeDocument/math": "m",
  "http://schemas.openxmlformats.org/markup-compatibility/2006": "mc",
  "http://schemas.microsoft.com/office/word/2010/wordprocessingShape": "wps",
  "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup": "wpg",
  "urn:schemas-microsoft-com:vml": "v",
  "urn:schemas-microsoft-com:office:office": "o",
  "http://schemas.openxmlformats.org/package/2006/relationships": "pr",
  "http://schemas.openxmlformats.org/presentationml/2006/main": "p",
  "http://purl.oclc.org/ooxml/presentationml/main": "p",
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main": "x",
  "http://purl.oclc.org/ooxml/spreadsheetml/main": "x",
  "http://www.w3.org/XML/1998/namespace": "xml",
};

const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Whether `code` is a character XML allows: tab, the line ends, and the ranges from space up. */
export const isXmlChar = (code: number) =>
  code === 0x9 ||
  code === 0xa ||
  code === 0xd ||
  (code >= 0x20 && code <= 0xd7ff) ||
  (code >= 0xe000 && code <= 0xfffd) ||
  (code >= 0x10000 && code <= 0x10ffff);

/** The text with its references read; throws on any other reference. */
export function unescape(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&([^;&\s]{1,10});|&/g, (whole, ref: string | undefined) => {
    if (ref === undefined) throw new XmlRefused("bare ampersand");
    if (ref in NAMED) return NAMED[ref]!;
    // A whole number, decimal or hexadecimal, of a character XML allows; nothing after its digits.
    const digits = /^#(?:x([0-9A-Fa-f]{1,6})|([0-9]{1,7}))$/.exec(ref);
    const code = digits
      ? digits[1] !== undefined
        ? Number.parseInt(digits[1], 16)
        : Number.parseInt(digits[2]!, 10)
      : Number.NaN;
    if (!isXmlChar(code)) throw new XmlRefused(`reference ${whole.slice(0, 12)}`);
    return String.fromCodePoint(code);
  });
}

const NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;
const TAG = /[^\s/>]+/y;
const ATTR = /\s*([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;

/** The root element of `text`; throws `XmlRefused` for anything it doesn't read. */
export function parseXml(text: string): XmlNode {
  if (text.includes("<!DOCTYPE") || text.includes("<!ENTITY")) throw new XmlRefused("doctype");
  const root: XmlNode = { name: "#root", attrs: {}, children: [] };
  // Each open element, its node and the namespaces in scope inside it.
  const stack: Array<{ node: XmlNode; raw: string; scope: Map<string, string> }> = [
    { node: root, raw: "#root", scope: new Map() },
  ];
  let at = 0;
  // Elements and pieces of text, counted before each is kept.
  let nodes = 0;
  const keep = () => {
    nodes += 1;
    if (nodes > MAX_DOCX_XML_NODES) throw new XmlRefused("too many nodes");
  };
  const canonical = (raw: string, scope: Map<string, string>, isAttribute: boolean) => {
    const colon = raw.indexOf(":");
    if (colon < 0) {
      if (isAttribute) return raw;
      const uri = scope.get("");
      return uri === undefined ? raw : `${NAMESPACES[uri] ?? "?"}:${raw}`;
    }
    const prefix = raw.slice(0, colon);
    if (prefix === "xml") return `xml:${raw.slice(colon + 1)}`;
    const uri = scope.get(prefix);
    return `${uri === undefined ? "?" : (NAMESPACES[uri] ?? "?")}:${raw.slice(colon + 1)}`;
  };
  while (at < text.length) {
    const open = text.indexOf("<", at);
    const top = stack[stack.length - 1]!;
    if (open < 0) {
      if (text.slice(at).trim()) throw new XmlRefused("text after the root");
      break;
    }
    if (open > at) {
      const piece = text.slice(at, open);
      if (stack.length > 1) {
        keep();
        top.node.children.push(unescape(piece));
      } else if (piece.trim()) throw new XmlRefused("text outside the root");
    }
    if (text.startsWith("<!--", open)) {
      const close = text.indexOf("-->", open + 4);
      if (close < 0) throw new XmlRefused("comment");
      at = close + 3;
    } else if (text.startsWith("<?", open)) {
      const close = text.indexOf("?>", open + 2);
      if (close < 0) throw new XmlRefused("instruction");
      at = close + 2;
    } else if (text.startsWith("<![CDATA[", open)) {
      const close = text.indexOf("]]>", open + 9);
      if (close < 0 || stack.length === 1) throw new XmlRefused("cdata");
      keep();
      top.node.children.push(text.slice(open + 9, close));
      at = close + 3;
    } else if (text.startsWith("</", open)) {
      const close = text.indexOf(">", open + 2);
      if (close < 0) throw new XmlRefused("end tag");
      const raw = text.slice(open + 2, close).trim();
      if (stack.length === 1 || raw !== top.raw) throw new XmlRefused("unbalanced");
      stack.pop();
      at = close + 1;
    } else if (text.startsWith("<!", open)) {
      throw new XmlRefused("declaration");
    } else {
      // A start tag: its name, then attributes, then `>` or `/>`.
      TAG.lastIndex = open + 1;
      const raw = TAG.exec(text)?.[0];
      if (!raw || !NAME.test(raw)) throw new XmlRefused("start tag");
      // Its depth, self-closing or not, and its count, before anything of it is kept.
      if (stack.length > MAX_DOCX_XML_DEPTH) throw new XmlRefused("too deep");
      keep();
      let cursor = TAG.lastIndex;
      const rawAttrs: Array<[string, string]> = [];
      for (;;) {
        ATTR.lastIndex = cursor;
        const match = ATTR.exec(text);
        if (!match) break;
        if (rawAttrs.length >= MAX_DOCX_XML_ATTRIBUTES) throw new XmlRefused("too many attributes");
        rawAttrs.push([match[1]!, unescape(match[2] ?? match[3] ?? "")]);
        cursor = ATTR.lastIndex;
      }
      while (cursor < text.length && /\s/.test(text[cursor]!)) cursor += 1;
      const selfClosing = text.startsWith("/>", cursor);
      if (!selfClosing && text[cursor] !== ">") throw new XmlRefused("start tag end");
      at = cursor + (selfClosing ? 2 : 1);
      // Namespaces declared here hold for it and inside it.
      let scope = top.scope;
      for (const [name, value] of rawAttrs) {
        if (name === "xmlns" || name.startsWith("xmlns:")) {
          if (scope === top.scope) scope = new Map(scope);
          scope.set(name === "xmlns" ? "" : name.slice(6), value);
          // Copied for each element that declares one: never more than an element's attributes.
          if (scope.size > MAX_DOCX_XML_ATTRIBUTES) throw new XmlRefused("too many namespaces");
        }
      }
      const attrs: Record<string, string> = {};
      for (const [name, value] of rawAttrs)
        if (name !== "xmlns" && !name.startsWith("xmlns:"))
          attrs[canonical(name, scope, true)] = value;
      const node: XmlNode = { name: canonical(raw, scope, false), attrs, children: [] };
      if (stack.length === 1 && root.children.some((child) => typeof child !== "string"))
        throw new XmlRefused("two roots");
      top.node.children.push(node);
      if (!selfClosing) stack.push({ node, raw, scope });
    }
  }
  if (stack.length !== 1) throw new XmlRefused("unclosed");
  const element = root.children.find((child): child is XmlNode => typeof child !== "string");
  if (!element) throw new XmlRefused("no root");
  return element;
}

/** The child elements of `node`, all or those named `name`. */
export const elements = (node: XmlNode, name?: string): XmlNode[] =>
  node.children.filter(
    (child): child is XmlNode => typeof child !== "string" && (!name || child.name === name),
  );

/** The first child element named `name`. */
export const child = (node: XmlNode | undefined, name: string): XmlNode | undefined =>
  node?.children.find((each): each is XmlNode => typeof each !== "string" && each.name === name);

/** The bytes as text: UTF-8 (or UTF-16 with its mark), strictly; null when they aren't. */
export function xmlText(bytes: Uint8Array): string | null {
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xfe)
      return new TextDecoder("utf-16le", { fatal: true }).decode(bytes.subarray(2));
    if (bytes[0] === 0xfe && bytes[1] === 0xff)
      return new TextDecoder("utf-16be", { fatal: true }).decode(bytes.subarray(2));
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    // Its byte order mark, when it has one, is no part of the text.
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return null;
  }
}
