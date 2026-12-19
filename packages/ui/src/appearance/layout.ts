import { LAYOUT, type Alive, type Layout } from "./theme-settings.ts";

/** Where a scene starts before anyone frames it: both sides, close up, nothing moving. */
export const DEFAULT_LAYOUT: Layout = {
  frame: "wings",
  shot: "close",
  effect: "none",
  aura: "none",
  motion: "slow",
  emblem: "none",
  heading: "sans",
  trim: "quiet",
  composer: "plain",
  leftFocus: 16,
  rightFocus: 84,
  heightFocus: 40,
};

export const FOCUS = ["leftFocus", "rightFocus", "heightFocus"] as const;
type Choice = keyof typeof LAYOUT;

/** The Scene tab's rows, in order. */
export const SCENE_CHOICES = [
  "frame",
  "shot",
  "effect",
  "motion",
  "aura",
] as const satisfies readonly Choice[];
/** The rows the Interface tab adds once the theme has a scene layout. */
export const INTERFACE_CHOICES = [
  "heading",
  "emblem",
  "trim",
  "composer",
] as const satisfies readonly Choice[];

export const layoutNames: Record<Choice, string> = {
  shot: "Composition",
  frame: "Framing",
  effect: "Atmosphere",
  aura: "Light",
  motion: "Motion",
  heading: "Headings",
  emblem: "Motif",
  trim: "Edges",
  composer: "Message box",
};
export const focusNames: Record<(typeof FOCUS)[number], string> = {
  leftFocus: "Left subject",
  rightFocus: "Right subject",
  heightFocus: "Vertical focus",
};

const words: Record<string, string> = {
  close: "Close-up",
  wide: "Wide",
  wings: "Sides",
  left: "Left",
  right: "Right",
  full: "Full",
  still: "Off",
  slow: "Gentle",
  lively: "Lively",
  lantern: "Warm",
  northern: "Aurora",
  glints: "Glints",
  art: "Artwork",
  light: "Glow",
  plain: "Plain",
  sans: "Sans",
  rounded: "Rounded",
  serif: "Serif",
};
export function layoutValue(field: Choice, value: string) {
  if (field === "heading" && value === "mono") return "Monospace";
  return words[value] ?? value.slice(0, 1).toUpperCase() + value.slice(1);
}

/** How a layout frames its picture, with nothing washed over it; none without a layout. */
export type Framing = "sides" | "full";
export const framingOf = (layout: Layout | undefined): Framing | null =>
  layout ? (layout.frame === "full" ? "full" : "sides") : null;

export const changedLayout = (before: Layout, after: Layout) =>
  (Object.keys(DEFAULT_LAYOUT) as (keyof Layout)[]).some((key) => before[key] !== after[key]);

/**
 * What Adjust's Scene tab gives a theme, from where the tab `start`ed and the rows `chosen`: the
 * layout to preview and save, if any. A theme with a layout (`framed`) keeps one. One with none
 * gets one for any Scene change, except on a side where its own light or weather already moves:
 * there Atmosphere and Light changed alone, with nothing else, change only that side's own
 * (`own`) over its whole picture, and both None (`null`) stops it.
 */
export function sceneDraft(
  start: Layout,
  chosen: Layout,
  framed: boolean,
): { layout?: Layout; own?: Alive | null } {
  if (framed) return { layout: chosen };
  if (!changedLayout(start, chosen)) return {};
  const moving = start.effect !== "none" || start.aura !== "none";
  const { effect, aura } = chosen;
  if (!moving || changedLayout({ ...start, effect, aura }, chosen)) return { layout: chosen };
  return { own: effect === "none" && aura === "none" ? null : { effect, aura } };
}

// Motif shapes are drawn by the app. A theme names one; it never carries a path.
const EMBLEMS: Record<Layout["emblem"], string> = {
  none: "",
  flower:
    "M12 12C3 -1 21 -1 12 12M12 12C25 3 25 21 12 12M12 12C3 25 21 25 12 12M12 12C-1 3 -1 21 12 12M12 12L20 4M12 12L4 20M12 12L4 4M12 12L20 20",
  spark: "M12 1Q12 12 23 12Q12 12 12 23Q12 12 1 12Q12 12 12 1Z",
  crescent: "M19 17A9 9 0 0 1 8 4A9 9 0 1 0 19 17Z",
  sun: "M17 12A5 5 0 1 1 7 12A5 5 0 0 1 17 12M12 1V4M12 20V23M1 12H4M20 12H23M4 4L6 6M18 18L20 20M20 4L18 6M6 18L4 20",
  leaf: "M6 18C1 5 14 6 21 2C21 14 17 21 6 18M3 22Q8 14 16 9M7 17L8 12",
  compass: "M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12M17 6L14 14L7 18L10 10Z",
};

type Marked = {
  dataset: Record<string, string | undefined>;
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
};

/**
 * Mark the page with a layout's choices, or clear them all. With no layout, a gallery theme's own
 * light or weather (`alive`) is marked alone, at Gentle: it moves beside the chat over the full
 * picture, and nothing else of a layout applies.
 */
export function styleLayout(root: Marked, layout: Layout | null, alive: Alive | null = null) {
  const { dataset, style } = root;
  const marks: Partial<Record<Choice, string>> | null =
    layout ?? (alive && { ...alive, motion: DEFAULT_LAYOUT.motion });
  for (const key of Object.keys(LAYOUT) as Choice[]) {
    const name = "scene" + key[0]!.toUpperCase() + key.slice(1);
    const value = marks?.[key];
    if (!value) delete dataset[name];
    else if (dataset[name] !== value) dataset[name] = value;
  }
  if (layout || !alive) delete dataset.sceneAlive;
  else if (dataset.sceneAlive !== "") dataset.sceneAlive = "";
  if (layout && layout.emblem !== "none") {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${EMBLEMS[layout.emblem]}" fill="none" stroke="black" stroke-linecap="round" stroke-width="1.6"/></svg>`;
    style.setProperty("--scene-emblem", `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
  } else style.removeProperty("--scene-emblem");
  styleFocus(style, layout);
}

/** The still leaving keeps the same horizontal and vertical crop as the live picture. */
export function styleFocus(style: Marked["style"], layout: Layout | null) {
  for (const key of FOCUS) {
    const name = "--scene-" + key.replace("Focus", "");
    if (!layout) {
      style.removeProperty(name);
      style.removeProperty(name + "-wide");
      continue;
    }
    style.setProperty(name, layout[key] + "%");
    if (key === "heightFocus") continue;
    // A wide shot keeps the outside edge in frame at usual focal points, with
    // finer control near each border.
    const n = layout[key] / 100;
    style.setProperty(name + "-wide", 100 * (key === "leftFocus" ? n * n : 1 - (1 - n) ** 2) + "%");
  }
}

/** A picture this app made or checked, as a CSS image. Anything else is no image. */
export function pictureUrl(data: string | undefined) {
  // A PNG or JPEG's bytes, or a moving wallpaper's address on this page (#3353), which only the
  // page itself can make: nothing in either can close the CSS address it is written into.
  return data &&
    (/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(data) ||
      /^blob:https?:\/\/[A-Za-z0-9.:[\]-]+\/[A-Za-z0-9-]+$/.test(data))
    ? `url("${data}")`
    : undefined;
}
