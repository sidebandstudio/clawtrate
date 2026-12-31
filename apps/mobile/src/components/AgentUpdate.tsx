import {
  createStore,
  ENGINE_UNCONFIRMED,
  gatewayStamp,
  sameStamp,
  type ClawtrateState,
  type EngineAgent,
  type GatewayStamp,
  type HelpSubject,
  type Store,
} from "@clawtrate/core";
import { RNHostView } from "@expo/ui/swift-ui";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, AppState, Pressable, useWindowDimensions, View } from "react-native";
import { updateToAsk } from "../../../../packages/ui/src/bots/words.ts";
import { copiedWords } from "../../../../packages/ui/src/cards/raw-format.ts";
import { machineName } from "../../../../packages/ui/src/format.ts";
import {
  agentUpdate,
  blocksBot,
  mayUpdateAgent,
} from "../../../../packages/ui/src/setup/agent-update.ts";
import {
  AGENT_FACTS,
  FIRST_RUN_WORDS as W,
} from "../../../../packages/ui/src/setup/first-run-words.ts";
import { useOpenedOn } from "../gateway-read.ts";
import { shownCommand } from "../presentation/connect-words.ts";
import { useRuntime, type Runtime } from "../runtime.ts";
import { copyAndSay } from "../screens/SelectText.tsx";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { ChevronIcon } from "./icons.tsx";
import { SettingsDivider } from "./SettingsRows.tsx";
import { Button, Txt } from "./ui.tsx";

type Programs = Pick<
  ClawtrateState,
  "connection" | "engineAgents" | "accounts" | "bots" | "tasksByBot"
>;

export function helpProgram(state: ClawtrateState, botId: string) {
  const bot = state.bots.find((each) => each.id === botId);
  if (!bot || bot.worksOn != null || state.help?.subject?.botId !== botId) return;
  const { checks } = state.help;
  // A check about another computer either names it or has no program finding.
  if (
    state.help.origin.target !== state.connection.target ||
    checks.some((each) => each.id === "computer")
  )
    return;
  const check = checks.find((each) => each.id === "program");
  if (check?.failureKind === undefined) return;
  const binding = state.accounts.bindings.find((each) => each.botId === botId);
  if (check.agent !== binding?.provider) return;
  const row = state.engineAgents?.find((each) => each.agent === check.agent);
  if (row && (!row.programNeeds || blocksBot(row, bot))) return row;
}

type Press = { opened: GatewayStamp; result: "pending" | "failed" | "unknown" };
type Presses = Partial<Record<EngineAgent["agent"], Press>>;
// The engine keeps progress, but only the requesting client hears how an attempt ended.
// Both pages can close and reopen before even the first progress arrives.
const presses = new WeakMap<Runtime["send"], Store<Presses>>();

export function AgentUpdate({
  state,
  row,
  subject,
  grouped = false,
  busy = false,
}: {
  state: Programs;
  row: EngineAgent;
  subject?: HelpSubject;
  grouped?: boolean;
  busy?: boolean;
}) {
  const { client, send, redact } = useRuntime();
  const stack = stacked(useWindowDimensions().fontScale);
  const { agent } = row;
  const { name } = AGENT_FACTS[agent];
  const { connection } = state;
  const opened = useOpenedOn(connection);
  const computer = machineName(connection);
  let store = presses.get(send);
  if (!store) {
    store = createStore<Presses>({});
    presses.set(send, store);
  }
  const held = useSyncExternalStore(store.subscribe, store.get)[agent];
  const press = held && sameStamp(held.opened, gatewayStamp(connection)) ? held : null;
  const status = agentUpdate(
    row,
    state,
    press?.result === "pending" ? "pending" : press ? "failed" : null,
  );
  const { running, waits, failed, label, byHand } = status;
  const line = running
    ? (waits ?? W.updating(name))
    : press?.result === "unknown" && !row.updateBroke
      ? ENGINE_UNCONFIRMED
      : status.failure;
  const live = connection.status === "connected" && sameStamp(opened, gatewayStamp(connection));
  const allowed = live && mayUpdateAgent(connection);
  const old = row.programNeeds !== undefined;
  const wasOld = useRef(false);
  const words = old && allowed && line ? redact(line) : null;
  useEffect(() => {
    if (words && AppState.currentState === "active")
      AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
  }, [words]);
  useEffect(() => {
    if (row.state === "looking") return;
    const changed = wasOld.current && !old;
    wasOld.current = old;
    if (!old && press) store.update((all) => ({ ...all, [agent]: undefined }));
    if (!changed || !live || AppState.currentState !== "active") return;
    if (!sameStamp(opened, gatewayStamp(client.store.get().connection))) return;
    if (row.state === "ready" && !row.checkFailed && !row.programUntried)
      AccessibilityInfo.announceForAccessibilityWithOptions(`${name} no longer needs an update.`, {
        queue: true,
      });
    if (subject) void send({ type: "helpCheck", subject }).catch(() => {});
  }, [agent, client, opened, live, name, old, press, row, send, store, subject]);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, [client]);
  if (!old) return null;
  const current = () => {
    if (!mounted.current || busy || AppState.currentState !== "active") return;
    const now = client.store.get();
    if (
      now.connection.status !== "connected" ||
      !sameStamp(opened, gatewayStamp(now.connection)) ||
      !mayUpdateAgent(now.connection)
    )
      return;
    const found = now.engineAgents?.find((each) => each.agent === agent);
    if (!found?.programNeeds || found.updating || found.updateWaits) return;
    if (subject && (now.help?.status !== "ready" || helpProgram(now, subject.botId) !== found))
      return;
    if (found.updateLosesChats && !row.updateLosesChats) return;
    return found;
  };
  const update = () => {
    const previous = store.get()[agent];
    if (previous?.result === "pending" && sameStamp(previous.opened, opened)) return;
    if (!current()?.canUpdate) return;
    const attempt: Press = { opened, result: "pending" };
    store.update((all) => ({ ...all, [agent]: attempt }));
    const end = (result: Press["result"] | null) => {
      if (store.get()[agent] !== attempt) return;
      store.update((all) => ({ ...all, [agent]: result ? { opened, result } : undefined }));
    };
    void send({ type: "updateAgent", agent }).then(
      (answer) => end(answer.result === "failed" ? "failed" : null),
      (error: unknown) => {
        if (error instanceof Error && error.name === "OutcomeUnknownError") return end("unknown");
        const latest = client.store.get().engineAgents?.find((each) => each.agent === agent);
        end(latest?.updateWaits ? null : "failed");
      },
    );
  };
  const first =
    row.programNeeds === "asks" ? updateToAsk(name, computer) : W.updateFirst(name, computer);
  const command = byHand?.command;
  const body = (
    <View
      testID={`agent-update-${agent}`}
      style={{ gap: S["space-2"], ...(grouped && { padding: S["space-4"] }) }}
    >
      <Txt size={S["text-sm"]} color={allowed && failed ? "danger" : "text-muted"}>
        {words ?? first}
      </Txt>
      {allowed && !running && row.updateLosesChats && (
        <Txt size={S["text-sm"]} color="text-muted">
          {W.losesChats(name, computer)}
        </Txt>
      )}
      {allowed && label && (
        <Button
          label={label}
          spoken={`${label}, ${name} on ${computer}`}
          large={stack}
          testID={`update-${agent}`}
          disabled={busy}
          onPress={update}
        />
      )}
      {allowed && byHand && (
        <>
          {command === undefined ? (
            <Txt size={S["text-sm"]} color="text-muted">
              {byHand.line}
            </Txt>
          ) : (
            <OtherWays testID={`update-other-ways-${agent}`} line={byHand.line}>
              <AgentCommand command={command} testID={`update-copy-${agent}`} />
            </OtherWays>
          )}
          {!subject && byHand.check && (
            <Button
              label={W.checkAgain}
              large={stack}
              testID={`update-check-${agent}`}
              onPress={() => {
                if (current()) void send({ type: "refreshAccounts", fresh: true }).catch(() => {});
              }}
            />
          )}
        </>
      )}
    </View>
  );
  return subject ? (
    <RNHostView matchContents={{ vertical: true }}>{body}</RNHostView>
  ) : grouped ? (
    <>
      <SettingsDivider />
      {body}
    </>
  ) : (
    body
  );
}

/** What only the person can do on that computer themselves, closed until it is pressed. */
export function OtherWays({
  line,
  testID,
  children,
}: {
  line: string;
  testID: string;
  children?: ReactNode;
}) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: S["space-2"] }}>
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={W.otherWays}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((was) => !was)}
        style={{
          flexDirection: "row",
          alignItems: "center",
          alignSelf: "flex-start",
          gap: S["space-1"],
          minHeight: TOUCH.taskRow,
        }}
      >
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <ChevronIcon color={c["text-muted"]} size={13} />
        </View>
        <Txt size={S["text-sm"]} color="text-muted">
          {W.otherWays}
        </Txt>
      </Pressable>
      {open && (
        <>
          <Txt size={S["text-sm"]} color="text-muted">
            {line}
          </Txt>
          {children}
        </>
      )}
    </View>
  );
}

export function AgentCommand({ command, testID }: { command: string; testID: string }) {
  const { c } = useTheme();
  const stack = stacked(useWindowDimensions().fontScale);
  return (
    <View
      style={{
        // Beside Copy, a long command runs off Get help's native row instead of wrapping.
        alignItems: stack ? "stretch" : "flex-start",
        gap: S["space-2"],
        padding: S["space-3"],
        borderRadius: S["radius-sm"],
        backgroundColor: c["bg-inset"],
      }}
    >
      <Txt
        size={S["text-sm"]}
        accessibilityLabel={command}
        style={{ fontFamily: FONTS.mono, alignSelf: "stretch" }}
      >
        {shownCommand(command)}
      </Txt>
      <Button
        label={W.copy}
        spoken={`${W.copy} ${command}`}
        small
        large={stack}
        testID={testID}
        onPress={() => void copyAndSay(command, copiedWords("command"))}
      />
    </View>
  );
}
