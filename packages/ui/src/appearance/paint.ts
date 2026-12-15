// A theme's palette as the app's colour tokens (styles/tokens.css): every colour the app uses gets
// a value, so nothing is left at the default theme's when another is chosen. Text keeps its
// contrast on every surface, whatever the palette's own colours are.

import {
  contrastOf,
  DARK_BELOW,
  luminanceOf,
  mix,
  readableOn,
  type Mode,
  type Palette,
} from "./colour.ts";

export type Bubbles = "accent" | "neutral";

/** The chart series of the app's own light and dark themes, kept apart by hue whatever the theme. */
const CHARTS: Record<Mode, readonly string[]> = {
  dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#9cc3f2", "#f0a37f", "#7fd4b3", "#f2c766"],
  light: ["#2a6fc9", "#c4561f", "#0f8a5f", "#9a6a00", "#174a8f", "#8a3510", "#0a5c3f", "#664600"],
};

/** Black or white, whichever reads better on `color`. */
const blackOrWhite = (color: string) => (luminanceOf(color) > DARK_BELOW ? "#000000" : "#ffffff");

/**
 * The tokens for `palette` in `mode`. Surfaces are kept inside a band of lightness so text and
 * controls stay apart from them; text, links, warnings and errors are moved only in lightness until
 * they read on the palest (or darkest) surface they are drawn on.
 */
export function themeTokens(
  palette: Palette,
  mode: Mode,
  bubbles: Bubbles,
): Record<string, string> {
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
  const canvas = limit(palette.canvas);
  const sidebar = limit(palette.sidebar);
  const raised = limit(
    mix(mix(canvas, ink, dark ? 0.052 : 0.036), palette.raised, 0.22),
    0.083,
    0.68,
  );
  const bubble = limit(mix(canvas, ink, dark ? 0.072 : 0.056), 0.084, 0.67);
  const inset = limit(mix(canvas, ink, dark ? 0.047 : 0.087), 0.082, 0.68);
  const selected = mix(canvas, ink, dark ? 0.092 : 0.085);
  // The surface text has the least contrast on: the lightest in dark, the darkest in light.
  const hardest = [raised, bubble, inset, selected, sidebar, canvas].sort(
    (a, b) => (dark ? -1 : 1) * (luminanceOf(a) - luminanceOf(b)),
  )[0]!;
  const legible = (color: string, min: number) => {
    const moved = readableOn(color, hardest, min);
    return contrastOf(hardest, moved) >= min - 0.01 && contrastOf(canvas, moved) >= min - 0.01
      ? moved
      : ink;
  };
  const text = legible(palette.text, 6.3);
  const muted = legible(palette.muted, 5.15);
  const faint = legible(palette.muted, 4.62);
  const accent = legible(palette.accent, 4.66);
  const warn = legible(palette.warning, 4.6);
  const danger = legible(palette.error, 4.6);
  /** What reads on `fill`: the background when it is clear enough, else black or white. */
  const on = (fill: string) => (contrastOf(fill, canvas) > 5 ? canvas : blackOrWhite(fill));
  // Your messages: the palette's message fill, or the accent when that fill is too near the background.
  const fill = contrastOf(palette.message, canvas) < 1.6 ? accent : palette.message;
  const userBubble = bubbles === "neutral" ? text : fill;
  const soft = dark ? "1f" : "1a";
  const shade = dark ? "#000000" : text;
  return {
    "--bg": canvas,
    "--bg-rail": sidebar,
    "--bg-pane": canvas,
    "--bg-raised": raised,
    "--bg-bubble": bubble,
    "--bg-inset": inset,
    "--bg-code": `${ink}13`,
    "--bg-hover": `${ink}0f`,
    "--bg-selected": `${ink}${dark ? "17" : "16"}`,
    "--bg-inverse": text,
    "--bg-scrim": dark ? "#00000080" : `${text}38`,
    "--border": `${ink}18`,
    "--border-strong": `${ink}2e`,
    "--button-fill": dark ? mix(bubble, text, 0.16) : raised,
    "--button-fill-hover": dark ? mix(bubble, text, 0.24) : mix(raised, text, 0.08),
    "--button-line": dark ? "transparent" : `${ink}2e`,
    "--text": text,
    "--text-muted": muted,
    "--text-faint": faint,
    "--text-inverse": canvas,
    "--accent": accent,
    "--accent-strong": mix(accent, ink, 0.18),
    "--accent-soft": `${accent}${soft}`,
    "--accent-line": accent,
    "--accent-on": on(accent),
    "--bubble-user": userBubble,
    "--bubble-user-text": bubbles === "neutral" ? canvas : on(userBubble),
    "--warn": warn,
    "--warn-soft": `${warn}${soft}`,
    "--warn-line": `${warn}${dark ? "6b" : "52"}`,
    "--danger": danger,
    "--danger-soft": `${danger}${dark ? "1f" : "17"}`,
    "--danger-line": `${danger}${dark ? "6b" : "4d"}`,
    "--diff-add": `${accent}${soft}`,
    "--diff-del": `${danger}${soft}`,
    // A chart's marks need 3:1 on the background; each series keeps its hue.
    ...Object.fromEntries(
      CHARTS[mode].map((color, i) => [`--chart-${i + 1}`, readableOn(color, canvas, 3)]),
    ),
    "--shadow-button": dark
      ? `inset 0 0 0 1px ${ink}0f`
      : `0 0 0 1px ${shade}0f, 0 1px 2px ${shade}0f`,
    "--shadow-raised": dark
      ? `inset 0 0 0 1px ${ink}12, 0 4px 14px ${shade}66`
      : `0 0 0 1px ${shade}0f, 0 2px 8px ${shade}14`,
    "--shadow-pop": dark
      ? `inset 0 0 0 1px ${ink}12, 0 16px 44px ${shade}99`
      : `0 0 0 1px ${shade}0f, 0 12px 36px ${shade}29`,
  };
}
