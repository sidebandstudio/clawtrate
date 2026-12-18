// The color literals the ui's stylesheets write: each `#hex`, color function and named color in a
// declaration's value, with the property it is written in. Comments, quoted strings and `url()`s
// are left out: a semicolon or a color word inside one is neither a declaration's end nor a paint.
// Read for the allowlist (colour-literals-allowed.ts) and its test.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { NAMED_COLORS } from "../src/appearance/inspect/record.ts";

/** Where a literal is written: an alpha mask, a shadow, or a color something is painted with. */
export type LiteralKind = "mask" | "shadow" | "paint";

/** CSS's named colors, but `transparent` and `currentColor`, which paint nothing of their own. */
const NAMED = [...NAMED_COLORS];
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

/** `text` with every character but line ends made a space, so places in it stay where they were. */
const blank = (text: string) => text.replace(/[^\n]/g, " ");

/** Each literal of `css`, lower-cased, with the property it is written in. */
export function literalsOf(css: string): { property: string; literal: string }[] {
  // Comments, strings (escapes read) and unquoted `url()`s, in one pass so a quote inside a
  // comment or a comment marker inside a string is taken as what it is.
  const text = css.replace(
    /\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|(?<![\w-])url\(\s*[^\s"')][^)]*\)/gi,
    blank,
  );
  const found: { property: string; literal: string }[] = [];
  for (const [, property, value] of text.matchAll(DECLARATION)) {
    for (const [literal] of value!.matchAll(LITERAL))
      found.push({ property: property!, literal: literal.toLowerCase() });
  }
  return found;
}

/** A stylesheet's key in the counts: its path from the root with forward slashes, on any system. */
export const stylesheetKey = (fromRoot: string) => fromRoot.replaceAll("\\", "/");

/** Every stylesheet under `root`, by its path from `root`, as the system writes it. */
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
      const kinds = (counts[stylesheetKey(file)] ??= {});
      const literals = (kinds[kindOf(property)] ??= {});
      literals[literal] = (literals[literal] ?? 0) + 1;
    }
  }
  return counts;
}
