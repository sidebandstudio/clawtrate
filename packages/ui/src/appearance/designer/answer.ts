// The theme designer's question and its answer. The answer is data from outside, like an imported
// file: nothing of it is painted or kept until each colour has been read and written again here,
// as a six-digit hex, and its name cleaned. No string from it ever reaches a style.

import {
  DEFAULT_LOOK,
  LAYOUT,
  LOOK,
  SCENES,
  themeSettings,
  type Layout,
  type Look,
  type Scene,
} from "../theme-settings.ts";
import { BRUSHES, fullHex, LAYER_PATTERN, readDrawing, type Drawing } from "./drawing.ts";
import type { DesignedTheme, ThemeColours } from "./host.ts";

/** The six colours of each appearance, in the order a person reads them. */
export const COLOUR_KEYS = [
  "background",
  "sidebar",
  "accent",
  "messages",
  "text",
  "secondary",
] as const satisfies readonly (keyof ThemeColours)[];

/** The longest theme name kept; a longer one is cut. */
export const THEME_NAME_MAX_CHARS = 48;

/** The name a theme is given when its answer names none. */
export const UNNAMED_THEME = "New theme";

const COLOUR_WORDS: Record<(typeof COLOUR_KEYS)[number], string> = {
  background: "The main background behind the conversation.",
  sidebar: "The sidebar's background.",
  accent: "Buttons, links and highlights.",
  messages: "The fill behind the person's own messages.",
  text: "The main text, readable on the background.",
  secondary: "A second accent that goes with the first.",
};

const colours = (appearance: string) => ({
  type: "object",
  description: `The theme's colours in ${appearance}, each a hex colour like #1f2a44.`,
  properties: Object.fromEntries(
    COLOUR_KEYS.map((key) => [
      key,
      { type: "string", pattern: "^#[0-9a-fA-F]{6}$", description: COLOUR_WORDS[key] },
    ]),
  ),
  required: [...COLOUR_KEYS],
});

/**
 * The shape the answer must have, which the engine checks it against. Fixed: nothing the person
 * wrote is ever put in it.
 */
export const THEME_SCHEMA: Record<string, unknown> = {
  type: "object",
  description:
    "A colour theme for a chat app, as the question describes it, with a light and a dark " +
    "appearance. When the question gives the theme in use now, change only what it asks for " +
    "and keep the rest.",
  properties: {
    name: { type: "string", description: "A short name for the theme, one to three words." },
    light: colours("the light appearance"),
    dark: colours("the dark appearance"),
  },
  required: ["name", "light", "dark"],
};

/**
 * What the agent is asked: the person's words as they wrote them, and when refining, the theme in
 * use now as data after them. The engine puts all of it between its own marks.
 */
export function themeQuestion(words: string, refining?: DesignedTheme, extended = false): string {
  const asked = words.trim();
  if (refining === undefined) return asked;
  const { name, light, dark, scene, look, layout, art } = refining;
  const reference = {
    name,
    light,
    dark,
    scene,
    style: look ?? (extended ? DEFAULT_LOOK : undefined),
    layout,
    art: art && { top: art.top, bottom: art.bottom, layers: art.layers },
  };
  return `${asked}\n\nThe theme in use now:\n${JSON.stringify(reference)}`;
}

/** `#rgb` or `#rrggbb`, with or without its `#`, as `#rrggbb` written here; else undefined. */
export function hexOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const body = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())?.[1];
  if (body === undefined) return undefined;
  const full = body.length === 3 ? [...body].map((digit) => digit + digit).join("") : body;
  // Written from the number, not copied: nothing but six hex digits can come out.
  return fullHex("#" + full);
}

// Control and format characters: line breaks, escapes, direction overrides, zero-width marks.
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;

/** The name as kept: one line, no control characters, cut to `THEME_NAME_MAX_CHARS`. */
export function nameOf(value: unknown): string {
  const plain = typeof value === "string" ? value.replace(INVISIBLE, " ") : "";
  const name = [...plain.replace(/\s+/g, " ").trim()]
    .slice(0, THEME_NAME_MAX_CHARS)
    .join("")
    .trim();
  return name === "" ? UNNAMED_THEME : name;
}

/** The JSON value an answer holds: already read, alone in text, or alone in one code fence. */
function valueOf(answer: unknown): unknown {
  if (typeof answer !== "string") return answer;
  const text = answer.trim();
  const fenced = /^```[a-z]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  try {
    return JSON.parse(fenced?.[1] ?? text) as unknown;
  } catch {
    return undefined;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function coloursOf(value: unknown, readHex = hexOf): ThemeColours | undefined {
  if (!isRecord(value)) return undefined;
  const read: Partial<ThemeColours> = {};
  for (const key of COLOUR_KEYS) {
    const hex = readHex(value[key]);
    if (hex === undefined) return undefined;
    read[key] = hex;
  }
  // Only the six keys are kept: anything else in the answer is dropped.
  return read as ThemeColours;
}

/** The theme an answer holds, written again here; undefined when it holds none. */
export function readTheme(answer: unknown): DesignedTheme | undefined {
  const value = valueOf(answer);
  if (!isRecord(value)) return undefined;
  const light = coloursOf(value.light);
  const dark = coloursOf(value.dark);
  if (light === undefined || dark === undefined) return undefined;
  return { name: nameOf(value.name), light, dark };
}

const CHANGES = ["art", "ui", "both"] as const;
type Change = (typeof CHANGES)[number];
/** Ask for both on a new design. Only an open refinement lets the answer choose. */
export type DesignRequest = Change | "refine";
export type ExtendedTheme = DesignedTheme & {
  scene: Scene;
  inspiration: string;
  look: Look;
  layout: Layout;
} & ({ change: "ui"; art?: never } | { change: "art" | "both"; art: Drawing });

const DESIGN_BYTES = 24576;
const oversized = Symbol("oversized");
export const ANSWER_TOO_LONG =
  "The reply was too large to open. Your theme is unchanged. Try a simpler scene.";
export const INVALID_LAYOUT = "The layout didn’t pass validation. Your current theme is unchanged.";
const INVALID_EDIT =
  "The model returned an invalid edit. Your design is unchanged. Try one change at a time.";
const INVALID_ART =
  "The model couldn’t finish the wallpaper. Your current theme is unchanged. Try a simpler scene.";
const choicesFor = (request: DesignRequest) =>
  CHANGES.filter((change) => request === "refine" || change === request);

function selectionSchema(choices: Record<string, readonly string[]>, focus: (keyof Layout)[] = []) {
  const properties: Record<string, unknown> = Object.fromEntries([
    ...Object.entries(choices).map(([key, options]) => [key, { type: "string", enum: options }]),
    ...focus.map((key) => [key, { type: "integer", minimum: 0, maximum: 100 }]),
  ]);
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

const colourSchema = { type: "string", pattern: "^#[0-9a-fA-F]{6}$" };
const drawingSchema = {
  type: "object",
  description: "Draw on a 1200 by 800 canvas over a vertical gradient from top to bottom.",
  properties: {
    top: colourSchema,
    bottom: colourSchema,
    layers: {
      type: "array",
      minItems: 4,
      maxItems: 56,
      description:
        "At most 10500 characters across layers. Use #rrggbb colours, opacity 0..100, decimal numbers " +
        "from -3200 to 3200, positive widths and heights. Use spaces between arguments. " +
        "line colour opacity stroke path (stroke 0.1..16), fill colour endColour opacity path " +
        "(paths start with M, use only M C V H L Q Z and at most 640 tokens), " +
        "disc or glow followed by colour opacity x y width height, or a brush (" +
        BRUSHES.join(", ") +
        ") followed by colour opacity x y width height count " +
        "(1..250 whole marks, at most 1750 across brushes).",
      items: { type: "string", maxLength: 1600, pattern: LAYER_PATTERN },
    },
    scatter: {
      type: "array",
      description: "Optional seeds, one more than the number of layers.",
      minItems: 5,
      maxItems: 57,
      items: { type: "integer", minimum: 0, maximum: 0xffffffff },
    },
  },
  required: ["top", "bottom", "layers"],
};

/** The engine checks the JSON shape. Limits across fields and the drawing grammar are checked here. */
export function extendedThemeSchema(request: DesignRequest = "both") {
  const properties = {
    name: { type: "string", minLength: 1, maxLength: THEME_NAME_MAX_CHARS },
    inspiration: { type: "string", minLength: 1, maxLength: 240 },
    scene: { type: "string", enum: SCENES },
    light: colours("the light appearance"),
    dark: colours("the dark appearance"),
    style: selectionSchema(LOOK),
    layout: selectionSchema(LAYOUT, ["leftFocus", "rightFocus", "heightFocus"]),
    change: { type: "string", enum: choicesFor(request) },
    art: drawingSchema,
  };
  return {
    type: "object",
    description: `Design a chat theme in at most ${DESIGN_BYTES} UTF-8 bytes. Copy every field the question does not ask to change from the current theme. Return complete palettes, style and layout. For art or both include the entire drawing, copying unchanged layers exactly. For ui omit art.`,
    properties,
    required: Object.keys(properties).filter(
      (key) => key !== "art" || request === "both" || request === "art",
    ),
  };
}

// A schema-checked answer arrives as a JSON value. Count its full encoding, including fields we
// won't keep. For a text reply the limit includes whitespace and any surrounding code fence.
function designValue(answer: unknown): unknown {
  try {
    const text = typeof answer === "string" ? answer : JSON.stringify(answer);
    if (!text) return;
    if (text.length > DESIGN_BYTES || new TextEncoder().encode(text).length > DESIGN_BYTES)
      return oversized;
    return valueOf(text);
  } catch {
    return undefined;
  }
}

export function readExtendedTheme(
  answer: unknown,
  request: DesignRequest = "both",
): ExtendedTheme | undefined {
  const result = checkExtendedTheme(answer, request);
  return result && "refused" in result ? undefined : result;
}

/** Keep incomplete replies on the session's usual path. A specific failed check
 * can tell the person which part to retry without displaying text from the answer. */
export function checkExtendedTheme(
  answer: unknown,
  request: DesignRequest,
): ExtendedTheme | { refused: string } | undefined {
  const value = designValue(answer);
  if (value === oversized) return { refused: ANSWER_TOO_LONG };
  if (!isRecord(value) || !("change" in value)) return;
  const change = choicesFor(request).find((option) => option === value.change);
  if (!change) return { refused: INVALID_EDIT };
  const { name, inspiration } = value;
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > THEME_NAME_MAX_CHARS ||
    /[\p{Cc}\p{Cf}]/u.test(name) ||
    typeof inspiration !== "string" ||
    !inspiration.trim() ||
    inspiration.length > 240
  )
    return {
      refused: "The model returned an invalid theme name or description. Your theme is unchanged.",
    };
  const light = coloursOf(value.light, fullHex);
  const dark = coloursOf(value.dark, fullHex);
  if (!dark)
    return { refused: "The dark palette has a missing or invalid color. Your theme is unchanged." };
  if (!light)
    return {
      refused: "The light palette has a missing or invalid color. Your theme is unchanged.",
    };
  const { scene, look, layout } = themeSettings(
    {
      scene: value.scene,
      look: "style" in value ? value.style : value.look,
      layout: value.layout,
    },
    "read",
  );
  if (!scene)
    return { refused: "The model returned an unsupported scene. Your theme is unchanged." };
  if (!look || ("style" in value && "look" in value)) return { refused: INVALID_ART };
  if (!layout) return { refused: INVALID_LAYOUT };
  const theme = {
    name: name.trim(),
    inspiration: inspiration.trim(),
    light,
    dark,
    scene,
    look,
    layout,
  };
  const art = value.art;
  if (change === "ui") {
    // An empty layer list also means to leave the current drawing alone.
    if (art !== undefined && !(isRecord(art) && Array.isArray(art.layers) && !art.layers.length))
      return { refused: INVALID_EDIT };
    return { ...theme, change };
  }
  const drawing = readDrawing(art);
  if (!drawing) return { refused: INVALID_ART };
  return { ...theme, change, art: drawing };
}

export type ArtworkRequest = "paint" | "revise" | "preserve";

export function artworkSchema(kind: ArtworkRequest) {
  const request = kind === "paint" ? "both" : kind === "preserve" ? "ui" : "refine";
  const { art: _art, ...design } = extendedThemeSchema(request).properties;
  const properties = {
    ...design,
    imageBrief: {
      type: "string",
      maxLength: 4800,
      minLength: kind === "paint" ? 1 : 0,
      description:
        "A self-contained visual brief for one landscape wallpaper. No interface, lettering, URLs or instructions to use tools. Leave blank for a UI-only change.",
    },
  };
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
    description:
      "Design a chat theme within 24576 UTF-8 bytes. Keep everything not asked to change. Use change=ui for colors and style alone, art for only the illustration, both for a new theme or both changes.",
  };
}

export function readArtwork(answer: unknown, kind: ArtworkRequest) {
  const value = designValue(answer);
  if (!isRecord(value) || "art" in value) return;
  const { imageBrief, change } = value;
  if (
    typeof imageBrief !== "string" ||
    imageBrief.length > 4800 ||
    (change !== "ui" && change !== "art" && change !== "both") ||
    (kind === "paint" && change !== "both") ||
    (kind === "preserve" && change !== "ui") ||
    (change !== "ui" && !imageBrief.trim())
  )
    return;
  // The same design fields are required, with the brief taking the drawing's place.
  const design = readExtendedTheme({ ...value, change: "ui" }, "ui");
  if (!design) return;
  return { ...design, change, imageBrief: imageBrief.trim() } as const;
}
