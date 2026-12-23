// Speech on the device for a call with a task's bot. Listening reports as Dictate's source does
// (`speech.ts`), with one listening held from turn to turn: each settled `words` it reports
// before the listening ends is one thing the person said, ended by a pause, and the words after it
// start the next. While the bot works or its reply is read aloud the listening is paused. Speaking is the voice source below: a reply's words read aloud, stopped at once,
// and how far the person heard them. The engine and the bot receive only text. The scripted
// stand-ins below use only timers. They never use a microphone, recognizer or voice.
import {
  SCRIPTED_LEVEL_MS,
  type SpeechAccess,
  type SpeechEvent,
  type SpeechListening,
  type SpeechSource,
} from "./speech.ts";

/** A call's listening: Dictate's, which can also stop hearing for a while and go on. */
export type CallListening = SpeechListening & {
  /**
   * Hear nothing until `resume`, dropping the phrase being heard. `paused` is called once nothing
   * more can be heard, also from inside `pause`: a reply read aloud after it is never taken for the
   * person's words. It is never called once the listening has ended.
   */
  pause(paused: () => void): void;
  /** Hear again, from a new phrase. */
  resume(): void;
};

export type CallSpeechSource = Pick<SpeechSource, "openSettings"> & {
  /** Ask the system for the microphone and speech recognition, the first time only, then listen. */
  listen(report: (event: SpeechEvent) => void): CallListening;
  /**
   * The call is over, also one that was muted: nothing listens or reads again before the next press
   * of Call. Only a host that keeps the call itself needs to hear it.
   */
  over?(): void;
  /**
   * Hears the host end the call itself, with why, or null when there is nothing to say: the Mac was
   * locked, or the app is quitting. The microphone and the voice have stopped by then.
   */
  onStopped?(listener: (why: string | null) => void): () => void;
  /**
   * Where present, Call shows only once this is on: the host checks in the background that the
   * device can hold a call, and it is off until the host answers. The first `subscribe` asks.
   * Its functions may be called unbound.
   */
  offered?: { on(): boolean; subscribe(listener: () => void): () => void };
};

/** What a voice reports while it reads words aloud, in order. */
export type VoiceEvent =
  /** How loud the voice is now, from 0 to 1, for the meter. */
  | { kind: "level"; level: number }
  /** End of the words heard, in UTF-16 units of the exact text passed to `speak`, spaces included. */
  | { kind: "spoken"; upTo: number }
  /** All the words were spoken. Nothing comes after it. */
  | { kind: "done" }
  /** The voice could not go on; `message` says why. Nothing comes after it. */
  | { kind: "failed"; message: string };

/** One reading aloud, from `speak` until it is done, fails or is stopped. */
export type VoicePlayback = {
  /**
   * Stop at once. A report can arrive inside `stop`, never after it returns. Each call returns the
   * same position in UTF-16 units of the exact text passed to `speak`, including leading spaces.
   * Like `spoken.upTo`, it never falls inside a surrogate pair. A complete reading returns text.length.
   */
  stop(): number;
};

/** How a call's replies are read: the device's name for a voice (null for its own), and a pace. */
export type VoiceSettings = { voice: string | null; pace: number };

export type VoiceSource = {
  /** Read `text` aloud. Everything comes to `report`, which may be called before this returns. */
  speak(text: string, settings: VoiceSettings, report: (event: VoiceEvent) => void): VoicePlayback;
  /**
   * The names of the device's voices a person can choose from, read anew each time. Absent where
   * there is no choice. Rejects when they can't be read.
   */
  voices?(): Promise<readonly string[]>;
  /** Read a sample aloud for Settings. It fails while a call is on or the person dictates. */
  sample?: VoiceSource["speak"];
};

/** A scripted voice, with what a check reads back from it. */
export type ScriptedVoice = VoiceSource & {
  /** The texts it was asked to read, in order. */
  readonly spoken: readonly string[];
  /** The voice and the pace it was given for each. */
  readonly given: readonly VoiceSettings[];
  /** How many readings were stopped before their end. */
  readonly stops: number;
  /** Whether it is reading now. */
  readonly speaking: boolean;
};

/** How fast the scripted voice reads at pace 1, in characters a second: about 160 words a minute. */
export const SCRIPTED_CHARS_PER_SECOND = 15;

/**
 * A voice that reads at `SCRIPTED_CHARS_PER_SECOND` times the pace on the page's own timers,
 * which a check's page clock drives: a level every `SCRIPTED_LEVEL_MS`, the place reached at each
 * word end, and done at the end. With no words, it finishes inside `speak`. With `fail`, it reports
 * the failure there instead. Stopping an active reading reports silence before returning.
 */
export function scriptedVoice({ fail }: { fail?: string } = {}): ScriptedVoice {
  const spoken: string[] = [];
  const given: VoiceSettings[] = [];
  let stops = 0;
  type Reading = { timer: ReturnType<typeof setTimeout> | null };
  let current: Reading | null = null;
  return {
    speak(text, settings, report) {
      spoken.push(text);
      given.push({ ...settings });
      if (current?.timer != null) clearTimeout(current.timer);
      const mine: Reading = { timer: null };
      current = mine;
      let upTo = 0;
      const playback: VoicePlayback = {
        stop() {
          if (current === mine) {
            current = null;
            if (mine.timer !== null) clearTimeout(mine.timer);
            stops += 1;
            report({ kind: "level", level: 0 });
          }
          return upTo;
        },
      };
      if (fail !== undefined) {
        current = null;
        report({ kind: "failed", message: fail });
        return playback;
      }
      const complete = () => {
        upTo = text.length;
        report({ kind: "spoken", upTo });
        if (current !== mine) return;
        current = null;
        report({ kind: "done" });
      };
      const words = text.matchAll(/\S+/gu);
      let word = words.next().value;
      if (!word) {
        complete();
        return playback;
      }
      // Count from the start so a fraction of a character per beat still advances at the given pace.
      const speed = SCRIPTED_CHARS_PER_SECOND * (settings.pace > 0 ? settings.pace : 1);
      let ms = 0;
      const tick = () => {
        mine.timer = null;
        ms += SCRIPTED_LEVEL_MS;
        report({ kind: "level", level: voiceLevel(ms) });
        if (current !== mine) return;
        const read = Math.floor((ms * speed) / 1000);
        while (word) {
          const end = word.index + word[0].length;
          if (end > read || end === text.length) break;
          upTo = end;
          report({ kind: "spoken", upTo });
          if (current !== mine) return;
          word = words.next().value;
        }
        if (read >= text.length) return complete();
        mine.timer = setTimeout(tick, SCRIPTED_LEVEL_MS);
      };
      mine.timer = setTimeout(tick, SCRIPTED_LEVEL_MS);
      return playback;
    },
    get spoken() {
      return spoken;
    },
    get given() {
      return given;
    },
    get stops() {
      return stops;
    },
    get speaking() {
      return current !== null;
    },
  };
}

/** A voice's level at `ms` into a stretch of speech: uneven, never silent, the same every run. */
const voiceLevel = (ms: number) =>
  0.22 + 0.7 * Math.abs(Math.sin(ms * 0.0131) * Math.sin(ms * 0.0047 + 1.3));

/** A scripted listener for calls, with what a check reads back and the person's words to say. */
export type ScriptedCallSpeech = CallSpeechSource & {
  /**
   * The person says `text` now, into the open listening: its words arrive a few at a time, with a
   * voice's level, then settle after a pause. Speaking again before the pause ends continues
   * the same utterance. False when nothing listens, or the listening is paused.
   */
  say(text: string): boolean;
  /** How many times `listen` was called. */
  readonly listens: number;
  /** How many listenings were cancelled. */
  readonly cancels: number;
  /** How many listenings were finished. */
  readonly finishes: number;
  /** Whether the microphone is on: the system said yes, and the listening hasn't ended. */
  readonly microphoneOn: boolean;
  /** Whether what is said now is heard: the microphone is on and not paused. */
  readonly hearing: boolean;
};

/** How long the scripted listener takes per word the person says, and the pause that ends them. */
export const SAY_WORD_MS = 240;
export const SAY_PAUSE_MS = 600;

/**
 * By default the listener is ready or refused after 120 ms on the page clock. Set `readyAfterMs`
 * to zero for a report inside `listen`. The settled `firstWords`, if any, follow ready immediately.
 * `failAfter` stops the listening that long after ready. `onCancel` reports inside `cancel`. A
 * pause holds at once, or `pausedAfterMs` later.
 */
export function scriptedCallSpeech({
  refuse,
  readyAfterMs = 120,
  firstWords,
  onCancel = [],
  failAfter,
  pausedAfterMs = 0,
}: {
  refuse?: SpeechAccess;
  readyAfterMs?: number;
  firstWords?: string;
  onCancel?: readonly SpeechEvent[];
  failAfter?: { ms: number; message: string; language?: true };
  pausedAfterMs?: number;
} = {}): ScriptedCallSpeech {
  let listens = 0;
  let cancels = 0;
  let finishes = 0;
  let microphoneOn = false;
  type Timer = ReturnType<typeof setTimeout>;
  type Open = {
    report: (event: SpeechEvent) => void;
    timers: Set<Timer>;
    utterance: string | null;
    /** The next word, or the pause that ends them. */
    word: Timer | undefined;
    pause: Timer | undefined;
    paused: boolean;
  };
  let open: Open | null = null;
  const after = (mine: Open, ms: number, run: () => void) => {
    if (open !== mine) return;
    const timer = setTimeout(() => {
      mine.timers.delete(timer);
      if (open === mine) run();
    }, ms);
    mine.timers.add(timer);
    return timer;
  };
  const close = () => {
    if (open) for (const timer of open.timers) clearTimeout(timer);
    open = null;
    microphoneOn = false;
  };
  const emit = (mine: Open, event: SpeechEvent) => {
    if (open === mine && !mine.paused) mine.report(event);
  };
  // Read one word at a time. Another say can extend the text even inside a partial report.
  const nextWord = (mine: Open, start: number, beat = 1) => {
    mine.word = after(mine, SAY_WORD_MS, () => {
      if (mine.utterance === null) return;
      const text = mine.utterance;
      const space = text.indexOf(" ", start);
      const end = space < 0 ? text.length : space;
      emit(mine, { kind: "level", level: voiceLevel(beat * SAY_WORD_MS) });
      emit(mine, { kind: "words", text: text.slice(0, end), final: false });
      if (end < mine.utterance.length) {
        nextWord(mine, end + 1, beat + 1);
        return;
      }
      mine.pause = after(mine, SAY_PAUSE_MS, () => {
        mine.utterance = null;
        mine.pause = undefined;
        emit(mine, { kind: "words", text, final: true });
      });
    });
  };
  return {
    listen(report): CallListening {
      listens += 1;
      close();
      const mine: Open = {
        report,
        timers: new Set(),
        utterance: null,
        word: undefined,
        pause: undefined,
        paused: false,
      };
      open = mine;
      const start = () => {
        if (refuse) {
          close();
          report({ kind: "refused", what: refuse });
          return;
        }
        microphoneOn = true;
        // Also while paused: the microphone is on, and nothing is heard.
        report({ kind: "ready" });
        if (firstWords !== undefined) emit(mine, { kind: "words", text: firstWords, final: true });
        // A quiet room between words, now and then.
        const room = () =>
          after(mine, SCRIPTED_LEVEL_MS * 4, () => {
            emit(mine, { kind: "level", level: 0.04 });
            room();
          });
        room();
        if (failAfter)
          after(mine, failAfter.ms, () => {
            close();
            report({ kind: "failed", message: failAfter.message, language: failAfter.language });
          });
      };
      if (readyAfterMs === 0) start();
      else after(mine, readyAfterMs, start);
      const end = (how: "finish" | "cancel") => () => {
        if (how === "cancel") cancels += 1;
        else finishes += 1;
        if (open !== mine) return;
        close();
        if (how === "cancel") for (const event of onCancel) report(event);
      };
      return {
        finish: end("finish"),
        cancel: end("cancel"),
        pause(paused) {
          if (open !== mine) return;
          mine.paused = true;
          mine.utterance = null;
          for (const timer of [mine.word, mine.pause]) {
            if (timer === undefined) continue;
            clearTimeout(timer);
            mine.timers.delete(timer);
          }
          mine.word = mine.pause = undefined;
          if (pausedAfterMs === 0) paused();
          else after(mine, pausedAfterMs, paused);
        },
        resume() {
          mine.paused = false;
        },
      };
    },
    say(text) {
      const mine = open;
      if (!mine || !microphoneOn || mine.paused) return false;
      if (mine.utterance === null) {
        mine.utterance = text;
        nextWord(mine, 0);
      } else {
        const start = mine.utterance.length + 1;
        mine.utterance += " " + text;
        if (mine.pause !== undefined) {
          clearTimeout(mine.pause);
          mine.timers.delete(mine.pause);
          mine.pause = undefined;
          nextWord(mine, start);
        }
      }
      return true;
    },
    get listens() {
      return listens;
    },
    get cancels() {
      return cancels;
    },
    get finishes() {
      return finishes;
    },
    get microphoneOn() {
      return microphoneOn;
    },
    get hearing() {
      return microphoneOn && open?.paused === false;
    },
  };
}
