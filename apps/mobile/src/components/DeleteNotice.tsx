import { sameStamp, type GatewayStamp } from "@clawtrate/core";
import { RESTORE_REFUSED, type EngineClient } from "@clawtrate/engine-client";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";
import { restoreDeletedBot, UNDO_DELETE } from "../../../../packages/ui/src/bots/delete-words.ts";
import { restoreNote } from "../../../../packages/ui/src/routines/refusals.ts";
import { ofBot, ROUTINE_SAID } from "../../../../packages/ui/src/routines/words.ts";
import { couldnt, NOTICE_MS } from "../../../../packages/ui/src/task-menu.ts";
import type { Route } from "../navigation.ts";
import { useRuntime } from "../runtime.ts";
import { S } from "../theme/index.ts";
import { useKeyboardHeight } from "./ComposerMenu.tsx";
import { useInFront } from "./motion.ts";
import { ScreenFrame } from "./ScreenFrame.tsx";
import { TaskNotice } from "./TaskActions.tsx";

export type DeletedRoutine = {
  id: string;
  change: string;
  name: string;
  bot: string;
  stamp: GatewayStamp;
  until: number;
};

type Deletion =
  | DeletedRoutine
  | { failureId: string; name: string; stamp: GatewayStamp }
  | {
      sheet: string;
      botId: string;
      name: string;
      stamp: GatewayStamp;
      open: string | null;
    };
type Line = { text: string; tone: "info" | "danger"; again: boolean };

export function useDeleteNotices(gatewayId: string | null) {
  const [notices, setNotices] = useState<{ deleted: Deletion; failure?: Line }[]>([]);
  if (notices.some(({ deleted }) => deleted.stamp.gatewayId !== gatewayId))
    setNotices(notices.filter(({ deleted }) => deleted.stamp.gatewayId === gatewayId));

  // A late refusal gets the line first. Keep the newer Undo mounted underneath it.
  const show = (deleted: Deletion) =>
    setNotices((all) => [...all.filter((each) => each.failure), { deleted }]);
  const dismiss = (deleted: Deletion) =>
    setNotices((all) => all.filter((each) => each.deleted !== deleted));
  const result = (deleted: Deletion, line: Line) =>
    setNotices((all) => {
      if (line.tone === "danger") {
        const rest = all.filter((each) => each.deleted !== deleted);
        return [{ deleted, failure: line }, ...rest];
      }
      return all.map((each) => (each.deleted === deleted ? { deleted } : each));
    });
  const failureId = useRef(0);
  const failed = (stamp: GatewayStamp, name: string, text: string) =>
    result(
      { stamp, name, failureId: `failure-${++failureId.current}` },
      { text: `“${name}”: ${text}`, tone: "danger", again: false },
    );
  return { notices, show, dismiss, result, failed };
}

export function DeleteNotice({
  deleted,
  failure,
  onResult,
  work,
  screen,
  covered: under,
  onOpen,
  onDismiss,
}: {
  deleted: Deletion;
  failure?: Line;
  onResult?: (deleted: Deletion, line: Line) => void;
  work: Pick<EngineClient, "bot" | "onShell">;
  screen: Route | "search";
  covered: boolean;
  onOpen: (task: { botId: string; key: string }) => void;
  onDismiss: () => void;
}) {
  const { client, send, redact } = useRuntime();
  const { name, stamp } = deleted;
  const routine = "change" in deleted ? deleted : null;
  // A purge changes the engine's shell without changing the list of visible bots.
  const status = useSyncExternalStore(work.onShell, () =>
    "botId" in deleted ? work.bot(deleted.botId)?.status : undefined,
  );
  const [line, setLine] = useState<Line | null>(
    failure ?? {
      text: routine ? ROUTINE_SAID.deleted(name, routine.bot) : UNDO_DELETE.deleted(name),
      tone: "info",
      again: true,
    },
  );
  // The keyboard would cover it, and it would push the message box up out of sight.
  const covered = useKeyboardHeight(!under) > 0 || under;
  const restoring = useRef(false);
  // A late reply still gets its line, but must not take the person out of another screen.
  useLayoutEffect(
    () => () => {
      restoring.current = false;
    },
    [screen, covered],
  );

  if (!routine && line?.again && status !== "removed")
    setLine(
      status === "ready"
        ? { text: UNDO_DELETE.back(name), tone: "info", again: false }
        : {
            text: couldnt(
              UNDO_DELETE.failed(name),
              status === undefined ? RESTORE_REFUSED.folderGone : RESTORE_REFUSED.folderFailed,
            ),
            tone: "danger",
            again: false,
          },
    );

  const front = useInFront(!covered);
  const until = line?.again ? routine?.until : undefined;
  const announced = useRef<Line | null>(null);
  const remaining = useRef(NOTICE_MS);
  useLayoutEffect(() => {
    if (!front || !line) return;
    // Only a result counts visible time. A routine's hour runs even while iOS suspends the app.
    const start = Date.now();
    if (until !== undefined && start >= until) return onDismiss();
    if (announced.current !== line) {
      announced.current = line;
      AccessibilityInfo.announceForAccessibilityWithOptions(redact(line.text), { queue: true });
    }
    if (line.again && until === undefined) return;
    const timer = setTimeout(onDismiss, until === undefined ? remaining.current : until - start);
    return () => {
      clearTimeout(timer);
      if (until === undefined) remaining.current -= Date.now() - start;
    };
  }, [front, line, onDismiss, redact, until]);
  if (covered || !line) return null;

  const finish = (next: Line) => {
    restoring.current = false;
    setLine(next);
    onResult?.(deleted, next);
  };
  const restore = async () => {
    if (
      "failureId" in deleted ||
      restoring.current ||
      client.state.connection.gatewayId !== stamp.gatewayId
    )
      return;
    if ("botId" in deleted && work.bot(deleted.botId)?.status !== "removed") return;
    if (routine && Date.now() >= routine.until) return onDismiss();
    restoring.current = true;
    setLine(null);
    if ("change" in deleted) {
      const { connection, routines } = client.state;
      const { id, change, bot } = deleted;
      const here = sameStamp(stamp, connection);
      const result = here
        ? await send({
            type: "restoreRoutine",
            id,
            ifChange: change,
            listedOn: routines.listedOn,
            stamp,
          }).catch((error: unknown) => ({
            status: "unknown" as const,
            error: error instanceof Error ? error.message : String(error),
          }))
        : { status: "not-sent" as const, reason: "gateway" as const };
      const note = restoreNote(name, bot, result);
      finish(
        note === null
          ? { text: ROUTINE_SAID.putBack(name, bot), tone: "info", again: false }
          : {
              text: note,
              tone: "danger",
              again: here && result.status === "not-sent" && result.reason !== "admin",
            },
      );
      return;
    }
    const { botId, open } = deleted;
    const result = await restoreDeletedBot(send, deleted, () => {
      if (
        open !== null &&
        restoring.current &&
        client.state.connection.gatewayId === stamp.gatewayId
      )
        onOpen({ botId, key: open });
    });
    finish(
      result.kind === "refused"
        ? { text: result.text, tone: "danger", again: result.again }
        : { text: result.next ?? UNDO_DELETE.back(name), tone: "info", again: false },
    );
  };

  return (
    <ScreenFrame top={false} style={{ paddingHorizontal: S["space-2"] }}>
      <TaskNotice
        pinned
        notice={{ text: redact(line.text), tone: line.tone }}
        undo={
          line.again
            ? {
                spoken: `Undo: ${routine ? ofBot(name, routine.bot) : UNDO_DELETE.failed(name)}`,
                onPress: () => void restore(),
              }
            : undefined
        }
        onDismiss={onDismiss}
      />
    </ScreenFrame>
  );
}
