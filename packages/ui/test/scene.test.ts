import { afterEach, describe, expect, it, vi } from "vitest";
import { drawLandscape, landscape } from "../src/appearance/landscape.ts";
import { SCENES } from "../src/appearance/theme-settings.ts";
import { THEMES } from "../src/appearance/themes.ts";
import { cachedBound, rememberBound, sceneKey } from "../src/appearance/scene-cache.ts";
import { beginSceneNotices, takeSceneNotice } from "../src/appearance/scene-notice.ts";
import {
  hasScene,
  checkScene,
  DRAW_FAILURE,
  wallpaperColours,
  renderWallpaper,
  wallpaperContrast,
} from "../src/appearance/scene.ts";
import { statusOf } from "../src/appearance/designer/progress.ts";

it("keeps Clawtrate first and gives Sundown and Downtown their own scenes in both appearances", () => {
  expect(THEMES.map((theme) => theme.id)).toEqual([
    "clawtrate",
    "sundown",
    "iris",
    "ocean",
    "grove",
    "ember",
    "downtown",
    "blossom",
    "moonrise",
    "lagoon",
    "solstice",
    "graphite",
    "orchid",
    "afterglow",
  ]);
  const coast = THEMES[1]!;
  const city = THEMES[6]!;
  for (const mode of ["light", "dark"] as const) {
    expect(landscape(coast, mode).scene).toBe("cape");
    expect(landscape(city, mode).scene).toBe("city");
  }
  expect(coast.dark).toMatchObject({ canvas: "#15141b", accent: "#ffb589", second: "#ad87de" });
  expect(coast.light).toMatchObject({ canvas: "#fff9f4", accent: "#ab4626", message: "#ffbe91" });
  expect(city.dark).toMatchObject({ canvas: "#100f1b", accent: "#fff33d", second: "#09ebfc" });
  expect(city.light).toMatchObject({ canvas: "#faf9ef", accent: "#3a398a", message: "#fff168" });
});

it("keeps a theme's scene and seed across light and dark, even if its name suggests a different scene", () => {
  const base = { ...THEMES[0]!, id: "saved", name: "Northern Lights" };
  expect(landscape(base, "dark").scene).toBe("aurora");
  for (const scene of SCENES) {
    const theme = { ...base, scene };
    const night = landscape(theme, "dark");
    expect(night.scene).toBe(scene);
    const day = landscape(theme, "light");
    expect(day.seed).toBe(night.seed);
    expect(day.scene).toBe(scene);
    expect(day.sky).not.toBe(night.sky);
  }
});

it("names a new design by the switch and always calls a refinement a theme", () => {
  expect(statusOf("new", true)).toBe("Designing theme");
  expect(statusOf("new", false)).toBe("Designing colors");
  expect(statusOf("refine", true)).toBe("Refining theme");
  expect(statusOf("refine", false)).toBe("Refining theme");
});

for (const mode of ["light", "dark"] as const) {
  it(`uses the worst drawn pixel in ${mode}, tries solid surfaces and refuses unreadable text`, () => {
    const light = mode === "light";
    const pane = light ? "#ffffff" : "#000000";
    const ink = light ? "#767676" : "#757575";
    const pixel = light ? 255 : 0;
    const pixels = new Uint8ClampedArray(4096).fill(pixel);
    const colours = [pane, pane, pane, ink] as const;
    expect(wallpaperContrast(pixels, mode, colours)).toMatchObject({ solid: false });
    pixels.fill(255 - pixel, -4);
    expect(wallpaperContrast(pixels, mode, colours)).toMatchObject({ solid: true });
    expect(wallpaperContrast(pixels, mode, [...colours, pane])).toEqual({
      line: `The ${mode} theme still has unreadable text after contrast adjustment. Your theme is unchanged.`,
    });
  });
}
it("uses the first readable strength, then quiet, then opaque, with one measured bound", () => {
  const pixels = new Uint8ClampedArray([255, 255, 255, 255]);
  const choose = (ink: string) =>
    wallpaperContrast(pixels, "dark", ["#000000", "#000000", "#000000", ink]);
  expect(choose("#ffffff")).toMatchObject({ step: "original", tint: 0.46 });
  expect(choose("#777777")).toMatchObject({ step: "quiet", tint: 0.8, solid: false });
  expect(choose("#757575")).toMatchObject({ step: "opaque", tint: 0.8, solid: true });
});
it("a local picture prevents the scene check even on a theme with a named scene", () => {
  const theme = { ...THEMES[0]!, scene: "cape" as const, wallpaper: "a".repeat(64) };
  expect(checkScene(theme, "dark")).toBeUndefined();
});
it("explains how to recover when the scene cannot be drawn", () => {
  expect(renderWallpaper(THEMES[0]!, "light")).toEqual({
    line: "Studio couldn’t render this wallpaper. Your theme is unchanged. Try a simpler scene or turn Extended theme off.",
  });
});

describe("the first scene on an existing install", () => {
  afterEach(() => vi.unstubAllGlobals());
  function device() {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      get length() {
        return stored.size;
      },
      key: (index: number) => [...stored.keys()][index] ?? null,
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    return stored;
  }
  it("keeps a new install quiet even if first run finishes on a later launch", () => {
    const stored = device();
    stored.set("other.preference", "on");
    beginSceneNotices();
    expect(stored.get("clawtrate.scene-notice")).toBe("done");
    stored.set("clawtrate.bot", "otto");
    stored.set("clawtrate.seen", "{}");
    beginSceneNotices();
    expect(takeSceneNotice()).toBe(false);
  });
  for (const [key, history] of [
    ["panel", "never opened Appearance"],
    ["theme", "used Appearance"],
  ] as const) {
    it(`shows one notice on an existing install that ${history}`, () => {
      const stored = device();
      stored.set("clawtrate." + key, key === "panel" ? "closed" : "dark");
      beginSceneNotices();
      expect(stored.get("clawtrate.scene-notice")).toBe("waiting");
      beginSceneNotices();
      expect(takeSceneNotice()).toBe(true);
      beginSceneNotices();
      expect(takeSceneNotice()).toBe(false);
    });
  }
  it("leaves one offer for all windows, even after starting without a scene", () => {
    const stored = device();
    stored.set("clawtrate.drafts-per-engine-since", "1");
    beginSceneNotices();
    const plain = {
      ...THEMES[0]!,
      saved: true as const,
      id: "custom-0123456789abcdef",
      name: "Northern lights",
    };
    expect(hasScene(plain)).toBe(false);
    expect(checkScene(plain, "dark")).toBeUndefined();
    expect(hasScene({ ...plain, scene: "cape" })).toBe(true);
    expect(hasScene({ ...plain, designed: true })).toBe(true);
    expect(THEMES.every(hasScene)).toBe(true);
    beginSceneNotices();
    expect(takeSceneNotice()).toBe(true);
    beginSceneNotices();
    expect(takeSceneNotice()).toBe(false);
  });
});

describe("a contrast check kept on the device", () => {
  afterEach(() => vi.unstubAllGlobals());
  const theme = THEMES[0]!;
  const colours = wallpaperColours(theme, "dark");
  const key = sceneKey(theme, "dark", colours);
  function device() {
    let saved: string | null = null;
    vi.stubGlobal("localStorage", {
      getItem: () => saved,
      setItem: (_: string, v: string) => {
        saved = v;
      },
    });
    rememberBound(key, "#ffffff");
    return {
      corrupt: (fn: (text: string) => string) => {
        saved = fn(saved!);
      },
    };
  }
  it("can validate a known scene without drawing or reading pixels again", () => {
    device();
    expect(cachedBound(sceneKey({ ...theme }, "dark", colours))).toBe("#ffffff");
    expect(checkScene({ ...theme }, "dark")).toBeUndefined();
  });
  for (const [field, other] of [
    ["name", sceneKey({ ...theme, name: "Different" }, "dark", colours)],
    ["palette", sceneKey({ ...theme, dark: { ...theme.dark, muted: "#121212" } }, "dark", colours)],
    ["scene", sceneKey({ ...theme, scene: "city" }, "dark", colours)],
    ["mode", sceneKey(theme, "light", colours)],
    ["surface", sceneKey(theme, "dark", ["#111111", ...colours.slice(1)])],
    ["ink", sceneKey(theme, "dark", [...colours, "#aaaaaa"])],
  ] as const)
    it(`checks again after a change to the ${field}`, () => {
      device();
      expect(cachedBound(key)).toBeDefined();
      expect(cachedBound(other)).toBeUndefined();
    });
  it("a damaged bound or a claimed pass is a miss, including a valid-looking colour change", () => {
    const storage = device();
    storage.corrupt((text) => text.replace("#ffffff", "#000000"));
    expect(cachedBound(key)).toBeUndefined();
    expect(checkScene(theme, "dark")).toBe(DRAW_FAILURE);
    storage.corrupt(() => '[{"pass":true}]');
    expect(cachedBound(key)).toBeUndefined();
    storage.corrupt(() => "{");
    expect(cachedBound(key)).toBeUndefined();
  });
});

it("frames every scene for the card and wide header without stretching the sun or changing chat framing", () => {
  const noop = () => {};
  const gradient = () => ({ addColorStop: noop });
  const scale = vi.fn();
  const canvas = { width: 800, height: 160 };
  const ctx = {
    canvas,
    scale,
    fillRect: noop,
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    save: noop,
    restore: noop,
    rotate: noop,
    translate: noop,
    beginPath: noop,
    arc: noop,
    clip: noop,
    lineTo: noop,
    stroke: noop,
    fill: noop,
  } as unknown as CanvasRenderingContext2D;
  vi.stubGlobal(
    "Path2D",
    class {
      rect = noop;
      moveTo = noop;
      lineTo = noop;
      arc = noop;
      closePath = noop;
      quadraticCurveTo = noop;
      bezierCurveTo = noop;
    },
  );
  try {
    for (const scene of SCENES) {
      const spec = landscape({ ...THEMES[0]!, scene }, "dark");
      for (const [view, width, height] of [
        ["card", 100, 60],
        ["header", 800, 160],
        ["chat", 1800, 1200],
      ] as const) {
        Object.assign(canvas, { width, height });
        scale.mockClear();
        drawLandscape(ctx, spec, view);
        expect(scale.mock.calls[0]![0]).toBeCloseTo(height / 200);
        expect(scale.mock.calls[0]![1]).toBeCloseTo(height / 200);
      }
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
