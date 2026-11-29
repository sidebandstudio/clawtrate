// What a chat's waiting messages do (conversation.md, section 15, "The shelf"; F-061, F-280,
// F-281, F-421): Queued, Send now, a steer into the run, and Cancel; Held, Edit and Cancel; Not
// sent, Send and Remove; Couldn't start, Try again and Delete (presentation/outbox.ts). Each is
// core's command, and acts only where the chat is: on the gateway it was opened on
// (`useOpenedOn`), with the chat still on screen and in front, once per press; one that sends or
// takes a message back, also once the list came from that gateway (`sendWait`) and with write
// held. Cancel, Remove and Delete send nothing, so they need neither, as where the connection
// doesn't write. Edit puts the message back as Send was pressed for it, its words, chip, files and
// reply (`Drafts.pressed`), and only into an empty field: one that holds anything keeps it, the
// message stays, and its row says so. A refusal is said under its message and by VoiceOver,
// scrubbed.

import {
  gatewayStamp,
  type ConnectionState,
  type GatewayStamp,
  type Transcript,
} from "@clawtrate/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, AppState } from "react-native";
import { canWrite } from "../../../../packages/ui/src/access.ts";
import { COMPOSER_WORDS, elsewhere, refusalWords, sendWait } from "../presentation/composer.ts";
import { returnedDraft } from "../presentation/composer-menus.ts";
import { useCurrent } from "../presentation/kept.ts";
import { replyTarget, type ReplyTarget } from "../presentation/message-actions.ts";
import { takesAway, type MessageCommand } from "../presentation/outbox.ts";
import { TASK_ACTION_WORDS } from "../presentation/task-actions.ts";
import { useRuntime } from "../runtime.ts";

export const SHELF_WORDS = {
  /** Edit with something in the field: nothing moves. */
  notEmpty: "The field already has something in it. Send or clear it, then Edit.",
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
  /** Edit put a message back: its reply, if it had one; the focus goes to the field. */
  onEdited: (quote: ReplyTarget | null) => void;
}): Shelf {
  const { client, send, redact, drafts, attached } = useRuntime();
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
    const empty =
      drafts.get(key).trim() === "" &&
      drafts.chip(key) === null &&
      attached.get(key).length === 0 &&
      now.replying === null;
    if (!empty) return note(messageId, SHELF_WORDS.notEmpty);
    const replyToId = now.transcript?.outbox.find((each) => each.id === messageId)?.replyToId;
    const pressed = drafts.pressed(messageId);
    const back = await send({ type: "takeBackMessage", key: now.taskKey, messageId });
    // A message this composer didn't send comes back as its words, with the reply history shows.
    const words = pressed?.words ?? back.text;
    const chip = pressed?.chip ?? null;
    const quote = pressed
      ? pressed.quote
      : replyToId && now.transcript
        ? replyTarget(now.transcript, replyToId, now.botName)
        : null;
    // Anything typed while it came back stays, after it.
    const put = returnedDraft({ text: drafts.get(key), chip: drafts.chip(key) }, { words, chip });
    drafts.set(key, put.text);
    drafts.setChip(key, put.chip);
    await attached.restore(key, back.attachments);
    if (mounted.current) latest.current.onEdited(quote);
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
    if (waits) return note(messageId, COMPOSER_WORDS[waits]);
    if (sends && !canWrite(state.connection))
      return note(messageId, TASK_ACTION_WORDS.connectionChanged);
    note(messageId, null);
    busy.current.add(messageId);
    void (
      command === "takeBackMessage"
        ? edit(messageId)
        : send({ type: command, key: now.taskKey, messageId })
    )
      .catch((error: unknown) => note(messageId, refusalWords(error, redact)))
      .finally(() => busy.current.delete(messageId));
  };

  // One object for the rows the chat keeps from draw to draw, reading this draw (`useCurrent`).
  return useCurrent<Shelf>({ act, notes })!;
}
