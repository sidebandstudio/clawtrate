import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ICON_PATHS } from "../src/components/icon-paths.ts";
import { SHARED_COLOR_TOKENS, DARK, LIGHT, SIZE_TOKENS } from "../src/theme/tokens.ts";
import { stacked, themeFor } from "../src/theme/index.ts";

const UI = join(import.meta.dirname, "../../../packages/ui/src");
const css = readFileSync(join(UI, "styles/tokens.css"), "utf8");

/** The declarations of one rule of tokens.css, by its selector. */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]!.trim()]),
  );
}

function luminance(hex: string): number {
  const channel = (start: number) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(first: string, second: string): number {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("the iOS app's design tokens", () => {
  it("are the values of packages/ui/src/styles/tokens.css, light and dark", () => {
    const light = block(':root[data-theme="light"]');
    const dark = block(':root[data-theme="dark"]');
    for (const token of SHARED_COLOR_TOKENS) {
      expect(LIGHT[token], `light --${token}`).toBe(light[token]);
      expect(DARK[token], `dark --${token}`).toBe(dark[token]);
    }
    const sizes = block(":root");
    for (const [token, value] of Object.entries(SIZE_TOKENS)) {
      const size = sizes[token];
      if (token.startsWith("text-") && size?.endsWith("rem"))
        expect(value, `--${token}`).toBe(Number(size.slice(0, -3)) * 16);
      else expect(`${value}px`, `--${token}`).toBe(size);
    }
  });

  it("keeps ordinary buttons visible on every dark surface by their grey", () => {
    const fill = DARK["button-fill"];
    const surfaces = ["bg", "bg-rail", "bg-raised", "bg-bubble", "bg-inset"] as const;
    for (const surface of surfaces) {
      expect(contrast(fill, DARK[surface]), surface).toBeGreaterThanOrEqual(1.35);
    }
  });

  it("keeps ordinary buttons visible on light by their line, since grey there reads as disabled", () => {
    expect(LIGHT["button-fill"]).toBe(LIGHT["bg-raised"]);
    const [r, g, b, a] = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/
      .exec(LIGHT["button-line"])!
      .slice(1)
      .map(Number) as [number, number, number, number];
    const line = `#${[r, g, b]
      .map((v) =>
        Math.round(v * a + 255 * (1 - a))
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
    expect(contrast(line, LIGHT["button-fill"])).toBeGreaterThanOrEqual(1.35);
  });

  it.each([
    ["light", LIGHT],
    ["dark", DARK],
  ] as const)("keeps an ordinary button's words readable on %s", (_scheme, palette) => {
    const fill = palette["button-fill"];
    expect(contrast(fill, palette.text), "button label").toBeGreaterThanOrEqual(4.5);
    expect(contrast(fill, palette["text-muted"]), "reaction count").toBeGreaterThanOrEqual(4.5);
  });

  it("defaults to dark and follows the device's appearance when it is known", () => {
    expect(themeFor(null)).toEqual({ scheme: "dark", c: DARK });
    expect(themeFor("light")).toEqual({ scheme: "light", c: LIGHT });
  });

  it("draw the desktop's own icons", () => {
    const icons = readFileSync(join(UI, "icons.tsx"), "utf8");
    for (const [name, d] of Object.entries(ICON_PATHS)) expect(icons, name).toContain(`d="${d}"`);
  });

  it("stacks a row's name and time from the first accessibility text size, and not before", () => {
    // iOS's text sizes, as React Native reports their scale: Large is 1; the accessibility sizes start near 1.4.
    for (const scale of [0.82, 1, 1.18, 1.29]) expect(stacked(scale), String(scale)).toBe(false);
    for (const scale of [1.41, 1.76, 2.35, 3.12]) expect(stacked(scale), String(scale)).toBe(true);
  });
});
