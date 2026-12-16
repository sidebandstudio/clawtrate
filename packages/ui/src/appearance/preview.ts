// A theme's preview circle: its background with the accent and the second colour as soft light.
// Ported from MIT-licensed code; see the credits (T3 Code).

import type { CSSProperties } from "react";
import type { Mode, Palette } from "./colour.ts";

const SPECS: Record<
  Mode,
  {
    base: string;
    accent: { at: [number, number]; middle: number; middleAlpha: number; end: number };
    second: { at: [number, number]; alpha: number; end: number };
  }
> = {
  light: {
    base: "#ffffff",
    accent: { at: [0.72, 0.22], middle: 0.28, middleAlpha: 0.72, end: 0.58 },
    second: { at: [0.18, 0.82], alpha: 0.45, end: 0.55 },
  },
  dark: {
    base: "#09090b",
    accent: { at: [0.28, 0.78], middle: 0.28, middleAlpha: 0.62, end: 0.58 },
    second: { at: [0.82, 0.18], alpha: 0.45, end: 0.55 },
  },
};

const percent = (n: number) => `${Math.round(n * 1000) / 10}%`;

export function previewStyle(palette: Palette, mode: Mode): CSSProperties {
  const spec = SPECS[mode];
  const { accent, second } = spec;
  return {
    backgroundColor: `color-mix(in oklab, ${palette.canvas} 80%, ${spec.base})`,
    backgroundImage: [
      `radial-gradient(circle at ${percent(accent.at[0])} ${percent(accent.at[1])} in oklab, ${palette.accent} 0%, color-mix(in oklab, ${palette.accent} ${percent(accent.middleAlpha)}, transparent) ${percent(accent.middle)}, transparent ${percent(accent.end)})`,
      `radial-gradient(circle at ${percent(second.at[0])} ${percent(second.at[1])} in oklab, color-mix(in oklab, ${palette.second} ${percent(second.alpha)}, transparent) 0%, transparent ${percent(second.end)})`,
    ].join(", "),
  };
}
