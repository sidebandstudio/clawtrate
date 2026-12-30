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
