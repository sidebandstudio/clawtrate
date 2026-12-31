// What stands on the screen while a start takes long (#5901). After some updates the engine copies its
// whole record and changes it before it opens, and Clawtrate's own window comes only after that.
import type { BrowserWindow } from "electron";
import { showSmallWindow, smallWindowOptions, smallWindowPage } from "./small-window.ts";

export const STARTING_TITLE = "Getting your chats ready";
export const STARTING_TEXT =
  "This can take a few minutes after an update. Your chats are safe. Please keep Clawtrate open.";

/**
 * A start that is through by then shows none, as an ordinary one is. One that changes the record
 * stays closed five seconds after it (`CLOSED_MS` in the engine), so its window never just flashes.
 */
export const SLOW_START_MS = 3_000;

export const startingOptions = (dark: boolean) => smallWindowOptions(STARTING_TITLE, dark);

/** The page, with `icon`, a PNG, in it. */
export const startingPage = (icon: Buffer): string =>
  smallWindowPage(icon, STARTING_TITLE, STARTING_TEXT);

export interface SlowStart {
  /** The person opened Clawtrate: a slow start is shown to them, or comes to the front again. */
  opened(): void;
  /** One try of the start. When it fails the window goes, before anything says why. */
  during<T>(attempt: () => Promise<T>): Promise<T>;
  /** The start is through: none opens any more, and one that stands goes as `own` is shown. */
  through(own: BrowserWindow | null): void;
  /** Whether the window was up in this start, which isn't through yet. */
  shown(): boolean;
}

/**
 * Follows a start from now on. `open` makes the window that `showSmallWindow` fills. A first start
 * has no record (`hasRecord`), so no chats to get ready: it shows none, however long it takes.
 * `inFront`: whether the person is in Clawtrate. Who went on in another app meanwhile stays there.
 */
export function slowStart(
  open: () => BrowserWindow,
  icon: string,
  ending: () => boolean,
  hasRecord: boolean,
  inFront: () => boolean,
): SlowStart {
  let wanted = false;
  let slow = false;
  let over = false;
  let shown = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let up: { win: BrowserWindow; away: () => void } | null = null;
  const look = () => {
    if (!hasRecord || over || !slow || !wanted || ending()) return;
    if (up) return void (up.win.isVisible() && up.win.show());
    let win: BrowserWindow | undefined;
    try {
      win = open();
      shown = true;
      up = { win, away: showSmallWindow(win, startingPage, icon, ending, inFront) };
    } catch (error) {
      // What only speaks of the start never ends it.
      console.warn(`[start] ${error instanceof Error ? error.message : String(error)}`);
      win?.destroy();
    }
  };
  const away = () => {
    clearTimeout(timer);
    timer = undefined;
    slow = false;
    const was = up;
    up = null;
    if (was && !was.win.isDestroyed()) was.away();
  };
  const wait = () => {
    timer = setTimeout(() => {
      slow = true;
      look();
    }, SLOW_START_MS);
  };
  wait();
  return {
    opened() {
      wanted = true;
      look();
    },
    async during(attempt) {
      // Tried again after a failure: its wait begins anew.
      if (timer === undefined && !over) wait();
      try {
        return await attempt();
      } catch (error) {
        away();
        throw error;
      }
    },
    through(own) {
      over = true;
      if (!up || !own || own.isDestroyed()) return away();
      own.once("show", away);
      own.once("closed", away);
    },
    shown: () => shown && !over,
  };
}
