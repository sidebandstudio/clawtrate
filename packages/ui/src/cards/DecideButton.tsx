// A decision is visibly unavailable while its card arrives or it replaces a different decision.
import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { standsStill, watchStill } from "./still.ts";

export function DecideButton({ ref, onClick, ...props }: ComponentProps<"button">) {
  const own = useRef<HTMLButtonElement | null>(null);
  const [ready, setReady] = useState(true);
  useLayoutEffect(() => {
    const element = own.current;
    // A stand-in without a layout has no place to move from.
    if (typeof element?.getBoundingClientRect !== "function") return;
    return watchStill(element, setReady);
  }, []);
  const both = useCallback(
    (element: HTMLButtonElement | null) => {
      own.current = element;
      if (typeof ref === "function") return void ref(element);
      if (ref) ref.current = element;
    },
    [ref],
  );
  return (
    <button
      type="button"
      {...props}
      ref={both}
      data-arriving={ready || props["aria-disabled"] ? undefined : ""}
      aria-disabled={!ready || props["aria-disabled"] || undefined}
      onFocus={(event) => {
        // Review can scroll this choice into another's place just before it gets focus.
        standsStill(event.currentTarget);
        props.onFocus?.(event);
      }}
      onClick={(event) => {
        if (!own.current || standsStill(own.current)) onClick?.(event);
      }}
    />
  );
}
