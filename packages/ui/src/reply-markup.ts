import { MAX_DRAWN_PAGE_BYTES } from "@clawtrate/core";
import { readReplyTags } from "@clawtrate/engine/reply-tags";
import type { Root, RootContent } from "mdast";

export type ReplyPage = {
  kind: "html" | "svg";
  first: boolean;
  refusal: string | null;
};

const PAGE = /^(html?|svg)$/i;

/** What holds blocks; raw HTML anywhere else stands among a line's words. */
const HOLDS_BLOCKS = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

/** Read a reply's tags as the chat shows them, and mark a page's block that was cut off. The host
 * Markdown tree never contains live HTML. */
export function replyMarkup() {
  return (tree: Root, file: { value: string | Uint8Array }) => {
    const source = String(file.value);
    readReplyTags(tree, source);
    const visit = (node: Root | RootContent): void => {
      if ("children" in node) {
        for (const child of node.children) visit(child);
        return;
      }
      if (node.type !== "code" || !PAGE.test(node.lang ?? "") || !node.position) return;
      // A cut-off fence still parses as code. Do not present it as a finished visual.
      const { start, end } = node.position;
      const raw = source.slice(start.offset, end.offset);
      const opening = /^(`{3,}|~{3,})/.exec(raw)?.[1];
      if (!opening) return;
      // A quote or list can prefix a closing marker. Check the parser excluded
      // that line from the body too, since an indented marker is part of the code.
      const last = raw.slice(Math.max(raw.lastIndexOf("\n"), raw.lastIndexOf("\r")) + 1);
      const bodyLines = node.value ? 1 + (node.value.match(/\r\n?|\n/g)?.length ?? 0) : 0;
      if (!last.trimEnd().endsWith(opening) || end.line - start.line <= bodyLines)
        node.meta = "unfinished";
    };
    visit(tree);
  };
}

/**
 * A person's own message keeps the tags they typed as words (#5887): one in a line is text in it,
 * and a block of them stands line by line, in plain text rather than as a block of code.
 */
export function typedMarkup() {
  return (tree: Root) => {
    const visit = (parent: Root | RootContent) => {
      if (!("children" in parent)) return;
      const block = HOLDS_BLOCKS.has(parent.type);
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i]!;
        if (node.type !== "html") visit(node);
        else if (!block) parent.children[i] = { type: "text", value: node.value };
        else
          parent.children[i] = {
            type: "code",
            value: node.value,
            data: { hName: "span", hChildren: [{ type: "text", value: node.value }] },
          };
      }
    };
    visit(tree);
  };
}

/** Plain fences are examples. The extra word "preview" asks to show the result first. */
export function replyPageOf(language: string, text: string, meta?: string): ReplyPage | undefined {
  if (!PAGE.test(language)) return undefined;
  const tooLarge =
    text.length > MAX_DRAWN_PAGE_BYTES ||
    new TextEncoder().encode(text).byteLength > MAX_DRAWN_PAGE_BYTES;
  const refusal =
    meta === "unfinished"
      ? "This block ends before the closing fence."
      : tooLarge
        ? "This preview is larger than 256 KB."
        : !text.trim()
          ? "There’s nothing to preview."
          : null;
  return {
    kind: language.toLowerCase() === "svg" ? "svg" : "html",
    first: refusal === null && meta?.trim().toLowerCase() === "preview",
    refusal,
  };
}
