import { createHash } from "node:crypto";
import type { SentFor } from "../types.ts";

/**
 * What a turn of the task runs on, as one word (`Turn.runsOn`): the same for two of its turns only
 * when the computer, agent, subscription, model, effort and speed all are.
 */
export const runsOnOf = (taskId: string, on: SentFor): string => {
  const { agent, subscription, worksOn, model, effort, fast } = on;
  const said = JSON.stringify([taskId, agent, subscription, worksOn, model, effort, fast]);
  return createHash("sha256").update(said).digest("hex").slice(0, 16);
};

/**
 * Whether what a message is `sent` for isn't what the task's running turn `began` on, model and
 * effort included: it never joins that turn. False where either isn't known.
 */
export const onAnother = (
  taskId: string,
  sent: SentFor | undefined,
  began: SentFor | undefined,
): boolean =>
  sent !== undefined && began !== undefined && runsOnOf(taskId, sent) !== runsOnOf(taskId, began);
