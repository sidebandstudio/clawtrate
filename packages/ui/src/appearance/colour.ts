// Colour maths for the themes: sRGB and OKLCH conversion, WCAG contrast, and a palette made from a
// background and an accent. Ported and trimmed from MIT-licensed code; see the credits (T3 Code).

export type Rgb = { r: number; g: number; b: number };
export type Oklch = { L: number; C: number; h: number };

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));

/** `#rrggbb` (or `#rgb`) as channels from 0 to 255; black for anything else. */
export function rgbOf(hex: string): Rgb {
  let body = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())?.[1] ?? "000000";
  if (body.length === 3) body = [...body].map((c) => c + c).join("");
  const n = Number.parseInt(body, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function hexOf({ r, g, b }: Rgb): string {
  return `#${[r, g, b]
    .map((channel) =>
      Math.round(clamp(channel, 0, 255))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** `base` moved `amount` of the way to `over`, in sRGB. */
export function mix(base: string, over: string, amount: number): string {
  const a = rgbOf(base);
  const b = rgbOf(over);
  return hexOf({
    r: a.r + (b.r - a.r) * amount,
    g: a.g + (b.g - a.g) * amount,
    b: a.b + (b.b - a.b) * amount,
  });
}

/** WCAG relative luminance. */
export function luminanceOf(color: string | Rgb): number {
  const { r, g, b } = typeof color === "string" ? rgbOf(color) : color;
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** WCAG contrast ratio, from 1 to 21. */
export function contrastOf(first: string | Rgb, second: string | Rgb): number {
  const a = luminanceOf(first);
  const b = luminanceOf(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** At this luminance black and white text have the same contrast: below it a surface is dark. */
export const DARK_BELOW = 0.179;

const toLinear = (channel: number) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const fromLinear = (channel: number) =>
  Math.round(
    clamp(channel <= 0.0031308 ? channel * 12.92 : 1.055 * channel ** (1 / 2.4) - 0.055) * 255,
  );

export function oklchOf(color: string | Rgb): Oklch {
  const rgb = typeof color === "string" ? rgbOf(color) : color;
  const r = toLinear(rgb.r);
  const g = toLinear(rgb.g);
  const b = toLinear(rgb.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(A, B), h: (Math.atan2(B, A) * 180) / Math.PI };
}

function linearOf({ L, C, h }: Oklch): Rgb {
  const radians = (h * Math.PI) / 180;
  const A = C * Math.cos(radians);
  const B = C * Math.sin(radians);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

/** The colour with its chroma lowered until it fits in sRGB, keeping its lightness and hue. */
function inGamut(color: Oklch): Oklch {
  const fits = (C: number) => {
    const { r, g, b } = linearOf({ ...color, C });
    return [r, g, b].every((channel) => channel >= -0.0001 && channel <= 1.0001);
  };
  if (fits(color.C)) return color;
  let low = 0;
  let high = color.C;
  for (let step = 0; step < 24; step += 1) {
    const mid = (low + high) / 2;
    if (fits(mid)) low = mid;
    else high = mid;
  }
  return { ...color, C: low };
}

export function rgbOfOklch(color: Oklch): Rgb {
  const { r, g, b } = linearOf(inGamut(color));
  return { r: fromLinear(r), g: fromLinear(g), b: fromLinear(b) };
}

/** An OKLCH colour as `#rrggbb`. */
export function oklch(L: number, C: number, h: number): string {
  return hexOf(rgbOfOklch({ L, C, h }));
}

/**
 * `color` moved in OKLCH: `lightness` added, its chroma scaled by `chroma` (to at most 0.4), and its
 * hue turned by `hue` degrees; brought into sRGB as `oklch` brings any colour.
 */
export function shifted(color: string, lightness = 0, chroma = 1, hue = 0): string {
  const { L, C, h } = oklchOf(color);
  return oklch(clamp(L + lightness), clamp(C * chroma, 0, 0.4), h + hue);
}

/**
 * The lightness that gives `base` at least `min` contrast on every surface in `against`, moving only
 * lighter or only darker, so the hue stays.
 */
function solveLightness(
  base: Oklch,
  against: readonly Rgb[],
  min: number,
  direction: "lighter" | "darker",
): Oklch {
  const worst = (color: Oklch) =>
    Math.min(...against.map((surface) => contrastOf(rgbOfOklch(color), surface)));
  if (worst(base) >= min) return base;
  let low = direction === "lighter" ? base.L : 0;
  let high = direction === "lighter" ? 1 : base.L;
  for (let step = 0; step < 18; step += 1) {
    const mid = (low + high) / 2;
    const passes = worst({ ...base, L: mid }) >= min;
    if (passes === (direction === "lighter")) high = mid;
    else low = mid;
  }
  return { ...base, L: direction === "lighter" ? high : low };
}

/** `color` as it is when it has `min` contrast on `surface`, or moved only in lightness until it does. */
export function readableOn(color: string, surface: string, min: number): string {
  if (contrastOf(color, surface) >= min) return color;
  const direction = luminanceOf(surface) < DARK_BELOW ? "lighter" : "darker";
  // The 8-bit colour the solver measured: the unrounded one can round to just under the target.
  return hexOf(rgbOfOklch(solveLightness(oklchOf(color), [rgbOf(surface)], min, direction)));
}

/** `foreground` softened toward `background` as far as it can go and keep `min` contrast. */
function softenedOn(background: string, foreground: string, min: number): string {
  let readable = foreground;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 12; step += 1) {
    const amount = (low + high) / 2;
    const candidate = mix(foreground, background, amount);
    if (contrastOf(candidate, background) >= min) {
      readable = candidate;
      low = amount;
    } else high = amount;
  }
  return readable;
}

/** The roles a theme gives for one appearance; the app's colours are made from these. */
export type Palette = {
  /** The main background. */
  canvas: string;
  sidebar: string;
  /** A card or menu over the background. */
  raised: string;
  text: string;
  muted: string;
  accent: string;
  /** Your messages' fill. */
  message: string;
  /** A second colour beside the accent, for the theme's preview. */
  second: string;
  warning: string;
  error: string;
};

export type Mode = "light" | "dark";

/** The palette a background and an accent make, with readable text; the seeds may set more roles. */
export function paletteFrom(
  mode: Mode,
  seeds: { canvas: string; accent: string } & Partial<Palette>,
): Palette {
  const canvas = seeds.canvas;
  const accent = oklchOf(seeds.accent);
  const ground = oklchOf(canvas);
  const dark = luminanceOf(canvas) < DARK_BELOW;
  const hue = accent.C < 0.02 ? ground.h : accent.h;
  const tint = Math.min(0.045, Math.max(0.008, accent.C * 0.22));
  const raised = oklch(clamp(ground.L + (dark ? 0.05 : -0.05), 0.05, 0.98), tint, hue);
  const textBase = { L: dark ? 0.95 : 0.2, C: Math.min(0.035, accent.C * 0.25), h: hue };
  const text = hexOf(
    rgbOfOklch(solveLightness(textBase, [rgbOf(canvas)], 7, dark ? "lighter" : "darker")),
  );
  return {
    sidebar: mix(canvas, dark ? "#000000" : seeds.accent, dark ? 0.24 : 0.065),
    raised,
    text,
    muted: softenedOn(canvas, text, dark ? 5.082 : 4.705),
    message: seeds.accent,
    second: seeds.accent,
    warning: "#fe9a00",
    error: dark ? "#fb414a" : "#fb2c36",
    ...seeds,
  };
}
