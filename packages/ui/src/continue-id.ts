// What Continue sends on a run that a restart cut off, and the id it goes under (`useContinue`).
import { sha256Hex, utf8Bytes } from "@clawtrate/core";

export const CONTINUE_TEXT = "Go on where you left off. Check what is already done first.";

/**
 * The id the run's `attempt` goes under, in the form of a new message's own (`newSendId`), as it is
 * one: never that of a message sent again (`sendAgainId`).
 */
export function continueId(runId: string, attempt: number): string {
  const hex = sha256Hex(utf8Bytes(`continue:${runId}:${attempt}`));
  return `message-send:${hex.slice(0, 12)}4${hex.slice(13, 16)}8${hex.slice(17, 32)}`;
}
