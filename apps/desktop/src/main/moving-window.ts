// What stands on the screen while Clawtrate moves to Applications at its first start (#5730): no
// window of its own is open then. A page of one line, with no script and nothing loaded, where the
// question stood.
import { readFileSync } from "node:fs";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";

export const MOVING_LINE = "Moving Clawtrate to Applications…";

/** macOS's own dialog, measured on macOS 15: its size, and its ground in light and dark. */
const SIZE = { width: 260, height: 204 };
const GROUND = { light: "#eaeaea", dark: "#2c2c2c" };

/** macOS centres it as it does its dialogs, so it stands where the question was. */
export const movingOptions = (dark: boolean): BrowserWindowConstructorOptions => ({
  ...SIZE,
  center: true,
  // VoiceOver reads it as the window comes up. With no title bar, nobody sees it.
  title: MOVING_LINE,
  frame: false,
  show: false,
  resizable: false,
  minimizable: false,
  maximizable: false,
  fullscreenable: false,
  backgroundColor: dark ? GROUND.dark : GROUND.light,
  webPreferences: {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    javascript: false,
    devTools: false,
  },
});

/** The page, with `icon`, a PNG, in it. */
export const movingPage = (icon: Buffer): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${MOVING_LINE}</title>
<style>
:root { color-scheme: light dark; background: ${GROUND.light}; color: rgb(0 0 0 / 0.85); }
body {
  -webkit-app-region: drag;
  height: 100vh; margin: 0; overflow: hidden;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 28px;
  font: 700 13px/16px -apple-system, system-ui, sans-serif; white-space: nowrap;
  cursor: default; user-select: none;
}
img { width: 52px; height: 52px; }
p { margin: 0; }
@media (prefers-color-scheme: dark) { :root { background: ${GROUND.dark}; color: #fff; } }
</style>
</head>
<body><img alt="" src="data:image/png;base64,${icon.toString("base64")}"><p>${MOVING_LINE}</p></body>
</html>
`;

/**
 * Shows it in `win`, made with `movingOptions`, and gives what takes it away. Command-W doesn't
 * close it, as the move would go on unseen; it goes with the app, once that is `ending`.
 */
export function showMoving(win: BrowserWindow, icon: string, ending: () => boolean): () => void {
  win.on("close", (event) => {
    if (!ending()) event.preventDefault();
  });
  win.once("ready-to-show", () => win.show());
  const page = Buffer.from(movingPage(readFileSync(icon))).toString("base64");
  // Taken away before it has loaded, it rejects.
  win.loadURL(`data:text/html;charset=utf-8;base64,${page}`).catch(() => {});
  return () => win.destroy();
}
