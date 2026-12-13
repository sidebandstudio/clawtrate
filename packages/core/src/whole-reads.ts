// Whole reads: how many are in flight at once, and why an answer is not given.

/** Whole reads (`readStepRaw`, `readHistoryItem`, `readApprovalText`) in flight at once; past it one is refused. */
export const MAX_FULL_READS = 4;
/**
 * Why a whole read's answer is not given: the task was closed and opened again, or its history
 * was replaced under the same key, while the read was out.
 */
export const WHOLE_READ_TASK_CHANGED =
  "This conversation changed before the gateway answered. Try again.";
