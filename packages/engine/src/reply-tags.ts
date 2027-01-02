// The tags in a bot's reply, read in one place for the chat, its Copy, Search and quotes: a tag
// among a line's words is one of them, and none is ever HTML.
import { MAX_MARKDOWN_NESTING } from "@clawtrate/core";
import type { Code, Nodes, Paragraph, Parents, PhrasingContent, Root, RootContent } from "mdast";
import { replyDocument } from "./reply-markup.ts";

/** What holds blocks; raw HTML anywhere else stands among a line's words. */
const HOLDS_BLOCKS = new Set<Nodes["type"]>([
  "root",
  "blockquote",
  "listItem",
  "footnoteDefinition",
]);
const BREAK = /^<br\s*\/?>$/i;

/** Whether a block of raw HTML is finished comments alone, with no words after or between them. */
function onlyComments(value: string): boolean {
  let rest = value.trim();
  while (rest.startsWith("<!--")) {
    const end = rest.indexOf("-->", 2);
    if (end < 0) return false;
    rest = rest.slice(end + 3).trimStart();
  }
  return rest === "";
}

// A small set of inline text decorations, with no attributes.
const INLINE = /^<(\/?)(mark|kbd|sup|sub|strong|em|b|i|u|s|del)>$/i;

const TAG = { dataReplyTag: "" };
const shownTag = (value: string): PhrasingContent => {
  const data: { hName: string; hProperties: typeof TAG } = { hName: "span", hProperties: TAG };
  return { type: "emphasis", data, children: [{ type: "text", value }] };
};
const shownBlock = (lang: string, value: string): Code => {
  const data: { hProperties: typeof TAG } = { hProperties: TAG };
  return { type: "code", lang, value, data };
};

/** A line's parts with every tag in it as text, and a pair of plain decorations as what it does. */
function inLine(children: PhrasingContent[]): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  const open: { name: string; at: number }[] = [];
  for (const child of children) {
    if (child.type !== "html") {
      out.push(child);
      continue;
    }
    if (BREAK.test(child.value)) {
      out.push({ type: "break" });
      continue;
    }
    const tag = INLINE.exec(child.value);
    const name = tag?.[2]!.toLowerCase();
    if (name !== undefined && tag![1] && open.at(-1)?.name === name) {
      const { at } = open.pop()!;
      const data: { hName: string } = { hName: name };
      const [, ...inside] = out.splice(at);
      out.push({ type: "emphasis", data, children: inside });
      continue;
    }
    // Text until its other half comes, if it does.
    if (name !== undefined && !tag![1] && open.length < MAX_MARKDOWN_NESTING)
      open.push({ name, at: out.length });
    out.push(shownTag(child.value));
  }
  return out;
}

/** A `<br>` in a line of `tree` as the line break it is, where every other tag stays undrawn. */
export function breakTags(tree: Root): void {
  const parents: Parents[] = [tree];
  while (parents.length > 0) {
    const parent = parents.pop()!;
    const children: Nodes[] = parent.children;
    for (const [at, child] of children.entries()) {
      if ("children" in child) parents.push(child);
      else if (child.type === "html" && !HOLDS_BLOCKS.has(parent.type) && BREAK.test(child.value))
        children[at] = { type: "break" };
    }
  }
}

/**
 * Reads the raw HTML in a bot's reply, `source` parsed as `tree`, as the chat shows it: a tag or a
 * comment in a line as text, a block of tags as code, and a comment on lines of its own not at all
 * (it stays `html`, which nothing draws). CommonMark splits a complete raw document on blank lines,
 * so that case is kept together. What it shows that an app from before leaves out of a quote's count
 * carries `data-reply-tag` once drawn.
 */
export function readReplyTags(tree: Root, source: string): void {
  const whole = replyDocument(source);
  if (whole) {
    tree.children = [shownBlock(whole, source)];
    return;
  }
  const parents: Parents[] = [tree];
  while (parents.length > 0) {
    const parent = parents.pop()!;
    const children: Nodes[] = parent.children;
    for (const child of children) if ("children" in child) parents.push(child);
    if (!children.some((child) => child.type === "html")) continue;
    if (!HOLDS_BLOCKS.has(parent.type)) {
      const line = parent as Paragraph;
      line.children = inLine(line.children);
      continue;
    }
    const holder = parent as Root;
    holder.children = holder.children.map((child): RootContent =>
      child.type !== "html" || onlyComments(child.value)
        ? child
        : BREAK.test(child.value)
          ? { type: "break" }
          : shownBlock("html", child.value),
    );
  }
}
