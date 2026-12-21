// Colour maths for the themes: sRGB and OKLCH conversion, WCAG contrast, and a palette made from a
// background and an accent. Ported and trimmed from MIT-licensed code; see the credits (T3 Code).

export type Rgb = { r: number; g: number; b: number };
export type Oklch = { L: number; C: number; h: number };

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));

/** `#rrggbb` (or `#rgb`) as channels from 0 to 255; black for anything else. */
export function rgbOf(hex: string): Rgb {
  const value = hex.trim();
  if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return { r: 0, g: 0, b: 0 };
  const n = Number.parseInt(value.slice(1), 16);
  if (value.length === 4) return { r: (n >> 8) * 17, g: ((n >> 4) & 15) * 17, b: (n & 15) * 17 };
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

const byte = (channel: number) =>
  Math.round(clamp(channel, 0, 255))
    .toString(16)
    .padStart(2, "0");

export function hexOf({ r, g, b }: Rgb): string {
  return "#" + byte(r) + byte(g) + byte(b);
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

// Each 8-bit channel has just one linear value. Keep the fractional path
// for callers measuring an unrounded mix.
function linearChannel(channel: number, cutoff: number) {
  const c = channel / 255;
  return c <= cutoff ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

const CHANNELS = Array.from({ length: 256 }, (_, i) => linearChannel(i, 0.04045));
const linear = (channel: number) => CHANNELS[channel] ?? linearChannel(channel, 0.03928);

/** WCAG relative luminance. */
export function luminanceOf(color: string | Rgb): number {
  const { r, g, b } = typeof color === "string" ? rgbOf(color) : color;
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

const toLinear = (channel: number) => CHANNELS[channel] ?? linearChannel(channel, 0.04045);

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

function linearOf(L: number, A: number, B: number): Rgb {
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
function inGamut({ L, C, h }: Oklch): Rgb {
  const radians = (h * Math.PI) / 180;
  const x = Math.cos(radians);
  const y = Math.sin(radians);
  const at = (chroma: number) => linearOf(L, chroma * x, chroma * y);
  const inside = (channel: number) => channel >= -0.0001 && channel <= 1.0001;
  const fits = ({ r, g, b }: Rgb) => inside(r) && inside(g) && inside(b);
  const exact = at(C);
  if (fits(exact)) return exact;
  let low = 0;
  let high = C;
  for (let step = 0; step < 24; step += 1) {
    const mid = (low + high) / 2;
    if (fits(at(mid))) low = mid;
    else high = mid;
  }
  return at(low);
}

export function rgbOfOklch(color: Oklch): Rgb {
  const { r, g, b } = inGamut(color);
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
 * The lightness that gives `base` at least `min` contrast on `surface`, moving only
 * lighter or only darker, so the hue stays.
 */
function solveLightness(
  base: Oklch,
  surface: Rgb,
  min: number,
  direction: "lighter" | "darker",
): Oklch {
  const passes = (color: Oklch) => contrastOf(rgbOfOklch(color), surface) >= min;
  if (passes(base)) return base;
  let low = direction === "lighter" ? base.L : 0;
  let high = direction === "lighter" ? 1 : base.L;
  for (let step = 0; step < 18; step += 1) {
    const mid = (low + high) / 2;
    if (passes({ ...base, L: mid }) === (direction === "lighter")) high = mid;
    else low = mid;
  }
  return { ...base, L: direction === "lighter" ? high : low };
}

/** `color` as it is when it has `min` contrast on `surface`, or moved only in lightness until it does. */
export function readableOn(color: string, surface: string, min: number): string {
  if (contrastOf(color, surface) >= min) return color;
  const direction = luminanceOf(surface) < DARK_BELOW ? "lighter" : "darker";
  // The 8-bit colour the solver measured: the unrounded one can round to just under the target.
  return hexOf(rgbOfOklch(solveLightness(oklchOf(color), rgbOf(surface), min, direction)));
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

/** The roles `paletteFrom` works out from a background and an accent. */
export type WorkedRole = Exclude<keyof Palette, "canvas" | "accent">;

/**
 * What a worked-out role reads: the background, the accent, and for Muted the Text worked out from
 * them (not a Text the seeds set).
 */
export type WorkedFrom = "canvas" | "accent" | "text";

/**
 * How a background and an accent are read before anything is worked out from them: `dark`, the
 * background is dark, which picks the appearance's own values; `grey`, the accent has too little
 * color to give a hue, so the background's is taken.
 */
export type PaletteShape = { dark: boolean; grey: boolean };

export const paletteShape = (canvas: string, accent: string): PaletteShape => ({
  dark: luminanceOf(canvas) < DARK_BELOW,
  grey: oklchOf(accent).C < 0.02,
});

type Worked = {
  /** What always shapes its value. */
  base(shape: PaletteShape): readonly WorkedFrom[];
  /** What changes it only when a contrast check fails: none here today. */
  readable(shape: PaletteShape): readonly WorkedFrom[];
  make(
    base: (from: WorkedFrom) => string,
    read: (from: WorkedFrom) => string,
    shape: PaletteShape,
  ): string;
};

const none = () => [] as const;
const hueOf = (base: (from: WorkedFrom) => string, shape: PaletteShape) =>
  oklchOf(base(shape.grey ? "canvas" : "accent")).h;

/**
 * Each role `paletteFrom` works out: each reads only what it states, through `base` for what its
 * value is made from and `read` for what it is checked against.
 */
const WORKED: { readonly [K in WorkedRole]: Worked } = {
  // The accent's hue (the background's, for a grey accent), as light or as dark as 7:1 on the
  // background takes: the background always sets its lightness.
  text: {
    base: () => ["canvas", "accent"],
    readable: none,
    make: (base, _, shape) => {
      const C = Math.min(0.035, oklchOf(base("accent")).C * 0.25);
      const start = { L: shape.dark ? 0.95 : 0.2, C, h: hueOf(base, shape) };
      const direction = shape.dark ? "lighter" : "darker";
      return hexOf(rgbOfOklch(solveLightness(start, rgbOf(base("canvas")), 7, direction)));
    },
  },
  sidebar: {
    base: ({ dark }) => (dark ? ["canvas"] : ["canvas", "accent"]),
    readable: none,
    make: (base, _, { dark }) =>
      mix(base("canvas"), dark ? "#000000" : base("accent"), dark ? 0.24 : 0.065),
  },
  raised: {
    base: () => ["canvas", "accent"],
    readable: none,
    make: (base, _, shape) => {
      const ground = oklchOf(base("canvas"));
      const tint = Math.min(0.045, Math.max(0.008, oklchOf(base("accent")).C * 0.22));
      const L = clamp(ground.L + (shape.dark ? 0.05 : -0.05), 0.05, 0.98);
      return oklch(L, tint, hueOf(base, shape));
    },
  },
  // The text softened toward the background as far as it keeps its contrast there.
  muted: {
    base: () => ["canvas", "text"],
    readable: none,
    make: (base, _, { dark }) => softenedOn(base("canvas"), base("text"), dark ? 5.082 : 4.705),
  },
  message: { base: () => ["accent"], readable: none, make: (base) => base("accent") },
  second: { base: () => ["accent"], readable: none, make: (base) => base("accent") },
  warning: { base: none, readable: none, make: () => "#fe9a00" },
  error: { base: none, readable: none, make: (_, __, { dark }) => (dark ? "#fb414a" : "#fb2c36") },
};

/** What `role` is worked out from, for a background and an accent. */
export function workedFrom(
  role: WorkedRole,
  canvas: string,
  accent: string,
): { base: readonly WorkedFrom[]; readable: readonly WorkedFrom[] } {
  const shape = paletteShape(canvas, accent);
  return { base: WORKED[role].base(shape), readable: WORKED[role].readable(shape) };
}

/**
 * The palette a background and an accent make, with readable text; the seeds may set more roles.
 * With `reads`, what each worked-out role read through each door is kept there, for the checks.
 */
export function paletteFrom(
  mode: Mode,
  seeds: { canvas: string; accent: string } & Partial<Palette>,
  reads?: Map<WorkedRole, { base: Set<WorkedFrom>; readable: Set<WorkedFrom> }>,
): Palette {
  const shape = paletteShape(seeds.canvas, seeds.accent);
  const made: Record<WorkedFrom, string> = { canvas: seeds.canvas, accent: seeds.accent, text: "" };
  const work = (role: WorkedRole) => {
    const step = WORKED[role];
    const kept = { base: new Set<WorkedFrom>(), readable: new Set<WorkedFrom>() };
    reads?.set(role, kept);
    const door =
      (allowed: readonly WorkedFrom[], into: Set<WorkedFrom>, what: string) =>
      (from: WorkedFrom) => {
        if (!allowed.includes(from)) throw new Error(`${role} reads ${from}, not stated ${what}`);
        into.add(from);
        return made[from];
      };
    return step.make(
      door(step.base(shape), kept.base, "as made from"),
      door(step.readable(shape), kept.readable, "as read on"),
      shape,
    );
  };
  // Muted is worked out from this Text, so it comes first.
  made.text = work("text");
  return {
    sidebar: work("sidebar"),
    raised: work("raised"),
    text: made.text,
    muted: work("muted"),
    message: work("message"),
    second: work("second"),
    warning: work("warning"),
    error: work("error"),
    ...seeds,
  };
}
