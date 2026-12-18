import { contrastOf, luminanceOf, mix, readableOn, type Mode, type Palette } from "./colour.ts";
import { themeTokens, type Bubbles } from "./paint.ts";
import { paintToken, setByTheme, type PaintToken } from "./paint-tokens.ts";

export type TokenName = PaintToken["token"];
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

export function themeColors(
  palette: ThemePalette,
  mode: Mode,
  bubbles: Bubbles,
): Record<string, string> {
  const picks = palette.tokens;
  if (!picks) return themeTokens(palette, mode, bubbles);
  // Let the painter propagate role changes through its own declared inputs, once.
  // A derived override is applied to the finished color, never to its ingredients.
  const pick = (key: TokenName, fallback: string, base = fallback) =>
    picks[key] ? over(picks[key], base) : fallback;
  const background = pick("--bg", palette.canvas);
  const roles = {
    ...palette,
    canvas: background,
    sidebar: pick("--bg-rail", palette.sidebar, background),
    text: pick("--text", palette.text, background),
    muted: pick("--text-muted", palette.muted, background),
    accent: pick("--accent", palette.accent, background),
    warning: pick("--warn", palette.warning, background),
    error: pick("--danger", palette.error, background),
    message:
      bubbles === "accent" ? pick("--bubble-user", palette.message, background) : palette.message,
  };
  // A stored Cards and menus color includes the original canvas mix. A Background
  // override must keep that surface and the contrast it requires.
  const raised =
    picks["--bg"] && !picks["--bg-raised"] && setByTheme("raised", palette, mode)
      ? themeTokens(palette, mode, bubbles)["--bg-raised"]
      : undefined;
  if (raised) {
    roles.text = readableOn(roles.text, raised, 6.3);
    roles.accent = readableOn(roles.accent, raised, 4.66);
    roles.warning = readableOn(roles.warning, raised, 4.6);
    roles.error = readableOn(roles.error, raised, 4.6);
  }
  const result = themeTokens(roles, mode, bubbles);
  if (raised) {
    result["--bg-raised"] = raised;
    result["--text-muted"] = readableOn(result["--text-muted"]!, raised, 5.15);
    result["--text-faint"] = readableOn(result["--text-faint"]!, raised, 4.62);
  }
  const dark = mode === "dark";
  const paper = dark ? "#050507" : "#ffffff";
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
    ["--bg-pane", 0.06, 0.73],
    ["--bg-raised", 0.083, 0.68],
    ["--bg-bubble", 0.084, 0.67],
    ["--bg-inset", 0.082, 0.68],
  ] as const) {
    if (picks[key])
      result[key] = safeSurface(
        over(picks[key], canvas),
        paper,
        (color) => inBand(color, max, min) && readable(color),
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
    const fill = pick(key, result[key]!, canvas);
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
  // Tints composite over the actual surfaces, not over a button.
  for (const key of [
    "--bg-code",
    "--bg-hover",
    "--bg-selected",
    "--accent-soft",
    "--warn-soft",
    "--danger-soft",
    "--diff-add",
    "--diff-del",
  ] as const) {
    const tint = picks[key];
    if (!tint) continue;
    const original = result[key]!;
    const softer = tint.slice(0, 7) === original.slice(0, 7) && opacity(tint) <= opacity(original);
    result[key] = softer
      ? tint
      : safeTint(tint, (color) =>
          surfaces.every((name) => {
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
  for (const [key, color] of Object.entries(picks)) {
    if (color === undefined) continue;
    if (key.startsWith("--chart-")) result[key] = readableOn(over(color, canvas), canvas, 3);
    // Replace only the last shadow's color. Keep the geometry and any inset rim.
    if (key.startsWith("--shadow-")) result[key] = result[key]!.replace(/#[0-9a-f]+$/, color);
  }
  for (const [fill, label] of [
    ["--bubble-user", "--bubble-user-text"],
    ["--bg-inverse", "--text-inverse"],
    ["--accent", "--accent-on"],
  ] as const) {
    if (
      picks[fill] &&
      (fill === "--bg-inverse" || (fill === "--bubble-user" && bubbles === "neutral"))
    ) {
      const chosen = over(picks[fill], canvas);
      result[fill] = picks[label] ? chosen : readableOn(chosen, result[label]!, 4.5);
    }
    if (picks[label]) {
      const bg = result[fill]!;
      result[label] = readableOn(over(picks[label], bg), bg, 4.5);
    }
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
