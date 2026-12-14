import { gatewayStamp, type ClawtrateState } from "@clawtrate/core";
import { useRef, useState } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import type Svg from "react-native-svg";
import { FIRST_BOT_NAME, uncheckedAgent } from "../../../../packages/ui/src/bots/words.ts";
import { atStart } from "../../../../packages/ui/src/format.ts";
import { Composer } from "../components/Composer.tsx";
import {
  capturePicture,
  CreaturePicker,
  PictureForCapture,
} from "../components/CreaturePicker.tsx";
import { CheckIcon, ChevronIcon } from "../components/icons.tsx";
import { KeyboardPadding } from "../components/KeyboardPadding.tsx";
import { Button, Choice, Txt } from "../components/ui.tsx";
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
  const { c, scheme } = useTheme();
  const { send, redact } = useRuntime();
  const { connection } = state;
  const { readingAccounts, refresh } = useRefreshAccounts(send, active, connection.connectedAt);
  const { choices, working, ready, failed, patch } = first;
  const [open, setOpen] = useState(false);
  const svg = useRef<Svg>(null);
  const name = first.name.trim() || FIRST_BOT_NAME;
  const machine = redact(first.on);
  const stack = stacked(useWindowDimensions().fontScale);
  const rule = { borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.border };
  const toggle = () => {
    Keyboard.dismiss();
    setOpen(!open);
  };
  return (
    <>
      <ScrollView
        testID="home"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: S["space-4"],
          paddingBottom: S["space-4"],
          gap: S["space-3"],
        }}
      >
        <View style={{ paddingHorizontal: S["space-1"], gap: S["space-2"] }}>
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
          style={{
            backgroundColor: c["bg-bubble"],
            borderRadius: S["radius-lg"],
            paddingHorizontal: S["space-3"],
            paddingBottom: S["space-3"],
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: S["space-3"],
              paddingVertical: S["space-3"],
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Choose picture"
              accessibilityState={{ expanded: open }}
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
              keyboardAppearance={scheme}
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
          <Pressable
            testID="first-bot-picture"
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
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
            <Txt color={choices.length > 1 ? "text-muted" : "text"}>Runs on</Txt>
            {choices.length < 2 && (
              <Txt color="text-muted">
                {choices[0]
                  ? uncheckedAgent(choices[0])
                  : failed
                    ? "Couldn't check"
                    : ready
                      ? "Not set up"
                      : READING_ACCOUNTS}
              </Txt>
            )}
          </View>
          {choices.length > 1 && (
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel="Runs on"
              style={{ gap: S["space-1"], marginBottom: S["space-2"] }}
            >
              {choices.map((account) => (
                <Choice
                  key={account.id}
                  testID={`first-bot-${account.provider}`}
                  label={uncheckedAgent(account)}
                  detail={redact(account.title ?? account.label ?? "Subscription")}
                  selected={account.id === first.account}
                  selectedAccessory={<CheckIcon color={c.text} />}
                  disabled={working}
                  onPress={() => patch({ account: account.id })}
                />
              ))}
            </View>
          )}
          {choices.length ? (
            <Txt size={S["text-sm"]} color="text-muted">
              You can change the name and picture in Profile.
            </Txt>
          ) : (
            (ready || failed) && (
              <View style={{ alignItems: "flex-start", gap: S["space-2"] }}>
                <Txt size={S["text-sm"]} color="text-muted">
                  {failed ? `Couldn't load the accounts on ${machine}.` : noAccountsOn(machine)}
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
      <KeyboardPadding>
        {(first.note || working || (choices.length > 1 && !first.account)) && (
          <Txt
            accessibilityLiveRegion="polite"
            color={first.note && !working ? "danger" : "text-muted"}
            size={S["text-sm"]}
            style={{ paddingHorizontal: S["space-5"], paddingBottom: S["space-2"] }}
          >
            {first.note ?? first.disabled}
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
