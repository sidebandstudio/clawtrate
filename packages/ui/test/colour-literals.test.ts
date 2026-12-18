// The color table and the stylesheets, held to each other: the table names exactly the colors a
// theme sets, and every color the stylesheets write instead of a theme color is listed with why.

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { paletteFrom } from "../src/appearance/colour.ts";
import { themeTokens } from "../src/appearance/paint.ts";
import {
  fromWords,
  PAINT_GROUPS,
  PAINT_TOKENS,
  paintToken,
} from "../src/appearance/paint-tokens.ts";
import { ALLOWED } from "./colour-literals-allowed.ts";
import { kindOf, literalCounts, literalsOf } from "./colour-literals-scan.ts";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

describe("#3362: the table of a theme's colors", () => {
  it("#3362: names exactly the tokens a theme sets, each once, in both appearances", () => {
    const table = PAINT_TOKENS.map((each) => each.token);
    expect(new Set(table).size).toBe(table.length);
    for (const mode of ["light", "dark"] as const) {
      const palette = paletteFrom(mode, {
        canvas: mode === "dark" ? "#101114" : "#fafafa",
        accent: "#3d8bff",
      });
      for (const bubbles of ["accent", "neutral"] as const)
        expect([...table].sort()).toEqual(Object.keys(themeTokens(palette, mode, bubbles)).sort());
    }
    expect(table).toHaveLength(46);
  });

  it("#3362: says color, never colour, and names where each shows, never a design term", () => {
    for (const each of PAINT_TOKENS) {
      expect(`${each.name} ${fromWords(each)}`).not.toMatch(/colour/i);
      expect(each.name).not.toMatch(/\b(wash|line|scrim|inverse|inset|pane)\b/i);
      expect(PAINT_GROUPS).toContain(each.group);
    }
  });

  it("#3362: says where each comes from, and which are the same in every theme", () => {
    expect(fromWords(paintToken("--bg-rail")!)).toBe("From Sidebar");
    expect(fromWords(paintToken("--accent-on")!)).toBe("From Accent and Background");
    const same = PAINT_TOKENS.filter((each) => each.sameInEveryTheme).map((each) => each.token);
    // Hover, selected, code, border and the shadows, as the editor will show them with an opacity.
    expect(same).toEqual(
      expect.arrayContaining([
        "--bg-hover",
        "--bg-selected",
        "--bg-code",
        "--border",
        "--shadow-pop",
      ]),
    );
    for (const token of same) expect(fromWords(paintToken(token)!)).toBe("Same in every theme");
    expect(paintToken("--ring")).toBeUndefined();
  });

  it("#3362: lists each group's colors together, in the editor's order, main buttons with the buttons", () => {
    const order = PAINT_TOKENS.map((each) => each.group).filter(
      (group, at, all) => all[at - 1] !== group,
    );
    expect(order).toEqual(PAINT_GROUPS);
    expect(
      PAINT_TOKENS.filter((each) => each.group === "Buttons").map((each) => each.name),
    ).toEqual([
      "Button",
      "Button, hovered",
      "Button outline",
      "Main buttons",
      "Text on main buttons",
    ]);
  });
});

describe("#3362: the color literals the stylesheets write", () => {
  it("#3362: are each listed with the reason they aren't a theme color, no more and no fewer", () => {
    const written = literalCounts(SRC);
    const listed = Object.fromEntries(
      Object.entries(ALLOWED).map(([file, kinds]) => [
        file,
        Object.fromEntries(Object.entries(kinds).map(([kind, each]) => [kind, each!.literals])),
      ]),
    );
    expect(written).toEqual(listed);
    for (const kinds of Object.values(ALLOWED))
      for (const each of Object.values(kinds)) expect(each!.reason.length).toBeGreaterThan(20);
  });

  it("#3362: are found in a declaration's value only: no property, comment or selector is one", () => {
    const css = `/* #123456 white */ .white-box:hover { white-space: nowrap; color: white; }
      .a { background: linear-gradient(#000 0 0), rgb(0 0 0 / 15%); --glow: #fff8; }
      .b { mask-image: linear-gradient(#000, transparent); box-shadow: 0 1px 2px hsl(0 0% 0% / 0.2); }
      .c { color: var(--text); border-color: currentColor; fill: transparent; }`;
    expect(literalsOf(css)).toEqual([
      { property: "color", literal: "white" },
      { property: "background", literal: "#000" },
      { property: "background", literal: "rgb(0 0 0 / 15%)" },
      { property: "--glow", literal: "#fff8" },
      { property: "mask-image", literal: "#000" },
      { property: "box-shadow", literal: "hsl(0 0% 0% / 0.2)" },
    ]);
    expect(
      ["mask-image", "-webkit-mask", "box-shadow", "--chat-shadow", "color", "--glow"].map(kindOf),
    ).toEqual(["mask", "mask", "shadow", "shadow", "paint", "paint"]);
  });
});
