// The composer's Dictate, as a state: start, the words in pieces, Done, Discard, Esc, a refusal
// and a source that stops on its own. In every way out the microphone is let go exactly once.
import {
  dictationScript,
  failedScript,
  refusedScript,
  scriptedSpeech,
  type SpeechEvent,
  type SpeechSource,
} from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDictation,
  elapsed,
  LEVEL_BARS,
  placeWords,
  type DictationView,
} from "../src/dictation.ts";

const PIECES = ["Clear the", "Clear the cache", "Clear the cache for a week."];

function start(steps = dictationScript(PIECES)) {
  const source = scriptedSpeech(steps, { stepped: true });
  const views: DictationView[] = [];
  let clock = 1_000;
  const dictation = createDictation(
    source,
    (view) => views.push(view),
    () => clock,
  );
  return {
    source,
    dictation,
    views,
    advance: (ms: number) => (clock += ms),
    /** Report steps until `until` says stop, or the script ends. */
    stepUntil(until: (view: DictationView) => boolean) {
      while (!until(dictation.view()) && source.step());
    },
  };
}

describe("a dictation", () => {
  it("starts on the press, and is listening once the system says yes", () => {
    const { source, dictation, advance } = start();
    expect(dictation.view()).toEqual({ phase: "off", line: null });
    dictation.start();
    expect(source.listens).toBe(1);
    expect(dictation.view()).toMatchObject({ phase: "starting", words: "", since: null });
    advance(120);
    source.step();
    expect(dictation.view()).toMatchObject({ phase: "listening", words: "", since: 1_120 });
  });

  it("asks once: a second press while it listens changes nothing", () => {
    const { source, dictation } = start();
    dictation.start();
    dictation.start();
    expect(source.listens).toBe(1);
  });

  it("takes the words in pieces, each replacing the last, and the latest levels", () => {
    const { dictation, stepUntil } = start();
    dictation.start();
    stepUntil((view) => view.phase === "listening" && view.words === "Clear the");
    expect(dictation.view()).toMatchObject({ words: "Clear the" });
    stepUntil((view) => view.phase === "listening" && view.words === "Clear the cache");
    const view = dictation.view();
    if (view.phase === "off") throw new Error("still listening");
    expect(view.levels.length).toBeGreaterThan(0);
    expect(view.levels.length).toBeLessThanOrEqual(LEVEL_BARS);
    expect(view.levels.every((level) => level >= 0 && level <= 1)).toBe(true);
  });

  it("keeps only the latest levels the bar draws, each between 0 and 1", () => {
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

  it("Done hands back the words heard so far, trimmed, and lets go once", () => {
    const { source, dictation, stepUntil } = start();
    dictation.start();
    stepUntil((view) => view.phase === "listening" && view.words === "Clear the cache");
    expect(dictation.done()).toBe("Clear the cache");
    expect(dictation.view()).toEqual({ phase: "off", line: null });
    expect(source.releases).toBe(1);
    expect(source.listening).toBe(false);
    // Nothing more is reported, and a second Done finds nothing.
    expect(source.step()).toBe(false);
    expect(dictation.done()).toBe("");
    expect(source.releases).toBe(1);
  });

  it("Done before any words hands back nothing and still lets go", () => {
    const { source, dictation } = start();
    dictation.start();
    expect(dictation.done()).toBe("");
    expect(source.releases).toBe(1);
  });

  it("Discard (and Esc, which is Discard) drops the words and lets go once", () => {
    const { source, dictation, stepUntil } = start();
    dictation.start();
    stepUntil((view) => view.phase === "listening" && view.words === "Clear the");
    dictation.discard();
    expect(dictation.view()).toEqual({ phase: "off", line: null });
    expect(source.releases).toBe(1);
    dictation.discard();
    expect(source.releases).toBe(1);
  });

  it("the composer leaving while it starts lets go once, and the late yes is ignored", () => {
    const { source, dictation } = start();
    dictation.start();
    dictation.discard();
    expect(source.releases).toBe(1);
    expect(source.step()).toBe(false);
    expect(dictation.view()).toEqual({ phase: "off", line: null });
  });

  it.each(["microphone", "speech"] as const)(
    "a refused %s lets go once and leaves the line that says so",
    (what) => {
      const { source, dictation } = start(refusedScript(what));
      dictation.start();
      source.step();
      expect(dictation.view()).toEqual({ phase: "off", line: { kind: "refused", what } });
      expect(source.releases).toBe(1);
      // Discard and Done after it let go of nothing more.
      dictation.discard();
      expect(dictation.done()).toBe("");
      expect(source.releases).toBe(1);
      // The next press asks again, and clears the line first.
      dictation.clearLine();
      expect(dictation.view()).toEqual({ phase: "off", line: null });
      dictation.start();
      expect(source.listens).toBe(2);
    },
  );

  it("a source that stops on its own lets go once and says why; its words are dropped", () => {
    const steps = failedScript(["Clear the"], "The microphone was disconnected.");
    const { source, dictation } = start(steps);
    dictation.start();
    while (source.step());
    expect(dictation.view()).toEqual({
      phase: "off",
      line: { kind: "failed", message: "The microphone was disconnected." },
    });
    expect(source.releases).toBe(1);
  });

  it("a refusal reported while the source is still being asked is let go after, once", () => {
    let releases = 0;
    const source: SpeechSource = {
      listen(report) {
        report({ kind: "refused", what: "microphone" });
        return { release: () => void (releases += 1) };
      },
    };
    const dictation = createDictation(source, () => {});
    dictation.start();
    expect(dictation.view()).toEqual({
      phase: "off",
      line: { kind: "refused", what: "microphone" },
    });
    expect(releases).toBe(1);
  });
});

describe("the scripted source on its own timers", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("plays the script by the clock, and nothing after a release", () => {
    const source = scriptedSpeech(dictationScript(PIECES));
    const heard: string[] = [];
    const listening = source.listen((event) => {
      if (event.kind === "words") heard.push(`${event.text}${event.final ? " (final)" : ""}`);
    });
    vi.advanceTimersByTime(120 + 700);
    expect(heard).toEqual(["Clear the"]);
    vi.advanceTimersByTime(1_400);
    expect(heard).toEqual(["Clear the", "Clear the cache", "Clear the cache for a week."]);
    vi.advanceTimersByTime(60);
    expect(heard.at(-1)).toBe("Clear the cache for a week. (final)");
    listening.release();
    vi.advanceTimersByTime(10_000);
    expect(source.listening).toBe(false);
    expect(source.releases).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("where the words go", () => {
  it("into an empty box", () => {
    expect(placeWords("", 0, 0, "Clear the cache.")).toEqual({
      text: "Clear the cache.",
      caret: 16,
    });
  });

  it("at the caret, with a space where they meet a word", () => {
    expect(placeWords("Please now", 6, 6, "clear the cache")).toEqual({
      text: "Please clear the cache now",
      caret: 22,
    });
  });

  it("after a space without another, and before punctuation without one", () => {
    expect(placeWords("Please .", 7, 7, "clear it")).toEqual({
      text: "Please clear it.",
      caret: 15,
    });
  });

  it("over a selection, which they replace", () => {
    expect(placeWords("Keep the old copy", 9, 12, "previous")).toEqual({
      text: "Keep the previous copy",
      caret: 17,
    });
  });

  it("nowhere when there are none", () => {
    expect(placeWords("Draft", 2, 2, "")).toEqual({ text: "Draft", caret: 2 });
  });

  it("at the end when the caret is past it", () => {
    expect(placeWords("Draft", 99, 99, "more")).toEqual({ text: "Draft more", caret: 10 });
  });
});

describe("the elapsed time", () => {
  it("is minutes and seconds", () => {
    expect(elapsed(0)).toBe("0:00");
    expect(elapsed(2_400)).toBe("0:02");
    expect(elapsed(61_000)).toBe("1:01");
    expect(elapsed(-5)).toBe("0:00");
  });
});
