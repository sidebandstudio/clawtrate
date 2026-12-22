// An attachment belongs to this opening of a task and its write grant. Only the command the
// gateway confirms enters the draft. Removing a chip never changes the gateway's selections.
import {
  createStore,
  sameStamp,
  type ConnectionState,
  type GatewayStamp,
  type MenuRow,
} from "@clawtrate/core";
import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useRuntime } from "../runtime.ts";
import { refusalWords } from "../presentation/composer.ts";
import { scrubText } from "../presentation/action-details.ts";
import { scrubbedRow } from "../presentation/composer-menus.ts";

export type SkillSelection = {
  row: MenuRow;
  skillId: string;
  phase: "attaching" | "attached" | "detaching" | "detached" | "failed";
  pendingChip: boolean;
  insert: string | null;
  error: string | null;
};

export function useComposerSkill(
  task: string | null,
  draft: string,
  opened: GatewayStamp,
  connection: Pick<ConnectionState, "hello" | "status" | "canOperate" | "gatewayId" | "target">,
) {
  const { client, send, drafts, redact, engine } = useRuntime();
  const hello =
    connection.status === "connected" && connection.canOperate && sameStamp(opened, connection)
      ? connection.hello
      : null;
  const { gatewayId, target } = opened;
  const place = useMemo(
    () => ({
      task,
      draft,
      hello,
      gatewayId,
      target,
      selection: createStore<SkillSelection | null>(null),
      writes: createStore<readonly MenuRow[]>([]),
    }),
    [task, draft, hello, gatewayId, target],
  );
  const { selection } = place;
  const mounted = useRef<typeof place | null>(null);
  useLayoutEffect(() => {
    mounted.current = place;
    return () => {
      mounted.current = null;
    };
  }, [place]);
  const writes = useSyncExternalStore(place.writes.subscribe, place.writes.get);
  const finish = (row: MenuRow) =>
    place.writes.update((pending) => pending.filter((each) => each !== row));
  const state = useSyncExternalStore(selection.subscribe, selection.get);
  const current = () => {
    const live = client.store.get().connection;
    return (
      mounted.current === place &&
      live.status === "connected" &&
      live.canOperate &&
      live.hello === place.hello &&
      sameStamp(place, live)
    );
  };
  const pendingChip = state?.pendingChip ? state.row : null;
  const busy = state?.phase === "attaching" || state?.phase === "detaching";
  const removePending = () => {
    const now = selection.get();
    if (now?.pendingChip) selection.set({ ...now, pendingChip: false });
  };
  const available = (row: MenuRow) => {
    if (row.kind !== "your-skill") return true;
    // An engine has no library skills to attach.
    if (engine && row.attach) return false;
    const undoing = selection.get()?.phase === "detaching";
    return (
      !(row.attach && undoing) &&
      !place.writes
        .get()
        .some(
          (each) =>
            (row.attach && each.attach?.skillId === row.attach.skillId) ||
            each.insert === row.insert,
        )
    );
  };
  const choose = (row: MenuRow) => {
    if (
      !task ||
      !row.attach ||
      !current() ||
      place.writes.get() !== writes ||
      !available(row) ||
      selection.get()?.pendingChip
    )
      return false;
    const { skillId, revision } = row.attach;
    const choice: SkillSelection = {
      row,
      skillId,
      phase: "attaching",
      pendingChip: true,
      insert: null,
      error: null,
    };
    place.writes.update((pending) => [...pending, row]);
    selection.set(choice);
    void send({ type: "attachLibrarySkill", key: task, skillId, revision }).then(
      ({ command }) => {
        finish(row);
        if (!current() || selection.get()?.row !== row) return;
        if (!command) {
          selection.set({
            ...choice,
            phase: "failed",
            pendingChip: false,
            error: `Couldn't confirm that ${row.name} was attached. Choose it from / to check.`,
          });
          return;
        }
        const insert = `/skill ${command}`;
        const safe = scrubText(insert, redact) === insert;
        if (safe && selection.get()?.pendingChip && !drafts.chip(draft))
          drafts.setChip(draft, scrubbedRow({ ...row, insert }, redact));
        selection.set({
          ...choice,
          phase: "attached",
          pendingChip: false,
          insert: safe ? insert : null,
          error: safe ? null : "The skill was attached, but its command contains a credential.",
        });
      },
      (error: unknown) => {
        finish(row);
        if (current() && selection.get()?.row === row)
          selection.set({
            ...choice,
            phase: "failed",
            pendingChip: false,
            error: `Couldn't attach ${row.name}. ${refusalWords(error, redact)}`,
          });
      },
    );
    return true;
  };
  const undo = () => {
    if (!task || !state || state.phase !== "attached" || selection.get() !== state || !current())
      return;
    const removing = { ...state.row, insert: state.insert ?? state.row.insert };
    place.writes.update((pending) => [...pending, removing]);
    // Once Undo is on the wire the chip might no longer run, even if the app closes before the
    // answer. Other chips and anything typed after the choice stay with the draft.
    const chip = drafts.chip(draft);
    const takesChip =
      chip?.kind === state.row.kind && chip.name === state.row.name && chip.insert === state.insert;
    selection.set({ ...state, phase: "detaching", pendingChip: takesChip, error: null });
    if (takesChip) drafts.setChip(draft, null);
    void send({ type: "detachLibrarySkill", key: task, skillId: state.skillId }).then(
      ({ detached }) => {
        finish(removing);
        if (current())
          selection.set({
            ...state,
            phase: detached ? "detached" : "attached",
            error: detached
              ? null
              : `Couldn't confirm that ${state.row.name} was detached. Check / or try Undo again.`,
          });
      },
      (error: unknown) => {
        finish(removing);
        if (!current()) return;
        // A refused Undo leaves the skill selected. Keep the chip if the person still wants it.
        if (
          chip &&
          selection.get()?.pendingChip &&
          !drafts.chip(draft) &&
          scrubText(chip.insert, redact) === chip.insert
        )
          drafts.setChip(draft, scrubbedRow(chip, redact));
        selection.set({
          ...state,
          error: `Couldn't detach ${state.row.name}. ${refusalWords(error, redact)}`,
        });
      },
    );
  };
  const dismiss = () => {
    if (selection.get() === state && !busy) selection.set(null);
  };
  return { state, hello, writes, available, pendingChip, choose, removePending, undo, dismiss };
}
