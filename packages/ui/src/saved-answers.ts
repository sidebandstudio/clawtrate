import {
  sameStamp,
  type BridgeResultByType,
  type ClawtrateState,
  type HelloStamp,
} from "@clawtrate/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { wordsOf } from "./cards/first-words.ts";
import { botListStamp } from "./stamp.ts";

type Page = BridgeResultByType["readSavedAnswers"];
/** One listed: `text` is its first line, `start` its first words as read, `nextOffset` after them. */
export type SavedAnswer = Page["answers"][number] & { start: string };
type Saved = {
  answers: SavedAnswer[];
  next: Page["next"];
  stamp: HelloStamp;
  deletion: number | undefined;
  listed: ReadonlyMap<string, ReadonlySet<string>>;
  pages: number;
  /** `refreshing` reads the pages shown again, and shows what it had until they are in. */
  busy?: "listing" | "refreshing";
  failed?: true;
  /** The marks as a fresh read began, and whether a chat was deleted since the one before it. */
  before?: ReadonlyMap<string, SavedMark>;
  deleted?: boolean;
};
/** What the person did to a row here. A removed one stays, to be put back. */
export type SavedMark = {
  answer: SavedAnswer;
  state: "removing" | "removed" | "adding" | "kept" | "not-removed" | "not-added";
  /** Its save, once it was put back: another one than the list read. */
  saveId?: string;
};

export function savedViewer({ connection, discovery }: ClawtrateState) {
  return (
    connection.savedAnswers !== undefined &&
    !connection.saved &&
    connection.scopes.includes("read") &&
    botListStamp(connection, discovery) !== null
  );
}

/** Whether what was read at `stamp` may stay to read: its engine is away, or only just back. */
const isAway = ({ connection, discovery }: ClawtrateState, { target }: HelloStamp) =>
  connection.target === target &&
  !connection.saved &&
  (connection.status === "connected"
    ? botListStamp(connection, discovery) === null
    : ["connecting", "reconnecting", "disconnected"].includes(connection.status));

/**
 * The marks a fresh read leaves. A removed answer isn't in it, so its row stays by its mark, unless
 * its chat may be what was deleted: one no longer listed, with a deletion since.
 */
function marksAfter(
  marks: ReadonlyMap<string, SavedMark>,
  answers: SavedAnswer[],
  { before, deleted, listed }: Saved,
) {
  const saved = new Set(answers.map(({ messageId }) => messageId));
  return new Map(
    [...marks].filter(([id, mark]) => {
      const { botId, taskId } = mark.answer;
      if (!saved.has(id) && deleted && !listed.get(botId)?.has(taskId)) return false;
      // Under way, or done after the read began: the read may be from before it.
      if (mark.state === "removing" || mark.state === "adding" || before?.get(id) !== mark)
        return true;
      return mark.state !== "kept" && saved.has(id) === (mark.state === "not-removed");
    }),
  );
}

/**
 * The person's saved answers while `on`, newest first, read when asked for and kept nowhere else.
 * Null while they aren't shown. Those read stay to read while their engine is `away`.
 */
export function useSavedAnswers(state: ClawtrateState, on: boolean) {
  const bridge = useBridge();
  const { gatewayId, target, hello, savedAnswers: deletion } = state.connection;
  const show = on && savedViewer(state);
  const stamp = useMemo(
    () => (show ? { gatewayId, target, hello } : null),
    [show, gatewayId, target, hello],
  );
  const [view, setView] = useState<Saved | null>(null);
  const [marks, setMarks] = useState<ReadonlyMap<string, SavedMark>>(new Map());
  const away = on && !show && !!view?.pages && isAway(state, view.stamp);

  const listed = useMemo(
    () =>
      new Map(
        (show ? state.bots : []).map(({ id }) => [
          id,
          new Set(state.tasksByBot[id]?.map((task) => task.key)),
        ]),
      ),
    [show, state.bots, state.tasksByBot],
  );
  /** The answers read, and those only a mark still holds, each in its own place. */
  const answers = useMemo(() => {
    // What couldn't be read again may be gone: it isn't shown on.
    if (!view?.pages) return [];
    const read = new Set(view.answers.map(({ messageId }) => messageId));
    const held = [...marks.values()].flatMap(({ answer }) =>
      read.has(answer.messageId) ? [] : [answer],
    );
    return held.length === 0
      ? view.answers
      : [...view.answers, ...held].sort(
          (a, b) => b.savedAt - a.savedAt || (a.messageId < b.messageId ? 1 : -1),
        );
  }, [view, marks]);
  if (away) {
    // As it was read, until the engine is back.
  } else if (view?.pages && stamp && stamp !== view.stamp && sameStamp(stamp, view.stamp)) {
    // Back: what was shown stays until it is read again, and a chat may have gone meanwhile.
    const { failed: _, ...rest } = view;
    const again = { busy: "refreshing" as const, before: marks, deleted: true };
    setView({ ...rest, stamp, deletion, listed, ...again });
  } else if (stamp === null ? view !== null : view?.stamp !== stamp) {
    setMarks(new Map());
    setView(
      stamp && { stamp, deletion, listed, answers: [], next: null, pages: 0, busy: "listing" },
    );
  }
  // A settled task, or one past those listed, has no row in the shell. Only a fresh read can rule
  // out a deletion there.
  else if (view) {
    const deleted = view.deletion !== deletion;
    if (
      (deleted && view.busy) ||
      answers.some(({ botId, taskId }) => {
        const live = listed.get(botId)?.has(taskId);
        return live !== view.listed.get(botId)?.has(taskId) || (!live && deleted);
      })
    ) {
      const { failed: _, ...rest } = view;
      const since = deleted || view.deleted === true;
      setView({ ...rest, deletion, listed, busy: "refreshing", before: marks, deleted: since });
    } else if (deleted) setView({ ...view, deletion, listed, deleted: view.pages === 0 });
  }

  useEffect(() => {
    if (away || !view?.busy) return;
    const { busy, ...list } = view;
    const again = busy === "refreshing";
    let current = true;
    const readPages = async () => {
      const answers: SavedAnswer[] = again ? [] : [...list.answers];
      let next = again ? null : list.next;
      let read = 0;
      do {
        const page = await bridge.invoke({
          type: "readSavedAnswers",
          stamp: list.stamp,
          ...(next && { after: next }),
        });
        if (!current) return;
        read += 1;
        for (const answer of page.answers) {
          const line = wordsOf(answer.text) || answer.text.trim().split("\n", 1)[0]!.trim();
          answers.push({ ...answer, text: line, start: answer.text });
        }
        next = page.next;
      } while (again && next && read < list.pages);
      if (again || list.pages === 0) setMarks((now) => marksAfter(now, answers, list));
      const pages = again ? read : list.pages + read;
      const { before: _, deleted: __, ...done } = list;
      setView((now) => (now === view ? { ...done, answers, next, pages } : now));
    };
    void readPages().catch(() => {
      // Its engine went away, not the answers: they are read again once it is back.
      if (isAway(bridge.getState(), list.stamp)) return;
      const kept = again ? { ...list, answers: [], next: null, pages: 0 } : list;
      if (current) setView((now) => (now === view ? { ...kept, failed: true } : now));
    });
    return () => {
      current = false;
    };
  }, [bridge, view, away]);

  const more = useCallback(
    () =>
      setView((now) => {
        if (!now || now.busy) return now;
        const { failed: _, ...rest } = now;
        return { ...rest, busy: "listing" };
      }),
    [],
  );

  /** Takes away the person's own mark, or puts it back. The chat and its reply stay as they are. */
  const mark = useCallback(
    (answer: SavedAnswer, saved: boolean) => {
      if (!stamp) return;
      const { messageId } = answer;
      const was = marks.get(messageId);
      if (was?.state === "removing" || was?.state === "adding") return;
      const pending: SavedMark = { answer, state: saved ? "adding" : "removing" };
      const set = (next: Omit<SavedMark, "answer">) =>
        setMarks((now) =>
          now.get(messageId) === pending ? new Map(now).set(messageId, { answer, ...next }) : now,
        );
      // The one done last stands last, for what is said of it.
      setMarks((now) =>
        new Map([...now].filter(([id]) => id !== messageId)).set(messageId, pending),
      );
      const saveIdNow = async () => {
        const page = await bridge.invoke({ type: "readSavedAnswers", stamp, messageId });
        return page.answers.find((each) => each.messageId === messageId)?.saveId;
      };
      const change = async (): Promise<Omit<SavedMark, "answer">> => {
        if (saved) {
          await bridge.invoke({ type: "saveAnswer", stamp, messageId, saved: true });
          const saveId = await saveIdNow();
          return saveId === undefined ? { state: "removed" } : { state: "kept", saveId };
        }
        // After a refusal it may have been saved again elsewhere: the next press goes by that save.
        const saveId =
          was?.state === "not-removed" ? await saveIdNow() : (was?.saveId ?? answer.saveId);
        if (saveId !== undefined)
          await bridge.invoke({ type: "saveAnswer", stamp, messageId, saved: false, saveId });
        return { state: "removed" };
      };
      void change().then(set, () => set({ state: saved ? "not-added" : "not-removed" }));
    },
    [bridge, stamp, marks],
  );

  return useMemo(
    () =>
      view && (away || view.stamp === stamp) ? { ...view, answers, marks, away, more, mark } : null,
    [stamp, view, answers, marks, away, more, mark],
  );
}
