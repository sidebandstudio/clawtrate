// The languages Dictate and calls could listen for, as the host said them last. Kept for the window,
// so Settings › Voice has its Language row from the start and search knows whether there is one: the
// host takes a moment to say. Voice asks again each time it opens.
import type { SpeechLanguages, SpeechSource } from "@clawtrate/core";
import { useCallback, useEffect, useSyncExternalStore } from "react";

type Host = NonNullable<SpeechSource["languages"]>;
type Kept = { last: SpeechLanguages | null; heard: Set<() => void> };
const keptByHost = new WeakMap<Host, Kept>();

function keptOf(host: Host): Kept {
  let kept = keptByHost.get(host);
  if (!kept) keptByHost.set(host, (kept = { last: null, heard: new Set() }));
  return kept;
}

function say(kept: Kept, last: SpeechLanguages) {
  kept.last = last;
  for (const listener of [...kept.heard]) listener();
}

/** What the host said last, null before it has. Asked while there is no answer, and anew with `fresh`. */
export function useLanguages(host: Host | undefined, fresh = false): SpeechLanguages | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      const heard = host && keptOf(host).heard;
      heard?.add(listener);
      return () => void heard?.delete(listener);
    },
    [host],
  );
  const last = () => (host ? keptOf(host).last : null);
  useEffect(() => {
    if (!host) return;
    const kept = keptOf(host);
    if (kept.last && !fresh) return;
    void host.read().then((read) => say(kept, read));
  }, [host, fresh]);
  return useSyncExternalStore(subscribe, last, last);
}

export const chooseLanguage = async (host: Host, language: string | null) =>
  say(keptOf(host), await host.choose(language));

/** Whether there is another language to pick than the device's own, or one picked to go back from. */
export const offersLanguage = (read: SpeechLanguages | null): boolean =>
  read !== null && (read.chosen !== null || !!read.here?.some((tag) => tag !== read.own));
