import type { WebContents } from "electron";

/** Held to come to the window, these do nothing in it. */
const MODIFIERS = new Set(["Alt", "Control", "Meta", "Shift"]);

/**
 * Calls `used` for each press or key in the window, in a bot's page inside it too, which the
 * window's own page never hears of.
 */
export function followUse(contents: Pick<WebContents, "on">, used: () => void): void {
  contents.on("before-input-event", (_event, input) => {
    if (input.type === "keyDown" && !MODIFIERS.has(input.key)) used();
  });
  // Only this one sees a click in a frame that runs in its own process.
  contents.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type === "mouseDown") used();
  });
  contents.on("input-event", (_event, input) => {
    if (input.type === "touchStart") used();
  });
}
