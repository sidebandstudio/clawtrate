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
      {/* Only the value is the button: "Effort" stays a heading of its own for VoiceOver's
          Headings rotor, which a button would swallow (#1947). */}
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: S["space-3"],
        }}
      >
        <Txt {...label} style={{ flexGrow: 1 }}>
          Effort
        </Txt>
        <Pressable
          testID="profile-effort"
          accessibilityRole="button"
          accessibilityLabel={`Effort, ${value}`}
          accessibilityState={{ expanded: open, disabled: busy }}
          disabled={busy}
          onPress={() => (open ? close() : setOpen(true))}
          style={{
            minHeight: TOUCH.taskRow,
            flexDirection: "row",
            alignItems: "center",
            gap: S["space-1"],
          }}
        >
          <Txt size={S["text-sm"]} color="text-muted" testID="profile-effort-value">
            {value}
          </Txt>
          <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
            <ChevronIcon color={c["text-faint"]} size={12} />
          </View>
        </Pressable>
      </View>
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
