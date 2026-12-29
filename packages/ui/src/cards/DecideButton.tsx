// A button that allows, refuses, sends or answers something. Until it has stood still for half a
// second (`still.ts`) it is there in plain colours, readable and not greyed out, and a press on it does
// nothing; then a main one takes its own colour. On a card that has been there it is any button.
import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { cardStands, standsStill, watchStill } from "./still.ts";

export function DecideButton({ ref, onClick, ...props }: ComponentProps<"button">) {
  const own = useRef<HTMLButtonElement | null>(null);
  const [still, setStill] = useState(true);
  useLayoutEffect(() => {
    const element = own.current;
    // A stand-in without a layout has no place to move from.
    if (typeof element?.getBoundingClientRect !== "function") return;
    return watchStill(element, setStill);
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
      data-arriving={still ? undefined : ""}
      aria-disabled={!still || props["aria-disabled"] || undefined}
      onClick={(event) => {
        const element = own.current;
        // A key's press, or a screen reader's, has no count of clicks.
        const early =
          element !== null &&
          !(event.detail === 0 ? cardStands(element) : standsStill(element));
        if (!early) onClick?.(event);
      }}
    />
  );
}
