// A VS Code color theme file read as one side of a theme. Every file here is synthetic, written for
// these checks: colors and names made up, no real theme's file or colors.
import { describe, expect, it, vi } from "vitest";
import { contrastOf, type Mode, type Palette } from "../src/appearance/colour.ts";
import { PAINT_TOKENS } from "../src/appearance/paint-tokens.ts";
import { readThemeFile } from "../src/appearance/theme-file.ts";
import {
  readOverrides,
  themeColors,
  type ThemePalette,
} from "../src/appearance/theme-overrides.ts";
import {
  hexColor,
  readVscodeTheme,
  VSCODE_THEME_LINES,
  type CodeGroup,
} from "../src/appearance/vscode-theme.ts";

const LINES = VSCODE_THEME_LINES;
type Ok = Extract<ReturnType<typeof readVscodeTheme>, { ok: true }>;

const text = (theme: unknown) => JSON.stringify(theme, null, 2);
function ok(source: string): Ok {
  const result = readVscodeTheme(source);
  if (!result.ok) throw new Error(`refused: ${result.line}`);
  return result;
}
const refused = (source: string) => {
  const result = readVscodeTheme(source);
  expect(Object.keys(result).sort()).toEqual(["line", "ok"]);
  expect(result.ok).toBe(false);
  return result.ok ? "" : result.line;
};

/** A dark side with a background and text, so other colors are read against something real. */
const DARK = { "editor.background": "#1b1d24", "editor.foreground": "#d6d8de" };
const dark = (colors: Record<string, unknown> = {}, more: Record<string, unknown> = {}) =>
  text({ name: "Synthetic", type: "dark", colors: { ...DARK, ...colors }, ...more });

/** The plan's table, written out here: a change in the reader must turn this red. */
const ROLES: ReadonlyArray<readonly [keyof Palette, readonly string[]]> = [
  ["canvas", ["editor.background"]],
  ["sidebar", ["sideBar.background", "activityBar.background"]],
  ["raised", ["editorWidget.background", "menu.background"]],
  ["text", ["editor.foreground", "foreground"]],
  ["muted", ["descriptionForeground"]],
  ["accent", ["textLink.foreground", "focusBorder", "button.background"]],
  ["message", ["button.background"]],
  ["second", ["activityBarBadge.background"]],
  ["warning", ["editorWarning.foreground", "notificationsWarningIcon.foreground"]],
  ["error", ["editorError.foreground", "errorForeground"]],
];
const TOKENS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["--bg-inset", ["input.background"]],
  ["--bg-code", ["textCodeBlock.background"]],
  ["--bg-hover", ["list.hoverBackground"]],
  ["--bg-selected", ["list.activeSelectionBackground"]],
  ["--text-faint", ["disabledForeground"]],
  ["--border", ["panel.border", "sideBar.border"]],
  ["--border-strong", ["contrastBorder"]],
  ["--button-fill", ["button.secondaryBackground"]],
  ["--button-fill-hover", ["button.secondaryHoverBackground"]],
  ["--button-line", ["button.border"]],
  ["--diff-add", ["diffEditor.insertedTextBackground"]],
  ["--diff-del", ["diffEditor.removedTextBackground"]],
  ["--chart-1", ["charts.blue"]],
  ["--chart-2", ["charts.orange"]],
  ["--chart-3", ["charts.green"]],
  ["--chart-4", ["charts.yellow"]],
  ["--chart-5", ["charts.purple"]],
  ["--chart-6", ["charts.red"]],
];

/** Distinct made-up colors, one per call. */
let next = 0;
const colour = () => `#${(0x203040 + (next += 0x0b0705)).toString(16).slice(-6).padStart(6, "0")}`;

describe("#3454: the colors a VS Code theme file gives", () => {
  it("reads each role from its keys in preference order", () => {
    for (const [role, keys] of ROLES) {
      for (let i = 0; i < keys.length; i++) {
        // This key and every later one are set; the earlier ones are not.
        const set = Object.fromEntries(keys.slice(i).map((key) => [key, colour()]));
        const read = ok(text({ type: "dark", colors: set }));
        expect(read.palette[role], `${role} from ${keys[i]}`).toBe(set[keys[i]!]);
      }
    }
  });

  it("works out what a file leaves out as a Clawtrate theme file does", () => {
    const pairs: Array<[Record<string, string>, Record<string, string>]> = [
      [{ "editor.background": "#14161c" }, { background: "#14161c" }],
      [
        { "editor.background": "#fbf8f1", "textLink.foreground": "#2f6db0" },
        { background: "#fbf8f1", accent: "#2f6db0" },
      ],
      [
        {
          "editor.background": "#101318",
          "sideBar.background": "#0c0e12",
          "editorWidget.background": "#1a1e26",
          "editor.foreground": "#e4e6ea",
          descriptionForeground: "#a0a4ac",
          "textLink.foreground": "#5aa0e8",
          "button.background": "#3a78c0",
          "activityBarBadge.background": "#c05a8a",
          "editorWarning.foreground": "#e8a83a",
          "editorError.foreground": "#e85a5a",
        },
        {
          background: "#101318",
          sidebar: "#0c0e12",
          raised: "#1a1e26",
          text: "#e4e6ea",
          muted: "#a0a4ac",
          accent: "#5aa0e8",
          messages: "#3a78c0",
          secondary: "#c05a8a",
          warning: "#e8a83a",
          error: "#e85a5a",
        },
      ],
    ];
    for (const side of ["dark", "light"] as const) {
      for (const [colors, own] of pairs) {
        const native = readThemeFile(
          JSON.stringify({ version: 1, name: "Own", appearance: side, colors: own }),
        );
        if (!native.ok) throw new Error(native.line);
        expect(ok(text({ type: side, colors })).palette).toEqual(native[side]);
      }
    }
  });

  it("gives the scope-free rule's foreground as text when the colors leave text out", () => {
    const rules = [{ settings: { foreground: "#c8ccd4" } }, { scope: "comment", settings: {} }];
    const read = ok(
      text({ type: "dark", colors: { "editor.background": "#1b1d24" }, tokenColors: rules }),
    );
    expect(read.palette.text).toBe("#c8ccd4");
    const own = ok(text({ type: "dark", colors: DARK, tokenColors: rules }));
    expect(own.palette.text).toBe(DARK["editor.foreground"]);
    // The general foreground comes before it.
    const general = ok(
      text({ type: "dark", colors: { foreground: "#b0b4bc" }, tokenColors: rules }),
    );
    expect(general.palette.text).toBe("#b0b4bc");
  });

  it("keeps an override only where the file's color differs from what the roles give", () => {
    for (const [token, keys] of TOKENS) {
      for (let i = 0; i < keys.length; i++) {
        const set = Object.fromEntries(keys.slice(i).map((key) => [key, colour()]));
        const read = ok(dark(set));
        expect(read.palette.tokens?.[token as "--bg"], `${token} from ${keys[i]}`).toBe(
          set[keys[i]!],
        );
        expect(Object.keys(read.palette.tokens ?? {})).toEqual([token]);
      }
    }
    // The same color the roles give: no override.
    const painted = themeColors(ok(dark()).palette, "dark", "accent");
    const same = ok(
      dark({
        "list.hoverBackground": painted["--bg-hover"],
        "input.background": painted["--bg-inset"],
      }),
    );
    expect(same.palette.tokens).toBeUndefined();
    // Roles set none: a file of roles alone has no overrides.
    expect(ok(dark({ "sideBar.background": "#101010" })).palette.tokens).toBeUndefined();
  });

  it("rewrites every color in this code's own form", () => {
    expect(hexColor("#ABC")).toBe("#aabbcc");
    expect(hexColor("#abc8")).toBe("#aabbcc88");
    expect(hexColor("#A1B2C3")).toBe("#a1b2c3");
    expect(hexColor("#a1b2c380")).toBe("#a1b2c380");
    expect(hexColor("#a1b2c3ff")).toBe("#a1b2c3");
    expect(hexColor("#abcf")).toBe("#aabbcc");
    for (const bad of [
      "#ab",
      "#abcde",
      "#abcdefa",
      "#ggg",
      " #abc",
      "#abc ",
      "abc",
      "red",
      "rgb(1, 2, 3)",
      "transparent",
      7,
      null,
    ])
      expect(hexColor(bad as string)).toBeNull();
    // A see-through role is laid on the background; a see-through override keeps its opacity.
    const read = ok(
      dark({
        "editor.background": "#000000",
        "editor.foreground": "#ffffff80",
        "list.hoverBackground": "#ABCDEF40",
        "sideBar.background": "#FFF",
      }),
    );
    expect(read.palette.text).toBe("#808080");
    expect(read.palette.sidebar).toBe("#ffffff");
    expect(read.palette.tokens).toEqual({ "--bg-hover": "#abcdef40" });
    for (const [role] of ROLES) expect(read.palette[role]).toMatch(/^#[0-9a-f]{6}$/);
    // A see-through background is laid on the app's own background for that side.
    const clear = ok(text({ type: "light", colors: { "editor.background": "#00000000" } }));
    expect(clear.palette.canvas).toBe(
      (
        readThemeFile(text({ version: 1, appearance: "light", colors: { accent: "#000000" } })) as {
          light: ThemePalette;
        }
      ).light.canvas,
    );
  });

  it("passes its overrides through the overrides reader and gets them back whole", () => {
    const read = ok(
      dark(Object.fromEntries(TOKENS.map(([, keys]) => [keys[0]!, colour() + "c0"]))),
    );
    expect(Object.keys(read.palette.tokens!)).toHaveLength(TOKENS.length);
    expect(readOverrides(read.palette.tokens)).toEqual(read.palette.tokens);
  });
});

/** Seeded synthetic files, from tame to hostile, each with every key the reader maps. */
function synthetic(seed: number): Record<string, string> {
  let a = seed >>> 0;
  const random = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const hex = (alpha: boolean) =>
    `#${Array.from({ length: alpha ? 4 : 3 }, () =>
      Math.floor(random() * 256)
        .toString(16)
        .padStart(2, "0"),
    ).join("")}`;
  const keys = [...ROLES, ...TOKENS].flatMap(([, each]) => each);
  return Object.fromEntries(keys.map((key) => [key, hex(random() < 0.3)]));
}

const FLOORS = {
  "--text": 6.3,
  "--text-muted": 5.15,
  "--text-faint": 4.62,
  "--accent": 4.66,
  "--accent-strong": 4.66,
  "--warn": 4.6,
  "--danger": 4.6,
} as const;
const SURFACES = ["--bg", "--bg-pane", "--bg-rail", "--bg-raised", "--bg-bubble", "--bg-inset"];

describe("#3454: the painter takes every result", () => {
  const files = [
    ...Array.from({ length: 40 }, (_, i) => synthetic(0x3454 + i)),
    Object.fromEntries(
      [...ROLES, ...TOKENS].flatMap(([, keys]) => keys.map((k) => [k, "#777777"])),
    ),
    { "editor.background": "#ffffff", "editor.foreground": "#ffffff" },
    {
      "editor.background": "#000000",
      "editor.foreground": "#000000",
      "list.hoverBackground": "#000000",
    },
  ];
  it("gives all 46 colors in both appearances, each a color, and text stays readable", () => {
    const tokens = PAINT_TOKENS.map((row) => row.token).sort();
    expect(tokens).toHaveLength(46);
    for (const [i, colors] of files.entries()) {
      for (const type of ["dark", "light", undefined]) {
        const read = ok(text({ type, colors }));
        for (const mode of ["dark", "light"] as const) {
          for (const bubbles of ["accent", "neutral"] as const) {
            const painted = themeColors(read.palette, mode, bubbles);
            expect(Object.keys(painted).sort()).toEqual(tokens);
            for (const [token, value] of Object.entries(painted)) {
              const colors = token.startsWith("--shadow-")
                ? [...value.matchAll(/#[0-9a-f]+/g)].map((m) => m[0])
                : [value];
              expect(colors.length, token).toBeGreaterThan(0);
              for (const each of colors)
                expect(each, `${i} ${mode} ${token}`).toMatch(
                  /^(?:#[0-9a-f]{6}(?:[0-9a-f]{2})?|transparent)$/,
                );
            }
            if (mode !== read.side) continue;
            for (const surface of SURFACES)
              for (const [ink, floor] of Object.entries(FLOORS))
                expect(
                  contrastOf(painted[ink]!, painted[surface]!),
                  `${i} ${mode} ${bubbles} ${ink} on ${surface}`,
                ).toBeGreaterThanOrEqual(floor - 0.01);
            for (const [fill, label] of [
              ["--accent", "--accent-on"],
              ["--bubble-user", "--bubble-user-text"],
              ["--bg-inverse", "--text-inverse"],
            ] as const)
              expect(contrastOf(painted[fill]!, painted[label]!)).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });
});

describe("#3454: what the reader accepts", () => {
  it("reads comments, trailing commas and a byte order mark", () => {
    const source = `\uFEFF// A synthetic theme
{
  /* its name */ "name": "Commented", // trailing
  "type": "dark",
  "colors": {
    "editor.background": "#1b1d24", /* between */
    "editor.foreground": "#d6d8de",
  },
  "tokenColors": [
    { "scope": ["comment",], "settings": { "foreground": "#9a9ea6", }, },
  ],
}
// after
`;
    const read = ok(source);
    expect(read.name).toBe("Commented");
    expect(read.palette.canvas).toBe("#1b1d24");
    expect(read.code.comment).toBe("#9a9ea6");
    expect(read.palette).toEqual(ok(dark()).palette);
  });

  it("ends a // comment at a carriage return or a line feed", () => {
    const plain = ok(
      text({ name: "Wind", type: "dark", colors: { "editor.background": "#101010" } }),
    );
    for (const end of ["\n", "\r\n", "\r"]) {
      const source = `{ // name${end}"name": "Wind", // side${end}"type": "dark",${end}"colors": {"editor.background": "#101010",}, // end${end}}`;
      expect(ok(source), JSON.stringify(end)).toEqual(plain);
    }
    // Mixed endings: what follows a comment ended by a carriage return is read.
    const mixed = ok(
      '{"type": "dark", "colors": {"editor.background": "#101010", // accent\r"textLink.foreground": "#aabbcc",\n"editor.foreground": "#fefefe"}}',
    );
    expect(mixed.palette.accent).toBe("#aabbcc");
    expect(mixed.palette.text).toBe("#fefefe");
    // A key written twice is seen, not hidden inside the comment before it.
    expect(
      refused(
        '{"type": "dark", "colors": {"editor.background": "#101010", // first\r"editor.background": "#202020",\n"editor.foreground": "#fefefe"}}',
      ),
    ).toBe(LINES.twice);
    expect(
      refused(
        '{"colors": {"editor.background": "#101010"}, // side\r"type": "dark",\n"type": "light"}',
      ),
    ).toBe(LINES.twice);
  });

  it("refuses what isn't JSON, even tolerant JSON", () => {
    for (const source of [
      "",
      "   ",
      "{",
      "{} {}",
      "[]",
      '"text"',
      "12",
      "{,}",
      '{"colors": [,]}',
      '{"colors": {"editor.background": "#000000",,}}',
      "{'colors': {}}",
      "{colors: {}}",
      '{"colors": {}} /* open',
      '{"name": "a\nb", "colors": {}}',
      '{"name": "\\x41"}',
      '{"name": "\\u12"}',
      '{"n": 01}',
      '{"n": NaN}',
      '{"n": truth}',
    ])
      expect(refused(source), source).toBe(LINES.notTheme);
  });

  it("holds every bound, just inside and just past", () => {
    // Size, checked in bytes before anything is read.
    const base = dark();
    const pad = (bytes: number) => base + " ".repeat(bytes - new TextEncoder().encode(base).length);
    expect(ok(pad(256 * 1024)).ok).toBe(true);
    expect(refused(pad(256 * 1024 + 1))).toBe(LINES.tooLarge);
    expect(refused(base + "é".repeat(128 * 1024))).toBe(LINES.tooLarge);
    // Multibyte characters count in bytes: a comment of é (two bytes each) up to the limit.
    const wide = (bytes: number) => {
      const head = `${base}/*${"é".repeat(1000)}*/`;
      return head + " ".repeat(bytes - new TextEncoder().encode(head).length);
    };
    expect(wide(256 * 1024).length).toBeLessThan(256 * 1024 - 900);
    expect(ok(wide(256 * 1024)).ok).toBe(true);
    expect(refused(wide(256 * 1024 + 1))).toBe(LINES.tooLarge);
    // More characters than the limit has bytes: refused before the text is measured.
    const over = pad(256 * 1024 + 1);
    const atLimit = pad(256 * 1024);
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      expect(refused(over)).toBe(LINES.tooLarge);
      expect(encode).not.toHaveBeenCalled();
      expect(ok(atLimit).ok).toBe(true);
      expect(encode).toHaveBeenCalledTimes(1);
    } finally {
      encode.mockRestore();
    }
    // Depth: the top object is the first level.
    const nested = (levels: number) =>
      dark({}, { deep: JSON.parse("[".repeat(levels) + "]".repeat(levels)) });
    expect(ok(nested(15)).ok).toBe(true);
    expect(refused(nested(16))).toBe(LINES.tooComplex);
    // String length, values and keys alike.
    expect(ok(dark({}, { note: "x".repeat(4096) })).ok).toBe(true);
    expect(refused(dark({}, { note: "x".repeat(4097) }))).toBe(LINES.tooComplex);
    expect(refused(dark({}, { ["k".repeat(4097)]: 1 }))).toBe(LINES.tooComplex);
    // Entries in one object or list.
    const keys = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`x.${i}`, "#000000"]));
    expect(ok(dark(keys(1022))).ok).toBe(true); // with the two DARK keys: 1024
    expect(refused(dark(keys(1023)))).toBe(LINES.tooComplex);
    // Rules.
    const rules = (n: number) =>
      dark({}, { tokenColors: Array.from({ length: n }, () => ({ scope: "x" })) });
    expect(ok(rules(1024)).ok).toBe(true);
    expect(refused(rules(1025))).toBe(LINES.tooComplex);
    // Selectors in one rule, as a comma list or a list.
    const scopes = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
    for (const scope of [(n: number) => scopes(n).join(","), scopes]) {
      expect(ok(dark({}, { tokenColors: [{ scope: scope(256) }] })).ok).toBe(true);
      expect(refused(dark({}, { tokenColors: [{ scope: scope(257) }] }))).toBe(LINES.tooComplex);
    }
    // A number's length, as written.
    const numeral = (length: number) => `${dark().slice(0, -2)},\n  "n": ${"1".repeat(length)}\n}`;
    expect(ok(numeral(4096)).ok).toBe(true);
    expect(refused(numeral(4097))).toBe(LINES.tooComplex);
    expect(refused(`${dark().slice(0, -2)},\n  "n": 1e${"1".repeat(4095)}\n}`)).toBe(
      LINES.tooComplex,
    );
  });

  it("refuses a color it reads that isn't a literal hex color, naming the key", () => {
    for (const [, keys] of [...ROLES, ...TOKENS])
      for (const key of keys)
        for (const bad of ["red", "#12345", 0xffffff, null, true, ["#ffffff"], { hex: "#ffffff" }])
          expect(refused(dark({ [key]: bad }))).toBe(LINES.notColour(key));
  });

  it("refuses a file whose shape it reads is wrong", () => {
    for (const more of [
      { colors: [] },
      { colors: "#ffffff" },
      { tokenColors: 4 },
      { tokenColors: { scope: "comment" } },
      { tokenColors: ["comment"] },
      { tokenColors: [{ scope: 4, settings: { foreground: "#ffffff" } }] },
      { tokenColors: [{ scope: ["comment", 4] }] },
      { tokenColors: [{ scope: "comment", settings: "#ffffff" }] },
    ])
      expect(refused(text({ type: "dark", colors: DARK, ...more })), JSON.stringify(more)).toBe(
        LINES.notTheme,
      );
    expect(
      refused(dark({}, { tokenColors: [{ scope: "string", settings: { foreground: "blue" } }] })),
    ).toBe(LINES.notColour("tokenColors"));
  });

  it("refuses a key written twice with different values, anywhere, and takes it when they agree", () => {
    const twice = [
      '{"type": "dark", "colors": {"editor.background": "#000000", "editor.background": "#111111"}}',
      '{"type": "dark", "type": "light", "colors": {"editor.background": "#000000"}}',
      '{"colors": {"editor.background": "#000000"}, "x": {"a": [1, {"b": 1}], "a": [1, {"b": 2}]}}',
      '{"colors": {"editor.background": "#000000"}, "tokenColors": [{"scope": "comment", "scope": "string"}]}',
      '{"colors": {"editor.background": "#000000"}, "x": {"a": [1], "a": [1, 1]}}',
      '{"colors": {"editor.background": "#000000"}, "x": {"a": {"b": 1}, "a": {"c": 1}}}',
    ];
    for (const source of twice) expect(refused(source), source).toBe(LINES.twice);
    const agreeing =
      '{"type": "dark", "colors": {"editor.background": "#1b1d24", "editor.background": "#1b1d24"}, "x": {"a": [1, {"b": null}], "a": [1, {"b": null}]}}';
    expect(ok(agreeing).palette.canvas).toBe("#1b1d24");
  });

  it("compares numbers as written, never rounded, and apart from strings", () => {
    const file = (a: string, b: string) =>
      `{"type": "dark", "colors": {"editor.background": "#1b1d24"}, "custom": {"x": ${a}, "x": ${b}}}`;
    for (const [a, b] of [
      ["100", "101"],
      ["9007199254740992", "9007199254740993"],
      ["1e400", "2e400"],
      ["0", "1e-400"],
      ["1e-400", "2e-400"],
      ["-1e400", "1e400"],
      ["0.1", "0.10000000000000001"],
      ["1", '"1"'],
      ["[1]", '["1"]'],
      ["1", "true"],
      ["0", "null"],
    ])
      for (const [first, second] of [
        [a, b],
        [b, a],
      ])
        expect(refused(file(first!, second!)), `${first} then ${second}`).toBe(LINES.twice);
    // Long numbers with zeros inside that differ only in their last digit.
    const long = (last: string) => `1${"0".repeat(2000)}1${"0".repeat(2000)}${last}`;
    expect(refused(file(long("1"), long("2")))).toBe(LINES.twice);
    expect(refused(file(`${long("1")}.5`, `${long("1")}.50001`))).toBe(LINES.twice);
    // The same number, however it is written, and an object whose keys come in another order.
    const plain = ok(file("1", "1"));
    for (const [a, b] of [
      ["9007199254740993", "9007199254740993"],
      ["1e400", "1e400"],
      ["1", "1.0"],
      ["1", "10e-1"],
      ["1.5e3", "1500"],
      ["0.001", "1E-3"],
      ["120", "1.2e+2"],
      ["0", "-0"],
      ["0", "0.0e99999"],
      ["10000", "1e4"],
      ["1.000", "1"],
      ["1e+0400", "10e399"],
      [`1${"0".repeat(4095)}`, "1e4095"],
      [`1${"0".repeat(2000)}1`, `1${"0".repeat(2000)}1.000`],
      [`0.${"0".repeat(1000)}1${"0".repeat(1000)}2`, `1.${"0".repeat(1000)}2e-1001`],
      ['"1"', '"1"'],
      ['{"a": true, "b": [null, 2]}', '{"b": [null, 2.0], "a": true}'],
    ])
      expect(ok(file(a!, b!)), `${a} then ${b}`).toEqual(plain);
  });

  it("refuses a file with no color it can use", () => {
    for (const source of [
      "{}",
      text({ name: "Empty", type: "dark" }),
      text({ colors: {} }),
      text({ colors: { "editorCursor.foreground": "#ffffff", "terminal.ansiRed": "#ff0000" } }),
      text({ tokenColors: [{ scope: "markup.bold", settings: { foreground: "#ffffff" } }] }),
      text({ tokenColors: "./syntax.tmTheme", include: "./base.json" }),
    ])
      expect(refused(source), source).toBe(LINES.noColours);
  });

  it("ignores fields and colors it doesn't map, whatever they hold", () => {
    const plain = ok(dark());
    const noisy = ok(
      dark(
        {
          "editorCursor.foreground": "url(https://example.invalid/x)",
          "terminal.ansiRed": { nested: true },
          "editor.fontFamily": "Comic Sans",
        },
        {
          $schema: "vscode://schemas/color-theme",
          author: "Someone",
          semanticHighlighting: true,
          semanticTokenColors: { variable: "#ff0000", "*.declaration": { bold: true } },
          tokenColors: [
            { scope: "markup.bold", settings: { foreground: "not a color", fontStyle: "bold" } },
          ],
        },
      ),
    );
    expect(noisy).toEqual(plain);
  });

  it("never follows or keeps an include, a path, a URL or anything that isn't a color", () => {
    const plain = ok(dark());
    // An include is ignored: what it would have given is worked out instead.
    expect(ok(dark({}, { include: "./other-theme.json" }))).toEqual(plain);
    expect(ok(dark({}, { include: "https://example.invalid/theme.json" }))).toEqual(plain);
    expect(ok(dark({}, { tokenColors: "../../syntaxes/theme.tmTheme" }))).toEqual(plain);
    // A mapped color that tries to carry anything else is refused, with nothing of it in the line.
    for (const smuggled of [
      "url(https://example.invalid/x.png)",
      "var(--accent)",
      "#ffffff; background: url(x)",
      "#fff;",
      "#ffffff}</style><script>alert(1)</script>",
      "/etc/hosts",
      "C:\\Windows\\win.ini",
      "file:///tmp/x",
      "expression(alert(1))",
      "#ffffff !important",
      "#ffffff\n",
    ]) {
      const line = refused(dark({ "textLink.foreground": smuggled }));
      expect(line).toBe(LINES.notColour("textLink.foreground"));
    }
    // A prototype key is a key like any other.
    const proto = ok(
      '{"name": "Synthetic", "type": "dark", "colors": {"editor.background": "#1b1d24", "editor.foreground": "#d6d8de", "__proto__": {"textLink.foreground": "#ff0000"}, "constructor": "#ff0000"}}',
    );
    expect(proto).toEqual(plain);
    expect(({} as Record<string, unknown>)["textLink.foreground"]).toBeUndefined();
  });

  it("returns only its own fields, each holding colors or a cleaned name", () => {
    const read = ok(
      dark(synthetic(7), {
        name: "\u202eTide\u0000 https://example.invalid/a/b?c=d;",
        tokenColors: [
          {
            scope: "comment",
            settings: { foreground: "#a0a0a0", fontStyle: "italic", background: "#000000" },
          },
          { scope: "string", settings: { foreground: "#d0e0a0" } },
        ],
      }),
    );
    expect(Object.keys(read).sort()).toEqual([
      "code",
      "name",
      "ok",
      "palette",
      "side",
      "suggested",
    ]);
    // The name is plain text, kept as text: control and format characters gone.
    expect(read.name).toBe("Tide https://example.invalid/a/b?c=d;");
    const roles = ROLES.map(([role]) => role);
    expect(Object.keys(read.palette).sort()).toEqual([...roles, "tokens"].sort());
    for (const role of roles) expect(read.palette[role]).toMatch(/^#[0-9a-f]{6}$/);
    for (const [token, color] of Object.entries(read.palette.tokens!)) {
      expect(TOKENS.map(([each]) => each)).toContain(token);
      expect(color).toMatch(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/);
    }
    expect(Object.keys(read.code).sort()).toEqual(["comment", "string"]);
    for (const color of Object.values(read.code)) expect(color).toMatch(/^#[0-9a-f]{6}$/);
    const { name: _name, ...rest } = read;
    expect(JSON.stringify(rest)).not.toMatch(/url|var\(|;|\/|\\|<|font|italic/i);
  });

  it("names a cleaned name, or a plain one when the file has none", () => {
    expect(ok(dark({}, { name: "  Harbour Night  " })).name).toBe("Harbour Night");
    expect(ok(dark({}, { name: "x".repeat(80) })).name).toBe("x".repeat(48));
    expect(ok(text({ type: "dark", colors: DARK })).name).toBe("Imported theme");
    expect(ok(dark({}, { name: 12 })).name).toBe("Imported theme");
    expect(ok(dark({}, { name: "\u200b\u0007" })).name).toBe("Imported theme");
  });

  it("says which side it is, and marks a side it worked out as a suggestion", () => {
    const light = { "editor.background": "#f6f4ee" };
    expect(ok(text({ type: "light", colors: light }))).toMatchObject({
      side: "light",
      suggested: false,
    });
    expect(ok(text({ type: "dark", colors: light }))).toMatchObject({
      side: "dark",
      suggested: false,
    });
    expect(ok(text({ colors: light }))).toMatchObject({ side: "light", suggested: true });
    expect(ok(text({ colors: DARK }))).toMatchObject({ side: "dark", suggested: true });
    // High contrast declares its side as plainly, whatever the background.
    for (const [type, side] of [
      ["hcDark", "dark"],
      ["hc-black", "dark"],
      ["hcLight", "light"],
      ["hc-light", "light"],
    ] as const)
      for (const colors of [light, DARK])
        expect(ok(text({ type, colors })), type).toMatchObject({ side, suggested: false });
    expect(ok(text({ type: "hcDark", colors: DARK })).palette).toEqual(ok(dark()).palette);
    expect(ok(text({ type: "hc-black", colors: DARK })).palette).toEqual(ok(dark()).palette);
    // Bare `hc` names no side, and every spelling is read in its own case only.
    for (const type of [
      "hc",
      "hcdark",
      "HCDark",
      "hclight",
      "HCLight",
      "HC-BLACK",
      "Hc-Black",
      "HC-LIGHT",
      "hc-Light",
      "hc_black",
      "vs-dark",
      "vs",
      "Dark",
      "LIGHT",
      1,
      null,
    ])
      expect(ok(text({ type, colors: light }))).toMatchObject({ side: "light", suggested: true });
    // No background: the app's own default side, as a suggestion.
    const none = ok(text({ colors: { "textLink.foreground": "#3a78c0" } }));
    expect(none).toMatchObject({ side: "dark", suggested: true });
    // A background that shows nothing suggests nothing: the same as no background.
    for (const background of ["#fff0", "#ffffff00", "#0000", "#00000000", "#fffe0000"]) {
      const read = ok(
        text({ colors: { "textLink.foreground": "#3a78c0", "editor.background": background } }),
      );
      expect(read, background).toMatchObject({ side: none.side, suggested: true });
      expect(read.palette.canvas, background).toBe(none.palette.canvas);
    }
    // Opaque yellow ends in 00 too, as blue, not opacity; a half see-through one still counts.
    for (const background of ["#ffff00", "#ff0", "#ffffff80", "#fff8"])
      expect(ok(text({ colors: { "editor.background": background } })), background).toMatchObject({
        side: "light",
        suggested: true,
      });
    expect(ok(text({ colors: { "editor.background": "#00000080" } }))).toMatchObject({
      side: "dark",
      suggested: true,
    });
    // A declared side stands over a background that shows nothing.
    for (const [type, side] of [
      ["light", "light"],
      ["hcLight", "light"],
      ["dark", "dark"],
      ["hc-black", "dark"],
    ] as const)
      for (const background of ["#fff0", "#0000"])
        expect(ok(text({ type, colors: { "editor.background": background } }))).toMatchObject({
          side,
          suggested: false,
        });
  });
});

/** Pale colors that already read on a dark side, so the family rules can be checked exactly. */
const C = ["#f0d0d0", "#d0f0d0", "#d0d0f0", "#f0f0d0", "#f0d0f0", "#d0f0f0", "#e8e8e8", "#f8e0c0"];
const code = (rules: unknown[]) => ok(dark({}, { tokenColors: rules })).code;
const rule = (scope: unknown, foreground: string) => ({ scope, settings: { foreground } });

describe("#3454: code colors from tokenColors", () => {
  const families: ReadonlyArray<readonly [CodeGroup, readonly string[]]> = [
    ["comment", ["comment", "punctuation.definition.comment", "markup.quote"]],
    ["keyword", ["keyword", "storage", "support.function", "meta"]],
    ["string", ["string", "string.regexp", "constant.other.symbol", "markup.inserted"]],
    ["literal", ["constant.numeric", "constant.language", "variable", "markup.deleted"]],
    [
      "name",
      ["entity.name", "entity.other.attribute-name", "support.type", "variable.other.property"],
    ],
  ];

  it("reads every family into its group, and the group's earlier families first", () => {
    for (const [group, list] of families) {
      list.forEach((family, i) => {
        // `variable` covers `variable.other.property` too, so it also gives names.
        const also = family === "variable" ? { name: C[i] } : {};
        expect(code([rule(family, C[i]!)]), family).toEqual({ [group]: C[i], ...also });
        // This family and every later one, in either order: this one wins.
        const later = list.slice(i).map((each, j) => rule(each, C[i + j]!));
        for (const order of [later, [...later].reverse()])
          expect(code(order)[group], `${group} from ${family}`).toBe(C[i]);
      });
    }
  });

  it("lets the plain kind speak for its group, and a finer kind only when the plain one is uncolored", () => {
    // The first family of each group is its plain kind; a later family is a finer one.
    for (const [plain, finer, group] of [
      ["string", "string.regexp", "string"],
      ["keyword", "support.function", "keyword"],
      ["keyword", "storage", "keyword"],
      ["entity.name.function", "entity.other.attribute-name", "name"],
      ["entity.name.type", "variable.other.property", "name"],
      ["comment", "punctuation.definition.comment", "comment"],
      ["constant.numeric", "constant.language", "literal"],
      ["constant.numeric", "markup.deleted", "literal"],
      // A selector covering the earlier family speaks for it too.
      ["constant", "constant.language", "literal"],
      ["entity", "entity.other.attribute-name", "name"],
      // So does one that only falls inside it.
      ["string.quoted", "markup.inserted", "string"],
      ["storage.type.class", "meta", "keyword"],
    ] as const) {
      const a = rule(plain, C[0]!);
      const b = rule(finer, C[1]!);
      for (const rules of [
        [a, b],
        [b, a],
      ])
        expect(code(rules)[group], `${plain} and ${finer}`).toBe(C[0]);
      // The finer kind alone, or beside a plain one that gives no color, is used.
      expect(code([b])[group], `${finer} alone`).toBe(C[1]);
      const uncolored = { scope: plain, settings: { fontStyle: "italic" } };
      for (const rules of [
        [uncolored, b],
        [b, uncolored],
      ])
        expect(code(rules)[group], `${finer} beside an uncolored ${plain}`).toBe(C[1]);
    }
    // Inside one family: the best match, and the last rule on a tie.
    expect(code([rule("keyword", C[0]!), rule("keyword", C[1]!)]).keyword).toBe(C[1]);
    expect(code([rule("constant.numeric", C[0]!), rule("constant", C[1]!)]).literal).toBe(C[0]);
    // Unsupported selectors stay ignored, however plain they look.
    expect(code([rule("string.regexp", C[0]!), rule("source.js string", C[1]!)]).string).toBe(C[0]);
  });

  it("reads a scope string, a comma list and a list alike", () => {
    const expected = { comment: C[0], string: C[1] };
    expect(code([rule("comment", C[0]!), rule("string", C[1]!)])).toEqual(expected);
    expect(code([rule("comment, string", C[0]!), rule("string", C[1]!)])).toEqual(expected);
    expect(code([rule(["comment", "string"], C[0]!), rule(["string"], C[1]!)])).toEqual(expected);
    expect(code([rule(" comment ,string.quoted ", C[0]!)])).toEqual({
      comment: C[0],
      string: C[0],
    });
  });

  it("takes the most specific match, and the last rule on a tie", () => {
    // A selector covering the family counts more the more of it it names, whatever the order.
    expect(code([rule("constant", C[0]!), rule("constant.numeric", C[1]!)]).literal).toBe(C[1]);
    expect(code([rule("constant.numeric", C[1]!), rule("constant", C[0]!)]).literal).toBe(C[1]);
    // On a tie, the last rule.
    expect(code([rule("keyword", C[0]!), rule("keyword", C[1]!)]).keyword).toBe(C[1]);
    expect(code([rule("keyword", C[1]!), rule("keyword", C[0]!)]).keyword).toBe(C[0]);
    // A selector inside the family counts only when none covers it; the nearest one first.
    expect(code([rule("string", C[0]!), rule("string.quoted.double", C[1]!)]).string).toBe(C[0]);
    expect(code([rule("string.quoted.double", C[1]!), rule("string.quoted", C[2]!)]).string).toBe(
      C[2],
    );
    expect(code([rule("entity.name.function", C[0]!), rule("entity.name.type", C[1]!)]).name).toBe(
      C[1],
    );
    // A selector inside a nearer family belongs to that family alone.
    expect(code([rule("variable.other.property", C[0]!)])).toEqual({ name: C[0] });
    expect(code([rule("string.regexp.js", C[0]!)])).toEqual({ string: C[0] });
    expect(code([rule("variable.other.property", C[0]!), rule("variable", C[1]!)])).toEqual({
      name: C[0],
      literal: C[1],
    });
    // A selector that covers several families gives them all.
    expect(code([rule("entity", C[3]!)])).toEqual({ name: C[3] });
    // Dotted names match on whole parts only.
    expect(
      code([rule("strings", C[0]!), rule("commentary", C[1]!), rule("keywords.x", C[2]!)]),
    ).toEqual({});
  });

  it("ignores complex selectors, rules without a color, fonts and backgrounds", () => {
    expect(
      code([
        rule("source.js string", C[0]!),
        rule("comment - comment.line", C[1]!),
        rule("(keyword)", C[2]!),
        rule("keyword | storage", C[3]!),
        rule("text.html > meta", C[4]!),
        rule("*", C[5]!),
        { scope: "comment", settings: { fontStyle: "italic", background: "#ff0000" } },
        { scope: "string" },
      ]),
    ).toEqual({});
  });

  it("keeps each code color readable on both code backgrounds, in both appearances", () => {
    const groups = families.map(([group]) => group);
    const floors: Record<CodeGroup, number> = {
      comment: 4.62,
      keyword: 4.66,
      string: 4.6,
      literal: 4.6,
      name: 6.3,
    };
    const sides: Array<[Mode, Record<string, string>, string[]]> = [
      ["dark", DARK, ["#1b1d24", "#2a2d36", "#5a5e68", "#7f7f7f", "#ff0000", "#0000ff"]],
      [
        "light",
        { "editor.background": "#fbf8f1", "editor.foreground": "#24262c" },
        ["#fbf8f1", "#e0e0e0", "#a0a0a0", "#7f7f7f", "#ffff00", "#00ffff"],
      ],
      [
        "dark",
        { "editor.background": "#000000", "textCodeBlock.background": "#ffffff80" },
        ["#000000", "#808080"],
      ],
    ];
    for (const [type, colors, picks] of sides) {
      for (const pick of picks) {
        for (const alpha of ["", "40"]) {
          const rules = families.map(([, list]) => rule(list[0], pick + alpha));
          const read = ok(text({ type, colors, tokenColors: rules }));
          const painted = themeColors(read.palette, type, "accent");
          expect(Object.keys(read.code).sort()).toEqual([...groups].sort());
          for (const group of groups) {
            const color = read.code[group]!;
            expect(color).toMatch(/^#[0-9a-f]{6}$/);
            for (const surface of ["--bg-pane", "--bg-bubble"])
              expect(
                contrastOf(color, painted[surface]!),
                `${type} ${pick}${alpha} ${group} on ${surface}`,
              ).toBeGreaterThanOrEqual(floors[group] - 0.01);
          }
        }
      }
    }
  });
});

describe("#3454: a refusal", () => {
  it("says what was wrong in plain words", () => {
    expect(LINES.notTheme).toBe("That isn't a VS Code color theme file.");
    expect(LINES.tooComplex).toBe("This theme file is too large or too complex to read.");
    expect(LINES.twice).toBe("This theme file gives the same setting two different values.");
    expect(LINES.noColours).toBe("This theme file has no colors Clawtrate can use.");
  });

  it("never throws and never carries part of a result", () => {
    const source = dark(synthetic(11), {
      tokenColors: [
        rule(["comment", "string.quoted"], "#a0a0a0"),
        { settings: { foreground: "#c0c0c0" } },
      ],
    });
    const lines = new Set<string>(
      Object.values(LINES).filter((line): line is string => typeof line === "string"),
    );
    for (let cut = 0; cut < source.length; cut += 3) {
      for (const piece of [
        source.slice(0, cut),
        source.slice(cut),
        source.slice(0, cut) + "\u0000" + source.slice(cut + 1),
      ]) {
        const result = readVscodeTheme(piece);
        if (result.ok) continue;
        expect(Object.keys(result).sort()).toEqual(["line", "ok"]);
        expect(
          lines.has(result.line) ||
            /^[\w.]+ in this file isn't a color\. Nothing was imported\.$/.test(result.line),
        ).toBe(true);
      }
    }
  });
});
