// A theme file from this computer on its way in: which reader, which side, and the draft. Every
// file here is synthetic, written for these checks.
import { describe, expect, it } from "vitest";
import { DARK_BELOW, luminanceOf, paletteFrom } from "../src/appearance/colour.ts";
import { defaults, readThemeFile, themeFileText } from "../src/appearance/theme-file.ts";
import {
  codeRows,
  fileKind,
  importDraft,
  pair,
  readFile,
  sideOf,
  type ReadFile,
} from "../src/appearance/theme-import.ts";
import { THEMES } from "../src/appearance/themes.ts";
import { sideByBackground } from "../src/appearance/vscode-theme.ts";

const vscode = (name: string, type: string | undefined, background: string, more = {}) =>
  JSON.stringify({
    name,
    ...(type ? { type } : {}),
    colors: { "editor.background": background, "textLink.foreground": "#3a78c0" },
    tokenColors: [{ scope: "comment", settings: { foreground: "#8a8f98" } }],
    ...more,
  });
const read = (file: string, text: string): ReadFile => {
  const result = readFile(file, text);
  if (!("theme" in result)) throw new Error(result.line);
  return result;
};

describe("#3487: which reader reads a file", () => {
  it("is decided before anything is read: a Clawtrate file by its version, anything else as VS Code's", () => {
    const iris = THEMES.find((theme) => theme.id === "iris")!;
    expect(fileKind(themeFileText({ ...iris, saved: true }, "dark"))).toBe("clawtrate");
    expect(fileKind('{"version": 1, "photo": "x", "colors": {}}')).toBe("clawtrate");
    for (const text of [
      vscode("Harbour", "dark", "#101318"),
      '// comment\n{"version": 1}',
      '{"version": 1,}',
      '{"version": 2, "colors": {}}',
      '{"version": "1"}',
      "[1]",
      "",
      "not json",
    ])
      expect(fileKind(text), text).toBe("vscode");
  });

  it("a file that fails as VS Code's says the reader's sentence and is never read another way", () => {
    for (const text of ["", "[1]", "{}", '{"version": 2, "colors": {"background": "#000000"}}']) {
      const result = readFile("x.json", text);
      expect(result).toMatchObject({ file: "x.json" });
      expect("line" in result && result.line).toMatch(
        /^(That isn't a VS Code color theme file\.|This theme file has no colors Clawtrate can use\.)$/,
      );
    }
  });
});

describe("#3487: which side a file is", () => {
  it("a stated type decides, high contrast included; a file that states none is set by its background", () => {
    for (const [type, side] of [
      ["dark", "dark"],
      ["light", "light"],
      ["hcDark", "dark"],
      ["hc-black", "dark"],
      ["hcLight", "light"],
      ["hc-light", "light"],
    ] as const) {
      // A background that suggests the other side changes nothing when the file states one.
      const against = side === "dark" ? "#f6f4ee" : "#101318";
      expect(sideOf(read("a.json", vscode("A", type, against)))).toEqual({ side, stated: true });
    }
    for (const type of [undefined, "hc", "vs", "Dark"]) {
      expect(sideOf(read("a.json", vscode("A", type, "#101318")))).toEqual({
        side: "dark",
        stated: false,
      });
      expect(sideOf(read("a.json", vscode("A", type, "#f6f4ee")))).toEqual({
        side: "light",
        stated: false,
      });
    }
  });

  it("the background's side turns at one lightness, and a file with no background is dark", () => {
    // Greys either side of the lightness where black and white text read alike.
    const below = "#757575";
    const above = "#767676";
    expect(luminanceOf(below)).toBeLessThan(DARK_BELOW);
    expect(luminanceOf(above)).toBeGreaterThanOrEqual(DARK_BELOW);
    expect(sideByBackground(below)).toBe("dark");
    expect(sideByBackground(above)).toBe("light");
    expect(sideByBackground(undefined)).toBe("dark");
    // One that shows nothing suggests nothing; one that shows a little still counts.
    expect(sideByBackground("#ffffff00")).toBe("dark");
    expect(sideByBackground("#ffffff01")).toBe("light");
    // The reader uses the same one place.
    const none = JSON.stringify({ colors: { "textLink.foreground": "#3a78c0" } });
    expect(sideOf(read("none.json", none))).toEqual({ side: "dark", stated: false });
    for (const background of [below, above])
      expect(sideOf(read("g.json", vscode("G", undefined, background))).side).toBe(
        sideByBackground(background),
      );
  });

  it("pairs one file or two at different sides, and asks otherwise", () => {
    const dark = read("night.json", vscode("Harbour Dark", "dark", "#101318"));
    const light = read("day.json", vscode("Harbour Light", "light", "#f6f4ee"));
    expect(pair([dark], ["dark"])).toEqual({ ok: true, files: { dark } });
    expect(pair([dark, light], ["dark", "light"])).toEqual({ ok: true, files: { dark, light } });
    expect(pair([dark, light], ["light", "dark"])).toEqual({
      ok: true,
      files: { light: dark, dark: light },
    });
    expect(pair([dark, light], ["dark", "dark"])).toEqual({ ok: false, ask: "same" });
    expect(pair([dark, light], [null, "light"])).toEqual({ ok: false, ask: "side" });
    expect(pair([dark], [null])).toEqual({ ok: false, ask: "side" });
  });
});

describe("#3487: the draft an import opens", () => {
  it("each code group fills the Code row of its own name", () => {
    expect(
      codeRows({
        comment: "#111111",
        keyword: "#222222",
        string: "#333333",
        literal: "#444444",
        name: "#555555",
      }),
    ).toEqual({
      "--code-comment": "#111111",
      "--code-keyword": "#222222",
      "--code-string": "#333333",
      "--code-literal": "#444444",
      "--code-name": "#555555",
    });
    expect(codeRows({ string: "#333333" })).toEqual({ "--code-string": "#333333" });
    expect(codeRows({})).toEqual({});
  });

  it("one file: its own side, the other made from it as a one-sided Clawtrate file is", () => {
    for (const side of ["dark", "light"] as const) {
      const file = read("a.json", vscode("Harbour", side, side === "dark" ? "#101318" : "#f6f4ee"));
      const draft = importDraft({ [side]: file });
      const other = side === "dark" ? "light" : "dark";
      expect(draft.side).toBe(side);
      expect(draft.made).toEqual({ [other]: side });
      expect(draft.palettes[other]).toEqual(
        paletteFrom(other, { canvas: defaults(other).canvas, accent: file.theme.palette.accent }),
      );
      // The same as a Clawtrate file with only this side would give.
      const native = readThemeFile(
        JSON.stringify({
          version: 1,
          appearance: side,
          colors: { accent: file.theme.palette.accent },
        }),
      );
      expect(native.ok && native[other]).toEqual(draft.palettes[other]);
      // The file's code colors are its side's Code rows; the made side has none of its own.
      expect(file.theme.code.comment).toBeDefined();
      expect(draft.palettes[side]).toEqual({
        ...file.theme.palette,
        tokens: { ...file.theme.palette.tokens, ...codeRows(file.theme.code) },
      });
      expect(draft.palettes[other].tokens).toBeUndefined();
      expect(draft.name).toBe("Harbour");
    }
  });

  it("two files: each at its side, none made, one name for both", () => {
    const dark = read("night.json", vscode("Harbour Dark", "dark", "#101318"));
    const light = read("day.json", vscode("Harbour Light", "light", "#f6f4ee"));
    const draft = importDraft({ dark, light });
    expect(draft.made).toEqual({});
    for (const [side, file] of [
      ["dark", dark],
      ["light", light],
    ] as const)
      expect(draft.palettes[side]).toEqual({
        ...file.theme.palette,
        tokens: { ...file.theme.palette.tokens, ...codeRows(file.theme.code) },
      });
    expect(draft.side).toBe("dark");
    expect(draft.name).toBe("Harbour");
    for (const [a, b, name] of [
      ["Tide (Dark)", "Tide (Light)", "Tide"],
      ["Tide - dark", "Tide - light", "Tide"],
      ["Tide", "Tide", "Tide"],
      ["Dark", "Light", "Dark"],
      ["Night", "Day", "Night"],
      ["Harbour Dark", "Harbour Light", "Harbour"],
      ["Night-Dark", "Night-Light", "Night"],
      ["Solarized (Light)", "Solarized (Dark)", "Solarized"],
      // Only a separate closing word goes: a word that ends in "light" or "dark" stays whole.
      ["Moonlight", "Moonlight Day", "Moonlight"],
      ["Twilight", "Twilight Day", "Twilight"],
      ["Starlight", "Starlight Day", "Starlight"],
      ["Daylight", "Daylight Day", "Daylight"],
      ["Moonlight Dark", "Moonlight Light", "Moonlight"],
    ] as const)
      expect(
        importDraft({
          dark: read("a.json", vscode(a, "dark", "#101318")),
          light: read("b.json", vscode(b, "light", "#f6f4ee")),
        }).name,
        `${a} + ${b}`,
      ).toBe(name);
  });
});
