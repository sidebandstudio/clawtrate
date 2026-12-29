// What stands on the screen while a start takes long (#5901). After some updates the engine copies its
// whole record and changes it before it opens, and Clawtrate's own window comes only after that.
import type { BrowserWindow } from "electron";
import type { StartStep } from "@clawtrate/engine";
import {
  showSmallWindow,
  smallWindowOptions,
  smallWindowPage,
  type SmallWindow,
} from "./small-window.ts";

export const STARTING_TITLE = "Getting your chats ready";
export const STARTING_TEXT =
  "This can take a few minutes after an update. Your chats are safe. Please keep Clawtrate open.";

/** What the engine is doing to the record, while it does it and as it says so itself. */
export const STEP_LINES: Readonly<Record<StartStep, string>> = {
  copying: "Making a copy of your chats",
  updating: "Updating your chats",
  checking: "Checking that your chats open",
};

/** A start that is through by then shows none, as an ordinary one is. */
export const SLOW_START_MS = 3_000;
/**
 * The same for a start that changes the record, which is never an ordinary one, from when the app's
 * process began: the person waits since then. The engine's first word may come later still.
 */
export const CHANGING_START_MS = 1_000;
/** Such a start's window stays this long at least, so it never just flashes. */
export const SHOWN_MS = 1_000;

export const startingOptions = (dark: boolean) => smallWindowOptions(STARTING_TITLE, dark);

/** The page, with `icon`, a PNG, in it. */
export const startingPage = (icon: Buffer): string =>
  smallWindowPage(icon, STARTING_TITLE, STARTING_TEXT, STEP_LINES);

export interface SlowStart {
  /** The person opened Clawtrate: a slow start is shown to them, or comes to the front again. */
  opened(): void;
  /** What the engine says it is doing to the record; null once it does none of it. */
  step(step: StartStep | null): void;
  /**
   * The app's own window can show. Settles once one that speaks of a changed record has stood for
   * `SHOWN_MS`; at once without. One not up yet goes, so that it doesn't come up only to go.
   */
  seen(): Promise<void>;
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
 * `age`: how long the app's process has run, by a clock no change of the time moves.
 */
export function slowStart(
  open: () => BrowserWindow,
  icon: string,
  ending: () => boolean,
  hasRecord: boolean,
  inFront: () => boolean,
  age = 0,
): SlowStart {
  let wanted = false;
  let slow = false;
  let over = false;
  let shown = false;
  let early: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The record is being changed: its window comes sooner. */
  let changing = false;
  /** `CHANGING_START_MS` of this try are over. */
  let soon = false;
  let step: StartStep | null = null;
  /** Settles once the window has been up for `SHOWN_MS`; undefined until it is up. */
  let stood: Promise<void> | undefined;
  let up: ({ win: BrowserWindow } & SmallWindow) | null = null;
  const look = () => {
    if (up || !hasRecord || over || !(slow || (soon && changing)) || !wanted || ending()) return;
    let win: BrowserWindow | undefined;
    try {
      win = open();
      shown = true;
      const onShown = () => {
        stood = new Promise((resolve) => setTimeout(resolve, SHOWN_MS));
      };
      up = { win, ...showSmallWindow(win, startingPage, icon, ending, inFront, onShown) };
      if (step !== null) up.say(step);
    } catch (error) {
      // What only speaks of the start never ends it.
      console.warn(`[start] ${error instanceof Error ? error.message : String(error)}`);
      win?.destroy();
    }
  };
  const away = () => {
    clearTimeout(early);
    clearTimeout(timer);
    timer = undefined;
    slow = soon = changing = false;
    step = null;
    stood = undefined;
    const was = up;
    up = null;
    if (was && !was.win.isDestroyed()) was.away();
  };
  const wait = (ran = 0) => {
    early = setTimeout(
      () => {
        soon = true;
        look();
      },
      CHANGING_START_MS - Math.min(Math.max(ran, 0), CHANGING_START_MS),
    );
    timer = setTimeout(() => {
      slow = true;
      look();
    }, SLOW_START_MS);
  };
  wait(age);
  return {
    opened() {
      wanted = true;
      // Only this brings it to the front: no timer takes the keyboard from another app.
      if (up && !over && !ending() && up.win.isVisible()) up.win.show();
      look();
    },
    step(now) {
      if (over || now === step) return;
      step = now;
      if (now !== null) changing = true;
      if (up) up.say(now);
      else look();
    },
    async seen() {
      if (up && stood === undefined) away();
      else if (changing) await stood;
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
