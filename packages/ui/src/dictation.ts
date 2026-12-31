// The composer's Dictate: one dictation from the press of the microphone to its way out, on the
// host's speech source. Nothing is ever sent: words only go into the box. The ways out:
//   Done      finish, then wait for the settled words; else the last heard, with
//             a line that says to check them, or that there were none.
//   Leaving   (another task or bot, the window hidden or closed) the words heard so far, now; cancel.
//   Discard   (and Esc) cancel; nothing goes in.
//   A stop    (the source fails) the words heard so far, now, with the line that says why; cancel.
// With a speech service of the person's own (`source.services`) there are no words until the recording
// has been there and back: Done waits for them as long as the source does, a Discard still counts
// then, and where they don't come, or the person left first, the recording is kept for `again`.
// The source is finished or cancelled exactly once, and nothing it reports after a way out is used.
import {
  isSpeechService,
  RECORDING_KEPT,
  SPEECH_SERVICES,
  type SpeechAccess,
  type SpeechEvent,
  type SpeechListening,
  type SpeechServiceId,
  type SpeechSource,
} from "@clawtrate/core";

/** How many of the latest levels the bar draws. */
export const LEVEL_BARS = 40;

/** How long Done waits for settled words from a source without its own deadline. */
export const FINAL_WAIT_MS = 1_000;

// Allow the host a second to stop, half a second to drain the pipe and half a second
// for delivery. If its last report never reaches the window, give the box back.
const HOST_FINISH_WAIT_MS = 2_000;

/**
 * A recording cut off sooner than this is none, and goes without a word: the host may have too little
 * of it to keep.
 */
const WORTH_KEEPING_MS = 500;

/** How long before a recording is as long as it can be the bar says so. */
export const NEAR_FULL_MS = 60_000;

/**
 * The line under the composer after a dictation that couldn't go on, or whose words the recognizer
 * never settled: `unconfirmed` when the last heard went in, `unheard` when there were none.
 */
export type DictationLine =
  | { kind: "unconfirmed" | "unheard" }
  | { kind: "refused"; what: SpeechAccess }
  /**
   * `started` once the microphone was on: before it, the dictation couldn't start. `language`: the
   * one the person chose is gone from the device, so the line leads to the choice.
   */
  | {
      kind: "failed";
      message: string;
      started: boolean;
      language?: true | undefined;
      /** Another key for the service may be the way on. */
      key?: SpeechServiceId | undefined;
      /** A recording kept for a service other than the one in use now. */
      resumeWith?: SpeechServiceId;
    };

/**
 * The line of a recording that waits: only its words in the box, or the person's Discard, end it.
 * It is `ms` long, and for this service alone. `sent`: it was on its way once, so sending it is
 * trying again.
 */
export type KeptLine = Extract<DictationLine, { kind: "failed" }> & {
  kept: { service: SpeechServiceId; ms: number; sent: boolean };
};

export type DictationView =
  /** `kept` stands beside `line`: a later dictation on the device may leave one of its own. */
  | { phase: "off"; line: DictationLine | null; kept?: KeptLine }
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
      /** The person's speech service the recording goes to, or null where the device listens. */
      service: SpeechServiceId | null;
      /** The microphone went off because the recording is as long as it can be. */
      full: boolean;
    };

export type Dictation = {
  view(): DictationView;
  /** A recording can still be waiting during Try again or a later on-device dictation. */
  hasRecording(includeLive?: boolean): boolean;
  /**
   * Press the microphone: ask the source to listen. Nothing happens while one is open, nor for a
   * service while a recording waits: a second one would take its place.
   */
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
  /** Whether the recognizer could still change the words heard: those `leave` hands back need a look. */
  provisional(): boolean;
  /** Discard or Esc: stop, and drop the words. */
  discard(): void;
  /** Send the kept recording again. */
  again(): void;
  /** Discard the kept recording. */
  drop(): void;
  /** Forget the line under the composer. A kept recording and its own line stay. */
  clearLine(): void;
  /** Take over the recording another composer of the same draft left. */
  restore(kept: KeptLine): void;
};

export const OFF: DictationView = { phase: "off", line: null };

/** One dictation's ends: how its listening was ended, if it was, and a Done's wait. */
type Current = {
  listening: SpeechListening | null;
  ended: "finish" | "cancel" | "keep" | null;
  /** Whether the latest words were already settled. */
  settled: boolean;
  /** The host has a whole recording and is sending it. */
  sent: boolean;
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
  let kept: KeptLine | null = null;
  const set = (next: DictationView) => {
    view = next;
    onChange(next);
  };
  const off = (line: DictationLine | null = null): DictationView =>
    kept ? { phase: "off", line, kept } : line ? { phase: "off", line } : OFF;
  /**
   * End the listening, once, the one way: a second end of either kind does nothing. Only words still
   * on their way from a service can be given up after Done.
   */
  const end = (how: "finish" | "cancel" | "keep") => {
    if (!current) return;
    const givenUp =
      current.ended === "finish" && how !== "finish" && view.phase !== "off" && view.service;
    if (current.ended && !givenUp) return;
    current.ended = how;
    current.listening?.[how]?.();
  };
  const serviceNow = () => {
    const chosen = source.services?.now()?.dictation;
    return isSpeechService(chosen) ? chosen : null;
  };
  /** Forget the dictation: what its source reports from now on, and a Done's wait, go nowhere. */
  const lasted = (at: Exclude<DictationView, { phase: "off" }>) =>
    at.since === null ? 0 : (at.until ?? now()) - at.since;
  const close = () => {
    if (current?.timer) clearTimeout(current.timer);
    current = null;
  };
  /** The dictation's words, once, into the box unless there are none; `after` is the view left. */
  const settle = (words: string, after: DictationView = off()) => {
    close();
    set(after);
    const trimmed = words.trim();
    if (trimmed) insert(trimmed);
  };
  /** After Done the settled words didn't come: the last heard go in, and the line says so. */
  const unsettled = (words: string) =>
    settle(words, off({ kind: words.trim() ? "unconfirmed" : "unheard" }));
  /** Listen, or send again, from `first` on. */
  const begin = (
    first: Exclude<DictationView, { phase: "off" }>,
    open: (report: (event: SpeechEvent) => void) => SpeechListening,
  ) => {
    set(first);
    const mine: Current = {
      listening: null,
      ended: first.phase === "finishing" ? "finish" : null,
      settled: false,
      sent: false,
      timer: null,
    };
    current = mine;
    const listening = open((event) => {
      if (current !== mine || mine.ended === "cancel" || mine.ended === "keep") return;
      if (view.phase === "off") return;
      switch (event.kind) {
        case "ready":
          if (view.phase === "starting") set({ ...view, phase: "listening", since: now() });
          return;
        case "words":
          if (view.phase === "finishing") {
            if (!event.final) return set({ ...view, words: event.text });
            // Once they are in the box, and not before, the recording is done with.
            if (view.service) kept = null;
            settle(event.text);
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
          set(off({ kind: "refused", what: event.what }));
          return;
        case "limit":
          set({ ...view, phase: "finishing", until: now(), full: true });
          mine.ended ??= "finish";
          return;
        case "sending":
          set({ ...view, phase: "finishing", until: view.until ?? now() });
          mine.ended ??= "finish";
          mine.sent = true;
          return;
        case "failed": {
          // After Done the microphone is already off: what was heard still goes in, as Done's.
          if (view.phase === "finishing" && !view.service) return unsettled(view.words);
          // Before it, what was heard goes in too, with the line that says why it stopped.
          end("cancel");
          const line = {
            kind: "failed" as const,
            message: event.message,
            started: view.phase !== "starting",
            language: event.language,
            key: event.key ? (view.service ?? undefined) : undefined,
          };
          const { service, phase } = view;
          if (service)
            kept = event.kept
              ? { ...line, kept: { service, ms: lasted(view), sent: phase === "finishing" } }
              : null;
          settle(view.words, off(service && kept ? null : line));
          return;
        }
      }
    });
    mine.listening = listening;
    // Ended while the source was still being asked (a refusal at once): ended now, the same way.
    if (mine.ended && first.phase !== "finishing") listening[mine.ended]?.();
  };
  return {
    view: () => view,
    hasRecording: (includeLive = false) =>
      !!kept || (includeLive && view.phase !== "off" && !!view.service),
    start() {
      if (view.phase !== "off" || (kept && serviceNow())) return;
      begin(
        {
          phase: "starting",
          words: "",
          levels: [],
          since: null,
          until: null,
          service: serviceNow(),
          full: false,
        },
        source.listen,
      );
    },
    again() {
      if (view.phase !== "off" || !kept || !source.again) return;
      const { ms, service } = kept.kept;
      const until = now();
      begin(
        {
          phase: "finishing",
          words: "",
          levels: [],
          since: until - ms,
          until,
          service,
          full: false,
        },
        source.again,
      );
    },
    done() {
      if (view.phase === "off" || view.phase === "finishing" || !current) return;
      if (view.phase === "starting") {
        // Nothing was heard: a yes that comes later starts nothing.
        end("cancel");
        close();
        set(off());
        return;
      }
      // The source may report its final words or a failure before finish returns.
      const mine = current;
      set({ ...view, phase: "finishing", until: now() });
      end("finish");
      if (current !== mine) return;
      if (mine.settled) return settle(view.words);
      if (view.service) return;
      const wait = mine.listening?.reportsFinish ? HOST_FINISH_WAIT_MS : finalWaitMs;
      mine.timer = setTimeout(() => {
        if (current === mine && view.phase === "finishing") unsettled(view.words);
      }, wait);
    },
    provisional: () => view.phase !== "off" && view.words.trim() !== "" && !current?.settled,
    leave() {
      if (view.phase === "off") return "";
      const words = view.phase === "starting" ? "" : view.words.trim();
      // After Done the source was already finished: its settled words, if they come, go nowhere.
      const { service, phase } = view;
      const ms = lasted(view);
      const recorded =
        service !== null && (current?.sent || kept !== null || ms >= WORTH_KEEPING_MS);
      end(recorded ? "keep" : "cancel");
      // A host that ended it first may hold what there was.
      if (service !== null && !recorded) source.drop?.();
      close();
      if (recorded)
        kept = {
          kind: "failed",
          message: RECORDING_KEPT,
          started: true,
          kept: { service, ms, sent: phase === "finishing" },
        };
      set(off());
      return words;
    },
    discard() {
      if (view.phase === "off") return;
      // The host lets a recording go with this; one that waited through a dictation on the device stays.
      if (view.service) kept = null;
      end("cancel");
      close();
      set(off());
    },
    drop() {
      if (view.phase !== "off") return;
      kept = null;
      source.drop?.();
      set(off(view.line));
    },
    clearLine() {
      if (view.phase === "off" && view.line) set(off());
    },
    restore(line) {
      kept = line;
      if (view.phase === "off") set(off(view.line));
    },
  };
}

/** One number, time or code, or a part of one, as it is said: "95", ".95", "5:45", "A-38". */
const FIGURE = /^[.,:/_-]?[\p{Lu}\p{N}]+(?:[.,:/_-][\p{Lu}\p{N}]+)*$/u;
/** What closes each quote. The same sign opens in one language and closes in another: «12», »12«. */
const CLOSED_BY: Record<string, string> = {
  ...{ '"': '"', "'": "'", "`": "`", "“": "”", "„": "“”", "”": "”", "‘": "’", "‚": "‘’", "’": "’" },
  ...{ "«": "»", "»": "«»", "‹": "›", "›": "‹›" },
};
/** Written with no spaces, so a quote right after a word there opens as often as after a space. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\u30fc]/u;
/** What a quote closes or belongs to when it stands right after it, unless one after it says otherwise. */
const HELD = /[\p{L}\p{N}\p{Pe}.!?…%‰°]/u;
/** What stands before a quote that opens and never before one that closes. */
const BEFORE_OPENING = /[\s=([{<]/;
/** What never stands first in quotes: after it, the sign was an apostrophe or closed something. */
const NEVER_FIRST = /^(?:[\s;:!?)\]}…—，。；：！？）、]|[.,](?!\p{N})|$)/u;
/**
 * What the quote at the end of `before` does, by the rest of its paragraph on both sides (`rest` comes
 * after it). Null where no quote stands there. By what stands before a quote, in this order:
 *
 * | Before it               | It                                                                  |
 * | ----------------------- | ------------------------------------------------------------------- |
 * | one still open          | closes it; a ' after a space or "=" opens anew, as after "the '90s" |
 * | a space, "=", a bracket | opens                                                               |
 * | a script with no spaces | opens, as in 他说“                                                    |
 * | a digit, for " ' ” ’    | is an inch or a foot, as in 12"                                     |
 * | a letter, a digit, "."  | opens where the next one closes it, as in f"-5" and 第3“-5”          |
 * |                         | else closes or is an apostrophe: blau“, 27“-32“, the users',        |
 */
function quoteAtEnd(before: string, rest: string): "opens" | "closes" | null {
  const start = before.lastIndexOf("\n") + 1;
  const end = before.length - start;
  const line = before.slice(start) + rest.split("\n", 1)[0]!;
  const at = (index: number) => line[index] ?? "";
  if (!Object.hasOwn(CLOSED_BY, at(end - 1))) return null;
  // Without the apostrophes inside words: "don’t".
  const inWord = (index: number) => /\p{L}/u.test(at(index)) && !UNSPACED.test(at(index));
  const quotes = [...line.matchAll(/["'`“”„‘’‚«»‹›]/g)].filter(
    ({ 0: quote, index }) => !(/['’]/.test(quote) && inWord(index - 1) && inWord(index + 1)),
  );
  /** Whether the next quote of its kind closes the one at `from` of them. */
  const closedNext = (from: number) => {
    const closers = CLOSED_BY[quotes[from]![0]]!;
    const next = quotes
      .slice(from + 1)
      .find(({ 0: each }) => [...CLOSED_BY[each]!].some((sign) => closers.includes(sign)));
    return (
      next !== undefined &&
      closers.includes(next[0]) &&
      !(next[0] === quotes[from]![0] && BEFORE_OPENING.test(at(next.index - 1)))
    );
  };
  const open: string[] = [];
  let does: "opens" | "closes" | null = null;
  for (const [nth, { 0: quote, index }] of quotes.entries()) {
    if (index >= end) break;
    const prior = at(index - 1);
    const held = open.findLastIndex((each) => CLOSED_BY[each]!.includes(quote));
    const again = held >= 0 && open[held] === quote && BEFORE_OPENING.test(prior);
    const opens =
      again ||
      (held < 0 &&
        (!HELD.test(prior) ||
          UNSPACED.test(prior) ||
          (!(/\p{N}/u.test(prior) && /["'”’]/.test(quote)) &&
            !NEVER_FIRST.test(line.slice(index + 1)) &&
            closedNext(nth))));
    if (held >= 0) open.length = held;
    if (opens) open.push(quote);
    does = index < end - 1 ? null : opens ? "opens" : "closes";
  }
  return does;
}
/** What the words after it go straight on from: an open bracket or quote, a hash, a code's dash. */
const opens = (before: string, rest: string) =>
  /(?:[([{]|(?<![\p{L}\p{N}])#|[\p{L}\p{N}][/_-])$/u.test(before) ||
  (/[“‘]$/.test(before) && quoteAtEnd(before, rest) === "opens");
/** Whether `words` go straight on from the end of `before`: also a price from its sign, but not "40€". */
const goesOnFrom = (before: string, words: string, rest: string) =>
  opens(before, rest) || (/(?<!\p{N})[$€£]$/u.test(before) && /^[.,]?\p{N}/u.test(words));
/** What stands between two parts of a figure: "." in "12.75", "-" in "12-14", ", " in "12, 14". */
const SEPARATORS = "[.,:/_'’−\\p{Pd}]+";
/** A dash that can be a minus: not the long one of a sentence. */
const MINUS = "[-‐-–−]";
/** Of ", -5" only the comma: the minus is the number's own. */
const STARTS_WITH_SEPARATOR = new RegExp(
  `^(?:[,:/_]+\\s*(?=${MINUS}[.,]?[\\p{L}\\p{N}])|${SEPARATORS}\\s*(?=[\\p{L}\\p{N}]|$))`,
  "u",
);
const STARTS_WITH_MINUS = new RegExp(`^${MINUS}`, "u");
const STARTS_WITH_NEGATIVE = new RegExp(`^${MINUS}[.,]?\\p{N}`, "u");
/**
 * Whether a dash after `before` goes on from it, as in a range or a code: from a word or number, also
 * with what closes it, as in "12€", "5%", `12"`, "11.", "C#", "(a)" and "“yes”". After anything else, as
 * in "x=-5", it is a minus.
 */
const dashGoesOnFrom = (before: string, rest: string) =>
  /(?:[\p{L}\p{N}\p{Pe}]|\p{N}[.′″]|\p{N}\s?[\p{Sc}%‰°]|\p{L}#)$/u.test(before) ||
  quoteAtEnd(before, rest) === "closes";
const ENDS_IN_SEPARATOR = new RegExp(`(?<=[\\p{L}\\p{N}])${SEPARATORS}\\s*$`, "u");
const ENDS_IN_WORD = /[\p{L}\p{N}]$/u;
const STARTS_WITH_WORD = /^[\p{L}\p{N}]/u;

/**
 * What stands on each side of `words` put over `over`. What kept two words or numbers apart there still
 * does: a space that was selected with them, a figure's own separator unless `words` bring one, and a
 * space in place of anything else. A number's own minus goes with the number.
 */
function betweenThem(
  before: string,
  over: string,
  after: string,
  words: string,
  inFigure: boolean,
): [lead: string, trail: string] {
  const mark = /^[^\p{L}\p{N}]+$/u.test(words);
  const figure = inFigure && (mark || FIGURE.test(words.replace(/[.,:/_-]$/, "")));
  const minus =
    STARTS_WITH_MINUS.test(over) &&
    !dashGoesOnFrom(before, over + after) &&
    (figure || STARTS_WITH_NEGATIVE.test(over));
  let lead = "";
  if (/^\s/.test(over)) lead = " ";
  else if (!STARTS_WITH_WORD.test(over) && !opens(before, over + after) && !minus) {
    const kept = figure && STARTS_WITH_SEPARATOR.exec(over)?.[0];
    const bringOne = figure && !STARTS_WITH_WORD.test(words);
    if (!bringOne) lead = kept || (goesOnFrom(before, words, over + after) ? "" : " ");
  }
  let trail = "";
  if (!ENDS_IN_WORD.test(over) && /^[\p{L}\p{N}([{“‘$€£#]/u.test(after)) {
    // With the letter before it: a sign alone, as in "-5", keeps nothing apart.
    const kept = figure && ENDS_IN_SEPARATOR.exec(before.slice(-1) + over)?.[0];
    if (figure && mark) trail = /\s$/.test(over) ? " " : "";
    else if (kept) trail = kept[0] === words.at(-1) ? kept.slice(1) : kept;
    else trail = " ";
  }
  return [lead, trail];
}

/** What stands right after a word, with no space: not the dot of a number or a name, nor a ":)". */
const FOLLOWS = /^(?:[;!?)\]}…]|:(?![-)(])|[.,](?![\p{L}\p{N}]))/u;
/** A Chinese or Japanese sign, which brings its own room. */
const WIDE = /[\u3001-\u303f\uff01-\uff65]/;
/** Whether two letters or signs side by side are written with no space. */
const unspaced = (left: string, right: string) =>
  WIDE.test(left) || WIDE.test(right) || (UNSPACED.test(left) && UNSPACED.test(right));

/**
 * The draft with `words` put where the caret was (`start` to `end`, a selection replaced), and where
 * the caret goes after them. At a caret a space is kept on each side where words meet. Over a
 * selection the spaces stay as they were. A number, a time or a code is never split (#6739).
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
  const over = text.slice(from, to);
  const after = text.slice(to);
  // Inside a figure: it goes on after the caret, and what was said is a part of one.
  const run = /\S*$/.exec(before)![0] + over + /^\S*/.exec(after)![0];
  const figure = FIGURE.test(words) && /\p{N}/u.test(run);
  let lead: string;
  let trail: string;
  if (over) {
    [lead, trail] = betweenThem(before, over, after, words, /\p{N}/u.test(run));
  } else {
    const inside = figure && /\S$/.test(before) && /^[.,:/_-]?[\p{L}\p{N}]/u.test(after);
    const goesOn =
      goesOnFrom(before, words, after) || (/\p{N}[.,:]$/u.test(before) && /^\p{N}+$/u.test(words));
    const joined = FOLLOWS.test(words) || unspaced(before.slice(-1), words[0]!);
    lead = inside || goesOn || joined ? "" : " ";
    trail =
      !inside && STARTS_WITH_WORD.test(after) && !unspaced(words.at(-1)!, after[0]!) ? " " : "";
  }
  const placed = before + (before && !/\s$/.test(before) ? lead : "") + words;
  return {
    text: placed + (after && !/^\s/.test(after) ? trail : "") + after,
    caret: placed.length,
  };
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
  /** The same place, with a speech service. */
  away: (service: SpeechServiceId) =>
    `Your recording goes to ${SPEECH_SERVICES[service].name} when you press Done. The text stays here until you send it.`,
  /** The same, in the last minute (`NEAR_FULL_MS`): it is sent then without Done. */
  near: (service: SpeechServiceId) =>
    `Less than a minute left. At 10 minutes the recording stops and goes to ${SPEECH_SERVICES[service].name}.`,
  full: "Dictation stops at 10 minutes. What you said is being transcribed.",
  transcribing: "Transcribing…",
  /** Dictate pressed in another task while a recording waits in its own. */
  gone: "The task with your recording is gone. You can discard the recording here.",
  elsewhere: "A recording is still waiting in another task. Transcribe it there or discard it.",
  again: "Try again",
  transcribe: "Transcribe",
  changeKey: "Change key",
  resumeService: (service: SpeechServiceId) => `Use ${SPEECH_SERVICES[service].name}`,
  refused: {
    microphone: "Clawtrate can’t use the microphone.",
    speech: "Clawtrate can’t use speech recognition.",
  },
  unconfirmed: "Dictation may have missed your last words. Check what it added.",
  /** Over a draft left before its last words were settled (#6738). */
  left: {
    title: "Check the dictated words.",
    reason: "Dictation stopped before it was sure of them.",
    restore: "Restore original",
  },
  unheard: "Dictation didn’t catch any words. Press Dictate to try again.",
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
    /** The same, where a service of the person's own does the work. */
    noteWith: (name: string) =>
      `Adds Dictate beside Send. When you press Done, your recording goes to ${name} with your API key, and the words come back to your message. They stay there until you send it. The first time you press Dictate, macOS asks to use the microphone.`,
    on: "Microphone shown",
    off: "Microphone hidden",
  },
} as const;
