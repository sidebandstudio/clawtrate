// The composer's Dictate: one dictation from the press of the microphone to Done or Discard, on
// the host's speech source. Done hands back the words for the box; nothing is ever sent. Every way
// out lets go of the microphone exactly once.
import type { SpeechAccess, SpeechListening, SpeechSource } from "@clawtrate/core";

/** How many of the latest levels the bar draws. */
export const LEVEL_BARS = 40;

/** The line under the composer after a dictation that couldn't go on. */
export type DictationLine =
  | { kind: "refused"; what: SpeechAccess }
  | { kind: "failed"; message: string };

export type DictationView =
  | { phase: "off"; line: DictationLine | null }
  | {
      /** `starting` until the system says yes and the microphone is on. */
      phase: "starting" | "listening";
      /** All the words heard so far. */
      words: string;
      /** The latest levels, oldest first, at most `LEVEL_BARS`. */
      levels: readonly number[];
      /** When the microphone came on (`now()`), or null while starting. */
      since: number | null;
    };

export type Dictation = {
  view(): DictationView;
  /** Press the microphone: ask the source to listen. Nothing happens while one is open. */
  start(): void;
  /** Done: let go of the microphone and hand back the words, trimmed ("" for none). */
  done(): string;
  /** Discard, Esc, or the composer leaving: let go of the microphone and drop the words. */
  discard(): void;
  /** Forget the line under the composer. */
  clearLine(): void;
};

export const OFF: DictationView = { phase: "off", line: null };

export function createDictation(
  source: SpeechSource,
  onChange: (view: DictationView) => void,
  now: () => number = Date.now,
): Dictation {
  let view: DictationView = OFF;
  let open: SpeechListening | null = null;
  const set = (next: DictationView) => {
    view = next;
    onChange(next);
  };
  /** Let go of the microphone, once: a second call finds nothing open. */
  const release = () => {
    const listening = open;
    open = null;
    listening?.release();
  };
  return {
    view: () => view,
    start() {
      if (view.phase !== "off") return;
      set({ phase: "starting", words: "", levels: [], since: null });
      // The listening is this dictation's until it is let go; a report after that is ignored, and
      // one that lets go while the source is still being asked (a refusal at once) is let go after.
      let listening: SpeechListening | null = null;
      let letGo = false;
      const handle: SpeechListening = {
        release() {
          if (letGo) return;
          letGo = true;
          listening?.release();
        },
      };
      open = handle;
      listening = source.listen((event) => {
        if (open !== handle || view.phase === "off") return;
        switch (event.kind) {
          case "ready":
            if (view.phase === "starting") set({ ...view, phase: "listening", since: now() });
            return;
          case "words":
            set({ ...view, phase: "listening", since: view.since ?? now(), words: event.text });
            return;
          case "level":
            set({
              ...view,
              levels: [...view.levels, Math.min(1, Math.max(0, event.level))].slice(-LEVEL_BARS),
            });
            return;
          case "refused":
            release();
            set({ phase: "off", line: { kind: "refused", what: event.what } });
            return;
          case "failed":
            release();
            set({ phase: "off", line: { kind: "failed", message: event.message } });
            return;
        }
      });
      if (letGo) listening.release();
    },
    done() {
      if (view.phase === "off") return "";
      const words = view.words.trim();
      release();
      set(OFF);
      return words;
    },
    discard() {
      if (view.phase === "off" && open === null) return;
      release();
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
  refused: {
    microphone: "Clawtrate can’t use the microphone.",
    speech: "Clawtrate can’t use speech recognition.",
  },
  openSettings: "Turn it on in System Settings",
  failed: (message: string) => `Dictation stopped. ${message}`,
} as const;
