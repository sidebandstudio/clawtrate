// C6: secondary text must reach 4.5:1 on every surface it is drawn on, in both themes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AVATAR_COLORS, AVATAR_EDGE, WIDGET_COLORS } from "@clawtrate/core";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "../src/styles/tokens.css"), "utf8");

/** The custom properties declared in the first block whose selector contains `selector`. */
function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  const tokens: Record<string, string> = {};
  for (const match of css.slice(open + 1, close).matchAll(/--([\w-]+):\s*([^;]+);/g)) {
    tokens[match[1]!] = match[2]!.trim();
  }
  return tokens;
}

type Rgb = [number, number, number];

function parse(color: string, over: Rgb): Rgb {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const n = Number.parseInt(hex[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgba = /^rgba\(([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)\)$/.exec(color);
  if (!rgba) throw new Error(`cannot parse ${color}`);
  const [r, g, b, a] = rgba.slice(1).map(Number) as [number, number, number, number];
  return [r * a + over[0] * (1 - a), g * a + over[1] * (1 - a), b * a + over[2] * (1 - a)];
}

function luminance([r, g, b]: Rgb): number {
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = [
  "bg",
  "bg-rail",
  "bg-pane",
  "bg-raised",
  "bg-inset",
  "bg-code",
  "bg-selected",
  "bg-hover",
  "bg-bubble",
];

const themes = {
  light: block(':root[data-theme="light"]'),
  dark: block(':root[data-theme="dark"]'),
};

describe("text contrast (C6)", () => {
  it("#7457: widget tints reach 4.5:1 on plain widgets in both themes", () => {
    const light: Rgb = [255, 255, 255];
    const dark: Rgb = [28, 29, 31];
    for (const [name, tint] of Object.entries(WIDGET_COLORS)) {
      expect(contrast(parse(tint.light, light), light), name).toBeGreaterThanOrEqual(4.5);
      expect(contrast(parse(tint.dark, dark), dark), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  for (const [name, tokens] of Object.entries(themes)) {
    for (const text of ["text-faint", "text-muted"]) {
      it(`${name} --${text} reaches 4.5:1 on every surface`, () => {
        // Translucent fills are checked over the darkest and lightest opaque surfaces.
        const bases = ["bg-rail", "bg-raised", "bg-pane"].map((s) => parse(tokens[s]!, [0, 0, 0]));
        const worst = Math.min(
          ...SURFACES.flatMap((surface) =>
            bases.map((base) =>
              contrast(parse(tokens[text]!, base), parse(tokens[surface]!, base)),
            ),
          ),
        );
        expect(worst).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  for (const [name, tokens] of Object.entries(themes)) {
    it(`${name} secondary text reaches 4.5:1 on the selected task inside an open bot`, () => {
      // The open bot's block is 55% of the hover fill over the rail; the current
      // task's fill sits on that (visual-language.md, section 13).
      const rail = parse(tokens["bg-rail"]!, [0, 0, 0]);
      const hover = /^rgba\((.+),\s*([\d.]+)\)$/.exec(tokens["bg-hover"]!)!;
      const group = parse(`rgba(${hover[1]}, ${Number(hover[2]) * 0.55})`, rail);
      const selected = parse(tokens["bg-selected"]!, group);
      for (const text of ["text", "text-muted", "text-faint"]) {
        expect(contrast(parse(tokens[text]!, selected), selected), text).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    });
  }

  // A chart's series (F-640) are marks, not text: each reaches 3:1 on the chart's own surface and
  // on the pane its legend sits on, in each theme, the system's light included; and no two are one.
  // Past four (a pie's slices, F-639), the same four a lightness step apart: each of the second
  // four is told from its own first by a contrast of 1.5:1 or more, besides its number.
  const charts = { ...themes, system: block(':root[data-theme="system"]') };
  for (const [name, tokens] of Object.entries(charts)) {
    it(`${name} chart series reach 3:1 on the chart and the pane, and are eight colours, the second four a step from the first`, () => {
      const series = [1, 2, 3, 4, 5, 6, 7, 8].map((at) => tokens[`chart-${at}`]!);
      expect(new Set(series).size).toBe(8);
      for (let at = 0; at < 4; at += 1)
        expect(
          contrast(parse(series[at]!, [0, 0, 0]), parse(series[at + 4]!, [0, 0, 0])),
          `chart-${at + 5} from chart-${at + 1}`,
        ).toBeGreaterThanOrEqual(1.5);
      for (const surface of ["bg-bubble", "bg-pane"]) {
        const ground = parse(tokens[surface]!, [0, 0, 0]);
        for (const [at, color] of series.entries())
          expect(
            contrast(parse(color, ground), ground),
            `chart-${at + 1} on ${surface}`,
          ).toBeGreaterThanOrEqual(3);
      }
    });
  }

  // The switch (bots.css): its fill off is the text colour's share below, on the accent; its knob is
  // white off and the accent's own ink on. Each reaches 3:1, on a card and on a page.
  const OFF = Number(
    /\.b-switch \{[^}]*var\(--text\) (\d+)%/.exec(
      readFileSync(join(import.meta.dirname, "../src/bots/bots.css"), "utf8"),
    )![1],
  );
  for (const [name, tokens] of Object.entries(charts))
    it(`#4654: ${name} a switch and its knob reach 3:1, off and on`, () => {
      for (const surface of ["bg-bubble", "bg-pane", "bg-raised"]) {
        const under = parse(tokens[surface]!, parse(tokens["bg-pane"]!, [0, 0, 0]));
        const text = parse(tokens.text!, under);
        const off = text.map((v, at) => (v * OFF + under[at]! * (100 - OFF)) / 100) as Rgb;
        const on = parse(tokens.accent!, under);
        expect(contrast(off, under), `off on ${surface}`).toBeGreaterThanOrEqual(3);
        expect(contrast([255, 255, 255], off), `its knob on ${surface}`).toBeGreaterThanOrEqual(3);
        expect(contrast(on, under), `on on ${surface}`).toBeGreaterThanOrEqual(3);
        expect(contrast(parse(tokens["accent-on"]!, on), on), "its knob on").toBeGreaterThanOrEqual(
          3,
        );
      }
    });

  it("keeps --bg-inset distinct from --bg-bubble and --bg in every theme", () => {
    for (const [name, tokens] of Object.entries(charts)) {
      expect(tokens["bg-inset"], `${name} vs --bg-bubble`).not.toBe(tokens["bg-bubble"]);
      expect(tokens["bg-inset"], `${name} vs --bg`).not.toBe(tokens.bg);
    }
  });

  it("keeps the smallest text size at 12px", () => {
    expect(block(":root {")["text-xs"]).toBe("12px");
  });
});

describe("creature colours on the pages they are drawn on", () => {
  // A creature's body, or the edge drawn round it, reaches 1.5:1 on the sidebar and the pane in
  // both themes: lime, the faintest of the first eight on the light sidebar, is at 1.53.
  for (const [name, tokens] of Object.entries(themes))
    it(`every body, or its edge, reaches 1.5:1 on the ${name} pages`, () => {
      const low: string[] = [];
      for (const [color, hex] of Object.entries(AVATAR_COLORS))
        for (const surface of ["bg-rail", "bg-pane"]) {
          const page = parse(tokens[surface]!, [0, 0, 0]);
          const edge = AVATAR_EDGE[color as keyof typeof AVATAR_COLORS];
          const best = Math.max(
            contrast(parse(hex, page), page),
            edge ? contrast(parse(edge, page), page) : 0,
          );
          if (best < 1.5) low.push(`${color} on --${surface}: ${best.toFixed(2)}`);
        }
      expect(low).toEqual([]);
    });
});
