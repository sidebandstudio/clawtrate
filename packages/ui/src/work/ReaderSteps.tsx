// Previous and Next in the head of a handed-over file's reader, with the place
// between them ("File 2 of 7"; F-633). At the first file Previous is off, at the
// last Next is off: they stay in the page and keep focus, and do nothing.

import { useLayoutEffect, useRef } from "react";
import { ChevronIcon } from "../icons.tsx";
import { placeWords, type ReaderPlace } from "./reader-steps.ts";
import "./reader-steps.css";

export type Step = "previous" | "next";

export function ReaderSteps({
  place,
  onStep,
  focusRef,
  controlsRef,
}: {
  place: ReaderPlace;
  onStep: (step: Step) => void;
  /** The button pressed before the reader moved: it has focus again in the new file's head. */
  focusRef?: React.RefObject<Step | null>;
  controlsRef?: React.Ref<HTMLSpanElement>;
}) {
  const previous = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!focusRef?.current) return;
    (focusRef.current === "previous" ? previous : next).current?.focus({ preventScroll: true });
    focusRef.current = null;
  }, [focusRef]);
  const button = (step: Step) => {
    const off = (step === "previous" ? place.previous : place.next) === null;
    return (
      <button
        ref={step === "previous" ? previous : next}
        type="button"
        className="icon-button"
        data-variant="quiet"
        data-step={step}
        aria-label={step === "previous" ? "Previous file" : "Next file"}
        title={step === "previous" ? "Previous file" : "Next file"}
        aria-disabled={off || undefined}
        onClick={() => {
          if (!off) onStep(step);
        }}
      >
        <ChevronIcon />
      </button>
    );
  };
  return (
    <span className="reader-steps" data-testid="reader-steps" ref={controlsRef}>
      {button("previous")}
      <span className="reader-place">{placeWords(place)}</span>
      {button("next")}
    </span>
  );
}
