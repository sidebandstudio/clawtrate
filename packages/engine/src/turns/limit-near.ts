/** How long before its time limit a run says that it comes. */
export const LIMIT_SAID_FROM_MS = 5 * 60_000;

/**
 * The tasks whose run the time limit stops soon, each with the whole minutes left, and each change
 * of them. Never in the record, so a restart ends it: the next check says it again.
 */
export interface LimitNear {
  minutes(taskId: string): number | undefined;
  set(taskId: string, minutes: number | undefined): void;
  subscribe(listener: () => void): () => void;
}

export function limitNear(): LimitNear {
  const tasks = new Map<string, number>();
  const listeners = new Set<() => void>();
  return {
    minutes: (taskId) => tasks.get(taskId),
    set(taskId, minutes) {
      if (minutes === tasks.get(taskId)) return;
      if (minutes === undefined) tasks.delete(taskId);
      else tasks.set(taskId, minutes);
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
