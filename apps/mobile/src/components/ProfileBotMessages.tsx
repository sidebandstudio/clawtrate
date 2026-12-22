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
  BOT_MESSAGES_CHOICES,
  BOT_MESSAGES_LABEL,
  botMessagesLine,
  useBotMessages,
  type BotMessages,
} from "../../../../packages/ui/src/bots/bot-messages.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { FastModeRow } from "./FastModeRow.tsx";
import { Txt } from "./ui.tsx";

/** "Messages from other bots": the system's menu of the three choices, and a switch per bot. */
export function ProfileBotMessages({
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
  const { who, canMessage, choose, switchBot } = useBotMessages(bot, others, (closedTo) => {
    const now = client.store.get();
    if (!shown || !now.connection.canManage) return;
    setBusy(true);
    setFailure(undefined);
    send({ type: "setBotClosedTo", botId: bot.id, closedTo, stamp: editStamp(now, shown) })
      .catch((error: unknown) => setFailure(refusalWords(error, redactExcerpt)))
      .finally(() => setBusy(false));
  });
  const value = BOT_MESSAGES_CHOICES.find((choice) => choice.id === who)!.name;
  const off = !shown || busy;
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
          <Txt accessibilityElementsHidden>{BOT_MESSAGES_LABEL}</Txt>
          <Txt
            testID="bot-messages-line"
            accessibilityRole={failure ? "alert" : undefined}
            size={S["text-sm"]}
            color={failure ? "danger" : "text-muted"}
          >
            {failure ?? botMessagesLine(who, bot.name)}
          </Txt>
        </View>
        <Host matchContents colorScheme={scheme}>
          <Menu
            testID="bot-messages"
            label={
              <HStack spacing={4}>
                <UIText
                  testID="bot-messages-value"
                  modifiers={[font({ textStyle: "subheadline" }), foregroundStyle(c["text-muted"])]}
                >
                  {value}
                </UIText>
                <Image systemName="chevron.up.chevron.down" size={12} color={c["text-faint"]} />
              </HStack>
            }
            modifiers={[
              accessibilityLabel(`${BOT_MESSAGES_LABEL}, ${value}`),
              disabled(off),
              tint(c.accent),
            ]}
          >
            <Picker
              label={BOT_MESSAGES_LABEL}
              selection={who}
              onSelectionChange={(next) => {
                if (next === null || next === who) return;
                void Haptics.selectionAsync().catch(() => {});
                choose(next as BotMessages);
              }}
              modifiers={[pickerStyle("inline")]}
            >
              {BOT_MESSAGES_CHOICES.map((choice) => (
                <UIText key={choice.id} testID="bot-messages-choice" modifiers={[tag(choice.id)]}>
                  {choice.name}
                </UIText>
              ))}
            </Picker>
          </Menu>
        </Host>
      </View>
      {who === "except" &&
        others.map((other) => (
          <FastModeRow
            key={other.id}
            id={`bot-messages-${other.id}`}
            label={other.name}
            line={null}
            on={canMessage(other.id)}
            disabled={off}
            onSwitch={(on) => {
              const current = client.store.get().bots.find((each) => each.id === bot.id);
              if (current) switchBot(other.id, on, current);
            }}
          />
        ))}
    </>
  );
}
