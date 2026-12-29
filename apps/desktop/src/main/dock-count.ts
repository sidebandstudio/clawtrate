// The number on the Dock icon while Clawtrate has no window (#7266): after an update that brings it
// back closed, and once a window has gone. A window's page counts for itself, by the same rule.
import { countedFrom, countsWithoutWindow, type ClawtrateState } from "@clawtrate/core";

export interface DockCount {
  /** The state has changed. */
  look(): void;
  /** A window's page gave its number: it counts from now on. */
  page(count: number): void;
  /** No window is there any more: the app counts again. */
  windowGone(): void;
}

/** `hasWindow`: one is there already, whose page is about to give its first number. */
export function dockCount(
  state: () => ClawtrateState,
  set: (count: number) => void,
  hasWindow: boolean,
): DockCount {
  let counting = !hasWindow;
  // The icon starts with none.
  let shown = 0;
  let counts = new Map<string, number>();
  /** What the last count was made of: most changes are a chat's words, and count for nothing. */
  let from: unknown[] | null = null;
  const look = () => {
    if (!counting) return;
    const now = state();
    const made = countedFrom(now);
    if (from?.length === made.length && made.every((each, at) => each === from![at])) return;
    from = made;
    counts = countsWithoutWindow(now, counts);
    let count = 0;
    for (const n of counts.values()) count += n;
    if (count === shown) return;
    shown = count;
    set(count);
  };
  look();
  return {
    look,
    page(count) {
      counting = false;
      // The page sends a total. Only carry it across a reconnect if it names one source.
      counts.clear();
      const { botHomes, botHomeId } = state();
      const connected = botHomes?.filter((home) => home.connected && !home.ended);
      if (!connected || connected.length === 1)
        counts.set(connected?.[0]?.id ?? botHomeId ?? "", count);
      shown = count;
      set(count);
    },
    windowGone() {
      counting = true;
      from = null;
      look();
    },
  };
}
