import { expect, it } from "vitest";
import { paletteFrom } from "../src/appearance/colour.ts";
import { spotlightColors } from "../src/appearance/inspect/family.ts";
import { THEMES } from "../src/appearance/themes.ts";
import { paintToken } from "../src/appearance/paint-tokens.ts";

const side = { mode: "dark", bubbles: "accent" } as const;
const palette = paletteFrom(side.mode, { canvas: "#101112", accent: "#3ee6c1" });
const accent = paintToken("--accent")!;
const background = paintToken("--bg")!;

for (const mode of ["dark", "light"] as const) {
  const saved = THEMES.find((theme) => theme.id === "clawtrate")![mode];
  const appearance = { mode, bubbles: "accent" } as const;
  it(`#3457: Simple lights only the visible Accent and Background families in ${mode}`, () => {
    expect(spotlightColors(accent, false, saved, appearance)).toEqual(
      new Set([
        "--accent",
        "--accent-strong",
        "--accent-soft",
        "--accent-line",
        "--bubble-user",
        "--diff-add",
      ]),
    );
    expect(spotlightColors(background, false, saved, appearance)).toEqual(
      new Set([
        "--bg",
        "--bg-pane",
        "--bg-raised",
        "--bg-bubble",
        "--bg-inset",
        "--button-fill",
        "--button-fill-hover",
      ]),
    );
    expect(spotlightColors(accent, true, saved, appearance)).toEqual(new Set(["--accent"]));
    expect(spotlightColors(background, true, saved, appearance)).toEqual(new Set(["--bg"]));
  });

  it(`#3457: Simple respects a theme's own surfaces and the message style in ${mode}`, () => {
    const derived = paletteFrom(mode, { canvas: saved.canvas, accent: saved.accent });
    const own = { ...derived, sidebar: "#234567", raised: "#234567", message: "#234567" };
    expect(spotlightColors(background, false, derived, appearance).has("--bg-rail")).toBe(true);
    const surfaces = spotlightColors(background, false, own, appearance);
    expect(surfaces.has("--bg-rail")).toBe(false);
    expect(surfaces.has("--bg-raised")).toBe(true);
    expect(spotlightColors(accent, false, own, appearance).has("--bubble-user")).toBe(false);
    expect(
      spotlightColors(accent, false, derived, { mode, bubbles: "neutral" }).has("--bubble-user"),
    ).toBe(false);
    for (const row of [accent, background]) {
      const colors = spotlightColors(row, false, derived, appearance);
      for (const text of [
        "--text",
        "--text-muted",
        "--text-faint",
        "--accent-on",
        "--bubble-user-text",
        "--text-inverse",
      ] as const)
        expect(colors.has(text)).toBe(false);
    }
  });
}
it("#3457: a solid pick breaks a source chain and a see-through surface still follows Background", () => {
  for (const [pick, follows] of [
    ["#101010", false],
    ["#101010ff", false],
    ["#10101080", true],
    ["#10101000", true],
  ] as const) {
    const saved = { ...palette, tokens: { "--bg-raised": pick, "--accent-line": "#445566" } };
    expect(spotlightColors(background, false, saved, side).has("--bg-raised")).toBe(follows);
    expect(spotlightColors(accent, false, saved, side).has("--accent-line")).toBe(false);
  }
});

const inks = [
  "--text",
  "--text-muted",
  "--text-faint",
  "--accent-on",
  "--bubble-user-text",
  "--text-inverse",
] as const;
for (const mode of ["dark", "light"] as const) {
  for (const bubbles of ["accent", "neutral"] as const) {
    it(`#3457: see-through ink leaves both Simple spotlights alone and selects only itself in Advanced, ${mode} ${bubbles}`, () => {
      const saved = THEMES.find((theme) => theme.id === "clawtrate")![mode];
      const appearance = { mode, bubbles };
      for (const ink of inks) {
        for (const alpha of ["00", "80", "ff", ""]) {
          const pick = { ...saved, tokens: { [ink]: "#fdfdfd" + alpha } };
          expect(spotlightColors(paintToken(ink)!, true, pick, appearance)).toEqual(new Set([ink]));
          for (const base of [background, accent]) {
            const colors = spotlightColors(base, false, pick, appearance);
            expect
              .soft(colors, ink + alpha)
              .toEqual(spotlightColors(base, false, saved, appearance));
          }
        }
      }
    });
  }
}
it("#3457: see-through Text cannot bring Main buttons into Background through its ink", () => {
  const saved = THEMES.find((theme) => theme.id === "clawtrate")!.dark;
  const pick = { ...saved, tokens: { "--text": "#fdfdfd80" } };
  expect(spotlightColors(background, false, pick, side).has("--bg-inverse")).toBe(false);
});
it("#3457: even a highlighted fill cannot bring its see-through label into Simple", () => {
  for (const [fill, label] of [
    ["--accent", "--accent-on"],
    ["--bubble-user", "--bubble-user-text"],
    ["--bg-inverse", "--text-inverse"],
  ] as const) {
    const saved = { ...palette, tokens: { [label]: "#10101080" } };
    expect(spotlightColors(paintToken(fill)!, false, saved, side).has(label)).toBe(false);
  }
});
