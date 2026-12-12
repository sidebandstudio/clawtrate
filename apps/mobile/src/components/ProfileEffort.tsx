import type { Bot, ModelRef } from "@clawtrate/core";
import { useLayoutEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { levelWord } from "../../../../packages/ui/src/bots/words.ts";
import type { Read } from "../../../../packages/ui/src/routines/read.ts";
import { editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { ChevronIcon } from "./icons.tsx";
import { NameValueRow } from "./NameValueRow.tsx";
import { Button, Choice, Txt } from "./ui.tsx";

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
  const { c } = useTheme();
  const { busy, problem } = save;
  const [open, setOpen] = useState(busy || problem !== null);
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
      setOpen(false);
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

  const close = () => {
    setOpen(false);
    setSave({ busy: false, problem: null });
  };
  const row = (
    <NameValueRow
      label="Effort"
      labelProps={{ weight: "medium", accessibilityRole: "header" }}
      value={value}
      valueProps={{ testID: "profile-effort-value" }}
      valueAccessory={
        levels.status === "ready" &&
        levels.value.length > 0 && (
          <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
            <ChevronIcon color={c["text-faint"]} size={12} />
          </View>
        )
      }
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
      <Pressable
        testID="profile-effort"
        accessibilityRole="button"
        accessibilityLabel={`Effort, ${value}`}
        accessibilityState={{ expanded: open, disabled: busy }}
        disabled={busy}
        onPress={() => (open ? close() : setOpen(true))}
        style={{ minHeight: TOUCH.taskRow, justifyContent: "center" }}
      >
        {row}
      </Pressable>
      {open && (
        <>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel="Effort"
            style={{ gap: S["space-2"] }}
          >
            {levels.value.map((level) => (
              <Choice
                key={level}
                testID="profile-effort-choice"
                label={levelWord(redactExcerpt(level))}
                selected={level === effort}
                disabled={busy}
                onPress={() => void choose(level)}
              />
            ))}
          </View>
          {busy && <Txt color="text-muted">Saving effort…</Txt>}
          {problem && (
            <Txt testID="profile-effort-error" accessibilityRole="alert" color="danger">
              {problem}
            </Txt>
          )}
          <Button label="Cancel" variant="quiet" disabled={busy} onPress={close} />
        </>
      )}
    </>
  );
}
