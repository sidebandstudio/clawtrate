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
 * Calls `ending` as Linux begins to shut down or restart: logind says so before the signal that
 * quits the app. Nothing here holds it up. Electron 45 asks logind to say it only for a `shutdown`
 * listener added after powerMonitor's first listener of any kind, which it counts before that one
 * is in place. So one that does nothing comes first.
 */
export function onShutdown(
  power: { on(event: "shutdown", listener: () => void): unknown },
  ending: () => void,
): void {
  power.on("shutdown", () => {});
  power.on("shutdown", ending);
}

/**
 * Calls `ending` as a signal asks the app to quit on Linux, as a logout or `kill` does, Ctrl+C or a
 * terminal closed, where nobody may be at the window to answer a question. Electron quits on these
 * by itself, through `before-quit`, which a question could hold up. A listener of the app's own
 * takes the signal in its place, so `ending` must quit. Each is heard once, as Electron hears it: the
 * same signal again ends the process at once, also when the quit is held up.
 */
export function onQuitSignal(
  proc: { once(signal: "SIGTERM" | "SIGINT" | "SIGHUP", listener: () => void): unknown },
  ending: () => void,
): void {
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) proc.once(signal, ending);
}
