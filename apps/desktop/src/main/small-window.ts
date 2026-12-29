// A small window that says one thing while no window of Clawtrate's own is open: while it moves to
// Applications (`moving-window.ts`) and while a start takes long (`starting-window.ts`). A page with
// no script and nothing loaded, where macOS's own dialogs stand.
import { readFileSync } from "node:fs";
import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";

/** macOS's own dialog, measured on macOS 15: its size, and its ground in light and dark. */
const SIZE = { width: 260, height: 204 };
const GROUND = { light: "#eaeaea", dark: "#2c2c2c" };

/** macOS centres it as it does its dialogs, so it stands where a question would. */
export const smallWindowOptions = (
  title: string,
  dark: boolean,
): BrowserWindowConstructorOptions => ({
  ...SIZE,
  center: true,
  // VoiceOver reads it as the window comes up. With no title bar, nobody sees it.
  title,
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

/**
 * The page, with `icon`, a PNG, in it: `title`, and below it what else there is to say. Of `lines`,
 * by name, it shows the one its address names, or none, and keeps their place.
 */
export const smallWindowPage = (
  icon: Buffer,
  title: string,
  text?: string,
  lines: Readonly<Record<string, string>> = {},
): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${title}</title>
<style>
:root { color-scheme: light dark; background: ${GROUND.light}; color: rgb(0 0 0 / 0.85); }
body {
  -webkit-app-region: drag;
  height: 100vh; margin: 0; overflow: hidden;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: ${text === undefined ? 28 : 16}px;
  font: 700 13px/16px -apple-system, system-ui, sans-serif; white-space: nowrap;
  cursor: default; user-select: none;
}
img { width: 52px; height: 52px; }
p { margin: 0; }
p + p { margin: -8px 16px 0; font: 400 11px/14px -apple-system, system-ui, sans-serif; text-align: center; white-space: normal; }
.now { min-height: 14px; }
.now span:not(:target) { display: none; }
@media (prefers-color-scheme: dark) { :root { background: ${GROUND.dark}; color: #fff; } }
</style>
</head>
<body><img alt="" src="data:image/png;base64,${icon.toString("base64")}"><p>${title}</p>${text === undefined ? "" : `<p>${text}</p>`}${linesPart(lines)}</body>
</html>
`;

const linesPart = (lines: Readonly<Record<string, string>>): string => {
  const each = Object.entries(lines).map(([name, line]) => `<span id="${name}">${line}</span>`);
  return each.length === 0 ? "" : `<p class="now" aria-live="polite">${each.join("")}</p>`;
};

export interface SmallWindow {
  /** Takes it away. */
  away(): void;
  /** Shows the line of its page by that name, in place of the one before; null for none. */
  say(name: string | null): void;
}

/**
 * Shows `page` in `win`, made with `smallWindowOptions`. Command-W
 * doesn't close it, as what it speaks of would go on unseen; it goes with the app, once that is
 * `ending`. With `inFront`, it takes the keyboard only while that says so: else it stands over the
 * other app's windows, and what the person types goes on there.
 */
export function showSmallWindow(
  win: BrowserWindow,
  page: (icon: Buffer) => string,
  icon: string,
  ending: () => boolean,
  inFront: () => boolean = () => true,
  /** It is up now, which can be long after it was made. */
  onShown: () => void = () => {},
): SmallWindow {
  win.on("close", (event) => {
    if (!ending()) event.preventDefault();
  });
  win.once("ready-to-show", () => {
    if (inFront()) win.show();
    else win.showInactive();
    onShown();
  });
  const encoded = Buffer.from(page(readFileSync(icon))).toString("base64");
  // By its address alone, as the page has no script: the same page, moved to that line. Taken away
  // or moved before it has loaded, it rejects.
  const say = (name: string | null) =>
    void win
      .loadURL(`data:text/html;charset=utf-8;base64,${encoded}${name === null ? "#" : `#${name}`}`)
      .catch(() => {});
  say(null);
  return { away: () => win.destroy(), say };
}
