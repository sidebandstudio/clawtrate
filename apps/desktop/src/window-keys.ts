// The keys that open the window's menu on Windows and Linux, which show no menu bar
// (title-row.ts). The main process watches them before its page does (main/index.ts), and the
// fixture watches them the same way for the visual tests.

import type { Input } from "electron";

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
      if (isComposing) {
        alone = false;
        return false;
      }
      const plain = !shift && !control && !meta;
      if (key === "Alt") {
        if (type === "keyDown") {
          if (!isAutoRepeat) alone = plain;
          return false;
        }
        const opens = type === "keyUp" && alone && plain;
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
