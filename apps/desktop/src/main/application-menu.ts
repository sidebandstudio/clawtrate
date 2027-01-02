import type { Input, Menu, MenuItemConstructorOptions as Item } from "electron";

const codes = {
  ",": "Comma",
  T: "KeyT",
  N: "KeyN",
  F: "KeyF",
  K: "KeyK",
  "\\": "Backslash",
  "/": "Slash",
};

export type MenuShortcut = {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey?: true;
};

/** A Mac can be running with no page to take a command, as at login. */
export function enableWindowCommands(menu: Menu | null, enabled: boolean): void {
  for (const code of [...Object.values(codes), "KeyY"]) {
    const item = menu?.getMenuItemById(code);
    if (item) item.enabled = enabled;
  }
}

export function isMenuShortcut(input: Pick<Input, "key" | "meta" | "control" | "shift" | "alt">) {
  return (
    (input.meta || input.control) &&
    !input.alt &&
    (input.shift ? input.key.toUpperCase() === "Y" : Object.hasOwn(codes, input.key.toUpperCase()))
  );
}

export function applicationMenu(
  platform: string,
  packaged: boolean,
  run: (shortcut: MenuShortcut, fromKey?: true) => void,
  openExternally: (url: string) => void,
  /** Edit › Undo, and Cmd/Ctrl+Z: the window runs the Undo it offers, else its own text undo. */
  undo: () => void = () => {},
  checkForUpdates: () => void = () => {},
): Item[] {
  const mac = platform === "darwin";
  // Linux has no app menu: File ends with Quit, on Ctrl+Q as Linux apps have it. Windows leaves
  // with its window, by Alt+F4 or the close button.
  const quit: Item[] =
    platform === "linux" ? [{ role: "quit", label: "Quit", accelerator: "Ctrl+Q" }] : [];
  const choose =
    (keys: MenuShortcut): NonNullable<Item["click"]> =>
    (_item, _window, event) =>
      event?.triggeredByAccelerator ? run(keys, true) : run(keys);
  const shortcut = (label: string, key: keyof typeof codes): Item => ({
    id: codes[key],
    label,
    accelerator: `CmdOrCtrl+${key}`,
    click: choose({ key: key.toLowerCase(), code: codes[key], metaKey: mac, ctrlKey: !mac }),
  });
  const settings = shortcut("Settings…", ",");
  const separator: Item = { type: "separator" };
  const menu: Item[] = [];
  if (mac) {
    menu.push({
      role: "appMenu",
      submenu: [
        { role: "about" },
        { label: "Check for Updates…", click: checkForUpdates },
        separator,
        settings,
        separator,
        { role: "services" },
        separator,
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        separator,
        { role: "quit" },
      ],
    });
  }
  const edit: Item[] = [
    // Not the undo role: the window decides first, so the key runs Clawtrate's Undo once (#3355).
    { id: "undo", label: "Undo", accelerator: "CmdOrCtrl+Z", click: undo },
    { role: "redo" },
    separator,
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
  ];
  if (mac) edit.push({ role: "pasteAndMatchStyle" });
  edit.push(
    { role: "delete" },
    { role: "selectAll" },
    separator,
    shortcut("Find", "F"),
    shortcut("Search…", "K"),
    {
      id: "KeyY",
      label: "Change Theme…",
      accelerator: "CmdOrCtrl+Shift+Y",
      click: choose({ key: "Y", code: "KeyY", metaKey: mac, ctrlKey: !mac, shiftKey: true }),
    },
  );
  if (mac)
    edit.push(separator, {
      label: "Speech",
      submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
    });
  const view: Item[] = [];
  if (!packaged)
    view.push({ role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, separator);
  view.push(
    { role: "resetZoom", accelerator: "CmdOrCtrl+0" },
    { role: "zoomIn", accelerator: "CmdOrCtrl+=" },
    { role: "zoomOut", accelerator: "CmdOrCtrl+-" },
    separator,
    shortcut("Show or Hide Work Panel", "\\"),
    separator,
    { role: "togglefullscreen" },
  );
  menu.push(
    {
      role: "fileMenu",
      submenu: [
        shortcut("New Task", "T"),
        shortcut("New Bot…", "N"),
        separator,
        ...(mac ? [] : [settings, separator]),
        { role: "close" },
        ...quit,
      ],
    },
    { role: "editMenu", submenu: edit },
    { role: "viewMenu", submenu: view },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        shortcut("Keyboard Shortcuts", "/"),
        { label: "Clawtrate Help", click: () => openExternally("https://clawtrate.dev/docs/") },
      ],
    },
  );
  return menu;
}
