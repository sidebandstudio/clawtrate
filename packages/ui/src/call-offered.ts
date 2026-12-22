import type { CallSpeechSource } from "@clawtrate/core";
import { useSyncExternalStore } from "react";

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
