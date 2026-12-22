import type { RoutineRun } from "@clawtrate/core";

export type RoutinesMode = "list" | "day" | "3day" | "week" | "history";

/** Where the view is: its mode and bot, and the routine and run open in it. */
export type RoutinesNav = {
  mode: RoutinesMode;
  bot: string | null;
  routine: string | null;
  /**
   * A run of the open routine: the one chosen on its page, or the one a row in
   * the rail names by its start, until its read finds it and it is bound.
   */
  run: RoutineRun | { runAt: number } | null;
};

export const ROUTINES_HOME: RoutinesNav = { mode: "list", bot: null, routine: null, run: null };
