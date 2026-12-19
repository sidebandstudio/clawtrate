// A theme as a file and a saved theme as kept: an import sets only what an export writes, every
// colour that comes in is one this code wrote (`#rrggbb`), and storage is read as untrusted.
import { describe, expect, it } from "vitest";
import {
  cleanName,
  colourOf,
  FILE_COLOURS,
  readSavedThemes,
  readThemeFile,
  savedRecord,
  themeFileName,
  themeFileText,
} from "../src/appearance/theme-file.ts";
import { THEMES, type Theme } from "../src/appearance/themes.ts";

const OCEAN = THEMES.find((theme) => theme.id === "ocean")!;
const HEX = /^#[0-9a-f]{6}$/;

/** A file of the export's shape with `colors` for dark and, optionally, a light variant. */
const file = (colors: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, name: "Harbour", appearance: "dark", colors, ...more });

const NOT_COLOUR = (key: string) => `${key} in this file isn't a color. Nothing was imported.`;
const NOT_THEME = "That isn't a Clawtrate theme file.";

describe("F-774: a colour from outside", () => {
  it("is read from plain colour forms only, and written back as #rrggbb", () => {
    expect(colourOf("#ABC")).toBe("#aabbcc");
    expect(colourOf("#112233")).toBe("#112233");
    expect(colourOf("#11223380")).toBe("#112233");
    expect(colourOf("rgb(17, 34, 51)")).toBe("#112233");
    expect(colourOf("rgb(17 34 51 / 50%)")).toBe("#112233");
    expect(colourOf("oklch(0.5 0.1 240)")).toMatch(HEX);
    expect(colourOf("oklch(50% 0.1 240deg)")).toMatch(HEX);
  });

  it.each([
    "url(https://example.com/x.png)",
    "url(#a)",
    "var(--bg)",
    "red",
    "#123456; background: url(https://example.com)",
    "#123456}",
    "#12345",
    "rgb(300, 0, 0)",
    "oklch(2 0.1 240)",
    "calc(1px)",
    `#${"a".repeat(200)}`,
    "",
    12,
    null,
    { r: 1 },
  ])("refuses %s", (value) => {
    expect(colourOf(value)).toBeNull();
  });
});

describe("F-774: an import", () => {
  it("gives back the theme an export wrote", () => {
    for (const appearance of ["light", "dark"] as const) {
      const read = readThemeFile(themeFileText(OCEAN, appearance));
      expect(read).toEqual({
        ok: true,
        name: "Ocean",
        light: OCEAN.light,
        dark: OCEAN.dark,
        extras: false,
      });
    }
    expect(themeFileName({ ...OCEAN, name: "Deep / Sea: night" })).toBe("deep-sea-night.json");
  });

  it("an export writes the name, light or dark, and every colour of each appearance", () => {
    const written = JSON.parse(themeFileText(OCEAN, "dark"));
    expect(Object.keys(written)).toEqual(["version", "name", "appearance", "colors", "variants"]);
    expect(Object.keys(written.colors)).toEqual(FILE_COLOURS.map(([key]) => key));
    expect(Object.keys(written.variants)).toEqual(["light"]);
  });

  it("drops anything an export doesn't write, and still imports, saying so", () => {
    const read = readThemeFile(
      file(
        { background: "#102030", accent: "#40c0f0", css: "body{}", image: "url(https://x)" },
        { css: ":root{--bg:url(https://example.com)}", background: "url(https://x)", id: "x" },
      ),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.extras).toBe(true);
    for (const palette of [read.light, read.dark])
      for (const value of Object.values(palette)) expect(value).toMatch(HEX);
    expect(read.dark.canvas).toBe("#102030");
    // The light appearance it left out is made from its accent.
    expect(read.light.accent).toBe("#40c0f0");
  });

  it.each([
    ["a url()", "url(https://example.com/x.png)"],
    ["a var()", "var(--bg)"],
    ["an over-long string", `#${"0".repeat(5000)}`],
    ["a value with ;", "#102030; background: red"],
    ["a value with }", "#102030}"],
  ])("refuses the whole file for %s, naming the key", (_, value) => {
    expect(readThemeFile(file({ background: "#102030", accent: value }))).toEqual({
      ok: false,
      line: NOT_COLOUR("accent"),
    });
    expect(
      readThemeFile(file({ background: "#102030" }, { variants: { light: { sidebar: value } } })),
    ).toEqual({ ok: false, line: NOT_COLOUR("sidebar") });
  });

  it("refuses a file over 256 KB", () => {
    const big = file({ background: "#102030" }, { padding: "x".repeat(300 * 1024) });
    expect(readThemeFile(big)).toEqual({
      ok: false,
      line: "Choose a theme file smaller than 256 KB.",
    });
  });

  it.each([
    ["not JSON", "<html><script>alert(1)</script></html>"],
    ["empty", ""],
    ["an array", "[]"],
    ["no version", JSON.stringify({ name: "x", colors: { background: "#000000" } })],
    ["another version", JSON.stringify({ version: 2, colors: { background: "#000000" } })],
    ["no colours", JSON.stringify({ version: 1, name: "x" })],
    ["no colour it knows", JSON.stringify({ version: 1, colors: { canvasColor: "#000000" } })],
  ])("says a file that is %s isn't a theme file", (_, text) => {
    expect(readThemeFile(text)).toEqual({ ok: false, line: NOT_THEME });
  });

  it("is not polluted by __proto__ or constructor keys", () => {
    const text =
      '{"version":1,"name":"P","__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}},' +
      '"colors":{"__proto__":{"background":"url(https://x)"},"background":"#102030","constructor":"#ffffff"}}';
    const read = readThemeFile(text);
    expect(read.ok).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    if (read.ok) {
      expect(read.dark.canvas).toBe("#102030");
      expect(read.extras).toBe(true);
    }
  });

  it("refuses an object of 10,000 entries without reading them as colours", () => {
    const colors: Record<string, string> = { background: "#102030" };
    for (let i = 0; i < 10_000; i += 1) colors[`k${i}`] = "#000000";
    expect(readThemeFile(file(colors))).toEqual({ ok: false, line: NOT_THEME });
  });

  it("cleans a name: control characters out, 48 characters at most, and a missing one named", () => {
    const read = readThemeFile(file({ background: "#102030" }, { name: "Har\u0000bour‮\n\tnight" }));
    expect(read.ok && read.name).toBe("Harbournight");
    const long = readThemeFile(file({ background: "#102030" }, { name: "x".repeat(300) }));
    expect(long.ok && long.name).toBe("x".repeat(48));
    for (const name of [undefined, "", "\u0000\u0001", 7])
      expect(
        (readThemeFile(file({ background: "#102030" }, { name })) as { name: string }).name,
      ).toBe("Imported theme");
    expect(cleanName("  ok  ")).toBe("ok");
  });
});

describe("F-774: saved themes read back from storage", () => {
  const good = savedRecord({ ...OCEAN, id: "custom-0123456789abcdef", name: "Harbour" });

  it("load as written", () => {
    expect(readSavedThemes(JSON.stringify([good]))).toEqual([
      { id: good.id, name: "Harbour", light: OCEAN.light, dark: OCEAN.dark, saved: true },
    ]);
  });

  it.each([
    ["a url()", "url(https://example.com/x.png)"],
    ["a var()", "var(--accent)"],
    ["an upper-case hex", "#ABCDEF"],
    ["a short hex", "#abc"],
    ["a value with ;", "#abcdef;"],
  ])("leave out a record with %s, and keep the rest", (_, value) => {
    const bad = { ...good, id: "custom-fedcba9876543210", dark: { ...good.dark, accent: value } };
    expect(readSavedThemes(JSON.stringify([bad, good])).map((theme) => theme.id)).toEqual([
      good.id,
    ]);
  });

  it.each([
    ["a missing colour", { ...good, light: { ...good.light, text: undefined } }],
    ["another id", { ...good, id: "ocean" }],
    ["a name with control characters", { ...good, name: "Har\u0000bour" }],
    ["an empty name", { ...good, name: "" }],
    ["no dark", { ...good, dark: null }],
  ])("leave out a record with %s", (_, record) => {
    expect(readSavedThemes(JSON.stringify([record]))).toEqual([]);
  });

  it("read nothing from storage that isn't a list, and never throw", () => {
    for (const raw of [null, "", "{", "{}", '"x"', "null", JSON.stringify([null, 1, "x"])])
      expect(readSavedThemes(raw)).toEqual([]);
  });
});

describe("#3218: optional theme settings", () => {
  const look = {
    font: "editorial",
    density: "airy",
    shape: "soft",
    composer: "floating",
    rail: "outline",
    finish: "paper",
    depth: "vivid",
  } as const;
  const layout = {
    frame: "wings",
    shot: "wide",
    effect: "pollen",
    aura: "northern",
    motion: "slow",
    emblem: "leaf",
    heading: "serif",
    trim: "etched",
    composer: "light",
    leftFocus: 0,
    rightFocus: 100,
    heightFocus: 50,
  } as const;
  const settings = { scene: "harbor", look, layout } as const;
  // Without Ocean's own snow, which a file leaves out: these are the choices both keep.
  const { alive: _alive, ...stored } = OCEAN;
  const theme = { ...stored, id: "custom-0123456789abcdef", ...settings };

  it("shares the same choices across both palettes and keeps them on this device", () => {
    for (const side of ["dark", "light"] as const) {
      const text = themeFileText(theme, side);
      expect(JSON.parse(text)).toMatchObject({ version: 1, appearance: side, ...settings });
      expect(readThemeFile(text)).toEqual({
        ok: true,
        name: theme.name,
        light: theme.light,
        dark: theme.dark,
        extras: false,
        ...settings,
      });
    }
    expect(readSavedThemes(JSON.stringify([savedRecord(theme)]))).toEqual([
      { ...theme, saved: true },
    ]);
  });

  it("reads every scene on its own and fills in a missing shot", () => {
    for (const scene of [
      "cape",
      "harbor",
      "alpine",
      "night",
      "city",
      "pines",
      "isle",
      "petals",
      "desert",
      "aurora",
      "peaks",
    ]) {
      expect(readThemeFile(file({ accent: "#abc" }, { scene }))).toMatchObject({
        ok: true,
        scene,
        extras: false,
      });
    }
    expect(
      readThemeFile(file({ accent: "#abc" }, { layout: { ...layout, shot: undefined } })),
    ).toMatchObject({
      ok: true,
      layout: { ...layout, shot: "close" },
      extras: false,
    });
  });

  it.each([
    ["scene", "unknown"],
    ["scene", null],
    ["look", []],
    ["look", { ...look, rail: "other" }],
    ["look", { ...look, depth: undefined }],
    ["layout", { ...layout, shot: null }],
    ["layout", { ...layout, extra: true }],
    ["layout", { ...layout, motion: "fast" }],
    ["layout", { ...layout, leftFocus: -1 }],
    ["layout", { ...layout, rightFocus: 101 }],
    ["layout", { ...layout, heightFocus: 0.5 }],
    ["layout", { ...layout, heightFocus: "60" }],
  ] as const)("drops an unreadable %s on read and refuses it on write (%j)", (key, value) => {
    const bad = { ...settings, [key]: value };
    const expected = { ...settings } as Record<string, unknown>;
    delete expected[key];
    const read = readThemeFile(file({ background: "#102030" }, bad));
    const [local] = readSavedThemes(
      JSON.stringify([{ ...savedRecord(OCEAN), id: theme.id, ...bad }]),
    );
    for (const loaded of [read, local]) {
      expect(loaded).toMatchObject({
        ...expected,
        dark: { canvas: loaded === read ? "#102030" : OCEAN.dark.canvas },
      });
      expect(loaded).not.toHaveProperty(key);
    }
    const invalid = { ...theme, ...bad };
    expect(() => themeFileText(invalid, "light")).toThrow();
    expect(() => savedRecord(invalid)).toThrow();
  });

  it("reads only known look choices and never exports arbitrary fields or pictures", () => {
    const more = {
      ...settings,
      look: { ...look, style: "other" },
      art: {} as NonNullable<Theme["art"]>,
      photo: "picture",
    };
    const read = readThemeFile(file({ accent: "#abc" }, more));
    expect(read).toMatchObject(settings);
    if (!read.ok) throw new Error(read.line);
    expect(read.look).toEqual(look);
    const shared = JSON.parse(themeFileText({ ...theme, ...read }, "dark"));
    expect(shared).not.toHaveProperty("photo");
    expect(shared).not.toHaveProperty("art");
    expect(shared.look).toEqual(look);
    expect(() => savedRecord({ ...theme, ...more })).toThrow();
  });
});
