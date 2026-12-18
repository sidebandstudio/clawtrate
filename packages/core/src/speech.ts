// Speech on the device: what a host offers the composer's Dictate (the bridge's `speech`). The
// microphone and the recognizer are the device's own; the engine and the bot receive nothing from
// it. A host with no on-device recognition offers no source, and the composer shows no microphone.
// The scripted source below stands in for a real one in the tests, the web preview and the fixture
// mode: no check ever runs a real recognizer or asks the system for the microphone.

/** What the system was asked for and refused. */
export type SpeechAccess = "microphone" | "speech";

/** What a source reports while it listens, in order. */
export type SpeechEvent =
  /** The system said yes and the microphone is on. */
  | { kind: "ready" }
  /** All the words heard so far, which may revise earlier ones; `final` once they are settled. */
  | { kind: "words"; text: string; final: boolean }
  /** How loud the voice is now, from 0 (silence) to 1. */
  | { kind: "level"; level: number }
  /** The system refused the microphone or speech recognition: nothing was heard. */
  | { kind: "refused"; what: SpeechAccess }
  /** Listening stopped on its own; `message` says why, in a sentence. */
  | { kind: "failed"; message: string };

/** One listening, from `listen` until `release`. */
export type SpeechListening = {
  /** Stop listening and let go of the microphone. Nothing is reported after it. */
  release(): void;
};

export type SpeechSource = {
  /**
   * Ask the system for the microphone and speech recognition, the first time only, then listen.
   * Everything heard comes to `report`, until the listening is released.
   */
  listen(report: (event: SpeechEvent) => void): SpeechListening;
  /** Open the system's privacy settings for what was refused. Absent where there are none. */
  openSettings?(what: SpeechAccess): void;
};

/** One step of a scripted source: its event, `after` milliseconds after the step before. */
export type SpeechStep = { after: number; event: SpeechEvent };

/** A scripted source, with what a check reads back from it. */
export type ScriptedSpeech = SpeechSource & {
  /** With `stepped`, report the next step now; false when none is left or nobody listens. */
  step(): boolean;
  /** How many times `listen` was called. */
  readonly listens: number;
  /** How many times a listening was released. */
  readonly releases: number;
  /** Whether a listening is open now. */
  readonly listening: boolean;
  /** What the latest `openSettings` opened, or null before any. */
  readonly settingsOpened: SpeechAccess | null;
};

/**
 * A source that plays `script` to each listening. Timed (the default), each step waits its
 * `after` on the page's own timers, which a check's page clock drives; `stepped`, a step comes only
 * when `step()` is called. Releasing stops the script: nothing is reported after it.
 */
export function scriptedSpeech(
  script: readonly SpeechStep[],
  { stepped = false }: { stepped?: boolean } = {},
): ScriptedSpeech {
  let listens = 0;
  let releases = 0;
  let current: { report: (event: SpeechEvent) => void; next: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let settingsOpened: SpeechAccess | null = null;

  const emit = (): boolean => {
    const open = current;
    if (!open || open.next >= script.length) return false;
    const { event } = script[open.next]!;
    open.next += 1;
    open.report(event);
    return true;
  };
  const schedule = () => {
    const open = current;
    if (stepped || !open || open.next >= script.length) return;
    timer = setTimeout(() => {
      timer = null;
      if (current === open && emit()) schedule();
    }, script[open.next]!.after);
  };

  return {
    listen(report) {
      listens += 1;
      if (timer !== null) clearTimeout(timer);
      const open = { report, next: 0 };
      current = open;
      schedule();
      return {
        release() {
          releases += 1;
          if (current !== open) return;
          current = null;
          if (timer !== null) clearTimeout(timer);
          timer = null;
        },
      };
    },
    openSettings(what) {
      settingsOpened = what;
    },
    step: emit,
    get listens() {
      return listens;
    },
    get releases() {
      return releases;
    },
    get listening() {
      return current !== null;
    },
    get settingsOpened() {
      return settingsOpened;
    },
  };
}

/** How often a scripted source reports the level, in milliseconds. */
export const SCRIPTED_LEVEL_MS = 60;

/** A voice's level at `ms` into a stretch of speech: uneven, never silent, the same every run. */
const voiceAt = (ms: number) =>
  0.22 + 0.7 * Math.abs(Math.sin(ms * 0.0131) * Math.sin(ms * 0.0047 + 1.3));

/**
 * A person saying `pieces`, each the words heard so far, one every `pieceMs` after the system says
 * yes, with the level of a voice between them, then the last piece again as settled words and the
 * level of a quiet room after it.
 */
export function dictationScript(
  pieces: readonly string[],
  { pieceMs = 700, quietMs = 1200 }: { pieceMs?: number; quietMs?: number } = {},
): SpeechStep[] {
  // Every event at its time after the system's yes: the pieces, the settled words, the levels.
  const talking = pieces.length * pieceMs;
  const timeline: { at: number; event: SpeechEvent }[] = pieces.map((text, index) => ({
    at: (index + 1) * pieceMs,
    event: { kind: "words", text, final: false },
  }));
  if (pieces.length > 0)
    timeline.push({ at: talking + 1, event: { kind: "words", text: pieces.at(-1)!, final: true } });
  for (let at = SCRIPTED_LEVEL_MS; at <= talking + quietMs; at += SCRIPTED_LEVEL_MS)
    timeline.push({ at, event: { kind: "level", level: at <= talking ? voiceAt(at) : 0.04 } });
  timeline.sort((a, b) => a.at - b.at);
  const steps: SpeechStep[] = [{ after: 120, event: { kind: "ready" } }];
  let last = 0;
  for (const { at, event } of timeline) {
    steps.push({ after: at - last, event });
    last = at;
  }
  return steps;
}

/** The system refusing `what` on the first press. */
export const refusedScript = (what: SpeechAccess): SpeechStep[] => [
  { after: 120, event: { kind: "refused", what } },
];

/** A dictation that stops on its own after its first words. */
export const failedScript = (pieces: readonly string[], message: string): SpeechStep[] => [
  ...dictationScript(pieces, { quietMs: 0 }),
  { after: SCRIPTED_LEVEL_MS, event: { kind: "failed", message } },
];
