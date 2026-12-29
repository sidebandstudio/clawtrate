import { HostReplyLost, unansweredSend, unsureSend } from "@clawtrate/core";
import { unsure } from "./task-model.ts";

/**
 * Whether a press on a waiting message had no answer: it may have been done all the same. One that
 * sends says so by its kind, in words of its own.
 */
export const pressUnanswered = (error: unknown): boolean =>
  error instanceof HostReplyLost || unsureSend(error) || unansweredSend(error) || unsure(error);

/** What is said of such a press. */
export const PRESS_UNANSWERED = {
  title: "This may not have gone through.",
  reason: "Look at the message before you press again.",
};
