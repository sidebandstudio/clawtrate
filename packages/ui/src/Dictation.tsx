// The composer's dictation bar and the line under the composer after one that couldn't go on.
// Only the level moves with the voice, by transform alone; under reduced motion it is still.
import type { SpeechAccess } from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { CheckIcon, CloseIcon } from "./icons.tsx";
import {
  DICTATION_WORDS,
  elapsed,
  LEVEL_BARS,
  type DictationLine,
  type DictationView,
} from "./dictation.ts";
import { stillMotion } from "./rail-motion.ts";

/** A bar with no voice yet: a dot. */
const REST = 0.1;

/** The still level under reduced motion: a voice's shape, held. */
const STILL = Array.from(
  { length: LEVEL_BARS },
  (_, index) => REST + 0.5 * Math.sin((Math.PI * (index + 1)) / (LEVEL_BARS + 1)) ** 2,
);

/** The bar's levels, newest at the right, dots where none has come yet. */
function bars(levels: readonly number[]): number[] {
  const shown = levels.map((level) => Math.max(REST, level));
  return [...Array<number>(LEVEL_BARS - shown.length).fill(REST), ...shown];
}

/** The time now, read every quarter second from `since` on, for the elapsed time; null before. */
function useNow(since: number | null): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (since === null) return;
    const read = () => setNow(Date.now());
    const timer = setInterval(read, 250);
    read();
    return () => clearInterval(timer);
  }, [since]);
  return since === null ? null : now;
}

export function DictationBar({
  view,
  doneRef,
  onDone,
  onDiscard,
}: {
  view: Exclude<DictationView, { phase: "off" }>;
  doneRef: RefObject<HTMLButtonElement | null>;
  onDone: () => void;
  onDiscard: () => void;
}) {
  const now = useNow(view.since);
  // The latest words stay in view: once they are longer than their room, the start goes under the
  // edge.
  const wordsRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const room = wordsRef.current;
    if (!room) return;
    room.scrollLeft = room.scrollWidth;
    room.toggleAttribute("data-overflow", room.scrollWidth > room.clientWidth);
  }, [view.words]);
  const still = stillMotion();
  const shown = still ? STILL : bars(view.levels);
  return (
    <div
      className="composer-row dictation"
      role="group"
      aria-label={DICTATION_WORDS.bar}
      data-testid="dictation"
      data-phase={view.phase}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onDiscard();
      }}
    >
      <button
        type="button"
        className="icon-button"
        data-variant="quiet"
        aria-label={DICTATION_WORDS.discard}
        title={`${DICTATION_WORDS.discard} (Esc)`}
        onClick={onDiscard}
      >
        <CloseIcon />
      </button>
      <span className="dictation-state">
        <span className="dictation-dot" aria-hidden="true" />
        {view.phase === "listening" ? DICTATION_WORDS.dictating : DICTATION_WORDS.starting}
      </span>
      <span ref={wordsRef} className="dictation-words" data-testid="dictation-words">
        {view.words}
      </span>
      <span
        className="dictation-level"
        aria-hidden="true"
        data-testid="dictation-level"
        data-still={still ? "" : undefined}
      >
        {shown.map((level, index) => (
          <span key={index} style={{ transform: `scaleY(${level.toFixed(3)})` }} />
        ))}
      </span>
      <span className="dictation-time" data-testid="dictation-time">
        {elapsed(view.since === null || now === null ? 0 : now - view.since)}
      </span>
      <button
        ref={doneRef}
        type="button"
        className="icon-button send-button"
        aria-label={DICTATION_WORDS.done}
        title={DICTATION_WORDS.done}
        data-testid="dictation-done"
        onClick={onDone}
      >
        <CheckIcon />
      </button>
    </div>
  );
}

/** The one line under the composer after a refusal or a stop, with the way to settings. */
export function DictationNote({
  line,
  openSettings,
}: {
  line: DictationLine;
  /** The source's way to the system's settings, where it has one. */
  openSettings: ((what: SpeechAccess) => void) | undefined;
}) {
  return (
    <p className="dictation-line" role="status" data-testid="dictation-line">
      {line.kind === "refused" ? (
        <>
          {DICTATION_WORDS.refused[line.what]}
          {openSettings && (
            <>
              {" "}
              <button type="button" className="link-button" onClick={() => openSettings(line.what)}>
                {DICTATION_WORDS.openSettings}
              </button>
            </>
          )}
        </>
      ) : (
        DICTATION_WORDS.failed(line.message)
      )}
    </p>
  );
}
