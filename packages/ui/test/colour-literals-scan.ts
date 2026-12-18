// The color literals the ui's stylesheets write: each `#hex`, color function and named color in a
// declaration's value, comments left out, with the property it is written in. Read for the
// allowlist (colour-literals-allowed.ts) and its test.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** Where a literal is written: an alpha mask, a shadow, or a color something is painted with. */
export type LiteralKind = "mask" | "shadow" | "paint";

const NAMED = [
  "white",
  "black",
  "red",
  "blue",
  "green",
  "gray",
  "grey",
  "silver",
  "yellow",
  "orange",
  "purple",
  "navy",
  "teal",
  "maroon",
  "olive",
  "lime",
  "aqua",
  "fuchsia",
  "pink",
  "brown",
];
const LITERAL = new RegExp(
  [
    "#[0-9a-fA-F]{3,8}(?![\\w-])",
    "(?<![\\w-])(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\\([^()]*(?:\\([^()]*\\)[^()]*)*\\)",
    `(?<![\\w-])(?:${NAMED.join("|")})(?![\\w-])`,
  ].join("|"),
  "gi",
);
const DECLARATION = /([\w-]+)\s*:\s*([^;{}]+)(?=[;}])/g;

export const kindOf = (property: string): LiteralKind =>
  /mask/.test(property) ? "mask" : /shadow/.test(property) ? "shadow" : "paint";

/** Each literal of `css`, lower-cased, with the property it is written in. */
export function literalsOf(css: string): { property: string; literal: string }[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  const found: { property: string; literal: string }[] = [];
  for (const [, property, value] of text.matchAll(DECLARATION)) {
    for (const [literal] of value!.matchAll(LITERAL))
      found.push({ property: property!, literal: literal.toLowerCase() });
  }
  return found;
}

/** Every stylesheet under `root`, by its path from `root`. */
function stylesheets(root: string, at = root): string[] {
  return readdirSync(at)
    .sort()
    .flatMap((entry) => {
      const path = join(at, entry);
      if (statSync(path).isDirectory()) return stylesheets(root, path);
      return entry.endsWith(".css") ? [relative(root, path)] : [];
    });
}

/** By stylesheet and kind, how many times each literal is written. */
export type LiteralCounts = Record<string, Partial<Record<LiteralKind, Record<string, number>>>>;

export function literalCounts(root: string): LiteralCounts {
  const counts: LiteralCounts = {};
  for (const file of stylesheets(root)) {
    for (const { property, literal } of literalsOf(readFileSync(join(root, file), "utf8"))) {
      const kinds = (counts[file] ??= {});
      const literals = (kinds[kindOf(property)] ??= {});
      literals[literal] = (literals[literal] ?? 0) + 1;
    }
  }
  return counts;
}
