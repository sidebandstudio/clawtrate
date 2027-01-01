// Every gallery theme gives every colour the app uses (the 27 the iPhone shares and the desktop's
// own), in light and dark, and its text reads on the surfaces it is drawn on.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHARED_COLOR_TOKENS } from "../../../apps/mobile/src/theme/tokens.ts";
import { contrastOf, hexOf, mix } from "../src/appearance/colour.ts";
import { themeTokens } from "../src/appearance/paint.ts";
import { CODE_BORROWS } from "../src/appearance/paint-tokens.ts";
import { wallpaperColours } from "../src/appearance/scene.ts";
import { DEFAULT_BACKGROUND } from "../src/appearance/store.ts";
import { over as composite, themeColors } from "../src/appearance/theme-overrides.ts";
import { DEFAULT_THEME_ID, THEMES } from "../src/appearance/themes.ts";

const css = readFileSync(join(import.meta.dirname, "../src/styles/tokens.css"), "utf8");

/** The custom properties in the first block whose selector is `selector`. */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  return Object.fromEntries(
    [...css.slice(open + 1, close).matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [
      `--${m[1]}`,
      m[2]!.trim(),
    ]),
  );
}

const DARK = block(':root[data-theme="dark"]');
const LIGHT = block(':root[data-theme="light"]');

function over(color: string, ground: string): string {
  if (color.startsWith("rgba(")) {
    const [r, g, b, alpha] = color.slice(5, -1).split(",").map(Number);
    return mix(ground, hexOf({ r: r!, g: g!, b: b! }), alpha!);
  }
  return composite(color, ground);
}

const cases = THEMES.filter((theme) => theme.id !== DEFAULT_THEME_ID).flatMap((theme) =>
  (["light", "dark"] as const).flatMap((mode) =>
    (["accent", "neutral"] as const).map((bubbles) => ({
      name: `${theme.name} ${mode}, ${bubbles} messages`,
      tokens: themeTokens(theme[mode], mode, bubbles),
    })),
  ),
);

describe("a theme's colours", () => {
  it("are the stylesheet's own colours in both appearances", () => {
    expect(Object.keys(LIGHT).sort()).toEqual(Object.keys(DARK).sort());
    for (const token of SHARED_COLOR_TOKENS) expect(DARK).toHaveProperty(`--${token}`);
    expect(DEFAULT_BACKGROUND).toEqual({ dark: DARK["--bg"], light: LIGHT["--bg"] });
  });

  it.each(cases)("$name: a value for every colour the app uses", ({ tokens }) => {
    // The stylesheet leaves code's own colors out: where a theme sets none, code takes the color
    // it borrows at the place it is drawn.
    const code = Object.keys(CODE_BORROWS);
    expect(
      Object.keys(tokens)
        .filter((name) => !code.includes(name))
        .sort(),
    ).toEqual(Object.keys(DARK).sort());
    for (const name of code) expect(DARK).not.toHaveProperty(name);
    for (const [name, value] of Object.entries(tokens)) {
      if (name.startsWith("--shadow")) expect(value).toMatch(/^[\w #.,-]+$/);
      else expect(`${name}: ${value}`).toMatch(/: (#[0-9a-f]{6}([0-9a-f]{2})?|transparent)$/);
    }
  });

  it.each(cases)("$name: text reads on what it is drawn on", ({ tokens: t }) => {
    const bg = t["--bg"]!;
    const surfaces = [
      bg,
      t["--bg-rail"]!,
      t["--bg-raised"]!,
      t["--bg-bubble"]!,
      t["--bg-inset"]!,
      over(t["--bg-hover"]!, bg),
      over(t["--bg-selected"]!, bg),
    ];
    for (const surface of surfaces) {
      expect(contrastOf(t["--text"]!, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(t["--text-muted"]!, surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(t["--text-faint"]!, surface)).toBeGreaterThanOrEqual(4.5);
    }
    for (const color of ["--accent", "--warn", "--danger"])
      expect(contrastOf(t[color]!, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastOf(t["--accent-on"]!, t["--accent"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastOf(t["--bubble-user-text"]!, t["--bubble-user"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastOf(t["--text-inverse"]!, t["--bg-inverse"]!)).toBeGreaterThanOrEqual(4.5);
    for (let i = 1; i <= 8; i += 1)
      expect(contrastOf(t[`--chart-${i}`]!, bg)).toBeGreaterThanOrEqual(3);
  });
});

it("checks the default wallpaper against the colours actually painted by the stylesheet", () => {
  const theme = THEMES.find((each) => each.id === DEFAULT_THEME_ID)!;
  for (const mode of ["light", "dark"] as const) {
    const t = mode === "dark" ? DARK : LIGHT;
    expect(wallpaperColours(theme, mode)).toEqual([
      t["--bg-pane"],
      t["--bg-bubble"],
      t["--bg-raised"],
      t["--text"],
      t["--text-muted"],
      t["--text-faint"],
      t["--accent"],
      t["--warn"],
      t["--danger"],
    ]);
  }
});

const app = readFileSync(join(import.meta.dirname, "../src/styles/app.css"), "utf8");
const gallery = [
  { name: "Clawtrate light", tokens: LIGHT },
  { name: "Clawtrate dark", tokens: DARK },
  ...cases,
];

it("#9098 #9102: red words read on their red tint, on each surface that holds them", () => {
  for (const { name, tokens: t } of gallery)
    for (const base of ["--bg", "--bg-raised", "--bg-bubble", "--bg-rail"])
      expect(
        contrastOf(t["--danger"]!, over(t["--danger-soft"]!, t[base]!)),
        `${name} ${base}`,
      ).toBeGreaterThanOrEqual(4.5);
});

it("#9098: a red button keeps its words and tint under the pointer, and gains an edge", () => {
  const hover = /^\.button\[data-variant="danger"\]:hover \{([^}]*)\}/m.exec(app)?.[1];
  expect(hover).toContain("background: var(--danger-soft);");
  expect(hover).toContain("color: var(--danger);");
  expect(hover).toContain("box-shadow: inset 0 0 0 1px var(--danger);");
});

it("#9100: chart series read on the canvas and the chart, including imported colors and surfaces", () => {
  for (const theme of THEMES)
    for (const mode of ["dark", "light"] as const) {
      const palette = theme[mode];
      const dim = mode === "dark" ? "#626262" : "#949494";
      for (const t of [
        theme.id === DEFAULT_THEME_ID
          ? mode === "dark"
            ? DARK
            : LIGHT
          : themeTokens(palette, mode, "accent"),
        themeColors({ ...palette, tokens: { "--bg-bubble": dim } }, mode, "accent"),
        themeColors({ ...palette, tokens: { "--chart-1": dim } }, mode, "accent"),
        themeColors(
          { ...palette, tokens: { "--chart-1": dim, "--bg-bubble": dim } },
          mode,
          "accent",
        ),
        themeTokens({ ...palette, canvas: dim }, mode, "accent"),
      ])
        for (const surface of ["--bg", "--bg-bubble"])
          for (let i = 1; i <= 8; i++)
            expect(contrastOf(t[`--chart-${i}`]!, t[surface]!), theme.id).toBeGreaterThanOrEqual(3);
    }
});

it("#9101: the selected task time and hovered Search shortcut read on the tinted rail", () => {
  expect(app).toContain(`.task[aria-current="true"] .task-time,
.rail-find:hover kbd {
  color: var(--text);`);
  for (const { name, tokens: t } of gallery)
    expect(
      contrastOf(t["--text"]!, over(t["--bg-selected"]!, t["--bg-rail"]!)),
      name,
    ).toBeGreaterThanOrEqual(4.5);
});
