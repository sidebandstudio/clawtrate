import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ThemeColors } from "../src/appearance/ThemeColors.tsx";
import { editorColors } from "../src/appearance/editor-colors.ts";
import {
  PAINT_TOKENS,
  paintToken,
  sourceLine,
  type PaintSide,
  type PaintToken,
} from "../src/appearance/paint-tokens.ts";
import type { ThemePalette } from "../src/appearance/theme-overrides.ts";
import { THEMES } from "../src/appearance/themes.ts";

let bubbles: PaintSide["bubbles"];
vi.mock("../src/appearance/store.ts", () => ({ useAppearance: () => ({ bubbles }) }));

function simple(palette: ThemePalette, side: PaintSide, underlying = palette) {
  bubbles = side.bubbles;
  const html = renderToStaticMarkup(
    createElement(ThemeColors, {
      mode: side.mode,
      palette,
      underlying,
      firstColor: { current: null },
      advanced: false,
      setAdvanced: vi.fn(),
      selected: null,
      pick: vi.fn(),
      filter: "",
      setFilter: vi.fn(),
      onChange: vi.fn(),
    }),
  );
  const swatches = Array.from(html.matchAll(/<\/i>([^<]+)<\/span>/g), (m) => m[1]);
  expect(html.includes("Worked out from these:")).toBe(swatches.length > 0);
  return {
    swatches,
    count: Number(html.match(/(\d+) more colors? (?:is|are) set in Advanced/)?.[1] ?? 0),
  };
}

const candidates = [
  "--bg-rail",
  "--bg-raised",
  "--text",
  "--text-muted",
  "--bubble-user",
  "--border",
].map((key) => paintToken(key)!);

for (const mode of ["dark", "light"] as const) {
  for (const bubbles of ["accent", "neutral"] as const) {
    const side = { mode, bubbles };
    it(`#3459: Simple shows only swatches that lead to a base in every ${mode} theme with ${bubbles} messages`, () => {
      for (const theme of THEMES) {
        const palette = theme[mode];
        const editor = editorColors(palette, side);
        const leadsToBase = (row: PaintToken): boolean => {
          const source = sourceLine(row, side, palette);
          return (
            source.kind === "base" || (source.kind === "from" && source.rows.some(leadsToBase))
          );
        };
        const rows = candidates.filter(leadsToBase);
        const shown = simple(palette, side);
        expect(shown.swatches, theme.name).toEqual(rows.map((row) => row.name));
        expect(shown.count, theme.name).toBe(
          PAINT_TOKENS.filter((row) => sourceLine(row, side, palette).kind === "theme").length,
        );
        for (const row of rows) {
          expect(editor.describe(row).line).toMatch(/^From /);
          const changed = editor.edit(row.token, "#375293");
          const picked = simple(changed, side, palette);
          expect(picked.swatches).not.toContain(row.name);
          expect(picked.count).toBe(shown.count + 1);
          const reset = editorColors(changed, side, palette).describe(row).reset!();
          expect(simple(reset.palette, side, reset.underlying)).toEqual(shown);
        }
      }
    });
  }
}

it("#3459: a Sidebar pick matching the worked-out color still counts until its two Resets", () => {
  const palette = THEMES.find((theme) => theme.id === "clawtrate")!.dark;
  const side = { mode: "dark", bubbles: "accent" } as const;
  const sidebar = paintToken("--bg-rail")!;
  const start = editorColors(palette, side);
  const worked = start.describe(sidebar).reset!();
  const pick = start.edit(sidebar.token, worked.palette.sidebar);
  const editing = editorColors(pick, side, palette).describe(sidebar);
  expect(editing.line).toBe("Set here · was set by this theme");
  expect(simple(pick, side, palette)).toEqual(simple(palette, side));
  const back = editing.reset!();
  expect(simple(back.palette, side, back.underlying)).toEqual(simple(palette, side));
  const reset = editorColors(back.palette, side, back.underlying).describe(sidebar).reset!();
  const shown = simple(reset.palette, side, reset.underlying);
  expect(shown.swatches).toContain("Sidebar");
  expect(shown.count).toBe(1);
});
