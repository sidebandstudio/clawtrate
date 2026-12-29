// What a chat's waiting messages do (conversation.md, section 15, "The shelf"; F-061, F-280,
// F-281, F-421): Sends when it's done, Tell it now, a steer into the run, and Cancel, with Edit
// on the engine; Held, Edit and Cancel; Not sent, Send and Remove; Couldn't start, Try again and
// Delete (presentation/outbox.ts). Each is
// core's command, and acts only where the chat is: on the gateway it was opened on
// (`useOpenedOn`), with the chat still on screen and in front, once per press; one that sends or
// takes a message back, also once the list came from that gateway (`sendWait`) and with write
// held. Cancel, Remove and Delete send nothing, so they need neither, as where the connection
// doesn't write. Edit puts the message back as Send was pressed for it, its words, chip, files and
// reply (`Drafts.pressed`), and only into an empty field: one that holds anything keeps it, the
// message stays, and its row says so. Its files are copied before it is taken back, so a failed
// copy leaves it as it was, and all of it comes back at once, so Send never goes with part of it.
// On the engine it comes back by the engine client's take back, with the tasks it links, from a
// copy kept first (`Drafts.keepEdit`), which a lost answer leaves for the composer to ask for.
// A reply named from history is scrubbed, as shown and as VoiceOver reads it. A refusal is said
// under its message and by VoiceOver, scrubbed.

import {
  gatewayStamp,
  randomId,
  unsureSend,
  type ConnectionState,
  type GatewayStamp,
  type Transcript,
} from "@clawtrate/core";
import * as Haptics from "expo-haptics";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState } from "react-native";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { scrubText } from "../presentation/action-details.ts";
import { elsewhere, refusalWords, sendWait, waitWords } from "../presentation/composer.ts";
import { useCurrent } from "../presentation/kept.ts";
import { replyTarget, type ReplyTarget } from "../presentation/message-actions.ts";
import { takesAway, type MessageCommand } from "../presentation/outbox.ts";
import { TASK_ACTION_WORDS } from "../presentation/task-actions.ts";
import { returnedDraft } from "../drafts.ts";
import { SECRET_IN_BOX } from "../question-drafts.ts";
import { useRuntime } from "../runtime.ts";

export const SHELF_WORDS = {
  /** Edit with something in the field: nothing moves. */
  notEmpty: "The field already has something in it. Send or clear it, then Edit.",
  /** Edit couldn't copy the message's files to the app's own: it stays as it was. */
  notCopied: "Its files couldn't be copied here to edit, so the message stays as it was.",
  /** Edit couldn't keep a copy of the message first: it stays as it was. */
  notKept: "It couldn't be saved here to edit, so the message stays as it was.",
  /** Edit of a reply while a question holds the field, which would hide what it answers. */
  questionOpen: "A question is open. Answer it, then Edit this reply.",
} as const;

export type Shelf = {
  /** A press on a waiting message's button. */
  act: (messageId: string, command: MessageCommand) => void;
  /** Why the last press on each message did nothing, until the next. */
  notes: ReadonlyMap<string, string>;
};

export function useShelf(chat: {
  taskKey: string;
  transcript: Transcript | undefined;
  botName: string;
  connection: ConnectionState;
  /** The gateway the chat was opened on (`useOpenedOn`). */
  opened: GatewayStamp;
  /** The reply chosen in the composer: with one, the field isn't empty. */
  replying: ReplyTarget | null;
  /** The composer can show a reply's parent: Edit puts a reply back only then. */
  replies: boolean;
  /** Edit put a message back: its reply, if it had one; the focus goes to the field. */
  onEdited: (quote: ReplyTarget | null) => void;
  /** What Edit put back was set aside for an answer, not in the field (`Drafts.setAside`). */
  onAside: () => void;
}): Shelf {
  const { client, send, redact, drafts, attached, engine } = useRuntime();
  const [notes, setNotes] = useState<ReadonlyMap<string, string>>(() => new Map());
  // A note goes with its message.
  const held = (id: string) => !!chat.transcript?.outbox.some((each) => each.id === id);
  if (![...notes.keys()].every(held)) setNotes(new Map([...notes].filter(([id]) => held(id))));
  // The chat as it is now, for a press whose answer comes later.
  const latest = useRef(chat);
  useLayoutEffect(() => {
    latest.current = chat;
  });
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The messages a press is under way for: another press on one does nothing.
  const busy = useRef(new Set<string>());

  const note = (id: string, words: string | null) => {
    if (!mounted.current) return;
    setNotes((all) => {
      const next = new Map(all);
      if (words === null) next.delete(id);
      else next.set(id, words);
      return next;
    });
    if (words !== null)
      AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
  };

  /** Edit: the message back in the field as Send was pressed for it, if the field is empty. */
  const edit = async (messageId: string) => {
    const now = latest.current;
    const key = drafts.place(now.connection, now.taskKey).key;
    if (drafts.secret(key)) return note(messageId, SECRET_IN_BOX);
    const empty =
      drafts.get(key).trim() === "" &&
      drafts.chip(key) === null &&
      drafts.taskKeys(key).length === 0 &&
      attached.get(key).length === 0 &&
      now.replying === null;
    if (!empty) return note(messageId, SHELF_WORDS.notEmpty);
    const replyToId = now.transcript?.outbox.find((each) => each.id === messageId)?.replyToId;
    const pressed = drafts.pressed(messageId);
    if ((replyToId || pressed?.quote) && !now.replies)
      return note(messageId, SHELF_WORDS.questionOpen);
    // Ready before the message is taken back: its files, copied to the app's own, so a copy that
    // fails leaves the message with them.
    // On the engine only a message without files offers Edit (outbox.ts).
    const files = engine ? [] : client.peekTakeBack(now.taskKey, messageId).attachments;
    const copies = await attached.copy(files).catch(() => {
      throw new Error(SHELF_WORDS.notCopied);
    });
    // The chat may have gone, left the front or moved to another gateway while they were copied:
    // the message stays held, as a press then would have left it.
    const state = client.store.get();
    const waits = sendWait(now.opened, state);
    if (
      !mounted.current ||
      AppState.currentState !== "active" ||
      waits ||
      !canOperate(state.connection)
    ) {
      copies.discard();
      if (waits) return note(messageId, waitWords(waits, state.connection));
      return;
    }
    const taking = { type: "takeBackMessage", key: now.taskKey, messageId } as const;
    // On the engine its copy is kept first, and it is taken out under an id of its own (#5884):
    // with the answer lost, the composer asks for it under that id once the chat is back.
    const editId = engine ? randomId() : undefined;
    if (editId) {
      const look = await send({ ...taking, look: true });
      const kept = await drafts.keepEdit(key, {
        id: editId,
        message: messageId,
        text: pressed?.words ?? look.text,
        chip: pressed?.chip ?? null,
        taskKeys: pressed?.taskKeys ?? look.links ?? [],
        ...(look.app && { app: look.app }),
      });
      if (!kept) throw new Error(SHELF_WORDS.notKept);
    }
    const back = await send({ ...taking, ...(editId && { editId }) }).catch((error: unknown) => {
      copies.discard();
      if (editId && unsureSend(error)) return drafts.editLost(editId);
      if (editId) drafts.editEnded(editId);
      throw error;
    });
    if (!back) return;
    // A message this composer didn't send comes back as its words, with the reply history shows,
    // scrubbed as it is shown and read, its id kept.
    const words = pressed?.words ?? back.text;
    const chip = pressed?.chip ?? null;
    const named =
      !pressed && replyToId && now.transcript
        ? replyTarget(now.transcript, replyToId, now.botName)
        : null;
    const quote = named
      ? { ...named, sender: scrubText(named.sender, redact), text: scrubText(named.text, redact) }
      : (pressed?.quote ?? null);
    // All of it at once, so Send never goes with part of it; anything typed meanwhile stays after it,
    // and a reply chosen meanwhile stays the reply.
    if (mounted.current) latest.current.onEdited(latest.current.replying === null ? quote : null);
    copies.keep(key, back.attachments);
    // The copy goes as its words land, in one write: an app that ends between two would bring them
    // back again.
    if (editId) {
      if (drafts.editEnded(editId, true) && drafts.setAside(key) && mounted.current)
        latest.current.onAside();
      return;
    }
    const put = returnedDraft(
      { text: drafts.get(key), chip: drafts.chip(key), app: drafts.app(key) },
      [{ words, chip, app: back.app ?? null }],
    );
    // A message this composer didn't send keeps the tasks it links, which the engine took off its
    // words.
    const linked = pressed?.taskKeys ?? back.links;
    drafts.set(
      key,
      put.text,
      put.chip,
      linked && [...new Set([...linked, ...drafts.taskKeys(key)])],
      undefined,
      put.app ?? null,
    );
  };

  const act = (messageId: string, command: MessageCommand) => {
    if (busy.current.has(messageId) || !mounted.current || AppState.currentState !== "active")
      return;
    const now = latest.current;
    const state = client.store.get();
    const sends = !takesAway(command);
    const waits = sends
      ? sendWait(now.opened, state)
      : elsewhere(now.opened, gatewayStamp(state.connection))
        ? "elsewhere"
        : null;
    if (waits) return note(messageId, waitWords(waits, state.connection));
    if (sends && !canOperate(state.connection))
      return note(messageId, TASK_ACTION_WORDS.connectionChanged);
    note(messageId, null);
    busy.current.add(messageId);
    const resend = command === "retryMessage" || command === "sendQueuedNow";
    void (
      command === "takeBackMessage"
        ? edit(messageId)
        : send({ type: command, key: now.taskKey, messageId })
    )
      .then(() => {
        if (resend && mounted.current)
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      })
      .catch((error: unknown) => {
        note(messageId, refusalWords(error, redact));
        if (resend && mounted.current)
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      })
      .finally(() => busy.current.delete(messageId));
  };

  // One object for the rows the chat keeps from draw to draw, reading this draw (`useCurrent`).
  return useCurrent<Shelf>({ act, notes })!;
}
