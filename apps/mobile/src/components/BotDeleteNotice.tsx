import type { GatewayStamp } from "@clawtrate/core";
import { RESTORE_REFUSED, type EngineClient } from "@clawtrate/engine-client";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo } from "react-native";
import { restoreDeletedBot, UNDO_DELETE } from "../../../../packages/ui/src/bots/delete-words.ts";
import { couldnt, NOTICE_MS } from "../../../../packages/ui/src/task-menu.ts";
import type { Route } from "../navigation.ts";
import { useRuntime } from "../runtime.ts";
import { S } from "../theme/index.ts";
import { useKeyboardHeight } from "./ComposerMenu.tsx";
import { useInFront } from "./motion.ts";
import { ScreenFrame } from "./ScreenFrame.tsx";
import { TaskNotice } from "./TaskActions.tsx";

export type DeletedBot = {
  sheet: string;
  botId: string;
  name: string;
  stamp: GatewayStamp;
  open: string | null;
};
type Line = { text: string; tone: "info" | "danger"; again: boolean };

export function BotDeleteNotice({
  deleted,
  work,
  screen,
  covered: under,
  onOpen,
  onDismiss,
}: {
  deleted: DeletedBot;
  work: Pick<EngineClient, "bot" | "onShell">;
  screen: Route | "search";
  covered: boolean;
  onOpen: (task: { botId: string; key: string }) => void;
  onDismiss: () => void;
}) {
  const { client, send, redact } = useRuntime();
  const { botId, name, stamp, open } = deleted;
  // A purge changes the engine's shell without changing the list of visible bots.
  const status = useSyncExternalStore(work.onShell, () => work.bot(botId)?.status);
  const [line, setLine] = useState<Line | null>({
    text: UNDO_DELETE.deleted(name),
    tone: "info",
    again: true,
  });
  // The keyboard would cover it, and it would push the message box up out of sight.
  const covered = useKeyboardHeight() > 0 || under;
  const restoring = useRef(false);
  // A late reply still gets its line, but must not take the person out of another screen.
  useLayoutEffect(
    () => () => {
      restoring.current = false;
    },
    [screen, covered],
  );

  if (line?.again && status !== "removed")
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
  const announced = useRef<Line | null>(null);
  const remaining = useRef(NOTICE_MS);
  useEffect(() => {
    if (!front || !line) return;
    if (announced.current !== line) {
      announced.current = line;
      AccessibilityInfo.announceForAccessibilityWithOptions(redact(line.text), { queue: true });
    }
    if (line.again) return;
    const start = Date.now();
    const timer = setTimeout(onDismiss, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= Date.now() - start;
    };
  }, [front, line, onDismiss, redact]);
  if (covered || !line) return null;

  const restore = async () => {
    if (
      restoring.current ||
      work.bot(botId)?.status !== "removed" ||
      client.state.connection.gatewayId !== stamp.gatewayId
    )
      return;
    restoring.current = true;
    setLine(null);
    const result = await restoreDeletedBot(send, deleted, () => {
      if (
        open !== null &&
        restoring.current &&
        client.state.connection.gatewayId === stamp.gatewayId
      )
        onOpen({ botId, key: open });
    });
    restoring.current = false;
    setLine(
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
            ? { spoken: `Undo: ${UNDO_DELETE.failed(name)}`, onPress: () => void restore() }
            : undefined
        }
        onDismiss={onDismiss}
      />
    </ScreenFrame>
  );
}
