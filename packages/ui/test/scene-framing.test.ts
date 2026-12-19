// Framing a scene: the page marks for each layout choice, the names a person reads, and the
// contrast check for side crops that show the picture at the wallpaper's strength.
import { describe, expect, it, vi } from "vitest";
import { artStrength, sceneCover, type ArtContrast } from "../src/appearance/art-contrast.ts";
import { contrastOf, mix } from "../src/appearance/colour.ts";
import { fills } from "../src/appearance/scene-cache.ts";
import {
  changedLayout,
  DEFAULT_LAYOUT,
  framingOf,
  INTERFACE_CHOICES,
  layoutNames,
  layoutValue,
  pictureUrl,
  SCENE_CHOICES,
  sceneDraft,
  styleLayout,
  type Framing,
} from "../src/appearance/layout.ts";
import { wallpaperColours, wallpaperContrast } from "../src/appearance/scene.ts";
import { savedThemesText } from "../src/appearance/theme-file.ts";
import {
  DEFAULT_LOOK,
  LAYOUT,
  themeSettings,
  type Layout,
} from "../src/appearance/theme-settings.ts";
import { THEMES } from "../src/appearance/themes.ts";
import { checkPixelsOverTheme } from "../src/appearance/wallpaper.ts";
import { fullDesign } from "./studio-design.ts";

vi.mock("../src/appearance/wallpaper-storage.ts", async (original) => ({
  ...(await original<object>()),
}));

function page() {
  const style = new Map<string, string>();
  const dataset: Record<string, string | undefined> = {};
  const root = {
    dataset,
    style: {
      setProperty: (name: string, value: string) => void style.set(name, value),
      removeProperty: (name: string) => void style.delete(name),
    },
  };
  return { root, dataset, style };
}

it("starts a new layout on both sides, close up, with nothing moving or decorated", () => {
  expect(DEFAULT_LAYOUT).toEqual({
    frame: "wings",
    shot: "close",
    effect: "none",
    aura: "none",
    motion: "slow",
    emblem: "none",
    heading: "sans",
    trim: "quiet",
    composer: "plain",
    leftFocus: 16,
    rightFocus: 84,
    heightFocus: 40,
  });
  expect(themeSettings({ layout: DEFAULT_LAYOUT }, "write").layout).toEqual(DEFAULT_LAYOUT);
});

it("names each tab's rows and values as a person reads them", () => {
  const names = (fields: readonly (keyof typeof LAYOUT)[]) =>
    fields.map((field) => [
      layoutNames[field],
      LAYOUT[field].map((value) => layoutValue(field, value)),
    ]);
  expect(names(SCENE_CHOICES)).toEqual([
    ["Framing", ["Sides", "Left", "Right", "Full"]],
    ["Composition", ["Close-up", "Wide"]],
    ["Atmosphere", ["None", "Pollen", "Embers", "Stars", "Snow", "Petals", "Rain"]],
    ["Motion", ["Off", "Gentle", "Lively"]],
    ["Light", ["None", "Warm", "Aurora", "Glints"]],
  ]);
  expect(names(INTERFACE_CHOICES)).toEqual([
    ["Headings", ["Sans", "Serif", "Rounded", "Monospace"]],
    ["Motif", ["None", "Flower", "Sun", "Crescent", "Leaf", "Compass", "Spark"]],
    ["Edges", ["Quiet", "Etched", "Luminous"]],
    ["Message box", ["Plain", "Glow", "Artwork"]],
  ]);
});

it("counts any changed choice or crop, and only a change, as a new layout", () => {
  expect(changedLayout(DEFAULT_LAYOUT, { ...DEFAULT_LAYOUT })).toBe(false);
  for (const [field, values] of Object.entries(LAYOUT))
    for (const value of values)
      expect(changedLayout(DEFAULT_LAYOUT, { ...DEFAULT_LAYOUT, [field]: value })).toBe(
        DEFAULT_LAYOUT[field as keyof typeof LAYOUT] !== value,
      );
  for (const key of ["leftFocus", "rightFocus", "heightFocus"] as const)
    expect(changedLayout(DEFAULT_LAYOUT, { ...DEFAULT_LAYOUT, [key]: 50 })).toBe(true);
});

it("marks the page with every choice and crop, and clears every mark", () => {
  const { root, dataset, style } = page();
  styleLayout(root, { ...DEFAULT_LAYOUT, frame: "right", emblem: "compass", leftFocus: 50 });
  expect(dataset).toEqual({
    sceneFrame: "right",
    sceneShot: "close",
    sceneEffect: "none",
    sceneAura: "none",
    sceneMotion: "slow",
    sceneEmblem: "compass",
    sceneHeading: "sans",
    sceneTrim: "quiet",
    sceneComposer: "plain",
  });
  expect(Object.fromEntries([...style].filter(([key]) => key !== "--scene-emblem"))).toEqual({
    "--scene-left": "50%",
    "--scene-left-wide": "25%",
    "--scene-right": "84%",
    "--scene-right-wide": "97.44%",
    "--scene-height": "40%",
  });
  const emblem = decodeURIComponent(style.get("--scene-emblem")!);
  expect(emblem).toMatch(
    /^url\("data:image\/svg\+xml,<svg [^"]*xmlns="http:\/\/www.w3.org\/2000\/svg"/,
  );
  expect(emblem).toContain('d="M21 12A9 9 0 1 1 3 12');
  styleLayout(root, { ...DEFAULT_LAYOUT });
  expect(style.has("--scene-emblem")).toBe(false);
  styleLayout(root, null);
  expect(dataset).toEqual({});
  expect(style.size).toBe(0);
});

it("puts only a base64 PNG or JPEG into a CSS image", () => {
  expect(pictureUrl("data:image/jpeg;base64,/9j/4AAQ==")).toBe(
    'url("data:image/jpeg;base64,/9j/4AAQ==")',
  );
  for (const bad of [
    undefined,
    "",
    "https://example.com/a.png",
    "data:image/svg+xml;base64,PHN2Zz4=",
    'data:image/png;base64,AAAA") , url("https://example.com/',
    "data:image/png;base64,AA AA",
  ])
    expect(pictureUrl(bad)).toBeUndefined();
});

it("counts every crop the frame can overlap at each strength, behind the message box", () => {
  const cover = (depth: "quiet" | "balanced" | "vivid", step = "original" as const) =>
    sceneCover({ ...DEFAULT_LOOK, depth }, step, "sides", true);
  // A wide side crop over its faint middle.
  expect(cover("balanced")).toBeCloseTo(0.905061, 6);
  expect(cover("vivid")).toBe(1);
  // An empty chat at a wide shape: the picture at 0.85 × 0.45 over its blurred copy at 0.64 × 0.45,
  // under either framing.
  expect(cover("quiet")).toBeCloseTo(1 - (1 - 0.288) * (1 - 0.3825), 9);
  expect(cover("quiet")).toBeCloseTo(0.56034, 5);
  expect(sceneCover(DEFAULT_LOOK, "quiet", "full", true)).toBeCloseTo(0.56034, 5);
  // Replies never sit over an empty chat: behind them a quiet picture is at most a wide side crop.
  expect(sceneCover(DEFAULT_LOOK, "quiet", "sides", false)).toBeCloseTo(
    1 - (1 - 0.31 * 0.45) * 0.55,
    9,
  );
  // Full shows the picture once, at 0.74 of its strength: 0.6438 for Balanced.
  expect(sceneCover(DEFAULT_LOOK, "original", "full", false)).toBeCloseTo(0.6438, 9);
});

it("a framed scene needs a quieter picture sooner than one under the wash", () => {
  const pixels = new Uint8ClampedArray([255, 255, 255, 255]);
  const colours = ["#000000", "#000000", "#000000", "#797979"] as const;
  expect(wallpaperContrast(pixels, "dark", colours, DEFAULT_LOOK)).toMatchObject({
    step: "original",
  });
  expect(wallpaperContrast(pixels, "dark", colours, DEFAULT_LOOK, "sides")).toMatchObject({
    step: "quiet",
    solid: false,
  });
});

it("a local picture is checked at its framing's cover: side crops quieter, Full as drawn", () => {
  const theme = { ...THEMES[0]!, id: "custom-1234567890abcdef" };
  const grey = Uint8ClampedArray.of(200, 200, 200, 255);
  expect(checkPixelsOverTheme(theme, grey)).toBe("original");
  for (const frame of ["wings", "left", "right"] as const)
    expect(checkPixelsOverTheme({ ...theme, layout: { ...DEFAULT_LAYOUT, frame } }, grey)).toBe(
      "quiet",
    );
  // Full draws the picture once at 0.74 behind replies, as a cover picture does.
  const full = { ...theme, layout: { ...DEFAULT_LAYOUT, frame: "full" as const } };
  expect(checkPixelsOverTheme(full, grey)).toBe("original");
});

it("undoing the first layout removes it from storage but keeps one only a newer build reads", () => {
  const theme = { ...THEMES[0]!, id: "copy", saved: true as const };
  const undone = JSON.stringify([{ ...theme, layout: DEFAULT_LAYOUT }]);
  expect(JSON.parse(savedThemesText([theme], undone)!)[0]).not.toHaveProperty("layout");
  const newer = { ...DEFAULT_LAYOUT, tilt: 3 };
  const kept = JSON.stringify([{ ...theme, layout: newer }]);
  expect(JSON.parse(savedThemesText([theme], kept)!)[0].layout).toEqual(newer);
});

describe("a drawn scene under any layout, Full included", () => {
  const grove = THEMES.find((theme) => theme.id === "grove")!;
  const colours = wallpaperColours(grove, "dark");
  const look = { ...DEFAULT_LOOK, finish: "glass", depth: "balanced" } as const;
  const white = new Uint8ClampedArray([255, 255, 255, 255]);
  const full = { ...DEFAULT_LAYOUT, frame: "full" as const };
  // The lowest ratio of every ink on the pane, a reply and the message box over the white pixel,
  // with the picture drawn at `cover` and nothing washing over it.
  function drawn(cover: number) {
    const [pane, bubble, composer, ...inks] = colours;
    const art = mix("#ffffff", pane, 1 - cover);
    const surfaces = [pane, mix(art, bubble, fills.bubble), mix(art, composer, fills.composer)];
    return Math.min(...surfaces.flatMap((surface) => inks.map((ink) => contrastOf(ink, surface))));
  }
  const strength = (step: "original" | "quiet") => artStrength(look, step);

  it("refuses Grove's original strength framed in full, which draws below 4.5:1, and steps down", () => {
    // What Full draws in a conversation, and in an empty chat over its blurred copy.
    expect(drawn(0.74 * strength("original"))).toBeLessThan(4.5);
    expect(
      drawn(1 - (1 - 0.64 * strength("original")) * (1 - 0.85 * strength("original"))),
    ).toBeLessThan(4.5);
    const check = wallpaperContrast(white, "dark", colours, look, framingOf(full));
    expect(check).toMatchObject({ step: "quiet", solid: false });
    expect((check as { ratio: number }).ratio).toBeGreaterThanOrEqual(4.5);
    // And the quiet strength reads in every way Full can draw it.
    const s = strength("quiet");
    for (const cover of [0.74 * s, 0.85 * s, 1 - (1 - 0.64 * s) * (1 - 0.85 * s)])
      expect(drawn(cover)).toBeGreaterThanOrEqual(4.5);
  });

  it("bounds every way the frame draws the picture, the empty chat included", () => {
    for (const depth of ["quiet", "balanced", "vivid"] as const)
      for (const step of ["original", "quiet"] as const) {
        const s = artStrength({ ...DEFAULT_LOOK, depth }, step);
        // The faint middle behind the side crops, from the frame's stylesheet.
        const haze =
          step === "quiet" || depth === "quiet" ? 0.095 : depth === "vivid" ? 0.36 : 0.23;
        // Everything a reply can sit over under each framing, the preview included.
        const conversation = {
          sides: [
            1 - (1 - haze) * (1 - s), // a side crop over the faint middle
            1 - (1 - 0.31 * s) * (1 - s), // a wide side crop
            1 - (1 - Math.min(0.15, haze)) * (1 - s), // the preview's side crop
            0.47 * s, // a narrow chat
          ],
          full: [
            0.74 * s, // Full in a conversation, and in the preview
            0.47 * s, // a narrow chat
          ],
        };
        const empty = 1 - (1 - 0.64 * s) * (1 - 0.85 * s); // an empty chat over its blurred copy
        for (const framing of ["sides", "full"] as const) {
          const reply = sceneCover({ ...DEFAULT_LOOK, depth }, step, framing, false);
          const box = sceneCover({ ...DEFAULT_LOOK, depth }, step, framing, true);
          expect(reply).toBeCloseTo(Math.max(...conversation[framing]), 9);
          expect(box).toBeCloseTo(Math.max(...conversation[framing], empty), 9);
        }
      }
  });

  it("an empty chat's picture is checked: Grove's original fails there and the bound refuses it", () => {
    const s = strength("original");
    expect(drawn(0.85 * s)).toBeLessThan(4.5);
    expect(1 - sceneCover(look, "original", "full", true)).toBeLessThanOrEqual(1 - 0.85 * s);
    expect(wallpaperContrast(white, "dark", colours, look, "full")).toMatchObject({
      step: "quiet",
    });
  });

  it("refuses white art on a black pane framed in full, which passes the wash at 4.575", () => {
    const plain = ["#000000", "#121212", "#121212", "#828282"] as const;
    const art = (cover: number) => mix("#ffffff", "#000000", 1 - cover);
    const reply = mix(art(0.74 * strength("original")), "#121212", fills.bubble);
    expect(contrastOf("#828282", reply)).toBeLessThan(4.5);
    const washed = wallpaperContrast(white, "dark", plain, look, framingOf(undefined));
    expect(washed).toMatchObject({ step: "original" });
    expect((washed as { ratio: number }).ratio).toBeCloseTo(4.575, 3);
    const framed = wallpaperContrast(white, "dark", plain, look, framingOf(full));
    expect(framed).toMatchObject({ step: "quiet" });
    expect((framed as { ratio: number }).ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("charges replies only what a conversation shows: a Clawtrate copy over its moon stays quiet", () => {
    const copy = { ...THEMES[0]!, id: "custom-0123456789abcdef", saved: true as const };
    const moon = new Uint8ClampedArray([0xff, 0xf6, 0xd5, 255]);
    const step = wallpaperContrast(moon, "dark", wallpaperColours(copy, "dark"), look, "sides");
    expect(step).toMatchObject({ step: "quiet", solid: false });
  });

  it("with no layout the scene keeps the wash over it, as before", () => {
    expect(framingOf(undefined)).toBeNull();
    expect(framingOf(full)).toBe("full");
    expect(framingOf(DEFAULT_LAYOUT)).toBe("sides");
    expect(wallpaperContrast(white, "dark", colours, look, framingOf(undefined))).toMatchObject({
      step: "original",
      tint: fills.pane.balanced,
    });
  });
});

describe("light and weather, beside the chat and never behind its text", () => {
  const pixel = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    return Uint8ClampedArray.of(n >> 16, (n >> 8) & 255, n & 255, 255);
  };

  it("#3445: never counts them: they are drawn only beside the column, the message box and the header", () => {
    // White weather over black art once pushed this reply down a step. It sits behind none now.
    const colours = [
      "#000000",
      "#000000",
      "#000000",
      "#797979",
      "#ffffff",
      "#ffffff",
      "#00ff88",
    ] as const;
    for (const framing of ["sides", "full"] as const)
      expect(
        wallpaperContrast(pixel("#000000"), "dark", colours, DEFAULT_LOOK, framing),
      ).toMatchObject({ step: "original" });
    const theme = { ...THEMES[0]!, id: "custom-1234567890abcdef" };
    for (const effect of LAYOUT.effect)
      for (const aura of LAYOUT.aura)
        expect(
          checkPixelsOverTheme(
            { ...theme, layout: { ...DEFAULT_LAYOUT, effect, aura } },
            pixel("#646464"),
          ),
        ).toBe("original");
  });

  // The ten built-in scenes, each with the light or weather the plan proposes (Graphite stays still
  // by ruling; its snow is here to show it would cost nothing either). Each bound is the scene's own
  // drawing at 1440 as the check bounds it: channel by channel, its brightest in dark and darkest in
  // light. Today none has a layout. With one the step is its framing's alone, proposal or not.
  type Steps = readonly [bound: string, today: ArtContrast, sides: ArtContrast, full: ArtContrast];
  const BUILT_INS: readonly [string, Partial<Layout>, dark: Steps, light: Steps][] = [
    [
      "clawtrate",
      { aura: "glints" },
      ["#fff6d5", "original", "original", "original"],
      ["#113746", "original", "original", "original"],
    ],
    [
      "sundown",
      { aura: "lantern" },
      ["#fff3c8", "original", "quiet", "quiet"],
      ["#32243e", "original", "quiet", "original"],
    ],
    [
      "downtown",
      { effect: "rain" },
      ["#fff38b", "original", "quiet", "quiet"],
      ["#141234", "original", "quiet", "original"],
    ],
    [
      "ocean",
      { effect: "snow" },
      ["#fff7fb", "quiet", "opaque", "quiet"],
      ["#203c62", "original", "original", "original"],
    ],
    [
      "iris",
      { effect: "stars" },
      ["#fff0fd", "quiet", "opaque", "quiet"],
      ["#3a275e", "original", "original", "original"],
    ],
    [
      "grove",
      { effect: "pollen" },
      ["#fff7cc", "original", "quiet", "quiet"],
      ["#20463f", "original", "original", "original"],
    ],
    [
      "blossom",
      { effect: "petals" },
      ["#fff4d1", "original", "quiet", "quiet"],
      ["#502246", "original", "quiet", "original"],
    ],
    [
      "ember",
      { effect: "embers" },
      ["#ffe59c", "original", "quiet", "quiet"],
      ["#572327", "original", "original", "original"],
    ],
    [
      "lagoon",
      { aura: "glints" },
      ["#fff8de", "quiet", "opaque", "quiet"],
      ["#0d4255", "original", "original", "original"],
    ],
    [
      "graphite",
      { effect: "snow" },
      ["#ffffff", "quiet", "quiet", "quiet"],
      ["#2d3039", "original", "original", "original"],
    ],
  ];
  for (const [id, proposal, dark, light] of BUILT_INS)
    it(`#3445: keeps ${id}'s step in dark and light, with ${Object.values(proposal).join("")} or without`, () => {
      const theme = THEMES.find((each) => each.id === id)!;
      for (const [mode, [bound, ...steps]] of [
        ["dark", dark],
        ["light", light],
      ] as const) {
        const colours = wallpaperColours(theme, mode);
        const step = (framing: Framing | null) =>
          wallpaperContrast(pixel(bound), mode, colours, theme.look, framing).step;
        expect([step(null), step("sides"), step("full")]).toEqual(steps);
        for (const frame of ["wings", "full"] as const)
          expect(
            checkPixelsOverTheme(
              { ...theme, layout: { ...DEFAULT_LAYOUT, frame, ...proposal } },
              pixel(bound),
            ),
          ).toBe(
            checkPixelsOverTheme({ ...theme, layout: { ...DEFAULT_LAYOUT, frame } }, pixel(bound)),
          );
      }
    });
});

describe("the gallery's own light and weather, with no layout", () => {
  const pixel = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    return Uint8ClampedArray.of(n >> 16, (n >> 8) & 255, n & 255, 255);
  };
  // Each gallery theme by its drawn scene: what moves in dark and in light (null: nothing), and the
  // scene's bound at 1440 with the step the chat takes today, which this never changes.
  type Side = readonly [alive: string | null, bound: string, step: ArtContrast];
  const GALLERY: readonly [id: string, dark: Side, light: Side][] = [
    ["clawtrate", ["glints", "#fff6d5", "original"], ["glints", "#113746", "original"]],
    ["sundown", [null, "#fff3c8", "original"], [null, "#32243e", "original"]],
    ["iris", ["stars", "#fff0fd", "quiet"], [null, "#3a275e", "original"]],
    ["ocean", ["snow", "#fff7fb", "quiet"], [null, "#203c62", "original"]],
    ["grove", ["pollen", "#fff7cc", "original"], ["pollen", "#20463f", "original"]],
    ["ember", ["embers", "#ffe59c", "original"], ["embers", "#572327", "original"]],
    ["downtown", ["rain", "#fff38b", "original"], [null, "#141234", "original"]],
    ["blossom", ["petals", "#fff4d1", "original"], ["petals", "#502246", "original"]],
    ["moonrise", ["stars", "#fff1de", "original"], [null, "#26224f", "original"]],
    ["lagoon", ["glints", "#fff8de", "quiet"], ["glints", "#0d4255", "original"]],
    ["solstice", ["snow", "#ffffde", "original"], [null, "#513436", "original"]],
    ["graphite", [null, "#ffffff", "quiet"], [null, "#2d3039", "original"]],
    ["orchid", ["petals", "#ffedd5", "quiet"], ["petals", "#421d49", "original"]],
    ["afterglow", ["glints", "#fff8ca", "quiet"], ["glints", "#3a1c40", "original"]],
  ];
  const named = (alive: { effect: string; aura: string } | undefined) =>
    alive ? (alive.effect === "none" ? alive.aura : alive.effect) : null;

  it("#3494: gives every gallery theme its scene's light or weather, in each appearance", () => {
    expect(THEMES.map((theme) => theme.id)).toEqual(GALLERY.map(([id]) => id));
    for (const [id, [dark], [light]] of GALLERY) {
      const theme = THEMES.find((each) => each.id === id)!;
      expect([named(theme.alive?.dark), named(theme.alive?.light)], id).toEqual([dark, light]);
      // One or the other, never both, and nothing else of a layout: no framing change.
      for (const side of Object.values(theme.alive ?? {}))
        expect(side.effect === "none" || side.aura === "none", id).toBe(true);
      expect(theme.layout, id).toBeUndefined();
    }
  });

  it("#3494: leaves Sundown and Graphite still, and rain, stars and snow still in light", () => {
    const of = (id: string) => THEMES.find((each) => each.id === id)!;
    expect(of("sundown").alive).toBeUndefined();
    expect(of("graphite").alive).toBeUndefined();
    // Pale weather on a light sky can't be seen, so it never runs there.
    for (const [id, effect] of [
      ["downtown", "rain"],
      ["iris", "stars"],
      ["moonrise", "stars"],
      ["ocean", "snow"],
      ["solstice", "snow"],
    ] as const)
      expect(of(id).alive, id).toEqual({ dark: { effect, aura: "none" } });
  });

  it("#3494: marks the light or weather alone, at Gentle, gives way to a layout, and clears", () => {
    const { root, dataset, style } = page();
    styleLayout(root, null, { effect: "snow", aura: "none" });
    expect(dataset).toEqual({
      sceneAlive: "",
      sceneEffect: "snow",
      sceneAura: "none",
      sceneMotion: "slow",
    });
    expect(style.size).toBe(0);
    // A layout is the person's own: its choices, none included, and no gallery mark.
    styleLayout(root, { ...DEFAULT_LAYOUT, motion: "still" }, { effect: "snow", aura: "none" });
    expect(dataset).toMatchObject({ sceneEffect: "none", sceneMotion: "still" });
    expect(dataset.sceneAlive).toBeUndefined();
    styleLayout(root, null, { effect: "none", aura: "glints" });
    expect(dataset).toEqual({
      sceneAlive: "",
      sceneEffect: "none",
      sceneAura: "glints",
      sceneMotion: "slow",
    });
    styleLayout(root, null);
    expect(dataset).toEqual({});
    expect(style.size).toBe(0);
  });

  for (const [id, dark, light] of GALLERY)
    it(`#3494: keeps ${id}'s contrast step in dark and light`, () => {
      const theme = THEMES.find((each) => each.id === id)!;
      const still = { ...theme, alive: undefined };
      for (const [mode, [, bound, step]] of [
        ["dark", dark],
        ["light", light],
      ] as const) {
        const colours = wallpaperColours(theme, mode);
        expect(
          wallpaperContrast(pixel(bound), mode, colours, theme.look, framingOf(theme.layout)),
        ).toMatchObject({ step });
        expect(checkPixelsOverTheme(theme, pixel(bound))).toBe(
          checkPixelsOverTheme(still, pixel(bound)),
        );
      }
    });
});

describe("#3501: Adjust's Scene tab, Atmosphere and Light both turned to None alone", () => {
  /** Where the tab starts on a gallery theme with no layout: its own light or weather in dark. */
  const start = (id: string): Layout => ({
    ...DEFAULT_LAYOUT,
    ...THEMES.find((each) => each.id === id)!.alive?.dark,
  });
  const none = { effect: "none", aura: "none" } as const;
  /** Every other Scene choice and crop, each changed alone from where the tab started. */
  const others = (from: Layout): Partial<Layout>[] => [
    ...Object.entries(LAYOUT).flatMap(([field, values]) =>
      field === "effect" || field === "aura"
        ? []
        : values
            .filter((value) => value !== from[field as keyof Layout])
            .map((value) => ({ [field]: value })),
    ),
    { leftFocus: 50 },
    { rightFocus: 50 },
    { heightFocus: 50 },
  ];

  for (const [id, own] of [
    ["ocean", { effect: "snow", aura: "none" }],
    ["clawtrate", { effect: "none", aura: "glints" }],
  ] as const)
    it(`gives ${id} no layout to preview or save, and stops its own ${own.effect === "none" ? own.aura : own.effect}`, () => {
      const from = start(id);
      expect(from).toMatchObject(own);
      const stopped = { ...from, ...none };
      expect(sceneDraft(from, stopped, false)).toEqual({ own: null });
      // Nothing changed, or its own chosen again: no layout, and its own as it was.
      expect(sceneDraft(from, { ...from }, false)).toEqual({});
      expect(sceneDraft(from, { ...stopped, ...own }, false)).toEqual({});
      // Any other change, alone or beside None, makes a layout from what was chosen.
      for (const change of others(from))
        for (const chosen of [
          { ...from, ...change },
          { ...stopped, ...change },
        ])
          expect(sceneDraft(from, chosen, false), JSON.stringify(change)).toEqual({
            layout: chosen,
          });
      // A theme with a layout keeps one, None included.
      expect(sceneDraft(from, stopped, true)).toEqual({ layout: stopped });
      expect(sceneDraft(from, { ...from }, true)).toEqual({ layout: from });
    });

  it("leaves a side with nothing of its own as it was: None there is no change", () => {
    const light = {
      ...DEFAULT_LAYOUT,
      ...THEMES.find((each) => each.id === "ocean")!.alive?.light,
    };
    expect(sceneDraft(light, { ...light, ...none }, false)).toEqual({});
  });

  it("#3522: on a side that moves, any Atmosphere and Light alone is that side's own, with no layout", () => {
    for (const id of ["ocean", "lagoon", "clawtrate"]) {
      const from = start(id);
      for (const effect of LAYOUT.effect)
        for (const aura of LAYOUT.aura) {
          const chosen = { ...from, effect, aura };
          const draft = sceneDraft(from, chosen, false);
          if (!changedLayout(from, chosen)) expect(draft, id).toEqual({});
          else
            expect(draft, `${id} ${effect} ${aura}`).toEqual({
              own: effect === "none" && aura === "none" ? null : { effect, aura },
            });
        }
    }
  });

  it("#3522: on a side where nothing moves, Atmosphere or Light still gives a layout", () => {
    for (const id of ["ocean", "sundown", "graphite"]) {
      const theme = THEMES.find((each) => each.id === id)!;
      const from: Layout = { ...DEFAULT_LAYOUT, ...theme.alive?.light };
      expect(from).toMatchObject(none);
      for (const change of [{ effect: "snow" }, { aura: "glints" }] as const) {
        const chosen = { ...from, ...change };
        expect(sceneDraft(from, chosen, false), `${id} ${JSON.stringify(change)}`).toEqual({
          layout: chosen,
        });
      }
    }
  });
});

describe("a copy's stored light or weather, on the way in", () => {
  const snow = { effect: "snow", aura: "none" };
  const glints = { effect: "none", aura: "glints" };
  const { art: drawing } = fullDesign;
  /** Every shape a reader can meet that isn't one: each is left out read, and throws written. */
  const bad: [string, unknown][] = [
    ["null, the one-write mask", null],
    ["a number", 1],
    ["a word", "snow"],
    ["a list", [snow]],
    ["no side", {}],
    ["a third key", { dark: snow, dusk: snow }],
    ["a side that isn't one", { night: snow }],
    ["a side that is null", { dark: null }],
    ["a side as a list", { dark: ["snow", "none"] }],
    ["a side with nothing", { dark: {} }],
    ["a side without Light", { dark: { effect: "snow" } }],
    ["a side with a pace", { dark: { ...snow, motion: "lively" } }],
    ["an unknown Atmosphere, from a newer app", { dark: { effect: "hail", aura: "none" } }],
    ["an unknown Light", { dark: { effect: "none", aura: "sunbeams" } }],
    ["a number for Atmosphere", { dark: { effect: 1, aura: "none" } }],
    [
      "a still side, which is written by leaving it out",
      { dark: { effect: "none", aura: "none" } },
    ],
    ["one good side beside a bad one", { light: glints, dark: { effect: "hail", aura: "none" } }],
  ];

  for (const [name, alive] of bad)
    it(`#3519: leaves out ${name} on a read, with the rest, and throws on a write`, () => {
      const source = { scene: "alpine", look: DEFAULT_LOOK, alive };
      expect(themeSettings(source, "read")).toEqual({ scene: "alpine", look: DEFAULT_LOOK });
      expect(() => themeSettings(source, "write")).toThrow("Invalid theme weather");
    });

  it("#3519: keeps each side named, over a drawn scene, as a new object", () => {
    for (const alive of [{ dark: snow }, { light: glints }, { light: glints, dark: snow }]) {
      const source = { scene: "alpine", alive };
      for (const mode of ["read", "write"] as const) {
        const settings = themeSettings(source, mode);
        expect(settings, mode).toEqual({ scene: "alpine", alive });
        expect(settings.alive).not.toBe(alive);
      }
    }
  });

  it("#3519: is left out with no drawn scene in both ways, and over a picture or a drawing", () => {
    // A gallery theme's own, with no stored scene: Duplicate and export write it out of a theme.
    for (const mode of ["read", "write"] as const) {
      expect(themeSettings({ alive: { dark: snow } }, mode), mode).toEqual({});
      // So is a gallery theme's own beside a picture of the person's.
      const wallpaper = "a".repeat(64);
      expect(themeSettings({ wallpaper, alive: { dark: snow } }, mode), mode).toEqual({
        wallpaper,
      });
    }
    for (const picture of [{ wallpaper: "a".repeat(64) }, { art: drawing }]) {
      const source = { scene: "alpine", ...picture, alive: { dark: snow } };
      expect(themeSettings(source, "read")).toMatchObject(picture);
      expect(themeSettings(source, "read")).not.toHaveProperty("alive");
      expect(() => themeSettings(source, "write")).toThrow("Invalid theme weather");
    }
  });

  it("#3519: is the gallery's own, for every theme that has a scene in code", () => {
    for (const theme of THEMES) {
      const { alive } = themeSettings(theme, "write");
      expect(alive, theme.id).toEqual(theme.scene ? theme.alive : undefined);
    }
  });
});
