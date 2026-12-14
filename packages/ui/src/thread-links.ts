import type { Bot, Task } from "@clawtrate/core";

/** What has become of a thread, on its chip: a few words, never a sentence and never cut. */
export const THREAD_STATE_WORDS = {
  archived: "Archived",
  gone: "No longer there",
  unlinked: "No longer linked",
} as const;

/** A link may open only tasks of the bots shown in the list. */
export function listedThreads(
  listed: readonly Pick<Bot, "id">[],
  tasksByBot: Readonly<Record<string, readonly Task[]>>,
): Task[] {
  return listed.flatMap((bot) => (Object.hasOwn(tasksByBot, bot.id) ? tasksByBot[bot.id]! : []));
}

/** The key of the task whose row this window is dragging, while it does. */
let dragging: string | null = null;

/** The task whose row this window is dragging now, or null: what a drop target reads before a drop. */
export const draggedThread = (): string | null => dragging;

/** A row's drag starts (its task's key) or ends (null). */
export function dragThread(key: string | null): void {
  dragging = key;
}
