import { contrastOf, luminanceOf, mix, readableOn, type Mode, type Palette } from "./colour.ts";
import { themeTokens, type Bubbles } from "./paint.ts";
import { CODE_BORROWS, paintToken, type PaintToken } from "./paint-tokens.ts";

export type TokenName = PaintToken["token"];
/** Each filled control or message and the text drawn over it. */
export const FILL_LABELS = [
  ["--bubble-user", "--bubble-user-text"],
  ["--bg-inverse", "--text-inverse"],
  ["--accent", "--accent-on"],
] as const;

type Overrides = Partial<Record<TokenName, string>>;
export type ThemePalette = Palette & { tokens?: Overrides };

/** Absence and an empty set both mean no overrides. A single bad entry refuses the set. */
export function readOverrides(value: unknown): Overrides | undefined | null {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const tokens: Overrides = {};
  for (const [key, color] of Object.entries(value)) {
    const row = paintToken(key);
    if (!row || typeof color !== "string" || !/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(color))
      return null;
    tokens[row.token] = color.toLowerCase();
  }
  return Object.keys(tokens).length ? tokens : undefined;
}

export const opacity = (color: string) =>
  color.length === 9 ? parseInt(color.slice(7), 16) / 255 : 1;
export const withOpacity = (color: string, alpha: number) =>
  color.slice(0, 7) +
  Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0");

/** A solid token must stay solid, even when a file supplies a translucent color. */
export const over = (color: string, surface: string) =>
  color.length === 9 ? mix(surface, color.slice(0, 7), opacity(color)) : color;

/** Tints keep their hue. Limit their opacity where text would lose its contrast. */
export function safeTint(color: string, accepts: (paint: string) => boolean) {
  if (accepts(color)) return color;
  let low = 0;
  let high = Math.round(opacity(color) * 255);
  while (high - low > 1) {
    const at = Math.floor((low + high) / 2);
    if (accepts(withOpacity(color, at / 255))) low = at;
    else high = at;
  }
  return withOpacity(color, low / 255);
}

/** Move an edited surface toward the paper until the existing ink reads on it.
 * A surface with no dependents must never recolor text elsewhere in the app. */
function safeSurface(color: string, paper: string, accepts: (value: string) => boolean) {
  if (accepts(color)) return color;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 10; step++) {
    const at = (low + high) / 2;
    if (accepts(mix(color, paper, at))) high = at;
    else low = at;
  }
  return mix(color, paper, high);
}

const floors = {
  "--text": 6.3,
  "--text-muted": 5.15,
  "--text-faint": 4.62,
  "--accent": 4.66,
  "--accent-strong": 4.66,
  "--warn": 4.6,
  "--danger": 4.6,
} as const;

const tints = [
  "--bg-code",
  "--bg-hover",
  "--bg-selected",
  "--accent-soft",
  "--warn-soft",
  "--danger-soft",
  "--diff-add",
  "--diff-del",
] as const;
const inks = Object.keys(floors);

export function themeColors(
  palette: ThemePalette,
  mode: Mode,
  bubbles: Bubbles,
  flattened?: Map<string, TokenName>,
): Record<string, string> {
  const picks = palette.tokens;
  if (!picks) return themeTokens(palette, mode, bubbles);
  // Record the fill at the point of use so the editor can name it without
  // keeping a second list of which colors are flattened over which rows.
  function flatten(key: string, color: string, base: string, fill: TokenName = "--bg") {
    flattened?.set(key, fill);
    return over(color, base);
  }
  const background = picks["--bg"] ? over(picks["--bg"], palette.canvas) : palette.canvas;
  const role = (key: TokenName, fallback: string) =>
    picks[key] ? flatten(key, picks[key], background) : fallback;
  const roles = {
    ...palette,
    canvas: background,
    text: role("--text", palette.text),
    muted: role("--text-muted", palette.muted),
    accent: role("--accent", palette.accent),
    warning: role("--warn", palette.warning),
    error: role("--danger", palette.error),
    message: bubbles === "accent" ? role("--bubble-user", palette.message) : palette.message,
  };
  const dark = mode === "dark";
  const paper = dark ? "#050507" : "#ffffff";
  // Keep existing tints, including a softer choice of the same color. A new
  // tint is limited separately once the surfaces it can cover are final.
  function retainedTint(colors: Record<string, string>, key: (typeof tints)[number]) {
    const base = colors[key]!;
    const chosen = picks?.[key];
    if (!chosen) return base;
    return chosen.slice(0, 7) === base.slice(0, 7) && opacity(chosen) <= opacity(base)
      ? chosen
      : undefined;
  }
  // The bare surface has extra contrast headroom. Text on one composited
  // layer still needs 4.5:1, without moving the ink or that layer.
  function throughTints(colors: Record<string, string>, surface: string) {
    return tints.every((key) => {
      const tint = retainedTint(colors, key);
      if (!tint) return true;
      const fill = over(tint, surface);
      return inks.every((ink) => contrastOf(colors[ink]!, fill) >= 4.5);
    });
  }
  let result = themeTokens(roles, mode, bubbles);
  // Background supplies the other paints. A constrained background must
  // still go through the painter so its dependents use the same canvas.
  if (picks["--bg"] && !throughTints(result, result["--bg"]!)) {
    const withCanvas = (canvas: string) => themeTokens({ ...roles, canvas }, mode, bubbles);
    result = withCanvas(
      safeSurface(result["--bg"]!, dark ? "#000000" : paper, (color) =>
        throughTints(withCanvas(color), color),
      ),
    );
  }
  const canvas = result["--bg"]!;
  const surfaces = ["--bg", "--bg-pane", "--bg-rail", "--bg-raised", "--bg-bubble", "--bg-inset"];
  const hardest = [
    ...surfaces.map((key) => result[key]!),
    mix(canvas, dark ? "#ffffff" : "#08090b", dark ? 0.092 : 0.085),
  ].sort((a, b) => (dark ? -1 : 1) * (luminanceOf(a) - luminanceOf(b)))[0]!;
  for (const key of ["--text-faint", "--accent-strong", "--accent-line"] as const) {
    if (picks[key])
      result[key] = readableOn(
        over(picks[key], hardest),
        hardest,
        key === "--text-faint" ? 4.62 : 4.66,
      );
  }
  const readable = (surface: string) =>
    Object.entries(floors).every(([key, min]) => contrastOf(result[key]!, surface) >= min);
  const inBand = (surface: string, max = 0.105, min = 0.63) =>
    dark ? luminanceOf(surface) <= max : luminanceOf(surface) >= min;
  for (const [key, max, min] of [
    ["--bg-rail", 0.06, 0.73],
    ["--bg-pane", 0.06, 0.73],
    ["--bg-raised", 0.083, 0.68],
    ["--bg-bubble", 0.084, 0.67],
    ["--bg-inset", 0.082, 0.68],
  ] as const) {
    if (picks[key])
      result[key] = safeSurface(
        flatten(key, picks[key], canvas),
        paper,
        (color) => inBand(color, max, min) && readable(color) && throughTints(result, color),
      );
  }
  // Only light buttons take the final Cards and menus color. Check their label
  // against each fill, without including buttons in any other ink's limits.
  const text = result["--text"]!;
  if (!dark && (picks["--bg-raised"] || picks["--bg"])) {
    result["--button-fill"] = result["--bg-raised"]!;
    result["--button-fill-hover"] = mix(result["--bg-raised"]!, text, 0.08);
  }
  for (const key of ["--button-fill", "--button-fill-hover"] as const) {
    const fill = picks[key] ? flatten(key, picks[key], canvas) : result[key]!;
    if (
      picks[key] ||
      picks["--bg"] ||
      (picks["--text"] && (dark || key === "--button-fill-hover")) ||
      (!dark && picks["--bg-raised"])
    ) {
      result[key] = safeSurface(
        fill,
        paper,
        (color) => inBand(color) && contrastOf(color, text) >= 6.35,
      );
    }
  }
  // Where a file customizes both a tint and a button fill, keep the tint
  // safe on that fill too. It must never change the general text colors.
  const underTint = [...surfaces];
  for (const key of ["--button-fill", "--button-fill-hover"] as const) {
    if (picks[key]) underTint.push(key);
  }
  for (const key of tints) {
    const tint = picks[key];
    if (!tint) continue;
    result[key] =
      retainedTint(result, key) ??
      safeTint(tint, (color) =>
        underTint.every((name) => {
          const composite = over(color, result[name]!);
          return inBand(composite) && readable(composite);
        }),
      );
  }
  for (const key of [
    "--bg-scrim",
    "--border",
    "--border-strong",
    "--button-line",
    "--warn-line",
    "--danger-line",
  ] as const) {
    if (picks[key]) result[key] = picks[key];
  }
  for (const key of Object.keys(result)) {
    if (!key.startsWith("--chart-")) continue;
    const color = picks[key as TokenName];
    if (color || picks["--bg-bubble"]) {
      const mark = color ? readableOn(flatten(key, color, canvas), canvas, 3) : result[key]!;
      result[key] = readableOn(mark, result["--bg-bubble"]!, 3);
    }
  }
  for (const [key, color] of Object.entries(picks)) {
    if (color === undefined) continue;
    // Replace only the last shadow's color. Keep the geometry and any inset rim.
    if (key.startsWith("--shadow-")) result[key] = result[key]!.replace(/#[0-9a-f]+$/, color);
  }
  for (const [fill, label] of FILL_LABELS) {
    if (
      picks[fill] &&
      (fill === "--bg-inverse" || (fill === "--bubble-user" && bubbles === "neutral"))
    ) {
      const chosen = flatten(fill, picks[fill], canvas);
      result[fill] = picks[label] ? chosen : readableOn(chosen, result[label]!, 4.5);
    }
    if (picks[label]) {
      const bg = result[fill]!;
      result[label] = readableOn(flatten(label, picks[label], bg, fill), bg, 4.5);
    }
  }
  // Code is drawn on Chat and side panel (a reply's code) and on Bot messages (a file's code). A
  // theme's own code color is made readable on both at the floor of the color it stands in for;
  // one that can't be keeps the borrowed color, as does every code color a theme doesn't set.
  const backs = [result["--bg-pane"]!, result["--bg-bubble"]!];
  const back = backs.toSorted((a, b) => (dark ? -1 : 1) * (luminanceOf(a) - luminanceOf(b)))[0]!;
  for (const [key, borrowed] of Object.entries(CODE_BORROWS)) {
    const floor = floors[borrowed as keyof typeof floors];
    const own =
      picks[key as TokenName] && readableOn(over(picks[key as TokenName]!, back), back, floor);
    result[key] =
      own && backs.every((surface) => contrastOf(own, surface) >= floor - 0.01)
        ? own
        : result[borrowed]!;
  }
  return result;
}

/** Disabled buttons have their own label on Bot messages mixed with 10% Text. */
export function disabledLabel(colors: Record<string, string>): string {
  return readableOn(
    colors["--text-muted"]!,
    mix(colors["--bg-bubble"]!, colors["--text"]!, 0.1),
    4.5,
  );
}

/** Primary buttons usually move 14% toward the canvas on hover. If that loses
 * contrast with the label, move the fill away from the label instead. */
export function primaryHover(colors: Record<string, string>): string {
  const fill = colors["--bg-inverse"]!;
  const label = colors["--text-inverse"]!;
  const hover = mix(fill, colors["--bg"]!, 0.14);
  if (contrastOf(hover, label) >= 4.5) return hover;
  return mix(fill, luminanceOf(fill) > luminanceOf(label) ? "#ffffff" : "#000000", 0.14);
}
