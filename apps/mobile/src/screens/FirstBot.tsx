import { gatewayStamp, type ClawtrateState } from "@clawtrate/core";
import { useRef, useState, type ComponentRef } from "react";
import {
  Keyboard,
  type LayoutRectangle,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import type Svg from "react-native-svg";
import { asksNotYetFact, asksNotYetLine } from "../../../../packages/ui/src/bots/asks-not-yet.ts";
import {
  ASK_FIRST_CHOICES,
  FIRST_BOT_NAME,
  uncheckedAgent,
} from "../../../../packages/ui/src/bots/words.ts";
import { atStart } from "../../../../packages/ui/src/format.ts";
import { AgentSetup } from "../components/AgentSetup.tsx";
import { Composer } from "../components/Composer.tsx";
import {
  capturePicture,
  CreaturePicker,
  PictureForCapture,
} from "../components/CreaturePicker.tsx";
import { FreeModels } from "../components/FreeModels.tsx";
import { ChevronIcon } from "../components/icons.tsx";
import { KeyboardPadding } from "../components/KeyboardPadding.tsx";
import { useNavBar } from "../components/NavBar.tsx";
import { Button, Txt, useSpoken, foldState } from "../components/ui.tsx";
import { FIRST_DRAFT, type FirstBotFlow } from "../presentation/first-bot.ts";
import {
  noAccountsOn,
  READ_ACCOUNTS_AGAIN,
  READING_ACCOUNTS,
  useRefreshAccounts,
} from "../presentation/new-bot.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";

export function FirstBot({
  state,
  first,
  active,
}: {
  state: ClawtrateState;
  first: NonNullable<FirstBotFlow["first"]>;
  active: boolean;
}) {
  const { c } = useTheme();
  const navBar = useNavBar();
  const { send, redact } = useRuntime();
  const { connection } = state;
  const { readingAccounts, refresh } = useRefreshAccounts(send, active, connection.connectedAt);
  const { choices, working, ready, failed, patch } = first;
  const choose = choices.length > 1;
  const selected = choices.find((account) => account.id === first.account);
  const [open, setOpen] = useState(false);
  const svg = useRef<Svg>(null);
  const name = first.name.trim() || FIRST_BOT_NAME;
  const machine = redact(first.on);
  const stack = stacked(useWindowDimensions().fontScale);
  const rule = { borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border };
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const viewport = useRef(0);
  const card = useRef<LayoutRectangle | null>(null);
  const row = useRef(0);
  const reveal = () => {
    if (!choose || open || !viewport.current || !card.current) return;
    const { y, height } = card.current;
    // At larger text sizes the keyboard may leave room for only the required choice.
    const below = y + height + S["space-1"] - viewport.current;
    if (below > 0)
      scroll.current?.scrollTo({ y: Math.min(below, y + row.current), animated: false });
  };
  const said = first.note || working ? (first.note ?? first.disabled) : null;
  useSpoken(said);
  const toggle = () => {
    Keyboard.dismiss();
    setOpen(!open);
  };
  return (
    <>
      <ScrollView
        ref={scroll}
        testID="home"
        onLayout={({ nativeEvent }) => {
          viewport.current = nativeEvent.layout.height;
          reveal();
        }}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: S["space-4"],
          paddingBottom: S["space-4"],
          gap: choose ? S["space-2"] : S["space-3"],
        }}
      >
        <View
          style={{ paddingHorizontal: S["space-1"], gap: choose ? S["space-1"] : S["space-2"] }}
        >
          <Txt accessibilityRole="header" weight="strong" size={S["text-lg"]}>
            Make your first bot
          </Txt>
          <Txt color="text-muted" size={S["text-md"]}>
            {atStart(machine)} has no bots yet.{" "}
            {first.name.trim()
              ? `Your first message makes ${redact(name)}.`
              : "Enter a name for your bot."}
          </Txt>
        </View>
        <View
          onLayout={({ nativeEvent }) => {
            card.current = nativeEvent.layout;
            reveal();
          }}
          style={{
            backgroundColor: c["bg-bubble"],
            borderRadius: S["radius-lg"],
            paddingHorizontal: S["space-3"],
            paddingBottom: choose ? S["space-2"] : S["space-3"],
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: S["space-3"],
              paddingVertical: choose ? S["space-2"] : S["space-3"],
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Choose picture"
              {...foldState(open)}
              disabled={working}
              onPress={() => toggle()}
            >
              <PictureForCapture choice={first.picture} size={TOUCH.avatarRow} svg={svg} />
            </Pressable>
            <TextInput
              testID="first-bot-name"
              accessibilityLabel="Bot name"
              value={first.name}
              onChangeText={(name) => patch({ name })}
              placeholder="Name"
              placeholderTextColor={c["text-faint"]}
              editable={!working}
              maxLength={40}
              selectTextOnFocus
              style={{
                flex: 1,
                minHeight: S["tap-min"],
                backgroundColor: c["bg-inset"],
                color: c.text,
                fontFamily: FONTS.medium,
                fontSize: TOUCH.bodyText,
                borderRadius: 999,
                paddingHorizontal: S["space-4"],
              }}
            />
          </View>
          {choose && (
            <View
              onLayout={({ nativeEvent }) => {
                row.current = nativeEvent.layout.y;
                reveal();
              }}
              style={{ ...rule, gap: S["space-1"], paddingVertical: S["space-1"] }}
            >
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel="Runs on"
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: S["space-2"],
                }}
              >
                <Txt color="text-muted" style={!stack && { marginRight: "auto" }}>
                  Runs on
                </Txt>
                {choices.map((account) => (
                  <Button
                    key={account.id}
                    testID={`first-bot-${account.provider}`}
                    label={uncheckedAgent(account)}
                    small
                    checked={account.id === first.account}
                    disabled={working}
                    onPress={() => patch({ account: account.id })}
                  />
                ))}
              </View>
              <Txt
                testID="first-bot-plan"
                accessibilityLiveRegion="polite"
                size={S["text-sm"]}
                color="text-muted"
              >
                {selected
                  ? redact(selected.title ?? selected.label ?? "Subscription")
                  : first.disabled}
              </Txt>
            </View>
          )}
          <Pressable
            testID="first-bot-picture"
            accessibilityRole="button"
            {...foldState(open)}
            disabled={working}
            onPress={() => toggle()}
            style={({ pressed }) => ({
              ...rule,
              minHeight: S["tap-min"],
              flexDirection: "row",
              alignItems: "center",
              gap: S["space-2"],
              backgroundColor: pressed ? c["bg-hover"] : undefined,
            })}
          >
            <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
              <ChevronIcon color={c["text-muted"]} />
            </View>
            <Txt color="text-muted">Picture</Txt>
          </Pressable>
          {open && (
            <View
              pointerEvents={working ? "none" : "auto"}
              style={{ gap: S["space-3"], paddingBottom: S["space-3"] }}
            >
              <CreaturePicker choice={first.picture} onChoose={(picture) => patch({ picture })} />
            </View>
          )}
          {!choose && (
            <View
              style={{
                ...rule,
                minHeight: S["tap-min"],
                flexDirection: stack ? "column" : "row",
                alignItems: stack ? "flex-start" : "center",
                justifyContent: "space-between",
                paddingVertical: S["space-2"],
                gap: S["space-1"],
              }}
            >
              <Txt>Runs on</Txt>
              <Txt color="text-muted">
                {choices[0]
                  ? uncheckedAgent(choices[0])
                  : failed
                    ? "Couldn't check"
                    : ready
                      ? "Not set up"
                      : READING_ACCOUNTS}
              </Txt>
            </View>
          )}
          {first.notYet !== null && (
            <View style={{ ...rule, gap: S["space-2"], paddingVertical: S["space-2"] }}>
              <Txt testID="first-bot-asks-not-yet" size={S["text-sm"]} color="text-muted">
                {first.full
                  ? asksNotYetFact(first.notYet)
                  : asksNotYetLine(first.notYet, redact(name))}
              </Txt>
              <View style={{ alignItems: "flex-start" }}>
                <Button
                  testID="first-bot-full"
                  label={ASK_FIRST_CHOICES[1].name}
                  small
                  checked={first.full}
                  disabled={working}
                  onPress={() => patch({ full: !first.full })}
                />
              </View>
            </View>
          )}
          {choices.length > 0 && first.checking && (
            <Txt testID="first-bot-checking" size={S["text-sm"]} color="text-muted">
              Still checking the other agents…
            </Txt>
          )}
          {choices.length ? (
            <Txt size={S["text-sm"]} color="text-muted">
              You can change the name and picture in Profile.
            </Txt>
          ) : first.setup ? (
            <AgentSetup state={state} setup={first.setup} />
          ) : first.free ? (
            <FreeModels
              account={first.free}
              connection={connection}
              computer={machine}
              testID="first-bot-free-models"
            />
          ) : (
            (ready || failed) && (
              <View style={{ alignItems: "flex-start", gap: S["space-2"] }}>
                <Txt size={S["text-sm"]} color="text-muted">
                  {failed
                    ? `Couldn't load the accounts on ${machine}.`
                    : noAccountsOn(machine, state.accounts)}
                </Txt>
                <Button
                  testID="first-bot-refresh"
                  label={readingAccounts ? READING_ACCOUNTS : READ_ACCOUNTS_AGAIN}
                  busy={readingAccounts}
                  disabled={readingAccounts}
                  onPress={refresh}
                />
              </View>
            )
          )}
        </View>
      </ScrollView>
      {/* Under Home's navigation bar, the message box's room for the keyboard is measured in the window. */}
      <KeyboardPadding automaticOffset={navBar}>
        {said && (
          <Txt
            accessibilityLiveRegion="polite"
            color={first.note && !working ? "danger" : "text-muted"}
            size={S["text-sm"]}
            style={{ paddingHorizontal: S["space-5"], paddingBottom: S["space-2"] }}
          >
            {said}
          </Txt>
        )}
        <Composer
          firstMessage={{
            name,
            busy: working,
            disabled: first.disabled,
            send: (text) => void first.submit(text, () => capturePicture(svg.current)),
          }}
          taskKey={null}
          transcript={undefined}
          connected
          connection={connection}
          opened={gatewayStamp(connection)}
          wait={null}
          draft={FIRST_DRAFT}
          autoFocus={active}
        />
      </KeyboardPadding>
    </>
  );
}
