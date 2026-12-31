// Opening Bring your bots over from elsewhere: a machine's page in Settings. The shell takes it.
import type { ConnectionState } from "@clawtrate/core";

/** Whether this person is offered it: on a machine's page in Settings, and in Search. */
export const offersBringOver = (connection: ConnectionState) =>
  connection.canManage && connection.ownersAlone !== true;

let handler: (() => void) | null = null;

/** How the shell takes a request to open the sheet; returns the way to forget it. */
export function setBringOverHandler(take: () => void): () => void {
  handler = take;
  return () => {
    if (handler === take) handler = null;
  };
}

/** Opens the sheet at its sources; false when no shell takes it. */
export function requestBringOver(): boolean {
  if (!handler) return false;
  handler();
  return true;
}
