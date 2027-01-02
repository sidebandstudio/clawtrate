import { CopyFace, CopySaid, useCopied } from "../copied.tsx";

export function NotPutBack({
  lost,
  onDismiss,
}: {
  lost: { text: string; error: string };
  onDismiss: () => void;
}) {
  const { copied, said, copy } = useCopied();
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
        <button type="button" className="button" onClick={() => void copy(lost.text)}>
          <CopyFace copied={copied}>Copy</CopyFace>
        </button>
        <CopySaid said={said} />
        <button type="button" className="button" onClick={onDismiss}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
