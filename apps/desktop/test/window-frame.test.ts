// The window's frame on Windows and Linux: caption buttons over the title row, in its colours, and
// the window's menu where the page asks for it.
import { describe, expect, it } from "vitest";
import {
  CAPTION_HEIGHT,
  captionColors,
  contrastColors,
  menuAt,
  windowFrame,
} from "../src/main/window-frame.ts";
import { drawsOwnTitleRow } from "../src/title-row.ts";

describe("the window's frame", () => {
  it("F-523: on Windows, has no title bar and draws the caption buttons over the row", () => {
    expect(windowFrame("win32")).toEqual({
      titleBarStyle: "hidden",
      titleBarOverlay: { color: "#0b0c0d", symbolColor: "#f3f3f2", height: CAPTION_HEIGHT },
    });
    expect(CAPTION_HEIGHT).toBe(40);
    expect(windowFrame("darwin")).toBeNull();
  });

  it("#6985: on Linux, has no title bar and draws the caption buttons over the row, as on Windows", () => {
    expect(windowFrame("linux")).toEqual(windowFrame("win32"));
    const light = { color: "#f4f7fb", symbolColor: "#111213" };
    expect(windowFrame("linux", light)).toEqual({
      titleBarStyle: "hidden",
      titleBarOverlay: { ...light, height: CAPTION_HEIGHT },
    });
  });

  it("#6985: only Windows and Linux draw their own title row", () => {
    expect(drawsOwnTitleRow("win32")).toBe(true);
    expect(drawsOwnTitleRow("linux")).toBe(true);
    for (const platform of ["darwin", "freebsd", "openbsd", "sunos", "aix", "android", ""])
      expect(drawsOwnTitleRow(platform)).toBe(false);
    for (const platform of ["darwin", "freebsd"] as const) expect(windowFrame(platform)).toBeNull();
  });
});

describe("the caption buttons' colours", () => {
  it("F-523: take the row's fill and whichever text colour reads better on it", () => {
    expect(captionColors("#0B0C0D")).toEqual({ color: "#0b0c0d", symbolColor: "#f3f3f2" });
    expect(captionColors("#F6F6F5")).toEqual({ color: "#f6f6f5", symbolColor: "#111213" });
    // A cut on the plain RGB average gave light symbols here, at 2.48:1.
    expect(captionColors("#FF48FF")).toEqual({ color: "#ff48ff", symbolColor: "#111213" });
    // Mid grey turns between the two.
    expect(captionColors("#757575")?.symbolColor).toBe("#f3f3f2");
    expect(captionColors("#777777")?.symbolColor).toBe("#111213");
  });

  it("F-523: take nothing but an opaque #rrggbb colour", () => {
    for (const row of [null, "", "#fff", "#0b0c0d80", "rgb(11, 12, 13)", "red", "#0b0c0g"])
      expect(captionColors(row)).toBeNull();
  });

  it("F-523: in a high-contrast theme, take the system's window and text colours", () => {
    expect(contrastColors("#000000FF", "#FFFF00FF")).toEqual({
      color: "#000000",
      symbolColor: "#ffff00",
    });
    expect(contrastColors("", "#ffffff")).toBeNull();
    expect(contrastColors("#000000", "window-text")).toBeNull();
  });
});

describe("the window's menu", () => {
  /** The window's content, 1320 × 840 DIP. */
  const CONTENT = { width: 1320, height: 840 };

  it("F-523: opens where the page asked, in the window's pixels at the page's zoom", () => {
    expect(menuAt({ x: 4, y: 36, keyboard: false }, 1, CONTENT)).toEqual({
      x: 4,
      y: 36,
      sourceType: "mouse",
    });
    expect(menuAt({ x: 4, y: 20.4, keyboard: true }, 2, CONTENT)).toEqual({
      x: 8,
      y: 41,
      sourceType: "keyboard",
    });
    // To the window's far corner, and no further.
    expect(menuAt({ x: 660, y: 420, keyboard: false }, 2, CONTENT)).toMatchObject({
      x: 1320,
      y: 840,
    });
  });

  it("F-523: refuses negative coordinates even when they round to zero", () => {
    expect(menuAt({ x: -0.25, y: 36, keyboard: true }, 1, CONTENT)).toBeNull();
    expect(menuAt({ x: 4, y: -0.25, keyboard: false }, 1, CONTENT)).toBeNull();
    expect(menuAt({ x: -1, y: 36, keyboard: false }, 0.5, CONTENT)).toBeNull();
  });

  it("F-523: gives Menu.popup positive zero at either edge", () => {
    expect(menuAt({ x: -0, y: 36, keyboard: true }, 1, CONTENT)?.x).toBe(0);
    expect(menuAt({ x: 4, y: -0, keyboard: false }, 2, CONTENT)?.y).toBe(0);
  });

  it("F-523: refuses anything else", () => {
    for (const raw of [
      null,
      "4,36",
      { x: 4, y: 36 },
      { x: "4", y: 36, keyboard: false },
      { x: -1, y: 36, keyboard: false },
      { x: 4, y: Number.NaN, keyboard: false },
      { x: Infinity, y: 36, keyboard: true },
    ])
      expect(menuAt(raw, 1, CONTENT)).toBeNull();
    expect(menuAt({ x: 4, y: 36, keyboard: false }, 0, CONTENT)).toBeNull();
    expect(menuAt({ x: 4, y: 36, keyboard: false }, Number.NaN, CONTENT)).toBeNull();
    expect(menuAt({ x: 4, y: 36, keyboard: false }, Infinity, CONTENT)).toBeNull();
  });

  it("F-523: refuses a point past the window, however large, which Menu.popup can't take", () => {
    for (const [x, y, zoom] of [
      [1321, 36, 1],
      [4, 841, 1],
      // Inside the page's own pixels, past the window's once zoomed.
      [700, 36, 2],
      // Past a 32-bit integer, alone or once zoomed.
      [2 ** 31, 36, 1],
      [4, 2 ** 31, 1],
      [2 ** 30, 36, 2],
      [Number.MAX_SAFE_INTEGER, 36, 1],
      [Number.MAX_VALUE, 36, 1],
      [4, Number.MAX_VALUE, 2],
      [-Number.MAX_VALUE, 36, 1],
      // Rounds to -1.
      [-0.6, 36, 1],
    ])
      expect(menuAt({ x, y, keyboard: true }, zoom!, CONTENT)).toBeNull();
    // A window with no content left takes no menu.
    expect(menuAt({ x: 4, y: 36, keyboard: true }, 1, { width: 0, height: 0 })).toBeNull();
  });
});
