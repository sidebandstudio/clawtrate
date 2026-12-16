// The Windows window's frame (docs/design/titlebar.md, section 2): caption buttons over the title
// row, in its colours, and the window's menu where the page asks for it.
import { describe, expect, it } from "vitest";
import {
  CAPTION_HEIGHT,
  captionColors,
  contrastColors,
  menuAt,
  windowFrame,
} from "../src/main/window-frame.ts";

describe("the window's frame", () => {
  it("F-523: on Windows only, has no title bar and draws the caption buttons over the row", () => {
    expect(windowFrame("win32")).toEqual({
      titleBarStyle: "hidden",
      titleBarOverlay: { color: "#0b0c0d", symbolColor: "#f3f3f2", height: CAPTION_HEIGHT },
    });
    expect(CAPTION_HEIGHT).toBe(40);
    for (const platform of ["darwin", "linux"] as const) expect(windowFrame(platform)).toBeNull();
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
  it("F-523: opens where the page asked, in the window's pixels at the page's zoom", () => {
    expect(menuAt({ x: 4, y: 36, keyboard: false }, 1)).toEqual({
      x: 4,
      y: 36,
      sourceType: "mouse",
    });
    expect(menuAt({ x: 4, y: 20.4, keyboard: true }, 2)).toEqual({
      x: 8,
      y: 41,
      sourceType: "keyboard",
    });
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
      expect(menuAt(raw, 1)).toBeNull();
    expect(menuAt({ x: 4, y: 36, keyboard: false }, 0)).toBeNull();
    expect(menuAt({ x: 4, y: 36, keyboard: false }, Number.NaN)).toBeNull();
  });
});
