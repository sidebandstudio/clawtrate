// A waiting message taken out of its chat on the engine, by Edit or by Stop and settle (#5884,
// #6319). A copy is kept with the drafts first, under the id it is taken out by, until it is in the
// box: with the answer lost or the app ended in between, the composer asks for it by that id.

import { randomId, unsureSend, type BridgeCommand, type OutgoingMessage } from "@clawtrate/core";
import { bringBack, type QuotePlace } from "../../../packages/ui/src/quotes.ts";
import type { Pressed } from "./drafts.ts";
import type { Runtime } from "./runtime.ts";

export const NOT_KEPT = "The message couldn't be saved here first, so it stays as it was.";

/**
 * Takes it out for the draft `key`, as it was `pressed` here and as it waits in its chat (`shown`)
 * where those are known, and says what came back and the id its copy is kept under (`putEditBack`).
 * Throws when it stays, and when the answer was lost (`unsureSend`), with its copy left to be asked
 * for.
 */
export async function takeOut(
  { send, drafts }: Pick<Runtime, "send" | "drafts">,
  key: string,
  command: Extract<BridgeCommand, { type: "takeBackMessage" }>,
  pressed: Pressed | null = null,
  shown?: Pick<OutgoingMessage, "createdAt" | "quotes">,
) {
  // Taken out before with its answer lost, and waiting still: again under the same id, which the
  // engine answers once and for all, so there is one copy of it.
  const lost = drafts.lostEdits(key);
  const again = lost.find(({ message }) => message === command.messageId);
  const editId = again?.id ?? randomId();
  const look = await send({ ...command, look: true });
  const at = Date.now();
  const kept = await drafts.keepEdit(key, {
    id: editId,
    message: command.messageId,
    text: pressed?.words ?? look.text,
    chip: pressed?.chip ?? null,
    taskKeys: pressed?.taskKeys ?? look.links ?? [],
    files: look.attachments.map(({ id, fileName, mimeType, sizeBytes }) => ({
      ...{ copy: id, name: fileName, mimeType, bytes: sizeBytes, at },
      engine: true as const,
    })),
    quotes: look.quotes ?? shown?.quotes ?? [],
    ...(look.app && { app: look.app }),
    // An engine that doesn't say: before those taken already, as the newest is taken first.
    at:
      look.at ??
      shown?.createdAt ??
      again?.at ??
      Math.min(at, ...lost.map((each) => each.at ?? at)) - 1,
  });
  if (!kept) throw new Error(NOT_KEPT);
  try {
    return { editId, back: await send({ ...command, editId }) };
  } catch (error) {
    if (again || unsureSend(error)) drafts.editLost(editId);
    else drafts.editEnded(editId);
    throw error;
  }
}

/**
 * The copy `editId` in the box of the draft `key`: words, tasks and files in the write that ends the
 * copy, and its quotes at `place`. False when it was over already.
 */
export function putEditBack(
  { drafts, attached }: Pick<Runtime, "drafts" | "attached">,
  key: string,
  place: QuotePlace,
  editId: string,
): boolean {
  const edit = drafts.editEnded(editId, true);
  if (!edit) return false;
  attached.putBack(
    key,
    edit.files.map(({ copy, name, mimeType, bytes }) => ({
      ...{ id: copy, fileName: name, mimeType, sizeBytes: bytes },
    })),
  );
  // Passages of work stay in its words: the phone sends only quotes of replies.
  bringBack(place, [], edit.quotes);
  return true;
}
