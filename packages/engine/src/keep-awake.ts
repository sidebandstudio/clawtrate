// Whether the engine's computer should be kept awake (#6095): a run goes on here and the person
// hasn't turned that off. The engine only says so; what holds the computer, and lets it go on
// battery, is its host's.
import type { EngineRecord } from "./record.ts";

/** Tells `tell` each time the answer changes, from no; what it returns says no and tells no more. */
export function followKeepAwake(
  record: Pick<EngineRecord, "subscribe" | "view" | "worksHere">,
  tell: (awake: boolean) => void,
): () => void {
  let told = false;
  let queued = false;
  let stopped = false;
  const say = (awake: boolean): void => {
    if (awake === told) return;
    told = awake;
    tell(awake);
  };
  const look = (): void => {
    queued = false;
    if (stopped) return;
    say(record.worksHere() && record.view((state) => state.settings().staysAwake) !== false);
  };
  // Every event, once a commit: a run also ends as its chat or its bot is deleted.
  const unsubscribe = record.subscribe(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(look);
  });
  look();
  return () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    say(false);
  };
}
