// The color table and the stylesheets, held to each other: the table names exactly the colors a
// theme sets, and every color the stylesheets write instead of a theme color is listed with why.

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { paletteFrom, shifted, type Palette } from "../src/appearance/colour.ts";
import { themeTokens } from "../src/appearance/paint.ts";
import {
  fromWords,
  PAINT_GROUPS,
  PAINT_TOKENS,
  paintToken,
  rolesOn,
  type PaintRole,
  type PaintSide,
} from "../src/appearance/paint-tokens.ts";
import { THEMES } from "../src/appearance/themes.ts";
import { ALLOWED } from "./colour-literals-allowed.ts";
import { kindOf, literalCounts, literalsOf, stylesheetKey } from "./colour-literals-scan.ts";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/** Every side a line is said for. */
const SIDES: readonly PaintSide[] = (["dark", "light"] as const).flatMap((mode) =>
  (["accent", "neutral"] as const).map((bubbles) => ({ mode, bubbles })),
);

const ROLES = [
  "canvas",
  "sidebar",
  "raised",
  "text",
  "muted",
  "accent",
  "message",
  "warning",
  "error",
] as const satisfies readonly PaintRole[];

/** Colors a role is set to in turn: far apart in lightness and hue, so a threshold is crossed. */
const PROBES = [
  "#000000",
  "#ffffff",
  "#7f7f7f",
  "#ff0000",
  "#00a0ff",
  "#20c060",
  "#ffd000",
  "#3a2050",
  "#f0e8ff",
  "#101820",
];

/**
 * The palette roles that move each token on `side`: for every gallery theme, each role set to each
 * probe color, and moved a little three ways, one at a time, and the tokens whose value changed.
 */
function movedBy(side: PaintSide): Map<string, Set<PaintRole | "second">> {
  const moved = new Map<string, Set<PaintRole | "second">>();
  for (const theme of THEMES) {
    const base: Palette = theme[side.mode];
    const before = themeTokens(base, side.mode, side.bubbles);
    for (const role of [...ROLES, "second"] as const) {
      const nudged = [
        shifted(base[role], 0.08, 1, 40),
        shifted(base[role], -0.08, 1.5, -60),
        shifted(base[role], 0, 0.3, 120),
      ];
      for (const color of [...PROBES, ...nudged]) {
        const after = themeTokens({ ...base, [role]: color }, side.mode, side.bubbles);
        for (const [token, value] of Object.entries(before)) {
          if (after[token] === value) continue;
          if (!moved.has(token)) moved.set(token, new Set());
          moved.get(token)!.add(role);
        }
      }
    }
  }
  return moved;
}

/**
 * The lines the code moves by more (or fewer) roles than the table says: a token, the sides, and the
 * roles that move it there ("none": no role does). Most are colors kept readable on the surfaces
 * (Background, Sidebar, Raised). Each waits for its words; the check fails on any other difference.
 */
const AWAITING: readonly (readonly [string, "all" | readonly string[], string])[] = [
  ["--accent", "all", "accent canvas raised sidebar"],
  ["--accent-line", "all", "accent canvas raised sidebar"],
  ["--accent-on", "all", "canvas"],
  ["--accent-soft", "all", "accent canvas raised sidebar"],
  ["--accent-strong", "all", "accent canvas raised sidebar"],
  ["--bg-inverse", ["dark accent", "dark neutral"], "canvas text"],
  ["--bg-scrim", ["dark accent", "dark neutral"], "none"],
  ["--bubble-user", ["dark accent", "light accent"], "accent canvas message raised sidebar"],
  ["--bubble-user", ["dark neutral"], "canvas text"],
  ["--bubble-user-text", ["dark accent", "light accent"], "canvas message"],
  ["--button-fill", ["light accent", "light neutral"], "canvas raised"],
  ["--button-fill-hover", ["light accent", "light neutral"], "canvas raised text"],
  ["--chart-1", ["light accent", "light neutral"], "none"],
  ["--chart-2", ["light accent", "light neutral"], "none"],
  ["--chart-3", ["light accent", "light neutral"], "none"],
  ["--chart-4", "all", "none"],
  ["--chart-5", "all", "none"],
  ["--chart-6", "all", "none"],
  ["--chart-7", "all", "none"],
  ["--chart-8", "all", "none"],
  ["--danger", "all", "canvas error raised sidebar"],
  ["--danger-line", "all", "canvas error raised sidebar"],
  ["--danger-soft", "all", "canvas error raised sidebar"],
  ["--diff-add", "all", "accent canvas raised sidebar"],
  ["--diff-del", "all", "canvas error raised sidebar"],
  ["--text", ["dark accent", "dark neutral"], "canvas text"],
  ["--text-faint", "all", "canvas muted raised sidebar"],
  ["--text-muted", "all", "canvas muted raised sidebar"],
  ["--warn", "all", "canvas raised sidebar warning"],
  ["--warn-line", "all", "canvas raised sidebar warning"],
  ["--warn-soft", "all", "canvas raised sidebar warning"],
];
const AWAITING_WORDS = AWAITING.flatMap(([token, sides, code]) =>
  (sides === "all" ? SIDES.map((side) => `${side.mode} ${side.bubbles}`) : sides).map(
    (side) => `${side} ${token}: ${code}`,
  ),
).sort();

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
      for (const side of SIDES)
        expect(`${each.name} ${fromWords(each, side)}`).not.toMatch(/colour/i);
      expect(each.name).not.toMatch(/\b(wash|line|scrim|inverse|inset|pane)\b/i);
      expect(PAINT_GROUPS).toContain(each.group);
    }
  });

  it("#3362: says where each comes from, and which are the same in every theme", () => {
    const dark: PaintSide = { mode: "dark", bubbles: "accent" };
    expect(fromWords(paintToken("--bg-rail")!, dark)).toBe("From Sidebar");
    expect(fromWords(paintToken("--accent-on")!, dark)).toBe("From Accent and Background");
    for (const token of ["--bg-hover", "--bg-selected", "--bg-code", "--border"])
      for (const side of SIDES)
        expect(fromWords(paintToken(token)!, side)).toBe("Same in every theme");
    expect(paintToken("--ring")).toBeUndefined();
  });

  it("#3362: says each line for the side shown: charts, shadows and your messages' neutral style", () => {
    const words = (token: string, side: PaintSide) => fromWords(paintToken(token)!, side);
    for (const side of SIDES)
      for (let n = 1; n <= 8; n += 1) expect(words(`--chart-${n}`, side)).toBe("From Background");
    for (const token of ["--shadow-button", "--shadow-raised", "--shadow-pop"])
      for (const bubbles of ["accent", "neutral"] as const) {
        expect(words(token, { mode: "light", bubbles })).toBe("From Text");
        expect(words(token, { mode: "dark", bubbles })).toBe("Same in every theme");
      }
    for (const mode of ["light", "dark"] as const) {
      expect(words("--bubble-user", { mode, bubbles: "neutral" })).toBe("From Text");
      expect(words("--bubble-user-text", { mode, bubbles: "neutral" })).toBe("From Background");
      expect(words("--bubble-user", { mode, bubbles: "accent" })).toBe(
        "From Your messages and Accent",
      );
      expect(words("--bubble-user-text", { mode, bubbles: "accent" })).toBe("From Your messages");
    }
  });

  it("#3362: holds each line to the roles that move it in themeTokens, side by side", () => {
    const differ: string[] = [];
    for (const side of SIDES) {
      const moved = movedBy(side);
      for (const each of PAINT_TOKENS) {
        const code = [...(moved.get(each.token) ?? [])].sort().join(" ");
        const table = [...rolesOn(each, side)].sort().join(" ");
        if (code === table) continue;
        differ.push(`${side.mode} ${side.bubbles} ${each.token}: ${code || "none"}`);
      }
    }
    // Lines the code moves by more roles than the table says, kept here until their words are
    // settled: a change to the code or the table that isn't one of these fails.
    expect(differ.sort()).toEqual(AWAITING_WORDS);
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
  it("#3362: counts every named color, and nothing inside a string or a url()", () => {
    const css = `.a { color: rebeccapurple; content: "white"; quotes: 'black' "red"; }
      .b { background-image: url("data:image/png;base64,AAAA"), linear-gradient(#123456, #654321); }
      .c { mask: url(data:image/svg+xml;utf8,white) no-repeat; outline-color: transparent; }`;
    expect(literalsOf(css)).toEqual([
      { property: "color", literal: "rebeccapurple" },
      { property: "background-image", literal: "#123456" },
      { property: "background-image", literal: "#654321" },
    ]);
  });

  it("#3362: keys each stylesheet with forward slashes, as Windows paths come back too", () => {
    expect(stylesheetKey("styles\\app.css")).toBe("styles/app.css");
    expect(stylesheetKey("work\\docx\\docx.css")).toBe("work/docx/docx.css");
    expect(stylesheetKey("styles/app.css")).toBe("styles/app.css");
  });
});
