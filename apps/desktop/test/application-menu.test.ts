import type { MenuItemConstructorOptions as Item } from "electron";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { applicationMenu, isMenuShortcut } from "../src/main/application-menu.ts";
import type { DesktopHostApi } from "../src/preload/index.ts";

function menu(platform = "darwin", packaged = true) {
  const run = vi.fn();
  const open = vi.fn();
  const undo = vi.fn();
  const items = applicationMenu(platform, packaged, run, open, undo);
  const group = (name: string) => items.find((item) => item.role === name)?.submenu as Item[];
  const labels = (name: string) => group(name).map((item) => item.label ?? item.role ?? item.type);
  const click = (name: string, label: string) => {
    const item = group(name).find((item) => item.label === label)!;
    expect(item.enabled).not.toBe(false);
    (item.click as () => void)();
  };
  return { items, group, labels, click, run, open, undo };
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
      "Undo",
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

it.each(["darwin", "win32", "linux"])(
  "#3377: Change Theme follows Search and sends the shifted shortcut once on %s",
  (platform) => {
    const { group, labels, click, run } = menu(platform);
    const mac = platform === "darwin";
    const at = labels("editMenu").indexOf("Search…");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(group("editMenu")[at + 1]).toMatchObject({
      label: "Change Theme…",
      accelerator: "CmdOrCtrl+Shift+Y",
    });
    click("editMenu", "Change Theme…");
    expect(run.mock.calls).toEqual([
      [{ key: "Y", code: "KeyY", metaKey: mac, ctrlKey: !mac, shiftKey: true }],
    ]);
    const chord = { key: "y", meta: mac, control: !mac, alt: false, shift: true };
    expect(isMenuShortcut(chord)).toBe(true);
    expect(isMenuShortcut({ ...chord, shift: false })).toBe(false);
    expect(isMenuShortcut({ ...chord, alt: true })).toBe(false);
  },
);

it.each(["darwin", "win32", "linux"])(
  "#3355: %s Edit › Undo and Cmd/Ctrl+Z go to the window first, never straight to text undo",
  (platform) => {
    const { group, click, undo, run } = menu(platform);
    const item = group("editMenu").find((each) => each.id === "undo")!;
    expect(item.role).toBeUndefined();
    expect(item.accelerator).toBe("CmdOrCtrl+Z");
    click("editMenu", "Undo");
    expect(undo).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    // Redo stays the system's: Shift+Cmd/Ctrl+Z redoes text as before.
    expect(group("editMenu").some((each) => each.role === "redo")).toBe(true);
    // The window still gets Cmd/Ctrl+Z itself, for its menu to answer: not one of its own keys.
    expect(isMenuShortcut({ key: "z", meta: true, control: false, alt: false, shift: false })).toBe(
      false,
    );
  },
);

it("#3355: the preload hands Edit › Undo to the page, and sends the page's text undo back", async () => {
  const ipcRenderer = Object.assign(new EventEmitter(), { send: vi.fn() });
  const exposeInMainWorld = vi.fn();
  vi.resetModules();
  vi.doMock("electron", () => ({ ipcRenderer, contextBridge: { exposeInMainWorld } }));
  await import("../src/preload/index.ts");
  const api: DesktopHostApi = exposeInMainWorld.mock.calls[0]![1];
  const listener = vi.fn();
  const stop = api.onMenuUndo(listener);
  ipcRenderer.emit("clawtrate:menu-undo", {});
  stop();
  ipcRenderer.emit("clawtrate:menu-undo", {});
  expect(listener).toHaveBeenCalledTimes(1);
  api.undoInPage();
  expect(ipcRenderer.send).toHaveBeenCalledWith("clawtrate:undo-in-page");
  // The next check imports the preload afresh, with its own stand-in.
  vi.doUnmock("electron");
  vi.resetModules();
});

it("F-745: View offers Actual Size, Zoom In and Zoom Out without Shift", () => {
  expect(menu().group("viewMenu").slice(0, 3)).toEqual([
    { role: "resetZoom", accelerator: "CmdOrCtrl+0" },
    { role: "zoomIn", accelerator: "CmdOrCtrl+=" },
    { role: "zoomOut", accelerator: "CmdOrCtrl+-" },
  ]);
});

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

it("#5498: File ends with Exit on Windows, which quits as the icon's Exit does, and only there", () => {
  const windows = menu("win32").group("fileMenu");
  expect(windows.slice(-3).map((item) => item.label ?? item.role ?? item.type)).toEqual([
    "close",
    "separator",
    "Exit",
  ]);
  // Electron's own quit: app.quit(), with no shortcut of its own on Windows.
  expect(windows.at(-1)).toEqual({ role: "quit", label: "Exit" });
  for (const platform of ["darwin", "linux"])
    expect(menu(platform).labels("fileMenu").at(-1)).toBe("close");
});
