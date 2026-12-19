import type { Bot } from "@clawtrate/core";
import { HStack, Host, Image, Menu, Picker, Text as UIText } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  disabled,
  font,
  foregroundStyle,
  pickerStyle,
  tag,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { View } from "react-native";
import { editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import {
  closedToFor,
  WHO_CAN_ASK,
  WHO_CAN_ASK_LABEL,
  whoCanAsk,
  whoCanAskLine,
  type WhoCanAsk,
} from "../../../../packages/ui/src/bots/who-can-ask.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { FastModeRow } from "./FastModeRow.tsx";
import { Txt } from "./ui.tsx";

/** "Who can ask this bot": the system's menu of the three choices, and a switch per chosen bot. */
export function ProfileWhoCanAsk({
  bot,
  others,
  shown,
}: {
  bot: Bot;
  others: readonly Bot[];
  shown: ShownStamp | null;
}) {
  const { client, send, redactExcerpt } = useRuntime();
  const { c, scheme } = useTheme();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const { who, chosen } = whoCanAsk(bot, others);
  const write = async (next: WhoCanAsk, picked: readonly string[]) => {
    const now = client.store.get();
    if (!shown || !now.connection.canAdmin || busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await send({
        type: "setBotClosedTo",
        botId: bot.id,
        closedTo: closedToFor(next, picked),
        stamp: editStamp(now, shown),
      });
    } catch (error) {
      setFailure(refusalWords(error, redactExcerpt));
    } finally {
      setBusy(false);
    }
  };
  const value = WHO_CAN_ASK.find((choice) => choice.id === who)!.name;
  return (
    <>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: S["space-3"],
          minHeight: TOUCH.taskRow,
        }}
      >
        <View style={{ flexGrow: 1, flexShrink: 1, gap: 2 }}>
          <Txt accessibilityElementsHidden>{WHO_CAN_ASK_LABEL}</Txt>
          <Txt
            testID="who-can-ask-line"
            accessibilityRole={failure ? "alert" : undefined}
            size={S["text-sm"]}
            color={failure ? "danger" : "text-muted"}
          >
            {failure ?? whoCanAskLine(who, bot.name)}
          </Txt>
        </View>
        <Host matchContents colorScheme={scheme}>
          <Menu
            testID="who-can-ask"
            label={
              <HStack spacing={4}>
                <UIText
                  testID="who-can-ask-value"
                  modifiers={[font({ textStyle: "subheadline" }), foregroundStyle(c["text-muted"])]}
                >
                  {value}
                </UIText>
                <Image systemName="chevron.up.chevron.down" size={12} color={c["text-faint"]} />
              </HStack>
            }
            modifiers={[
              accessibilityLabel(`${WHO_CAN_ASK_LABEL}, ${value}`),
              disabled(!shown || busy),
              tint(c.accent),
            ]}
          >
            <Picker
              label={WHO_CAN_ASK_LABEL}
              selection={who}
              onSelectionChange={(next) => {
                if (next === null || next === who) return;
                void Haptics.selectionAsync().catch(() => {});
                void write(next as WhoCanAsk, chosen);
              }}
              modifiers={[pickerStyle("inline")]}
            >
              {WHO_CAN_ASK.map((choice) => (
                <UIText key={choice.id} testID="who-can-ask-choice" modifiers={[tag(choice.id)]}>
                  {choice.name}
                </UIText>
              ))}
            </Picker>
          </Menu>
        </Host>
      </View>
      {who === "chosen" &&
        others.map((other) => (
          <FastModeRow
            key={other.id}
            id={`who-can-ask-${other.id}`}
            label={other.name}
            line={null}
            on={chosen.includes(other.id)}
            disabled={!shown || busy}
            onSwitch={(on) =>
              void write(
                "chosen",
                on ? [...chosen, other.id] : chosen.filter((id) => id !== other.id),
              )
            }
          />
        ))}
    </>
  );
}
