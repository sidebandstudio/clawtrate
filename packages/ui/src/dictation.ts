// The composer's Dictate: one dictation from the press of the microphone to its way out, on the
// host's speech source. Nothing is ever sent: words only go into the box. The ways out:
//   Done      finish, then wait up to FINAL_WAIT_MS for the settled words; else the last heard.
//   Leaving   (another task or bot, the window hidden or closed) the words heard so far, now; cancel.
//   Discard   (and Esc) cancel; nothing goes in.
//   A stop    (the source fails) the words heard so far, now, with the line that says why; cancel.
// The source is finished or cancelled exactly once, and nothing it reports after a way out is used.
import type { SpeechAccess, SpeechListening, SpeechSource } from "@clawtrate/core";

/** How many of the latest levels the bar draws. */
export const LEVEL_BARS = 40;

/**
 * How long Done waits for the settled words after the microphone stops. A recognizer on the device
 * settles a short phrase within a few hundred milliseconds of the end of the audio; a second covers
 * that with room, and is as long as the bar may stand after Done before the box takes the words.
 */
export const FINAL_WAIT_MS = 1_000;

/** The line under the composer after a dictation that couldn't go on. */
export type DictationLine =
  | { kind: "refused"; what: SpeechAccess }
  /**
   * `started` once the microphone was on: before it, the dictation couldn't start. `language`: the
   * one the person chose is gone from the device, so the line leads to the choice.
   */
  | { kind: "failed"; message: string; started: boolean; language?: true | undefined };

export type DictationView =
  | { phase: "off"; line: DictationLine | null }
  | {
      /**
       * `starting` until the system says yes and the microphone is on; `finishing` after Done,
       * with the microphone off, until the settled words come or the wait ends.
       */
      phase: "starting" | "listening" | "finishing";
      /** All the words heard so far. */
      words: string;
      /** The latest levels, oldest first, at most `LEVEL_BARS`. */
      levels: readonly number[];
      /** When the microphone came on (`now()`), or null while starting. */
      since: number | null;
      /** When the microphone went off (Done), or null while it is on. */
      until: number | null;
    };

export type Dictation = {
  view(): DictationView;
  /** Press the microphone: ask the source to listen. Nothing happens while one is open. */
  start(): void;
  /**
   * Done: stop the microphone, and insert the settled words once they come, or the last words
   * heard once the wait ends.
   */
  done(): void;
  /**
   * The person left (another task or bot, the window hidden or closed): the words heard so far,
   * trimmed, for that task's draft now ("" for none), and nothing more later.
   */
  leave(): string;
  /** Discard or Esc: stop, and drop the words. */
  discard(): void;
  /** Forget the line under the composer. */
  clearLine(): void;
};

export const OFF: DictationView = { phase: "off", line: null };

/** One dictation's ends: how its listening was ended, if it was, and a Done's wait. */
type Current = {
  listening: SpeechListening | null;
  ended: "finish" | "cancel" | null;
  /** Whether the latest words were already settled. */
  settled: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

/**
 * A dictation on `source`. `insert` puts words into the box: for each dictation it is called at
 * most once, trimmed, and never with "". `leave` hands its words back instead.
 */
export function createDictation(
  source: SpeechSource,
  onChange: (view: DictationView) => void,
  insert: (words: string) => void,
  {
    now = Date.now,
    finalWaitMs = FINAL_WAIT_MS,
  }: { now?: () => number; finalWaitMs?: number } = {},
): Dictation {
  let view: DictationView = OFF;
  let current: Current | null = null;
  const set = (next: DictationView) => {
    view = next;
    onChange(next);
  };
  /** End the listening, once, the one way: a second end of either kind does nothing. */
  const end = (how: "finish" | "cancel") => {
    if (!current || current.ended) return;
    current.ended = how;
    current.listening?.[how]();
  };
  /** Forget the dictation: what its source reports from now on, and a Done's wait, go nowhere. */
  const close = () => {
    if (current?.timer) clearTimeout(current.timer);
    current = null;
  };
  /** The dictation's words, once, into the box unless there are none; `after` is the view left. */
  const settle = (words: string, after: DictationView = OFF) => {
    close();
    set(after);
    const trimmed = words.trim();
    if (trimmed) insert(trimmed);
  };
  return {
    view: () => view,
    start() {
      if (view.phase !== "off") return;
      set({ phase: "starting", words: "", levels: [], since: null, until: null });
      const mine: Current = { listening: null, ended: null, settled: false, timer: null };
      current = mine;
      const listening = source.listen((event) => {
        if (current !== mine || mine.ended === "cancel" || view.phase === "off") return;
        switch (event.kind) {
          case "ready":
            if (view.phase === "starting") set({ ...view, phase: "listening", since: now() });
            return;
          case "words":
            if (view.phase === "finishing") {
              if (event.final) settle(event.text);
              else set({ ...view, words: event.text });
              return;
            }
            mine.settled = event.final;
            set({ ...view, phase: "listening", since: view.since ?? now(), words: event.text });
            return;
          case "level":
            if (view.phase === "finishing") return;
            set({
              ...view,
              levels: [...view.levels, Math.min(1, Math.max(0, event.level))].slice(-LEVEL_BARS),
            });
            return;
          case "refused":
            end("cancel");
            close();
            set({ phase: "off", line: { kind: "refused", what: event.what } });
            return;
          case "failed":
            // After Done the microphone is already off: what was heard still goes in, as Done's.
            if (view.phase === "finishing") return settle(view.words);
            // Before it, what was heard goes in too, with the line that says why it stopped.
            end("cancel");
            settle(view.words, {
              phase: "off",
              line: {
                kind: "failed",
                message: event.message,
                started: view.phase !== "starting",
                language: event.language,
              },
            });
            return;
        }
      });
      mine.listening = listening;
      // Ended while the source was still being asked (a refusal at once): ended now, the same way.
      if (mine.ended) listening[mine.ended]();
    },
    done() {
      if (view.phase === "off" || view.phase === "finishing" || !current) return;
      if (view.phase === "starting") {
        // Nothing was heard: a yes that comes later starts nothing.
        end("cancel");
        close();
        set(OFF);
        return;
      }
      // The source may report its final words or a failure before finish returns.
      const mine = current;
      set({ ...view, phase: "finishing", until: now() });
      end("finish");
      if (current !== mine) return;
      if (mine.settled) return settle(view.words);
      mine.timer = setTimeout(() => settle(view.phase === "off" ? "" : view.words), finalWaitMs);
    },
    leave() {
      if (view.phase === "off") return "";
      const words = view.phase === "starting" ? "" : view.words.trim();
      // After Done the source was already finished: its settled words, if they come, go nowhere.
      end("cancel");
      close();
      set(OFF);
      return words;
    },
    discard() {
      if (view.phase === "off") return;
      end("cancel");
      close();
      set(OFF);
    },
    clearLine() {
      if (view.phase === "off" && view.line) set(OFF);
    },
  };
}

/**
 * The draft with `words` put where the caret was (`start` to `end`, a selection replaced), a space
 * kept on each side where words meet, and where the caret goes after them.
 */
export function placeWords(
  text: string,
  start: number,
  end: number,
  words: string,
): { text: string; caret: number } {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));
  if (!words) return { text, caret: to };
  const before = text.slice(0, from);
  const after = text.slice(to);
  const lead = before && !/\s$/.test(before) ? " " : "";
  const trail = after && /^[\p{L}\p{N}]/u.test(after) ? " " : "";
  const placed = before + lead + words;
  return { text: placed + trail + after, caret: placed.length };
}

/** Minutes and seconds since the microphone came on: "0:02". */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Every word Dictate shows: the button, the bar and the line under the composer. */
export const DICTATION_WORDS = {
  dictate: "Dictate",
  discard: "Discard",
  done: "Done",
  starting: "Starting…",
  dictating: "Dictating",
  bar: "Dictation",
  local: "Speech becomes text on this Mac. Nothing is sent until you send it.",
  refused: {
    microphone: "Clawtrate can’t use the microphone.",
    speech: "Clawtrate can’t use speech recognition.",
  },
  openSettings: "Turn it on in System Settings",
  changeLanguage: "Change language",
  failed: (message: string, started: boolean) =>
    `${started ? "Dictation stopped." : "Dictation couldn’t start."} ${message}`,
  /** The switch in Settings, on a host where Dictate is a choice. */
  choice: {
    name: "Show microphone",
    line: "Dictated text appears as a draft for review.",
    testing: "In testing",
    note: "Adds Dictate beside Send. Speech becomes text on this Mac, never on a server, and the words stay in your message until you send it. The first time you press Dictate, macOS asks to use the microphone and speech recognition. Its question may say that speech is sent to Apple. Clawtrate only uses recognition that runs on this Mac.",
    on: "Microphone shown",
    off: "Microphone hidden",
  },
} as const;
