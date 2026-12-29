import type { BridgeResultByType, ClawtrateState, HelloStamp } from "@clawtrate/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { wordsOf } from "./cards/first-words.ts";
import { botListStamp } from "./stamp.ts";

type Page = BridgeResultByType["readSavedAnswers"];
export type SavedAnswer = Page["answers"][number];
type Saved = Page & {
  stamp: HelloStamp;
  deletion: number | undefined;
  listed: ReadonlyMap<string, ReadonlySet<string>>;
  pages: number;
  /** `refreshing` reads the pages shown again, and shows what it had until they are in. */
  busy?: "listing" | "refreshing";
  failed?: true;
};
/** What the person did to a row here. A removed one stays, to be put back. */
export type SavedMark = {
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

/**
 * The person's saved answers while `on`, newest first, read when asked for and kept nowhere else.
 * Null while they aren't shown.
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
  if (stamp === null ? view !== null : view?.stamp !== stamp) {
    setMarks(new Map());
    setView(
      stamp && { stamp, deletion, listed, answers: [], next: null, pages: 0, busy: "listing" },
    );
  }
  // Settled tasks have no row in the shell. Only a fresh read can rule out a deletion there.
  else if (
    view &&
    ((view.deletion !== deletion && view.busy) ||
      view.answers.some(({ botId, taskId }) => {
        const live = listed.get(botId)?.has(taskId);
        return (
          live !== view.listed.get(botId)?.has(taskId) || (!live && view.deletion !== deletion)
        );
      }))
  ) {
    const { failed: _, ...rest } = view;
    setView({ ...rest, deletion, listed, busy: "refreshing" });
  }

  useEffect(() => {
    if (!view?.busy) return;
    const { busy, ...list } = view;
    const again = busy === "refreshing";
    let current = true;
    const readPages = async () => {
      const answers = again ? [] : [...list.answers];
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
          answers.push({ ...answer, text: line });
        }
        next = page.next;
      } while (again && next && read < list.pages);
      if (again) setMarks(new Map());
      const pages = again ? read : list.pages + read;
      setView((now) => (now === view ? { ...list, answers, next, pages } : now));
    };
    void readPages().catch(() => {
      // What couldn't be read again may be gone: it isn't shown on.
      const kept = again ? { ...list, answers: [], next: null, pages: 0 } : list;
      if (current) setView((now) => (now === view ? { ...kept, failed: true } : now));
    });
    return () => {
      current = false;
    };
  }, [bridge, view]);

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
      const pending: SavedMark = { state: saved ? "adding" : "removing" };
      const set = (next: SavedMark) =>
        setMarks((now) =>
          now.get(messageId) === pending ? new Map(now).set(messageId, next) : now,
        );
      // The one done last stands last, for what is said of it.
      setMarks((now) =>
        new Map([...now].filter(([id]) => id !== messageId)).set(messageId, pending),
      );
      const saveIdNow = async () => {
        const page = await bridge.invoke({ type: "readSavedAnswers", stamp, messageId });
        return page.answers.find((each) => each.messageId === messageId)?.saveId;
      };
      const change = async (): Promise<SavedMark> => {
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
    () => (stamp && view?.stamp === stamp ? { ...view, marks, more, mark } : null),
    [stamp, view, marks, more, mark],
  );
}
