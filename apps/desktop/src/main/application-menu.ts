import type { Input, MenuItemConstructorOptions as Item } from "electron";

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
  run: (shortcut: MenuShortcut) => void,
  openExternally: (url: string) => void,
  /** Edit › Undo, and Cmd/Ctrl+Z: the window runs the Undo it offers, else its own text undo. */
  undo: () => void = () => {},
): Item[] {
  const mac = platform === "darwin";
  const shortcut = (label: string, key: keyof typeof codes): Item => ({
    label,
    accelerator: `CmdOrCtrl+${key}`,
    click: () => run({ key: key.toLowerCase(), code: codes[key], metaKey: mac, ctrlKey: !mac }),
  });
  const settings = shortcut("Settings…", ",");
  const separator: Item = { type: "separator" };
  const menu: Item[] = [];
  if (mac) {
    menu.push({
      role: "appMenu",
      submenu: [
        { role: "about" },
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
      label: "Change Theme…",
      accelerator: "CmdOrCtrl+Shift+Y",
      click: () => run({ key: "Y", code: "KeyY", metaKey: mac, ctrlKey: !mac, shiftKey: true }),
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
    shortcut("Show Work Panel", "\\"),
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
        // Closing the window keeps Clawtrate running on Windows (#5498): Exit quits, as on its icon.
        ...(platform === "win32" ? [separator, { role: "quit", label: "Exit" } as const] : []),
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
