import { type CatalogModel } from "./accounts.ts";

export type TaskModelTarget = { key: string; botId: string; sessionId: string | null };
/** `fastMode`: the task's fast mode switch, written as pressed, `true` or `false`. */
export type TaskModelPatch = {
  model?: string | null;
  thinkingLevel?: string | null;
  fastMode?: boolean;
};
export type TaskModelReceipt = { at: number; patch: TaskModelPatch; previousEffort: string | null };
export type TaskModels = { status: "ready"; models: CatalogModel[] } | { status: "unsupported" };

/** A task's model change whose fresh read couldn't tell whether a turn runs: nothing was written. */
export const TASK_TURN_UNREAD =
  "Couldn't read whether this task's turn has ended. Nothing was changed.";
