// Every Copy in the app, after a press that copied, shows a check in its place for 1.5 seconds,
// then goes back. One hook and one face, used by each Copy, so none keeps a time of its own.

import { useEffect, useState, type ReactNode } from "react";
import { copyText, type CopyResult } from "./clipboard.ts";
import { CheckIcon } from "./icons.tsx";

/** How long a Copy shows its check. */
export const COPIED_MS = 1500;

/**
 * A Copy's check: `copied` for `COPIED_MS` after `mark()`, and again from the start on another
 * press. `copy` copies as `copyText` does and marks a copy that landed.
 */
export function useCopied(): {
  copied: boolean;
  mark: () => void;
  copy: (text: string, html?: string | null) => Promise<CopyResult>;
} {
  // Each press its own number, so a second press inside the 1.5 seconds starts the time again.
  const [press, setPress] = useState(0);
  const [ended, setEnded] = useState(0);
  useEffect(() => {
    if (press === 0) return;
    const timer = setTimeout(() => setEnded(press), COPIED_MS);
    return () => clearTimeout(timer);
  }, [press]);
  const copied = press !== ended;
  const mark = () => setPress((count) => count + 1);
  const copy = async (text: string, html?: string | null) => {
    const result = await copyText(text, html);
    if (result === "copied") mark();
    return result;
  };
  return { copied, mark, copy };
}

/**
 * What a Copy shows: its own face, as it is; while `copied`, a check in its place. The face keeps
 * its room, so the control never changes size.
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
