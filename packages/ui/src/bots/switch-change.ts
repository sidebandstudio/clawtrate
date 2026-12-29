// One press on a switch of a bot's settings (#7303): what was chosen shows while it goes, then what
// the record has. Why it didn't go through is said until the next press, or until the record says
// something else: a change whose answer was lost with the connection can have been made after all.
import { useLayoutEffect, useRef, useState } from "react";

/** `on`: as the record has it. `save` writes the one value pressed. */
export function useSwitchChange(on: boolean, save: (next: boolean) => Promise<void>) {
  const [going, setGoing] = useState<boolean | null>(null);
  const [left, setLeft] = useState<{ text: string; was: boolean } | null>(null);
  if (left !== null && left.was !== on) setLeft(null);
  const latest = useRef(on);
  useLayoutEffect(() => {
    latest.current = on;
  });
  const press = (next: boolean) => {
    setLeft(null);
    setGoing(next);
    save(next).then(
      () => setGoing(null),
      (failure: unknown) => {
        setGoing(null);
        // The record had it before the answer was lost.
        if (latest.current === next) return;
        const text = failure instanceof Error ? failure.message : String(failure);
        setLeft({ text, was: latest.current });
      },
    );
  };
  return { going, error: left?.text ?? null, press };
}
