// The color table and the stylesheets, held to each other: the table names exactly the colors a
// theme sets, and every color the stylesheets write instead of a theme color is listed with why.

import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  paletteFrom,
  paletteShape,
  shifted,
  workedFrom,
  type Palette,
  type WorkedFrom,
  type WorkedRole,
} from "../src/appearance/colour.ts";
import { PAINTED, paintInputs, paintReads, themeTokens } from "../src/appearance/paint.ts";
import {
  PAINT_GROUPS,
  PAINT_TOKENS,
  paintToken,
  readableList,
  setByTheme,
  sourceLine,
  workedOut,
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
const sideName = (side: PaintSide) => `${side.mode} ${side.bubbles}`;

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
  "#fafafa",
  "#777777",
  "#dcdcdc",
];

/**
 * Starting palettes with little contrast between their surfaces and their text, where a probe from
 * a gallery theme doesn't reach: a pale gray page with mid-gray text, and a dark one.
 */
const LOW: readonly Palette[] = [
  {
    canvas: "#fafafa",
    sidebar: "#fafafa",
    raised: "#fafafa",
    text: "#777777",
    muted: "#777777",
    accent: "#888888",
    message: "#f0f0f0",
    second: "#888888",
    warning: "#ffd000",
    error: "#ff8080",
  },
  {
    canvas: "#1a1a1a",
    sidebar: "#1a1a1a",
    raised: "#1a1a1a",
    text: "#777777",
    muted: "#666666",
    accent: "#555555",
    message: "#222222",
    second: "#555555",
    warning: "#665500",
    error: "#661111",
  },
];

/** Every starting palette for `side`: each gallery theme's, and the low-contrast ones. */
const starts = (side: PaintSide): Palette[] => [...THEMES.map((theme) => theme[side.mode]), ...LOW];

/** Each starting palette with one role set to each probe, and moved a little three ways. */
function* probed(side: PaintSide): Generator<[Palette, Palette, PaintRole | "second"]> {
  for (const base of starts(side))
    for (const role of [...ROLES, "second"] as const) {
      const nudged = [
        shifted(base[role], 0.08, 1, 40),
        shifted(base[role], -0.08, 1.5, -60),
        shifted(base[role], 0, 0.3, 120),
      ];
      for (const color of [...PROBES, ...nudged]) yield [base, { ...base, [role]: color }, role];
    }
}

const sorted = (roles: Iterable<string>) => [...roles].sort().join(" ");

describe("#3428: the table of a theme's colors", () => {
  it("#3428: names exactly the colors themeTokens gives, each once, in its order of groups", () => {
    const table = PAINT_TOKENS.map((each) => each.token);
    expect(new Set(table).size).toBe(51);
    expect([...table].sort()).toEqual([...PAINTED].sort());
    for (const side of SIDES)
      expect(Object.keys(themeTokens(THEMES[0]![side.mode], side.mode, side.bubbles))).toEqual(
        PAINTED,
      );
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
    expect(paintToken("--ring")).toBeUndefined();
  });

  it("#3428: says color, never colour, names where each shows, and only the names a person sees", () => {
    for (const each of PAINT_TOKENS) {
      expect(each.name).not.toMatch(/colour|\b(wash|line|scrim|inverse|inset|pane)\b/i);
      for (const side of SIDES)
        for (const theme of THEMES) {
          const { words } = sourceLine(each, side, theme[side.mode]);
          expect(words).toMatch(
            /^(Base color|Same in every theme|Set by this theme(?: \+ Background)?|From .+)$/,
          );
          // Muted, Warning and Raised are the code's names; a line names the rows a person sees.
          expect(words.replace("Muted text", "")).not.toMatch(
            /colour|Muted|Warning|Raised|Secondary/,
          );
        }
    }
  });
});

describe("#3428: each color states what it is made from, and runs only that", () => {
  it("#3428: reads every role it states, through the door it states it for, on some palette", () => {
    for (const side of SIDES) {
      const read = new Map<string, { base: Set<PaintRole>; readable: Set<PaintRole> }>(
        PAINTED.map((token) => [token, { base: new Set(), readable: new Set() }]),
      );
      for (const [, palette] of probed(side))
        for (const [token, reads] of paintReads(palette, side)) {
          for (const role of reads.base) read.get(token)!.base.add(role);
          for (const role of reads.readable) read.get(token)!.readable.add(role);
        }
      for (const token of PAINTED) {
        const stated = paintInputs(token, side)!;
        const at = `${sideName(side)} ${token}`;
        expect(sorted(read.get(token)!.base), at).toBe(sorted(stated.base));
        expect(sorted(read.get(token)!.readable), at).toBe(sorted(stated.readable));
      }
    }
  });

  it("#3428: is moved by no role it doesn't state, from gallery and low-contrast palettes", () => {
    const outside: string[] = [];
    for (const side of SIDES) {
      const before = new Map<Palette, Record<string, string>>();
      for (const [base, palette, role] of probed(side)) {
        if (!before.has(base)) before.set(base, themeTokens(base, side.mode, side.bubbles));
        const was = before.get(base)!;
        const now = themeTokens(palette, side.mode, side.bubbles);
        for (const token of PAINTED) {
          if (now[token] === was[token]) continue;
          const stated = paintInputs(token, side)!;
          if (role !== "second" && [...stated.base, ...stated.readable].includes(role)) continue;
          outside.push(`${sideName(side)} ${token}: ${role}`);
        }
      }
    }
    expect([...new Set(outside)]).toEqual([]);
  });

  it("#3428: the low-contrast case: Sidebar alone moves Text, your messages and shadows in light", () => {
    const side: PaintSide = { mode: "light", bubbles: "neutral" };
    const before = themeTokens(LOW[0]!, "light", "neutral");
    const after = themeTokens({ ...LOW[0]!, sidebar: "#dcdcdc" }, "light", "neutral");
    for (const token of ["--text", "--bubble-user", "--shadow-pop"]) {
      expect(after[token]).not.toBe(before[token]);
      expect(readableList(paintToken(token)!, side)).toContain("sidebar");
    }
  });

  it("#3428: each worked-out color reads every color it states, for each way a palette is read", () => {
    const worked: WorkedRole[] = [
      "sidebar",
      "raised",
      "text",
      "muted",
      "message",
      "second",
      "warning",
      "error",
    ];
    // By role and by how the palette is read (a dark background, an accent with too little color).
    const seen = new Map<
      string,
      { stated: ReturnType<typeof workedFrom>; base: Set<WorkedFrom>; readable: Set<WorkedFrom> }
    >();
    for (const mode of ["light", "dark"] as const)
      for (const canvas of PROBES)
        for (const accent of [...PROBES, "#3d8bff"]) {
          const reads = new Map<WorkedRole, { base: Set<WorkedFrom>; readable: Set<WorkedFrom> }>();
          paletteFrom(mode, { canvas, accent }, reads);
          for (const role of worked) {
            const at = `${role} ${JSON.stringify(paletteShape(canvas, accent))}`;
            if (!seen.has(at))
              seen.set(at, {
                stated: workedFrom(role, canvas, accent),
                base: new Set(),
                readable: new Set(),
              });
            const kept = seen.get(at)!;
            for (const from of reads.get(role)!.base) kept.base.add(from);
            for (const from of reads.get(role)!.readable) kept.readable.add(from);
          }
        }
    // All four ways of reading a palette were met.
    expect(seen.size).toBe(worked.length * 4);
    for (const [at, { stated, base, readable }] of seen) {
      expect(sorted(base), at).toBe(sorted(stated.base));
      expect(sorted(readable), at).toBe(sorted(stated.readable));
    }
  });
});

describe("#3428: where each color comes from, for the side and the theme shown", () => {
  const line = (token: string, side: PaintSide, stored: Palette) =>
    sourceLine(paintToken(token)!, side, stored);
  const STORED = {
    "--bg-rail": "sidebar",
    "--bg-raised": "raised",
    "--text": "text",
    "--text-muted": "muted",
    "--warn": "warning",
    "--danger": "error",
  } as const;

  it("#3428: Background and Accent are base colors; a stored color is the theme's own only when it is", () => {
    for (const theme of THEMES)
      for (const side of SIDES) {
        const stored = theme[side.mode];
        expect(line("--bg", side, stored).words).toBe("Base color");
        expect(line("--accent", side, stored).words).toBe("Base color");
        const rows: [string, WorkedRole][] = [
          ...Object.entries(STORED),
          ...(side.bubbles === "accent"
            ? [["--bubble-user", "message"] as [string, WorkedRole]]
            : []),
        ];
        for (const [token, role] of rows) {
          const own = stored[role] !== workedOut(side.mode, stored)[role];
          expect(setByTheme(role, stored, side.mode)).toBe(own);
          expect(
            line(token, side, stored).kind === "theme",
            `${theme.id} ${sideName(side)} ${token}`,
          ).toBe(own);
        }
      }
  });

  it("#3428: Iris, Ocean, Grove, Ember and Blossom's own colors are set by the theme", () => {
    const own = (id: string) => THEMES.find((theme) => theme.id === id)!;
    for (const side of SIDES) {
      for (const id of ["iris", "ocean", "grove", "ember", "blossom"]) {
        const stored = own(id)[side.mode];
        expect(line("--bg-raised", side, stored)).toEqual({
          kind: "theme",
          rows: [paintToken("--bg")!],
          words: "Set by this theme + Background",
        });
        expect(line("--text-muted", side, stored).words).toBe("Set by this theme");
      }
      for (const token of ["--warn", "--danger"]) {
        expect(line(token, side, own("blossom")[side.mode]).words).toBe("Set by this theme");
        expect(line(token, side, own("iris")[side.mode]).words).toBe("Same in every theme");
      }
    }
  });

  it("#3428: a theme made from two colors has nothing set by the theme", () => {
    for (const side of SIDES)
      for (const [canvas, accent] of [
        ...THEMES.map((theme) => [theme[side.mode].canvas, theme[side.mode].accent]),
        ...PROBES.map((color) => [color, "#3d8bff"]),
        ...PROBES.map((color) => [side.mode === "dark" ? "#101114" : "#fafafa", color]),
      ]) {
        const stored = paletteFrom(side.mode, { canvas: canvas!, accent: accent! });
        for (const each of PAINT_TOKENS)
          expect(sourceLine(each, side, stored).kind, `${canvas} ${accent} ${each.token}`).not.toBe(
            "theme",
          );
      }
  });

  it("#3428: worked-out colors name the rows they are made from", () => {
    const made = (mode: "light" | "dark") =>
      paletteFrom(mode, { canvas: mode === "dark" ? "#101114" : "#fafafa", accent: "#3d8bff" });
    for (const side of SIDES) {
      const stored = made(side.mode);
      expect(line("--text-muted", side, stored).words).toBe("From Background + Text");
      expect(line("--bg-raised", side, stored).words).toBe("From Background + Accent");
      // The background always sets how light or dark the text is, so it is a source.
      expect(line("--text", side, stored).words).toBe("From Background + Accent");
      expect(line("--bg-rail", side, stored).words).toBe(
        side.mode === "dark" ? "From Background" : "From Background + Accent",
      );
      expect(line("--warn", side, stored).words).toBe("Same in every theme");
      expect(line("--danger", side, stored).words).toBe("Same in every theme");
      if (side.bubbles === "accent")
        expect(line("--bubble-user", side, stored).words).toBe("From Accent");
    }
    // A theme's own Text isn't what its worked-out Muted text was made from: that Text's sources are named.
    const clawtrate = THEMES.find((theme) => theme.id === "clawtrate")!;
    for (const side of SIDES) {
      expect(line("--text", side, clawtrate[side.mode]).words).toBe("Set by this theme");
      expect(line("--text-muted", side, clawtrate[side.mode]).words).toBe(
        "From Background + Accent",
      );
    }
    // An accent with too little color takes its hue from the background, which is a source anyway.
    const grey = paletteFrom("dark", { canvas: "#101114", accent: "#808080" });
    expect(line("--text", { mode: "dark", bubbles: "accent" }, grey).words).toBe(
      "From Background + Accent",
    );
  });

  it("#3428: colors made from a row name it by its row's name", () => {
    for (const theme of THEMES)
      for (const side of SIDES) {
        const stored = theme[side.mode];
        const words = (token: string) => line(token, side, stored).words;
        expect(words("--text-faint")).toBe("From Muted text");
        for (const token of ["--warn-soft", "--warn-line"])
          expect(words(token)).toBe("From Needs you");
        for (const token of ["--danger-soft", "--danger-line", "--diff-del"])
          expect(words(token)).toBe("From Error");
        for (const token of ["--accent-strong", "--accent-soft", "--accent-line", "--diff-add"])
          expect(words(token)).toBe("From Accent");
        if (side.mode === "light") {
          expect(words("--button-fill")).toBe("From Background + Cards and menus");
          expect(words("--button-fill-hover")).toBe("From Background + Cards and menus + Text");
        } else
          for (const token of ["--button-fill", "--button-fill-hover"])
            expect(words(token)).toBe("From Background + Text");
      }
  });

  it("#3428: says the line for charts, backdrop, shadows, text on accent and your messages on every side", () => {
    const stored = THEMES[0]!;
    for (const side of SIDES) {
      const words = (token: string) => line(token, side, stored[side.mode]).words;
      const readable = (token: string) => readableList(paintToken(token)!, side);
      for (let n = 1; n <= 8; n += 1) {
        expect(words(`--chart-${n}`)).toBe("Same in every theme");
        expect(readable(`--chart-${n}`)).toEqual(["canvas"]);
      }
      for (const token of ["--shadow-button", "--shadow-raised", "--shadow-pop", "--bg-scrim"])
        expect(words(token)).toBe(side.mode === "light" ? "From Text" : "Same in every theme");
      expect(words("--accent-on")).toBe("From Background");
      expect(readable("--accent-on")).toContain("accent");
      expect(words("--bubble-user-text")).toBe("From Background");
      if (side.bubbles === "neutral") expect(words("--bubble-user")).toBe("From Text");
      for (const token of [
        "--bg-code",
        "--bg-hover",
        "--bg-selected",
        "--border",
        "--border-strong",
        "--button-line",
      ])
        expect(words(token)).toBe("Same in every theme");
      expect(words("--bg-pane")).toBe("From Background");
      expect(words("--text-inverse")).toBe("From Background");
      expect(words("--bg-inverse")).toBe("From Text");
    }
  });

  it("#3428: keeps the readable group's surfaces in its hidden list, never in its line", () => {
    const readableGroup = [
      "--text-muted",
      "--text-faint",
      "--accent",
      "--accent-strong",
      "--accent-soft",
      "--accent-line",
      "--warn",
      "--warn-soft",
      "--warn-line",
      "--danger",
      "--danger-soft",
      "--danger-line",
      "--diff-add",
      "--diff-del",
      "--text",
      "--bg-inverse",
    ];
    for (const side of SIDES)
      for (const token of readableGroup) {
        expect(sorted(readableList(paintToken(token)!, side))).toBe("canvas raised sidebar");
        expect(paintInputs(token, side)!.base).not.toContain("sidebar");
      }
    // In dark neutral the background only checks your messages: the list, not the line.
    const dn: PaintSide = { mode: "dark", bubbles: "neutral" };
    expect(readableList(paintToken("--bubble-user")!, dn)).toContain("canvas");
    expect(paintInputs("--bubble-user", dn)!.base).toEqual(["text"]);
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
