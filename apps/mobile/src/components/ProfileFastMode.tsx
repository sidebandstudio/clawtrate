import {
  botFastWords,
  FAST_MODE_LABEL,
  fastModeFailure,
  fastModeStateWords,
  isFast,
  NO_FAST_MODE,
  noFastModeWords,
  offersFastMode,
  type CatalogModel,
  type FastMode,
} from "@clawtrate/core";
import { Button } from "@expo/ui/swift-ui";
import { useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { atStart, engineMachine } from "../../../../packages/ui/src/format.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { FormSwitch, useFormAlert, Words } from "./FormWords.tsx";

type Setting = { fast: FastMode | null; gatewayFast: FastMode | null };

export function ProfileFastMode({
  botId,
  modelName,
  shown,
  setting,
  model,
  refused,
  onRefused,
  onModel,
}: {
  botId: string;
  /** The model's name once its details give one; null until then, never its id (rule 18). */
  modelName: string | null;
  shown: ShownStamp | null;
  setting: Setting;
  model: Pick<CatalogModel, "supportsFast"> | null;
  /** A press raced a change of model to one that can't run fast: one line in the switch's place. */
  refused: boolean;
  onRefused: () => void;
  /** Opens the bot's model menu; undefined where this phone has none for it. */
  onModel: (() => void) | undefined;
}) {
  const { client, send, redactExcerpt } = useRuntime();
  const mounted = useRef(false);
  const pressing = useRef(false);
  const [pending, setPending] = useState<boolean | null>(null);
  const [failure, setFailure] = useState<string>();
  const [saved, setSaved] = useState<{ from: Setting; read: Setting }>();
  const current = saved?.from === setting ? saved.read : setting;
  const value = pending ?? isFast(current.fast ?? current.gatewayFast);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const change = async (on: boolean) => {
    if (!shown || pressing.current || !client.store.get().connection.canManage) return;
    pressing.current = true;
    setPending(on);
    setFailure(undefined);
    try {
      const stamp = editStamp(client.store.get(), shown);
      await send({ type: "setBotFastMode", botId, on, stamp });
      editStamp(client.store.get(), shown);
      const read = await client.readProfileSettings(botId, stamp);
      editStamp(client.store.get(), shown);
      setSaved({ from: setting, read });
      if (read.fast !== on)
        throw new Error(
          `${atStart(engineMachine(client.store.get().connection) ?? "The gateway")} didn't confirm the change.`,
        );
      if (mounted.current)
        AccessibilityInfo.announceForAccessibilityWithOptions(fastModeStateWords(read.fast), {
          queue: true,
        });
    } catch (error) {
      if (error instanceof Error && error.message === NO_FAST_MODE) onRefused();
      else setFailure(fastModeFailure(refusalWords(error, redactExcerpt)));
    } finally {
      pressing.current = false;
      setPending(null);
    }
  };

  const refusal = refused
    ? noFastModeWords(
        modelName ?? "This model",
        onModel ? undefined : "In Clawtrate on your computer",
      )
    : undefined;
  useFormAlert(refusal ?? failure);
  if (refusal)
    return (
      <>
        <Words testID="bot-fast-mode-refused" color="text-muted">
          {refusal}
        </Words>
        {onModel && <Button testID="bot-fast-mode-model" label="Change model" onPress={onModel} />}
      </>
    );
  if (!offersFastMode(model)) return null;
  return (
    <FormSwitch
      label={FAST_MODE_LABEL}
      id="bot-fast-mode"
      on={value}
      line={failure ?? botFastWords(current.fast, current.gatewayFast)}
      held={!shown || pending !== null}
      onSwitch={change}
    />
  );
}
