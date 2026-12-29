import { MAX_DRAWN_PAGE_BYTES, MAX_MARKDOWN_NESTING } from "@clawtrate/core";
import type { Root, RootContent, PhrasingContent } from "mdast";

export type ReplyPage = {
  kind: "html" | "svg";
  first: boolean;
  refusal: string | null;
};

const PAGE = /^(html?|svg)$/i;

/** What holds blocks; raw HTML anywhere else stands among a line's words. */
const HOLDS_BLOCKS = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

// A small set of inline text decorations, with no attributes. Build the elements
// from paired tokens in a single paragraph. Raw markup is never sent to the DOM.
const INLINE = /^<(\/?)(mark|kbd|sup|sub|strong|em|b|i|u|s|del)>$/i;

function decorations(children: PhrasingContent[]): PhrasingContent[] {
  if (!children.some((child) => child.type === "html")) return children;
  const out: PhrasingContent[] = [];
  const stack: { tag: string; at: number }[] = [];
  for (const child of children) {
    const tag = child.type === "html" ? INLINE.exec(child.value) : null;
    if (!tag) {
      out.push(child);
      continue;
    }
    const name = tag[2]!.toLowerCase();
    if (!tag[1]) {
      if (stack.length >= MAX_MARKDOWN_NESTING) return children;
      stack.push({ tag: name, at: out.length });
    } else if (stack.at(-1)?.tag === name) {
      const { at } = stack.pop()!;
      out.push({ type: "emphasis", data: { hName: name }, children: out.splice(at) });
    }
  }
  return out;
}

/** Keep an unfenced HTML block as code. The host Markdown tree never contains live HTML.
 * CommonMark splits a complete raw document on blank lines, so keep that case together. */
export function replyMarkup() {
  return (tree: Root, file: { value: string | Uint8Array }) => {
    const source = String(file.value);
    const whole = /^\s*(?:<!doctype\s+html\s*>\s*)?<(html|svg)\b/i.exec(source);
    if (
      whole &&
      /<\/(html|svg)>\s*$/i.exec(source)?.[1]?.toLowerCase() === whole[1]!.toLowerCase()
    ) {
      tree.children = [{ type: "code", lang: whole[1]!.toLowerCase(), value: source }];
      return;
    }
    const visit = (parent: Root | RootContent) => {
      if (!("children" in parent)) return;
      const block = HOLDS_BLOCKS.has(parent.type);
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i]!;
        if (node.type === "html") {
          if (/^<br\s*\/?>$/i.test(node.value)) parent.children[i] = { type: "break" };
          else if (block && !/^<!--[^]*?-->\s*$/.test(node.value))
            parent.children[i] = { type: "code", lang: "html", value: node.value };
        } else if (node.type === "code" && PAGE.test(node.lang ?? "") && node.position) {
          // A cut-off fence still parses as code. Do not present it as a finished visual.
          const { start, end } = node.position;
          const raw = source.slice(start.offset, end.offset);
          const opening = /^(`{3,}|~{3,})/.exec(raw)?.[1];
          if (opening) {
            // A quote or list can prefix a closing marker. Check the parser excluded
            // that line from the body too, since an indented marker is part of the code.
            const last = raw.slice(Math.max(raw.lastIndexOf("\n"), raw.lastIndexOf("\r")) + 1);
            const bodyLines = node.value ? 1 + (node.value.match(/\r\n?|\n/g)?.length ?? 0) : 0;
            if (!last.trimEnd().endsWith(opening) || end.line - start.line <= bodyLines)
              node.meta = "unfinished";
          }
        } else visit(node);
      }
      switch (parent.type) {
        case "paragraph":
        case "heading":
        case "tableCell":
        case "link":
        case "strong":
        case "emphasis":
        case "delete":
          parent.children = decorations(parent.children);
      }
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
