// The composer's Dictate, as a state, on scripted speech sources by explicit steps and fake timers:
// start, the words in pieces, Done with and without settled words, leaving, Discard and Esc, a
// refusal, a source that stops, and a permission answered late. The source is finished or
// cancelled exactly once on every way out, and nothing it reports after one is ever inserted.
import {
  dictationScript,
  RECORDING_KEPT,
  refusedScript,
  scriptedSpeech,
  settledAfter,
  type SpeechEvent,
  type SpeechListening,
  type SpeechSource,
  type SpeechStep,
} from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDictation,
  DICTATION_WORDS,
  elapsed,
  FINAL_WAIT_MS,
  LEVEL_BARS,
  placeWords,
  type DictationView,
} from "../src/dictation.ts";

const PIECES = ["Clear the", "Clear the cache", "Clear the cache for a week."];

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function start(
  steps: readonly SpeechStep[] = dictationScript(PIECES),
  onFinish?: (heard: string) => readonly SpeechStep[],
) {
  const source = scriptedSpeech(steps, { stepped: true, ...(onFinish ? { onFinish } : {}) });
  let clock = 1_000;
  const inserted: string[] = [];
  const dictation = createDictation(
    source,
    () => {},
    (words) => inserted.push(words),
    {
      now: () => clock,
    },
  );
  return {
    source,
    dictation,
    inserted,
    advance: (ms: number) => (clock += ms),
    /** Report steps until the words read `words`, or the script ends. */
    hear(words: string) {
      while (!(dictation.view().phase === "listening" && wordsOf(dictation.view()) === words))
        if (!source.step()) throw new Error(`never heard "${words}"`);
    },
    /** Finished or cancelled, in all. */
    ends: () => source.finishes + source.cancels,
  };
}
const wordsOf = (view: DictationView) => (view.phase === "off" ? null : view.words);

describe("a dictation", () => {
  it("#3471: starts on the press, and is listening once the system says yes", () => {
    const { source, dictation, advance } = start();
    expect(dictation.view()).toEqual({ phase: "off", line: null });
    dictation.start();
    expect(source.listens).toBe(1);
    expect(dictation.view()).toMatchObject({ phase: "starting", words: "", since: null });
    advance(120);
    source.step();
    expect(dictation.view()).toMatchObject({ phase: "listening", since: 1_120, until: null });
    expect(source.microphoneOn).toBe(true);
  });

  it("#3471: asks once: a second press while it listens changes nothing", () => {
    const { source, dictation } = start();
    dictation.start();
    dictation.start();
    expect(source.listens).toBe(1);
  });

  it("#3471: takes the words in pieces, each replacing the last, and the latest levels", () => {
    const { dictation, hear } = start();
    dictation.start();
    hear("Clear the");
    hear("Clear the cache");
    const view = dictation.view();
    if (view.phase === "off") throw new Error("still listening");
    expect(view.levels.length).toBeGreaterThan(0);
    expect(view.levels.length).toBeLessThanOrEqual(LEVEL_BARS);
    expect(view.levels.every((level) => level >= 0 && level <= 1)).toBe(true);
  });

  it("#3471: keeps only the latest levels the bar draws, each between 0 and 1", () => {
    const loud: SpeechEvent[] = Array.from({ length: LEVEL_BARS + 10 }, (_, index) => ({
      kind: "level",
      level: index === LEVEL_BARS + 9 ? 3 : -1,
    }));
    const { dictation, source } = start([
      { after: 0, event: { kind: "ready" } },
      ...loud.map((event) => ({ after: 0, event })),
    ]);
    dictation.start();
    while (source.step());
    const view = dictation.view();
    if (view.phase === "off") throw new Error("still listening");
    expect(view.levels).toHaveLength(LEVEL_BARS);
    expect(view.levels.at(-1)).toBe(1);
    expect(view.levels[0]).toBe(0);
  });
});

describe("Done", () => {
  it("#3471: stops the microphone at once and inserts settled words that have one more word", () => {
    const { source, dictation, hear, inserted, advance, ends } = start(
      undefined,
      settledAfter(PIECES, 300),
    );
    dictation.start();
    hear("Clear the");
    advance(2_000);
    dictation.done();
    expect(source.finishes).toBe(1);
    expect(source.microphoneOn).toBe(false);
    expect(dictation.view()).toMatchObject({ phase: "finishing", until: 3_000 });
    expect(inserted).toEqual([]);
    // The settled words: the piece it was still hearing.
    expect(source.step()).toBe(true);
    expect(inserted).toEqual(["Clear the cache"]);
    expect(dictation.view()).toEqual({ phase: "off", line: null });
    // Nothing more: not when the wait would have ended, nor a second Done.
    vi.advanceTimersByTime(FINAL_WAIT_MS * 2);
    dictation.done();
    expect(inserted).toEqual(["Clear the cache"]);
    expect(ends()).toBe(1);
  });

  it("#3471: with no settled words, inserts the last words heard once the wait ends, once", () => {
    const { source, dictation, hear, inserted, ends } = start();
    dictation.start();
    hear("Clear the cache");
    dictation.done();
    vi.advanceTimersByTime(FINAL_WAIT_MS - 1);
    expect(inserted).toEqual([]);
    expect(dictation.view().phase).toBe("finishing");
    vi.advanceTimersByTime(1);
    expect(inserted).toEqual(["Clear the cache"]);
    vi.advanceTimersByTime(FINAL_WAIT_MS * 5);
    expect(inserted).toEqual(["Clear the cache"]);
    expect(source.finishes).toBe(1);
    expect(ends()).toBe(1);
  });

  it("#3471: settled words that come after the wait ended are not inserted", () => {
    const { source, dictation, hear, inserted } = start(
      undefined,
      settledAfter(PIECES, FINAL_WAIT_MS + 500),
    );
    dictation.start();
    hear("Clear the");
    dictation.done();
    vi.advanceTimersByTime(FINAL_WAIT_MS);
    expect(inserted).toEqual(["Clear the"]);
    // The source still has its late words; they go nowhere.
    expect(source.step()).toBe(true);
    expect(inserted).toEqual(["Clear the"]);
    expect(dictation.view()).toEqual({ phase: "off", line: { kind: "unconfirmed" } });
  });

  it("#3471: words already settled before Done go in at once", () => {
    const { source, dictation, inserted } = start(dictationScript(PIECES));
    dictation.start();
    // The whole script: the pieces, then the last one again as settled words, then a quiet room.
    while (source.step());
    expect(wordsOf(dictation.view())).toBe(PIECES.at(-1));
    dictation.done();
    expect(inserted).toEqual([PIECES.at(-1)]);
    expect(dictation.view()).toEqual({ phase: "off", line: null });
    expect(source.finishes).toBe(1);
  });

  it("#3471: before the system answers, inserts nothing and cancels; a later yes starts nothing", () => {
    const { source, dictation, inserted, ends } = start();
    dictation.start();
    dictation.done();
    expect(source.cancels).toBe(1);
    expect(ends()).toBe(1);
    expect(source.step()).toBe(false);
    expect(source.microphoneOn).toBe(false);
    vi.advanceTimersByTime(FINAL_WAIT_MS * 2);
    expect(inserted).toEqual([]);
    expect(dictation.view()).toEqual({ phase: "off", line: null });
  });

  it("#3471: a source that stops while Done waits still gives the words heard", () => {
    const steps: SpeechStep[] = [
      { after: 0, event: { kind: "ready" } },
      { after: 0, event: { kind: "words", text: "Clear the", final: false } },
    ];
    const late: SpeechStep[] = [{ after: 0, event: { kind: "failed", message: "Gone." } }];
    let report: (event: SpeechEvent) => void = () => {};
    const ends = { finish: 0, cancel: 0 };
    const source: SpeechSource = {
      listen(to) {
        report = to;
        return { finish: () => void ends.finish++, cancel: () => void ends.cancel++ };
      },
    };
    const inserted: string[] = [];
    const dictation = createDictation(
      source,
      () => {},
      (words) => inserted.push(words),
    );
    dictation.start();
    for (const step of steps) report(step.event);
    dictation.done();
    report(late[0]!.event);
    expect(inserted).toEqual(["Clear the"]);
    vi.advanceTimersByTime(FINAL_WAIT_MS);
    expect(inserted).toEqual(["Clear the"]);
    expect(ends).toEqual({ finish: 1, cancel: 0 });
  });
});

describe("words the recognizer never confirmed", () => {
  const unconfirmed = { phase: "off", line: { kind: "unconfirmed" } };
  const unheard = { phase: "off", line: { kind: "unheard" } };
  /** A source this check speaks for, one event at a time. */
  function spoken(listening: SpeechListening = { finish() {}, cancel() {} }) {
    let report: (event: SpeechEvent) => void = () => {};
    const inserted: string[] = [];
    const dictation = createDictation(
      {
        listen(to) {
          report = to;
          return listening;
        },
      },
      () => {},
      (words) => inserted.push(words),
    );
    dictation.start();
    report({ kind: "ready" });
    return { dictation, inserted, say: report };
  }

  it.each([
    ["the latest revision", " Tomorrow morning ", ["Tomorrow morning"], unconfirmed],
    ["no words", "", [], unheard],
  ] as const)("#6486: Done falls back once with %s if the host is silent", (_, text, put, view) => {
    const listening = { reportsFinish: true, finish: vi.fn(), cancel: vi.fn() } as const;
    const { dictation, inserted, say } = spoken(listening);
    if (text) say({ kind: "words", text: "Tomorrow", final: false });
    dictation.done();
    vi.advanceTimersByTime(1_500);
    if (text) say({ kind: "words", text, final: false });
    vi.advanceTimersByTime(499);
    expect(dictation.view().phase).toBe("finishing");
    expect(inserted).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(dictation.view()).toEqual(view);
    expect(inserted).toEqual(put);
    say({ kind: "words", text: "Late.", final: true });
    say({ kind: "failed", message: "Gone." });
    expect(dictation.view()).toEqual(view);
    expect(inserted).toEqual(put);
    expect(listening.finish).toHaveBeenCalledTimes(1);
    expect(listening.cancel).not.toHaveBeenCalled();
  });

  it("#6486: leaving while the host is silent protects the next dictation", () => {
    const { dictation, inserted, say } = spoken({ reportsFinish: true, finish() {}, cancel() {} });
    say({ kind: "words", text: "Tomorrow", final: false });
    dictation.done();
    expect(dictation.leave()).toBe("Tomorrow");
    expect(dictation.leave()).toBe("");
    expect(vi.getTimerCount()).toBe(0);
    dictation.start();
    const next = dictation.view();
    say({ kind: "words", text: "Late.", final: true });
    vi.advanceTimersByTime(5_000);
    expect(dictation.view()).toBe(next);
    expect(inserted).toEqual([]);
  });

  it("#6486: words put in when the wait ends leave a hint, which late settled words don't change", () => {
    const { source, dictation, hear, inserted } = start(
      undefined,
      settledAfter(PIECES, FINAL_WAIT_MS + 1_900),
    );
    dictation.start();
    hear("Clear the");
    dictation.done();
    vi.advanceTimersByTime(FINAL_WAIT_MS - 1);
    expect(dictation.view().phase).toBe("finishing");
    vi.advanceTimersByTime(1);
    expect(inserted).toEqual(["Clear the"]);
    expect(dictation.view()).toEqual(unconfirmed);
    expect(source.step()).toBe(true);
    expect(inserted).toEqual(["Clear the"]);
    expect(dictation.view()).toEqual(unconfirmed);
    dictation.clearLine();
    expect(dictation.view()).toEqual({ phase: "off", line: null });
  });

  it("#6486: a wait that ends with nothing heard says so and puts nothing in", () => {
    const { dictation, inserted } = spoken();
    dictation.done();
    vi.advanceTimersByTime(FINAL_WAIT_MS);
    expect(inserted).toEqual([]);
    expect(dictation.view()).toEqual(unheard);
  });

  it.each([
    ["some words", "Tomorrow", ["Tomorrow"], unconfirmed],
    ["nothing", "", [], unheard],
  ])(
    "#6486: a source that gives up after Done with %s heard leaves the same line",
    (_, heard, put, view) => {
      const { dictation, inserted, say } = spoken();
      if (heard) say({ kind: "words", text: heard, final: false });
      dictation.done();
      say({ kind: "failed", message: "Speech recognition ran into a problem." });
      expect(inserted).toEqual(put);
      expect(dictation.view()).toEqual(view);
    },
  );

  it("#6486: words settled in time, before or after Done, leave no line", () => {
    for (const early of [true, false]) {
      const { dictation, inserted, say } = spoken();
      say({ kind: "words", text: "Tomorrow", final: false });
      if (!early) dictation.done();
      say({ kind: "words", text: "Tomorrow before noon.", final: true });
      if (early) dictation.done();
      vi.advanceTimersByTime(FINAL_WAIT_MS * 2);
      expect(inserted).toEqual(["Tomorrow before noon."]);
      expect(dictation.view()).toEqual({ phase: "off", line: null });
    }
  });

  it("#6486: Done before the microphone is on, Discard and leaving leave no line", () => {
    const { dictation: asked } = start();
    asked.start();
    asked.done();
    const { dictation: dropped, say } = spoken();
    say({ kind: "words", text: "Tomorrow", final: false });
    dropped.discard();
    const { dictation: left, say: sayToo } = spoken();
    sayToo({ kind: "words", text: "Tomorrow", final: false });
    left.done();
    expect(left.leave()).toBe("Tomorrow");
    vi.advanceTimersByTime(FINAL_WAIT_MS * 2);
    for (const each of [asked, dropped, left])
      expect(each.view()).toEqual({ phase: "off", line: null });
  });
});

describe("a speech source that reports while it stops", () => {
  it.each(["finish", "cancel"] as const)(
    "#3471: a failure inside %s neither interrupts Done nor puts discarded words in the draft",
    (how) => {
      const endings: string[] = [];
      const inserted: string[] = [];
      const source: SpeechSource = {
        listen(report) {
          report({ kind: "ready" });
          report({ kind: "words", text: "Clear the cache", final: false });
          const stop = (way: string) => {
            endings.push(way);
            report({ kind: "failed", message: "The microphone disconnected." });
          };
          return { finish: () => stop("finish"), cancel: () => stop("cancel") };
        },
      };
      const dictation = createDictation(
        source,
        () => {},
        (words) => inserted.push(words),
      );
      dictation.start();
      if (how === "finish") dictation.done();
      else dictation.discard();
      expect(dictation.view()).toEqual({
        phase: "off",
        line: how === "finish" ? { kind: "unconfirmed" } : null,
      });
      vi.advanceTimersByTime(FINAL_WAIT_MS * 2);
      expect(inserted).toEqual(how === "finish" ? ["Clear the cache"] : []);
      expect(endings).toEqual([how]);
    },
  );
});

describe("leaving (another task or bot, the window hidden or closed)", () => {
  it("#3471: hands back the words heard so far at once and cancels; nothing later goes in", () => {
    const { source, dictation, hear, ends } = start(undefined, settledAfter(PIECES, 300));
    dictation.start();
    hear("Clear the cache");
    expect(dictation.leave()).toBe("Clear the cache");
    expect(source.cancels).toBe(1);
    expect(source.microphoneOn).toBe(false);
    expect(source.step()).toBe(false);
    expect(dictation.view()).toEqual({ phase: "off", line: null });
    expect(ends()).toBe(1);
  });

  it("#3471: several times in a row hands back the words once", () => {
    const { dictation, hear, ends } = start();
    dictation.start();
    hear("Clear the");
    expect([dictation.leave(), dictation.leave(), dictation.leave()]).toEqual([
      "Clear the",
      "",
      "",
    ]);
    expect(ends()).toBe(1);
  });

  it("#3471: while Done waits, hands back the words once; Done's insert and the settled words never come", () => {
    const { source, dictation, hear, inserted, ends } = start(undefined, settledAfter(PIECES, 300));
    dictation.start();
    hear("Clear the");
    dictation.done();
    expect(dictation.leave()).toBe("Clear the");
    expect(dictation.leave()).toBe("");
    // The settled words arrive, and the wait would have ended: neither inserts anything.
    expect(source.step()).toBe(true);
    vi.advanceTimersByTime(FINAL_WAIT_MS * 2);
    expect(inserted).toEqual([]);
    // Finished by Done; leaving made no second call.
    expect(source.finishes).toBe(1);
    expect(ends()).toBe(1);
  });

  it("#3471: before the system answers hands back nothing and cancels", () => {
    const { source, dictation, ends } = start();
    dictation.start();
    expect(dictation.leave()).toBe("");
    expect(source.cancels).toBe(1);
    expect(ends()).toBe(1);
  });
});

describe("Discard and Esc", () => {
  it("#3471: cancel and drop the words; nothing the source says later goes in", () => {
    const { source, dictation, hear, ends } = start(undefined, settledAfter(PIECES, 300));
    dictation.start();
    hear("Clear the");
    dictation.discard();
    expect(dictation.view()).toEqual({ phase: "off", line: null });
    expect(source.cancels).toBe(1);
    expect(source.step()).toBe(false);
    dictation.discard();
    expect(dictation.leave()).toBe("");
    expect(ends()).toBe(1);
  });
});

describe("a permission answered late", () => {
  it("#3471: after a cancel, a yes starts no recording, holds no microphone and shows no bar", () => {
    // A source whose system answers after the person already let go.
    let report: (event: SpeechEvent) => void = () => {};
    const ends = { finish: 0, cancel: 0 };
    const source: SpeechSource = {
      listen(to) {
        report = to;
        return { finish: () => void ends.finish++, cancel: () => void ends.cancel++ };
      },
    };
    const views: DictationView[] = [];
    const inserted: string[] = [];
    for (const out of ["discard", "leave", "done"] as const) {
      const dictation = createDictation(
        source,
        (view) => views.push(view),
        (words) => inserted.push(words),
      );
      dictation.start();
      dictation[out]();
      views.length = 0;
      report({ kind: "ready" });
      report({ kind: "words", text: "Late", final: true });
      report({ kind: "level", level: 1 });
      expect(dictation.view()).toEqual({ phase: "off", line: null });
      expect(views).toEqual([]);
    }
    expect(ends).toEqual({ finish: 0, cancel: 3 });
    expect(inserted).toEqual([]);
  });

  it("#3471: on the scripted source: pending, cancelled, then the yes was due: nothing listens", () => {
    const source = scriptedSpeech(dictationScript(PIECES));
    const dictation = createDictation(
      source,
      () => {},
      () => {},
    );
    dictation.start();
    vi.advanceTimersByTime(50);
    dictation.discard();
    vi.advanceTimersByTime(5_000);
    expect(source.microphoneOn).toBe(false);
    expect(source.listening).toBe(false);
    expect(dictation.view()).toEqual({ phase: "off", line: null });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("refusals and stops", () => {
  it.each(["microphone", "speech"] as const)(
    "#3471: a refused %s cancels once and leaves the line that says so",
    (what) => {
      const { source, dictation, ends } = start(refusedScript(what));
      dictation.start();
      source.step();
      expect(dictation.view()).toEqual({ phase: "off", line: { kind: "refused", what } });
      expect(source.cancels).toBe(1);
      dictation.discard();
      dictation.done();
      expect(dictation.leave()).toBe("");
      expect(ends()).toBe(1);
      // The next press asks again, and clears the line first.
      dictation.clearLine();
      expect(dictation.view()).toEqual({ phase: "off", line: null });
      dictation.start();
      expect(source.listens).toBe(2);
    },
  );

  it("#3471: a source that stops on its own puts the words heard in once, cancels once and says why", () => {
    const steps: SpeechStep[] = [
      ...dictationScript(["Clear the", "Clear the cache"], { quietMs: 0 }).filter(
        (step) => !(step.event.kind === "words" && step.event.final),
      ),
      { after: 0, event: { kind: "failed", message: "The microphone was disconnected." } },
      // What a source might still say after it stopped: it goes nowhere.
      { after: 0, event: { kind: "words", text: "Clear the cache now", final: true } },
    ];
    const { source, dictation, inserted, ends } = start(steps);
    dictation.start();
    while (source.step());
    expect(dictation.view()).toEqual({
      phase: "off",
      line: { kind: "failed", message: "The microphone was disconnected.", started: true },
    });
    expect(inserted).toEqual(["Clear the cache"]);
    expect(source.cancels).toBe(1);
    expect(dictation.leave()).toBe("");
    dictation.done();
    vi.advanceTimersByTime(FINAL_WAIT_MS * 2);
    expect(inserted).toEqual(["Clear the cache"]);
    expect(ends()).toBe(1);
  });

  it("#3471: a source that stops before any words puts nothing in and says why", () => {
    for (const [started, steps] of [
      // Listening, no words yet.
      [
        true,
        [
          { after: 0, event: { kind: "ready" } },
          { after: 0, event: { kind: "level", level: 0.4 } },
          { after: 0, event: { kind: "failed", message: "Gone." } },
        ],
      ],
      // Still starting.
      [false, [{ after: 0, event: { kind: "failed", message: "Gone." } }]],
    ] satisfies [boolean, SpeechStep[]][]) {
      const { source, dictation, inserted, ends } = start(steps);
      dictation.start();
      while (source.step());
      expect(dictation.view()).toEqual({
        phase: "off",
        line: { kind: "failed", message: "Gone.", started },
      });
      expect(inserted).toEqual([]);
      expect(ends()).toBe(1);
    }
  });

  it("#3471: a refusal reported while the source is still being asked is cancelled after, once", () => {
    const ends = { finish: 0, cancel: 0 };
    const source: SpeechSource = {
      listen(report) {
        report({ kind: "refused", what: "microphone" });
        return { finish: () => void ends.finish++, cancel: () => void ends.cancel++ };
      },
    };
    const dictation = createDictation(
      source,
      () => {},
      () => {},
    );
    dictation.start();
    expect(dictation.view()).toEqual({
      phase: "off",
      line: { kind: "refused", what: "microphone" },
    });
    expect(ends).toEqual({ finish: 0, cancel: 1 });
  });
});

describe("the scripted source on its own timers", () => {
  it("#3471: plays the script by the clock, settles after finish, and nothing after a cancel", () => {
    const source = scriptedSpeech(dictationScript(PIECES), {
      onFinish: settledAfter(PIECES, 300),
    });
    const heard: string[] = [];
    const listening = source.listen((event) => {
      if (event.kind === "words") heard.push(`${event.text}${event.final ? " (final)" : ""}`);
    });
    vi.advanceTimersByTime(120 + 700);
    expect(heard).toEqual(["Clear the"]);
    expect(source.microphoneOn).toBe(true);
    listening.finish();
    expect(source.microphoneOn).toBe(false);
    vi.advanceTimersByTime(299);
    expect(heard).toEqual(["Clear the"]);
    vi.advanceTimersByTime(1);
    expect(heard).toEqual(["Clear the", "Clear the cache (final)"]);
    expect(source.listening).toBe(false);
    expect(vi.getTimerCount()).toBe(0);

    const again = source.listen(() => heard.push("again"));
    again.cancel();
    vi.advanceTimersByTime(10_000);
    expect(heard).not.toContain("again");
    expect(source.listening).toBe(false);
    expect([source.listens, source.finishes, source.cancels]).toEqual([2, 1, 1]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("where the words go", () => {
  it("#3471: into an empty box", () => {
    expect(placeWords("", 0, 0, "Clear the cache.")).toEqual({
      text: "Clear the cache.",
      caret: 16,
    });
  });

  it("#3471: at the caret, with a space where they meet a word", () => {
    expect(placeWords("Please now", 6, 6, "clear the cache")).toEqual({
      text: "Please clear the cache now",
      caret: 22,
    });
  });

  it("#3471: after a space without another, and before punctuation without one", () => {
    expect(placeWords("Please .", 7, 7, "clear it")).toEqual({
      text: "Please clear it.",
      caret: 15,
    });
  });

  it("#3471: over a selection, which they replace", () => {
    expect(placeWords("Keep the old copy", 9, 12, "previous")).toEqual({
      text: "Keep the previous copy",
      caret: 17,
    });
  });

  // `[` and `]` stand around what is selected, `|` where the caret is.
  it.each([
    ["the cents", "It costs 12.[75] each", "95", "It costs 12.95 each"],
    ["the minutes", "Meet at 5:[30]", "45", "Meet at 5:45"],
    ["the hour", "Meet at [5]:30", "6", "Meet at 6:30"],
    ["the end of a code", "Order A-[12].", "38", "Order A-38."],
    ["the start of a code", "Order [A]-12.", "B", "Order B-12."],
    ["digits inside a number", "Room 1[2]3", "4", "Room 143"],
    ["the cents with their dot", "Pay 12[.75] now", ".95", "Pay 12.95 now"],
    ["thousands", "Pay 1,[250] now", "400", "Pay 1,400 now"],
    [
      "a word in parentheses",
      "Pots (blue) and ([grey]) lids",
      "green",
      "Pots (blue) and (green) lids",
    ],
    ["a quoted word", "Say “[grey]” here", "blue", "Say “blue” here"],
    ["a word between two others", "Keep the [old] copy", "previous", "Keep the previous copy"],
    ["a word with the space after it", "Keep the [old ]copy", "previous", "Keep the previous copy"],
    [
      "a word with the space before it",
      "Keep the[ old] copy",
      "previous",
      "Keep the previous copy",
    ],
    ["a number with the space before it", "Room[ 12] now", "38", "Room 38 now"],
    ["punctuation between two words", "Wait[,] please", "and", "Wait and please"],
    // A separator that was selected too still stands between the two parts, whether it was said or not.
    ["the cents with their dot, said without it", "Pay 12[.75] now", "50", "Pay 12.50 now"],
    ["the minutes with their colon", "Meet at 5[:30]", "45", "Meet at 5:45"],
    ["the minutes with their colon, said too", "Meet at 5[:30]", ":45", "Meet at 5:45"],
    ["the end of a range with its dash", "Rows 12[-14] now", "15", "Rows 12-15 now"],
    ["the end of a range with its dash, said too", "Rows 12[-14] now", "-15", "Rows 12-15 now"],
    ["the end of a range with a long dash", "Rows 12[–14] now", "15", "Rows 12–15 now"],
    ["the amount with its dot", "Pay [12.]75 now", "50", "Pay 50.75 now"],
    ["the amount with its dot, said too", "Pay [12.]75 now", "50.", "Pay 50.75 now"],
    ["the hour with its colon", "Meet at [5:]30", "6", "Meet at 6:30"],
    ["the start of a range with its dash", "Rows [12-]14", "11", "Rows 11-14"],
    ["the start of a code with its dash", "Order [A-]12", "B", "Order B-12"],
    ["thousands with both commas", "Pay 1[,250,]000 now", "400", "Pay 1,400,000 now"],
    ["the next number of a list", "Rows 12[, 14] now", "15", "Rows 12, 15 now"],
    ["the first number of a list", "Rows [12, ]14 now", "11", "Rows 11, 14 now"],
    ["the end of a price range", "Pay 12€[-14€] now", "15", "Pay 12€-15 now"],
    ["only the dot, with another separator", "Pay 12[.]75 now", ",", "Pay 12,75 now"],
    ["only the dot, with a number", "Pay 12[.]75 now", "50", "Pay 12.50.75 now"],
    ["the start of a range, said with a period", "Rows [12-]14 now", "11.", "Rows 11.-14 now"],
    ["only a minus sign", "Set it to [-]5 now", "7", "Set it to 7 5 now"],
    ["a sign that isn't a separator", "Take 12[%] now", "50", "Take 12 50 now"],
    ["the cents with a word", "Pay 12[.75] now", "euros", "Pay 12 euros now"],
    ["a whole number with its sign", "Set it to [-5] now", "7", "Set it to 7 now"],
    ["the cents of a price with no whole part", "Pay $[.75] now", "50", "Pay $.50 now"],
    ["a whole price after its sign", "Pay $[12.75] now", "50", "Pay $50 now"],
    ["punctuation after a price", "It costs 40€[,] month", "per", "It costs 40€ per month"],
    ["punctuation after C#", "Use C#[,] Java", "not", "Use C# not Java"],
    // A minus selected with its number goes with it. Only a dash between two parts stays.
    ["a negative number after an equals sign", "Set x=[-5] now", "7", "Set x=7 now"],
    ["a negative number in straight quotes", 'Set "[-5]" now', "7", 'Set "7" now'],
    ["a negative number in backticks", "Set `[-5]` now", "7", "Set `7` now"],
    ["a negative number after a comma", "Go to (3,[-5]) now", "7", "Go to (3,7) now"],
    ["a negative number with the comma before it", "Go to (3[,-5]) now", "7", "Go to (3,7) now"],
    ["a negative number with its comma and space", "Go to (3[, -5]) now", "7", "Go to (3, 7) now"],
    ["negative cents with the comma before them", "Go to (3[,-.5]) now", "7", "Go to (3,7) now"],
    ["a negative number with a real minus sign", "Set x=[−5] now", "7", "Set x=7 now"],
    ["a negative number, said with its sign", "Set x=[-5] now", "-7", "Set x=-7 now"],
    ["a negative number, said in words", "Set x=[-5] now", "minus seven", "Set x=minus seven now"],
    [
      "a negative number after another quoted one",
      'Use {"a":"[-5]"} now',
      "7",
      'Use {"a":"7"} now',
    ],
    ["a negative number in »these«", "Set »[-5]« now", "7", "Set »7« now"],
    ["a negative number in ”these”", "Set ”[-5]” now", "7", "Set ”7” now"],
    ["a negative number in ’these’", "Set x=’[-5]’ now", "7", "Set x=’7’ now"],
    ["a negative number in «these»", "Set «[-5]» now", "7", "Set «7» now"],
    ["a negative number in „these“", "Set „[-5]“ now", "7", "Set „7“ now"],
    ["a negative number in quotes right after text", "把温度设为“[-5]”", "7", "把温度设为“7”"],
    ["a negative number in ”these” right after text", "把温度设为”[-5]”", "7", "把温度设为”7”"],
    ["a negative number in »these« right after text", "把温度设为»[-5]«", "7", "把温度设为»7«"],
    ["a negative number after other quotes", "说“12”，设为“[-5]”", "7", "说“12”，设为“7”"],
    ["a negative number after an apostrophe", "Don’t set x=’[-5]’ now", "7", "Don’t set x=’7’ now"],
    ["a negative number in quotes after a letter", 'Set f"[-5]" now', "7", 'Set f"7" now'],
    ["a negative price after its sign", "Pay $[-5] now", "7", "Pay $7 now"],
    ["a negative name after an equals sign", "Set x2=[-y] now", "7", "Set x2=7 now"],
    ["only the minus after an equals sign", "Set x=[-]5 now", "7", "Set x=7 5 now"],
    ["cents after an equals sign", "Set x=[.75] now", "50", "Set x=.50 now"],
    ["the end of a range in percent", "Take 5%[-10%] now", "15", "Take 5%-15 now"],
    ["the end of a price range with spaces", "Pay 12 €[-14 €] now", "15", "Pay 12 €-15 now"],
    ["the end of a range in inches", 'Cut 12"[-14"] now', "15", 'Cut 12"-15 now'],
    ["the end of a range of days", "Book 11.[-14] now", "15", "Book 11.-15 now"],
    ["the end of a range of days with its period", "Book 11[.-14] now", "15", "Book 11.-15 now"],
    ["what follows a parenthesis", "Use (a)[-5] now", "7", "Use (a)-7 now"],
    ["what follows a quoted word", 'Use "yes"[-5] now', "7", 'Use "yes"-7 now'],
    ["the end of a range after “these”", "Rows “12”[-14] now", "15", "Rows “12”-15 now"],
    ["the end of a range after ”these”", "Rows ”12”[-14] now", "15", "Rows ”12”-15 now"],
    ["the end of a range after «these»", "Rows «12»[-14] now", "15", "Rows «12»-15 now"],
    ["the end of a range after »these«", "Rows »12«[-14] now", "15", "Rows »12«-15 now"],
    ["the end of a range after „these“", "Rows „12“[-14] now", "15", "Rows „12“-15 now"],
    ["the end of a range after « these »", "Rows « 12 »[-14] now", "15", "Rows « 12 »-15 now"],
    ["the end of a range after quotes in text", "第“12”[-14]行", "15", "第“12”-15行"],
    ["the end of a range in inches with ”", "Cut 12”[-14”] now", "15", "Cut 12”-15 now"],
    [
      "the end of a range after quotes with an apostrophe",
      "It’s ’12’[-14] now",
      "15",
      "It’s ’12’-15 now",
    ],
    ["the end of a code after C#", "Use C#[-5] now", "7", "Use C#-7 now"],
  ])("#6739: over %s, with the spaces there were", (_, marked, words, expected) => {
    const [start, end] = [marked.indexOf("["), marked.indexOf("]") - 1];
    const placed = placeWords(marked.replace(/[[\]]/g, ""), start, end, words);
    expect(placed.text).toBe(expected);
    expect(placed.text.slice(0, placed.caret)).toMatch(new RegExp(`${words}$`));
  });

  it.each([
    ["cents after the dot", "It costs 12.|", "95", "It costs 12.95"],
    ["minutes after the colon", "Meet at 5:|", "45", "Meet at 5:45"],
    ["the rest of a code", "Order A-|", "38", "Order A-38"],
    ["a digit inside a number", "Room 1|3", "2", "Room 123"],
    ["an hour before the colon", "Meet at |:30", "5", "Meet at 5:30"],
    ["the middle of a code", "Order A-|-7", "38", "Order A-38-7"],
    ["a price after its sign", "Pay $|", "40", "Pay $40"],
    ["a word in empty parentheses", "Pots (|)", "blue", "Pots (blue)"],
    // Not inside one: the words are their own.
    ["a number after a number", "Rows 12|", "95", "Rows 12 95"],
    ["what a number counts", "Put 7|", "jars", "Put 7 jars"],
    ["a number after a label", "Total:|", "95", "Total: 95"],
    ["a sentence after one that ends in a number", "Put 12.|", "Then wait", "Put 12. Then wait"],
    ["a word before a number", "Put |12", "about", "Put about 12"],
    ["a word after a price", "It costs 40€|", "per month", "It costs 40€ per month"],
    ["a word after C#", "Use C#|", "not Java", "Use C# not Java"],
    ["a number after a price", "It costs 40€|", "50", "It costs 40€ 50"],
    ["a price after a sign with letters", "Pay US$|", "40", "Pay US$40"],
    ["a word in empty quotes right after text", "他说“|”", "你好", "他说“你好”"],
    ["a word after „these“", "Say „blau“|", "now", "Say „blau“ now"],
    ["a word after a trailing apostrophe", "The boys’|", "room", "The boys’ room"],
    ["a number after its hash", "Order #|", "38", "Order #38"],
  ])("#6739: at the caret, %s", (_, marked, words, expected) => {
    const at = marked.indexOf("|");
    expect(placeWords(marked.replace("|", ""), at, at, words)).toEqual({
      text: expected,
      caret: expected.indexOf(words) + words.length,
    });
  });

  it.each([
    ["a question mark", "Do you have milk|", "?", "Do you have milk?"],
    ["a comma and more", "Milk|", ", eggs and bread.", "Milk, eggs and bread."],
    ["a full stop before a word", "Send it|then rest", ".", "Send it. then rest"],
    ["Chinese after Chinese", "请给花园|", "浇水。", "请给花园浇水。"],
    ["Chinese after its full stop", "你好。|", "请浇水。", "你好。请浇水。"],
    ["Chinese inside Chinese", "请给|浇水", "花园", "请给花园浇水"],
    ["Japanese after Japanese", "今日は|", "暑いです。", "今日は暑いです。"],
    ["a long vowel's sign before Japanese", "コーヒー|", "をください", "コーヒーをください"],
    ["Thai after Thai", "สวัสดี|", "ครับ", "สวัสดีครับ"],
    // Each of these keeps its space.
    ["cents", "It costs|", ".95", "It costs .95"],
    ["a file's name", "Open|", ".env", "Open .env"],
    ["a face", "Thanks|", ":)", "Thanks :)"],
    ["an English word after Chinese", "请用|", "Safari", "请用 Safari"],
    ["Korean", "안녕|", "하세요", "안녕 하세요"],
  ])(
    "#8556: dictated at the caret, a space comes only where one is written: %s",
    (_, marked, words, expected) => {
      const at = marked.indexOf("|");
      expect(placeWords(marked.replace("|", ""), at, at, words).text).toBe(expected);
    },
  );

  // A quote that opens, one that closes, an inch and an apostrophe can be the same sign. `[` and `]`
  // stand around what is selected, `|` where the caret is.
  it.each([
    // An inch: what follows goes on from it.
    ["an inch “, a range", "Ein 27“[-32“] Monitor", "34", "Ein 27“-34 Monitor"],
    ["an inch “, a word", "Ein 27“|", "Monitor", "Ein 27“ Monitor"],
    ["an inch “ in „these“", "„Ein 27“[-32“] Monitor“", "34", "„Ein 27“-34 Monitor“"],
    ["an inch ”, a range", "A 27”[-32”] screen", "34", "A 27”-34 screen"],
    ['an inch ", a range', 'A 27"[-32"] screen', "34", 'A 27"-34 screen'],
    ["a foot ', a range", "A 5'[-6'] wall", "7", "A 5'-7 wall"],
    // One that closes, with the one that opened it out of sight.
    ["a closing “ alone, a word", "blau“|", "Monitor", "blau“ Monitor"],
    ["a closing “ alone, a range", "Zeile 12b“[-14] jetzt", "15", "Zeile 12b“-15 jetzt"],
    ["a closing “ before other quotes", "blau“| und „rot“", "Monitor", "blau“ Monitor und „rot“"],
    ['a closing " before other quotes', 'yes"[-5] and "no"', "7", 'yes"-7 and "no"'],
    // One that opens, right after a letter or a digit.
    ["an opening “ after a digit", "第3“[-5]”", "7", "第3“7”"],
    ["an opening “ after a digit, empty", "第3“|”", "你好", "第3“你好”"],
    ["an opening “ after a letter", "Set x“[-5]” now", "7", "Set x“7” now"],
    ["an opening ‘ after a digit", "第3‘[-5]’", "7", "第3‘7’"],
    ["an opening « after a letter", "Set x«[-5]» now", "7", "Set x«7» now"],
    ["an opening “ after text, not closed", "他说“|", "你好", "他说“你好"],
    ["an opening ' after a letter", "Set f'[-5]' now", "7", "Set f'7' now"],
    // An apostrophe opens nothing.
    ["a possessive and a comma", "For the users', set x='[-5]'", "7", "For the users', set x='7'"],
    [
      "a possessive ’ and a comma",
      "For the users’, set x=’[-5]’",
      "7",
      "For the users’, set x=’7’",
    ],
    ["a possessive and a semicolon", "The users'; x='[-5]'", "7", "The users'; x='7'"],
    ["a possessive in parentheses", "(the users') x='[-5]'", "7", "(the users') x='7'"],
    [
      "a possessive and a full stop",
      "It is the users'. Set '[-5]'",
      "7",
      "It is the users'. Set '7'",
    ],
    ["a possessive before a range", "The users' '12'[-14] now", "15", "The users' '12'-15 now"],
    ["a year without its century", "In the '90s, x='[-5]'", "7", "In the '90s, x='7'"],
    ["an apostrophe the caret is after", "Don’|t", "7", "Don’ 7 t"],
  ])("#6739: %s", (_, marked, words, expected) => {
    const start = marked.search(/[[|]/);
    const end = marked.includes("[") ? marked.indexOf("]") - 1 : start;
    expect(placeWords(marked.replace(/[[\]|]/g, ""), start, end, words).text).toBe(expected);
  });

  it("#3471: nowhere when there are none", () => {
    expect(placeWords("Draft", 2, 2, "")).toEqual({ text: "Draft", caret: 2 });
  });

  it("#3471: at the end when the caret is past it", () => {
    expect(placeWords("Draft", 99, 99, "more")).toEqual({ text: "Draft more", caret: 10 });
  });
});

describe("the elapsed time", () => {
  it("#3471: is minutes and seconds", () => {
    expect(elapsed(0)).toBe("0:00");
    expect(elapsed(2_400)).toBe("0:02");
    expect(elapsed(61_000)).toBe("1:01");
    expect(elapsed(-5)).toBe("0:00");
  });
});

describe("the line after a dictation that couldn't go on", () => {
  it("#3636: one that never started says it couldn't start; one that was listening says it stopped", () => {
    expect(DICTATION_WORDS.failed("There’s no microphone.", false)).toBe(
      "Dictation couldn’t start. There’s no microphone.",
    );
    expect(DICTATION_WORDS.failed("Nothing was heard.", true)).toBe(
      "Dictation stopped. Nothing was heard.",
    );
  });
});

describe("with a speech service of the person's own", () => {
  const WORDS: SpeechStep[] = [
    { after: 0, event: { kind: "sending" } },
    { after: 0, event: { kind: "words", text: "Clear the cache.", final: true } },
  ];
  const REFUSED: SpeechStep[] = [
    { after: 0, event: { kind: "sending" } },
    {
      after: 0,
      event: {
        kind: "failed",
        message: "OpenAI refused the key.",
        kept: true,
        key: true,
      },
    },
  ];
  function record(
    after: readonly SpeechStep[],
    more: readonly SpeechStep[] = [],
    reportsFinish = false,
  ) {
    const source = scriptedSpeech([{ after: 0, event: { kind: "ready" } }, ...more], {
      stepped: true,
      onFinish: () => after,
      onAgain: () => WORDS,
    });
    if (reportsFinish) {
      const listen = source.listen;
      source.listen = (report) => ({ ...listen(report), reportsFinish: true });
    }
    source.services = {
      now: () => ({ dictation: "openai", offered: ["openai"], keys: ["openai"] }),
    } as unknown as NonNullable<SpeechSource["services"]>;
    let clock = 1_000;
    const inserted: string[] = [];
    const dictation = createDictation(
      source,
      () => {},
      (words) => inserted.push(words),
      { now: () => clock },
    );
    dictation.start();
    return { source, dictation, inserted, advance: (ms: number) => (clock += ms) };
  }

  it("#6486: a host that reports completion still gets the full service wait", () => {
    const { source, dictation, inserted } = record(WORDS, [], true);
    source.step();
    dictation.done();
    vi.advanceTimersByTime(5_000);
    source.step();
    vi.advanceTimersByTime(5_000);
    expect(dictation.view()).toMatchObject({ phase: "finishing", service: "openai" });
    source.step();
    expect(inserted).toEqual(["Clear the cache."]);
    expect([source.finishes, source.cancels]).toEqual([1, 0]);
  });

  it("#4658: the bar knows from the press where the recording goes, and Done waits as long as it takes", () => {
    const { source, dictation, inserted } = record(WORDS);
    expect(dictation.view()).toMatchObject({ phase: "starting", service: "openai" });
    source.step();
    dictation.done();
    source.step();
    vi.advanceTimersByTime(FINAL_WAIT_MS * 100);
    expect(dictation.view()).toMatchObject({ phase: "finishing", service: "openai" });
    source.step();
    expect(inserted).toEqual(["Clear the cache."]);
    expect(dictation.view()).toEqual({ phase: "off", line: null });
  });

  it("#8542: a missing key before recording points to the service that tried to listen", () => {
    const source = scriptedSpeech(
      [{ after: 0, event: { kind: "failed", message: "Add your ElevenLabs API key.", key: true } }],
      { stepped: true },
    );
    source.services = {
      now: () => ({ dictation: "elevenlabs", offered: ["elevenlabs"], keys: [] }),
    } as unknown as NonNullable<SpeechSource["services"]>;
    const dictation = createDictation(
      source,
      () => {},
      () => {},
    );
    dictation.start();
    source.step();
    expect(dictation.view()).toMatchObject({
      phase: "off",
      line: { kind: "failed", started: false, key: "elevenlabs" },
    });
    expect(dictation.hasRecording()).toBe(false);
  });

  it("#4658: words that don't come leave a line, and Try again brings them, once", () => {
    const { source, dictation, inserted, advance } = record(REFUSED);
    source.step();
    advance(4_000);
    dictation.done();
    source.step();
    advance(9_000);
    source.step();
    expect(inserted).toEqual([]);
    const line = {
      kind: "failed",
      message: "OpenAI refused the key.",
      started: true,
      language: undefined,
      key: "openai",
      kept: { service: "openai", ms: 4_000, sent: true },
    };
    expect(dictation.view()).toEqual({ phase: "off", line: null, kept: line });
    dictation.again();
    expect(dictation.view()).toMatchObject({ phase: "finishing", service: "openai" });
    source.step();
    source.step();
    expect(inserted).toEqual(["Clear the cache."]);
    dictation.again();
    expect(source.kept.agains).toBe(1);
  });

  it("#4658: leaving, while it records or while its words are on their way, keeps the recording for that draft", () => {
    for (const [sent, ways] of [
      [false, () => {}],
      [true, (dictation: ReturnType<typeof createDictation>) => dictation.done()],
    ] as const) {
      const { source, dictation, inserted, advance } = record(WORDS);
      source.step();
      advance(2_000);
      ways(dictation);
      expect(dictation.leave()).toBe("");
      expect(source.kept.keeps).toBe(1);
      expect(source.cancels).toBe(0);
      expect(source.step()).toBe(false);
      const left = dictation.view();
      expect(left).toMatchObject({
        kept: { message: RECORDING_KEPT, kept: { service: "openai", sent } },
      });
      // Another composer of the same draft shows it again.
      const other = record([]);
      other.dictation.discard();
      if (left.phase === "off" && left.kept) other.dictation.restore(left.kept);
      expect(other.dictation.view()).toEqual(left);
      expect(inserted).toEqual([]);
    }
  });

  it("#4658: before the microphone is on, leaving keeps nothing", () => {
    const { source, dictation } = record(WORDS);
    expect(dictation.leave()).toBe("");
    expect([source.cancels, source.kept.keeps]).toEqual([1, 0]);
    expect(dictation.view()).toEqual({ phase: "off", line: null });
  });

  it("#4658: Discard counts also after Done, and on the line it lets the recording go", () => {
    const late = record(WORDS);
    late.source.step();
    late.dictation.done();
    late.source.step();
    late.dictation.discard();
    expect(late.source.cancels).toBe(1);
    expect(late.source.step()).toBe(false);
    const line = record(REFUSED);
    line.source.step();
    line.dictation.done();
    line.source.step();
    line.source.step();
    line.dictation.clearLine();
    line.dictation.start();
    expect(line.source.kept.drops).toBe(0);
    expect(line.source.listens).toBe(1);
    expect(line.dictation.view()).toMatchObject({ kept: { kept: { service: "openai" } } });
    line.dictation.drop();
    expect(line.source.kept.drops).toBe(1);
    expect(line.dictation.view()).toEqual({ phase: "off", line: null });
    expect([late.inserted, line.inserted]).toEqual([[], []]);
  });

  it("#4658: a dictation on the device beside a waiting recording leaves it there, however it ends", () => {
    for (const how of ["done", "discard", "leave"] as const) {
      const { source, dictation } = record(REFUSED);
      source.step();
      dictation.done();
      source.step();
      source.step();
      const before = dictation.view();
      source.services = {
        now: () => ({ dictation: "device", offered: ["openai"], keys: ["openai"] }),
      } as unknown as NonNullable<SpeechSource["services"]>;
      dictation.start();
      expect(source.listens, how).toBe(2);
      dictation[how]();
      expect(dictation.view(), how).toEqual(before);
      expect(source.kept.drops, how).toBe(0);
    }
  });

  it("#4658: a recording as long as it can be is sent without a press of Done, and says so", () => {
    const { source, dictation, inserted } = record(
      [],
      [{ after: 0, event: { kind: "limit" } }, ...WORDS],
    );
    source.step();
    source.step();
    expect(dictation.view()).toMatchObject({ phase: "finishing", full: true });
    source.step();
    source.step();
    expect(inserted).toEqual(["Clear the cache."]);
    expect(source.finishes).toBe(0);
  });
});
