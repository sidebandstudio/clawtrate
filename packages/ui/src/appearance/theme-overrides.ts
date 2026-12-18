import {
  contrastOf,
  DARK_BELOW,
  luminanceOf,
  mix,
  readableOn,
  type Mode,
  type Palette,
} from "./colour.ts";
import { themeTokens, type Bubbles } from "./paint.ts";
import { paintToken, type PaintToken } from "./paint-tokens.ts";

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

/** The normal paint stays authoritative. For overrides, first account for the actual
 * surfaces, then feed the readable roles back through the painter for dependent colors. */
export function themeColors(
  palette: ThemePalette,
  mode: Mode,
  bubbles: Bubbles,
): Record<string, string> {
  const picks = palette.tokens;
  if (!picks) return themeTokens(palette, mode, bubbles);
  // Charts and shadows have no dependents. Editing just those leaves other colors alone.
  const result = Object.keys(picks).every(
    (key) => key.startsWith("--chart-") || key.startsWith("--shadow-"),
  )
    ? themeTokens(palette, mode, bubbles)
    : withOverrides(palette, mode, bubbles, picks);
  const canvas = result["--bg"]!;
  for (const [key, color] of Object.entries(picks)) {
    if (color === undefined) continue;
    if (key.startsWith("--chart-")) result[key] = readableOn(over(color, canvas), canvas, 3);
    // Replace only the last shadow's color. Keep the geometry and any inset rim.
    if (key.startsWith("--shadow-")) result[key] = result[key]!.replace(/#[0-9a-f]+$/, color);
  }
  return result;
}

function withOverrides(palette: Palette, mode: Mode, bubbles: Bubbles, picks: Overrides) {
  const pick = (key: TokenName, fallback: string, base = fallback) =>
    picks[key] ? over(picks[key], base) : fallback;
  const roles = {
    ...palette,
    canvas: pick("--bg", palette.canvas),
    text: pick("--text", palette.text),
  };
  const base = themeTokens(roles, mode, bubbles);
  const canvas = base["--bg"]!;
  const dark = mode === "dark";
  const ink = dark ? "#ffffff" : "#08090b";
  const paper = dark ? "#050507" : "#ffffff";
  /** A surface no lighter (dark) or no darker (light) than the band allows. */
  const limit = (color: string, max = 0.06, min = 0.73) => {
    const lum = luminanceOf(color);
    if (dark ? lum <= max : lum >= min) return color;
    let low = 0;
    let high = 1;
    for (let step = 0; step < 10; step += 1) {
      const at = (low + high) / 2;
      const trial = luminanceOf(mix(color, paper, at));
      if (dark ? trial > max : trial < min) low = at;
      else high = at;
    }
    return mix(color, paper, high);
  };

  const surface = (key: TokenName, max?: number, min?: number) =>
    picks[key] ? limit(over(picks[key], canvas), max, min) : base[key]!;
  const pane = surface("--bg-pane");
  const sidebar = surface("--bg-rail");
  const raised = surface("--bg-raised", 0.083, 0.68);
  const bubble = surface("--bg-bubble", 0.084, 0.67);
  const inset = surface("--bg-inset", 0.082, 0.68);
  const selected = mix(canvas, ink, dark ? 0.092 : 0.085);
  // Dark buttons use the painter’s Background + Text mix, never the edited Bot
  // messages surface. Light buttons do take the final Cards and menus color.
  const buttonFill = (key: TokenName, fallback: string) => {
    // Only a new fill or a change to one of its sources can move a readable button.
    const changed =
      picks[key] || picks["--bg"] || picks["--text"] || (!dark && picks["--bg-raised"]);
    if (!changed && contrastOf(base[key]!, base["--text"]!) >= 4.5) return base[key]!;
    return limit(pick(key, fallback, canvas), 0.105, 0.63);
  };
  const button = buttonFill("--button-fill", dark ? base["--button-fill"]! : raised);
  const hover = buttonFill(
    "--button-fill-hover",
    dark ? base["--button-fill-hover"]! : mix(raised, base["--text"]!, 0.08),
  );
  const surfaces = [raised, bubble, inset, selected, sidebar, canvas, pane];
  if (picks["--button-fill"]) surfaces.push(button);
  if (picks["--button-fill-hover"]) surfaces.push(hover);
  const overlays: Partial<Record<TokenName, string>> = {};
  // Include the actual composite in the contrast calculation. A fully opaque tint must
  // not turn a dark surface light (or the reverse), even on cards and fields.
  const bases = surfaces.slice();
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
    const safe = safeTint(tint, (color) =>
      bases.every((base) => {
        const lum = luminanceOf(over(color, base));
        return dark ? lum <= 0.105 : lum >= 0.63;
      }),
    );
    overlays[key] = safe;
    surfaces.push(...bases.map((base) => over(safe, base)));
  }
  // Ordinary buttons carry Text. A tint on a row never covers a button.
  if (!picks["--button-fill"]) surfaces.push(button);
  if (!picks["--button-fill-hover"]) surfaces.push(hover);
  // The surface text has the least contrast on: the lightest in dark, the darkest in light.
  const hardest = surfaces.sort((a, b) => (dark ? -1 : 1) * (luminanceOf(a) - luminanceOf(b)))[0]!;
  const legible = (color: string, min: number) => {
    const moved = readableOn(color, hardest, min);
    return contrastOf(hardest, moved) >= min - 0.01 && contrastOf(canvas, moved) >= min - 0.01
      ? moved
      : ink;
  };
  const text = legible(pick("--text", palette.text, hardest), 6.3);
  // Disabled buttons mix ten percent of the final text into Bot messages.
  const muted = readableOn(
    legible(pick("--text-muted", palette.muted, hardest), 5.15),
    mix(bubble, text, 0.1),
    4.5,
  );
  const faint = legible(pick("--text-faint", palette.muted, hardest), 4.62);
  const accent = legible(pick("--accent", palette.accent, hardest), 4.66);
  const warn = legible(pick("--warn", palette.warning, hardest), 4.6);
  const danger = legible(pick("--danger", palette.error, hardest), 4.6);

  const result = themeTokens(
    { ...roles, sidebar, text, muted, accent, warning: warn, error: danger },
    mode,
    bubbles,
  );
  Object.assign(
    result,
    {
      "--bg-pane": pane,
      "--bg-raised": raised,
      "--bg-bubble": bubble,
      "--bg-inset": inset,
      "--text-faint": faint,
      "--button-fill": button,
      "--button-fill-hover": hover,
    },
    overlays,
  );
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
  for (const key of ["--accent-strong", "--accent-line"] as const) {
    if (picks[key]) result[key] = legible(over(picks[key], hardest), 4.66);
  }
  for (const [fill, label] of [
    ["--bubble-user", "--bubble-user-text"],
    ["--bg-inverse", "--text-inverse"],
    ["--accent", "--accent-on"],
  ] as const) {
    if (picks[fill] && fill !== "--accent") {
      const color = over(picks[fill], canvas);
      const bg = fill === "--bubble-user" && contrastOf(color, canvas) < 1.6 ? accent : color;
      result[fill] = bg;
      result[label] =
        contrastOf(bg, canvas) > 5 ? canvas : luminanceOf(bg) > DARK_BELOW ? "#000000" : "#ffffff";
    }
    if (picks[label]) {
      const background = result[fill]!;
      result[label] = readableOn(over(picks[label], background), background, 4.5);
    }
  }
  return result;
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
