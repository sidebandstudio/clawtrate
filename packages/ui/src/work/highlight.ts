// Colours for code in the reader's code view (#1370), by language. The grammars
// ship in the app (lowlight 3.3.0 over highlight.js 11, its 37 common
// languages); highlighting reads the text with each language's patterns and
// never runs or fetches anything. Its result is only the same text in coloured
// pieces: Copy and Download always use the text and bytes as they came.

import { MAX_HIGHLIGHT_NESTING } from "@clawtrate/core";
import { common, createLowlight } from "lowlight";

const lowlight = createLowlight(common);

/** The highlighter's tree, as far as it is read here: text, and spans with classes. */
export type Node =
  | { type: "text"; value: string }
  | { type: "element"; properties?: { className?: unknown }; children: Node[] }
  | { type: string; children?: Node[] };

/** Past this many characters the text is shown plain: colouring it would hold the window up. */
export const MAX_HIGHLIGHT_CHARS = 262_144;

/** A run of one line's text and the highlighter's classes for it ("hljs-keyword"). */
export type Piece = { text: string; classes: string[] };
export type Line = Piece[];

/** The lines of a text, as the code view numbers them: a last newline ends the last line. */
export function linesOf(text: string): string[] {
  return text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
}

const NONE: string[] = [];

/**
 * The text in lines of coloured pieces, from the tree `tree` gives for it. A loop with its own
 * stack walks the tree, so no nesting holds the window or runs out of stack; each span's list of
 * classes is built once, and only while it is within `MAX_HIGHLIGHT_NESTING`. Anything thrown
 * anywhere in this, by the highlighter or the walk, gives the plain lines.
 */
export function colourLines(text: string, tree: () => { children: Node[] }): Line[] {
  try {
    const lines: Line[] = [[]];
    type Level = { nodes: Node[]; next: number; classes: string[]; depth: number };
    const stack: Level[] = [{ nodes: tree().children, next: 0, classes: NONE, depth: 0 }];
    while (stack.length > 0) {
      const level = stack[stack.length - 1]!;
      if (level.next >= level.nodes.length) {
        stack.pop();
        continue;
      }
      const node = level.nodes[level.next++]!;
      if (node.type === "text" && "value" in node) {
        const parts = node.value.split("\n");
        for (let index = 0; index < parts.length; index += 1) {
          if (index > 0) lines.push([]);
          if (parts[index])
            lines[lines.length - 1]!.push({ text: parts[index]!, classes: level.classes });
        }
      } else if (node.type === "element" && Array.isArray(node.children)) {
        const own = "properties" in node ? node.properties?.className : undefined;
        const classes =
          level.depth < MAX_HIGHLIGHT_NESTING && Array.isArray(own) && own.length > 0
            ? [...level.classes, ...own.map(String)]
            : level.classes;
        stack.push({ nodes: node.children, next: 0, classes, depth: level.depth + 1 });
      }
    }
    // A last newline ends the last line, as `linesOf` counts.
    if (text.endsWith("\n") && lines.length > 1 && lines[lines.length - 1]!.length === 0)
      lines.pop();
    return lines;
  } catch {
    return plainLines(text);
  }
}

const plainLines = (text: string): Line[] =>
  linesOf(text).map((line) => [{ text: line, classes: [] }]);

/**
 * The text in lines of coloured pieces. Joined back, the pieces of each line are exactly that
 * line of `text`. Plain pieces, one per line, for no language, a language the app doesn't carry,
 * a text over `MAX_HIGHLIGHT_CHARS`, or anything thrown in colouring it.
 */
export function highlightLines(text: string, language: string | null): Line[] {
  if (!language || !lowlight.registered(language) || text.length > MAX_HIGHLIGHT_CHARS)
    return plainLines(text);
  return colourLines(
    text,
    () => lowlight.highlight(language, text) as unknown as { children: Node[] },
  );
}
