// Settings › Subscriptions on the engine, from the iPhone: each agent's subscriptions with the words the
// desktop's rows say, and under each the bots that run on it, a tap opening that bot. A named
// subscription is renamed as on the desktop. A signed-out one has Sign in on its own card where the
// engine starts a sign-in away (`agent-sign-in.ts`); an agent that signs in only in its own terminal
// has the command to run there under Other ways, and otherwise one grey line says where. It offers
// nothing that would only look like a sign-in.

import type { ClawtrateState, GatewayAccount, GatewayStamp } from "@clawtrate/core";
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  Linking,
  Modal,
  RefreshControl,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import {
  botsOn,
  isAgentsOwn,
  nameProblem,
  providerRowState,
  RUNS_ON_WORDS as W,
  signedInDot,
  signedOut,
  subscriptionGroups,
  subscriptionName,
} from "../../../../packages/ui/src/bots/runs-on-words.ts";
import { ENGINE_AGENT_NAMES } from "../../../../packages/ui/src/bots/words.ts";
import { OWNER_DOES, runsComputer } from "../../../../packages/ui/src/access.ts";
import { mayUpdateAgent } from "../../../../packages/ui/src/setup/agent-update.ts";
import { copiedWords } from "../../../../packages/ui/src/cards/raw-format.ts";
import {
  DEVICE_LINE,
  DEVICE_START,
  FIRST_RUN_WORDS,
  isOff,
  startsSignIn,
} from "../../../../packages/ui/src/setup/first-run-words.ts";
import { useAgentSignIn } from "../agent-sign-in.ts";
import { Code } from "../components/AgentSetup.tsx";
import { AgentUpdate, OtherWays } from "../components/AgentUpdate.tsx";
import { FreeModels } from "../components/FreeModels.tsx";
import { ScreenFrame } from "../components/ScreenFrame.tsx";
import { SheetHeader } from "../components/SheetHeader.tsx";
import { SettingsDivider, SettingsGroup, SettingsRow } from "../components/SettingsRows.tsx";
import { useSheetAnimation } from "../components/motion.ts";
import { Button, SHEET_TURNS, Txt } from "../components/ui.tsx";
import { useOpenedOn } from "../gateway-read.ts";
import { offersFreeModels } from "../presentation/new-bot.ts";
import { useRuntime } from "../runtime.ts";
import { copyAndSay } from "./SelectText.tsx";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";

export const PROVIDERS_TITLE = W.section;
/** Where a subscription signs in again whose sign-in the engine doesn't start from the phone. */
export const SIGN_IN_ON_COMPUTER = "To sign in, open Subscriptions in Clawtrate on your computer.";
/** An agent that signs in only in its own terminal, over the command the engine gave for it. */
export const signInWith = (name: string, where: string) =>
  `To sign in to ${name}, run this on ${where}.`;
/**
 * pi's, whose command opens pi's own screen, where /login signs in to one provider. This page has no
 * Check again: it refreshes when pulled down.
 */
export const piSignInWith = (where: string) =>
  `To sign in to pi, run this on ${where}, type /login and choose a provider.`;

/** A rename the engine answered with no reason: it may or may not have taken. */
export const UNCONFIRMED = "Clawtrate couldn't confirm the new name.";

/**
 * The subscription being renamed, what its field holds and the name it opened on. Settings keeps
 * it, so it outlasts this page being drawn again when the iPhone Duo folds or opens.
 */
export type Rename = { id: string; draft: string; was: string; busy?: boolean; error?: string };
type SetRename = Dispatch<SetStateAction<Rename | null>>;

const needsSignIn = (account: GatewayAccount) =>
  signedOut(account) || account.ownSignIn === "not-signed-in";

export function Providers({
  state,
  now,
  onOpenBot,
  contentStyle,
  rename,
  onRename,
}: {
  state: Pick<ClawtrateState, "connection" | "accounts" | "bots" | "engineAgents" | "tasksByBot">;
  now: number;
  onOpenBot: (botId: string) => void;
  contentStyle: ViewStyle;
  rename: Rename | null;
  onRename: SetRename;
}) {
  const { send, redact, generation } = useRuntime();
  const { c } = useTheme();
  // At large text Copy fills the row, so a sign-in command goes above it, whole.
  const stack = stacked(useWindowDimensions().fontScale);
  const { accounts, bots, connection, engineAgents } = state;
  const connected = connection.status === "connected";
  const [pulling, setPulling] = useState(false);
  const opened = useOpenedOn(connection);
  // Each opening looks at every subscription on its own folder, as the desktop's does, so a row
  // says its own sign-in; and again once a dropped connection is back.
  useEffect(() => {
    if (connected) void send({ type: "refreshAccounts", named: true }).catch(() => {});
  }, [connected, connection.connectedAt, send]);
  const pull = () => {
    setPulling(true);
    void send({ type: "refreshAccounts", named: true })
      .catch(() => {})
      .finally(() => setPulling(false));
  };
  const computer = connection.computer ?? "this computer";
  const groups = subscriptionGroups(accounts.accounts);
  const shownRename = rename && accounts.accounts.find((each) => each.id === rename.id);
  const nameOf = (id: string) => redact(bots.find((bot) => bot.id === id)?.name ?? id);
  const signedOutNow = accounts.accounts.filter(needsSignIn);
  const signIn = useAgentSignIn(
    state,
    () => void send({ type: "refreshAccounts", named: true }).catch(() => {}),
  );
  /** The agent of a signed-out subscription, where the engine starts its sign-in from here. */
  const starts = (account: GatewayAccount) =>
    needsSignIn(account)
      ? engineAgents?.find(
          (row) =>
            row.agent === account.provider &&
            startsSignIn(row) &&
            row.state !== "not-found" &&
            !isOff(row),
        )
      : undefined;
  // The command signs in the agent's own folder, so beside a named subscription it might not reach
  // the one signed out.
  const byHand = (engineAgents ?? []).flatMap((row) => {
    const own = accounts.accounts.filter((account) => account.provider === row.agent);
    return row.signInCommand !== undefined &&
      !startsSignIn(row) &&
      own.length === 1 &&
      needsSignIn(own[0]!)
      ? [{ agent: row.agent, command: row.signInCommand }]
      : [];
  });
  const box: ViewStyle = {
    flexDirection: stack ? "column" : "row",
    alignItems: stack ? "stretch" : "center",
    gap: S["space-2"],
    padding: stack ? S["space-3"] : S["space-2"],
    paddingLeft: S["space-3"],
    borderRadius: S["radius-sm"],
    backgroundColor: c["bg-inset"],
  };
  const signInHere = (account: GatewayAccount, name: string) => {
    const row = starts(account);
    if (!row) return null;
    const { agent } = row;
    const id = isAgentsOwn(account) ? agent : account.id;
    const held = signIn.doing?.key === account.id ? signIn.doing : null;
    const said = held?.step === "said" ? held.words : null;
    return (
      <>
        <SettingsDivider />
        <View
          testID={`providers-sign-in-${id}`}
          style={{ padding: S["space-4"], gap: S["space-2"] }}
        >
          {!mayUpdateAgent(connection) ? (
            <Txt size={S["text-sm"]} color="text-muted">
              {OWNER_DOES}
            </Txt>
          ) : held?.step === "paste" ? (
            <Code held={held} row={row} setup={signIn} />
          ) : held?.step === "device" ? (
            <>
              <Txt size={S["text-sm"]} color="text-muted">
                {DEVICE_LINE[agent] ?? FIRST_RUN_WORDS.deviceLine}
              </Txt>
              <View style={box}>
                <Txt
                  testID={`providers-sign-in-code-${id}`}
                  size={S["text-lg"]}
                  selectable
                  style={[{ fontFamily: FONTS.mono }, !stack && { flex: 1 }]}
                >
                  {held.code}
                </Txt>
                <Button
                  label={FIRST_RUN_WORDS.openThePage}
                  small
                  large={stack}
                  style={{ minHeight: TOUCH.taskRow }}
                  testID={`providers-sign-in-open-${id}`}
                  onPress={() => void Linking.openURL(held.url).catch(() => {})}
                />
                {row.signsInBy !== undefined && (
                  <Button
                    label={FIRST_RUN_WORDS.cancel}
                    small
                    large={stack}
                    style={{ minHeight: TOUCH.taskRow }}
                    testID={`providers-sign-in-cancel-${id}`}
                    onPress={() => signIn.cancel(account.id)}
                  />
                )}
              </View>
              <Txt size={S["text-sm"]} color="text-muted">
                {FIRST_RUN_WORDS.waitingForEntry}
              </Txt>
            </>
          ) : (
            <>
              <Txt size={S["text-sm"]} color={said === null ? "text-muted" : "danger"}>
                {said ?? DEVICE_START[agent] ?? FIRST_RUN_WORDS.signInOn(computer)}
              </Txt>
              <Button
                label={FIRST_RUN_WORDS.signIn}
                spoken={`${FIRST_RUN_WORDS.signIn}, ${name} on ${computer}`}
                large={stack}
                style={{ minHeight: TOUCH.taskRow }}
                disabled={!connected || held?.step === "busy"}
                busy={held?.step === "busy"}
                testID={`providers-sign-in-start-${id}`}
                onPress={() => signIn.start(account.id)}
              />
            </>
          )}
        </View>
      </>
    );
  };
  return (
    <>
      <ScrollView
        testID="providers"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={contentStyle}
        alwaysBounceVertical
        refreshControl={
          <RefreshControl
            refreshing={pulling}
            onRefresh={connected ? pull : undefined}
            tintColor={c["text-muted"]}
          />
        }
      >
        {groups.length === 0 && (
          <Txt color="text-muted" testID="providers-none">
            {accounts.status === "ready" ? W.noSubscriptions : "Loading…"}
          </Txt>
        )}
        {groups.flatMap((group) =>
          group.accounts.map((account, at) => {
            const program = at === 0 && engineAgents?.find((each) => each.agent === group.agent);
            const on = botsOn(account, accounts.bindings);
            const { line, warn, signIn } = providerRowState(
              account,
              accounts.accounts,
              on.length,
              computer,
              now,
            );
            const name = redact(subscriptionName(account, accounts.accounts));
            return (
              <SettingsGroup
                key={account.id}
                {...(at === 0 && { title: ENGINE_AGENT_NAMES[group.agent] ?? group.agent })}
              >
                <SettingsRow
                  label={name}
                  line={line}
                  lineTone={warn ? "warn" : undefined}
                  {...(signedInDot(signIn) && {
                    value: W.signedIn,
                    valueDot: "connected" as const,
                  })}
                  strong
                  testID={`provider-${account.id}`}
                />
                {program && (
                  <AgentUpdate
                    key={`${generation}:${program.agent}`}
                    state={state}
                    row={program}
                    grouped
                  />
                )}
                {signInHere(account, name)}
                {offersFreeModels(account) && (
                  <>
                    <SettingsDivider />
                    <View style={{ padding: S["space-4"] }}>
                      <FreeModels
                        account={account}
                        connection={connection}
                        computer={computer}
                        testID={`provider-free-models-${account.id}`}
                      />
                    </View>
                  </>
                )}
                {!isAgentsOwn(account) && connection.canManage && runsComputer(connection) && (
                  <>
                    <SettingsDivider />
                    <SettingsRow
                      label={W.name}
                      value={redact(account.label ?? "")}
                      testID={`provider-rename-${account.id}`}
                      disabled={!connected}
                      onPress={() =>
                        onRename({
                          id: account.id,
                          draft: account.label ?? "",
                          was: account.label ?? "",
                        })
                      }
                    />
                  </>
                )}
                {on.map((id) => (
                  <View key={id}>
                    <SettingsDivider />
                    <SettingsRow
                      label={nameOf(id)}
                      testID={`provider-bot-${id}`}
                      onPress={() => onOpenBot(id)}
                    />
                  </View>
                ))}
              </SettingsGroup>
            );
          }),
        )}
        {signedOutNow.some(
          (account) => !starts(account) && !byHand.some((row) => row.agent === account.provider),
        ) && (
          <Txt size={S["text-sm"]} color="text-muted" testID="providers-sign-in">
            {SIGN_IN_ON_COMPUTER}
          </Txt>
        )}
        {byHand.map(({ agent, command }) => (
          <View key={agent} testID={`providers-sign-in-${agent}`} style={{ gap: S["space-2"] }}>
            <Txt size={S["text-sm"]} color="text-muted">
              {FIRST_RUN_WORDS.notSignedInOn(ENGINE_AGENT_NAMES[agent] ?? agent, computer)}
            </Txt>
            <OtherWays
              testID={`providers-other-ways-${agent}`}
              line={
                agent === "pi"
                  ? piSignInWith(computer)
                  : signInWith(ENGINE_AGENT_NAMES[agent] ?? agent, computer)
              }
            >
              <View style={box}>
                <Txt
                  size={S["text-sm"]}
                  selectable
                  style={[{ fontFamily: FONTS.mono }, !stack && { flex: 1 }]}
                >
                  {command}
                </Txt>
                <Button
                  label={FIRST_RUN_WORDS.copy}
                  spoken={`${FIRST_RUN_WORDS.copy} ${command}`}
                  small
                  large={stack}
                  testID={`providers-copy-${agent}`}
                  onPress={() => void copyAndSay(command, copiedWords("command"))}
                />
              </View>
            </OtherWays>
          </View>
        ))}
      </ScrollView>
      {/* Beside the list, not in it: a list that doesn't keep taps would take Done's first tap to
          put the keyboard away. */}
      {rename && shownRename && (
        <RenameSheet
          account={shownRename}
          title={redact(subscriptionName(shownRename, accounts.accounts))}
          opened={opened}
          rename={rename}
          onRename={onRename}
        />
      )}
    </>
  );
}

/**
 * A named subscription's name in a field, focused, with Cancel and Done. Done sends the name the
 * field opened on as `was`, so a rename never overwrites one made meanwhile; refused, the engine's
 * sentence stays under the field with what was typed.
 */
function RenameSheet({
  account,
  title,
  opened,
  rename,
  onRename,
}: {
  account: GatewayAccount;
  title: string;
  opened: GatewayStamp;
  rename: Rename;
  onRename: SetRename;
}) {
  const { send, redact, client } = useRuntime();
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const { draft, was, busy = false, error } = rename;
  const latest = useRef(draft);
  const close = () => onRename((current) => (current === rename ? null : current));
  // Sent once: a second tap before the answer sends nothing more.
  const pending = useRef(false);
  const problem = nameProblem(draft, account.nameMax);
  const save = async () => {
    const text = latest.current;
    if (busy || pending.current || nameProblem(text, account.nameMax) !== null) return;
    pending.current = true;
    const attempt = { id: account.id, draft: text, was, busy: true };
    onRename(attempt);
    try {
      await send({
        type: "setAccountLabel",
        profileId: account.id,
        label: text.trim(),
        stamp: opened,
        was,
      });
      onRename((current) => (current === attempt ? null : current));
    } catch (failure) {
      // With no reason given, whether the name took isn't known.
      const message = failure instanceof Error ? failure.message : String(failure);
      const error = redact(message || UNCONFIRMED);
      // The field stays with what was typed; Done again renames over the name it has now.
      const now = client.store.get().accounts.accounts.find((each) => each.id === account.id);
      onRename((current) =>
        current === attempt ? { ...rename, draft: text, was: now?.label ?? was, error } : current,
      );
    } finally {
      pending.current = false;
    }
  };
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      animationType={sheet}
      presentationStyle="pageSheet"
      onRequestClose={() => {
        if (!busy && !pending.current) close();
      }}
    >
      <ScreenFrame top={false} style={{ flex: 1, backgroundColor: c.bg }}>
        <SheetHeader
          id="provider-rename"
          bodyID="provider-rename-sheet"
          title={title}
          cancel={{
            testID: "provider-rename-cancel",
            label: "Cancel",
            disabled: busy,
            onPress: close,
          }}
          action={{
            testID: "provider-rename-done",
            label: busy ? "Saving…" : W.done,
            disabled: problem !== null || busy,
            busy,
            onPress: () => void save(),
          }}
        />
        <View
          testID="provider-rename-sheet"
          style={{ paddingHorizontal: S["space-4"], gap: S["space-2"] }}
        >
          <Txt size={S["text-sm"]} color="text-faint">
            {W.name}
          </Txt>
          <TextInput
            testID="provider-rename-field"
            value={draft}
            onChangeText={(text) => {
              if (busy || pending.current) return;
              latest.current = text;
              onRename({ id: account.id, draft: text, was });
            }}
            autoFocus
            // Drawn again with a name half typed, the field goes on from it rather than selecting it.
            selectTextOnFocus={draft === was}
            editable={!busy}
            maxLength={account.nameMax}
            accessibilityLabel={W.name}
            autoCorrect={false}
            spellCheck={false}
            returnKeyType="done"
            submitBehavior="blurAndSubmit"
            onSubmitEditing={() => void save()}
            style={{
              minHeight: TOUCH.large,
              paddingHorizontal: S["space-3"],
              paddingVertical: S["space-2"],
              borderRadius: S["radius-lg"],
              borderWidth: 1,
              borderColor: c["border-strong"],
              backgroundColor: c["bg-raised"],
              color: c.text,
              fontFamily: FONTS.regular,
              fontSize: TOUCH.bodyText,
            }}
          />
          {(error ?? problem) !== null && (
            <Txt
              testID="provider-rename-error"
              size={S["text-sm"]}
              color="text-muted"
              accessibilityRole="alert"
            >
              {error ?? problem}
            </Txt>
          )}
        </View>
      </ScreenFrame>
    </Modal>
  );
}
