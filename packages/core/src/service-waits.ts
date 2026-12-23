// What waits for the person from Slack and Discord in a task (#4187), as the task list carries it:
// beside the task's status, since the task itself may be done, running or never started.
import type { ServiceWaitStands, Task, TaskServiceWait } from "./types.ts";

/** Whether it waits for its person: any other is going out, or settled. */
export const waitsForAnswer = (stands: ServiceWaitStands): stands is "start" | "post" =>
  stands === "start" || stands === "post";

/** The id its card and its notification go by. No request of a turn has one like it. */
export const serviceWaitId = (seq: number | ""): string => `service-${seq}`;

/** What waits for the person's answer in the task, oldest first; nothing that is going out. */
export const openServiceWaits = ({
  serviceWaits: waits,
}: Pick<Task, "serviceWaits">): TaskServiceWait[] =>
  (waits ?? []).filter(({ stands }) => waitsForAnswer(stands));

/** Whether the task waits for the person: on a request of its run, or with one of these. */
export const waitsForPerson = (task: Pick<Task, "status" | "serviceWaits">): boolean =>
  task.status === "waiting" || openServiceWaits(task).length > 0;
