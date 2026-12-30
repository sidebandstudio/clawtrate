// A forgotten memory that Undo couldn't put back, on the Memory page and under a chat's Remembered row:
// why, and its words to copy until it is dismissed.

import type { MemoryCut } from "@clawtrate/core";
import { CopyFace, useCopied } from "../copied.tsx";

/** What the engine's client says of a write refused because its file changed. */
const FILE_CHANGED = "This file changed since it was read.";

/** Why it wasn't put back: `error`, or when `whose` file changed before Undo, that. */
export const notPutBack = (error: string, whose: string) =>
  error === FILE_CHANGED
    ? `${whose} changed in the meantime, so this note wasn't put back. You can still copy it.`
    : error;

/** Its words without the list mark, as an editor has them. */
export const wordsOf = (cut: MemoryCut) => cut.text.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "");

/** Whose memory an item is in, at the start of a sentence. */
export const whoseMemory = (scope: string, bot: string | null | undefined) =>
  scope === "personal" ? "Your profile" : `${bot ?? "The bot"}'s memory`;

export function NotPutBack({
  lost,
  announce,
  onDismiss,
}: {
  lost: { text: string; error: string };
  announce?: (message: string) => void;
  onDismiss: () => void;
}) {
  const { copied, copy } = useCopied();
  return (
    <div
      className="b-note memory-item"
      ref={(line) => line?.scrollIntoView?.({ block: "nearest" })}
    >
      <p role="alert">{lost.error}</p>
      <label>
        Memory text
        <textarea className="input" readOnly rows={3} value={lost.text} />
      </label>
      <div className="b-actions">
        <button
          type="button"
          className="button"
          onClick={() =>
            void copy(lost.text).then((result) =>
              announce?.(result === "copied" ? "Copied note" : "Couldn't copy."),
            )
          }
        >
          <CopyFace copied={copied}>Copy</CopyFace>
        </button>
        <button type="button" className="button" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
