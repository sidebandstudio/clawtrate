// The desktop host offers this only when updating from chat is enabled. The normal draft
// reader has already started. This code never supplies words to it or to the message box.
import type { ClawtrateState, DraftPlace, DraftPlaceHost, Task } from "@clawtrate/core";
import { createContext } from "react";
import { fingerprint } from "./apps/entry-copy.ts";
import { canFocus } from "./chat-focus.ts";
import { draftAnswers } from "./draft-answers.ts";
import { resumeDraft } from "./draft-caret.ts";
import { entryOf, entryValue, readDraft, storedDraftParts, unkeptDrafts } from "./kept-drafts.ts";
import { transcriptInSync } from "./live-flags.ts";
import { listsRead } from "./whole-lists.ts";

type Box = { field: HTMLTextAreaElement; key: string; secret: boolean };
type Open = (bot: string, task: string) => void;
type View = { state: ClawtrateState; task: Task | null; shown: boolean; open: Open; list: boolean };
export const DraftReturn = createContext<ReturnType<typeof draftReturn> | null>(null);

function saved(state: ClawtrateState, bot: string, task: string, expected?: string) {
  const { botHomeId, connection, tasksByBot, botHomes } = state;
  const { gatewayId, pairingId, bundledEngine } = connection;
  const home = botHomes?.find((each) => each.id === botHomeId);
  if (
    !connection.engine ||
    !gatewayId ||
    !botHomeId ||
    (!pairingId && !bundledEngine) ||
    (botHomes &&
      (!home?.current ||
        home.ended ||
        home.replaced ||
        !home.connected ||
        home.gatewayId !== gatewayId))
  )
    return null;
  const rows = tasksByBot[bot];
  const row = Array.isArray(rows) && rows.find((each) => each.key === task);
  if (!row || row.botId !== bot) return null;
  const key = `engine:${gatewayId}|${task}`;
  if (unkeptDrafts().has(key)) return null;
  try {
    const chat = fingerprint(
      JSON.stringify([botHomeId, gatewayId, pairingId ?? null, bot, task, row.sessionId]),
    );
    if (expected !== undefined && chat !== expected) return null;
    // A legacy or mixed entry is ambiguous. A failed read is not an empty draft.
    const { legacy, entry: raw, rest } = storedDraftParts(key);
    if (legacy !== null || raw === undefined) return null;
    const { words, answers } = raw === null ? { words: "", answers: null } : entryOf(raw);
    if (raw !== null && raw !== entryValue(words, answers)) return null;
    if (words !== readDraft(key) || (words && answers !== draftAnswers(key))) return null;
    const revision = fingerprint(JSON.stringify([chat, raw, rest]));
    return { key, words, chat, revision };
  } catch {
    return null;
  }
}

const ordinary = (box: Box) =>
  !box.secret && box.field.tagName === "TEXTAREA" && !unkeptDrafts().has(box.key);

/** One per document, outside React's repeated mounts. A late read yields to any intervening press. */
export function draftReturn(host: DraftPlaceHost) {
  let view: View | undefined;
  let box: Box | undefined;
  let waiting: DraftPlace | null = null;
  let latest: DraftPlace | null = null;
  let reading = true;
  let opening = false;
  let restoring = false;
  let returningHere = false;

  function cancel() {
    waiting = null;
    reading = false;
    document.removeEventListener("keydown", cancel, true);
    document.removeEventListener("pointerdown", cancel, true);
  }

  function restore() {
    if (!view?.shown || !waiting || !listsRead(view.state)) return;
    const note = waiting;
    const { state, task, open } = view;
    const entry = saved(state, note.bot, note.task, note.chat);
    if (!entry || entry.revision !== note.revision || note.end > entry.words.length)
      return cancel();
    if (view.list || task?.key !== note.task || task.botId !== note.bot) {
      if (opening) return;
      opening = true;
      open(note.bot, note.task);
      return;
    }
    const transcript = state.transcripts[note.task];
    if (transcript?.status === "error") return cancel();
    if (!box || box.key !== entry.key || !transcriptInSync(state.connection, transcript)) return;
    const { field } = box;
    cancel();
    if (
      !ordinary(box) ||
      field.value !== entry.words ||
      !canFocus(field) ||
      document.querySelector('[aria-modal="true"]')
    )
      return;
    // A selection set by the browser fires select again. Don't write it back as a new note.
    latest = note;
    restoring = true;
    try {
      resumeDraft(
        field,
        {
          value: entry.words,
          selectionStart: note.start,
          selectionEnd: note.end,
          selectionDirection: note.direction,
          typing: note.typing,
        },
        null,
      );
    } finally {
      restoring = false;
    }
  }

  function yieldToPresses() {
    document.addEventListener("pointerdown", cancel, true);
    document.addEventListener("keydown", cancel, true);
  }
  yieldToPresses();
  async function take() {
    const note = await host.take();
    if (!reading) return;
    if (!note) return cancel();
    waiting = note;
    restore();
  }
  void take().catch(cancel);

  // A disk refusal must leave the in-memory place available if the app stays open.
  async function save(place: DraftPlace | null) {
    try {
      await host.save(place);
    } catch {
      // A page can outlive its host.
    }
  }

  function write(place: DraftPlace | null, force = false) {
    if (!force && JSON.stringify(place) === JSON.stringify(latest)) return;
    latest = place;
    void save(place);
  }

  function remember(typing: boolean, force = false) {
    if (restoring || !box || !view?.shown || view.list || !listsRead(view.state)) return;
    const { task, state } = view;
    if (!task || !ordinary(box)) return write(null);
    const transcript = state.transcripts[task.key];
    if (!transcriptInSync(state.connection, transcript)) return;
    const { field, key } = box;
    const entry = saved(state, task.botId, task.key);
    if (!entry || key !== entry.key || field.value !== entry.words) return write(null);
    const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = field;
    write(
      {
        bot: task.botId,
        task: task.key,
        chat: entry.chat,
        revision: entry.revision,
        start,
        end,
        direction,
        typing,
      },
      force,
    );
  }

  return {
    /** Only the actual composer registers. Password inputs and question forms never participate. */
    bind(field: HTMLTextAreaElement, key: string, secret: boolean) {
      const here = { field, key, secret };
      box = here;
      const changed = () => {
        if (box === here && document.activeElement === field) remember(true);
      };
      // Let React commit the entry and its privacy flag before reading a new selection.
      const edited = () => queueMicrotask(changed);
      const left = (event: FocusEvent) => {
        const to = event.relatedTarget;
        // A press on the update button already moved focus by the time its click arrives.
        remember(
          !to || (to instanceof HTMLElement && !!to.closest(".update-button, .settings-gear")),
        );
      };
      const elsewhere = (event: FocusEvent) => {
        if (
          event.target instanceof HTMLElement &&
          event.target !== field &&
          event.target.closest(".conversation")
        )
          remember(false);
      };
      field.addEventListener("focus", changed);
      field.addEventListener("input", edited);
      field.addEventListener("select", changed);
      field.addEventListener("selectionchange", changed);
      field.addEventListener("blur", left);
      document.addEventListener("focusin", elsewhere);
      queueMicrotask(restore);
      return () => {
        if (box === here) box = undefined;
        field.removeEventListener("focus", changed);
        field.removeEventListener("input", edited);
        field.removeEventListener("select", changed);
        field.removeEventListener("selectionchange", changed);
        field.removeEventListener("blur", left);
        document.removeEventListener("focusin", elsewhere);
      };
    },
    /** Before the update page takes the keyboard. Its caller never waits for a disk write. */
    leaving() {
      if (!view?.shown || !box) return;
      const typing = document.activeElement === box.field || latest?.typing === true;
      remember(typing, true);
      returningHere = latest !== null;
    },
    show(state: ClawtrateState, task: Task | null, shown: boolean, open: Open, list = false) {
      const was = view;
      view = { state, task, shown, open, list };
      if (
        latest &&
        was &&
        (was.task?.key !== task?.key ||
          was.state.botHomeId !== state.botHomeId ||
          (listsRead(state) &&
            (was.state.connection.pairingId !== state.connection.pairingId ||
              (was.state.connection.gatewayId &&
                was.state.connection.gatewayId !== state.connection.gatewayId))))
      ) {
        returningHere = false;
        cancel();
        write(null);
      }
      if (returningHere && shown && was && !was.shown) {
        // A refused quit or failed restart left this window alive. Don't select another chat,
        // or let the next launch consume the same selection.
        returningHere = false;
        waiting = latest;
        opening = true;
        yieldToPresses();
        void save(null);
      }
      restore();
    },
  };
}
