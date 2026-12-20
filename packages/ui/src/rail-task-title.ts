// What the rail calls a task, wherever the rail names one.

import type { Task } from "@clawtrate/core";

/** The bot's own conversation reads "Main", whatever the engine or gateway titled it. */
export const railTaskTitle = (task: Pick<Task, "isMain" | "title">): string =>
  task.isMain ? "Main" : task.title;
