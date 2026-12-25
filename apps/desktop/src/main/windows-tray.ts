// Clawtrate in Windows' notification area while it runs (#5498): a press on its icon opens the window,
// and its menu has Open Clawtrate and Exit. Only Exit quits. The Mac's menu bar item is
// menu-bar-item.ts.

import { Menu, nativeImage, screen, Tray, type MenuItemConstructorOptions } from "electron";

export type TrayActions = { open(): void; exit(): void };

export const windowsTrayTemplate = (actions: TrayActions): MenuItemConstructorOptions[] => [
  { label: "Open Clawtrate", click: actions.open },
  { type: "separator" },
  { label: "Exit", click: actions.exit },
];

/**
 * Puts the icon, `icon` at the size of a small icon on the main display, in the notification area.
 * What it returns takes it away. Null when Electron couldn't make it, or the picture couldn't be
 * read: with no icon, closing the window has to quit. When Windows itself refuses the icon, as a
 * shell with no notification area does, Electron only logs it and this can't tell.
 */
export function showWindowsTray(icon: string, actions: TrayActions): (() => void) | null {
  let tray: Tray | undefined;
  try {
    const size = Math.round(16 * screen.getPrimaryDisplay().scaleFactor);
    const picture = nativeImage.createFromPath(icon);
    if (picture.isEmpty()) return null;
    tray = new Tray(picture.resize({ width: size, height: size, quality: "best" }));
    tray.setToolTip("Clawtrate");
    tray.setContextMenu(Menu.buildFromTemplate(windowsTrayTemplate(actions)));
  } catch {
    tray?.destroy();
    return null;
  }
  const shown = tray;
  shown.on("click", actions.open);
  return () => {
    if (!shown.isDestroyed()) shown.destroy();
  };
}
