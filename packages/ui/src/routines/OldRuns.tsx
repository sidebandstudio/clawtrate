// On a routine's page, at the end of its runs: the chats its old runs left, settled at once, with
// one Undo (#5365). Nothing is settled before the person asks. The engine says which are old and at
// rest, for the count and again for the press.
import { useRef, useState, type RefObject } from "react";
import {
  openServiceWaits,
  type ArchivedTogether,
  type ConnectionState,
  type Routine,
} from "@clawtrate/core";
import { useBridge } from "../bridge.tsx";
import { leavesHere } from "../gone-chat.ts";
import type { useActionRunner } from "../RailActions.tsx";
import { couldnt } from "../task-menu.ts";
import { plural } from "../search/match.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { useKeyedRead } from "./read.ts";
import { UNDO } from "./words.ts";

/** As the engine has it (`packages/engine/src/tasks/at-rest.ts`). */
const DAYS = 30;

export const OLD_RUNS_WORDS = {
  settle: `Settle runs older than ${DAYS} days`,
  settling: "Settling…",
  runs: (count: number) => plural(count, "run"),
  settled: (count: number) => `Settled ${plural(count, "run")}`,
  /** A later step failed: the rest are offered again. */
  settledSome: (count: number) => `Settled ${plural(count, "run")}. Couldn't settle the rest.`,
  /** Since the count was read, each got something new. */
  none: "Nothing was settled. There's something new in those runs.",
  reopened: (count: number) => `Reopened ${plural(count, "run")}`,
  /** Since they were settled, somebody has reopened each. */
  noneLeft: "Nothing left to reopen.",
  cantSettle: "settle those runs",
  cantReopen: "reopen those runs",
} as const;

export function OldRuns({
  routine,
  connection,
  notices,
  announce,
  heading,
}: {
  routine: Routine;
  connection: ConnectionState;
  notices: Pick<ReturnType<typeof useActionRunner>, "run" | "tell">;
  announce: (text: string) => void;
  /** Takes the focus as the button leaves. */
  heading: RefObject<HTMLElement | null>;
}) {
  const bridge = useBridge();
  const [busy, setBusy] = useState(false);
  const { id, lastRunAt } = routine;
  const { canOperate, engine, gatewayId, target } = connection;
  const [old, readAgain] = useKeyedRead(
    engine && canOperate ? `${gatewayId}:${target}:${id}:${lastRunAt ?? ""}` : null,
    () => bridge.invoke({ type: "readOldRuns", id }),
  );
  const buttonRef = useRef<HTMLButtonElement>(null);
  // An engine that can't tell offers nothing.
  const keys = old.status === "ready" ? old.value : [];
  if (keys.length === 0) return null;

  // Both go to the engine the chats were counted on.
  const shown = shownStamp(connection);
  const undo = (archived: ArchivedTogether[]) => ({
    action: { label: UNDO, undo: true, onSelect: () => void reopen(archived) },
  });
  const reopen = async (archived: ArchivedTogether[]) => {
    try {
      const stamp = await screenStamp(bridge, shown);
      const reopened = await bridge.invoke({ type: "restoreTasks", archived, stamp });
      if (reopened.length === 0) notices.tell({ tone: "info", text: OLD_RUNS_WORDS.noneLeft });
      else announce(OLD_RUNS_WORDS.reopened(reopened.length));
      readAgain();
    } catch (failure) {
      const now = bridge.getState().connection;
      const elsewhere = now.target !== target || (now.gatewayId ?? gatewayId) !== gatewayId;
      const text = couldnt(OLD_RUNS_WORDS.cantReopen, failure);
      notices.tell({ tone: "danger", text, ...(elsewhere ? {} : undo(archived)) });
    }
  };
  const settle = () => {
    if (busy) return;
    setBusy(true);
    void notices
      .run(OLD_RUNS_WORDS.cantSettle, async () => {
        const stamp = await screenStamp(bridge, shown);
        const stays = leavesHere(shown.gatewayId, keys);
        const { archived, failed, left } = await bridge
          .invoke({ type: "archiveTasks", ...{ keys, stamp } })
          .catch((failure: unknown) => {
            stays();
            throw failure;
          });
        const settled = new Set(archived.flatMap((each) => each.keys));
        stays((key) => !settled.has(key));
        const count = archived.reduce((sum, each) => sum + each.keys.length, 0);
        const said = failed ? OLD_RUNS_WORDS.settledSome : OLD_RUNS_WORDS.settled;
        // Only name a choice still visible to this person on the computer they asked.
        const current = bridge.getState();
        const remaining = new Set(keys);
        for (const batch of archived) for (const key of batch.keys) remaining.delete(key);
        const stayed =
          left && current.connection.target === target && current.connection.gatewayId === gatewayId
            ? Object.values(current.tasksByBot)
                .flat()
                .filter((task) => remaining.has(task.key) && openServiceWaits(task).length > 0)
                .map((task) => `“${task.title}” stayed open.`)
                .join(" ")
            : "";
        if (count > 0) {
          const line = said(count);
          const text = stayed ? `${line}${failed ? "" : "."} ${stayed}` : line;
          notices.tell({ tone: "info", text, ...undo(archived) });
        } else if (stayed) notices.tell({ tone: "info", text: stayed });
        // With none left, another device has settled them, and the offer just goes.
        else if (left) notices.tell({ tone: "info", text: OLD_RUNS_WORDS.none });
        if (document.activeElement === buttonRef.current) heading.current?.focus();
        readAgain();
      })
      .finally(() => setBusy(false));
  };
  return (
    <p className="r-old">
      <button
        ref={buttonRef}
        type="button"
        className="button"
        data-size="sm"
        aria-busy={busy}
        // Not disabled, which would drop focus while it settles.
        aria-disabled={busy || undefined}
        aria-describedby="r-old-count"
        onClick={settle}
      >
        {busy ? OLD_RUNS_WORDS.settling : OLD_RUNS_WORDS.settle}
      </button>
      <span id="r-old-count">{OLD_RUNS_WORDS.runs(keys.length)}</span>
    </p>
  );
}
