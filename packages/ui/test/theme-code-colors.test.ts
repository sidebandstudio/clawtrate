// A theme's own colors for code: five optional colors per side, painted only on code, each
// readable on both code backgrounds, kept and shared as the theme's other overrides are.
import { describe, expect, it } from "vitest";
import { contrastOf, type Mode } from "../src/appearance/colour.ts";
import { editorColors } from "../src/appearance/editor-colors.ts";
import { CODE_BORROWS, PAINT_TOKENS, paintToken } from "../src/appearance/paint-tokens.ts";
import { themeTokens } from "../src/appearance/paint.ts";
import { createAppearanceStore, type AppearanceHost } from "../src/appearance/store.ts";
import { readThemeFile, savedRecord, themeFileText } from "../src/appearance/theme-file.ts";
import {
  themeColors,
  type ThemePalette,
  type TokenName,
} from "../src/appearance/theme-overrides.ts";
import { THEMES, type Theme } from "../src/appearance/themes.ts";

const CODE = Object.keys(CODE_BORROWS) as TokenName[];
/** The floor of the color each code color stands in for (paint.ts, `legible`). */
const FLOORS: Record<string, number> = {
  "--code-comment": 4.62,
  "--code-keyword": 4.66,
  "--code-string": 4.6,
  "--code-literal": 4.6,
  "--code-name": 6.3,
};
const SIDES = (["dark", "light"] as const).flatMap((mode) =>
  (["accent", "neutral"] as const).map((bubbles) => ({ mode, bubbles })),
);
const iris = THEMES.find((theme) => theme.id === "iris")!;

/** Colors a code color might be given, readable or not, solid and see-through. */
const PICKS = ["#000000", "#ffffff", "#767676", "#ff3b30", "#2a6fc9", "#c9f0d0", "#30303080"];

describe("#3454: code's own colors", () => {
  it("are five rows in a Code group, each borrowing the color code takes today", () => {
    expect(PAINT_TOKENS.filter((row) => row.group === "Code").map((row) => row.name)).toEqual([
      "Comments",
      "Keywords",
      "Strings",
      "Numbers",
      "Names",
    ]);
    expect(CODE_BORROWS).toEqual({
      "--code-comment": "--text-faint",
      "--code-keyword": "--accent",
      "--code-string": "--warn",
      "--code-literal": "--danger",
      "--code-name": "--text",
    });
  });

  it("each falls back to the color it borrows, for every theme and side, and follows its edits", () => {
    for (const theme of THEMES) {
      for (const { mode, bubbles } of SIDES) {
        const plain = themeTokens(theme[mode], mode, bubbles);
        for (const code of CODE) expect(plain[code]).toBe(plain[CODE_BORROWS[code]!]);
        // The borrowed row set by the theme itself: code follows its painted value.
        for (const code of CODE) {
          const borrowed = CODE_BORROWS[code] as TokenName;
          for (const pick of ["#000000", "#ffffff", "#ab548c70"]) {
            const t = themeColors({ ...theme[mode], tokens: { [borrowed]: pick } }, mode, bubbles);
            expect(t[code], `${theme.name} ${mode} ${code} after ${borrowed} ${pick}`).toBe(
              t[borrowed],
            );
          }
        }
      }
    }
  });

  it("a code color changes only code: every other color stays as the theme paints it", () => {
    for (const theme of THEMES) {
      for (const { mode, bubbles } of SIDES) {
        const before = themeColors(theme[mode], mode, bubbles);
        for (const code of CODE) {
          const after = themeColors(
            { ...theme[mode], tokens: { [code]: "#2a6fc9" } },
            mode,
            bubbles,
          );
          for (const key of Object.keys(before))
            if (key !== code) expect(after[key], `${theme.name} ${code}: ${key}`).toBe(before[key]);
        }
      }
    }
  });

  it("each is readable on both code backgrounds at its floor, also after Background and those surfaces change", () => {
    const changes: Array<Partial<Record<TokenName, string>>> = [
      {},
      { "--bg": "#000000" },
      { "--bg": "#ffffff" },
      { "--bg": "#2b5d8a" },
      { "--bg-pane": "#ffffff" },
      { "--bg-bubble": "#000000" },
      { "--bg-pane": "#3a3a3a", "--bg-bubble": "#d0d0d0" },
    ];
    for (const theme of [iris, ...THEMES.filter((t) => t.id !== "iris").slice(0, 3)]) {
      for (const { mode, bubbles } of SIDES) {
        for (const change of changes) {
          for (const pick of PICKS) {
            const tokens = { ...change, ...Object.fromEntries(CODE.map((code) => [code, pick])) };
            const t = themeColors({ ...theme[mode], tokens }, mode, bubbles);
            for (const code of CODE) {
              const context = `${theme.name} ${mode} ${JSON.stringify(change)} ${code} ${pick}`;
              expect(t[code], context).toMatch(/^#[0-9a-f]{6}$/);
              // Its own color, or the borrowed one when its own can't be made readable.
              const own = t[code] !== t[CODE_BORROWS[code]!] || pick.slice(0, 7) === t[code];
              if (own)
                for (const surface of ["--bg-pane", "--bg-bubble"])
                  expect(
                    contrastOf(t[code]!, t[surface]!),
                    `${context} on ${surface}`,
                  ).toBeGreaterThanOrEqual(FLOORS[code]! - 0.01);
            }
          }
        }
      }
    }
  });

  it("a readable color is kept as it is, and an unreadable one moves only in lightness", () => {
    const dark = themeColors(
      { ...iris.dark, tokens: { "--code-string": "#c9f0d0" } },
      "dark",
      "accent",
    );
    expect(dark["--code-string"]).toBe("#c9f0d0");
    const light = themeColors(
      { ...iris.light, tokens: { "--code-string": "#c9f0d0" } },
      "light",
      "accent",
    );
    expect(light["--code-string"]).not.toBe("#c9f0d0");
    for (const surface of ["--bg-pane", "--bg-bubble"])
      expect(contrastOf(light["--code-string"]!, light[surface]!)).toBeGreaterThanOrEqual(4.59);
  });
});

/** A page and device of its own. */
function page(start: Record<string, string> = {}) {
  const storage = new Map(Object.entries(start));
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
  return { store, storage, style };
}

const ID = "custom-abc123456789abcd";
const withCode = (code: Partial<Record<TokenName, string>>, light = {}): Theme => ({
  ...iris,
  id: ID,
  name: "Harbour",
  saved: true,
  dark: { ...iris.dark, tokens: { "--border": "#11223344", ...code } },
  light: { ...iris.light, ...(Object.keys(light).length ? { tokens: light } : {}) },
});

describe("#3454: painting code's own colors", () => {
  it("paints only what the theme sets; code it leaves takes the borrowed color where it is drawn", () => {
    const theme = withCode({ "--code-keyword": "#d0a0f0" });
    const { style } = page({
      "saved-themes": JSON.stringify([savedRecord(theme)]),
      themes: JSON.stringify({ dark: ID, light: ID }),
    });
    expect(style.get("--code-keyword")).toBe("#d0a0f0");
    for (const code of CODE.filter((each) => each !== "--code-keyword"))
      expect(style.has(code), code).toBe(false);
    // A theme with no code colors paints none.
    const plain = page({ themes: JSON.stringify({ dark: "iris", light: "iris" }) });
    for (const code of CODE) expect(plain.style.has(code), code).toBe(false);
    expect(plain.style.get("--accent")).toBe(themeTokens(iris.dark, "dark", "accent")["--accent"]);
  });
});

describe("#3454: code's own colors in a file and on the device", () => {
  it("travel in an exported file and come back the same", () => {
    const theme = withCode(
      { "--code-comment": "#8a8f98", "--code-name": "#f0f0f0" },
      {
        "--code-literal": "#9a3412",
      },
    );
    for (const side of ["dark", "light"] as Mode[]) {
      const back = readThemeFile(themeFileText(theme, side));
      expect(back).toMatchObject({ ok: true, extras: false, dark: theme.dark, light: theme.light });
    }
  });

  it("a file with an unknown code color or one that isn't a color is refused whole", () => {
    for (const tokens of [
      { "--code-future": "#abcdef" },
      { "--code-comment": "red" },
      { "--code-comment": "var(--accent)" },
      { "--code-keyword": "#abcdef", "--code-name": "#12" },
    ]) {
      const file = {
        version: 1,
        name: "Bad",
        appearance: "dark",
        colors: { ...savedRecord(iris).dark, tokens },
      };
      expect(readThemeFile(JSON.stringify(file))).toEqual({
        ok: false,
        line: "That isn't a Clawtrate theme file.",
      });
    }
  });

  for (const [problem, field] of [
    ["an unknown code color", { "--code-future": "#abc123" }],
    ["a damaged code color", { "--code-comment": "damaged" }],
  ] as const) {
    it(`#3454: ${problem} on the device costs nothing, survives writes and Delete then Undo, and is never painted or exported`, () => {
      const theme = {
        ...withCode({ "--code-keyword": "#d0a0f0" }),
        wallpaper: "a".repeat(64),
      };
      const record = savedRecord(theme);
      const kept = {
        ...record,
        dark: { ...record.dark, tokens: { ...record.dark.tokens, ...field } },
      };
      const { store, storage, style } = page({
        "saved-themes": JSON.stringify([kept]),
        themes: JSON.stringify({ dark: ID, light: ID }),
      });
      const loaded = store.shownTheme();
      expect(loaded).toMatchObject({ id: ID, name: "Harbour", wallpaper: "a".repeat(64) });
      expect(loaded.dark.tokens).toEqual(theme.dark.tokens);
      expect(style.get("--code-keyword")).toBe("#d0a0f0");
      expect(style.has("--code-future")).toBe(false);
      expect(style.has("--code-comment")).toBe(false);
      const exported = JSON.parse(themeFileText(loaded, "dark")).colors.tokens;
      expect(exported).toEqual(theme.dark.tokens);
      const raw = () => JSON.parse(storage.get("saved-themes") ?? "[]")[0];
      // An unrelated write and a rename keep it.
      store.chooseBubbles("neutral");
      expect(raw()).toEqual(kept);
      store.saveTheme({ ...loaded, name: "Harbour night" });
      expect(raw()).toEqual({ ...kept, name: "Harbour night" });
      // Delete then Undo keeps it.
      const undo = store.deleteTheme(ID)!;
      expect(storage.has("saved-themes")).toBe(false);
      expect(store.restoreTheme(undo)).toBe(true);
      expect(raw()).toEqual({ ...kept, name: "Harbour night" });
    });
  }

  it("an older app that rewrites the theme with its colors alone loses the code colors and nothing else", () => {
    const theme = { ...withCode({ "--code-keyword": "#d0a0f0" }), wallpaper: "a".repeat(64) };
    const record = savedRecord(theme);
    // What a build from before overrides writes: each side's ten colors, and its settings kept.
    const older = {
      ...record,
      dark: Object.fromEntries(Object.entries(record.dark).filter(([key]) => key !== "tokens")),
    };
    const { store, style } = page({
      "saved-themes": JSON.stringify([older]),
      themes: JSON.stringify({ dark: ID, light: ID }),
    });
    const loaded = store.shownTheme();
    expect(loaded).toMatchObject({ id: ID, name: "Harbour", wallpaper: "a".repeat(64) });
    const { tokens: _tokens, ...colors } = theme.dark;
    expect(loaded.dark).toEqual(colors);
    for (const code of CODE) expect(style.has(code)).toBe(false);
  });
});

describe("#3454: code's own colors in the editor", () => {
  const side = { mode: "dark" as const, bubbles: "accent" as const };
  const row = (token: string) => paintToken(token)!;
  const NAMES: Record<string, string> = {
    "--code-comment": "Faint text",
    "--code-keyword": "Accent",
    "--code-string": "Needs you",
    "--code-literal": "Error",
    "--code-name": "Text",
  };

  it("each row names the row it borrows, then steps through its states", () => {
    for (const code of CODE) {
      const name = NAMES[code]!;
      const plain = editorColors(iris.dark, side);
      expect(plain.describe(row(code)).line).toBe(`From ${name}`);
      expect(plain.describe(row(code)).reset).toBeUndefined();
      // Changed here.
      const changed = plain.edit(code, "#c0d0e0");
      const here = editorColors(changed, side, iris.dark).describe(row(code));
      expect(here.line).toBe(`Set here · was from ${name}`);
      expect(here.reset!().palette).toEqual(iris.dark);
      // Carried by the theme.
      const own: ThemePalette = { ...iris.dark, tokens: { [code]: "#c0d0e0" } };
      const carried = editorColors(own, side).describe(row(code));
      expect(carried.line).toBe("Set by this theme");
      // Changed from the theme's own, then Reset back to it, then to the borrowed color.
      const again = editorColors(own, side).edit(code, "#a0b0c0");
      const step = editorColors(again, side, own).describe(row(code));
      expect(step.line).toBe("Set here · was set by this theme");
      const first = step.reset!();
      expect(first.palette.tokens).toEqual({ [code]: "#c0d0e0" });
      const second = editorColors(first.palette, side, first.underlying).describe(row(code))
        .reset!();
      expect(second.palette.tokens).toBeUndefined();
      expect(editorColors(second.palette, side, second.underlying).describe(row(code)).line).toBe(
        `From ${name}`,
      );
    }
  });

  it("Simple counts them among the colors set in Advanced", () => {
    expect(editorColors(iris.dark, side).extraCount).toBe(
      editorColors({ ...iris.dark, tokens: {} }, side).extraCount,
    );
    const base = editorColors(iris.dark, side).extraCount;
    const tokens = { "--code-comment": "#8a8f98", "--code-name": "#f0f0f0" };
    expect(editorColors({ ...iris.dark, tokens }, side).extraCount).toBe(base + 2);
  });
});
