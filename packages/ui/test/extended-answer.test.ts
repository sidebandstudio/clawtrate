import { ASK_AGENT_PROMPT_MAX_CHARS, ASK_AGENT_SCHEMA_MAX_CHARS } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  artworkSchema,
  readArtwork,
  COLOUR_KEYS,
  extendedThemeSchema,
  readExtendedTheme,
  readTheme,
  themeQuestion,
} from "../src/appearance/designer/answer.ts";
import { readLayer } from "../src/appearance/designer/drawing.ts";
import { LAYOUT, LOOK, SCENES } from "../src/appearance/theme-settings.ts";

const palette = {
  background: "#AAbbCC",
  sidebar: "#bcd123",
  accent: "#334455",
  messages: "#889900",
  text: "#010203",
  secondary: "#234567",
};
const choices = (options: Record<string, readonly string[]>) =>
  Object.fromEntries(Object.entries(options).map(([key, values]) => [key, values[0]]));
const style = choices(LOOK);
const layout = { ...choices(LAYOUT), leftFocus: 0, rightFocus: 50, heightFocus: 100 };
const disc = "disc #ffCC22 100 3 4 5 6";
const art = {
  top: "#001122",
  bottom: "#ffeedd",
  layers: [
    "fill #123456 #6789ab 65 M0,0 L40-5 V25 H50Z",
    "line #ff0000 0 0.1 M.5 10 11 12 Q1 2 3 4 C1 2 3 4 5 6",
    disc,
    "glow #fedcba 35 -2.5 0 0.5 7",
  ],
};
const design = {
  name: "Dusk",
  inspiration: "The last light",
  scene: "cape",
  light: palette,
  dark: palette,
  style,
  layout,
  change: "both",
  art,
};
const read = (fields: Record<string, unknown>) => readExtendedTheme({ ...design, ...fields });
const layersOf = (layers: unknown[]) => read({ art: { ...art, layers } })?.art?.layers;
const layer = (line: unknown) => layersOf([disc, disc, disc, line]);
const brushes = ["pines", "stars", "lights", "leaves", "birds", "sparks", "ripples"];
const brush = (name: string, count: number) => `${name} #123456 50 -3200 3200 1 2 ${count}`;

describe("Extended design replies", () => {
  it("reads a complete design, rebuilding both palettes and keeping only known data", () => {
    const answer = {
      ...design,
      wallpaper: "external",
      dark: { ...palette, extra: "ignored" },
      style: { ...style, css: "ignored" },
      art: { ...art, url: "ignored" },
    };
    const expected = {
      name: "Dusk",
      inspiration: design.inspiration,
      scene: "cape",
      light: { ...palette, background: "#aabbcc" },
      dark: { ...palette, background: "#aabbcc" },
      look: style,
      layout,
      change: "both",
      art,
    };
    expect(readExtendedTheme(answer)).toEqual(expected);
    expect(readExtendedTheme(["```json", JSON.stringify(answer), "```"].join("\n"))).toEqual(
      expected,
    );
    expect(readExtendedTheme(answer)?.art?.layers).not.toBe(art.layers);
    expect(readTheme({ light: palette, dark: palette })?.name).toBe("New theme");
  });

  it("requires a known scene, a safe name and nonempty inspiration within their limits", () => {
    for (const scene of SCENES) expect(read({ scene })?.scene).toBe(scene);
    for (const scene of ["forest", "", null, undefined]) expect(read({ scene })).toBeUndefined();
    for (const name of ["X", "N".repeat(48)]) expect(read({ name })?.name).toBe(name);
    for (const name of ["", " ", "a\nb", "a\u202eb", "x".repeat(49), 4, undefined])
      expect(read({ name })).toBeUndefined();
    for (const inspiration of ["X", "i".repeat(240)])
      expect(read({ inspiration })?.inspiration).toBe(inspiration);
    for (const inspiration of ["", "  ", "i".repeat(241), null, undefined])
      expect(read({ inspiration })).toBeUndefined();
  });

  it("requires all six full hex colours on each appearance and both drawing colours", () => {
    for (const bad of [
      "#abc",
      "123456",
      "#123456 ",
      "#12345678",
      "#g23456",
      "url(x)",
      null,
      undefined,
    ]) {
      for (const side of ["light", "dark"])
        for (const key of COLOUR_KEYS)
          expect(read({ [side]: { ...palette, [key]: bad } })).toBeUndefined();
      for (const key of ["top", "bottom"])
        expect(read({ art: { ...art, [key]: bad } })).toBeUndefined();
    }
  });

  it("reads style or look and layout with the saved settings choices and shot default", () => {
    const { style: look, ...rest } = design;
    expect(readExtendedTheme({ ...rest, look })?.look).toEqual(look);
    expect(read({ look: { ...look, font: "mono" } })).toBeUndefined();
    const old = Object.fromEntries(Object.entries(layout).filter(([key]) => key !== "shot"));
    expect(read({ layout: old })?.layout.shot).toBe("close");
    for (const key of Object.keys(LOOK))
      expect(read({ style: { ...style, [key]: "unknown" } })).toBeUndefined();
    for (const key of [...Object.keys(layout), "extra"])
      expect(read({ layout: { ...layout, [key]: "unknown" } })).toBeUndefined();
    for (const leftFocus of [-1, 1.5, 101])
      expect(read({ layout: { ...layout, leftFocus } })).toBeUndefined();
    for (const key of ["style", "layout", "art"])
      expect(read({ [key]: undefined })).toBeUndefined();
  });

  it("accepts only the requested change, with no replacement drawing for a UI-only refinement", () => {
    for (const change of ["art", "ui", "both"] as const) {
      const answer = { ...design, change, art: change === "ui" ? undefined : art };
      expect(readExtendedTheme(answer, "refine")?.change).toBe(change);
      for (const request of ["art", "ui", "both"] as const)
        expect(Boolean(readExtendedTheme(answer, request))).toBe(change === request);
    }
    expect(
      readExtendedTheme({ ...design, change: "ui", art: { layers: [] } }, "ui"),
    ).not.toHaveProperty("art");
    expect(readExtendedTheme({ ...design, change: "ui" }, "ui")).toBeUndefined();
    expect(readExtendedTheme({ ...design, art: { layers: [] } }, "refine")).toBeUndefined();
    for (const change of ["", "all", undefined, null])
      expect(readExtendedTheme({ ...design, change }, "refine")).toBeUndefined();
  });

  it("limits text and decoded answers to 24,576 UTF-8 bytes before dropping unknown fields", () => {
    const answer = { ...design, extra: "🌅" };
    answer.extra += " ".repeat(24576 - new TextEncoder().encode(JSON.stringify(answer)).length);
    const json = JSON.stringify(answer);
    expect(readExtendedTheme(json)).toBeDefined();
    expect(readExtendedTheme(answer)).toBeDefined();
    expect(readExtendedTheme(json + " ")).toBeUndefined();
    expect(readExtendedTheme({ ...answer, extra: answer.extra + "é" })).toBeUndefined();
    const cyclic = { ...design, other: {} };
    cyclic.other = cyclic;
    for (const bad of [cyclic, "{}", "{", null, 2, [], undefined])
      expect(readExtendedTheme(bad)).toBeUndefined();
  });

  it("asks for the same choices within the schema and question budgets", () => {
    for (const request of ["art", "ui", "both", "refine"] as const) {
      const schema = extendedThemeSchema(request);
      expect(JSON.stringify(schema).length).toBeLessThanOrEqual(ASK_AGENT_SCHEMA_MAX_CHARS);
      expect(schema.properties.change.enum).toEqual(
        request === "refine" ? ["art", "ui", "both"] : [request],
      );
      expect(schema.properties.scene.enum).toEqual(SCENES);
      expect(schema.required.includes("art")).toBe(request === "art" || request === "both");
      expect(schema.properties.style.required).toEqual(Object.keys(LOOK));
      expect(schema.properties.layout.required).toEqual(Object.keys(layout));
      expect(schema.properties.art.properties.layers).toMatchObject({
        minItems: 4,
        maxItems: 56,
        items: { maxLength: 1600 },
      });
    }
    const current = {
      ...design,
      art: { ...art, layers: Array<string>(7).fill(disc.padEnd(1500)) },
    };
    expect(themeQuestion("x".repeat(1000), readExtendedTheme(current)!).length).toBeLessThanOrEqual(
      ASK_AGENT_PROMPT_MAX_CHARS,
    );
  });
});

describe("Drawing layers", () => {
  it("returns drawing instructions with normalized colours, opacity and explicit path steps", () => {
    expect(readLayer("line #ABCDEF 25 2 M.5,-4 5 6 H8 V12 Z")).toEqual({
      kind: "line",
      colour: "#abcdef",
      opacity: 0.25,
      stroke: 2,
      path: [
        { command: "M", values: [0.5, -4] },
        { command: "L", values: [5, 6] },
        { command: "H", values: [8] },
        { command: "V", values: [12] },
        { command: "Z", values: [] },
      ],
    });
    expect(readLayer("fill #0011FF #AABBCC 100 M0 0")).toMatchObject({
      kind: "fill",
      colour: "#0011ff",
      end: "#aabbcc",
      opacity: 1,
    });
    expect(readLayer(brush("stars", 250))).toEqual({
      kind: "stars",
      colour: "#123456",
      opacity: 0.5,
      x: -3200,
      y: 3200,
      width: 1,
      height: 2,
      count: 250,
    });
  });

  it("checks the whole path, repeated coordinates, colour, opacity and stroke", () => {
    expect(layersOf(art.layers)).toEqual(art.layers);
    for (const path of [
      "",
      "L0 0",
      "m0 0",
      "M0 0 A1 2",
      "M0 0 T1 2",
      "M0 0Z1 2",
      "M0 0 L",
      "M0 0 H V1",
      "M0 0 Q1 2 3",
      "M0 0 C1 2 3 4 5",
      "M0 0 2",
      "M0 0 -",
      "M0 0 .",
      "M0 0 L1e2 0",
      "M0 3201",
    ])
      expect(layer("line #123456 100 16 " + path), path).toBeUndefined();
    for (const bad of [
      "line #abc 10 1",
      "line #123456 101 1",
      "line #123456 -1 1",
      "line #123456 50 .09",
      "line #123456 50 16.1",
      "fill #123456 #123 50",
      "fill #123456 50",
    ])
      expect(layer(bad + " M0 0")).toBeUndefined();
  });

  it("checks shape and brush arguments, their spelling and the allowed alphabet", () => {
    for (const kind of brushes) {
      expect(layer(brush(kind, 1))).toBeDefined();
      expect(layer(brush("brush " + kind, 250))).toBeDefined();
      for (const count of [0, 1.5, 251]) expect(layer(brush(kind, count))).toBeUndefined();
    }
    for (const bad of [
      12,
      null,
      "",
      " ",
      disc + "\n",
      disc + " 1",
      disc.replace(" ", "\t"),
      "brush " + disc,
      "disc #ffffff 50 0 0 1",
      "glow #ffffff 50 0 0 0 1",
      "disc #ffffff 50 0 0 1 -1",
      "stars #ffffff 50 0 0 1 2",
      "stars #ffffff 50 0 0 1 2 3 4",
      brush("clouds", 1),
      "url(#ff0000)",
      "glow #123456 1 0 1 1e2 1",
    ])
      expect(layer(bad)).toBeUndefined();
  });

  it("requires one unsigned 32-bit scatter seed per layer and one for the background", () => {
    const scatter = [0, 1, 2, 3, 0xffffffff];
    const result = read({ art: { ...art, scatter } })?.art;
    expect(result?.scatter).toEqual(scatter);
    expect(result?.scatter).not.toBe(scatter);
    for (const bad of [
      null,
      [],
      scatter.slice(1),
      [...scatter, 0],
      ...[-1, 1.5, 0x100000000, "1"].map((n) => [n, 1, 2, 3, 4]),
    ])
      expect(read({ art: { ...art, scatter: bad } })).toBeUndefined();
  });

  it("checks randomized layers at and just beyond every drawing budget", () => {
    let seed = 412;
    const pick = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    };
    const randomLayer = (count = 1) => brush(brushes[pick(brushes.length)]!, count);
    for (let run = 0; run < 16; run++) {
      const layers = Array.from({ length: 56 }, () => randomLayer());
      expect(layersOf(layers)).toEqual(layers);
      expect(layersOf([...layers, disc])).toBeUndefined();
      expect(layersOf(layers.slice(0, 4))).toBeDefined();
      expect(layersOf(layers.slice(0, 3))).toBeUndefined();
      const long = randomLayer().padEnd(1600);
      expect(layer(long)).toBeDefined();
      expect(layer(long + " ")).toBeUndefined();
      const full = layers.slice(0, 7).map((line) => line.padEnd(1500));
      expect(layersOf(full)).toEqual(full);
      full[pick(7)] += " ";
      expect(layersOf(full)).toBeUndefined();
      const crowded = Array.from({ length: 7 }, () => randomLayer(250));
      expect(layersOf(crowded)).toEqual(crowded);
      expect(layersOf([...crowded, randomLayer()])).toBeUndefined();
      expect(layer(randomLayer(251))).toBeUndefined();
      const path =
        "line #112233 100 16 M-3200 3200H" + Array.from({ length: 636 }, () => pick(10)).join(" ");
      expect(layer(path)).toBeDefined();
      expect(layer(path + " 1")).toBeUndefined();
      expect(layer(path.replace("-3200", "-3200.1"))).toBeUndefined();
      expect(layer(path.replace(" 3200", " 3200.1"))).toBeUndefined();
    }
  });
});

describe("a design for an illustration", () => {
  const { art: _drawing, ...base } = design;
  const answer = { ...base, imageBrief: "Dusk over the ridge" };
  it("replaces the drawing grammar with a bounded brief and keeps the checked theme fields", () => {
    expect(readArtwork(answer, "paint")).toMatchObject({
      name: "Dusk",
      imageBrief: answer.imageBrief,
      scene: "cape",
      look: style,
    });
    expect(readArtwork({ ...answer, imageBrief: "a".repeat(4800) }, "paint")).toBeDefined();
    for (const patch of [
      { imageBrief: "a".repeat(4801) },
      { imageBrief: " " },
      { imageBrief: 3 },
      { art },
      { scene: "unknown" },
      { layout: {} },
      { extra: "海".repeat(8192) },
    ]) {
      expect(readArtwork({ ...answer, ...patch }, "paint")).toBeUndefined();
    }
    for (const kind of ["paint", "revise", "preserve"] as const) {
      const schema = artworkSchema(kind);
      expect(schema.properties).not.toHaveProperty("art");
      expect(JSON.stringify(schema).length).toBeLessThan(ASK_AGENT_SCHEMA_MAX_CHARS);
    }
  });
  it("a new picture requires both, an edit may use either, and preserving never needs a brief", () => {
    for (const change of ["art", "ui", "both"]) {
      const value = { ...answer, change, imageBrief: change === "ui" ? "" : answer.imageBrief };
      expect(Boolean(readArtwork(value, "paint"))).toBe(change === "both");
      expect(Boolean(readArtwork(value, "preserve"))).toBe(change === "ui");
      expect(readArtwork(value, "revise")?.change).toBe(change);
    }
  });
});
