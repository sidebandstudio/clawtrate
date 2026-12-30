// A routine whose last runs its person never opened says so, quietly, on its page and under its row,
// beside what they may want to do about it (#5463). The engine counts. The app shows what it was
// told as the view opened, so the number holds still.
import { useRef, useState } from "react";
import type { ConnectionState, Routine, RoutineKeep } from "@clawtrate/core";
import { useBridge } from "../bridge.tsx";
import type { useActionRunner } from "../RailActions.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import type { RoutineActions } from "./Actions.tsx";
import { useKeyedRead } from "./read.ts";
import { ownerOf } from "./schedule.ts";
import { keepNote } from "./refusals.ts";

export const UNREAD_RUNS_WORDS = {
  line: (runs: number) => `You haven't opened the last ${runs.toLocaleString("en-US")} runs.`,
  pause: "Pause",
  edit: "Edit",
  keep: "Keep",
  /** What a screen reader hears for it. */
  keepSaid: "Keep it running",
} as const;

export type UnreadRuns = {
  /** How many runs to say, or null to say nothing. */
  of: (routine: Routine) => number | null;
  /** Its runs are being read: nothing more to say. */
  opened: (id: string) => void;
  keep: (routine: Routine) => Promise<void>;
};

/** What the engine says of the routines on screen, read once as the view opens. */
export function useUnreadRuns(
  connection: ConnectionState,
  /** Whether this device may change routines. */
  admin: boolean,
  listedOn: number,
  tell: ReturnType<typeof useActionRunner>["tell"],
): UnreadRuns {
  const bridge = useBridge();
  const { engine, gatewayId, target } = connection;
  const at = `${gatewayId}:${target}`;
  const [unread] = useKeyedRead(engine && admin ? at : null, () =>
    bridge.invoke({ type: "readUnreadRoutines" }),
  );
  // Those opened or kept here since, by the engine they are on.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const put = (id: string, away: boolean) =>
    setGone((now) => {
      const next = new Set(now);
      if (away) next.add(`${at}:${id}`);
      else next.delete(`${at}:${id}`);
      return next;
    });
  return {
    of(routine) {
      // An engine that can't tell says nothing. A pause or a change since starts the count anew.
      if (unread.status !== "ready" || !routine.enabled || gone.has(`${at}:${routine.id}`))
        return null;
      const said = unread.value.find((each) => each.id === routine.id);
      return said !== undefined && said.change === routine.change ? said.runs : null;
    },
    opened: (id) => put(id, true),
    async keep({ id, name, botId }) {
      const bot = ownerOf(bridge.getState().bots, botId).name;
      const shown = shownStamp(connection);
      put(id, true);
      let result: RoutineKeep;
      try {
        const stamp = await screenStamp(bridge, shown);
        result = await bridge.invoke({ type: "keepRoutine", id, listedOn, stamp });
      } catch (failure) {
        const error = failure instanceof Error ? failure.message : String(failure);
        result = { status: "unknown", error };
      }
      const note = keepNote(name, bot, result);
      if (note === null) return;
      put(id, false);
      tell({ tone: "danger", text: note });
    },
  };
}

export function UnreadRunsLine({
  routine,
  unread,
  actions,
  bot,
  onEdit,
  onLeft,
}: {
  routine: Routine;
  unread: UnreadRuns;
  actions: Pick<RoutineActions, "pending" | "setEnabled">;
  /** In the list each button names its routine and bot. */
  bot: string | null;
  onEdit: () => void;
  /** The line went with the focus in it, and nothing else has the focus since. */
  onLeft: () => void;
}) {
  const line = useRef<HTMLDivElement>(null);
  const runs = unread.of(routine);
  if (runs === null) return null;
  const busy = routine.id in actions.pending;
  const held = () => line.current?.contains(document.activeElement) === true;
  const free = () => !document.activeElement || document.activeElement === document.body || held();
  const pause = async () => {
    if (busy) return;
    const had = held();
    // One that didn't go through leaves the line, and the focus, where they are. A person who went on
    // to something else before the engine answered stays there.
    if ((await actions.setEnabled(routine, false)) && had && free()) onLeft();
  };
  const keep = () => {
    const had = held();
    void unread.keep(routine);
    if (had) onLeft();
  };
  const name = bot === null ? null : `${routine.name}, ${bot}`;
  return (
    <div className="r-unread" ref={line} data-testid="routine-unread">
      <span>{UNREAD_RUNS_WORDS.line(runs)}</span>
      <span className="r-unread-acts">
        <button
          type="button"
          className="button"
          data-size="sm"
          data-variant="quiet"
          // Not disabled, which would drop focus while it pauses.
          aria-disabled={busy || undefined}
          aria-label={name ? `${UNREAD_RUNS_WORDS.pause} ${name}` : undefined}
          onClick={() => void pause()}
        >
          {UNREAD_RUNS_WORDS.pause}
        </button>
        <button
          type="button"
          className="button"
          data-size="sm"
          data-variant="quiet"
          aria-label={name ? `${UNREAD_RUNS_WORDS.edit} ${name}` : undefined}
          onClick={onEdit}
        >
          {UNREAD_RUNS_WORDS.edit}
        </button>
        <button
          type="button"
          className="button"
          data-size="sm"
          data-variant="quiet"
          aria-label={name ? `${UNREAD_RUNS_WORDS.keepSaid}: ${name}` : UNREAD_RUNS_WORDS.keepSaid}
          onClick={keep}
        >
          {UNREAD_RUNS_WORDS.keep}
        </button>
      </span>
    </div>
  );
}
