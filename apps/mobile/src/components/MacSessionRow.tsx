import { gatewayStamp, type ConnectionState } from "@clawtrate/core";
import { EngineRefusal } from "@clawtrate/engine-client";
import { useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, useWindowDimensions, View } from "react-native";
import { railTaskTitle } from "../../../../packages/ui/src/rail-task-title.ts";
import {
  macSession,
  macSessionWords as W,
  sessionTitle,
} from "../../../../packages/ui/src/settings/mac-session.ts";
import { sameShown } from "../../../../packages/ui/src/stamp.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked } from "../theme/index.ts";
import { SettingsGroup, SettingsRow } from "./SettingsRows.tsx";
import { Button, Txt } from "./ui.tsx";

export function MacSessionRow({
  bot,
  task,
  canStop,
  connection,
  mac,
  onOpen,
  onLost,
}: NonNullable<ReturnType<typeof macSession>> & {
  connection: ConnectionState;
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
  const current = () => {
    const now = client.store.get();
    if (!mounted.current || !sameConnection(now.connection)) return null;
    const session = macSession(now);
    return session?.bot.id === bot.id && session.task.key === task.key ? session : null;
  };
  const stop = async () => {
    if (pending.current || !current()?.canStop) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      const stopped = await send({
        type: "stopMac",
        key: task.key,
        stamp: gatewayStamp(connection),
      });
      if (stopped && current())
        AccessibilityInfo.announceForAccessibilityWithOptions(W.stopped, { queue: true });
    } catch (reason) {
      // A drop takes the row away before the pending call rejects.
      const now = client.store.get().connection;
      if (now.status !== "connected" && sameConnection(now))
        return onLost(`Couldn’t confirm that ${bot.name} stopped using ${mac}.`);
      if (!current()) return;
      const line =
        reason instanceof EngineRefusal
          ? W.stopFailed
          : "Couldn’t confirm that computer use stopped.";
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
        {canStop && (
          <Button
            testID="stop-mac"
            small
            label={W.stopIt}
            spoken={redact(`Stop computer use by ${bot.name} on ${mac}, ${chat}`)}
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
