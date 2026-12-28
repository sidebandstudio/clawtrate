// What the rail calls a task, wherever the rail names one.

import type { Task } from "@clawtrate/core";

/** The bot's own conversation reads "Main", whatever the engine or gateway titled it. */
export const railTaskTitle = (task: Pick<Task, "isMain" | "title">): string =>
  task.isMain ? "Main" : task.title;

/** After a team changes how it shares messages, two chats can have the same name. */
export function railTaskTitles(tasks: readonly Task[]) {
  const routes = { lead: new Set<string>(), open: new Set<string>() };
  const key = (task: Task) => JSON.stringify([task.teamChat?.teamId, task.title]);
  for (const task of tasks) {
    if (task.teamChat && !task.isMain) routes[task.teamChat.route].add(key(task));
  }
  return (task: Task): string => {
    if (!task.teamChat || task.isMain) return railTaskTitle(task);
    const lead = task.teamChat.route === "lead";
    if (!(lead ? routes.open : routes.lead).has(key(task))) return task.title;
    return `${lead ? "Through the lead" : "Team chat"} · ${task.title}`;
  };
}
