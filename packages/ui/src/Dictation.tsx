// The composer's dictation bar, the line above it that says where the words go, and the line under
// the composer after one that couldn't go on. Only the level moves with the voice, by transform
// alone, and the line above fades in; under reduced motion both are still.
import type { SpeechAccess, SpeechSource } from "@clawtrate/core";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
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
import { OpenSettings } from "./settings-close.ts";

const noChoice = () => () => {};

/**
 * Whether the host's speech is on: where Dictate is the person's choice, only while their switch is
 * on; on any other source, always.
 */
export function useSpeechOn(speech: SpeechSource | undefined): boolean {
  const choice = speech?.choice;
  const on = () => choice?.on() ?? true;
  return useSyncExternalStore(choice?.subscribe ?? noChoice, on, on);
}

let dictatingNow = false;
const dictatingHeard = new Set<() => void>();
const onDictating = (listener: () => void) => {
  dictatingHeard.add(listener);
  return () => void dictatingHeard.delete(listener);
};
const isDictating = () => dictatingNow;

/** The composer says as its dictation begins and ends. */
export function setDictatingNow(on: boolean): void {
  if (on === dictatingNow) return;
  dictatingNow = on;
  for (const listener of [...dictatingHeard]) listener();
}

/** Whether the person is dictating in this window, also into a composer Settings covers. */
export const useDictatingNow = () => useSyncExternalStore(onDictating, isDictating, isDictating);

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

/**
 * The time now, read every quarter second while the microphone is on (from `since`, until
 * `until`), for the elapsed time; null before it comes on.
 */
function useNow(since: number | null, until: number | null): number | null {
  const [now, setNow] = useState<number | null>(null);
  const on = since !== null && until === null;
  useEffect(() => {
    if (!on) return;
    const read = () => setNow(Date.now());
    const timer = setInterval(read, 250);
    read();
    return () => clearInterval(timer);
  }, [on]);
  return since === null ? null : (until ?? now);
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
  const now = useNow(view.since, view.until);
  // After Done the microphone is off: the level rests, the time stops, and the bar waits a moment
  // for the settled words with nothing more to press.
  const finishing = view.phase === "finishing";
  // The latest words stay in view: once they are longer than their room, the start goes under the
  // edge.
  const wordsRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const room = wordsRef.current;
    if (!room) return;
    const follow = () => {
      room.scrollLeft = room.scrollWidth;
      room.toggleAttribute("data-overflow", room.scrollWidth > room.clientWidth);
    };
    follow();
    const size = new ResizeObserver(follow);
    size.observe(room);
    return () => size.disconnect();
  }, [view.words]);
  const still = stillMotion();
  const shown = still ? STILL : bars(finishing ? [] : view.levels);
  const localId = useId();
  return (
    <>
      <p id={localId} className="dictation-local" data-testid="dictation-local">
        {DICTATION_WORDS.local}
      </p>
      <div
        className="composer-row dictation"
        role="group"
        aria-label={DICTATION_WORDS.bar}
        aria-describedby={localId}
        data-testid="dictation"
        data-phase={view.phase}
      >
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label={DICTATION_WORDS.discard}
          aria-disabled={finishing || undefined}
          title={`${DICTATION_WORDS.discard} (Esc)`}
          onClick={() => !finishing && onDiscard()}
        >
          <CloseIcon />
        </button>
        <span className="dictation-state">
          <span className="dictation-dot" aria-hidden="true" />
          {view.phase === "starting" ? DICTATION_WORDS.starting : DICTATION_WORDS.dictating}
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
          aria-disabled={finishing || undefined}
          aria-busy={finishing || undefined}
          title={DICTATION_WORDS.done}
          data-testid="dictation-done"
          onClick={() => !finishing && onDone()}
        >
          <CheckIcon />
        </button>
      </div>
    </>
  );
}

/** After a line about a chosen language this device no longer recognizes: the way to the choice. */
export function ChangeLanguage() {
  const openSettings = useContext(OpenSettings);
  if (!openSettings) return null;
  return (
    <>
      {" "}
      <button
        type="button"
        className="link-button"
        onClick={() => openSettings("voice", false, "voice-language")}
      >
        {DICTATION_WORDS.changeLanguage}
      </button>
    </>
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
        <>
          {DICTATION_WORDS.failed(line.message, line.started)}
          {line.language && <ChangeLanguage />}
        </>
      )}
    </p>
  );
}
