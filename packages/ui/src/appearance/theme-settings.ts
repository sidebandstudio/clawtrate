import { readDrawing, type Drawing } from "./designer/drawing.ts";
import { ART_CONTRAST, type ArtContrast } from "./art-contrast.ts";
import type { Mode } from "./colour.ts";

// The choices shared by both appearances of a theme. A file names a choice, never a style.
export const SCENES = [
  "cape",
  "harbor",
  "alpine",
  "night",
  "city",
  "pines",
  "isle",
  "petals",
  "desert",
  "aurora",
  "peaks",
] as const;

export const LOOK = {
  font: ["sans", "rounded", "editorial", "mono"],
  density: ["compact", "regular", "airy"],
  shape: ["angular", "soft", "round"],
  composer: ["framed", "floating", "bar"],
  rail: ["stripe", "tile", "outline"],
  finish: ["paper", "glass", "solid"],
  depth: ["quiet", "balanced", "vivid"],
} as const;

export const LAYOUT = {
  frame: ["wings", "left", "right", "full"],
  shot: ["close", "wide"],
  effect: ["none", "pollen", "embers", "stars", "snow", "petals", "rain"],
  aura: ["none", "lantern", "northern", "glints"],
  motion: ["still", "slow", "lively"],
  emblem: ["none", "flower", "sun", "crescent", "leaf", "compass", "spark"],
  heading: ["sans", "serif", "rounded", "mono"],
  trim: ["quiet", "etched", "luminous"],
  composer: ["plain", "light", "art"],
} as const;

const FOCUS = ["leftFocus", "rightFocus", "heightFocus"] as const;
type Choices = Record<string, readonly string[]>;
type Selection<T extends Choices> = { [K in keyof T]: T[K][number] };
export type Scene = (typeof SCENES)[number];
export type Look = Selection<typeof LOOK>;
export const DEFAULT_LOOK: Look = {
  font: "rounded",
  density: "regular",
  shape: "round",
  composer: "floating",
  rail: "stripe",
  finish: "glass",
  depth: "balanced",
};
export const LOOK_FIELDS = [
  "depth",
  "font",
  "shape",
  "density",
  "finish",
  "composer",
  "rail",
] as const;

export type Layout = Selection<typeof LAYOUT> & Record<(typeof FOCUS)[number], number>;
/** Light or weather that moves beside the chat, as a layout's Atmosphere and Light name them. */
export type Alive = Pick<Layout, "effect" | "aura">;
export type ThemeSettings = {
  art?: Drawing;
  scene?: Scene;
  look?: Look;
  layout?: Layout;
  wallpaper?: string;
  /** A moving wallpaper's file on this device (#3353); `wallpaper` is its still frame. */
  wallpaperMotion?: string;
  wallpaperContrast?: ArtContrast;
  /**
   * Light or weather for each appearance that has one, moving Gentle beside the chat over the full
   * drawn scene, with no layout: a gallery theme's own, and a copy's kept from it. Only beside a
   * drawn scene, never a picture or a drawing.
   */
  alive?: Partial<Record<Mode, Alive>>;
  /**
   * Where the drawn scene's stars, clouds and small details fall: a copy keeps the seed its
   * original draws with, so changing its colours moves nothing. Only beside a drawn scene.
   */
  seed?: number;
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function selection<T extends Choices>(choices: T, input: Record<string, unknown>) {
  const result: Record<string, string> = {};
  for (const [key, options] of Object.entries(choices)) {
    const value = input[key];
    if (!Object.hasOwn(input, key) || typeof value !== "string" || !options.includes(value)) return;
    result[key] = value;
  }
  return result as Selection<T>;
}

function layoutOf(value: unknown, writing: boolean): Layout | undefined {
  if (!record(value)) return;
  const missingShot = !writing && !Object.hasOwn(value, "shot");
  if (Object.keys(value).length !== Object.keys(LAYOUT).length + FOCUS.length - Number(missingShot))
    return;
  const choices = selection(LAYOUT, missingShot ? { ...value, shot: "close" } : value);
  if (!choices) return;
  const focus = {} as Record<(typeof FOCUS)[number], number>;
  for (const key of FOCUS) {
    const n = value[key];
    if (
      !Object.hasOwn(value, key) ||
      typeof n !== "number" ||
      !Number.isInteger(n) ||
      n < 0 ||
      n > 100
    )
      return;
    focus[key] = n;
  }
  return { ...choices, ...focus };
}

const ALIVE = { effect: LAYOUT.effect, aura: LAYOUT.aura };

/** Each side named once, with exactly a known Atmosphere and Light, not both None; or nothing. */
function aliveOf(value: unknown): ThemeSettings["alive"] {
  if (!record(value)) return;
  const sides = Object.keys(value);
  if (!sides.length || sides.some((side) => side !== "light" && side !== "dark")) return;
  const alive: Partial<Record<Mode, Alive>> = {};
  for (const side of sides as Mode[]) {
    const each = value[side];
    if (!record(each) || Object.keys(each).length !== 2) return;
    const known = selection(ALIVE, each);
    // A still side is written by leaving it out.
    if (!known || (known.effect === "none" && known.aura === "none")) return;
    alive[side] = known;
  }
  return alive;
}

/** Read each setting independently. An unfamiliar choice leaves the rest of the theme usable. */
export function themeSettings(
  source: {
    art?: unknown;
    scene?: unknown;
    look?: unknown;
    layout?: unknown;
    wallpaper?: unknown;
    wallpaperMotion?: unknown;
    wallpaperContrast?: unknown;
    alive?: unknown;
    seed?: unknown;
  },
  mode: "read" | "write",
): ThemeSettings {
  const writing = mode === "write";
  const result: ThemeSettings = {};
  if (Object.hasOwn(source, "scene")) {
    const scene = SCENES.find((name) => name === source.scene);
    if (scene) result.scene = scene;
    else if (writing) throw new TypeError("Invalid theme scene");
  }
  if (Object.hasOwn(source, "look")) {
    const look = source.look;
    const known = record(look) && selection(LOOK, look);
    if (known && (!writing || Object.keys(look).length === Object.keys(LOOK).length))
      result.look = known;
    else if (writing) throw new TypeError("Invalid theme look");
  }
  if (Object.hasOwn(source, "layout")) {
    const layout = layoutOf(source.layout, writing);
    if (layout) result.layout = layout;
    else if (writing) throw new TypeError("Invalid theme layout");
  }
  if (Object.hasOwn(source, "wallpaper")) {
    if (typeof source.wallpaper === "string" && /^[a-f0-9]{64}$/.test(source.wallpaper))
      result.wallpaper = source.wallpaper;
    else if (writing) throw new TypeError("Invalid wallpaper id");
  }
  if (Object.hasOwn(source, "wallpaperMotion")) {
    // Only with its still frame: a reader that drops this shows that frame instead.
    const id = source.wallpaperMotion;
    if (result.wallpaper && typeof id === "string" && /^[a-f0-9]{64}$/.test(id))
      result.wallpaperMotion = id;
    else if (writing) throw new TypeError("Invalid moving wallpaper id");
  }
  if (Object.hasOwn(source, "art")) {
    const art = readDrawing(source.art);
    if (art && !result.wallpaper) result.art = art;
    else if (writing) throw new TypeError("Invalid theme drawing");
  }
  if (Object.hasOwn(source, "wallpaperContrast")) {
    const step = ART_CONTRAST.find((value) => value === source.wallpaperContrast);
    if (result.wallpaper && step) result.wallpaperContrast = step;
    else if (writing) throw new TypeError("Invalid wallpaper contrast");
  }
  if (Object.hasOwn(source, "alive")) {
    // All or nothing, and only over a drawn scene: never a picture or a drawing. A gallery theme's
    // own has no stored scene, so with none it is left out even on a write.
    const alive = aliveOf(source.alive);
    const drawn = !result.wallpaper && !result.art;
    if (alive && result.scene && drawn) result.alive = alive;
    else if (writing && (!alive || (result.scene && !drawn)))
      throw new TypeError("Invalid theme weather");
  }
  if (Object.hasOwn(source, "seed")) {
    // As light or weather: only over a drawn scene, and left out with none even on a write.
    const seed = source.seed;
    const known =
      typeof seed === "number" && Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff;
    const drawn = !result.wallpaper && !result.art;
    if (known && result.scene && drawn) result.seed = seed;
    else if (writing && (!known || (result.scene && !drawn)))
      throw new TypeError("Invalid theme seed");
  }
  return result;
}
