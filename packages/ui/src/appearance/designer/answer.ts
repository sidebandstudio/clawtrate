// The theme designer's question and its answer. The answer is data from outside, like an imported
// file: nothing of it is painted or kept until each colour has been read and written again here,
// as a six-digit hex, and its name cleaned. No string from it ever reaches a style.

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
export function themeQuestion(words: string, refining?: DesignedTheme): string {
  const asked = words.trim();
  if (refining === undefined) return asked;
  return `${asked}\n\nThe theme in use now:\n${JSON.stringify(refining)}`;
}

/** `#rgb` or `#rrggbb`, with or without its `#`, as `#rrggbb` written here; else undefined. */
export function hexOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const body = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())?.[1];
  if (body === undefined) return undefined;
  const full = body.length === 3 ? [...body].map((digit) => digit + digit).join("") : body;
  // Written from the number, not copied: nothing but six hex digits can come out.
  return `#${Number.parseInt(full, 16).toString(16).padStart(6, "0")}`;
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

function coloursOf(value: unknown): ThemeColours | undefined {
  if (!isRecord(value)) return undefined;
  const read: Partial<ThemeColours> = {};
  for (const key of COLOUR_KEYS) {
    const hex = hexOf(value[key]);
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
