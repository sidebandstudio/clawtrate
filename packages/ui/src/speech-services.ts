// What turns Dictate's speech into text here, as the host said it last.
import type { SpeechServices, SpeechSource } from "@clawtrate/core";
import { useMemo, useSyncExternalStore } from "react";

const nobody = () => () => {};

/** Null where the host offers no such choice, and until it has said. */
export function useSpeechServices(host: SpeechSource["services"]): SpeechServices | null {
  // The host may hand over a new copy each time, so compare what it says, not the object.
  const said = () => JSON.stringify(host?.now() ?? null);
  const now = useSyncExternalStore(host?.subscribe ?? nobody, said, said);
  return useMemo(() => JSON.parse(now) as SpeechServices | null, [now]);
}
