import { expect, it } from "vitest";
import { paletteFrom } from "../src/appearance/colour.ts";
import { partColors, spotlightColors } from "../src/appearance/inspect/parts.ts";
import { paintToken } from "../src/appearance/paint-tokens.ts";

const side = { mode: "dark", bubbles: "accent" } as const;
const palette = paletteFrom(side.mode, { canvas: "#101112", accent: "#3ee6c1" });
const accent = paintToken("--accent")!;
const background = paintToken("--bg")!;

it("Simple follows derived colors through the table and Advanced shows only the chosen row", () => {
  const simple = spotlightColors(accent, false, palette, side);
  expect(simple.has("--accent-line")).toBe(true);
  expect(simple.has("--text-faint")).toBe(true);
  expect(simple.has("--bg")).toBe(false);
  expect(simple.has("--border")).toBe(false);
  expect(spotlightColors(accent, true, palette, side)).toEqual(new Set(["--accent"]));
});

it("a solid pick breaks a source chain and a see-through surface still follows Background", () => {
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

it("see-through labels follow their actual fill, and a solid pick stops following it", () => {
  const colors = (fill: string, pick: string) =>
    spotlightColors(
      paintToken(fill)!,
      false,
      {
        ...palette,
        tokens: { "--accent-on": pick, "--bubble-user-text": pick, "--text-inverse": pick },
      },
      side,
    );
  for (const [fill, label] of [
    ["--accent", "--accent-on"],
    ["--bubble-user", "--bubble-user-text"],
    ["--bg-inverse", "--text-inverse"],
  ] as const) {
    for (const alpha of ["00", "80", "ff", ""]) {
      expect(colors(fill, "#101010" + alpha).has(label)).toBe(alpha === "00" || alpha === "80");
    }
  }
  expect(colors("--bg", "#10101080").has("--accent-on")).toBe(false);
});

it("a tag shows each swatch once, choosing a part's own fill or the ink over its parent's fill", () => {
  const fill = { kind: "token", token: "--bg", via: [] } as const;
  const ink = { kind: "token", token: "--accent", via: ["--link"] } as const;
  expect(partColors(fill, true, ink)).toEqual({ colors: [background, accent], choice: background });
  expect(partColors(fill, false, ink)).toEqual({ colors: [background, accent], choice: accent });
  expect(partColors(fill, false, fill)).toEqual({ colors: [background], choice: background });
  expect(partColors({ kind: "fixed", value: "#000" }, true, ink)).toEqual({
    colors: [],
    note: "Fixed color",
  });
});
