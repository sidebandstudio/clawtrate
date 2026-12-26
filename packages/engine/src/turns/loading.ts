/**
 * The tasks whose turn waits for its program to load the tools the person added to it
 * (`LoadingEvent`), and each change of them. Never in the record, so a restart ends it.
 */
export interface LoadingTasks {
  has(taskId: string): boolean;
  set(taskId: string, loading: boolean): void;
  subscribe(listener: () => void): () => void;
}

export function loadingTasks(): LoadingTasks {
  const tasks = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    has: (taskId) => tasks.has(taskId),
    set(taskId, loading) {
      if (loading === tasks.has(taskId)) return;
      if (loading) tasks.add(taskId);
      else tasks.delete(taskId);
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
