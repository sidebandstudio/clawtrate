// A theme as a file, and a saved theme as this device keeps it. Everything that comes from outside
// the app (a file a person picks, text they paste, storage read back at launch) passes through
// here, and comes out only as colours this code wrote: `#rrggbb`, never a string from the input.
// The page's policy lets images load from `https:`, so a custom property holding `url(…)` would
// fetch from outside; nothing that isn't a plain colour ever reaches one.

import { hexOf, oklch, paletteFrom, type Mode, type Palette } from "./colour.ts";
import { THEMES, DEFAULT_THEME_ID, type Theme } from "./themes.ts";

/** A theme file's colour names, each with the palette role it sets, in the order a file lists them. */
export const FILE_COLOURS = [
  ["background", "canvas"],
  ["sidebar", "sidebar"],
  ["accent", "accent"],
  ["messages", "message"],
  ["text", "text"],
  ["secondary", "second"],
  ["raised", "raised"],
  ["muted", "muted"],
  ["warning", "warning"],
  ["error", "error"],
] as const satisfies ReadonlyArray<readonly [string, keyof Palette]>;

/** The largest theme file read, in bytes. */
export const FILE_LIMIT = 256 * 1024;
/** An object in a theme file with more entries than this isn't a theme. */
const ENTRY_LIMIT = 256;
/** At most this many saved themes are read back. */
const SAVED_LIMIT = 200;
export const NAME_LIMIT = 48;

/** A saved theme's id: `custom-` and 16 hex digits. */
const SAVED_ID = /^custom-[0-9a-f]{16}$/;
/** A colour as this code writes it. */
const OWN_HEX = /^#[0-9a-f]{6}$/;

export const THEME_FILE_LINES = {
  notTheme: "That isn't a Clawtrate theme file.",
  tooLarge: "Choose a theme file smaller than 256 KB.",
  notColour: (key: string) => `${key} in this file isn't a color. Nothing was imported.`,
  imported: (name: string, extras: boolean) =>
    extras ? `Imported ${name}, using its colors only.` : `Imported ${name}.`,
};

const byte = (n: number) => Number.isInteger(n) && n >= 0 && n <= 255;

/**
 * One colour in a file: `#rgb`, `#rrggbb` or `#rrggbbaa`, `rgb(r g b)` or `rgb(r, g, b)` with
 * whole numbers, or `oklch(L C h)` with plain numbers; any alpha is dropped. Anything else is not a
 * colour: names, `var(…)`, `url(…)`, expressions. The result is `#rrggbb`, written here.
 */
export function colourOf(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text);
  if (hex) {
    let body = hex[1]!;
    if (body.length === 3) body = [...body].map((c) => c + c).join("");
    const n = Number.parseInt(body.slice(0, 6), 16);
    return hexOf({ r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 });
  }
  const rgb =
    /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*(?:[,/]\s*\d*\.?\d+%?\s*)?\)$/.exec(
      text,
    );
  if (rgb) {
    const [r, g, b] = rgb.slice(1, 4).map(Number) as [number, number, number];
    return byte(r) && byte(g) && byte(b) ? hexOf({ r, g, b }) : null;
  }
  const lch =
    /^oklch\(\s*(\d*\.?\d+)(%?)\s+(\d*\.?\d+)\s+(-?\d*\.?\d+)(?:deg)?\s*(?:\/\s*\d*\.?\d+%?\s*)?\)$/.exec(
      text,
    );
  if (lch) {
    const L = Number(lch[1]) / (lch[2] ? 100 : 1);
    const C = Number(lch[3]);
    const h = Number(lch[4]);
    if (![L, C, h].every(Number.isFinite) || L > 1 || C > 0.5) return null;
    return oklch(L, C, h);
  }
  return null;
}

/** A name with control and format characters removed, trimmed and cut to 48 characters. */
export function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return [
    ...raw
      .slice(0, 4096)
      .replace(/[\p{Cc}\p{Cf}]/gu, "")
      .trim(),
  ]
    .slice(0, NAME_LIMIT)
    .join("")
    .trim();
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The app's own colours for one appearance: what a file that leaves a colour out starts from. */
const defaults = (mode: Mode) => THEMES.find((theme) => theme.id === DEFAULT_THEME_ID)![mode];

type Read = { ok: true; palette: Palette; extras: boolean } | { ok: false; line: string };

/** One appearance's colours from a file: only the names a file writes, each a colour. */
function readColours(entries: unknown, mode: Mode): Read {
  if (!isRecord(entries) || Object.keys(entries).length > ENTRY_LIMIT)
    return { ok: false, line: THEME_FILE_LINES.notTheme };
  const found: Partial<Palette> = {};
  for (const [key, role] of FILE_COLOURS) {
    if (!Object.hasOwn(entries, key)) continue;
    const colour = colourOf(entries[key]);
    if (!colour) return { ok: false, line: THEME_FILE_LINES.notColour(key) };
    found[role] = colour;
  }
  if (!Object.keys(found).length) return { ok: false, line: THEME_FILE_LINES.notTheme };
  const known = new Set<string>(FILE_COLOURS.map(([key]) => key));
  const extras = Object.keys(entries).some((key) => !known.has(key));
  // What the file leaves out is worked out from what it gives, as the editor does.
  const base = defaults(mode);
  const { raised, muted, warning, error, ...seeds } = found;
  const palette = {
    ...paletteFrom(mode, {
      ...seeds,
      canvas: found.canvas ?? base.canvas,
      accent: found.accent ?? base.accent,
    }),
    ...(raised ? { raised } : {}),
    ...(muted ? { muted } : {}),
    ...(warning ? { warning } : {}),
    ...(error ? { error } : {}),
  };
  return { ok: true, palette, extras };
}

export type ThemeFile =
  | { ok: true; name: string; light: Palette; dark: Palette; extras: boolean }
  | { ok: false; line: string };

/**
 * A theme file's text, read as JSON alone: version 1, a name, light or dark, that appearance's
 * colours and, under `variants`, the other's. A file with one appearance gets the other made from
 * its accent on the app's own background. Anything else in the file is left out.
 */
export function readThemeFile(text: string): ThemeFile {
  if (new TextEncoder().encode(text).length > FILE_LIMIT)
    return { ok: false, line: THEME_FILE_LINES.tooLarge };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, line: THEME_FILE_LINES.notTheme };
  }
  if (!isRecord(parsed) || Object.keys(parsed).length > ENTRY_LIMIT || parsed.version !== 1)
    return { ok: false, line: THEME_FILE_LINES.notTheme };
  const first: Mode = parsed.appearance === "light" ? "light" : "dark";
  const other: Mode = first === "light" ? "dark" : "light";
  const main = readColours(parsed.colors, first);
  if (!main.ok) return main;
  let second: Read;
  const variants = parsed.variants;
  let extraVariants = false;
  if (Object.hasOwn(parsed, "variants")) {
    if (!isRecord(variants) || Object.keys(variants).length > ENTRY_LIMIT)
      return { ok: false, line: THEME_FILE_LINES.notTheme };
    extraVariants = Object.keys(variants).some((key) => key !== other);
  }
  if (isRecord(variants) && Object.hasOwn(variants, other)) {
    second = readColours(variants[other], other);
    if (!second.ok) return second;
  } else {
    const base = defaults(other);
    second = {
      ok: true,
      palette: paletteFrom(other, { canvas: base.canvas, accent: main.palette.accent }),
      extras: false,
    };
  }
  const known = new Set(["version", "name", "appearance", "colors", "variants"]);
  const extras =
    main.extras ||
    second.extras ||
    extraVariants ||
    Object.keys(parsed).some((key) => !known.has(key));
  return {
    ok: true,
    name: cleanName(parsed.name) || "Imported theme",
    [first]: main.palette,
    [other]: second.palette,
    extras,
  } as ThemeFile;
}

const fileColours = (palette: Palette) =>
  Object.fromEntries(FILE_COLOURS.map(([key, role]) => [key, palette[role]]));

/** A theme as a file: its name, the appearance shown, and every colour of each appearance. */
export function themeFileText(theme: Theme, appearance: Mode): string {
  const other: Mode = appearance === "light" ? "dark" : "light";
  const file = {
    version: 1,
    name: theme.name,
    appearance,
    colors: fileColours(theme[appearance]),
    variants: { [other]: fileColours(theme[other]) },
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The file's name for a theme: its name in plain letters, digits and hyphens. */
export function themeFileName(theme: Theme): string {
  const stem = theme.name
    .replace(/[^\p{L}\p{N}\- ]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase();
  return `${stem || "theme"}.json`;
}

/** A new saved theme's id. */
export function newThemeId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `custom-${[...bytes].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * A saved theme as this device keeps it: its id, its name, every colour of each appearance, and
 * whether the theme designer made it.
 */
export function savedRecord(theme: Theme) {
  return {
    id: theme.id,
    name: theme.name,
    light: fileColours(theme.light),
    dark: fileColours(theme.dark),
    ...(theme.designed ? { designed: true as const } : {}),
  };
}

/** One appearance as kept: every colour present and in this code's own form, or nothing. */
function keptPalette(entries: unknown): Palette | null {
  if (!isRecord(entries)) return null;
  const palette: Partial<Palette> = {};
  for (const [key, role] of FILE_COLOURS) {
    const value = Object.hasOwn(entries, key) ? entries[key] : undefined;
    if (typeof value !== "string" || !OWN_HEX.test(value)) return null;
    palette[role] = value;
  }
  return palette as Palette;
}

/**
 * The saved themes kept on this device. Storage is read as untrusted: a record that isn't exactly
 * what `savedRecord` writes is left out, and the rest still load.
 */
export function readSavedThemes(raw: string | null): Theme[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const themes: Theme[] = [];
  const ids = new Set<string>();
  for (const record of parsed.slice(0, SAVED_LIMIT)) {
    if (!isRecord(record)) continue;
    const { id, name } = record;
    if (typeof id !== "string" || !SAVED_ID.test(id) || ids.has(id)) continue;
    if (typeof name !== "string" || !name || cleanName(name) !== name) continue;
    const light = keptPalette(record.light);
    const dark = keptPalette(record.dark);
    if (!light || !dark) continue;
    ids.add(id);
    themes.push({
      id,
      name,
      light,
      dark,
      saved: true,
      ...(record.designed === true ? { designed: true as const } : {}),
    });
  }
  return themes;
}
