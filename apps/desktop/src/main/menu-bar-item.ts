import type { ComputerActivity } from "@clawtrate/engine";
import { app, Menu, nativeImage, Tray } from "electron";
import { deviceMenus, type DeviceChoice } from "./device-menu.ts";
import { MENU_BAR_IMAGE } from "./menu-bar-image.ts";
import { computerMenuTemplate, menuBarTemplate, type MenuBar } from "./menu-bar.ts";

function createTray(icon: string) {
  if (process.platform === "win32") {
    const tray = new Tray(icon);
    tray.setToolTip("Clawtrate");
    tray.on("click", () => tray.popUpContextMenu());
    return tray;
  }
  const image = nativeImage.createFromBuffer(Buffer.from(MENU_BAR_IMAGE[1], "base64"));
  image.addRepresentation({ scaleFactor: 2, buffer: Buffer.from(MENU_BAR_IMAGE[2], "base64") });
  image.setTemplateImage(true);
  return new Tray(image);
}

type Actions = Parameters<typeof menuBarTemplate>[1] & {
  /** What the computer view's Take control (`true`) and Watching (`false`) do. */
  control(take: boolean): void;
};

/** One item for the app. The local session can start before there is a window or a usual menu. */
export function createMenuBarItem(
  icon: string,
  windowVisible: () => boolean,
  sessionEnded: () => void,
) {
  let tray: Tray | undefined;
  let usual: { bar: MenuBar; actions: Actions } | undefined;
  let device: DeviceChoice | null = null;
  let dockOrigin: string | undefined;
  let current: ComputerActivity | null = null;
  let shown: string | undefined;
  let shownStop: (() => void) | undefined;
  let shownMenu: Menu | undefined;
  /** The person has the menu open. A new one would close it under their hand. */
  let open = false;
  let quitting = false;
  /** This start makes no usual icon (`icon-watch.ts`); the one with Stop comes all the same. */
  let without = false;
  /** The usual icon is made a moment later (`ICON_LATER_MS`); the one with Stop comes at once. */
  let later = false;
  let endPending = false;

  function remove() {
    const previous = tray;
    tray = undefined;
    shown = undefined;
    shownStop = undefined;
    shownMenu = undefined;
    open = false;
    previous?.destroy();
  }

  function refresh() {
    if (quitting) return;
    if (process.platform === "darwin" && !later && dockOrigin !== device?.origin) {
      try {
        app.dock?.setMenu(Menu.buildFromTemplate(deviceMenus("darwin", device, []).dock));
        dockOrigin = device?.origin;
      } catch {
        // A Dock failure must leave the menu bar and its Stop action available.
      }
    }
    try {
      // A visible window can be showing a different bot or another machine.
      const actor = current && (current.kind === "bot" || !windowVisible()) ? current : null;
      if (!actor && (without || later || (!usual && !device))) return remove();
      if (open) return;
      // Two successive sessions can show the same name but have different Stop actions.
      const next = JSON.stringify([usual?.bar, actor, device?.origin]);
      if (next === shown && actor?.stop === shownStop) return;
      const usualLines = usual ? menuBarTemplate(usual.bar, usual.actions) : [];
      const lines = deviceMenus(process.platform, device, usualLines).tray;
      // In a menu that stayed open, Stop is for whichever session has the Mac by then.
      const stop = () => (shownMenu === menu ? current : actor)?.stop();
      // In a menu that stayed open, a press does what it says, while a bot still has the Mac.
      const press = (take: boolean) => {
        if (current?.kind === "bot" && usual?.bar.control) usual.actions.control(take);
      };
      const control = usual?.bar.control && { ...usual.bar.control, press };
      const menu = Menu.buildFromTemplate(
        computerMenuTemplate(actor && { ...actor, stop }, lines, control),
      );
      menu.on("menu-will-show", () => {
        if (shownMenu === menu) open = true;
      });
      menu.on("menu-will-close", () => {
        if (shownMenu !== menu) return;
        open = false;
        // macOS closes the menu before it carries out the line the person chose in it.
        setImmediate(refresh);
      });
      tray ??= createTray(icon);
      if (process.platform === "darwin")
        tray.setTitle(usual?.bar.count ?? "", { fontType: "monospacedDigit" });
      tray.setContextMenu(menu);
      shown = next;
      shownStop = actor?.stop;
      shownMenu = menu;
    } catch {
      // Stop the session if its menu action cannot be shown.
      try {
        remove();
      } finally {
        current?.stop();
      }
    }
  }

  return {
    leaveOut() {
      without = true;
    },
    wait(on: boolean) {
      later = on;
    },
    show(bar: MenuBar | null, actions: Actions, choice: DeviceChoice | null) {
      if (quitting) return;
      device = choice;
      usual = bar ? { bar, actions } : undefined;
      refresh();
    },
    windowChanged() {
      if (current) refresh();
    },
    get active() {
      return current !== null;
    },
    /** There, or made in a moment: the app needs no Dock icon in its place. */
    get present() {
      return tray !== undefined || later;
    },
    /** The Mac host's local callback. Never supplied by the renderer. */
    activity(actor: ComputerActivity | null) {
      if (quitting || process.platform !== "darwin") {
        actor?.stop();
        return;
      }
      const ended = current && !actor;
      current = actor;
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
