// The window's frame on Windows (docs/design/titlebar.md, section 2): the app draws the title row,
// and Windows draws its own caption buttons over the row's right end, in the row's colours.

import type { BrowserWindowConstructorOptions, Input, PopupOptions, Size } from "electron";

/** The title row's height, and the caption buttons' with it, in DIP. */
export const CAPTION_HEIGHT = 40;

/** The text drawn on the title row in the dark theme and in the light one (tokens.css `--text`). */
const LIGHT_TEXT = "#f3f3f2";
const DARK_TEXT = "#111213";

/** The dark theme's title row (tokens.css `--bg-rail`): the window opens dark. */
const DARK_ROW = "#0b0c0d";

export type CaptionColors = { color: string; symbolColor: string };

const HEX = /^#[0-9a-f]{6}$/i;

/** The relative luminance of a `#rrggbb` colour, as WCAG defines it. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = parseInt(hex.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
};

/**
 * The caption buttons for a title row of `row`, a `#rrggbb` colour: the row's own fill, and
 * whichever of the app's two text colours reads better on it. Null for anything else.
 */
export function captionColors(row: string | null): CaptionColors | null {
  if (row === null || !HEX.test(row)) return null;
  const color = row.toLowerCase();
  const symbolColor =
    contrast(color, LIGHT_TEXT) >= contrast(color, DARK_TEXT) ? LIGHT_TEXT : DARK_TEXT;
  return { color, symbolColor };
}

/**
 * Windows' high-contrast colours for the caption buttons: the window's and its text's, which the
 * page's own title row takes in forced colours too. Null when either can't be read.
 */
export function contrastColors(window: string, text: string): CaptionColors | null {
  const color = window.slice(0, 7);
  const symbolColor = text.slice(0, 7);
  return HEX.test(color) && HEX.test(symbolColor)
    ? { color: color.toLowerCase(), symbolColor: symbolColor.toLowerCase() }
    : null;
}

/** The frame options for a new window on `platform`; on Windows, the caption buttons. */
export function windowFrame(
  platform: NodeJS.Platform,
): Pick<BrowserWindowConstructorOptions, "titleBarStyle" | "titleBarOverlay"> | null {
  if (platform !== "win32") return null;
  return {
    titleBarStyle: "hidden",
    titleBarOverlay: { ...captionColors(DARK_ROW)!, height: CAPTION_HEIGHT },
  };
}

/**
 * Where the page asked for the window's menu: a point in its CSS px, and whether a key opened it.
 * The menu opens at the point in DIP, the page's zoom applied, which has to fall inside the
 * window's `content`, also in DIP. Null for anything else.
 */
export function menuAt(
  raw: unknown,
  zoom: number,
  content: Size,
): Pick<PopupOptions, "x" | "y" | "sourceType"> | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { x, y, keyboard } = raw as Record<string, unknown>;
  if (typeof x !== "number" || typeof y !== "number" || typeof keyboard !== "boolean") return null;
  if (!Number.isFinite(zoom) || zoom <= 0) return null;
  // Menu.popup rejects -0. Reject negative points before rounding and send either zero as +0.
  if (x < 0 || y < 0) return null;
  const dip = (value: number) => (value === 0 ? 0 : Math.round(value * zoom));
  const at = { x: dip(x), y: dip(y) };
  // A point past the window, however large, never reaches Menu.popup, which throws on one past
  // a 32-bit integer.
  const inside = (value: number, size: number) => value >= 0 && value <= size;
  if (!inside(at.x, content.width) || !inside(at.y, content.height)) return null;
  return { ...at, sourceType: keyboard ? "keyboard" : "mouse" };
}

/** A key as the window gets it, before its page does (Electron's `before-input-event`). */
export type WindowKey = Pick<
  Input,
  "type" | "key" | "isAutoRepeat" | "isComposing" | "shift" | "control" | "alt" | "meta"
>;

/**
 * The keys that open the window's menu: F10, and Alt pressed and let go with nothing pressed while
 * it was held. The window watches for them before its page and every frame in it, so neither a
 * dialog that keeps its own keys nor a page in a frame holds them back. `press` says whether a key
 * opens the menu, and the window then keeps that key from the page. `forget` lets go of a held
 * Alt, as a mouse press does and the window losing focus.
 */
export function menuKeys(): { press(key: WindowKey): boolean; forget(): void } {
  let alone = false;
  return {
    press({ type, key, isAutoRepeat, isComposing, shift, control, alt, meta }) {
      const plain = !shift && !control && !meta;
      if (key === "Alt") {
        if (type === "keyDown") {
          if (!isAutoRepeat) alone = plain && !isComposing;
          return false;
        }
        const opens = type === "keyUp" && alone;
        alone = false;
        return opens;
      }
      // AltGr comes as Control and then AltGraph: neither is Alt alone.
      alone = false;
      return type === "keyDown" && key === "F10" && plain && !alt && !isAutoRepeat;
    },
    forget() {
      alone = false;
    },
  };
}
