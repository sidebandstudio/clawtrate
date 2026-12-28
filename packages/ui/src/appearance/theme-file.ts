// A theme as a file, and a saved theme as this device keeps it. Everything that comes from outside
// the app (a file a person picks, text they paste, storage read back at launch) passes through
// here. Only checked choices and colours in this code's own form reach the theme.
// The page's policy lets images load from `https:`, so a custom property holding `url(…)` would
// fetch from outside; nothing that isn't a plain colour ever reaches one.

import { hexOf, oklch, paletteFrom, type Mode, type Palette } from "./colour.ts";
import { readOverrides, type ThemePalette } from "./theme-overrides.ts";
import { themeSettings, type ThemeSettings } from "./theme-settings.ts";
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
export const defaults = (mode: Mode) =>
  THEMES.find((theme) => theme.id === DEFAULT_THEME_ID)![mode];

/** One appearance's palette from the roles a file gives: what it leaves out is worked out from
 * what it gives, as the editor does. */
export function paletteGiven(mode: Mode, found: Partial<Palette>): Palette {
  const base = defaults(mode);
  const { raised, muted, warning, error, ...seeds } = found;
  return {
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
}

type Read = { ok: true; palette: ThemePalette; extras: boolean } | { ok: false; line: string };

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
  const tokens = readOverrides(entries.tokens);
  if (tokens === null) return { ok: false, line: THEME_FILE_LINES.notTheme };
  known.add("tokens");
  const extras = Object.keys(entries).some((key) => !known.has(key));
  const palette = { ...paletteGiven(mode, found), ...(tokens ? { tokens } : {}) };
  return { ok: true, palette, extras };
}

export type ThemeFile =
  | ({
      ok: true;
      name: string;
      light: ThemePalette;
      dark: ThemePalette;
      extras: boolean;
    } & ThemeSettings)
  | { ok: false; line: string };

/**
 * A theme file's text, read as JSON alone: version 1, a name, light or dark, that appearance's
 * colours and, under `variants`, the other's. A file with one appearance gets the other made from
 * its accent on the app's own background. Scene and interface choices belong to both.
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
  // A file cannot refer to a picture on this device.
  const {
    wallpaper: _local,
    wallpaperMotion: _moving,
    wallpaperContrast: _contrast,
    ...settings
  } = themeSettings(parsed, "read");
  const known = new Set([
    "version",
    "name",
    "appearance",
    "colors",
    "variants",
    ...Object.keys(settings),
  ]);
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
    ...settings,
    extras,
  } as ThemeFile;
}

const fileColours = (palette: ThemePalette) => ({
  ...Object.fromEntries(FILE_COLOURS.map(([key, role]) => [key, palette[role]])),
  ...(palette.tokens ? { tokens: palette.tokens } : {}),
});

/** A theme as a file: its name, the appearance shown, and every colour of each appearance. */
export function themeFileText(theme: Theme, appearance: Mode): string {
  const other: Mode = appearance === "light" ? "dark" : "light";
  const {
    wallpaper: _local,
    wallpaperMotion: _moving,
    wallpaperContrast: _contrast,
    ...settings
  } = themeSettings(theme, "write");
  const file = {
    version: 1,
    name: theme.name,
    appearance,
    colors: fileColours(theme[appearance]),
    variants: { [other]: fileColours(theme[other]) },
    ...settings,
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
    ...themeSettings(theme, "write"),
    ...(theme.designed ? { designed: true as const } : {}),
  };
}

/** On this device only, read each override independently. The rest stays in
 * storage, never in a palette that can be painted or shared. */
function deviceOverrides(raw: unknown) {
  const tokens = readOverrides(raw);
  if (tokens !== null) return { tokens, unreadable: undefined };
  if (!isRecord(raw)) return { tokens: undefined, unreadable: raw };
  const known: NonNullable<ThemePalette["tokens"]> = {};
  const unreadable = Object.entries(raw).filter(([key, value]) => {
    const entry = readOverrides({ [key]: value });
    if (!entry) return true;
    Object.assign(known, entry);
    return false;
  });
  return {
    tokens: Object.keys(known).length ? known : undefined,
    unreadable: Object.fromEntries(unreadable),
  };
}

/** One appearance as kept: every colour present and in this code's own form, or nothing. */
function keptPalette(entries: unknown): ThemePalette | null {
  if (!isRecord(entries)) return null;
  const palette: Partial<Palette> = {};
  for (const [key, role] of FILE_COLOURS) {
    const value = Object.hasOwn(entries, key) ? entries[key] : undefined;
    if (typeof value !== "string" || !OWN_HEX.test(value)) return null;
    palette[role] = value;
  }
  const { tokens } = deviceOverrides(entries.tokens);
  return { ...(palette as Palette), ...(tokens ? { tokens } : {}) };
}

function records(raw: string | null): Record<string, unknown>[] {
  return listed(raw) ?? [];
}

/** The themes storage lists; null for a list that is missing or can't be read. */
export function listed(raw: string | null): Record<string, unknown>[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? "null");
  } catch {
    return null;
  }
  // Earlier builds could save more than the current limit. Never discard an accepted theme.
  return Array.isArray(parsed) ? parsed.filter(isRecord) : null;
}

/** The gallery can omit a damaged owner. A reference on disk still protects
 * its files, including settings held separately for that same saved id. Null while either
 * can't be read or the list is missing: nobody can say then which are in use (#6863). */
export function savedPictureIds(raw: string | null, backup: string | null) {
  const owners = listed(raw);
  if (!owners || (backup !== null && !listed(backup))) return null;
  const ids = new Set(owners.map((record) => record.id));
  const used = new Set<string>();
  for (const record of [
    ...owners,
    ...records(backup).filter((row) => typeof row.id === "string" && ids.has(row.id)),
  ]) {
    for (const id of [record.wallpaper, record.wallpaperMotion]) {
      if (typeof id === "string") used.add(id);
    }
  }
  return used;
}

/**
 * Older builds rewrite the entire list with just names and colours. Keep a copy of the settings
 * by id so they survive that rewrite. It can never add a theme or override a setting in the list.
 */
export function settingsBackup(themes: readonly Theme[]): string | null {
  const backup = [];
  for (const theme of themes) {
    const settings = themeSettings(theme, "write");
    if (Object.keys(settings).length) backup.push({ id: theme.id, ...settings });
  }
  return backup.length ? JSON.stringify(backup) : null;
}

/** Delete removes the old record. Keep only the unreadable overrides for Undo,
 * separate from the theme used for painting and exporting. */
export function deletedOverrides(raw: string | null, id: string) {
  const record = records(raw).find((entry) => entry.id === id);
  if (!record) return undefined;
  const kept: { id: string } & Partial<Record<Mode, { tokens: unknown }>> = { id };
  for (const side of ["dark", "light"] as const) {
    const palette = record[side];
    if (!isRecord(palette)) continue;
    const { unreadable } = deviceOverrides(palette.tokens);
    if (unreadable !== undefined) kept[side] = { tokens: unreadable };
  }
  return kept.dark || kept.light ? kept : undefined;
}

/** Only for this device. A newer build may know settings this one can't use or export. */
export function savedThemesText(
  themes: readonly Theme[],
  previous: string | null,
  maskRemoved = false,
  restored?: ReturnType<typeof deletedOverrides>,
): string | null {
  if (!themes.length) return null;
  const prior = new Map<string, Record<string, unknown>>();
  for (const record of records(previous)) {
    if (typeof record.id === "string" && !prior.has(record.id)) prior.set(record.id, record);
  }
  if (restored && !prior.has(restored.id)) prior.set(restored.id, restored);
  const saved = themes.map((theme) => {
    const current = savedRecord(theme);
    const old = prior.get(theme.id);
    if (!old) return current;
    // Only retain fields from storage, never from an import. The designer mark belongs to
    // this build, including its absence. A newer look can have additional choices.
    const { designed: _designed, ...other } = old;
    // Undo can remove artwork settings that were absent before a refinement.
    // A local null overrides an old backup until the next write finishes.
    // A field omitted by an older writer can still recover from that backup.
    const known = themeSettings(old, "read");
    for (const key of Object.keys(known)) {
      if (Object.hasOwn(current, key)) continue;
      if (maskRemoved) other[key] = null;
      else delete other[key];
    }
    if (known.look && !current.look && isRecord(old.look)) {
      const extra = { ...old.look };
      for (const key of Object.keys(known.look)) delete extra[key];
      if (Object.keys(extra).length) other.look = extra;
    }
    const merged = { ...other, ...current };
    for (const side of ["dark", "light"] as const) {
      const priorSide = old[side];
      if (!isRecord(priorSide)) continue;
      const { unreadable } = deviceOverrides(priorSide.tokens);
      if (unreadable === undefined) continue;
      // A deliberate new choice for a damaged key replaces just that key.
      const picked = current[side].tokens;
      if (!picked) Object.assign(merged[side], { tokens: unreadable });
      else if (isRecord(unreadable))
        Object.assign(merged[side], { tokens: { ...unreadable, ...picked } });
    }
    if (current.look && isRecord(old.look)) merged.look = { ...old.look, ...current.look };
    return merged;
  });
  try {
    return JSON.stringify(saved);
  } catch {
    // An unreadable extension (for example, too deeply nested) cannot prevent saving colours.
    return JSON.stringify(themes.map(savedRecord));
  }
}

/** A bad palette invalidates the record. An unknown setting never does. */
export function readSavedThemes(raw: string | null, backup: string | null = null): Theme[] {
  const fallback = new Map(records(backup).map((record) => [record.id, record]));
  const themes: Theme[] = [];
  const ids = new Set<string>();
  for (const record of records(raw)) {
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
      ...themeSettings(fallback.has(id) ? { ...fallback.get(id), ...record } : record, "read"),
      ...(record.designed === true ? { designed: true as const } : {}),
    });
  }
  return themes;
}
