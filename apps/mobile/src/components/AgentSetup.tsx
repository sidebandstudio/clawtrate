import type { ClawtrateState, EngineAgent } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { AccessibilityInfo, Linking, TextInput, View } from "react-native";
import { OWNER_DOES } from "../../../../packages/ui/src/access.ts";
import { mayUpdateAgent } from "../../../../packages/ui/src/setup/agent-update.ts";
import {
  AGENT_FACTS,
  DEVICE_LINE,
  DEVICE_START,
  FIRST_RUN_WORDS as W,
  installs,
  isOff,
  isBroken,
  leadsWithCommand,
  NOT_THE_APP,
  onWindows,
  startsSignIn,
  toSetUp,
  usesNpm,
} from "../../../../packages/ui/src/setup/first-run-words.ts";
import type { Doing, useAgentSignIn } from "../agent-sign-in.ts";
import { offersFreeModels, type botAccounts } from "../presentation/new-bot.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { AgentCommand, AgentUpdate, OtherWays } from "./AgentUpdate.tsx";
import { FreeModels } from "./FreeModels.tsx";
import { Button, Txt } from "./ui.tsx";

type Setup = NonNullable<ReturnType<typeof botAccounts>["setup"]> &
  ReturnType<typeof useAgentSignIn>;

export function Code({
  held,
  row,
  setup,
}: {
  held: Extract<Doing, { step: "device" | "paste" }>;
  row: Pick<EngineAgent, "agent" | "signsInBy">;
  setup: Pick<Setup, "current" | "cancel" | "sendCode">;
}) {
  const { c } = useTheme();
  const [typed, setTyped] = useState("");
  const { agent } = row;
  const name = AGENT_FACTS[agent].name;
  // Until this phone is connected again, a press would do nothing and say nothing.
  const ready = setup.current();
  const open = () => {
    if (setup.current()) void Linking.openURL(held.url).catch(() => {});
  };
  if (held.step === "device")
    return (
      <>
        <Txt>{DEVICE_LINE[agent] ?? W.deviceLine}</Txt>
        <Txt selectable size={S["text-lg"]} style={{ fontFamily: FONTS.mono }}>
          {held.code}
        </Txt>
        <Button label={W.openThePage} disabled={!ready} onPress={open} />
        {row.signsInBy !== undefined && (
          <Button label={W.cancel} disabled={!ready} onPress={() => setup.cancel(held.key)} />
        )}
        <Txt color="text-muted">{W.waitingForEntry}</Txt>
      </>
    );
  if (held.sent) return <Txt color="text-muted">{W.waitingFor(name)}</Txt>;
  const submit = () => {
    if (setup.sendCode(held, typed.trim())) setTyped("");
  };
  return (
    <>
      <Txt>{W.pasteLine(name)}</Txt>
      <TextInput
        testID="setup-paste"
        accessibilityLabel={W.pasteCode}
        placeholder={W.pasteCode}
        placeholderTextColor={c["text-faint"]}
        value={typed}
        onChangeText={setTyped}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        returnKeyType="go"
        onSubmitEditing={submit}
        style={{
          minHeight: TOUCH.large,
          paddingHorizontal: S["space-3"],
          backgroundColor: c["bg-inset"],
          color: c.text,
          borderRadius: S["radius-sm"],
          fontSize: TOUCH.bodyText,
        }}
      />
      <Button
        testID="setup-send"
        label={W.signIn}
        disabled={!typed.trim() || !ready}
        style={{ minHeight: TOUCH.taskRow }}
        onPress={submit}
      />
      <Button
        label={W.openSignInPage}
        disabled={!ready}
        style={{ minHeight: TOUCH.taskRow }}
        onPress={open}
      />
    </>
  );
}

export function AgentSetup({ state, setup }: { state: ClawtrateState; setup: Setup }) {
  const { computer, doing, busy } = setup;
  const openAgain =
    setup.missedNow &&
    setup.rows.some((row) => row.state === "not-found" && onWindows(row.installCommand))
      ? W.openAgain(computer)
      : null;
  useEffect(() => {
    if (openAgain)
      AccessibilityInfo.announceForAccessibilityWithOptions(openAgain, { queue: true });
  }, [openAgain]);
  if (!mayUpdateAgent(state.connection)) return <Txt color="text-muted">{OWNER_DOES}</Txt>;
  const step = (row: EngineAgent) => {
    const { agent } = row;
    const { name, maker } = AGENT_FACTS[agent];
    const key = `${agent}:${agent}`;
    const held = doing?.key === key ? doing : null;
    if (held?.step === "paste" || held?.step === "device")
      return <Code row={row} setup={setup} held={held} />;
    if (installs(row))
      return (
        <Txt color="text-muted">
          {row.installStep
            ? W.installStep[row.installStep](name, maker, row.installSize)
            : W.installing(name)}
        </Txt>
      );
    if (held?.step === "busy")
      return (
        <Txt color="text-muted" accessibilityState={{ busy: true }}>
          {held.words ?? W.waitingFor(name)}
        </Txt>
      );
    if (row.state === "looking") return <Txt color="text-muted">{W.looking(computer)}</Txt>;
    if (isOff(row))
      return row.programUntried !== undefined ? (
        <Txt color="text-muted">{W.untried(name, row.programUntried)}</Txt>
      ) : (
        <AgentUpdate state={state} row={row} busy={busy} />
      );
    if (row.state === "unchecked" && !isBroken(row))
      return <Txt color="text-muted">{W.unchecked(name)}</Txt>;
    if (isBroken(row))
      return (
        <>
          <Txt color="text-muted" size={S["text-sm"]}>
            {W.doesntStart(name)}
          </Txt>
          {row.installCommand && (
            <>
              <Txt color="text-muted" size={S["text-sm"]}>
                {W.installAgain(row)}
              </Txt>
              <AgentCommand command={row.installCommand} testID={`setup-copy-${agent}`} />
            </>
          )}
          {setup.missedNow && row.sameCopy && (
            <Txt color="text-muted" size={S["text-sm"]}>
              {W.oldCopyFirst}
            </Txt>
          )}
        </>
      );
    if (row.freeModels === "offered") {
      const free = state.accounts.accounts.find(
        (each) => each.provider === agent && offersFreeModels(each),
      );
      return (
        free && (
          <FreeModels
            testID="setup-free-models"
            account={free}
            connection={state.connection}
            computer={computer}
          />
        )
      );
    }
    const stopped =
      held?.step === "said" &&
      held.stopped !== undefined &&
      (!row.signingInId || row.signingInId === held.stopped);
    if (row.signingIn && !stopped) return <Txt color="text-muted">{W.signingIn(name)}</Txt>;
    const missing = row.state === "not-found";
    if (!missing && row.state !== "not-signed-in") return null;
    const allowed = missing ? row.canInstall : startsSignIn(row);
    const command = missing ? row.installCommand : row.signInCommand;
    const failure = held?.step === "said" ? held.words : null;
    const label = missing ? W.install(name) : W.signIn;
    const leads = leadsWithCommand(row);
    const shell = onWindows(row.installCommand) ? "PowerShell" : "Terminal";
    const byHand =
      (leads && NOT_THE_APP[agent]) ||
      (command
        ? usesNpm(command)
          ? `${W.needsNode} ${W.nodeSite} ${W.afterNode(maker)}`
          : // pi's command opens pi's own screen, where /login signs in.
            agent === "pi" && !missing
            ? W.piSignIn(shell)
            : W.runCommand(maker, shell)
        : missing
          ? `Install ${name} on ${computer}, then press Check again.`
          : W.signInThere(name));
    return (
      <>
        {failure && <Txt color="danger">{failure}</Txt>}
        {allowed && (
          <>
            <Txt color="text-muted" size={S["text-sm"]}>
              {missing ? toSetUp(agent, computer) : W.notSignedInOn(name, computer)}
            </Txt>
            {!missing && DEVICE_START[agent] && <Txt color="text-muted">{DEVICE_START[agent]}</Txt>}
            <Button
              label={label}
              spoken={missing ? `${label} on ${computer}` : `${label}, ${name} on ${computer}`}
              testID={`setup-${missing ? "install" : "sign-in"}-${agent}`}
              disabled={busy}
              onPress={() => (missing ? setup.install(key) : setup.start(key))}
            />
          </>
        )}
        {!allowed && (
          <Txt color="text-muted" size={S["text-sm"]}>
            {missing && row.launcherRefused
              ? leads
                ? W.cantStartFound(name, computer)
                : W.cantStartCopy(name, computer, maker)
              : !command
                ? byHand
                : missing
                  ? W.cantInstall(computer, maker)
                  : W.notSignedInOn(name, computer)}
          </Txt>
        )}
        {leads && command && (
          <>
            <Txt size={S["text-sm"]} color="text-muted">
              {byHand}
            </Txt>
            <AgentCommand command={command} testID={`setup-copy-${agent}`} />
          </>
        )}
        {!leads && (allowed ? failure || (missing && row.installUnfinished) : command) && (
          <OtherWays testID={`setup-other-ways-${agent}`} line={byHand}>
            {command && <AgentCommand command={command} testID={`setup-copy-${agent}`} />}
          </OtherWays>
        )}
      </>
    );
  };
  return (
    <View style={{ gap: S["space-4"] }}>
      <Txt accessibilityRole="header" weight="medium">
        {W.part} · {W.on(computer)}
      </Txt>
      {setup.rows.map((row) => {
        const action = step(row);
        return (
          action && (
            <View key={row.agent} style={{ gap: S["space-2"] }}>
              <Txt weight="medium" accessibilityRole="header">
                {leadsWithCommand(row)
                  ? W.install(AGENT_FACTS[row.agent].name)
                  : AGENT_FACTS[row.agent].name}
              </Txt>
              {action}
            </View>
          )
        );
      })}
      <Button testID="setup-check" label={W.checkAgain} onPress={() => setup.check(true)} />
      {openAgain && <Txt color="text-muted">{openAgain}</Txt>}
    </View>
  );
}
