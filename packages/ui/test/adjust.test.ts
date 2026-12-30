import { afterEach, expect, it, vi } from "vitest";
import type { ClawtrateBridge } from "@clawtrate/core";
import { canKeepLook, changedLook, exportWallpaper } from "../src/appearance/adjust.ts";
import { landscape } from "../src/appearance/landscape.ts";
import { savedThemesText } from "../src/appearance/theme-file.ts";
import { DEFAULT_LOOK, LOOK } from "../src/appearance/theme-settings.ts";
import { THEMES } from "../src/appearance/themes.ts";
import { wallpaperContrast } from "../src/appearance/scene.ts";

afterEach(() => vi.unstubAllGlobals());

it("offers Apply when a storage write fails or silently disappears and clears the probe", () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key),
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, value);
    }),
    removeItem: (key: string) => data.delete(key),
  };
  vi.stubGlobal("localStorage", storage);
  expect(canKeepLook()).toBe(true);
  expect(data.size).toBe(0);
  storage.setItem.mockImplementationOnce(() => {});
  expect(canKeepLook()).toBe(false);
  storage.setItem.mockImplementationOnce(() => {
    throw new Error("full");
  });
  expect(canKeepLook()).toBe(false);
});

it("counts any changed Interface choice, and only a change, as a draft", () => {
  for (const [field, values] of Object.entries(LOOK)) {
    for (const value of values) {
      expect(changedLook(DEFAULT_LOOK, { ...DEFAULT_LOOK, [field]: value })).toBe(
        DEFAULT_LOOK[field as keyof typeof LOOK] !== value,
      );
    }
  }
});

it("adjusted gallery copies keep the original drawing in both modes until their colours change", () => {
  for (const theme of THEMES) {
    for (const mode of ["light", "dark"] as const) {
      const original = landscape(theme, mode);
      const copy = {
        ...theme,
        id: "copy",
        saved: true as const,
        look: DEFAULT_LOOK,
        scene: original.scene,
      };
      expect(landscape(copy, mode)).toEqual(original);
      expect(
        landscape({ ...copy, [mode]: { ...copy[mode], accent: "#012345" } }, mode),
      ).not.toEqual(original);
    }
  }
});

it("undoing the first look leaves unfamiliar settings from other versions intact", () => {
  const theme = { ...THEMES[0]!, id: "copy", saved: true as const };
  const previous = JSON.stringify([
    { ...theme, look: { ...DEFAULT_LOOK, size: "small" }, extra: 42 },
  ]);
  const written = JSON.parse(savedThemesText([theme], previous)!);
  expect(written[0].look).toEqual({ size: "small" });
  expect(written[0].extra).toBe(42);
});

it("checks depth and tinted paper against the measured artwork before using translucent surfaces", () => {
  const pixels = new Uint8ClampedArray([255, 255, 255, 255]);
  const colours = [
    "#000000",
    "#000000",
    "#000000",
    "#777777",
    "#ffffff",
    "#ffffff",
    "#ffffff",
  ] as const;
  const check = (change: Partial<typeof DEFAULT_LOOK>) =>
    wallpaperContrast(pixels, "dark", colours, { ...DEFAULT_LOOK, ...change });
  expect(check({ depth: "quiet" }).solid).toBe(false);
  expect(check({ depth: "vivid" })).toMatchObject({ solid: false, step: "quiet" });
  expect(check({ depth: "quiet", finish: "paper" }).solid).toBe(true);
  expect(check({ depth: "quiet", finish: "solid" }).solid).toBe(true);
});

const canvas = (toBlob: HTMLCanvasElement["toBlob"]) => ({ toBlob }) as HTMLCanvasElement;
const png = canvas((done, type) => {
  expect(type).toBe("image/png");
  done(new Blob([new Uint8Array([11, 12, 13])]));
});
const save = vi.fn<NonNullable<ClawtrateBridge["save"]>>();
const bridge = { save } as unknown as ClawtrateBridge;

it("exports a wallpaper under its own name with no path and treats closing Save as cancellation", async () => {
  save.mockResolvedValue({ status: "cancelled" });
  expect(await exportWallpaper(bridge, "/星 É-5", png)).toBeUndefined();
  expect(save).toHaveBeenCalledWith({
    name: "星 É-5.png",
    data: new Uint8Array([11, 12, 13]).buffer,
  });
  expect(await exportWallpaper(bridge, "../", png)).toBeUndefined();
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Clawtrate.png" }));
});

it("reports missing artwork separately from an empty PNG or a host refusing to save", async () => {
  save.mockResolvedValue({ status: "failed", target: "absent", message: "denied" });
  expect(await exportWallpaper(bridge, "Sky", undefined)).toBe("Couldn’t render this image.");
  expect(
    await exportWallpaper(
      bridge,
      "Sky",
      canvas((done) => done(null)),
    ),
  ).toBe("Couldn’t export the image.");
  expect(await exportWallpaper(bridge, "Sky", png)).toBe("Couldn’t export the image.");
});
