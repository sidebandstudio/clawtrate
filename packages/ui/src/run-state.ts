import { pastFailures, waitsForPerson, type Task } from "@clawtrate/core";
import { unseen, type SeenMap } from "./unread.ts";

// What a chat's mark says, and its bot's: one rule for the Mac's sidebar and the iPhone's lists.

export type RunState =
  | "waiting"
  | "failed"
  | "blocked"
  | "done-with-failures"
  | "working"
  | "stopped"
  | "disconnected"
  | "queued";

/** A task's own state, as its row's mark says it. Opening a task clears done with failures. */
export function taskState(task: Task, seen: SeenMap, onScreenKey: string | null): RunState | null {
  // A run that failed after the one that asks: the question still counts for its bot and Needs you.
  if (task.status === "waiting" && !task.asking?.live && task.lastRun?.status === "failed")
    if (!task.cutOff && task.endedAs !== "time-limit") return "failed";
  if (waitsForPerson(task)) return "waiting";
  // Its computer disconnected first: how the run went isn't known, so it isn't marked as failed.
  if (task.status === "failed" && task.cutOff)
    return task.key !== onScreenKey && unseen(task, seen) ? "disconnected" : null;
  switch (task.status) {
    case "running":
      return "working";
    case "waiting":
    case "failed":
    case "blocked":
      return task.status;
    case "done-with-failures":
    case "stopped":
      // Until the next run, or until the task is opened (conversation.md, section 4).
      return task.key !== onScreenKey && unseen(task, seen) ? task.status : null;
    case "queued":
      return "queued";
    default:
      return null;
  }
}

/** Whether the task's mark stays until it is opened: stopped, done with failures or cut off. */
export const marksUntilRead = (task: Task): boolean =>
  task.status === "stopped" ||
  task.status === "done-with-failures" ||
  (task.status === "failed" && task.cutOff === true);

/** The order of section 4 for the avatar: a queued task counts as idle. */
const URGENCY: RunState[] = [
  "waiting",
  "failed",
  "blocked",
  "done-with-failures",
  "working",
  "disconnected",
  "stopped",
];

/** The most urgent state among `tasks`, a routine's failure before a later good run left out. */
export function urgentState(
  tasks: readonly Task[],
  seen: SeenMap,
  onScreenKey: string | null,
): RunState | null {
  if (tasks.some(waitsForPerson)) return "waiting";
  const past = pastFailures(tasks);
  const states = new Set(
    tasks.filter((task) => !past.has(task.key)).map((task) => taskState(task, seen, onScreenKey)),
  );
  // Failed and blocked share a place; failed is named first.
  return URGENCY.find((state) => states.has(state)) ?? null;
}

/** The creature's pose for a row's state: done with failures is done, a queued task idle. */
export function faceFor(state: RunState | null) {
  if (state === "done-with-failures") return "done";
  if (state === null || state === "queued") return "idle";
  if (state === "disconnected") return "stopped";
  return state;
}

/** How a state is spoken in a row's name. */
export const STATE_WORDS: Record<RunState, string> = {
  waiting: "waiting for you",
  failed: "a run failed",
  blocked: "blocked",
  "done-with-failures": "done with failures",
  working: "working",
  stopped: "stopped",
  disconnected: "disconnected",
  queued: "queued",
};

/** How a task's state ends its row's accessible name (conversation.md, section 20). */
export const SPOKEN: Record<RunState, string> = {
  working: ", working",
  waiting: ", needs you",
  blocked: ", blocked",
  failed: ", last run failed",
  "done-with-failures": ", done with failures",
  stopped: ", stopped",
  disconnected: ", disconnected",
  queued: ", queued",
};
