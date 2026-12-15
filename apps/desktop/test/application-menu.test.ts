import type { MenuItemConstructorOptions as Item } from "electron";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { applicationMenu, isMenuShortcut } from "../src/main/application-menu.ts";
import type { DesktopHostApi } from "../src/preload/index.ts";

function menu(platform = "darwin", packaged = true) {
  const run = vi.fn();
  const open = vi.fn();
  const items = applicationMenu(platform, packaged, run, open);
  const group = (name: string) => items.find((item) => item.role === name)?.submenu as Item[];
  const labels = (name: string) => group(name).map((item) => item.label ?? item.role ?? item.type);
  const click = (name: string, label: string) => {
    const item = group(name).find((item) => item.label === label)!;
    expect(item.enabled).not.toBe(false);
    (item.click as () => void)();
  };
  return { items, group, labels, click, run, open };
}

it("F-735: the Mac menus offer the window's commands and their shortcuts", () => {
  const { items, group, labels, click, run, open } = menu();
  expect(items.map((item) => item.role)).toEqual([
    "appMenu",
    "fileMenu",
    "editMenu",
    "viewMenu",
    "windowMenu",
    "help",
  ]);
  expect(labels("appMenu")).toEqual([
    "about",
    "separator",
    "Settings…",
    "separator",
    "services",
    "separator",
    "hide",
    "hideOthers",
    "unhide",
    "separator",
    "quit",
  ]);
  expect(labels("fileMenu")).toEqual(["New Task", "New Bot…", "separator", "close"]);
  expect(labels("editMenu")).toEqual(
    expect.arrayContaining([
      "undo",
      "redo",
      "cut",
      "copy",
      "paste",
      "selectAll",
      "Find",
      "Search…",
    ]),
  );
  expect(labels("help")).toEqual(["Keyboard Shortcuts", "Clawtrate Help"]);
  for (const [name, label, key, code] of [
    ["appMenu", "Settings…", ",", "Comma"],
    ["fileMenu", "New Task", "T", "KeyT"],
    ["fileMenu", "New Bot…", "N", "KeyN"],
    ["editMenu", "Find", "F", "KeyF"],
    ["editMenu", "Search…", "K", "KeyK"],
    ["viewMenu", "Show Work Panel", "\\", "Backslash"],
    ["help", "Keyboard Shortcuts", "/", "Slash"],
  ] as const) {
    expect(group(name).find((item) => item.label === label)?.accelerator).toBe(`CmdOrCtrl+${key}`);
    click(name, label);
    expect(run.mock.calls).toEqual([
      [{ key: key.toLowerCase(), code, metaKey: true, ctrlKey: false }],
    ]);
    run.mockClear();
    expect(isMenuShortcut({ key, meta: true, control: false, alt: false, shift: false })).toBe(
      true,
    );
  }
  click("help", "Clawtrate Help");
  expect(open.mock.calls).toEqual([["https://clawtrate.dev/docs/"]]);
});

it("F-745: View offers Actual Size, Zoom In and Zoom Out without Shift", () => {
  expect(menu().group("viewMenu").slice(0, 3)).toEqual([
    { role: "resetZoom", accelerator: "CmdOrCtrl+0" },
    { role: "zoomIn", accelerator: "CmdOrCtrl+=" },
    { role: "zoomOut", accelerator: "CmdOrCtrl+-" },
  ]);
});

it.runIf(process.platform === "darwin")(
  "F-745: Electron restores the file page's zoom on the next launch",
  () => {
    const electron: string = createRequire(import.meta.url)("electron");
    const home = mkdtempSync(join(tmpdir(), "clawtrate-zoom-"));
    try {
      const script = join(home, "zoom.cjs");
      const zoom = menu().group("viewMenu").slice(0, 3);
      writeFileSync(join(home, "index.html"), "<!doctype html><title>Clawtrate</title>");
      writeFileSync(
        script,
        `
        const { app, BrowserWindow, Menu } = require("electron");
        app.whenReady().then(async () => {
          const win = new BrowserWindow({ show: false });
          await win.loadFile(__dirname + "/index.html");
          const items = Menu.buildFromTemplate(${JSON.stringify(zoom)}).items;
          if (process.argv.includes("--zoom-in"))
            items.find(item => item.role === "zoomin").click({}, win, win.webContents);
          console.log(win.webContents.getZoomLevel());
          app.quit();
        }).catch(error => { console.error(error); app.exit(1); });
      `,
      );
      const launch = (...args: string[]) =>
        Number(
          execFileSync(
            electron,
            [script, `--user-data-dir=${home}/profile`, "--use-mock-keychain", ...args],
            {
              env: { HOME: home, CFFIXED_USER_HOME: home, PATH: process.env.PATH },
              encoding: "utf8",
              timeout: 60_000,
            },
          ).trim(),
        );
      const level = launch("--zoom-in");
      expect(level).toBeGreaterThan(0);
      expect(launch()).toBe(level);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  150_000,
);

it("F-735: a key handled by the window skips its menu accelerator, leaving native shortcuts alone", () => {
  const command = { meta: true, control: false, alt: false, shift: false };
  expect(isMenuShortcut({ ...command, key: "t" })).toBe(true);
  expect(isMenuShortcut({ ...command, key: "f", shift: true })).toBe(false);
  expect(isMenuShortcut({ ...command, key: "c" })).toBe(false);
  expect(isMenuShortcut({ ...command, key: "t", meta: false })).toBe(false);
});

it("F-735: the preload delivers one shortcut per menu choice and no Electron event", async () => {
  const ipcRenderer = new EventEmitter();
  const exposeInMainWorld = vi.fn();
  vi.doMock("electron", () => ({ ipcRenderer, contextBridge: { exposeInMainWorld } }));
  await import("../src/preload/index.ts");
  const api: DesktopHostApi = exposeInMainWorld.mock.calls[0]![1];
  const listener = vi.fn();
  const stop = api.onMenuShortcut(listener);
  const shortcut = { key: "t", code: "KeyT", metaKey: true, ctrlKey: false };
  ipcRenderer.emit("clawtrate:shortcut", {}, shortcut);
  stop();
  ipcRenderer.emit("clawtrate:shortcut", {}, shortcut);
  expect(listener.mock.calls).toEqual([[shortcut]]);
});

it.each(["darwin", "win32", "linux"])(
  "F-735: %s keeps development tools out of packaged View",
  (platform) => {
    const normal = [
      "resetZoom",
      "zoomIn",
      "zoomOut",
      "separator",
      "Show Work Panel",
      "separator",
      "togglefullscreen",
    ];
    expect(menu(platform).labels("viewMenu")).toEqual(normal);
    expect(menu(platform, false).labels("viewMenu")).toEqual([
      "reload",
      "forceReload",
      "toggleDevTools",
      "separator",
      ...normal,
    ]);
  },
);

it.each(["win32", "linux"])("F-735: %s puts Settings in File and uses Control", (platform) => {
  const { items, click, run } = menu(platform);
  expect(items.some((item) => item.role === "appMenu")).toBe(false);
  click("fileMenu", "Settings…");
  expect(run.mock.calls).toEqual([[{ key: ",", code: "Comma", metaKey: false, ctrlKey: true }]]);
});
