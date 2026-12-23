import type { Bot, ModelRef } from "@clawtrate/core";
import { Button, HStack, Image, Menu, Picker, Spacer, Text as UIText } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  disabled,
  foregroundStyle,
  pickerStyle,
  tag,
} from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import { useLayoutEffect, useRef } from "react";
import { EFFORT_LABEL, levelWord } from "../../../../packages/ui/src/bots/words.ts";
import type { Read } from "../../../../packages/ui/src/routines/read.ts";
import { editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { useTheme } from "../theme/index.ts";
import { ValueRow, Words } from "./FormWords.tsx";

export type EffortSave = { busy: boolean; problem: string | null };

export function ProfileEffort({
  bot,
  shown,
  model,
  effort,
  shownEffort,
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
  /** The bot's own effort this menu was read from, null for none: the engine holds a choice to it. */
  shownEffort: string | null;
  value: string;
  levels: Read<readonly string[]>;
  retry: () => void;
  save: EffortSave;
  setSave: (save: EffortSave) => void;
  reread: () => void;
}) {
  const { client, send, redactExcerpt } = useRuntime();
  const { c } = useTheme();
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
      !state.connection.canManage ||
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
        shownEffort,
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

  const row = <ValueRow name={EFFORT_LABEL} value={value} valueId="profile-effort-value" />;
  if (levels.status === "error")
    return (
      <>
        {row}
        <Words color="text-muted">Couldn't load the choices for how hard it thinks.</Words>
        <Button label="Try again" onPress={retry} />
      </>
    );
  if (levels.status !== "ready" || !levels.value.length) return row;
  return (
    <>
      {/* Only the value is the menu: the name stays a heading of its own for VoiceOver's
          Headings rotor, which a button would swallow (#1947). */}
      <HStack>
        <Words header>{EFFORT_LABEL}</Words>
        <Spacer />
        <Menu
          testID="profile-effort"
          label={
            <HStack spacing={4}>
              <UIText testID="profile-effort-value" modifiers={[foregroundStyle(c["text-muted"])]}>
                {value}
              </UIText>
              <Image systemName="chevron.up.chevron.down" size={12} color={c["text-faint"]} />
            </HStack>
          }
          modifiers={[accessibilityLabel(`${EFFORT_LABEL}, ${value}`), disabled(busy)]}
        >
          <Picker
            label={EFFORT_LABEL}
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
      </HStack>
      {busy && <Words color="text-muted">Saving effort…</Words>}
      {problem && (
        <Words color="danger" testID="profile-effort-error">
          {problem}
        </Words>
      )}
    </>
  );
}
