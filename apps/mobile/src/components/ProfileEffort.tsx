import type { Bot, ModelRef } from "@clawtrate/core";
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
import { useLayoutEffect, useRef } from "react";
import { View } from "react-native";
import { levelWord } from "../../../../packages/ui/src/bots/words.ts";
import type { Read } from "../../../../packages/ui/src/routines/read.ts";
import { editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { NameValueRow } from "./NameValueRow.tsx";
import { Button, Txt } from "./ui.tsx";

export type EffortSave = { busy: boolean; problem: string | null };

export function ProfileEffort({
  bot,
  shown,
  model,
  effort,
  value,
  levels,
  retry,
  save,
  setSave,
  reread,
}: {
  bot: Bot;
  shown: ShownStamp;
  model: ModelRef;
  effort: string | null;
  value: string;
  levels: Read<readonly string[]>;
  retry: () => void;
  save: EffortSave;
  setSave: (save: EffortSave) => void;
  reread: () => void;
}) {
  const { client, send, redactExcerpt } = useRuntime();
  const { c, scheme } = useTheme();
  const { busy, problem } = save;
  const mounted = useRef(false);
  const pressing = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const choose = async (level: string) => {
    const state = client.store.get();
    if (
      !mounted.current ||
      pressing.current ||
      busy ||
      !state.connection.canAdmin ||
      state.bots.find((row) => row.id === bot.id)?.model !== bot.model
    )
      return;
    if (level === effort) {
      setSave({ busy: false, problem: null });
      return;
    }
    pressing.current = true;
    setSave({ busy: true, problem: null });
    try {
      await send({
        type: "setBotEffort",
        botId: bot.id,
        provider: model.provider,
        model: model.model,
        effort: level,
        stamp: editStamp(state, shown),
      });
      setSave({ busy: false, problem: null });
      reread();
    } catch (error) {
      setSave({ busy: false, problem: refusalWords(error, redactExcerpt) });
    } finally {
      pressing.current = false;
    }
  };

  const label = { weight: "medium", accessibilityRole: "header" } as const;
  const row = (
    <NameValueRow
      label="Effort"
      labelProps={label}
      value={value}
      valueProps={{ testID: "profile-effort-value" }}
    />
  );
  if (levels.status === "error")
    return (
      <>
        {row}
        <Txt color="text-muted">Couldn't load effort choices.</Txt>
        <Button label="Try again" onPress={retry} />
      </>
    );
  if (levels.status !== "ready" || !levels.value.length) return row;
  return (
    <>
      {/* Only the value is the menu: "Effort" stays a heading of its own for VoiceOver's
          Headings rotor, which a button would swallow (#1947). */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: S["space-3"],
          minHeight: TOUCH.taskRow,
        }}
      >
        <Txt {...label} style={{ flexGrow: 1 }}>
          Effort
        </Txt>
        <Host matchContents colorScheme={scheme}>
          {/* The system's menu of choices, its checkmark on the level that is set. */}
          <Menu
            testID="profile-effort"
            label={
              <HStack spacing={4}>
                <UIText
                  testID="profile-effort-value"
                  modifiers={[font({ textStyle: "subheadline" }), foregroundStyle(c["text-muted"])]}
                >
                  {value}
                </UIText>
                <Image systemName="chevron.up.chevron.down" size={12} color={c["text-faint"]} />
              </HStack>
            }
            modifiers={[accessibilityLabel(`Effort, ${value}`), disabled(busy), tint(c.accent)]}
          >
            <Picker
              label="Effort"
              selection={effort}
              onSelectionChange={(level) => {
                if (level === null) return;
                if (level !== effort) void Haptics.selectionAsync().catch(() => {});
                void choose(level);
              }}
              modifiers={[pickerStyle("inline")]}
            >
              {levels.value.map((level) => (
                <UIText key={level} testID="profile-effort-choice" modifiers={[tag(level)]}>
                  {levelWord(redactExcerpt(level))}
                </UIText>
              ))}
            </Picker>
          </Menu>
        </Host>
      </View>
      {busy && <Txt color="text-muted">Saving effort…</Txt>}
      {problem && (
        <Txt testID="profile-effort-error" accessibilityRole="alert" color="danger">
          {problem}
        </Txt>
      )}
    </>
  );
}
