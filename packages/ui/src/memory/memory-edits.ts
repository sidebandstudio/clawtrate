import {
  gatewayStamp,
  type ClawtrateBridge,
  type ConnectionState,
  type MemoryCut,
  type MemoryEntry,
  type MemoryScope,
} from "@clawtrate/core";
import { featureUpdateWords } from "../feature-update-words.ts";
import { machineName } from "../format.ts";

/** A stored edit keeps no source (null). An older draft without one began as plain words and can only be copied. */
export type MemoryDraft =
  | { item: MemoryEntry; text: string; source?: string | null }
  | { scope: "personal" | "bot"; text: string };

export const sameItem = (a: MemoryEntry, b: MemoryEntry) =>
  a.id === b.id && a.revision === b.revision;

export const engineTooOld = (connection: ConnectionState) =>
  featureUpdateWords("memory", machineName(connection)).line;

/** A profile has no bot. An edit stays with the item and file version the person saw. */
export function memoryEdits(
  invoke: ClawtrateBridge["invoke"],
  botId: string | null,
  connection: ConnectionState,
) {
  const stamp = gatewayStamp(connection);
  const listed = ({ id, revision, entryId }: MemoryEntry) => {
    if (revision === undefined) throw new Error(engineTooOld(connection));
    return { botId, id, revision, ...(entryId === undefined ? {} : { entryId }), stamp };
  };
  const add = (scope: MemoryScope, text: string, taskId?: string, typed: { typed?: true } = {}) =>
    botId === null
      ? invoke({ type: "addProfileItem", text, ...typed, stamp })
      : invoke({
          type: "addMemoryItem",
          botId,
          scope,
          ...(taskId === undefined ? {} : { taskId }),
          text,
          ...typed,
          stamp,
        });

  return {
    async edit(item: MemoryEntry) {
      const { text } = await invoke({ type: "readMemoryItemSource", ...listed(item) });
      const source = text.replace(/\r\n?/g, "\n");
      return { item, source, text: source };
    },
    async save(draft: MemoryDraft) {
      if ("scope" in draft) return add(draft.scope, draft.text, undefined, { typed: true });
      await invoke({ type: "editMemoryItemSource", ...listed(draft.item), text: draft.text });
    },
    async forget(item: MemoryEntry) {
      if (item.revision !== undefined) {
        const cut = await invoke({ type: "removeMemoryItem", ...listed(item) });
        return { item, cut, words: wordsOf(cut) };
      }
      // An older engine goes by the id alone, and Undo there adds the words again.
      const removal = { id: item.id, text: null, stamp };
      await (botId === null
        ? invoke({ type: "changeProfileItem", ...removal })
        : invoke({ type: "changeMemoryItem", botId, ...removal }));
      return { item, cut: null, words: item.text };
    },
    putBack({ item, cut }: { item: MemoryEntry; cut: MemoryCut | null }) {
      return cut
        ? invoke({ type: "putMemoryItemBack", botId, ...cut, stamp })
        : add(item.scope, item.text, item.taskId);
    },
  };
}

/** What the engine's client says of a write refused because its file changed. */
const FILE_CHANGED = "This file changed since it was read.";

/** Why it wasn't put back: `error`, or when `whose` file changed before Undo, that. */
export const notPutBack = (error: string, whose: string) =>
  error === FILE_CHANGED
    ? `${whose} changed in the meantime, so this note wasn't put back. You can still copy it.`
    : error;

/** Its words without the list mark, as an editor has them. */
export const wordsOf = (cut: MemoryCut) => cut.text.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "");

/** Whose memory an item is in, at the start of a sentence. */
export const whoseMemory = (scope: string, bot: string | null | undefined) =>
  scope === "personal" ? "Your profile" : `${bot ?? "The bot"}'s memory`;
