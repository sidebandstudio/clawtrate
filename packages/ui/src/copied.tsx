// Every Copy in the app, after a press that copied, shows a check in its place for 1.5 seconds,
// then goes back. One hook and one face, used by each Copy, so none keeps a time of its own.

import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { spokenAfter } from "./announcer.ts";
import { copyText, selectContents, type CopyResult } from "./clipboard.ts";
import { CheckIcon } from "./icons.tsx";

/** How long a Copy shows its check. */
export const COPIED_MS = 1500;

/** What a Copy's last press came to, for `CopySaid`. */
export type CopyOutcome = { words: string; failed: boolean };

/**
 * A Copy's check: `copied` for `COPIED_MS` after `mark()`, and again from the start on another
 * press. `copy` copies as `copyText` does and marks a copy that landed; one that didn't ends the
 * check of a copy before it, which no longer holds. `press` counts the copies marked. `said` is for
 * `CopySaid`. `shown` is where the text stands on the screen, if it does: a copy that didn't land
 * selects it there.
 */
export function useCopied(shown?: RefObject<Element | null>): {
  copied: boolean;
  press: number;
  said: CopyOutcome;
  mark: () => void;
  copy: (text: string, html?: string | null) => Promise<CopyResult>;
} {
  // Each press its own number, so a second press inside the 1.5 seconds starts the time again.
  const [clock, setClock] = useState({ press: 0, ended: 0, words: "", failed: false });
  const { press, failed } = clock;
  useEffect(() => {
    if (press === 0) return;
    const timer = setTimeout(() => setClock((was) => ({ ...was, ended: press })), COPIED_MS);
    return () => clearTimeout(timer);
  }, [press]);
  const copied = press !== clock.ended;
  const mark = () =>
    setClock((was) => ({
      ...was,
      press: was.press + 1,
      words: spokenAfter(was.words, "Copied."),
      failed: false,
    }));
  const copy = async (text: string, html?: string | null) => {
    const result = await copyText(text, html);
    if (result === "copied") mark();
    else {
      const element = shown?.current;
      if (element) selectContents(element);
      const words = element ? "Couldn't copy. The text is selected." : "Couldn't copy.";
      setClock((was) => ({
        ...was,
        ended: was.press,
        words: spokenAfter(was.words, words),
        failed: true,
      }));
    }
    return result;
  };
  const said = { words: copied || failed ? clock.words : "", failed };
  return { copied, press, said, mark, copy };
}

/**
 * What a Copy shows: its own face, as it is; while `copied`, a check in its place. The face keeps
 * its room, so the control never changes size, and its words, so the control never loses its name.
 */
export function CopyFace({ copied, children }: { copied: boolean; children: ReactNode }) {
  if (!copied) return <>{children}</>;
  return (
    <span className="copy-face" data-copied="">
      <span className="copy-face-was">{children}</span>
      <CheckIcon className="copy-face-check" aria-hidden="true" />
    </span>
  );
}

/**
 * What the last press of a Copy came to, beside its button: a screen reader hears each one, and a
 * copy that didn't land shows too, until the next press. For a Copy with no line of its own for it.
 */
export function CopySaid({ said }: { said: CopyOutcome }) {
  return (
    <span
      className={said.failed ? "copy-said" : "visually-hidden"}
      aria-live="polite"
      aria-atomic="true"
    >
      {said.words}
    </span>
  );
}
