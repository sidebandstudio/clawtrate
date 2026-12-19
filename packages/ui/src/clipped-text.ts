import { useCallback, useState } from "react";

/** A single line with an ellipsis or a block clamped to a few lines. Observe the label itself
 * for changes of room. New words can also change what fits without changing the box. */
export function useClippedText(text: string | undefined) {
  const [clipped, setClipped] = useState(false);
  const measure = useCallback(
    (label: HTMLElement | null) => {
      if (!label || !text) return;
      const observer = new ResizeObserver(() => {
        setClipped(
          label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight,
        );
      });
      observer.observe(label);
      return () => observer.disconnect();
    },
    [text],
  );
  return [measure, clipped] as const;
}
