// A theme's palette as the app's colour tokens (styles/tokens.css): every colour the app uses gets
// a value, so nothing is left at the default theme's when another is chosen. Text keeps its
// contrast on every surface, whatever the palette's own colours are.
//
// Each colour states what it is made from, as data the code runs: `base`, the palette roles that
// always shape its value, and `readable`, the roles that change it only when a contrast check
// fails (what it is checked against, and what it is moved toward or swapped for then). Its `make`
// reads the base roles through one door and the readable roles through another; reading a role the
// colour hasn't stated, through either door, throws. Every step of the readable door gives back
// the colour it was handed unchanged whenever its check passes, so a readable role can only change
// a colour whose check fails. The colour table (paint-tokens.ts) reads the same statements for
// where each colour comes from.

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

/** The palette roles a colour is made from. Secondary paints nothing here. */
export type PaintRole = Exclude<keyof Palette, "second">;

/** The side shown: the appearance, and the style of your messages. */
export type PaintSide = { mode: Mode; bubbles: Bubbles };

/** What a colour is made from on one side. */
export type PaintInputs = {
  /** The roles that always shape its value. */
  base: readonly PaintRole[];
  /** The roles that change it only when a contrast check fails. */
  readable: readonly PaintRole[];
};

/** The chart series of the app's own light and dark themes, kept apart by hue whatever the theme. */
const CHARTS: Record<Mode, readonly string[]> = {
  dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#9cc3f2", "#f0a37f", "#7fd4b3", "#f2c766"],
  light: ["#2a6fc9", "#c4561f", "#0f8a5f", "#9a6a00", "#174a8f", "#8a3510", "#0a5c3f", "#664600"],
};

/** Black or white, whichever reads better on `color`. */
const blackOrWhite = (color: string) => (luminanceOf(color) > DARK_BELOW ? "#000000" : "#ffffff");

const ink = (dark: boolean) => (dark ? "#ffffff" : "#08090b");
const paper = (dark: boolean) => (dark ? "#050507" : "#ffffff");

/** One palette on one side. Cache the mixes, but read each input through the
 * current token's role checks even when another token already used the mix. */
type Memo = {
  canvas?: string;
  sidebar?: string;
  raised?: string;
  bubble?: string;
  inset?: string;
  selected?: string;
  hardest?: string;
  legible: Map<string, string>;
};

/** A surface no lighter (dark) or no darker (light) than the band allows. */
function limit(dark: boolean, color: string, max = 0.06, min = 0.73): string {
  const lum = luminanceOf(color);
  if (dark ? lum <= max : lum >= min) return color;
  let low = 0;
  let high = 1;
  for (let step = 0; step < 10; step += 1) {
    const at = (low + high) / 2;
    const trial = luminanceOf(mix(color, paper(dark), at));
    if (dark ? trial > max : trial < min) low = at;
    else high = at;
  }
  return mix(color, paper(dark), high);
}

/** A role's value, for the roles stated; any other throws. */
type Role = (role: PaintRole) => string;

/** The surfaces made from the palette, read through `role`. */
function surfaces(role: Role, dark: boolean, memo: Memo) {
  const canvas = () => {
    const color = role("canvas");
    return (memo.canvas ??= limit(dark, color));
  };
  const sidebar = () => {
    const color = role("sidebar");
    return (memo.sidebar ??= limit(dark, color));
  };
  const raised = () => {
    const background = canvas();
    const color = role("raised");
    return (memo.raised ??= limit(
      dark,
      mix(mix(background, ink(dark), dark ? 0.052 : 0.036), color, 0.22),
      0.083,
      0.68,
    ));
  };
  const overCanvas = (
    key: "bubble" | "inset" | "selected",
    amount: number,
    max?: number,
    min?: number,
  ) => {
    const background = canvas();
    if (memo[key] !== undefined) return memo[key];
    const color = mix(background, ink(dark), amount);
    return (memo[key] = max === undefined ? color : limit(dark, color, max, min));
  };
  const bubble = () => overCanvas("bubble", dark ? 0.072 : 0.056, 0.084, 0.67);
  const inset = () => overCanvas("inset", dark ? 0.047 : 0.087, 0.082, 0.68);
  const selected = () => overCanvas("selected", dark ? 0.092 : 0.085);
  return { canvas, sidebar, raised, bubble, inset, selected };
}

/** The base door: the stated base roles, and the surfaces made from them. */
type Base = ReturnType<typeof surfaces> & { role: Role; dark: boolean; ink: string };

/** A colour only the readable door can read: what a text is drawn on. */
class Fill {
  readonly #value: string;
  constructor(value: string) {
    this.#value = value;
  }
  static of(fill: Fill): string {
    return fill.#value;
  }
}

/** `color` when it passes its check; only when it fails, what `repair` makes. */
const checked = (color: string, passes: boolean, repair: () => string) =>
  passes ? color : repair();

/**
 * The readable door. Each step checks a colour against the stated readable roles and gives it back
 * unchanged when it passes (`checked`); only a failed check brings those roles in. A role read for
 * anything else goes through the base door.
 */
function readability(role: Role, dark: boolean, memo: Memo) {
  const at = surfaces(role, dark, memo);
  // The surface text has the least contrast on: the lightest in dark, the darkest in light.
  const hardest = () => {
    let result = at.raised();
    const backgrounds = [at.bubble(), at.inset(), at.selected(), at.sidebar(), at.canvas()];
    if (memo.hardest !== undefined) return memo.hardest;
    let worst = luminanceOf(result);
    for (const background of backgrounds) {
      const level = luminanceOf(background);
      if (dark ? level > worst : level < worst) {
        worst = level;
        result = background;
      }
    }
    return (memo.hardest = result);
  };
  /** `color` as it is when it reads on every surface text is drawn on, else moved in lightness. */
  const legible = (color: string, min: number) => {
    const on = hardest();
    const canvas = at.canvas();
    const key = `${color} ${min}`;
    const cached = memo.legible.get(key);
    if (cached !== undefined) return cached;
    const result = checked(
      color,
      contrastOf(color, on) >= min && contrastOf(canvas, color) >= min - 0.01,
      () => {
        const moved = readableOn(color, on, min);
        return contrastOf(on, moved) >= min - 0.01 && contrastOf(canvas, moved) >= min - 0.01
          ? moved
          : ink(dark);
      },
    );
    memo.legible.set(key, result);
    return result;
  };
  /** Your messages' fill as it is, or the accent when it is too near the background. */
  const message = (fill: string) =>
    checked(fill, contrastOf(fill, at.canvas()) >= 1.6, () => legible(role("accent"), 4.66));
  return {
    legible,
    message,
    /** A chart's marks with 3:1 on the background and on the chart's own; each keeps its hue. */
    chart: (color: string) => readableOn(readableOn(color, at.canvas(), 3), at.bubble(), 3),
    /** The stated role, made legible, as a fill. */
    fill: (name: PaintRole, min: number) => new Fill(legible(role(name), min)),
    /** Your messages' fill, as a fill. */
    messageFill: () => new Fill(message(role("message"))),
    /** `color` when it reads on `fill`, else black or white. */
    on: (fill: Fill, color: string) =>
      checked(color, contrastOf(Fill.of(fill), color) > 5, () => blackOrWhite(Fill.of(fill))),
  };
}

type Read = ReturnType<typeof readability>;

/** A colour as stated: what it is made from, and how. */
type Paint = PaintInputs & { make(base: Base, read: Read): string };

const SURFACES = ["canvas", "sidebar", "raised"] as const satisfies readonly PaintRole[];

/** Made from nothing a theme sets. */
const fixed = (make: (dark: boolean) => string): Paint => ({
  base: [],
  readable: [],
  make: (base) => make(base.dark),
});
/** Made from `base` alone, with no readability step. */
const from = (base: readonly PaintRole[], make: (base: Base) => string): Paint => ({
  base,
  readable: [],
  make,
});
/** Made from `base`, and kept readable on the surfaces text is drawn on. */
const legibleFrom = (
  base: readonly PaintRole[],
  make: (base: Base, read: Read) => string,
): Paint => ({ base, readable: SURFACES, make });

const text = (base: Base, read: Read) => read.legible(base.role("text"), 6.3);
const accent = (base: Base, read: Read) => read.legible(base.role("accent"), 4.66);
const warn = (base: Base, read: Read) => read.legible(base.role("warning"), 4.6);
/** More than it needs on a bare surface, so that it still has 4.5:1 on `--danger-soft` over one. */
const danger = (base: Base, read: Read) => read.legible(base.role("error"), 5.2);
const soft = (dark: boolean) => (dark ? "1f" : "1a");

/** Every colour, in the order `themeTokens` gives them, as stated on `side`. */
const PAINTS: Readonly<Record<`--${string}`, (side: PaintSide) => Paint>> = {
  "--bg": () => from(["canvas"], (b) => b.canvas()),
  "--bg-rail": () => from(["sidebar"], (b) => b.sidebar()),
  "--bg-pane": () => from(["canvas"], (b) => b.canvas()),
  "--bg-raised": () => from(["canvas", "raised"], (b) => b.raised()),
  "--bg-bubble": () => from(["canvas"], (b) => b.bubble()),
  "--bg-inset": () => from(["canvas"], (b) => b.inset()),
  "--bg-code": () => fixed((dark) => `${ink(dark)}13`),
  "--bg-hover": () => fixed((dark) => `${ink(dark)}0f`),
  "--bg-selected": () => fixed((dark) => `${ink(dark)}${dark ? "17" : "16"}`),
  "--bg-inverse": () => legibleFrom(["text"], text),
  "--bg-scrim": ({ mode }) =>
    mode === "dark" ? fixed(() => "#00000080") : legibleFrom(["text"], (b, r) => `${text(b, r)}38`),
  "--border": () => fixed((dark) => `${ink(dark)}18`),
  "--border-strong": () => fixed((dark) => `${ink(dark)}2e`),
  "--button-fill": ({ mode }) =>
    mode === "dark"
      ? legibleFrom(["canvas", "text"], (b, r) => {
          const label = text(b, r);
          return readableOn(mix(b.bubble(), label, 0.16), label, 4.5);
        })
      : from(["canvas", "raised"], (b) => b.raised()),
  "--button-fill-hover": ({ mode }) =>
    mode === "dark"
      ? legibleFrom(["canvas", "text"], (b, r) => {
          const label = text(b, r);
          return readableOn(mix(b.bubble(), label, 0.24), label, 4.5);
        })
      : legibleFrom(["canvas", "raised", "text"], (b, r) => {
          const label = text(b, r);
          return readableOn(mix(b.raised(), label, 0.08), label, 4.5);
        }),
  "--button-line": () => fixed((dark) => (dark ? "transparent" : `${ink(dark)}2e`)),
  "--text": () => legibleFrom(["text"], text),
  "--text-muted": () => legibleFrom(["muted"], (b, r) => r.legible(b.role("muted"), 5.15)),
  "--text-faint": () => legibleFrom(["muted"], (b, r) => r.legible(b.role("muted"), 4.62)),
  "--text-inverse": () => from(["canvas"], (b) => b.canvas()),
  "--accent": () => legibleFrom(["accent"], accent),
  "--accent-strong": () => legibleFrom(["accent"], (b, r) => mix(accent(b, r), b.ink, 0.18)),
  "--accent-soft": () => legibleFrom(["accent"], (b, r) => `${accent(b, r)}${soft(b.dark)}`),
  "--accent-line": () => legibleFrom(["accent"], accent),
  // The background when it reads on the accent; the accent is only what it is checked against.
  "--accent-on": () => ({
    base: ["canvas"],
    readable: ["accent", ...SURFACES],
    make: (b, r) => r.on(r.fill("accent", 4.66), b.canvas()),
  }),
  "--bubble-user": ({ bubbles }) =>
    bubbles === "neutral"
      ? legibleFrom(["text"], text)
      : // The accent only when the message fill is too near the background.
        {
          base: ["message"],
          readable: ["accent", ...SURFACES],
          make: (b, r) => r.message(b.role("message")),
        },
  "--bubble-user-text": ({ bubbles }) =>
    bubbles === "neutral"
      ? from(["canvas"], (b) => b.canvas())
      : {
          base: ["canvas"],
          readable: ["message", "accent", ...SURFACES],
          make: (b, r) => r.on(r.messageFill(), b.canvas()),
        },
  "--warn": () => legibleFrom(["warning"], warn),
  "--warn-soft": () => legibleFrom(["warning"], (b, r) => `${warn(b, r)}${soft(b.dark)}`),
  "--warn-line": () => legibleFrom(["warning"], (b, r) => `${warn(b, r)}${b.dark ? "6b" : "52"}`),
  "--danger": () => legibleFrom(["error"], danger),
  "--danger-soft": () => legibleFrom(["error"], (b, r) => `${danger(b, r)}${b.dark ? "1f" : "17"}`),
  "--danger-line": () => legibleFrom(["error"], (b, r) => `${danger(b, r)}${b.dark ? "6b" : "4d"}`),
  "--diff-add": () => legibleFrom(["accent"], (b, r) => `${accent(b, r)}${soft(b.dark)}`),
  "--diff-del": () => legibleFrom(["error"], (b, r) => `${danger(b, r)}${soft(b.dark)}`),
  ...Object.fromEntries(
    [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [
      `--chart-${i + 1}`,
      ({ mode }: PaintSide): Paint => ({
        base: [],
        readable: ["canvas"],
        make: (_, r) => r.chart(CHARTS[mode][i]!),
      }),
    ]),
  ),
  // In light, mixed from the text so a shadow keeps its hue; black in dark.
  "--shadow-button": ({ mode }) =>
    mode === "dark"
      ? fixed((dark) => `inset 0 0 0 1px ${ink(dark)}0f`)
      : legibleFrom(["text"], (b, r) => {
          const shade = text(b, r);
          return `0 0 0 1px ${shade}0f, 0 1px 2px ${shade}0f`;
        }),
  "--shadow-raised": ({ mode }) =>
    mode === "dark"
      ? fixed((dark) => `inset 0 0 0 1px ${ink(dark)}12, 0 4px 14px #00000066`)
      : legibleFrom(["text"], (b, r) => {
          const shade = text(b, r);
          return `0 0 0 1px ${shade}0f, 0 2px 8px ${shade}14`;
        }),
  "--shadow-pop": ({ mode }) =>
    mode === "dark"
      ? fixed((dark) => `inset 0 0 0 1px ${ink(dark)}12, 0 16px 44px #00000099`)
      : legibleFrom(["text"], (b, r) => {
          const shade = text(b, r);
          return `0 0 0 1px ${shade}0f, 0 12px 36px ${shade}29`;
        }),
  // Code's five groups: the interface color each borrows, unless a theme sets its own
  // (theme-overrides.ts, `CODE_BORROWS`).
  "--code-comment": () => legibleFrom(["muted"], (b, r) => r.legible(b.role("muted"), 4.62)),
  "--code-keyword": () => legibleFrom(["accent"], accent),
  "--code-string": () => legibleFrom(["warning"], warn),
  "--code-literal": () => legibleFrom(["error"], danger),
  "--code-name": () => legibleFrom(["text"], text),
};

/** Every colour a theme sets, in the order `themeTokens` gives them. */
export const PAINTED: readonly `--${string}`[] = Object.keys(PAINTS) as `--${string}`[];

/** What `token` is made from on `side`; undefined for a colour no theme sets. */
export function paintInputs(token: string, side: PaintSide): PaintInputs | undefined {
  const paint = PAINTS[token as `--${string}`]?.(side);
  return paint && { base: paint.base, readable: paint.readable };
}

/** What a colour read: the roles through each door. */
export type PaintReads = { base: Set<PaintRole>; readable: Set<PaintRole> };

/**
 * `token` made from `palette`, its reads through each door kept in `reads`. A read of a role the
 * colour hasn't stated for that door throws.
 */
function paint(
  token: `--${string}`,
  palette: Palette,
  side: PaintSide,
  memo: Memo,
  reads?: PaintReads,
): string {
  const stated = PAINTS[token]!(side);
  const dark = side.mode === "dark";
  const door =
    (allowed: readonly PaintRole[], kept: Set<PaintRole> | undefined, what: string): Role =>
    (role) => {
      if (!allowed.includes(role)) throw new Error(`${token} reads ${role}, not stated ${what}`);
      kept?.add(role);
      return palette[role];
    };
  const role = door(stated.base, reads?.base, "as made from");
  const base: Base = { ...surfaces(role, dark, memo), role, dark, ink: ink(dark) };
  const read = readability(door(stated.readable, reads?.readable, "as read on"), dark, memo);
  return stated.make(base, read);
}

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
  const memo: Memo = { legible: new Map() };
  const side = { mode, bubbles };
  return Object.fromEntries(PAINTED.map((token) => [token, paint(token, palette, side, memo)]));
}

/** What each colour read making `palette` on `side`, through each door: for the checks. */
export function paintReads(palette: Palette, side: PaintSide): Map<string, PaintReads> {
  const memo: Memo = { legible: new Map() };
  return new Map(
    PAINTED.map((token) => {
      const reads: PaintReads = { base: new Set(), readable: new Set() };
      paint(token, palette, side, memo, reads);
      return [token, reads];
    }),
  );
}
