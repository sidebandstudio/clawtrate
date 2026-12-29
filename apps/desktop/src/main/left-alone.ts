// A window hidden or minimized, as with Command-H, and left so. What a person was typing there may wait a
// short while, for someone who only looks something up, and not longer.

/** Long enough to look up a password in another app. */
export const LEFT_ALONE_MS = 2 * 60_000;

/** The part of a `BrowserWindow` it hears. */
export interface LeftWindow {
  on(event: "hide" | "minimize" | "show" | "restore" | "closed", heard: () => void): unknown;
}

/** Runs `left` once `win` was out of sight for `LEFT_ALONE_MS` without a break, and when it is gone. */
export function whenLeftAlone(win: LeftWindow, left: () => void): void {
  let waits: NodeJS.Timeout | undefined;
  const away = () => {
    // Minimized and then hidden counts from the first.
    waits ??= setTimeout(left, LEFT_ALONE_MS).unref();
  };
  const back = () => {
    clearTimeout(waits);
    waits = undefined;
  };
  win.on("hide", away);
  win.on("minimize", away);
  win.on("show", back);
  win.on("restore", back);
  win.on("closed", () => {
    back();
    left();
  });
}
