import type { App, BrowserWindow } from "electron";

/** What Windows sends once its question is settled: whether the session ends. */
const WM_ENDSESSION = 0x0016;

/**
 * Calls `asked` when Windows asks whether its session may end, for a shutdown, a restart or a sign
 * out, `ends` once it does, which ends the app at once, and `kept` when the person cancelled it.
 * Only windows are told, a hidden one too. Electron has no event for a cancel, so that is read from
 * Windows' own message. Nothing here holds it up.
 */
export function onSessionEnd(
  app: Pick<App, "on">,
  { asked, ends, kept }: { asked(): void; ends(): void; kept(): void },
): void {
  app.on(
    "browser-window-created",
    (_event, window: Pick<BrowserWindow, "on" | "hookWindowMessage">) => {
      window.on("query-session-end", asked);
      window.on("session-end", ends);
      if (process.platform !== "win32") return;
      window.hookWindowMessage(WM_ENDSESSION, (ending) => {
        if (ending.every((byte) => byte === 0)) kept();
      });
    },
  );
}

/**
 * Has `save` run as Windows asks whether its session may end, while there is still time to write, and
 * again once it does, for what came in between. The answer to Windows stays yes, and a sign-out the
 * person cancels has only saved early.
 */
export function savesAtSessionEnd(app: Pick<App, "on">, save: () => void): void {
  app.on("browser-window-created", (_event, window: Pick<BrowserWindow, "on">) => {
    window.on("query-session-end", save);
    window.on("session-end", save);
  });
}
