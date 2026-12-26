// The files added to a message in the app's window and not sent yet.
import { AttachmentStore, type BridgeCommand } from "@clawtrate/core";
import { ENGINE_ATTACHMENTS } from "@clawtrate/engine-client";
import { randomUUID } from "node:crypto";

/**
 * Holds them with no time limit: each stays until it is sent, taken off or let go with its draft,
 * and what is left goes with the page that added it (`releasePage`).
 */
export const windowFiles = (): AttachmentStore =>
  new AttachmentStore({ newId: randomUUID, ...ENGINE_ATTACHMENTS, ttlMs: Infinity });

/**
 * Answers a window's word about the files it added, which this app holds whichever computer is in
 * use by now: that it still shows them, or, with another computer in use than theirs (`elsewhere`),
 * that it lets them go. Undefined for anything else, which the session answers.
 */
export function answerWaitingFiles(
  command: BridgeCommand,
  store: AttachmentStore,
  elsewhere: (ids: readonly string[]) => boolean,
): { answer: string[] | undefined } | undefined {
  if (command.type === "keepAttachments") return { answer: store.renew(command.attachmentIds) };
  if (command.type !== "releaseAttachments" || !elsewhere(command.attachmentIds)) return undefined;
  store.release(command.attachmentIds);
  return { answer: undefined };
}
