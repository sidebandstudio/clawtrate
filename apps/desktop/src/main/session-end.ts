import type { App, BrowserWindow } from "electron";

/**
 * How long Windows counts as ending its session once it has asked. It asks each program, waits a few
 * seconds for one that doesn't answer, and then ends them. One still open after this was kept by the
 * person, and a quit asks again.
 */
export const SESSION_ENDS_WITHIN_MS = 30_000;

/**
 * Calls `ending` when Windows asks whether its session may end, for a shutdown, a restart or a sign
 * out, and again once it does end. Only windows are told, a hidden one too. Electron passes on no
 * word of a cancel, which Windows does send, so what `ending` starts has to end by itself. Nothing
 * here holds it up.
 */
export function onSessionEnd(app: Pick<App, "on">, ending: () => void): void {
  app.on("browser-window-created", (_event, window: Pick<BrowserWindow, "on">) => {
    window.on("query-session-end", ending);
    window.on("session-end", ending);
  });
}
