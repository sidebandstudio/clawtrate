// Framing a scene: the page marks for each layout choice, the names a person reads, and the
// contrast check for side crops that show the picture at the wallpaper's strength.
import { expect, it, vi } from "vitest";
import { framedCover } from "../src/appearance/art-contrast.ts";
import {
  changedLayout,
  DEFAULT_LAYOUT,
  INTERFACE_CHOICES,
  layoutNames,
  layoutValue,
  pictureUrl,
  SCENE_CHOICES,
  sideCrops,
  styleLayout,
} from "../src/appearance/layout.ts";
import { wallpaperContrast } from "../src/appearance/scene.ts";
import { savedThemesText } from "../src/appearance/theme-file.ts";
import { DEFAULT_LOOK, LAYOUT, themeSettings } from "../src/appearance/theme-settings.ts";
import { THEMES } from "../src/appearance/themes.ts";
import { checkPixelsOverTheme } from "../src/appearance/wallpaper.ts";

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

it("counts the side crop over the faint picture behind it at each strength", () => {
  const cover = (depth: "quiet" | "balanced" | "vivid", step = "original" as const) =>
    framedCover({ ...DEFAULT_LOOK, depth }, step);
  expect(cover("balanced")).toBeCloseTo(0.8999, 4);
  expect(cover("vivid")).toBe(1);
  expect(cover("quiet")).toBeCloseTo(0.50225, 5);
  expect(framedCover(DEFAULT_LOOK, "quiet")).toBe(cover("quiet"));
});

it("a framed scene needs a quieter picture sooner than one under the wash", () => {
  const pixels = new Uint8ClampedArray([255, 255, 255, 255]);
  const colours = ["#000000", "#000000", "#000000", "#797979"] as const;
  expect(wallpaperContrast(pixels, "dark", colours, DEFAULT_LOOK)).toMatchObject({
    step: "original",
  });
  expect(wallpaperContrast(pixels, "dark", colours, DEFAULT_LOOK, true)).toMatchObject({
    step: "quiet",
    solid: false,
  });
});

it("a local picture is checked at the side crops' strength, and Full at the single picture's", () => {
  const theme = { ...THEMES[0]!, id: "custom-1234567890abcdef" };
  const grey = Uint8ClampedArray.of(200, 200, 200, 255);
  expect(checkPixelsOverTheme(theme, grey)).toBe("original");
  for (const frame of ["wings", "left", "right"] as const)
    expect(checkPixelsOverTheme({ ...theme, layout: { ...DEFAULT_LAYOUT, frame } }, grey)).toBe(
      "quiet",
    );
  const full = { ...theme, layout: { ...DEFAULT_LAYOUT, frame: "full" as const } };
  expect(checkPixelsOverTheme(full, grey)).toBe("original");
  expect(sideCrops(full.layout)).toBe(false);
  expect(sideCrops(undefined)).toBe(false);
});

it("undoing the first layout removes it from storage but keeps one only a newer build reads", () => {
  const theme = { ...THEMES[0]!, id: "copy", saved: true as const };
  const undone = JSON.stringify([{ ...theme, layout: DEFAULT_LAYOUT }]);
  expect(JSON.parse(savedThemesText([theme], undone)!)[0]).not.toHaveProperty("layout");
  const newer = { ...DEFAULT_LAYOUT, tilt: 3 };
  const kept = JSON.stringify([{ ...theme, layout: newer }]);
  expect(JSON.parse(savedThemesText([theme], kept)!)[0].layout).toEqual(newer);
});
