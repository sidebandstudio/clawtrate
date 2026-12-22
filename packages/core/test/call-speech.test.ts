import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  SAY_PAUSE_MS,
  SAY_WORD_MS,
  SCRIPTED_LEVEL_MS,
  scriptedCallSpeech,
  scriptedVoice,
  type SpeechEvent,
  type VoiceEvent,
} from "../src/index.ts";

const settings = { voice: null, pace: 1 };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("#3524: spoken and stop count the two leading spaces in the original reply", () => {
  const voice = scriptedVoice();
  const events: VoiceEvent[] = [];
  const reading = voice.speak("  One two", settings, (event) => events.push(event));
  vi.advanceTimersByTime(360);
  expect(events.filter((event) => event.kind === "spoken")).toEqual([{ kind: "spoken", upTo: 5 }]);
  expect(reading.stop()).toBe(5);
});

it("#3524: a stop at an emoji counts both UTF-16 units and never splits the pair", () => {
  const voice = scriptedVoice();
  const positions: number[] = [];
  const reading = voice.speak("Hi 🙂 again", settings, (event) => {
    if (event.kind === "spoken") positions.push(event.upTo);
  });
  vi.advanceTimersByTime(300);
  expect(positions).toEqual([2]);
  vi.advanceTimersByTime(60);
  expect(positions).toEqual([2, 5]);
  expect(reading.stop()).toBe(5);
});

it.each(["", "   "])("#3524: speak completes %j in place and keeps its full length", (text) => {
  const voice = scriptedVoice();
  const events: VoiceEvent[] = [];
  const reading = voice.speak(text, settings, (event) => events.push(event));
  expect(events).toEqual([{ kind: "spoken", upTo: text.length }, { kind: "done" }]);
  expect(reading.stop()).toBe(text.length);
  expect(voice.speaking).toBe(false);
  expect(voice.stops).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it("#3524: a failed voice reports inside speak and leaves nothing playing", () => {
  const voice = scriptedVoice({ fail: "Voice unavailable." });
  const events: VoiceEvent[] = [];
  const reading = voice.speak("Hello", settings, (event) => events.push(event));
  expect(events).toEqual([{ kind: "failed", message: "Voice unavailable." }]);
  expect(reading.stop()).toBe(0);
  expect(voice.speaking).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("#3524: stop reports silence once, even when its callback stops again and starts a reply", () => {
  const voice = scriptedVoice();
  const events: VoiceEvent[] = [];
  const next: VoiceEvent[] = [];
  const reading = voice.speak("One two", settings, (event) => {
    events.push(event);
    if (event.kind === "level" && event.level === 0) {
      expect(voice.speaking).toBe(false);
      expect(reading.stop()).toBe(3);
      voice.speak("New", settings, (event) => next.push(event));
    }
  });
  vi.advanceTimersByTime(240);
  expect(reading.stop()).toBe(3);
  expect(events.at(-1)).toEqual({ kind: "level", level: 0 });
  const stopped = [...events];
  expect(reading.stop()).toBe(3);
  vi.runAllTimers();
  expect(events).toEqual(stopped);
  expect(voice.stops).toBe(1);
  expect(voice.spoken).toEqual(["One two", "New"]);
  expect(next.at(-1)).toEqual({ kind: "done" });
});

it("#3524: stopping inside the last spoken report suppresses done", () => {
  const voice = scriptedVoice();
  const events: VoiceEvent[] = [];
  const reading = voice.speak("Yes", settings, (event) => {
    events.push(event);
    if (event.kind === "spoken") expect(reading.stop()).toBe(3);
  });
  vi.runAllTimers();
  expect(events).toContainEqual({ kind: "spoken", upTo: 3 });
  expect(events).not.toContainEqual({ kind: "done" });
  expect(voice.speaking).toBe(false);
});

it("#3524: the page clock and pace determine when the last word is heard", () => {
  const voice = scriptedVoice();
  const events: VoiceEvent[] = [];
  const reading = voice.speak("One two three!!", { voice: "Test", pace: 0.5 }, (event) =>
    events.push(event),
  );
  vi.advanceTimersByTime(1_980);
  expect(voice.speaking).toBe(true);
  vi.advanceTimersByTime(SCRIPTED_LEVEL_MS);
  expect(events.slice(-2)).toEqual([{ kind: "spoken", upTo: 15 }, { kind: "done" }]);
  expect(reading.stop()).toBe(15);
  expect(voice.stops).toBe(0);
});

it("#3524: a refusal can arrive inside listen without opening the microphone", () => {
  const speech = scriptedCallSpeech({ refuse: "speech", readyAfterMs: 0 });
  const events: SpeechEvent[] = [];
  const listening = speech.listen((event) => events.push(event));
  expect(events).toEqual([{ kind: "refused", what: "speech" }]);
  expect(speech.say("Hello")).toBe(false);
  listening.cancel();
  expect(vi.getTimerCount()).toBe(0);
});

it("#3524: ready and settled words can arrive inside listen and each pause ends one utterance", () => {
  const speech = scriptedCallSpeech({ readyAfterMs: 0, firstWords: "Hello" });
  const events: SpeechEvent[] = [];
  const listening = speech.listen((event) => {
    if (event.kind !== "level") events.push(event);
  });
  expect(events).toEqual([{ kind: "ready" }, { kind: "words", text: "Hello", final: true }]);
  expect(speech.say("What time")).toBe(true);
  vi.advanceTimersByTime(2 * SAY_WORD_MS + SAY_PAUSE_MS - 1);
  expect(events.slice(2)).toEqual([
    { kind: "words", text: "What", final: false },
    { kind: "words", text: "What time", final: false },
  ]);
  vi.advanceTimersByTime(1);
  expect(events.at(-1)).toEqual({ kind: "words", text: "What time", final: true });
  expect(speech.microphoneOn).toBe(true);
  expect(speech.listens).toBe(1);
  listening.finish();
  expect(speech.finishes).toBe(1);
  expect(speech.microphoneOn).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([120, SAY_PAUSE_MS - 1])(
  "#3524: speaking again after %i ms of quiet continues the same utterance",
  (quiet) => {
    const speech = scriptedCallSpeech({ readyAfterMs: 0 });
    const events: SpeechEvent[] = [];
    const listening = speech.listen((event) => {
      if (event.kind === "words") events.push(event);
    });
    speech.say("What");
    vi.advanceTimersByTime(SAY_WORD_MS + quiet);
    speech.say("time");
    vi.advanceTimersByTime(SAY_WORD_MS - 1);
    expect(events).toEqual([{ kind: "words", text: "What", final: false }]);
    vi.advanceTimersByTime(1);
    expect(events.at(-1)).toEqual({ kind: "words", text: "What time", final: false });
    vi.advanceTimersByTime(SAY_PAUSE_MS - 1);
    expect(events).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(events.slice(2)).toEqual([{ kind: "words", text: "What time", final: true }]);
    speech.say("Thanks");
    vi.advanceTimersByTime(SAY_WORD_MS + SAY_PAUSE_MS);
    expect(events.slice(3)).toEqual([
      { kind: "words", text: "Thanks", final: false },
      { kind: "words", text: "Thanks", final: true },
    ]);
    listening.finish();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("#3524: more speech during a partial keeps every pending word in order", () => {
  const speech = scriptedCallSpeech({ readyAfterMs: 0 });
  const events: SpeechEvent[] = [];
  const listening = speech.listen((event) => {
    if (event.kind !== "words") return;
    events.push(event);
    if (event.text === "What" && !event.final) speech.say("is it");
  });
  speech.say("What time");
  vi.advanceTimersByTime(4 * SAY_WORD_MS + SAY_PAUSE_MS);
  expect(events).toEqual([
    { kind: "words", text: "What", final: false },
    { kind: "words", text: "What time", final: false },
    { kind: "words", text: "What time is", final: false },
    { kind: "words", text: "What time is it", final: false },
    { kind: "words", text: "What time is it", final: true },
  ]);
  listening.cancel();
  expect(vi.getTimerCount()).toBe(0);
});

it("#3524: cancel can report before it returns and drops every pending word and failure", () => {
  const onCancel: SpeechEvent[] = [
    { kind: "words", text: "Late", final: true },
    { kind: "failed", message: "Stopped." },
  ];
  const speech = scriptedCallSpeech({ onCancel, failAfter: { ms: 500, message: "Gone." } });
  const events: SpeechEvent[] = [];
  const listening = speech.listen((event) => events.push(event));
  expect(speech.say("Too soon")).toBe(false);
  vi.advanceTimersByTime(120);
  expect(speech.say("One two")).toBe(true);
  listening.cancel();
  expect(events).toEqual([{ kind: "ready" }, ...onCancel]);
  expect(speech.microphoneOn).toBe(false);
  expect(speech.cancels).toBe(1);
  vi.advanceTimersByTime(2000);
  expect(events).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("#3524: cancelling inside ready leaves no room or failure timers behind", () => {
  const speech = scriptedCallSpeech({ failAfter: { ms: 500, message: "Gone." } });
  const listening = speech.listen((event) => {
    if (event.kind === "ready") listening.cancel();
  });
  vi.advanceTimersByTime(120);
  expect(speech.microphoneOn).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("#3524: a listener that fails releases its timers before the next listen", () => {
  const speech = scriptedCallSpeech({ failAfter: { ms: 300, message: "Gone." } });
  const events: SpeechEvent[] = [];
  const first = speech.listen((event) => {
    events.push(event);
    if (event.kind === "failed") {
      expect(speech.microphoneOn).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    }
  });
  vi.advanceTimersByTime(120);
  speech.say("Still talking");
  vi.advanceTimersByTime(300);
  expect(events.at(-1)).toEqual({ kind: "failed", message: "Gone." });
  const second = speech.listen(() => {});
  first.cancel();
  vi.advanceTimersByTime(120);
  expect(speech.microphoneOn).toBe(true);
  second.cancel();
  expect(vi.getTimerCount()).toBe(0);
});

it("#3665: a pause drops the phrase being heard and everything after it until the listening goes on", () => {
  const speech = scriptedCallSpeech({ readyAfterMs: 0 });
  const events: SpeechEvent[] = [];
  const listening = speech.listen((event) => events.push(event));
  speech.say("What time");
  vi.advanceTimersByTime(SAY_WORD_MS);
  events.length = 0;
  let paused = 0;
  listening.pause(() => paused++);
  expect(paused).toBe(1);
  expect(speech).toMatchObject({ microphoneOn: true, hearing: false });
  expect(speech.say("Nothing")).toBe(false);
  vi.advanceTimersByTime(5_000);
  expect(events).toEqual([]);
  listening.resume();
  expect(speech.hearing).toBe(true);
  speech.say("Now");
  vi.advanceTimersByTime(SAY_WORD_MS + SAY_PAUSE_MS);
  expect(events.filter((event) => event.kind === "words")).toEqual([
    { kind: "words", text: "Now", final: false },
    { kind: "words", text: "Now", final: true },
  ]);
  listening.cancel();
  listening.pause(() => paused++);
  expect(paused).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("#3665: a scripted listening paused before the microphone is on still says when it is, and hears once resumed", () => {
  const speech = scriptedCallSpeech();
  const events: SpeechEvent[] = [];
  const listening = speech.listen((event) => events.push(event));
  listening.pause(() => {});
  vi.advanceTimersByTime(120);
  expect(events).toEqual([{ kind: "ready" }]);
  expect(speech).toMatchObject({ microphoneOn: true, hearing: false });
  listening.resume();
  expect(speech.say("Hi")).toBe(true);
  listening.cancel();
});
