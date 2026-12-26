// A sheet stays mounted under its question. Escape there goes back to the same step and fields.
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Confirm } from "./Dialog.tsx";
import { remember } from "./memory.ts";

export function useDiscard(changed: boolean, title: string, leave: () => void) {
  const [asking, setAsking] = useState(false);
  return {
    close: () => (changed ? setAsking(true) : leave()),
    question: asking
      ? createPortal(
          <Confirm
            title="Discard changes?"
            text={title}
            cancel="Keep editing"
            action="Discard"
            onCancel={() => setAsking(false)}
            onAction={leave}
          />,
          document.body,
        )
      : null,
  };
}

/** Leave a copy only if the sheet is taken away without a deliberate close or a successful save. */
export function useInterruptedSheet(key: string, draft: unknown) {
  const current = useRef(draft);
  useLayoutEffect(() => {
    current.current = draft;
  });
  useLayoutEffect(() => () => remember(key, current.current), [key]);
  return () => {
    current.current = null;
    remember(key, null);
  };
}
