// Word comments belong to the main document. Only an internal comments part can
// supply their words. A dangling range never gets a made-up marker or highlight.
import { MAX_DOCX_BLOCKS, MAX_DOCX_CHARS } from "@clawtrate/core";
import type { Marks } from "./docx.ts";
import { child, elements, type XmlNode } from "./xml.ts";

export type Comment = { number: number; author: string; text: string };
export type CommentRef = { kind: "comment"; comment: Comment | null };
type Anchor = { from?: number; to?: number; marker?: CommentRef; ambiguous?: true };

/** Plain paragraphs only. A link contributes its words. No fields, objects or addresses. */
function wordsOf(entry: XmlNode): string | null {
  const words: string[] = [];
  for (const paragraph of elements(entry)) {
    if (paragraph.name !== "w:p") return null;
    for (const piece of elements(paragraph)) {
      const runs = piece.name === "w:hyperlink" ? elements(piece) : [piece];
      for (const run of runs) {
        if (run.name === "w:pPr" || run.name === "w:proofErr") continue;
        if (run.name !== "w:r") return null;
        if (child(child(run, "w:rPr"), "w:vanish")) continue;
        for (const part of elements(run)) {
          switch (part.name) {
            case "w:rPr":
            case "w:annotationRef":
              break;
            case "w:t":
              for (const text of part.children) if (typeof text === "string") words.push(text);
              break;
            case "w:tab":
              words.push("\t");
              break;
            case "w:br":
            case "w:cr":
              words.push("\n");
              break;
            default:
              return null;
          }
        }
      }
    }
    words.push("\n");
  }
  return words.join("").trim() || null;
}

export class Comments {
  private anchors = new Map<string, Anchor>();
  private order: string[] = [];
  private runs: Marks[] = [];
  private ended = false;
  split = false;
  omitted = false;
  count = 0;

  /** Preserve the text boundaries at which a range starts and ends. */
  track(marks: Marks) {
    if (!this.ended) this.runs.push(marks);
    this.split = false;
  }

  private anchor(node: XmlNode): Anchor | null {
    const id = node.attrs["w:id"];
    if (this.ended || !id || !/^-?\d{1,12}$/.test(id)) {
      this.omitted = true;
      return null;
    }
    const known = this.anchors.get(id);
    if (known) return known;
    if (this.anchors.size >= MAX_DOCX_BLOCKS) {
      this.omitted = true;
      return null;
    }
    const anchor: Anchor = {};
    this.anchors.set(id, anchor);
    return anchor;
  }

  boundary(node: XmlNode) {
    const anchor = this.anchor(node);
    if (!anchor) return;
    this.split = true;
    const side = node.name === "w:commentRangeStart" ? "from" : "to";
    if (anchor[side] !== undefined) anchor.ambiguous = true;
    anchor[side] = this.runs.length;
  }

  reference(node: XmlNode): CommentRef | null {
    const anchor = this.anchor(node);
    if (!anchor) return null;
    if (anchor.marker) {
      anchor.ambiguous = true;
      return null;
    }
    this.order.push(node.attrs["w:id"]!);
    anchor.marker = { kind: "comment", comment: null };
    return anchor.marker;
  }

  finish() {
    this.ended = true;
    if (this.order.length !== this.anchors.size) this.omitted = true;
    if (!this.order.length) this.runs = [];
  }

  get wanted() {
    return this.order.length > 0;
  }

  /** After the document and its notes get first use of the block and character budgets.
   * Count overlapping ranges by their ends, so each run is marked at most once. */
  resolve(root: XmlNode | null, used: { blocks: number; chars: number }) {
    if (root?.name !== "w:comments") {
      this.omitted = true;
      return;
    }
    const byId = new Map<string, XmlNode | null>();
    for (const entry of elements(root, "w:comment")) {
      const id = entry.attrs["w:id"] ?? "";
      if (!this.anchors.has(id)) {
        this.omitted = true;
        continue;
      }
      byId.set(id, byId.has(id) ? null : entry);
    }
    const ends = new Int32Array(this.runs.length + 1);
    let room = MAX_DOCX_CHARS - used.chars;
    for (const id of this.order) {
      const { from, to, marker, ambiguous } = this.anchors.get(id)!;
      const entry = byId.get(id);
      const text = entry && wordsOf(entry);
      const author = entry?.attrs["w:author"]?.trim() ?? "";
      if (
        !text ||
        !marker ||
        ambiguous ||
        text.length + author.length > room ||
        this.count + used.blocks >= MAX_DOCX_BLOCKS ||
        ((from !== undefined || to !== undefined) &&
          (from === undefined || to === undefined || to < from))
      ) {
        this.omitted = true;
        continue;
      }
      room -= text.length + author.length;
      marker.comment = { number: ++this.count, text, author };
      if (from !== undefined && to !== undefined) {
        ends[from]!++;
        ends[to]!--;
      }
    }
    let open = 0;
    for (const [index, marks] of this.runs.entries()) {
      open += ends[index]!;
      if (open > 0) marks.highlight = true;
    }
  }
}
