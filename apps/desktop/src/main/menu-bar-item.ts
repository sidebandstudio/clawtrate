import type { ComputerActivity } from "@clawtrate/engine";
import { Menu, nativeImage, Tray } from "electron";
import { MENU_BAR_IMAGE } from "./menu-bar-image.ts";
import { computerMenuTemplate, menuBarTemplate, type MenuBar } from "./menu-bar.ts";

function createTray() {
  const image = nativeImage.createFromBuffer(Buffer.from(MENU_BAR_IMAGE[1], "base64"));
  image.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(MENU_BAR_IMAGE[2], "base64") });
  image.setTemplateImage(true);
  return new Tray(image);
}

type Actions = Parameters<typeof menuBarTemplate>[1];

/** One item for the app. The local session can start before there is a window or a usual menu. */
export function createMenuBarItem(windowVisible: () => boolean, sessionEnded: () => void) {
  let tray: Tray | undefined;
  let usual: { bar: MenuBar; actions: Actions } | undefined;
  let current: ComputerActivity | null = null;
  let service = false;
  let shown: string | undefined;
  let shownStop: (() => void) | undefined;
  let quitting = false;
  let endPending = false;

  function remove() {
    const previous = tray;
    tray = undefined;
    shown = undefined;
    shownStop = undefined;
    previous?.destroy();
  }

  function refresh() {
    if (quitting) return;
    try {
      // An open window may be showing the embedded engine, with no way to stop a service bot.
      const actor = current && (service || !windowVisible()) ? current : null;
      if (!actor && !usual) return remove();
      // Two successive sessions can show the same name but have different Stop actions.
      const next = JSON.stringify([usual?.bar, actor]);
      if (next === shown && actor?.stop === shownStop) return;
      const lines = usual ? menuBarTemplate(usual.bar, usual.actions) : [];
      const menu = Menu.buildFromTemplate(computerMenuTemplate(actor, lines));
      tray ??= createTray();
      tray.setTitle(usual?.bar.count ?? "", { fontType: "monospacedDigit" });
      tray.setContextMenu(menu);
      shown = next;
      shownStop = actor?.stop;
    } catch {
      // A session without a window must never continue without a working Stop action.
      try {
        remove();
      } finally {
        current?.stop();
      }
    }
  }

  return {
    show(bar: MenuBar | null, actions: Actions) {
      if (quitting) return;
      usual = bar ? { bar, actions } : undefined;
      refresh();
    },
    windowChanged() {
      if (current) refresh();
    },
    get active() {
      return current !== null;
    },
    get present() {
      return tray !== undefined;
    },
    /** The windowless host's local callback. Never supplied by the renderer. */
    activity(actor: ComputerActivity | null, fromService = false) {
      if (quitting || process.platform !== "darwin") {
        actor?.stop();
        return;
      }
      const ended = current && !actor;
      current = actor;
      service = fromService;
      refresh();
      // A replacement session can arrive in the same call that retired the old one.
      if (ended && !endPending) {
        endPending = true;
        const finish = () => {
          endPending = false;
          if (quitting || current) return;
          if (usual && !tray) refresh();
          sessionEnded();
        };
        // A native menu failure can last through synchronous Stop cleanup. Give only
        // the ordinary menu one more attempt after this turn of the event loop.
        if (usual && !tray) setImmediate(finish);
        else queueMicrotask(finish);
      }
    },
    quit() {
      quitting = true;
      try {
        current?.stop();
      } finally {
        current = null;
        usual = undefined;
        remove();
      }
    },
  };
}
