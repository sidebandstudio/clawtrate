import { HostReplyLost } from "@clawtrate/core";
import { unsure } from "./task-model.ts";

/** Whether a press on a waiting message had no answer: it may have been done all the same. */
export const pressUnanswered = (error: unknown): boolean =>
  error instanceof HostReplyLost || unsure(error);

/** What is said of such a press. */
export const PRESS_UNANSWERED = {
  title: "This may not have gone through.",
  reason: "Look at the message before you press again.",
};
