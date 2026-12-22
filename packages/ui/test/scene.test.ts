import { afterEach, describe, expect, it, vi } from "vitest";
import * as drawing from "../src/appearance/draw-art.ts";
import { drawLandscape, landscape } from "../src/appearance/landscape.ts";
import { SCENES } from "../src/appearance/theme-settings.ts";
import { THEMES } from "../src/appearance/themes.ts";
import { cachedBound, rememberBound, sceneKey } from "../src/appearance/scene-cache.ts";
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

it("keeps plain custom palettes plain and gives every gallery theme a scene", () => {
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

describe("a Studio drawing behind two palettes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setup(name: string) {
    const pixels = new Uint8ClampedArray([17, 189, 49, 255, 183, 21, 132, 255]);
    const image = { data: pixels };
    const read = vi.fn(() => image);
    const copy = vi.fn();
    const paint = vi.spyOn(drawing, "drawArt").mockImplementation(() => {});
    const canvases: object[] = [];
    const lost = vi.fn(() => false);
    vi.stubGlobal("localStorage", undefined);
    vi.stubGlobal("document", {
      createElement() {
        const canvas = {};
        const ctx = { getImageData: read, putImageData: copy, isContextLost: lost };
        canvases.push(canvas);
        return Object.assign(canvas, { getContext: () => ctx });
      },
    });
    const art = { top: "#112233", bottom: "#445566", layers: [] };
    return { theme: { ...THEMES[0]!, name, art }, image, lost, paint, read, copy, canvases };
  }

  it("#4081: both palettes check their own worst pixels from one drawing on distinct canvases", () => {
    const { theme, image, paint, read, copy, canvases } = setup("Both sides");
    for (const mode of ["light", "dark"] as const) {
      expect(checkScene(theme, mode)).toBeUndefined();
      expect(renderWallpaper(theme, mode)).toMatchObject({
        ...wallpaperContrast(image.data, mode, wallpaperColours(theme, mode)),
        bound: mode === "dark" ? "#b7bd84" : "#111531",
      });
    }
    expect(paint).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(canvases).toHaveLength(2);
    expect(copy).toHaveBeenCalledWith(image, 0, 0);
  });

  it("#4081: a failed draw, changed artwork or a later check cannot reuse the pixels", async () => {
    const { theme, read, copy, lost } = setup("Changes");
    lost.mockReturnValueOnce(true);
    expect(checkScene(theme, "dark")).toBe(DRAW_FAILURE);
    expect(checkScene(theme, "light")).toBeUndefined();
    theme.art.top = "#334455";
    expect(checkScene(theme, "dark")).toBeUndefined();
    await Promise.resolve();
    expect(checkScene(theme, "light")).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(4);
    expect(copy).not.toHaveBeenCalled();
  });

  it("#4081: drawing one visible palette does not keep its pixels for validation", () => {
    const { theme, read, copy } = setup("On screen");
    expect(renderWallpaper(theme, "dark")).toHaveProperty("canvas");
    expect(checkScene(theme, "light")).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(2);
    expect(copy).not.toHaveBeenCalled();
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

it("a horizontal or vertical line after closing a path starts at that subpath's first point", () => {
  const noop = () => {};
  const lineTo = vi.fn();
  const ctx = {
    canvas: { width: 1200, height: 800 },
    createLinearGradient: () => ({ addColorStop: noop }),
    createPattern: () => ({}),
    createImageData: () => ({ data: new Uint8ClampedArray(4) }),
    putImageData: noop,
    setTransform: noop,
    resetTransform: noop,
    save: noop,
    restore: noop,
    fillRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo,
    stroke: noop,
  } as unknown as CanvasRenderingContext2D;
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ctx }) });
  try {
    drawing.drawArt(ctx, {
      top: "#112233",
      bottom: "#445566",
      layers: ["line #ffffff 100 1 M10 10 L20 20 Z H30 M40 50 L60 70 Z V80"],
    });
    expect(lineTo.mock.calls).toEqual([
      [20, 20],
      [30, 10],
      [60, 70],
      [40, 80],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
