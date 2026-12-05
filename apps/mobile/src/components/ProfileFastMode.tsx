import {
  botFastWords,
  fastModeFailure,
  fastModeStateWords,
  isFast,
  offersFastMode,
  type CatalogModel,
  type FastMode,
} from "@clawtrate/core";
import { useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { editStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { FastModeRow } from "./FastModeRow.tsx";

type Setting = { fast: FastMode | null; gatewayFast: FastMode | null };

export function ProfileFastMode({
  botId,
  shown,
  setting,
  model,
}: {
  botId: string;
  shown: ShownStamp | null;
  setting: Setting;
  model: Pick<CatalogModel, "supportsFast"> | null;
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
    if (!shown || pressing.current || !client.store.get().connection.canAdmin) return;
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
      if (read.fast !== on) throw new Error("The gateway didn't confirm the change.");
      if (mounted.current)
        AccessibilityInfo.announceForAccessibilityWithOptions(fastModeStateWords(read.fast), {
          queue: true,
        });
    } catch (error) {
      setFailure(fastModeFailure(refusalWords(error, redactExcerpt)));
    } finally {
      pressing.current = false;
      setPending(null);
    }
  };

  if (!offersFastMode(model)) return null;
  return (
    <FastModeRow
      id="bot-fast-mode"
      on={value}
      line={botFastWords(current.fast, current.gatewayFast)}
      failure={failure}
      disabled={!shown || pending !== null}
      onSwitch={(on) => void change(on)}
    />
  );
}
