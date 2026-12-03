import type { Bot, ModelRef } from "@clawtrate/core";
import { useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";
import { levelWord } from "../../../../packages/ui/src/bots/words.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import { editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S } from "../theme/index.ts";
import { Button, Choice, Txt } from "./ui.tsx";

export function ProfileEffort({
  bot,
  shown,
  model,
  effort,
  reread,
}: {
  bot: Bot;
  shown: ShownStamp;
  model: ModelRef;
  effort: string | null;
  reread: () => void;
}) {
  const { client, send, redactExcerpt } = useRuntime();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const mounted = useRef(false);
  const pressing = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [levels, retry] = useKeyedRead(JSON.stringify([bot.id, shown, model]), async () =>
    client.readProfileEfforts(bot.id, editStamp(client.store.get(), shown), model),
  );

  const choose = async (level: string) => {
    const state = client.store.get();
    if (
      !mounted.current ||
      pressing.current ||
      !state.connection.canAdmin ||
      state.bots.find((row) => row.id === bot.id)?.model !== bot.model
    )
      return;
    if (level === effort) {
      setOpen(false);
      return;
    }
    pressing.current = true;
    setBusy(true);
    setProblem(null);
    try {
      await send({
        type: "setBotEffort",
        botId: bot.id,
        provider: model.provider,
        model: model.model,
        effort: level,
        stamp: editStamp(state, shown),
      });
      if (mounted.current) reread();
    } catch (error) {
      if (mounted.current) setProblem(refusalWords(error, redactExcerpt));
    } finally {
      pressing.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  if (levels.status === "error")
    return (
      <>
        <Txt color="text-muted">Couldn't load effort choices.</Txt>
        <Button label="Try again" onPress={retry} />
      </>
    );
  if (levels.status !== "ready" || !levels.value.length) return null;
  if (!open)
    return (
      <Button label="Change effort" testID="profile-change-effort" onPress={() => setOpen(true)} />
    );
  return (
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
      <Button
        label="Cancel"
        variant="quiet"
        disabled={busy}
        onPress={() => {
          setOpen(false);
          setProblem(null);
        }}
      />
    </>
  );
}
