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

/** Whether its last run failed, also while its message waits to go again at a plan's reset. */
export const lastRunFailed = (task: Pick<Task, "status" | "waitsForReset">): boolean =>
  task.status === "failed" || task.waitsForReset === true;

/**
 * A restart ends work, approvals and the chance to give a hidden answer. Ordinary questions
 * stay open without their run.
 */
export const endsWithEngine = (
  task: Pick<Task, "status" | "asking" | "liveHiddenQuestion" | "liveApproval">,
): boolean =>
  task.status === "running" ||
  (task.status === "waiting" &&
    (task.liveHiddenQuestion === true ||
      task.liveApproval === true ||
      (task.asking?.live === true && task.asking.kind === "approval")));

/** Whether the task waits for the person: on a request of its run, or with one of these. */
export const waitsForPerson = (task: Pick<Task, "status" | "serviceWaits">): boolean =>
  task.status === "waiting" || openServiceWaits(task).length > 0;
