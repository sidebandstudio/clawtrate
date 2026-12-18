import { describe, expect, it } from "vitest";
import { contrastOf, luminanceOf, mix, paletteFrom } from "../src/appearance/colour.ts";
import { editorColors, paintColor, sameColors } from "../src/appearance/editor-colors.ts";
import {
  PAINT_TOKENS,
  paintToken,
  readableList,
  sourceLine,
} from "../src/appearance/paint-tokens.ts";
import {
  readSavedThemes,
  readThemeFile,
  savedRecord,
  savedThemesText,
  themeFileText,
} from "../src/appearance/theme-file.ts";
import {
  disabledLabel,
  over,
  readOverrides,
  themeColors,
  type TokenName,
  type ThemePalette,
} from "../src/appearance/theme-overrides.ts";
import { THEMES, type Theme } from "../src/appearance/themes.ts";

it("#3438: every built-in color shows the table's source for the current theme and message style", () => {
  for (const theme of THEMES) {
    for (const mode of ["dark", "light"] as const) {
      for (const bubbles of ["accent", "neutral"] as const) {
        const side = { mode, bubbles };
        const colors = editorColors(theme[mode], side);
        for (const row of PAINT_TOKENS) {
          expect(colors.describe(row).line).toBe(sourceLine(row, side, theme[mode]).words);
        }
      }
    }
  }
});

const gallery = THEMES.find((theme) => theme.id === "moonrise")!;
const theme: Theme = {
  id: "custom-1020304050607080",
  name: "Tide",
  saved: true,
  dark: { ...gallery.dark, tokens: { "--bg-inset": "#190f18", "--bg-hover": "#abc12320" } },
  light: { ...gallery.light, tokens: { "--shadow-pop": "#65757751", "--text-faint": "#282562" } },
};

it("#3438: theme files and device storage keep each appearance's own overrides", () => {
  for (const side of ["light", "dark"] as const) {
    const text = themeFileText(theme, side);
    expect(readThemeFile(text)).toMatchObject({
      ok: true,
      extras: false,
      dark: theme.dark,
      light: theme.light,
    });
    expect(JSON.parse(text).colors.tokens).toEqual(theme[side].tokens);
  }
  expect(readSavedThemes(JSON.stringify([savedRecord(theme)]))).toEqual([theme]);
  expect(
    readOverrides(Object.fromEntries(PAINT_TOKENS.map(({ token }) => [token, "#AABBCC84"]))),
  ).toEqual(Object.fromEntries(PAINT_TOKENS.map(({ token }) => [token, "#aabbcc84"])));
});

it("#3438: a bad override stays on the device without losing colors or passing file checks", () => {
  for (const tokens of [
    null,
    [],
    "blue",
    { "--unknown": "#123456" },
    { constructor: "#123456" },
    ...["#abc", "#1234567", "#123456789", "transparent", "url(x)", "var(--text)", 42, {}].map(
      (value) => ({ "--border": "#010203", "--text": value }),
    ),
  ]) {
    const record = savedRecord(theme);
    const dark = { ...record.dark, tokens };
    const raw = JSON.stringify([{ ...record, dark }]);
    const clean = readSavedThemes(raw);
    const { tokens: _picks, ...colors } = theme.dark;
    const valid =
      tokens && typeof tokens === "object" && "--border" in tokens
        ? { "--border": "#010203" }
        : undefined;
    expect(clean).toEqual([{ ...theme, dark: { ...colors, ...(valid && { tokens: valid }) } }]);
    expect(JSON.parse(themeFileText(clean[0]!, "dark")).colors.tokens).toEqual(valid);
    expect(JSON.parse(savedThemesText(clean, raw)!)[0].dark.tokens).toEqual(tokens);
    expect(readThemeFile(JSON.stringify({ version: 1, colors: dark })).ok).toBe(false);
    expect(
      readThemeFile(
        JSON.stringify({
          version: 1,
          appearance: "light",
          colors: record.light,
          variants: { dark },
        }),
      ).ok,
    ).toBe(false);
  }
});

for (const mode of ["dark", "light"] as const) {
  const side = { mode, bubbles: "accent" } as const;
  const original = gallery[mode];
  const dark = mode === "dark";
  const paper = dark ? "#000000" : "#ffffff";
  const ink = dark ? "#ffffff" : "#000000";
  describe(mode, () => {
    it("#3438: Reset steps from a panel edit through each stored choice to its formula", () => {
      const custom = {
        ...original,
        sidebar: ink,
        text: paper,
        muted: ink,
        message: paper,
        raised: ink,
        warning: ink,
        error: paper,
      };
      const start = editorColors(custom, side);
      expect(start.extraCount).toBe(7);
      for (const key of [
        "--bg-rail",
        "--text",
        "--text-muted",
        "--bubble-user",
        "--bg-raised",
        "--warn",
        "--danger",
      ] as const) {
        const row = paintToken(key)!;
        const mix = key === "--bg-raised" ? " + Background" : "";
        expect(start.describe(row).line).toBe("Set by this theme" + mix);
        const changed = editorColors(start.edit(key, "#aabcde"), side, custom).describe(row);
        expect(changed.line).toBe("Set here · was set by this theme" + mix);
        const first = changed.reset!();
        expect(first.palette).toEqual(custom);
        const restored = editorColors(first.palette, side, first.underlying).describe(row);
        expect(restored.line).toBe("Set by this theme" + mix);
        const second = restored.reset!();
        const worked = editorColors(second.palette, side, second.underlying);
        expect(worked.extraCount).toBe(6);
        expect(worked.describe(row).line).toBe(
          key === "--text-muted"
            ? "From Background + Accent"
            : editorColors(original, side).describe(row).line,
        );
        expect(worked.describe(row).reset).toBeUndefined();
      }
    });

    it("#3438: source lines use visible row names and reflect the appearance and message style", () => {
      const line = (key: TokenName) => editorColors(original, side).describe(paintToken(key)!).line;
      expect(line("--text-muted")).toBe("From Background + Text");
      if (!dark)
        expect(line("--button-fill-hover")).toBe("From Background + Cards and menus + Text");
      const edited = editorColors(original, side).edit("--text-muted", ink);
      expect(editorColors(edited, side, original).describe(paintToken("--text-muted")!).line).toBe(
        "Set here · was from Background + Text",
      );
      expect(line("--text-faint")).toBe("From Muted text");
      expect(line("--warn-soft")).toBe("From Needs you");
      expect(line("--danger-line")).toBe("From Error");
      expect(line("--button-fill")).toBe(
        dark ? "From Background + Text" : "From Background + Cards and menus",
      );
      for (const key of ["--accent-on", "--bubble-user-text"] as const)
        expect(line(key)).toBe("From Background");
      for (const row of PAINT_TOKENS) {
        if (row.group === "Shadows" || row.token === "--bg-scrim")
          expect(line(row.token)).toBe(dark ? "Same in every theme" : "From Text");
        if (row.group === "Charts") expect(line(row.token)).toBe("Same in every theme");
        expect(line(row.token)).not.toMatch(/\b(Warning|Raised|Muted(?! text))\b/);
      }
      const neutral = editorColors({ ...original, message: ink }, { mode, bubbles: "neutral" });
      expect(neutral.describe(paintToken("--bubble-user")!).line).toBe("From Text");
      expect(neutral.extraCount).toBe(0);
    });

    it("#3438: editing a base preserves Secondary and does not relabel generated colors as edits", () => {
      const opened = { ...original, second: original.accent };
      for (const key of ["--bg", "--accent"] as const) {
        const row = paintToken(key)!;
        const start = editorColors(opened, side);
        expect(start.describe(row).line).toBe("Base color");
        const next = start.edit(key, key === "--bg" ? paper : ink);
        expect(next.second).toBe(opened.second);
        const edited = editorColors(next, side, opened);
        const before = key === "--bg" ? opened.canvas : opened.accent;
        expect(edited.describe(row).line).toBe("Set here · was " + before);
        expect(edited.describe(row).reset!().palette).toEqual(opened);
        expect(edited.describe(paintToken("--text-muted")!).line).toBe("From Background + Text");
      }
    });

    it("#3438: matching a theme choice with Accent is not an edit to Your messages", () => {
      const opened = { ...original, message: ink };
      const match = editorColors(opened, side).edit("--accent", ink);
      const editing = editorColors(match, side, opened);
      const message = editing.describe(paintToken("--bubble-user")!);
      expect(message.line).toBe("From Accent");
      expect(message.reset).toBeUndefined();
      expect(editing.extraCount).toBe(0);
      expect(editing.describe(paintToken("--accent")!).reset!().palette).toEqual(opened);
    });

    it("#3438: an imported base override is a base color and Reset restores its original value", () => {
      const opened = { ...original, tokens: { "--accent": "#5987ed" } };
      const start = editorColors(opened, side);
      const row = paintToken("--accent")!;
      expect(start.describe(row).line).toBe("Base color");
      expect(start.extraCount).toBe(0);
      const next = editorColors(start.edit("--accent", ink), side, opened).describe(row);
      expect(next.line).toBe("Set here · was #5987ed");
      expect(next.reset!().palette).toEqual(opened);
    });

    it("#3438: a saved opacity override starts as a theme choice and resets one level at a time", () => {
      const opened = { ...original, tokens: { "--bg-hover": "#12457833" } };
      const row = paintToken("--bg-hover")!;
      const start = editorColors(opened, side);
      expect(start.describe(row).line).toBe("Set by this theme");
      const next = start.edit(row.token, "#234567aa");
      const reset = editorColors(next, side, opened).describe(row).reset!();
      expect(reset.palette).toEqual(opened);
      const removed = editorColors(reset.palette, side, reset.underlying).describe(row).reset!();
      expect(removed.palette).toEqual(original);
      const changed = editorColors(removed.palette, side, removed.underlying).edit(
        row.token,
        "#12563444",
      );
      expect(editorColors(changed, side, removed.underlying).describe(row).line).toBe(
        "Set here · was the same in every theme",
      );
    });

    it("#3438: Simple recomputes dependent colors and keeps a theme's other choices", () => {
      const before = editorColors(original, side);
      expect(before.extraCount).toBe(0);
      const accent = dark ? "#bbeedd" : "#231029";
      const next = before.edit("--accent", accent);
      expect(next).toEqual(
        paletteFrom(mode, { accent, canvas: original.canvas, second: original.second }),
      );
      expect(sameColors(editorColors(next, side).edit("--accent", original.accent), original)).toBe(
        true,
      );
      const own = THEMES.find((item) => item.id === "ocean")![mode];
      const copy = editorColors({ ...own, tokens: { "--border": "#25263344" } }, side).edit(
        "--bg",
        paper,
      );
      expect(copy).toEqual({ ...own, canvas: paper, tokens: { "--border": "#25263344" } });
    });

    it("#3438: role edits feed related colors, derived edits and Reset change only their own choice", () => {
      const role = editorColors(original, side).edit("--warn", ink);
      expect(role.warning).toBe(ink);
      expect(themeColors(role, mode, "accent")["--warn-soft"]).toContain(ink);
      const custom = editorColors(role, side).edit("--bg-raised", paper);
      expect(custom.raised).toBe(original.raised);
      expect(custom.tokens).toEqual({ "--bg-raised": paper });
      expect(editorColors(custom, side).edit("--bg-raised")).toEqual(role);
      const message = editorColors(role, { mode, bubbles: "neutral" }).edit("--bubble-user", ink);
      expect(message.text).toBe(role.text);
      expect(message.tokens).toEqual({ "--bubble-user": ink });
    });

    it("#3438: text and marks stay legible on overridden surfaces, including translucent tints", () => {
      const palette: ThemePalette = {
        ...original,
        tokens: {
          "--bg-pane": ink,
          "--bg-bubble": ink,
          "--bg-inset": ink,
          "--bg-raised": ink,
          "--button-fill": ink,
          "--button-fill-hover": ink,
          "--bg-selected": ink,
          "--bg-code": ink,
          "--bg-hover": ink,
          "--warn-soft": ink,
          "--accent-soft": ink,
          "--text": paper,
          "--text-muted": paper + "10",
          "--text-faint": paper,
          "--accent": paper,
          "--accent-strong": paper,
          "--warn": paper,
          "--danger": paper,
          "--chart-1": paper,
        },
      };
      const t = themeColors(palette, mode, "accent");
      for (const key of [
        "--bg",
        "--bg-rail",
        "--bg-pane",
        "--bg-raised",
        "--bg-bubble",
        "--bg-inset",
        "--button-fill",
        "--button-fill-hover",
      ]) {
        const base = t[key]!;
        for (const surface of [
          base,
          ...["--bg-selected", "--bg-code", "--bg-hover", "--warn-soft", "--accent-soft"].map(
            (name) => over(t[name]!, base),
          ),
        ]) {
          expect(dark ? luminanceOf(surface) <= 0.105 : luminanceOf(surface) >= 0.63).toBe(true);
          for (const [key, min] of Object.entries({
            "--text": 6.3,
            "--text-muted": 5.15,
            "--text-faint": 4.62,
            "--accent": 4.66,
            "--accent-strong": 4.66,
            "--warn": 4.6,
            "--danger": 4.6,
          }))
            expect(contrastOf(surface, t[key]!)).toBeGreaterThanOrEqual(min - 0.01);
        }
      }
      expect(contrastOf(t["--bg"]!, t["--chart-1"]!)).toBeGreaterThanOrEqual(3);
    });

    it("#3438: fills recheck their text, and editing a shadow keeps its geometry", () => {
      for (const [fill, on] of [
        ["--bubble-user", "--bubble-user-text"],
        ["--accent", "--accent-on"],
        ["--bg-inverse", "--text-inverse"],
      ] as const) {
        for (const bubbles of ["accent", "neutral"] as const) {
          for (const tokens of [{ [fill]: "#be5312" }, { [fill]: "#be5312", [on]: "#be531280" }]) {
            const t = themeColors({ ...original, tokens }, mode, bubbles);
            expect(contrastOf(t[fill]!, t[on]!)).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
      const style = themeColors(original, mode, "accent")["--shadow-pop"]!;
      const chosen = "#10203070";
      const painted = themeColors(
        { ...original, tokens: { "--shadow-pop": chosen } },
        mode,
        "accent",
      )["--shadow-pop"]!;
      expect(painted).toBe(style.slice(0, -paintColor(style).length) + chosen);
    });
  });
}

it("#3438: Bot messages #ffffff alone leaves dark Button and Button, hovered on Background + Text", () => {
  const dark = THEMES.find((theme) => theme.id === "clawtrate")!.dark;
  const before = themeColors(dark, "dark", "accent");
  const after = themeColors({ ...dark, tokens: { "--bg-bubble": "#ffffff" } }, "dark", "accent");
  expect(after["--bg-bubble"]).not.toBe(before["--bg-bubble"]);
  for (const fill of ["--button-fill", "--button-fill-hover"]) {
    expect.soft(after[fill]).toBe(before[fill]);
    expect.soft(contrastOf(after["--text"]!, after[fill]!)).toBeGreaterThanOrEqual(6.3);
  }
});

it("#3438: changing one surface at a time keeps every label readable on its final fill", () => {
  const theme = THEMES.find((theme) => theme.id === "clawtrate")!;
  for (const mode of ["dark", "light"] as const) {
    for (const bubbles of ["accent", "neutral"] as const) {
      const original = themeColors(theme[mode], mode, bubbles);
      for (const row of PAINT_TOKENS.filter((row) => row.group === "Surfaces")) {
        const color = mode === "dark" ? "#ffffff" : "#000000";
        const t = themeColors({ ...theme[mode], tokens: { [row.token]: color } }, mode, bubbles);
        const check = (fg: string, bg: string, floor: number, fill = t[bg]!) =>
          expect
            .soft(contrastOf(t[fg]!, fill), `${mode} ${bubbles}, ${row.name}: ${fg} on ${bg}`)
            .toBeGreaterThanOrEqual(floor);
        for (const bg of [
          "--bg",
          "--bg-pane",
          "--bg-rail",
          "--bg-raised",
          "--bg-bubble",
          "--bg-inset",
        ]) {
          for (const [fg, floor] of Object.entries({
            "--text": 6.3,
            "--text-muted": 5.15,
            "--text-faint": 4.62,
            "--accent": 4.66,
            "--warn": 4.6,
            "--danger": 4.6,
          })) {
            check(fg, bg, floor);
            if (["--bg-code", "--bg-hover", "--bg-selected"].includes(row.token))
              check(fg, row.token, floor, over(t[row.token]!, t[bg]!));
          }
        }
        for (const fill of ["--button-fill", "--button-fill-hover"]) {
          check("--text", fill, 6.3);
          if (row.token === "--bg-raised" && mode === "light")
            expect(t[fill]).not.toBe(original[fill]);
          if (row.token === "--bg-bubble") expect.soft(t[fill]).toBe(original[fill]);
        }
        expect
          .soft(
            contrastOf(disabledLabel(t), mix(t["--bg-bubble"]!, t["--text"]!, 0.1)),
            `${mode} ${bubbles}, ${row.name}: disabled label`,
          )
          .toBeGreaterThanOrEqual(4.5);
        check("--text-inverse", "--bg-inverse", 6.3);
        check("--accent-on", "--accent", 4.5);
        check("--bubble-user-text", "--bubble-user", bubbles === "neutral" ? 6.3 : 4.5);
      }
    }
  }
});

it("#3438: each override changes only its row and its declared dependents", () => {
  const unexpected: string[] = [];
  for (const theme of THEMES.filter((t) => t.id === "clawtrate" || t.id === "iris")) {
    for (const mode of ["dark", "light"] as const) {
      for (const bubbles of ["accent", "neutral"] as const) {
        const side = { mode, bubbles };
        const palette = theme[mode];
        const before = themeColors(palette, mode, bubbles);
        const { roleOf } = editorColors(palette, side);
        const inputs = PAINT_TOKENS.map((row) => ({
          row,
          source: sourceLine(row, side, palette),
          readable: readableList(row, side),
        }));
        for (const edited of PAINT_TOKENS) {
          const role = roleOf(edited.token);
          const allowed = new Set([edited.token]);
          // A row made from another row moves with whatever moves that row.
          for (let grew = true; grew;) {
            grew = false;
            for (const { row, source, readable } of inputs) {
              if (allowed.has(row.token)) continue;
              if (
                ("rows" in source && source.rows.some((from) => allowed.has(from.token))) ||
                (role && readable.includes(role))
              ) {
                allowed.add(row.token);
                grew = true;
              }
            }
          }
          for (const color of ["#ffffff", "#000000", "#767676", "#ab548c70"]) {
            const after = themeColors(
              { ...palette, tokens: { [edited.token]: color } },
              mode,
              bubbles,
            );
            for (const { token } of PAINT_TOKENS) {
              if (before[token] !== after[token] && !allowed.has(token)) {
                unexpected.push(
                  `${theme.name} ${mode} ${bubbles}, ${edited.name} ${color}: ${token} ${before[token]} to ${after[token]}`,
                );
              }
            }
          }
        }
      }
    }
  }
  expect(unexpected).toEqual([]);
});

it("#3438: Background moves the rows that name it and otherwise only affects readability", () => {
  const background = paintToken("--bg")!;
  for (const theme of THEMES) {
    for (const mode of ["dark", "light"] as const) {
      for (const bubbles of ["accent", "neutral"] as const) {
        const side = { mode, bubbles };
        const stored = theme[mode];
        const editor = editorColors(stored, side);
        const before = themeColors(stored, mode, bubbles);
        const paints = ["#000000", "#ffffff", "#123456", "#e0ecfd", "#ff7fac", "#333333"].map(
          (color) => themeColors(editor.edit("--bg", color), mode, bubbles),
        );
        for (const row of PAINT_TOKENS) {
          if (row === background) continue;
          const source = sourceLine(row, side, stored);
          const namesBackground = "rows" in source && source.rows.includes(background);
          const context = `${theme.name} ${mode} ${bubbles}, ${row.name}: ${source.words}`;
          expect(source.words.includes(background.name), context).toBe(namesBackground);
          // A contrast check may read the background without having to repair the color.
          if (namesBackground || !readableList(row, side).includes("canvas")) {
            expect(
              paints.some((colors) => colors[row.token] !== before[row.token]),
              context,
            ).toBe(namesBackground);
          }
        }
        // A file can override Background directly without rebuilding the stored roles.
        const canvas = mode === "dark" ? "#000000" : "#ffffff";
        const viaFile = themeColors({ ...stored, tokens: { "--bg": canvas } }, mode, bubbles);
        const viaRole = themeColors({ ...stored, canvas }, mode, bubbles);
        expect(viaFile["--bg-raised"]).toBe(viaRole["--bg-raised"]);
      }
    }
  }
});

it("#3438: a saved opaque Cards and menus choice replaces the mix until Reset", () => {
  const theme = THEMES.find((item) => item.id === "iris")!;
  const row = paintToken("--bg-raised")!;
  for (const mode of ["dark", "light"] as const) {
    const side = { mode, bubbles: "accent" } as const;
    const own = theme[mode];
    const color = mode === "dark" ? "#112233" : "#f0ecdf";
    const saved = editorColors(own, side).edit(row.token, color);
    const reopened = editorColors(saved, side);
    expect(reopened.describe(row).line).toBe("Set by this theme");
    const canvas = mode === "dark" ? "#333333" : "#e0ecfd";
    const changed = reopened.edit("--bg", canvas);
    expect(themeColors(changed, mode, side.bubbles)[row.token]).toBe(color);
    const restored = reopened.describe(row).reset!();
    expect(restored.palette).toEqual(own);
    expect(editorColors(restored.palette, side).describe(row).line).toBe(
      "Set by this theme + Background",
    );
  }
});

const quotePalette = {
  canvas: "#000000",
  sidebar: "#000000",
  raised: "#000000",
  muted: "#909090",
  text: "#ffffff",
  accent: "#ffffff",
  second: "#ffffff",
  warning: "#ffffff",
  error: "#ffffff",
  message: "#ffffff",
};

for (const code of [undefined, "#ffffff12"]) {
  it(`#3438: muted inline code stays readable on edited Bot messages with ${code ? "a softer" : "the original"} Code tint`, () => {
    const tokens = { "--bg-bubble": "#ffffff", ...(code ? { "--bg-code": code } : {}) };
    const before = themeColors(quotePalette, "dark", "accent");
    const after = themeColors({ ...quotePalette, tokens }, "dark", "accent");
    const ratio = (t: Record<string, string>) =>
      contrastOf(t["--text-muted"]!, over(t["--bg-code"]!, t["--bg-bubble"]!));
    expect(ratio(before)).toBeGreaterThanOrEqual(4.5);
    expect(after["--bg-code"]).toBe(code ?? before["--bg-code"]);
    expect(after["--text-muted"]).toBe("#909090");
    expect(ratio(after)).toBeGreaterThanOrEqual(4.5);
  });
}

it("#3438: every edited surface keeps text readable through each tint composed over it", () => {
  const failures: string[] = [];
  for (const mode of ["dark", "light"] as const)
    for (const bubbles of ["accent", "neutral"] as const) {
      for (const theme of [...THEMES, { name: "Quote", dark: quotePalette, light: quotePalette }]) {
        for (const surface of [
          "--bg",
          "--bg-pane",
          "--bg-rail",
          "--bg-raised",
          "--bg-bubble",
          "--bg-inset",
        ]) {
          const color = mode === "dark" ? "#ffffff" : "#000000";
          const t = themeColors({ ...theme[mode], tokens: { [surface]: color } }, mode, bubbles);
          // Check the whole cross product so new uses of any of the tints are covered too.
          for (const tint of [
            "--bg-code",
            "--bg-hover",
            "--bg-selected",
            "--accent-soft",
            "--warn-soft",
            "--danger-soft",
            "--diff-add",
            "--diff-del",
          ]) {
            const fill = over(t[tint]!, t[surface]!);
            for (const ink of [
              "--text",
              "--text-muted",
              "--text-faint",
              "--accent",
              "--accent-strong",
              "--warn",
              "--danger",
            ]) {
              const ratio = contrastOf(t[ink]!, fill);
              if (ratio < 4.5)
                failures.push(
                  `${theme.name} ${mode} ${bubbles}: ${ink} on ${tint} over ${surface} (${fill}) reads ${ratio}`,
                );
            }
          }
        }
      }
    }
  expect(failures.length, failures.slice(0, 8).join("\n")).toBe(0);
});

const iris = THEMES.find((item) => item.id === "iris")!;
const darkSide = { mode: "dark", bubbles: "accent" } as const;
const cards = paintToken("--bg-raised")!;
const reopen = (dark: ThemePalette) =>
  readSavedThemes(savedThemesText([{ ...theme, dark }], null))[0]!.dark;

it("#3438: Iris dark Cards and menus #10101080 names Background before saving, on reopening and after changing RGB", () => {
  const file = readThemeFile(
    themeFileText(
      { ...iris, dark: { ...iris.dark, tokens: { [cards.token]: "#10101080" } } },
      "dark",
    ),
  );
  if (!file.ok) throw Error(file.line);
  const paint = (palette: ThemePalette) => themeColors(palette, "dark", "accent")[cards.token];
  expect(paint(file.dark)).toBe("#16141c");
  expect(paint({ ...file.dark, canvas: "#000000" })).toBe("#080808");
  const line = (palette: ThemePalette, start = palette) =>
    editorColors(palette, darkSide, start).describe(cards).line;
  const was = "Set here + Background · was set by this theme + Background";
  expect.soft(line(file.dark, iris.dark)).toBe(was);
  const saved = reopen(file.dark);
  expect.soft(line(saved)).toBe("Set by this theme + Background");
  const changed = editorColors(saved, darkSide).edit(cards.token, "#34567880");
  expect.soft(line(changed, saved)).toBe(was);
  expect(reopen(changed)).toEqual(changed);
});

it("#3438: Cards and menus names Background for zero and partial opacity, never for solid picks", () => {
  for (const [color, suffix] of [
    ["#10101000", " + Background"],
    ["#10101080", " + Background"],
    ["#101010fe", " + Background"],
    ["#101010ff", ""],
    ["#101010", ""],
  ] as const) {
    const picked = editorColors(iris.dark, darkSide).edit(cards.token, color);
    expect
      .soft(editorColors(picked, darkSide, iris.dark).describe(cards).line, color)
      .toBe("Set here" + suffix + " · was set by this theme + Background");
    expect
      .soft(editorColors(reopen(picked), darkSide).describe(cards).line, color)
      .toBe("Set by this theme" + suffix);
  }
});

it("#3438: one pick at a time, only see-through solids flattened on Background follow and name it", () => {
  for (const mode of ["dark", "light"] as const)
    for (const bubbles of ["accent", "neutral"] as const) {
      const side = { mode, bubbles };
      const original = iris[mode];
      const base = themeColors(original, mode, bubbles);
      const canvas = mode === "dark" ? "#000000" : "#ffffff";
      const flattened = new Map<string, TokenName>();
      for (const row of PAINT_TOKENS) {
        const key = row.token;
        // Use high-contrast picks to isolate the mix from readability repairs.
        const surface =
          row.group === "Surfaces" ||
          (row.group === "Buttons" && contrastOf(base[key]!, original.canvas) < 3);
        const rgb = surface ? canvas : mode === "dark" ? "#ffffff" : "#000000";
        for (const alpha of ["80", "00", "ff", ""]) {
          const stored = { ...original, tokens: { [key]: rgb + alpha } };
          const before = themeColors(stored, mode, bubbles, flattened);
          const editor = editorColors(stored, side);
          const line = editor.describe(row).line;
          const context = [mode, bubbles, row.name, alpha, line].join(" ");
          const transparent = alpha === "80" || alpha === "00";
          const after = themeColors({ ...stored, canvas }, mode, bubbles);
          const moves = before[key] !== after[key];
          const names = line.endsWith(" + Background");
          // The solid surfaces also give an independent check of the painter's trace.
          if (row.group === "Surfaces" && key !== "--bg" && base[key]!.length === 7)
            expect(names, context).toBe(moves);
          const onBackground = flattened.get(key) === "--bg";
          expect(names, context).toBe(transparent && onBackground);
          if (!onBackground) continue;
          expect(moves, context).toBe(transparent);
          const edited = editor.edit(key, "#123456" + alpha);
          const change = editorColors(edited, side, stored).describe(row);
          expect(change.line.split(" · ")[0], context).toBe(
            transparent ? "Set here + Background" : "Set here",
          );
          expect(reopen(edited), context).toEqual(edited);
          expect(change.reset!().palette, context).toEqual(stored);
        }
      }
      expect([...flattened.values()].filter((fill) => fill === "--bg")).toHaveLength(22);
    }
});

for (const [label, fill] of [
  ["--accent-on", "--accent"],
  ["--bubble-user-text", "--bubble-user"],
  ["--text-inverse", "--bg-inverse"],
] as const) {
  const row = paintToken(label)!;
  const name = paintToken(fill)!.name;
  it(`#3452: ${row.name} follows and names only ${name} when see-through, in both appearances and message styles`, () => {
    for (const mode of ["dark", "light"] as const)
      for (const bubbles of ["accent", "neutral"] as const) {
        const side = { mode, bubbles };
        const dark = mode === "dark";
        for (const alpha of ["80", "00", "ff", ""]) {
          const transparent = alpha === "80" || alpha === "00";
          const suffix = transparent ? " + " + name : "";
          const context = [mode, bubbles, label, alpha].join(" ");
          // Give solid text enough contrast on both fills to keep readability repairs separate.
          const tokens = {
            [label]: (dark ? "#000000" : "#ffffff") + alpha,
            [fill]: dark ? "#ffffff" : "#000000",
          };
          const stored = { ...iris[mode], tokens };
          const before = themeColors(stored, mode, bubbles);
          const moved = PAINT_TOKENS.filter(({ token }) => {
            if (token === label) return false;
            const next = {
              ...stored,
              tokens: { ...tokens, [token]: dark ? "#bbddff" : "#442255" },
            };
            return themeColors(next, mode, bubbles)[label] !== before[label];
          }).map(({ token }) => token);
          expect(moved, context).toEqual(transparent ? [fill] : []);
          expect(editorColors(stored, side, iris[mode]).describe(row).line, context).toBe(
            `Set here${suffix} · was from Background`,
          );
          const editor = editorColors(stored, side);
          expect(editor.describe(row).line, context).toBe("Set by this theme" + suffix);
          const edited = editor.edit(label, "#234567" + alpha);
          expect(editorColors(edited, side, stored).describe(row).line, context).toBe(
            `Set here${suffix} · was set by this theme${suffix}`,
          );
          const raw = savedThemesText([{ ...theme, [mode]: edited }], null);
          const saved = readSavedThemes(raw)[0]![mode];
          expect(saved.tokens?.[label], context).toBe("#234567" + alpha);
          expect(editorColors(saved, side).describe(row).line, context).toBe(
            "Set by this theme" + suffix,
          );
        }
      }
  });
}

it("#3452: Background stays a base color and the three colors checked on the hardest surface keep their sources", () => {
  for (const mode of ["dark", "light"] as const) {
    const side = { mode, bubbles: "accent" } as const;
    for (const key of ["--bg", "--text-faint", "--accent-strong", "--accent-line"] as const) {
      const row = paintToken(key)!;
      const stored = { ...iris[mode], tokens: { [key]: "#10101080" } };
      const editor = editorColors(stored, side);
      expect(editor.describe(row).line).toBe(key === "--bg" ? "Base color" : "Set by this theme");
      const next = editor.edit(key, "#20202080");
      expect(editorColors(next, side, stored).describe(row).line).toBe(
        key === "--bg" ? "Set here · was #101010" : "Set here · was set by this theme",
      );
    }
  }
});
