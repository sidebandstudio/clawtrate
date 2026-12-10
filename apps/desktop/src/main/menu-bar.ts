// Bots on this Mac keep working with the window closed: while the app works with this Mac's own
// engine, closing its last window leaves Clawtrate in the macOS menu bar, its engine running,
// with how many bots are working. With bots on another computer, closing the window closes the
// app, and there is no menu bar item. Windows and Linux quit when their last window closes.

import type { ClawtrateState } from "@clawtrate/core";

/** What a line of the menu does when chosen. */
export type MenuBarAction = "open" | "quit";

export type MenuBarLine =
  | { kind: "state"; label: string }
  | { kind: "separator" }
  | { kind: "action"; label: string; action: MenuBarAction };

/** The menu bar item: the count beside its image ("" for none) and its menu. */
export type MenuBar = { count: string; lines: MenuBarLine[] };

/** The state the decisions read: the engine's, or null when the app runs on no engine. */
type Engine = Pick<ClawtrateState, "connection" | "tasksByBot"> | null;

/**
 * Whether the app keeps running when its last window closes, rather than quitting: while bots
 * live on this Mac, on macOS, where the app works with its own engine, not another computer's.
 */
export function staysOnLastClose(platform: string, engine: Engine): boolean {
  return (
    platform === "darwin" && engine !== null && engine.connection.otherComputer?.current !== true
  );
}

/** How many bots are working: a bot counts while one of its tasks has a turn running. */
export function workingBots(engine: NonNullable<Engine>): number {
  return Object.values(engine.tasksByBot).filter((tasks) =>
    tasks.some((task) => task.status === "running"),
  ).length;
}

/** The menu bar item while bots live on this Mac; null otherwise. */
export function menuBarOf(platform: string, engine: Engine): MenuBar | null {
  if (!staysOnLastClose(platform, engine)) return null;
  const working = workingBots(engine!);
  return {
    count: working > 0 ? String(working) : "",
    lines: [
      // The first line always says the state, so Quit's "stop bots" never reads as a surprise.
      {
        kind: "state",
        label:
          working === 0
            ? "No bots working right now"
            : `${working} ${working === 1 ? "bot" : "bots"} working on this Mac`,
      },
      { kind: "separator" },
      { kind: "action", label: "Open Clawtrate", action: "open" },
      { kind: "action", label: "Quit and stop bots on this Mac", action: "quit" },
    ],
  };
}
