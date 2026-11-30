// Colours for code in the reader's code view (#1370), by language. The grammars
// ship in the app (lowlight 3.3.0 over highlight.js 11, its 37 common
// languages); highlighting reads the text with each language's patterns and
// never runs or fetches anything. Its result is only the same text in coloured
// pieces: Copy and Download always use the text and bytes as they came.

import { common, createLowlight } from "lowlight";

const lowlight = createLowlight(common);

/** The highlighter's tree, as far as it is read here: text, and spans with classes. */
type Node =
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

/**
 * The text in lines of coloured pieces. Joined back, the pieces of each line are exactly that
 * line of `text`. Plain pieces, one per line, for no language, a language the app doesn't carry,
 * or a text over `MAX_HIGHLIGHT_CHARS`.
 */
export function highlightLines(text: string, language: string | null): Line[] {
  const plain = () => linesOf(text).map((line) => [{ text: line, classes: [] }]);
  if (!language || !lowlight.registered(language) || text.length > MAX_HIGHLIGHT_CHARS)
    return plain();
  let tree: { children: Node[] };
  try {
    tree = lowlight.highlight(language, text) as unknown as { children: Node[] };
  } catch {
    return plain();
  }
  const lines: Line[] = [[]];
  const walk = (nodes: Node[], classes: string[]) => {
    for (const node of nodes) {
      if (node.type === "text" && "value" in node) {
        const parts = node.value.split("\n");
        parts.forEach((part, index) => {
          if (index > 0) lines.push([]);
          if (part) lines.at(-1)!.push({ text: part, classes });
        });
      } else if (node.type === "element" && node.children) {
        const own = "properties" in node ? node.properties?.className : undefined;
        walk(node.children, Array.isArray(own) ? [...classes, ...own.map(String)] : classes);
      }
    }
  };
  walk(tree.children, []);
  // A last newline ends the last line, as `linesOf` counts.
  if (text.endsWith("\n") && lines.length > 1 && lines.at(-1)!.length === 0) lines.pop();
  return lines;
}
