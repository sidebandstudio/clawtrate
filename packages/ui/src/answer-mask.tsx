import { useCallback, useId, useLayoutEffect, useState, type CSSProperties } from "react";
import { EyeIcon, HideIcon } from "./icons.tsx";

// Keep the same native multiline editor, selection and Undo history. The mask is inline so it
// doesn't depend on the theme or a stylesheet loading. Where discs aren't supported, show no ink.
function concealed(): CSSProperties & { WebkitTextSecurity?: string } {
  return {
    WebkitTextSecurity: "disc",
    ...(!globalThis.CSS?.supports?.("-webkit-text-security", "disc") && { opacity: 0 }),
  };
}

/** Reveal only the chosen answer, until the question changes or the answer goes out. */
export function useAnswerMask(scope: string, busy: boolean) {
  const id = useId();
  const [shown, setShown] = useState<string | null>(null);
  const hide = useCallback(() => setShown(null), []);
  useLayoutEffect(hide, [hide, scope, busy]);

  function mask(item: string | null, value: string, number?: number, describedBy?: string) {
    if (item === null) return { field: { "aria-describedby": describedBy }, control: null };
    const visible = value !== "" && !busy && shown === item;
    const description = id + "-" + (number ?? 0);
    const label =
      (visible ? "Hide answer" : "Show answer") +
      (number === undefined ? "" : ` to question ${number + 1}`);
    return {
      field: {
        autoComplete: "off",
        autoCorrect: "off",
        autoCapitalize: "off",
        spellCheck: false,
        "aria-describedby": describedBy ? `${description} ${describedBy}` : description,
        ...(!visible && { style: concealed() }),
      },
      control: (
        <>
          <span id={description} hidden>
            {visible ? "Secret answer visible." : "Secret answer hidden on screen."} A screen reader
            may read what you type aloud.
          </span>
          {value !== "" && (
            <button
              type="button"
              className="icon-button"
              data-variant="quiet"
              aria-label={label}
              title={label}
              disabled={busy}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setShown(visible ? null : item)}
            >
              {visible ? <HideIcon /> : <EyeIcon />}
            </button>
          )}
        </>
      ),
    };
  }

  return { mask, hide };
}
