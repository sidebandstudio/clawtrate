import { CopyFace, useCopied } from "../copied.tsx";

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
