import { interfaceDesign } from "./studio-design.ts";
import { sha256Hex, utf8Bytes, type ClawtrateBridge } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeWallpaper,
  WALLPAPER_LIMIT,
  UNREADABLE,
} from "../src/appearance/designer/picture.ts";
import { createDesignerSession, undoable } from "../src/appearance/designer/session.ts";
import { localThemeReply } from "../src/appearance/designer/theme-chat.ts";
import { storeHost } from "../src/appearance/designer/store-host.ts";
import { chooseArtContrast } from "../src/appearance/art-contrast.ts";
import * as paint from "../src/appearance/paint.ts";
import { createAppearanceStore } from "../src/appearance/store.ts";
import {
  FILE_LIMIT,
  readSavedThemes,
  readThemeFile,
  savedRecord,
  settingsBackup,
  themeFileText,
} from "../src/appearance/theme-file.ts";
import { DEFAULT_LOOK, LOOK } from "../src/appearance/theme-settings.ts";
import { DEFAULT_LAYOUT } from "../src/appearance/layout.ts";
import { THEMES } from "../src/appearance/themes.ts";
import {
  BUNDLE_LIMIT,
  checkPixelsOverTheme,
  exportTheme,
  loadWallpaper,
  previewPhoto,
  previewWallpaper,
  RENDER_ERROR,
  saveWallpaper,
  unpackTheme,
} from "../src/appearance/wallpaper.ts";
import type * as Storage from "../src/appearance/wallpaper-storage.ts";
import {
  getClip,
  getPicture,
  putPicture,
  wallpaperId,
} from "../src/appearance/wallpaper-storage.ts";
import { storedClip } from "../src/appearance/moving-read.ts";
import { PICTURE_MAX_BYTES, VIDEO_MAX_BYTES } from "../src/appearance/moving.ts";

vi.mock("../src/appearance/wallpaper-storage.ts", async (original) => ({
  ...(await original<typeof Storage>()),
  getClip: vi.fn(),
  getPicture: vi.fn(),
  putPicture: vi.fn(),
}));

const builtIn = THEMES.find((t) => t.id === "clawtrate")!;
const photo =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const wallpaper = sha256Hex(utf8Bytes(photo));
const theme = { ...builtIn, id: "custom-1234567890abcdef", wallpaper };
const file = JSON.parse(themeFileText(builtIn, "dark"));
const pixel = (color: number, alpha = 255) => Uint8ClampedArray.of(color, color, color, alpha);

function drawing(pixels = pixel(0)) {
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 1, height: 1, close }));
  const toDataURL = vi.fn().mockReturnValue(photo);
  const context = {
    drawImage: vi.fn(),
    getImageData: () => ({ data: pixels }),
    fillRect: vi.fn(),
  };
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context, toDataURL }) });
  vi.mocked(putPicture).mockResolvedValue(wallpaper);
  vi.mocked(getPicture).mockResolvedValue(photo);
  return { close, toDataURL, context };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("wallpaper drawings", () => {
  it("#4028: asynchronous wallpaper checks preserve photo and clip IDs even without Web Crypto", async () => {
    const bytes = Uint8Array.of(0, 255, 17, 2, 198);
    const clip = new Blob([bytes]);
    const id = sha256Hex(bytes);
    const digest = vi.spyOn(crypto.subtle, "digest");
    await expect(wallpaperId(photo)).resolves.toBe(wallpaper);
    await expect(wallpaperId(clip)).resolves.toBe(id);
    expect(digest).toHaveBeenCalledTimes(2);
    vi.stubGlobal("crypto", undefined);
    await expect(wallpaperId(photo)).resolves.toBe(wallpaper);
    await expect(wallpaperId(clip)).resolves.toBe(id);
  });

  it("#4028: large clips stay off the page thread and still open if a worker cannot start", async () => {
    const clip = new Blob(["GIF89a123456"]);
    vi.spyOn(clip, "size", "get").mockReturnValue(PICTURE_MAX_BYTES);
    const id = sha256Hex(utf8Bytes("GIF89a123456"));
    const read = vi.spyOn(clip, "arrayBuffer");
    const stop = vi.fn();
    const sent = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        terminate = stop;
        onmessage?: (event: { data: { ok: boolean; doc: string } }) => void;
        postMessage(blob: Blob) {
          sent(blob);
          this.onmessage?.({ data: { ok: true, doc: id } });
        }
      },
    );
    await expect(wallpaperId(clip)).resolves.toBe(id);
    expect(sent).toHaveBeenCalledWith(expect.any(Blob));
    expect(stop).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    vi.stubGlobal(
      "Worker",
      class {
        constructor() {
          throw new Error("Unavailable");
        }
      },
    );
    await expect(wallpaperId(clip)).resolves.toBe(id);
    expect(read).toHaveBeenCalledOnce();
  });

  it("#4028: only the original saved clip plays and oversized clips are never read whole", async () => {
    const clip = new Blob(["GIF89a123456"]);
    const id = sha256Hex(new Uint8Array(await clip.arrayBuffer()));
    vi.mocked(getClip)
      .mockResolvedValueOnce(clip)
      .mockResolvedValueOnce(new Blob([clip, "x"]));
    expect(await (await storedClip(id)).text()).toBe("GIF89a123456");
    await expect(storedClip(id)).rejects.toThrow(RENDER_ERROR);
    for (const [start, limit] of [
      ["GIF89a123456", PICTURE_MAX_BYTES],
      ["0000ftyp1234", VIDEO_MAX_BYTES],
    ] as const) {
      const large = new Blob([start]);
      vi.spyOn(large, "size", "get").mockReturnValue(limit + 1);
      const read = vi.spyOn(large, "arrayBuffer");
      vi.mocked(getClip).mockResolvedValueOnce(large);
      await expect(storedClip(id)).rejects.toThrow(RENDER_ERROR);
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("#4028: a wallpaper that left stops its worker without retrying the clip on the page", async () => {
    const clip = new Blob(["GIF89a123456"]);
    vi.spyOn(clip, "size", "get").mockReturnValue(PICTURE_MAX_BYTES);
    const read = vi.spyOn(clip, "arrayBuffer");
    const stop = vi.fn();
    let current = true;
    vi.stubGlobal(
      "Worker",
      class {
        terminate = stop;
        postMessage() {
          current = false;
          throw new Error("The worker failed as the theme changed");
        }
      },
    );
    vi.mocked(getClip).mockResolvedValueOnce(clip);
    const id = sha256Hex(utf8Bytes("GIF89a123456"));
    await expect(storedClip(id, () => current)).rejects.toThrow();
    expect(stop).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
  });

  it("draws a bounded local PNG or a flattened JPEG from the decoded pixels", () => {
    const { toDataURL, context } = drawing();
    const bitmap = { width: 4400, height: 2200 } as ImageBitmap;
    expect(encodeWallpaper(bitmap)).toBe(photo);
    expect(context.drawImage.mock.calls[0]!.slice(1)).toEqual([0, 0, 2200, 1100]);
    const jpg = "data:image/jpeg;base64,AAAA";
    const large = photo + "a".repeat(WALLPAPER_LIMIT);
    toDataURL
      .mockReturnValueOnce(large)
      .mockReturnValueOnce(large)
      .mockReturnValueOnce(large)
      .mockReturnValueOnce(jpg);
    expect(encodeWallpaper(bitmap)).toBe(jpg);
    expect(context.fillRect).toHaveBeenLastCalledWith(0, 0, 1760, 880);
    expect(toDataURL).toHaveBeenLastCalledWith("image/jpeg", 0.91);
    toDataURL.mockReturnValue(large);
    expect(() => encodeWallpaper(bitmap)).toThrow("Choose a smaller photo.");
  });
  it("stops at the first step that works for both appearances", () => {
    const check = vi.fn().mockReturnValueOnce("dark").mockReturnValueOnce("light");
    expect(chooseArtContrast(check)).toBe("opaque");
    expect(check.mock.calls).toEqual([["original"], ["quiet"], ["opaque"]]);
    check.mockClear().mockReturnValueOnce("light");
    expect(chooseArtContrast(check)).toBe("quiet");
    expect(check.mock.calls).toEqual([["original"], ["quiet"]]);
  });
  it("keeps the original strength until even one bright highlight needs quiet", () => {
    const pixels = new Uint8ClampedArray(256 * 256 * 4);
    for (let i = 0; i < pixels.length; i += 4) pixels.set([34, 68, 102, 255], i);
    pixels.set(pixel(255, 0), pixels.length - 4);
    expect(checkPixelsOverTheme(theme, pixels)).toBe("original");
    pixels.set(pixel(212), pixels.length - 4);
    expect(checkPixelsOverTheme(theme, pixels)).toBe("quiet");
    pixels.set(pixel(240), pixels.length - 4);
    for (const gallery of THEMES)
      expect(checkPixelsOverTheme(gallery, pixels), gallery.name).toBe("quiet");
  });
  it("reads each channel once across both appearances, both surfaces and all three attempts", () => {
    const original = paint.themeTokens;
    vi.spyOn(paint, "themeTokens").mockImplementation((...args) => {
      const tokens = original(...args);
      if (args[1] === "dark") tokens["--text-faint"] = "#898989";
      return tokens;
    });
    const reads = [0, 0, 0, 0];
    const pixels = new Proxy(pixel(255), {
      get(target, key) {
        if (typeof key === "string" && key !== "length") reads[Number(key)]!++;
        return Reflect.get(target, key, target);
      },
    });
    expect(checkPixelsOverTheme(theme, pixels)).toBe("opaque");
    expect(reads).toEqual([1, 1, 1, 1]);
  });
  it("refuses white before writing if even opaque surfaces leave text unreadable", async () => {
    drawing(pixel(255));
    const original = paint.themeTokens;
    vi.spyOn(paint, "themeTokens").mockImplementation((...args) => {
      const tokens = original(...args);
      if (args[1] === "dark") tokens["--text-faint"] = tokens["--bg-bubble"]!;
      return tokens;
    });
    await expect(saveWallpaper(photo, theme)).rejects.toThrow(
      "The dark theme still has unreadable text after contrast adjustment. Your theme is unchanged.",
    );
    expect(putPicture).not.toHaveBeenCalled();
  });
  it("respects the theme's own quiet depth and checks the light surface over black", () => {
    const look = {
      font: "sans",
      density: "regular",
      shape: "round",
      composer: "bar",
      rail: "tile",
      finish: "glass",
      depth: "vivid",
    } as const;
    expect(checkPixelsOverTheme({ ...theme, look }, pixel(0))).toBe("quiet");
    expect(checkPixelsOverTheme({ ...theme, look: { ...look, depth: "quiet" } }, pixel(255))).toBe(
      "original",
    );
  });
  it("checks every wallpaper preview, framed or not, against the same pixels as the saved look in one scan", async () => {
    const pixels = pixel(255);
    const { context } = drawing(pixels);
    const reads = vi.spyOn(context, "getImageData");
    const preview = await previewWallpaper(wallpaper, theme);
    for (const depth of LOOK.depth) {
      for (const finish of LOOK.finish) {
        const look = { ...DEFAULT_LOOK, depth, finish };
        expect(preview.contrast(look, null)).toBe(checkPixelsOverTheme({ ...theme, look }, pixels));
        expect(preview.contrast(look, "sides")).toBe(
          checkPixelsOverTheme({ ...theme, look, layout: DEFAULT_LAYOUT }, pixels),
        );
        for (const framing of ["sides", "full"] as const)
          expect(preview.contrast(look, framing)).toBe(
            checkPixelsOverTheme(
              {
                ...theme,
                look,
                layout: {
                  ...DEFAULT_LAYOUT,
                  frame: framing === "full" ? "full" : "wings",
                  effect: "snow",
                },
              },
              pixels,
            ),
          );
        expect(preview.contrast(look, "full")).toBe(
          checkPixelsOverTheme(
            { ...theme, look, layout: { ...DEFAULT_LAYOUT, frame: "full" } },
            pixels,
          ),
        );
      }
    }
    expect(reads).toHaveBeenCalledTimes(1);
    expect(getPicture).toHaveBeenCalledTimes(1);
  });
  it("keeps the adjustment with the local picture and rechecks an import", async () => {
    drawing(pixel(255));
    const adjusted = { ...theme, wallpaperContrast: "quiet" as const };
    const record = savedRecord(adjusted);
    expect(record.wallpaperContrast).toBe("quiet");
    const stripped = savedRecord({ ...builtIn, id: theme.id });
    expect(
      readSavedThemes(JSON.stringify([stripped]), settingsBackup([adjusted]))[0]?.wallpaperContrast,
    ).toBe("quiet");
    const invalid = { ...record, wallpaperContrast: "unrecognized" };
    expect(readSavedThemes(JSON.stringify([invalid]))[0]).not.toHaveProperty("wallpaperContrast");
    expect(() => savedRecord({ ...theme, wallpaperContrast: "unrecognized" as never })).toThrow(
      "Invalid wallpaper contrast",
    );
    const shared = await exportTheme(adjusted, "light");
    expect(JSON.parse(shared)).not.toHaveProperty("wallpaperContrast");
    const imported = await unpackTheme(
      JSON.stringify({ ...JSON.parse(shared), wallpaper, wallpaperContrast: "original" }),
    );
    expect(imported.picture).toEqual({ wallpaper, wallpaperContrast: "quiet" });
    expect(readThemeFile(imported.text)).not.toHaveProperty("wallpaperContrast");
  });
  it("uses only a checked digest in saved settings, including after an older color-only rewrite", () => {
    const record = savedRecord(theme);
    expect(record.wallpaper).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(record)).not.toContain("data:image");
    const stripped = savedRecord({ ...builtIn, id: theme.id });
    expect(readSavedThemes(JSON.stringify([stripped]), settingsBackup([theme]))[0]?.wallpaper).toBe(
      wallpaper,
    );
    for (const invalid of [
      photo,
      "https://invalid.example/image",
      "a".repeat(63),
      "F".repeat(64),
    ]) {
      expect(() => savedRecord({ ...theme, wallpaper: invalid })).toThrow("Invalid wallpaper id");
      expect(
        readSavedThemes(JSON.stringify([{ ...record, wallpaper: invalid }]))[0],
      ).not.toHaveProperty("wallpaper");
    }
    expect(readThemeFile(JSON.stringify({ ...file, wallpaper }))).not.toHaveProperty("wallpaper");
  });
  it("#3528: a bundle with a photo and light or weather imports the picture without it", async () => {
    drawing();
    const ocean = THEMES.find((t) => t.id === "ocean")!;
    const copy = {
      ...ocean,
      id: "custom-0123456789abcdef",
      name: "Ocean copy",
      saved: true as const,
      scene: "alpine" as const,
      alive: { dark: { effect: "snow", aura: "none" } } as const,
    };
    const text = JSON.stringify({ ...JSON.parse(themeFileText(copy, "dark")), photo });
    const bundle = await unpackTheme(text);
    expect(bundle.picture).toEqual({ wallpaper, wallpaperContrast: "original" });
    const storage = new Map<string, string>([["extended", "on"]]);
    const store = createAppearanceStore({
      read: (key) => storage.get(key) ?? null,
      write: (key, value) => void (value === null ? storage.delete(key) : storage.set(key, value)),
      search: () => "",
      systemLight: () => false,
      onSystemChange: () => () => {},
      root: () => null,
    });
    expect(store.importTheme(bundle.text, bundle.picture)).toMatchObject({
      ok: true,
      line: "Imported Ocean copy.",
    });
    expect(store.get().saved[0]).toMatchObject({ scene: "alpine", wallpaper });
    expect(store.get().saved[0]).not.toHaveProperty("alive");
    // A theme with a picture never has it, so its own bundle never carries it.
    expect(JSON.parse(await exportTheme(store.get().saved[0]!, "dark"))).not.toHaveProperty(
      "alive",
    );
  });
  it("exports the picture without a local id, then decodes and redraws an import before storage", async () => {
    const { close } = drawing();
    expect(await exportTheme(builtIn, "dark")).toBe(themeFileText(builtIn, "dark"));
    expect(getPicture).not.toHaveBeenCalled();
    const shared = await exportTheme(theme, "light");
    expect(JSON.parse(shared)).toMatchObject({ photo, version: 1, appearance: "light" });
    expect(shared).not.toContain(wallpaper);
    const bundle = await unpackTheme(shared);
    expect(bundle.picture).toEqual({ wallpaper, wallpaperContrast: "original" });
    expect(bundle.text).not.toContain("data:image");
    expect(putPicture).toHaveBeenCalledWith(photo);
    expect(close).toHaveBeenCalledTimes(3);
  });
  it("rejects an invalid bundle or oversized frame before decoding or writing", async () => {
    drawing();
    const oversized = Buffer.from(photo.split(",")[1]!, "base64");
    oversized.writeUInt32BE(2401, 16);
    oversized.writeUInt32BE(2400, 20);
    for (const value of [
      "https://invalid.example",
      null,
      "data:image/svg+xml;base64,AAAA",
      photo + "?",
      photo + "a".repeat(WALLPAPER_LIMIT),
      "data:image/png;base64," + oversized.toString("base64"),
    ]) {
      await expect(unpackTheme(JSON.stringify({ ...file, photo: value }))).rejects.toThrow(
        UNREADABLE,
      );
    }
    await expect(unpackTheme(JSON.stringify({ ...file, photo, art: {} }))).rejects.toThrow(
      "isn't a Clawtrate theme",
    );
    expect(createImageBitmap).not.toHaveBeenCalled();
    expect(putPicture).not.toHaveBeenCalled();
  });
  it("measures bytes and raises the 256 KB limit to 1.2 MB only with a picture", async () => {
    drawing();
    const padded = (value: string, n: number) => value.padEnd(n, " ");
    const colors = JSON.stringify(file),
      bundle = JSON.stringify({ ...file, photo });
    await expect(unpackTheme(padded(colors, FILE_LIMIT))).resolves.toHaveProperty("text");
    await expect(unpackTheme(padded(colors, FILE_LIMIT + 1))).rejects.toThrow("256 KB");
    await expect(unpackTheme(padded(bundle, BUNDLE_LIMIT))).resolves.toHaveProperty(
      "picture.wallpaper",
      wallpaper,
    );
    await expect(unpackTheme(padded(bundle, BUNDLE_LIMIT - 1) + "é")).rejects.toThrow("1.2 MB");
    expect(putPicture).toHaveBeenCalledTimes(1);
  });
  it("never displays or exports missing or changed pictures", async () => {
    vi.mocked(getPicture)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(photo + "abcd");
    await expect(loadWallpaper(wallpaper, theme)).rejects.toThrow(RENDER_ERROR);
    await expect(exportTheme(theme, "dark")).rejects.toThrow(
      "Studio couldn't render this wallpaper. Your theme is unchanged. Try another picture.",
    );
  });
});

describe("local application", () => {
  function device(blocked = false, storage = new Map<string, string>()) {
    const store = createAppearanceStore({
      read: (key) => storage.get(key) ?? null,
      write(key, value) {
        if (!blocked) {
          if (value === null) storage.delete(key);
          else storage.set(key, value);
        }
      },
      search: () => "",
      systemLight: () => false,
      onSystemChange: () => () => {},
      root: () => null,
    });
    return { store, host: storeHost(store), storage };
  }
  async function sharedWallpaper() {
    drawing();
    const { store, host, storage } = device();
    store.chooseExtended(false);
    const session = createDesignerSession({ invoke: vi.fn() });
    const installed = await host.wallpaper!(photo, () => true);
    if (!installed || "refused" in installed) throw Error("Missing wallpaper");
    session.installed(installed);
    const open = () => device(false, storage).store;
    const other = open();
    expect(other.shownTheme().wallpaper).toBe(wallpaper);
    expect(other.get().extended).toBe(true);
    expect(undoable(session.get())).toHaveLength(1);
    return { store, session, other, open, storage };
  }

  for (const entry of ["Studio", "chat", "Studio after switching Extended off and on"]) {
    it(`expires wallpaper Undo in ${entry} after another window chooses Ocean`, async () => {
      const { store, session, other, open, storage } = await sharedWallpaper();
      other.chooseTheme("ocean");
      store.themeRevision();
      expect(store.shownTheme().id).toBe("ocean");
      if (entry === "Studio after switching Extended off and on") {
        for (const on of [false, true]) {
          other.chooseExtended(on);
          store.themeRevision();
          expect(store.get().extended).toBe(on);
        }
      }
      const before = new Map(storage);
      const reply = entry === "chat" ? localThemeReply("undo", store, session) : session.undo();
      other.themeRevision();
      for (const window of [store, other, open()]) {
        expect(window.get()).toMatchObject({ dark: "ocean", light: "ocean", extended: true });
        expect(window.get().saved.map((item) => item.wallpaper)).toEqual([wallpaper]);
      }
      expect(storage).toEqual(before);
      expect(undoable(session.get())).toEqual([]);
      if (entry === "chat") expect(reply).toEqual({ reply: "There's nothing to undo." });
    });
  }

  it("checks for an undelivered wallpaper switch before Undo and never revives the old Undo", async () => {
    const { store, session, other, open } = await sharedWallpaper();
    other.chooseExtended(false);
    session.undo();
    expect(open().shownTheme().wallpaper).toBe(wallpaper);
    other.chooseExtended(true);
    store.themeRevision();
    expect(undoable(session.get())).toEqual([]);
    expect(open().get().extended).toBe(true);
  });

  it("keeps wallpaper Undo when another window only changes the sidebar pictures", async () => {
    const { store, session, other, open } = await sharedWallpaper();
    other.chooseSidebarPictures("small");
    store.themeRevision();
    session.undo();
    expect(open().get()).toMatchObject({ extended: false, sidebarPictures: "small", saved: [] });
  });

  it("setting a local wallpaper enables Extended in the same save and Undo restores Colors only", async () => {
    drawing();
    for (const blocked of [false, true]) {
      const { store, host, storage } = device(blocked);
      store.chooseExtended(false);
      const kept = await host.wallpaper!(photo, () => true);
      if (!kept || "refused" in kept) throw Error("Missing wallpaper");
      expect(store.get().extended).toBe(true);
      expect(store.shownTheme().wallpaper).toBe(wallpaper);
      expect(store.picks()).toEqual([]);
      kept.undo();
      expect(store.get().extended).toBe(false);
      expect(store.shownTheme()).toBe(builtIn);
      expect(store.get().saved).toEqual([]);
      if (!blocked) expect(storage.get("extended")).toBe("off");
    }
  });
  it("reversing a wallpaper Undo in chat also restores the switch and keeps later mode picks", async () => {
    drawing();
    const { store, host } = device();
    store.chooseExtended(false);
    const session = createDesignerSession({ invoke: vi.fn() });
    const installed = await host.wallpaper!(photo, () => true);
    if (!installed || "refused" in installed) throw Error("Missing wallpaper");
    session.installed(installed);
    const undone = localThemeReply("undo", store, session)!;
    expect(store.get().extended).toBe(false);
    store.chooseMode("light");
    undone.undo!.run();
    expect(store.shownTheme().wallpaper).toBe(wallpaper);
    expect(store.get()).toMatchObject({ mode: "light", extended: true });
    store.undoPick();
    expect(store.get()).toMatchObject({ mode: "dark", extended: true });
  });
  it("a cancelled local wallpaper leaves Extended off and the current theme untouched", async () => {
    drawing();
    const { store, host } = device();
    store.chooseExtended(false);
    const before = store.get();
    await host.wallpaper!(photo, () => false);
    expect(store.get()).toBe(before);
  });
  it("copies the palette and gives each local save a name and Undo, including session-only saves", async () => {
    drawing();
    for (const blocked of [false, true]) {
      const { store, host, storage } = device(blocked);
      const first = await host.wallpaper!(photo, () => true);
      expect(first).toMatchObject({ name: "My wallpaper", session: blocked });
      expect(store.shownTheme()).toMatchObject({
        wallpaper,
        light: builtIn.light,
        dark: builtIn.dark,
        layout: { frame: "full" },
      });
      expect(JSON.stringify([...storage])).not.toContain("data:image");
      const second = await host.wallpaper!(photo, () => true);
      expect(second).toMatchObject({ name: "My wallpaper 2" });
      if (!first || !second || "refused" in first || "refused" in second)
        throw Error("Missing wallpaper");
      second.undo();
      expect(store.shownTheme().name).toBe("My wallpaper");
      first.undo();
      expect(store.shownTheme().id).toBe(builtIn.id);
    }
  });
  it("keeps the chosen picture when adjusting the interface and restores its earlier contrast on Undo", async () => {
    drawing(pixel(255));
    const { store, host } = device();
    await host.wallpaper!(photo, () => true);
    const before = store.shownTheme();
    expect(before.wallpaperContrast).toBe("quiet");
    const look = { ...DEFAULT_LOOK, finish: "solid", depth: "vivid" } as const;
    const result = store.adjustTheme(look, store.themeRevision(), "original");
    expect(result).toMatchObject({ kept: true });
    expect(store.shownTheme()).toMatchObject({ wallpaper, look, wallpaperContrast: "original" });
    expect(store.undoPick()).toBe(true);
    expect(store.shownTheme()).toEqual(before);
  });
  it("saves a refinement's new adjustment and puts the earlier one back on Undo", async () => {
    drawing(pixel(255));
    const { store, host } = device();
    await host.wallpaper!(photo, () => true);
    expect(store.shownTheme().wallpaperContrast).toBe("quiet");
    const earlier = store.shownTheme();
    const check = vi.spyOn(host, "checkRefinement").mockResolvedValue("opaque");
    const session = createDesignerSession({
      invoke: vi.fn().mockResolvedValue({ answer: { ...host.current(), ...interfaceDesign } }),
    });
    session.type("cooler accents");
    const result = await session.ask(host, {
      subscription: "claude",
      model: "sonnet",
      recipient: "Claude Code",
    });
    expect(check).toHaveBeenCalledOnce();
    expect(store.shownTheme().wallpaperContrast).toBe("opaque");
    if (!("kept" in result)) throw Error("Missing refinement");
    result.kept.undo();
    expect(store.shownTheme()).toEqual(earlier);
  });
  it("leaves a cancelled draft and a later selection alone even after the picture is stored", async () => {
    drawing();
    const { store, host } = device();
    expect(await host.wallpaper!(photo, () => false)).toBeUndefined();
    const job = host.wallpaper!(photo, () => true);
    store.chooseTheme("ocean");
    expect(await job).toEqual({ refused: "The selection changed. I kept your latest theme." });
    expect(store.shownTheme().id).toBe("ocean");
    expect(store.get().saved).toEqual([]);
  });
  it("refines without sending the local picture and leaves the theme intact if checking the wallpaper fails or stops", async () => {
    drawing();
    const { store, host } = device();
    const invoke = vi
      .fn()
      .mockImplementation(async () => ({ answer: { ...host.current(), ...interfaceDesign } }));
    const session = createDesignerSession({ invoke: invoke as ClawtrateBridge["invoke"] });
    const choice = { subscription: "claude", model: "sonnet", recipient: "Claude Code" };
    session.type("cooler accents");
    session.attach([{ preview: "thumbnail", wire: "preview", wallpaper: photo }]);
    const installed = await host.wallpaper!(photo, () => true);
    if (!installed || "refused" in installed) throw Error("Missing wallpaper");
    session.installed(installed);
    expect(session.get()).toMatchObject({ question: "cooler accents", references: [] });
    const before = store.shownTheme();
    vi.mocked(getPicture).mockResolvedValueOnce(undefined);
    await expect(session.ask(host, choice)).resolves.toEqual({ failure: RENDER_ERROR });
    const [command] = invoke.mock.calls[0]!;
    expect(command).not.toHaveProperty("images");
    expect(JSON.parse(command.prompt.split("\n").at(-1))).toMatchObject(host.current());
    expect(command.prompt).not.toContain(wallpaper);
    expect(command.prompt).not.toContain(photo);
    expect(store.shownTheme()).toBe(before);
    vi.mocked(getPicture).mockImplementationOnce(async () => {
      session.stop();
      return photo;
    });
    await expect(session.ask(host, choice)).resolves.toEqual({ stopped: true });
    expect(store.shownTheme()).toBe(before);
    expect(session.get()).toMatchObject({ question: "cooler accents", turns: [] });
    await expect(session.ask(host, choice)).resolves.toHaveProperty("kept");
    expect(store.shownTheme().wallpaper).toBe(wallpaper);
    expect(session.get().turns.at(-1)).toMatchObject({
      contrastChecked: true,
      wallpaperKept: true,
    });
    expect(JSON.stringify(session.get().turns)).not.toContain(wallpaper);
  });
});

it("checks local photos before previewing them, with a small gallery copy and the full artwork in Studio", async () => {
  const { close, context } = drawing();
  vi.mocked(createImageBitmap).mockResolvedValue({
    width: 1800,
    height: 900,
    close,
  } as unknown as ImageBitmap);
  await expect(previewPhoto(wallpaper, true)).resolves.toBe(photo);
  expect(context.drawImage.mock.calls[0]!.slice(1)).toEqual([0, 0, 256, 128]);
  await expect(previewPhoto(wallpaper, false)).resolves.toBe(photo);
  expect(context.drawImage).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(2);
  vi.mocked(createImageBitmap).mockResolvedValue({
    width: 2201,
    height: 1,
    close,
  } as unknown as ImageBitmap);
  await expect(previewPhoto(wallpaper, false)).rejects.toThrow(UNREADABLE);
  vi.mocked(getPicture).mockResolvedValue("bad");
  await expect(previewPhoto(wallpaper, true)).rejects.toThrow(RENDER_ERROR);
  await expect(previewPhoto(await wallpaperId("bad"), false)).rejects.toThrow(UNREADABLE);
});
