// Whatever colours a theme brings, the app paints it readable. Each palette arrives the two ways a
// theme can arrive (as a designer's answer and as an imported file), is kept by the store and
// painted in light and dark with both message styles, and every pair of what is read on what it is
// read on meets the floor painting gives it. The palettes are a fixed, seeded set: the same on
// every run.
import { describe, expect, it } from "vitest";
import {
  contrastOf,
  DARK_BELOW,
  hexOf,
  luminanceOf,
  mix,
  type Mode,
} from "../src/appearance/colour.ts";
import { readTheme } from "../src/appearance/designer/answer.ts";
import { storeHost } from "../src/appearance/designer/store-host.ts";
import { editorColors } from "../src/appearance/editor-colors.ts";
import type { Bubbles } from "../src/appearance/paint.ts";
import { createAppearanceStore, type AppearanceHost } from "../src/appearance/store.ts";
import { FILE_COLOURS } from "../src/appearance/theme-file.ts";
import { THEMES } from "../src/appearance/themes.ts";

/** A theme file's ten colours for one appearance; a designer's answer carries the first six. */
type Ten = Record<(typeof FILE_COLOURS)[number][0], string>;
type Case = { name: string; light: Ten; dark: Ten };

/**
 * The floors painting holds each colour to on every surface it is read on (paint.ts, `legible`).
 * Written out here on purpose: a lower floor in painting must turn this test red. Each is met in
 * full, with no margin: painting moves a colour until its 8-bit value reaches the floor.
 */
const FLOORS = {
  "--text": 6.3,
  "--text-muted": 5.15,
  "--text-faint": 4.62,
  "--accent": 4.66,
  "--warn": 4.6,
  "--danger": 4.6,
} as const;

/** The surfaces text and the coloured roles are read on. */
const SURFACES = ["--bg", "--bg-rail", "--bg-raised", "--bg-bubble", "--bg-inset"] as const;

/**
 * What reads on a fill (the accent, or the person's own message) is the background when it clears
 * 5:1, else black or white, whichever reads better. Black and white read alike on a fill of
 * luminance `DARK_BELOW`, where each gives this; on any other fill the better one gives more.
 */
const ON_FILL = (DARK_BELOW + 0.05) / 0.05;

const KEYS = FILE_COLOURS.map(([key]) => key);

const all = (colour: string): Ten => Object.fromEntries(KEYS.map((key) => [key, colour])) as Ten;

/** A deterministic stream of numbers in [0, 1), from `seed` (mulberry32). */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const next = seeded(0x5eed_c0de);
const colour = () =>
  hexOf({ r: Math.floor(next() * 256), g: Math.floor(next() * 256), b: Math.floor(next() * 256) });
const ten = (): Ten => Object.fromEntries(KEYS.map((key) => [key, colour()])) as Ten;

/** The hard cases, each by name. */
const HARD: Case[] = [
  ...["#000000", "#ffffff", "#777777", "#757575", "#ff0000", "#00ff00", "#0000ff", "#ffff00"].map(
    (c) => ({ name: `every role ${c}`, light: all(c), dark: all(c) }),
  ),
  {
    name: "text equal to the background",
    light: { ...all("#3a6ea5"), background: "#f7f3ea", text: "#f7f3ea" },
    dark: { ...all("#3a6ea5"), background: "#101828", text: "#101828" },
  },
  {
    name: "a light background on the dark side",
    light: { ...all("#2a6fc9"), background: "#ffffff", text: "#111111" },
    dark: { ...all("#2a6fc9"), background: "#ffffff", sidebar: "#f4f4f4", text: "#111111" },
  },
  {
    name: "a dark background on the light side",
    light: { ...all("#2a6fc9"), background: "#000000", sidebar: "#0b0b0b", text: "#eeeeee" },
    dark: { ...all("#2a6fc9"), background: "#000000", text: "#eeeeee" },
  },
  {
    name: "the accent equal to the background",
    light: { ...all("#111111"), background: "#f7f3ea", accent: "#f7f3ea", messages: "#f7f3ea" },
    dark: { ...all("#eeeeee"), background: "#101828", accent: "#101828", messages: "#101828" },
  },
  {
    name: "a mid-grey background where black and white read alike",
    light: { ...all("#767676"), background: "#767676" },
    dark: { ...all("#767676"), background: "#767676" },
  },
];

/** How many seeded palettes: enough to spread over every kind of colour, run in a second or two. */
const SEEDED = 200;

const ORDINARY: Case[] = Array.from({ length: SEEDED }, (_, i) => ({
  name: `seeded palette ${i + 1}`,
  light: ten(),
  dark: ten(),
}));

/** A page and device of its own for one theme. */
function page() {
  const storage = new Map<string, string>();
  const style = new Map<string, string>();
  const host: AppearanceHost = {
    read: (key) => storage.get(key) ?? null,
    write: (key, value) => {
      if (value === null) storage.delete(key);
      else storage.set(key, value);
    },
    search: () => "",
    systemLight: () => false,
    onSystemChange: () => () => {},
    root: () => ({
      dataset: {},
      style: {
        setProperty: (name, value) => void style.set(name, value),
        removeProperty: (name) => void style.delete(name),
      },
    }),
  };
  const store = createAppearanceStore(host);
  store.start();
  return { store, style };
}

/** The colours a theme kept in `store` is painted with, in each appearance and message style. */
function painted(store: ReturnType<typeof page>["store"], style: Map<string, string>) {
  const out: Array<{ mode: Mode; bubbles: Bubbles; tokens: Record<string, string> }> = [];
  for (const mode of ["light", "dark"] as const)
    for (const bubbles of ["accent", "neutral"] as const) {
      store.chooseMode(mode);
      store.chooseBubbles(bubbles);
      out.push({ mode, bubbles, tokens: Object.fromEntries(style) });
    }
  return out;
}

/** As a designer's answer: read as the designer reads one, then kept as the designer keeps it. */
function asDesigned(theme: Case) {
  const six = (side: Ten) => {
    const { background, sidebar, accent, messages, text, secondary } = side;
    return { background, sidebar, accent, messages, text, secondary };
  };
  const answer = readTheme({ name: "Test", light: six(theme.light), dark: six(theme.dark) });
  if (answer === undefined) throw new Error(`${theme.name}: the designer read no theme`);
  const { store, style } = page();
  const kept = storeHost(store).keep(answer);
  if ("refused" in kept) throw new Error(`${theme.name}: ${kept.refused}`);
  return painted(store, style);
}

/** As an imported file, with both appearances and all ten colours. */
function asImported(theme: Case) {
  const file = { version: 1, name: "Test", appearance: "dark", colors: theme.dark };
  const { store, style } = page();
  const done = store.importTheme(JSON.stringify({ ...file, variants: { light: theme.light } }));
  if (!done.ok) throw new Error(`${theme.name}: ${done.line}`);
  return painted(store, style);
}

/** Every pair that falls short of its floor, as words, so a failure names it. */
function shortfalls(tokens: Record<string, string>, bubbles: Bubbles): string[] {
  const short: string[] = [];
  const check = (what: string, fore: string, back: string, floor: number) => {
    // Nothing painted means the theme wasn't the one painted: that is a failure too.
    if (tokens[fore] === undefined || tokens[back] === undefined)
      return void short.push(`${what}: not painted`);
    const ratio = contrastOf(tokens[fore], tokens[back]);
    if (!(ratio >= floor)) short.push(`${what}: ${ratio.toFixed(3)} < ${floor}`);
  };
  for (const [fore, floor] of Object.entries(FLOORS))
    for (const back of SURFACES) check(`${fore} on ${back}`, fore, back, floor);
  check("--text-inverse on --bg-inverse", "--text-inverse", "--bg-inverse", FLOORS["--text"]);
  check("--accent-on on --accent", "--accent-on", "--accent", ON_FILL);
  // Neutral messages are the text colour with the background on it: the text's floor holds.
  check(
    "--bubble-user-text on --bubble-user",
    "--bubble-user-text",
    "--bubble-user",
    bubbles === "neutral" ? FLOORS["--text"] : ON_FILL,
  );
  check("--text on --button-fill", "--text", "--button-fill", 4.5);
  check("--text on --button-fill-hover", "--text", "--button-fill-hover", 4.5);
  if (tokens["--bg-bubble"] !== undefined && tokens["--text"] !== undefined) {
    const label = tokens["--button-disabled-label"] ?? tokens["--text-muted"];
    if (label === undefined) short.push("disabled button label: not painted");
    else {
      const fill = mix(tokens["--bg-bubble"], tokens["--text"], 0.1);
      const ratio = contrastOf(label, fill);
      if (!(ratio >= 4.5)) short.push(`disabled button label: ${ratio.toFixed(3)} < 4.5`);
    }
  }
  return short;
}

it("#3716: contrast keeps fractional channels when a colour falls between two byte values", () => {
  const grey = (value: number) => luminanceOf({ r: value, g: value, b: value });
  expect(grey(10)).toBeCloseTo(10 / 255 / 12.92, 14);
  expect(grey(10.1)).toBeCloseTo(((10.1 / 255 + 0.055) / 1.055) ** 2.4, 14);
  expect(grey(10.1)).toBeGreaterThan(grey(10));
  expect(grey(10.1)).toBeLessThan(grey(11));
});

it("#3447: editing Background or Text keeps button labels readable at rest, hovered and disabled, while untouched built-in themes keep their colors", () => {
  const clawtrate = THEMES.find((theme) => theme.id === "clawtrate")!;
  const { store, style } = page();
  store.chooseMode("dark");

  for (const theme of THEMES) {
    store.chooseTheme(theme.id, "dark");
    expect(style.has("--button-disabled-label"), theme.id).toBe(false);
  }

  // An unedited copy of dark Clawtrate keeps its untouched colors.
  store.previewTheme(
    { id: "", name: "Clawtrate 2", light: clawtrate.light, dark: clawtrate.dark },
    "dark",
  );
  expect(style.has("--button-disabled-label")).toBe(false);

  const editor = editorColors(clawtrate.dark, { mode: "dark", bubbles: "accent" });
  for (const [token, color] of [
    ["--bg", "#ffffff"],
    ["--text", "#000000"],
    ["--text", "#ffffff"],
  ] as const) {
    const edited = editor.edit(token, color);
    store.previewTheme(
      { id: "", name: "Clawtrate 2", light: clawtrate.light, dark: edited },
      "dark",
    );
    const tokens = Object.fromEntries(style);
    const label = `${token} ${color}`;
    expect(
      contrastOf(tokens["--text"]!, tokens["--button-fill"]!),
      `${label} rest`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastOf(tokens["--text"]!, tokens["--button-fill-hover"]!),
      `${label} hover`,
    ).toBeGreaterThanOrEqual(4.5);
    const disabledFill = mix(tokens["--bg-bubble"]!, tokens["--text"]!, 0.1);
    const disabledFg = tokens["--button-disabled-label"] ?? tokens["--text-muted"]!;
    expect(contrastOf(disabledFg, disabledFill), `${label} disabled`).toBeGreaterThanOrEqual(4.5);
  }
});

const cases = [...HARD, ...ORDINARY];

describe("F-774: a theme's contrast, whatever its colours", () => {
  it("covers the hard cases and a fixed seeded set", () => {
    expect(cases).toHaveLength(HARD.length + SEEDED);
    // The same set on every run.
    expect([ORDINARY[0]!.light.background, ORDINARY.at(-1)!.dark.error]).toEqual([
      "#9e924b",
      "#4eaa4f",
    ]);
    expect(ON_FILL).toBeCloseTo(4.58, 5);
  });

  for (const [way, arrive] of [
    ["designed", asDesigned],
    ["imported", asImported],
  ] as const) {
    it.each(HARD)(`$name, ${way}: every pair meets its floor in light and dark`, (theme) => {
      for (const { mode, bubbles, tokens } of arrive(theme))
        expect(shortfalls(tokens, bubbles), `${mode}, ${bubbles} messages`).toEqual([]);
    });

    it(`${ORDINARY.length} seeded palettes, ${way}: every pair meets its floor in light and dark`, () => {
      const short: string[] = [];
      for (const theme of ORDINARY)
        for (const { mode, bubbles, tokens } of arrive(theme))
          for (const line of shortfalls(tokens, bubbles))
            short.push(`${theme.name}, ${mode}, ${bubbles} messages: ${line}`);
      expect(short).toEqual([]);
    });
  }
});
