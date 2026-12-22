import type { BrowserWindow } from "electron";
import type { HeldKeyboard } from "@clawtrate/engine/mac";

type Window = Pick<BrowserWindow, "isDestroyed" | "isMinimized" | "isVisible">;

/** `focused` is the window with the keyboard, null while another app has it. */
export function heldKeyboard(focused: () => Window | null, activate: () => void): HeldKeyboard {
  return () => {
    const window = focused();
    if (!window) return undefined;
    return () => {
      // The person closed or hid it meanwhile.
      if (window.isDestroyed() || !window.isVisible() || window.isMinimized()) return;
      activate();
    };
  };
}
