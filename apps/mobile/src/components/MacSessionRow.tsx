import { sameStamp, type ClawtrateState, type ConnectionState } from "@clawtrate/core";
import { OutcomeUnknownError } from "@clawtrate/engine-client";
import { useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, useWindowDimensions, View } from "react-native";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { stopFailure } from "../../../../packages/ui/src/live.ts";
import { taskInSync } from "../../../../packages/ui/src/live-flags.ts";
import { railTaskTitle } from "../../../../packages/ui/src/rail-task-title.ts";
import {
  macSession,
  macSessionWords as W,
  sessionTitle,
} from "../../../../packages/ui/src/settings/mac-session.ts";
import { sameShown } from "../../../../packages/ui/src/stamp.ts";
import { SETTLE_MS } from "../engine.ts";
import { chatStop, composerView, refusalWords } from "../presentation/composer.ts";
import { NOTICE_WORDS } from "../presentation/endings.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked } from "../theme/index.ts";
import { SettingsGroup, SettingsRow } from "./SettingsRows.tsx";
import { Button, Txt } from "./ui.tsx";

export function macRun(state: ClawtrateState, key: string, bot: string) {
  if (!canOperate(state.connection) || !taskInSync(state, key)) return null;
  return composerView(state.transcripts[key], bot, true).stoppable?.id ?? null;
}

export function MacSessionRow({
  bot,
  task,
  runId,
  connection,
  mac,
  onOpen,
  onLost,
}: NonNullable<ReturnType<typeof macSession>> & {
  connection: ConnectionState;
  runId: string | null;
  mac: string;
  onLost: (words: string) => void;
  onOpen: (target: { botId: string; key: string }) => void;
}) {
  const { client, redact, send } = useRuntime();
  const stack = stacked(useWindowDimensions().fontScale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const sameConnection = (now: ConnectionState) =>
    sameShown(connection, now) && connection.hello === now.hello;
  const { key } = task;
  const hasMac = (now: ClawtrateState) => {
    const session = macSession(now);
    return session?.bot.id === bot.id && session.task.key === key;
  };
  const current = () => {
    const now = client.store.get();
    return mounted.current && sameConnection(now.connection) && hasMac(now);
  };
  // A team-wide Stop names only the chat. It could stop a later run before the phone hears of it.
  const action = chatStop(key, bot.name, runId);
  const stillRunning = () => current() && macRun(client.store.get(), key, bot.name) === runId;
  const stop = async () => {
    if (!action || pending.current || !stillRunning()) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Home already follows running tasks. The bridge also needs a hold, without marking the chat read.
      await send({ type: "openSession", key, preview: true });
      try {
        if (!stillRunning()) return;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new OutcomeUnknownError()), SETTLE_MS);
        });
        await Promise.race([send(action.command), late]);
      } finally {
        clearTimeout(timer);
        void send({ type: "closeSession", key }).catch(() => {});
      }
    } catch (reason) {
      if (reason instanceof OutcomeUnknownError && reason.made !== undefined) return;
      const { title, reason: detail } = stopFailure(
        bot.name,
        reason instanceof OutcomeUnknownError ? null : refusalWords(reason, redact),
      );
      const line = redact(`${title} ${detail}`);
      const now = client.store.get();
      if (!sameConnection(now.connection)) {
        // A Stop can be answered on the next connection, after Home replaced this row.
        if (
          sameStamp(connection, now.connection) &&
          hasMac(now) &&
          macRun(now, key, bot.name) === runId
        )
          onLost(line);
        return;
      }
      if (now.connection.status !== "connected") return onLost(line);
      if (!stillRunning()) return;
      setError(line);
      AccessibilityInfo.announceForAccessibilityWithOptions(line, { queue: true });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const chat = railTaskTitle(task);
  return (
    <SettingsGroup>
      <View
        // Drawn anew: turned from a column back into a row, the title kept its old width and pushed
        // Stop off the screen.
        key={stack ? "column" : "row"}
        style={{
          flexDirection: stack ? "column" : "row",
          alignItems: stack ? "stretch" : "center",
        }}
      >
        <View style={stack ? undefined : { flex: 1 }}>
          <SettingsRow
            testID="mac-session"
            strong
            navigates={false}
            label={redact(sessionTitle(bot, task, mac))}
            line={redact(task.personAtMac ? `${chat} · ${W.waits(mac)}` : chat)}
            onPress={() => current() && onOpen({ botId: bot.id, key: task.key })}
          />
        </View>
        {action && (
          <Button
            testID="stop-mac"
            small
            label={error ? NOTICE_WORDS.tryAgain : "Stop run"}
            spoken={redact(`${action.name}, ${mac}, ${chat}`)}
            disabled={busy}
            busy={busy}
            onPress={() => void stop()}
            style={
              stack
                ? { marginLeft: S["space-4"], marginBottom: S["space-3"] }
                : { alignSelf: "center", marginRight: S["space-3"] }
            }
          />
        )}
      </View>
      {error && (
        <Txt
          color="danger"
          size={S["text-sm"]}
          style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-3"] }}
        >
          {error}
        </Txt>
      )}
    </SettingsGroup>
  );
}
