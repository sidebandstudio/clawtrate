// A theme file from this computer, on its way in: which reader reads it, which side each VS Code
// file is, and the draft the theme panel previews and installs. Nothing here touches the page,
// storage or the network; every color comes from the readers' checked output.

import { paletteFrom, type Mode } from "./colour.ts";
import { defaults } from "./theme-file.ts";
import { readOverrides, type ThemePalette, type TokenName } from "./theme-overrides.ts";
import {
  parseThemeText,
  readVscodeTheme,
  VSCODE_THEME_LINES,
  type CodeColors,
  type VscodeTheme,
} from "./vscode-theme.ts";

/** A file's code colors as the theme's five Code rows: each group is the row of its own name. */
export function codeRows(code: CodeColors): Partial<Record<TokenName, string>> {
  const rows: Partial<Record<TokenName, string>> = {};
  for (const group of ["comment", "keyword", "string", "literal", "name"] as const)
    if (code[group]) rows[`--code-${group}`] = code[group];
  return rows;
}

/** A side's palette with its file's code colors in its Code rows. */
function withCode(palette: ThemePalette, code: CodeColors): ThemePalette {
  const tokens = readOverrides({ ...palette.tokens, ...codeRows(code) });
  if (tokens === null) throw new Error("A code color isn't a color.");
  const { tokens: _old, ...roles } = palette;
  return tokens ? { ...roles, tokens } : roles;
}

/** What a file that is neither a Clawtrate nor a VS Code theme file says. */
export const NEITHER_LINE = "That isn't a Clawtrate or VS Code theme file.";

/** Keys at a file's top that only a VS Code color theme has. */
const VSCODE_KEYS = ["tokenColors", "semanticTokenColors", "semanticHighlighting"] as const;

/**
 * Which reader reads a file, decided before either reads it:
 * - `clawtrate`: strict JSON whose top says `"version": 1`, read as it always has been;
 * - `vscode`: JSON with comments and trailing commas allowed (`parseThemeText`), whose top has a key
 *   only a VS Code color theme has, or a `colors` object with a dotted VS Code color name such as
 *   `editor.background` (a Clawtrate file's colors are plain words);
 * - `neither`: everything else, text that isn't JSON included.
 */
export function fileKind(text: string): "clawtrate" | "vscode" | "neither" {
  try {
    const file: unknown = JSON.parse(text);
    if (file && typeof file === "object" && !Array.isArray(file))
      if ((file as Record<string, unknown>).version === 1) return "clawtrate";
  } catch {
    // Comments and trailing commas are VS Code's, not ours.
  }
  const parsed = parseThemeText(text);
  if (!parsed.ok || !(parsed.value instanceof Map)) return "neither";
  const top = parsed.value;
  if (VSCODE_KEYS.some((key) => top.has(key))) return "vscode";
  const colors = top.get("colors");
  return colors instanceof Map && [...colors.keys()].some((key) => key.includes("."))
    ? "vscode"
    : "neither";
}

/** One VS Code file, read. */
export type ReadFile = { file: string; theme: Extract<VscodeTheme, { ok: true }> };

/**
 * A VS Code file read, or the sentence for why not. The size and complexity limits come first, with
 * the reader's own sentence, as do keys that disagree; a file that is no VS Code theme says so; a
 * VS Code file the reader can't use says the reader's sentence.
 */
export function readFile(file: string, text: string): ReadFile | { file: string; line: string } {
  const parsed = parseThemeText(text);
  if (!parsed.ok && parsed.line !== VSCODE_THEME_LINES.notTheme) return { file, line: parsed.line };
  if (fileKind(text) !== "vscode") return { file, line: NEITHER_LINE };
  const theme = readVscodeTheme(text);
  return theme.ok ? { file, theme } : { file, line: theme.line };
}

/**
 * A file's side: the one it states, or else the one its background suggests (`sideByBackground`),
 * which the person is told about and can change.
 */
export const sideOf = (read: ReadFile): { side: Mode; stated: boolean } => ({
  side: read.theme.side,
  stated: !read.theme.suggested,
});

const other = (side: Mode): Mode => (side === "light" ? "dark" : "light");

/** The sides chosen for one file or two, or what is still to choose. */
export type Pairing =
  | { ok: true; files: Partial<Record<Mode, ReadFile>> }
  | { ok: false; ask: "side" | "same" };

/** Each file at its side: one at its own, two at different ones; anything else is asked. */
export function pair(files: readonly ReadFile[], sides: readonly (Mode | null)[]): Pairing {
  if (sides.some((side) => side === null)) return { ok: false, ask: "side" };
  if (files.length === 2 && sides[0] === sides[1]) return { ok: false, ask: "same" };
  return {
    ok: true,
    files: Object.fromEntries(files.map((read, at) => [sides[at]!, read])),
  };
}

/**
 * What an import opens the panel on: both sides, each with its file's code colors in its Code
 * rows, the side made from the other, and the name.
 */
export type ImportDraft = {
  name: string;
  palettes: Record<Mode, ThemePalette>;
  /** A side made from the other, as the side it was made from. */
  made: Partial<Record<Mode, Mode>>;
  /** The side shown first: the one a file gave, dark when both are. */
  side: Mode;
};

/**
 * A name without a closing "Light" or "Dark" that stands as its own word, so a pair's two names read
 * as one. At least one separator comes before it, so "Moonlight" and "Twilight" stay whole.
 */
const stem = (name: string) =>
  name.replace(/(?:[\s\-–—_]+\(?|\()(?:light|dark)\)?$/i, "").trim() || name;

/**
 * The draft for files paired to their sides. A side no file gives is made from the other as a
 * Clawtrate file with one side is: the other's accent on the app's own background for that side.
 */
export function importDraft(files: Partial<Record<Mode, ReadFile>>): ImportDraft {
  const given = (["dark", "light"] as const).filter((side) => files[side]);
  const first = given[0]!;
  const palettes = {} as Record<Mode, ThemePalette>;
  const made: ImportDraft["made"] = {};
  for (const side of given)
    palettes[side] = withCode(files[side]!.theme.palette, files[side]!.theme.code);
  if (given.length === 1) {
    const missing = other(first);
    palettes[missing] = paletteFrom(missing, {
      canvas: defaults(missing).canvas,
      accent: palettes[first].accent,
    });
    made[missing] = first;
  }
  const names = given.map((side) => files[side]!.theme.name);
  const name = names.length === 2 && names[0] !== names[1] ? stem(names[0]!) : names[0]!;
  return { name, palettes, made, side: first };
}
