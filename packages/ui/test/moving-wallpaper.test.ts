// A person's own moving wallpaper (#3353): what kind a file is from its bytes, the limits and the
// line for each refusal, the frames a loop is checked on and its still frame, when motion is
// allowed, the record that keeps it, and the file an export writes. Every byte here is made up.
import {
  checkReferenceCount,
  posterBlob,
  unsupportedWith,
} from "../src/appearance/designer/moving-reference.ts";
import { LIMIT_LINE } from "../src/appearance/designer/picture.ts";
import type { MovingRead } from "../src/appearance/moving-read.ts";
import { describe, expect, it } from "vitest";
import { ART_CONTRAST } from "../src/appearance/art-contrast.ts";
import { DEFAULT_LAYOUT, pictureUrl } from "../src/appearance/layout.ts";
import {
  MOVING_LINES,
  movingKindOf,
  movingType,
  pictureRefusal,
  posterIndex,
  sampleTimes,
  videoRefusal,
} from "../src/appearance/moving.ts";
import { motionAllowed, thermalHolds } from "../src/appearance/moving-play.ts";
import { thermalStateOf } from "@clawtrate/core";
import { readFileSync } from "node:fs";
import { checkKey } from "../src/appearance/moving-read.ts";
import { themeFileText } from "../src/appearance/theme-file.ts";
import { themeSettings } from "../src/appearance/theme-settings.ts";
import { THEMES } from "../src/appearance/themes.ts";
import { checkPixelsOverTheme } from "../src/appearance/wallpaper.ts";

const bytes = (...parts: Array<string | number[]>) =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string" ? [...part].map((char) => char.charCodeAt(0)) : part,
    ),
  );
const pad = (head: Uint8Array) => Uint8Array.from([...head, ...new Array(16).fill(0)]);
const ID = "a".repeat(64);
const CLIP = "b".repeat(64);

describe("#3353: what a moving wallpaper's file is", () => {
  it("#3353: reads a video, a GIF or a WebP from its first bytes, and nothing else", () => {
    const webm = pad(bytes([0x1a, 0x45, 0xdf, 0xa3]));
    const mp4 = pad(bytes([0, 0, 0, 24], "ftypisom"));
    expect(movingKindOf(webm)).toBe("video");
    expect(movingType("video", webm)).toBe("video/webm");
    expect(movingKindOf(mp4)).toBe("video");
    expect(movingType("video", mp4)).toBe("video/mp4");
    expect(movingKindOf(pad(bytes("GIF89a")))).toBe("gif");
    expect(movingKindOf(pad(bytes("GIF87a")))).toBe("gif");
    expect(movingKindOf(pad(bytes("RIFF", [0, 0, 0, 0], "WEBP")))).toBe("webp");
    // A PNG, a JPEG and a short or unknown file stay what the still path reads.
    expect(movingKindOf(pad(bytes([0x89], "PNG")))).toBeNull();
    expect(movingKindOf(pad(bytes([0xff, 0xd8, 0xff])))).toBeNull();
    expect(movingKindOf(bytes("GIF89a"))).toBeNull();
    expect(movingKindOf(pad(bytes("RIFF", [0, 0, 0, 0], "WAVE")))).toBeNull();
  });
});

describe("#3353: a moving wallpaper's limits", () => {
  const video = { bytes: 1_000_000, seconds: 6, width: 1920, height: 1080 };
  it("#3353: refuses a video by its size, then its length, then its frame, each with its line", () => {
    expect(videoRefusal(video)).toBeNull();
    expect(videoRefusal({ ...video, width: 1080, height: 1920 })).toBeNull();
    expect(videoRefusal({ ...video, bytes: 24 * 1024 * 1024 + 1 })).toBe(
      "This video is larger than 24 MB. Try another video.",
    );
    expect(videoRefusal({ ...video, seconds: 20.01 })).toBe(
      "This video is longer than 20 seconds. Try another video.",
    );
    expect(videoRefusal({ ...video, seconds: Number.POSITIVE_INFINITY })).toBe(
      MOVING_LINES.videoLong,
    );
    expect(videoRefusal({ ...video, seconds: 1.99 })).toBe(
      "This video is shorter than 2 seconds. Try another video.",
    );
    expect(videoRefusal({ ...video, seconds: Number.NaN })).toBe(MOVING_LINES.videoLong);
    expect(videoRefusal({ ...video, width: 2560, height: 1440 })).toBe(
      "This video is larger than 1080p. Try another video.",
    );
    expect(videoRefusal({ ...video, width: 1440, height: 1440 })).toBe(MOVING_LINES.videoFrame);
    // Its size wins over everything else.
    expect(videoRefusal({ bytes: 30 * 1024 * 1024, seconds: 1, width: 4000, height: 3000 })).toBe(
      MOVING_LINES.videoLarge,
    );
  });

  it("#3353: refuses an animated picture by its size, then its frames", () => {
    expect(pictureRefusal({ bytes: 100_000, frames: 300 })).toBeNull();
    expect(pictureRefusal({ bytes: 100_000, frames: 301 })).toBe(
      "This picture has more than 300 frames. Try another picture.",
    );
    expect(pictureRefusal({ bytes: 8 * 1024 * 1024 + 1, frames: 2 })).toBe(
      "This picture is larger than 8 MB. Try another picture.",
    );
  });
});

describe("#3353: the frames a loop is checked on", () => {
  it("#3353: samples evenly across the loop, and its still frame is the median brightness", () => {
    expect(sampleTimes(6, 3)).toEqual([1, 3, 5]);
    expect(sampleTimes(12, 12).map((time) => time - 0.5)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ]);
    expect(posterIndex([10, 200, 90, 40, 250])).toBe(2);
    expect(posterIndex([5, 1])).toBe(1);
    expect(posterIndex([])).toBe(0);
  });

  it("#3353: judges the loop on its worst frame: checked together, as strong as its strongest frame needs", () => {
    const theme = { ...THEMES[0]!, id: "custom-1234567890abcdef" };
    const frame = (value: number) => Uint8ClampedArray.of(value, value, value, 255);
    const both = (a: number, b: number) => Uint8ClampedArray.of(...frame(a), ...frame(b));
    const stronger = (a: string, b: string) =>
      ART_CONTRAST[Math.max(ART_CONTRAST.indexOf(a as never), ART_CONTRAST.indexOf(b as never))];
    for (const [a, b] of [
      [40, 200],
      [200, 255],
      [0, 120],
    ] as const)
      expect(checkPixelsOverTheme(theme, both(a, b))).toBe(
        stronger(checkPixelsOverTheme(theme, frame(a)), checkPixelsOverTheme(theme, frame(b))),
      );
  });

  it("#3353: keeps a check by everything it depends on: palettes, depth, finish, framing and light", () => {
    const theme = { ...THEMES[0]!, id: "custom-1234567890abcdef" };
    const key = checkKey(CLIP, theme);
    expect(key.startsWith(CLIP + ":")).toBe(true);
    expect(checkKey(CLIP, { ...theme })).toBe(key);
    const changed = [
      { ...theme, dark: { ...theme.dark, accent: "#ff0000" } },
      { ...theme, look: { ...theme.look!, depth: "vivid" as const } },
      { ...theme, look: { ...theme.look!, finish: "solid" as const } },
      { ...theme, layout: { ...DEFAULT_LAYOUT, frame: "full" as const } },
      { ...theme, layout: { ...DEFAULT_LAYOUT, frame: "full" as const, aura: "glints" as const } },
    ];
    for (const each of changed) expect(checkKey(CLIP, each)).not.toBe(key);
  });
});

describe("#3353: when a moving wallpaper may move", () => {
  it("#3353: holds under the app's Reduce motion and Motion Off", () => {
    expect(motionAllowed({ dataset: {} })).toBe(true);
    expect(motionAllowed({ dataset: { sceneMotion: "slow" } })).toBe(true);
    expect(motionAllowed({ dataset: { sceneMotion: "lively" } })).toBe(true);
    expect(motionAllowed({ dataset: { sceneMotion: "still" } })).toBe(false);
    expect(motionAllowed({ dataset: { motion: "reduce" } })).toBe(false);
  });

  it("#3353: lets a moving picture's own address into the frame, and nothing that could leave it", () => {
    expect(pictureUrl("blob:http://127.0.0.1:5463/0b1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d")).toBe(
      'url("blob:http://127.0.0.1:5463/0b1d2c3e-4f50-4a6b-8c7d-9e0f1a2b3c4d")',
    );
    for (const bad of [
      'blob:http://x/a") , url("https://elsewhere.example/b',
      "blob:http://x/a b",
      "blob:javascript:alert(1)",
      "https://elsewhere.example/b.gif",
      "data:image/gif;base64,R0lGOD",
    ])
      expect(pictureUrl(bad)).toBeUndefined();
  });
});

describe("#3353: the Mac running hot, and the pages' policies", () => {
  it("#3353: holds while the Mac's thermal state is serious or critical, never for less", () => {
    expect(thermalHolds("serious")).toBe(true);
    expect(thermalHolds("critical")).toBe(true);
    for (const state of ["unknown", "nominal", "fair"] as const)
      expect(thermalHolds(state)).toBe(false);
    // Anything the host sends that isn't a state is unknown: it holds nothing.
    expect(thermalStateOf("critical")).toBe("critical");
    expect(thermalStateOf("on-battery")).toBe("unknown");
    expect(thermalStateOf(undefined)).toBe("unknown");
  });

  it("#3353: lets blob addresses into pictures and media only, never into scripts or frames", () => {
    for (const page of ["renderer", "fixture"]) {
      const html = readFileSync(
        new URL(`../../../apps/desktop/src/${page}/index.html`, import.meta.url),
        "utf8",
      );
      const policy = /content="(default-src[^"]+)"/.exec(html)![1]!;
      const directive = (name: string) =>
        policy
          .split(";")
          .map((part) => part.trim())
          .find((part) => part.startsWith(name + " "))
          ?.split(/\s+/)
          .slice(1) ?? [];
      expect(directive("img-src"), page).toContain("blob:");
      expect(directive("media-src"), page).toContain("blob:");
      expect(directive("script-src"), page).not.toContain("blob:");
      expect(directive("frame-src"), page).toEqual(["'none'"]);
      expect(directive("object-src"), page).toEqual(["'none'"]);
    }
  });
});

describe("#3353: the record and the export", () => {
  it("#3353: keeps a moving wallpaper only beside its still frame, and refuses a bad id on write", () => {
    expect(themeSettings({ wallpaper: ID, wallpaperMotion: CLIP }, "read")).toEqual({
      wallpaper: ID,
      wallpaperMotion: CLIP,
    });
    // An older record, or one with no still frame, has none.
    expect(themeSettings({ wallpaperMotion: CLIP }, "read")).toEqual({});
    expect(themeSettings({ wallpaper: ID, wallpaperMotion: "../clip" }, "read")).toEqual({
      wallpaper: ID,
    });
    expect(() => themeSettings({ wallpaper: ID, wallpaperMotion: "nope" }, "write")).toThrow();
  });

  it("#3353: an exported theme file names no moving wallpaper on this device", () => {
    const theme = {
      ...THEMES[0]!,
      id: "custom-1234567890abcdef",
      saved: true as const,
      wallpaper: ID,
      wallpaperMotion: CLIP,
      wallpaperContrast: "quiet" as const,
    };
    const text = themeFileText(theme, "dark");
    expect(text).not.toContain(CLIP);
    expect(text).not.toContain("wallpaperMotion");
    expect(MOVING_LINES.exported).toBe("Its wallpaper is saved as a still frame.");
  });
});

describe("#3353: a moving wallpaper among Studio's references", () => {
  const moving = { preview: "", wire: "", wallpaper: "", moving: {} as MovingRead };
  const still = { preview: "", wire: "" };

  it("#3353: reads a still frame as the type it really is, a detailed one's JPEG included", async () => {
    const png = posterBlob("data:image/png;base64,iVBORw0KGgo=");
    expect(png.type).toBe("image/png");
    expect([...new Uint8Array(await png.arrayBuffer())].slice(0, 4)).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
    const jpeg = posterBlob("data:image/jpeg;base64,/9j/4AAQ");
    expect(jpeg.type).toBe("image/jpeg");
    expect([...new Uint8Array(await jpeg.arrayBuffer())].slice(0, 3)).toEqual([0xff, 0xd8, 0xff]);
  });

  it("#3353: never counts a moving wallpaper against a model that takes no pictures", () => {
    expect(unsupportedWith([moving], undefined)).toBe(false);
    expect(unsupportedWith([moving, moving], undefined)).toBe(false);
    expect(unsupportedWith([moving, still], undefined)).toBe(true);
    expect(unsupportedWith([still], "Claude Code")).toBe(false);
    expect(unsupportedWith([], undefined)).toBe(false);
  });

  it("#3353: refuses past four references before any file is read", () => {
    expect(() => checkReferenceCount(3, 1)).not.toThrow();
    expect(() => checkReferenceCount(0, 4)).not.toThrow();
    expect(() => checkReferenceCount(3, 2)).toThrow(
      "Use up to four pictures. Remove one to add another.",
    );
    expect(() => checkReferenceCount(0, 5)).toThrow(LIMIT_LINE);
  });
});
