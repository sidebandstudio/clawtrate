import type { CallSpeechSource, ConnectionState } from "@clawtrate/core";
import { useSyncExternalStore } from "react";
import { useBridge } from "./bridge.tsx";

const noOffer = () => () => {};

/**
 * Whether the host offers calls: where it checks the device first, only once it has said yes. Read
 * inside the call scope, so Call comes into its place with nothing around it made again.
 */
export function useOffered(speech: CallSpeechSource | undefined): boolean {
  const offered = speech?.offered;
  const on = () => offered?.on() ?? true;
  return useSyncExternalStore(offered?.subscribe ?? noOffer, on, on);
}

/**
 * Whether this device reads replies aloud in voices a person can choose from (Settings › Voice).
 * Only a call reads them, so where the engine offers none (`calls`) there is no voice to choose.
 */
export function useSpokenReplies({ calls }: Pick<ConnectionState, "calls">): boolean {
  const { callSpeech, voice } = useBridge();
  const speech = calls === true ? callSpeech : undefined;
  const offered = useOffered(speech);
  return speech !== undefined && voice?.voices !== undefined && offered;
}
