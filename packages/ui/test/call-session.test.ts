// Only scripted sources. Even startup, reports during shutdown and the pause between words
// run on the test clock.
import {
  SAY_PAUSE_MS,
  SAY_WORD_MS,
  scriptedCallSpeech,
  scriptedVoice,
  type BridgeCommand,
  type ClawtrateBridge,
  type ScriptedVoice,
  type TaskCall,
  type TranscriptItem,
} from "@clawtrate/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCallSession, type CallLine, type CallView } from "../src/call-session.ts";

const KEY = "agent:otto:disk";
const start = { type: "startCall", key: KEY, voice: null, pace: 1 };
const end = { type: "endCall", key: KEY, callId: "c1" };
const cut = { ...end, incomplete: true };
const heard = (upTo: number) => ({ type: "heard", key: KEY, callId: "c1", messageId: "r1", upTo });
const said = (text: string) => ({ type: "sendSpoken", key: KEY, callId: "c1", text });
const ended = { kind: "ended" } as const;

const call = (extra: Partial<TaskCall> = {}): TaskCall => ({
  id: "c1",
  startedAt: 0,
  endedAt: null,
  ended: null,
  incomplete: false,
  subject: null,
  speech: "local",
  voice: null,
  pace: 1,
  feedback: null,
  ...extra,
});

const reply = (id: string, text: string): TranscriptItem => ({
  id,
  role: "assistant",
  timestamp: 1,
  blocks: [{ kind: "text", text, messageId: id }],
  model: null,
  messageId: id,
  callId: "c1",
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
const run = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

function harness({
  speech = scriptedCallSpeech({ readyAfterMs: 0 }),
  voice = scriptedVoice(),
  startCall = () => Promise.resolve({ callId: "c1" }),
  sendSpoken = () => Promise.resolve({ messageId: "m1" }),
  onChange = () => {},
}: {
  speech?: ReturnType<typeof scriptedCallSpeech>;
  voice?: ScriptedVoice;
  startCall?: () => Promise<{ callId: string }>;
  sendSpoken?: () => Promise<{ messageId: string }>;
  onChange?: (view: CallView) => void;
} = {}) {
  const sent: BridgeCommand[] = [];
  const endings: { microphone: boolean; playing: boolean }[] = [];
  const invoke = (command: BridgeCommand) => {
    if (command.type === "endCall" || command.type === "heard")
      endings.push({ microphone: speech.microphoneOn, playing: voice.speaking });
    sent.push(command);
    if (command.type === "startCall") return startCall();
    if (command.type === "sendSpoken") return sendSpoken();
    return Promise.resolve();
  };
  const session = createCallSession({
    key: KEY,
    speech,
    voice,
    invoke: invoke as ClawtrateBridge["invoke"],
    onChange,
  });
  const open = async () => {
    session.start();
    await run();
  };
  const sync = (replies: TranscriptItem[], working = false) =>
    session.sync({ call: call(), replies, working });
  const off = (line: CallLine | null) => {
    expect(session.view()).toEqual({ phase: "off", line });
    expect(speech.microphoneOn).toBe(false);
    expect(voice.speaking).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  };
  return { session, sent, speech, voice, open, sync, off, endings };
}

it("#3530: asks the engine only after ready and a second press starts nothing", async () => {
  const h = harness({ speech: scriptedCallSpeech() });
  h.session.start();
  h.session.start();
  expect(h.session.view()).toMatchObject({ phase: "calling", nudge: 1 });
  expect(h.sent).toEqual([]);
  await run(120);
  h.session.start();
  expect(h.session.view()).toMatchObject({ phase: "listening", callId: "c1", nudge: 2 });
  expect(h.speech.listens).toBe(1);
  expect(h.speech.microphoneOn).toBe(true);
  expect(h.sent).toEqual([start]);
  h.session.hangUp();
  h.off(ended);
});

it("#3530: an empty call hangs up once with no speech or cut to record", async () => {
  const h = harness();
  await h.open();
  h.session.hangUp();
  h.session.hangUp();
  h.off(ended);
  expect(h.sent).toEqual([start, end]);
  h.session.clearLine();
  expect(h.session.view()).toEqual({ phase: "off", line: null });
});

it("#3530: hanging up before ready cancels the listener without starting a call", async () => {
  const h = harness({ speech: scriptedCallSpeech() });
  h.session.start();
  h.session.hangUp();
  await run(120);
  h.off(ended);
  expect(h.sent).toEqual([]);
});

it("#3530: a late start answer ends only its own call even after another starts", async () => {
  const first = Promise.withResolvers<{ callId: string }>();
  let starts = 0;
  const h = harness({
    startCall: () => (++starts === 1 ? first.promise : Promise.resolve({ callId: "c2" })),
  });
  await h.open();
  h.session.hangUp();
  h.session.hangUp();
  h.off(ended);
  expect(h.sent).toEqual([start]);
  await h.open();
  first.resolve({ callId: "c1" });
  await run();
  expect(h.sent).toEqual([start, start, end]);
  expect(h.session.view()).toMatchObject({ phase: "listening", callId: "c2" });
  h.session.hangUp();
  h.off(ended);
  expect(h.sent.at(-1)).toEqual({ ...end, callId: "c2" });
});

it("#3530: ready and words inside listen wait for the id and keep separate settled utterances", async () => {
  const first = Promise.withResolvers<{ callId: string }>();
  const h = harness({
    speech: scriptedCallSpeech({ readyAfterMs: 0, firstWords: "Quick question" }),
    startCall: () => first.promise,
  });
  await h.open();
  h.speech.say("Hello");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  expect(h.sent).toEqual([start]);
  first.resolve({ callId: "c1" });
  await run();
  expect(h.sent).toEqual([start, said("Quick question"), said("Hello")]);
  expect(h.session.view().phase).toBe("working");
  h.session.hangUp();
  h.off(ended);
});

it("#3530: speaking again inside the pause sends one utterance, once", async () => {
  const h = harness();
  await h.open();
  h.speech.say("What");
  await run(SAY_WORD_MS + SAY_PAUSE_MS - 1);
  h.speech.say("time");
  await run(SAY_WORD_MS + SAY_PAUSE_MS - 1);
  expect(h.session.view()).toMatchObject({ hearing: "What time" });
  expect(h.sent).toEqual([start]);
  await run(1);
  expect(h.sent).toEqual([start, said("What time")]);
  expect(h.session.view().phase).toBe("working");
  h.sync([]);
  expect(h.session.view().phase).toBe("working");
  h.sync([], true);
  h.speech.say("Ignored");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  expect(h.sent).toEqual([start, said("What time")]);
  h.sync([]);
  expect(h.session.view().phase).toBe("listening");
  h.session.hangUp();
  h.off(ended);
});

it("#3530: mute ignores reports inside cancel and unmute opens just one new listening", async () => {
  const h = harness({
    speech: scriptedCallSpeech({
      readyAfterMs: 0,
      onCancel: [
        { kind: "words", text: "Late", final: true },
        { kind: "failed", message: "Gone." },
      ],
    }),
  });
  await h.open();
  h.speech.say("Partial");
  await run(SAY_WORD_MS);
  h.session.mute();
  h.session.mute();
  expect(h.speech.microphoneOn).toBe(false);
  expect(h.speech.cancels).toBe(1);
  expect(h.session.view()).toMatchObject({ muted: true, hearing: "" });
  expect(vi.getTimerCount()).toBe(0);
  h.session.unmute();
  h.session.unmute();
  expect(h.speech.listens).toBe(2);
  expect(h.speech.microphoneOn).toBe(true);
  expect(h.sent).toEqual([start]);
  h.session.hangUp();
  h.off(ended);
  expect(h.sent).toEqual([start, end]);
});

it.each([
  ["  One two", 360, 5],
  ["One   ", 240, 3],
  ["  Hi 🙂 again", 480, 7],
] as const)(
  "#3530: the voice and the cut use the stored text of %j",
  async (words, ms, position) => {
    const h = harness();
    await h.open();
    h.sync([reply("r1", words)]);
    await run(ms);
    h.session.hangUp();
    expect(h.voice.spoken).toEqual([words]);
    expect(h.sent).toEqual([start, heard(position), cut]);
    h.off(ended);
  },
);

it("#3530: spoken and done inside speak advance past empty and blank replies without a stale stop", async () => {
  const voice = scriptedVoice();
  const speak = voice.speak;
  const stop = vi.fn();
  voice.speak = (...args) => {
    const playback = speak(...args);
    return {
      stop: () => {
        stop();
        return playback.stop();
      },
    };
  };
  const h = harness({ voice });
  await h.open();
  h.sync([reply("r1", ""), reply("r2", "   "), reply("r3", "Yes")]);
  expect(voice.spoken).toEqual(["", "   ", "Yes"]);
  await run(240);
  expect(h.session.view().phase).toBe("listening");
  h.session.hangUp();
  expect(stop).not.toHaveBeenCalled();
  expect(h.sent).toEqual([start, end]);
  h.off(ended);
});

it("#3530: only stored replies tagged with this call play in order across repeated snapshots", async () => {
  const h = harness();
  await h.open();
  const typed = reply("typed", "Reply to typing");
  delete typed.callId;
  const items = [
    {
      ...typed,
      id: "question",
      messageId: "question",
      role: "user" as const,
      blocks: [{ kind: "text" as const, text: "Typed question" }],
    },
    typed,
    { ...reply("other", "Another call"), callId: "c2" },
    { ...reply("person", "Spoken question"), role: "user" as const },
    reply("r1", "One"),
    reply("r2", "Two"),
  ];
  h.sync(items);
  expect(h.voice.spoken).toEqual(["One"]);
  h.sync([...items, reply("r3", "Three")]);
  await run(240);
  expect(h.voice.spoken).toEqual(["One", "Two"]);
  await run(240);
  expect(h.voice.spoken).toEqual(["One", "Two", "Three"]);
  await run(360);
  h.sync(items);
  expect(h.session.view().phase).toBe("listening");
  h.session.hangUp();
  h.off(ended);
  expect(h.sent).toEqual([start, end]);
});

it("#3530: stopping just the first reading records its cut and starts the next", async () => {
  const h = harness();
  await h.open();
  h.sync([reply("r1", "One two"), reply("r2", "Next")]);
  await run(240);
  h.session.stopSpeaking();
  expect(h.voice.spoken).toEqual(["One two", "Next"]);
  expect(h.voice.stops).toBe(1);
  expect(h.sent).toEqual([start, heard(3)]);
  await run(300);
  h.session.hangUp();
  expect(h.sent).toEqual([start, heard(3), end]);
  h.off(ended);
});

it("#3530: a report inside stop cannot start a queued reply or duplicate either hang-up write", async () => {
  const voice = scriptedVoice();
  const speak = voice.speak;
  voice.speak = (text, settings, report) => {
    const playback = speak(text, settings, report);
    return {
      stop() {
        const position = playback.stop();
        report({ kind: "done" });
        return position;
      },
    };
  };
  const h = harness({ voice });
  await h.open();
  h.sync([reply("r1", "One two"), reply("r2", "Next")]);
  await run(240);
  h.session.hangUp();
  expect(h.voice.spoken).toEqual(["One two"]);
  expect(h.sent).toEqual([start, heard(3), cut]);
  expect(h.endings).toEqual([
    { microphone: false, playing: false },
    { microphone: false, playing: false },
  ]);
  h.off(ended);
});

it("#3530: a new call ignores the old call's queue, ending and rejected send", async () => {
  const pending = Promise.withResolvers<{ messageId: string }>();
  let id = 0;
  const h = harness({
    startCall: async () => ({ callId: "c" + ++id }),
    sendSpoken: () => pending.promise,
  });
  await h.open();
  h.speech.say("Hi");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  h.sync([reply("r1", "First"), reply("r2", "Old")]);
  h.session.hangUp();
  h.off(ended);
  await h.open();
  pending.reject(new Error("Too late."));
  await run();
  h.session.sync({ call: call({ ended: "hung-up" }), replies: [], working: false });
  h.session.sync({
    call: call({ id: "c2" }),
    replies: [{ ...reply("r3", "New"), callId: "c2" }],
    working: false,
  });
  await run(240);
  expect(h.voice.spoken).toEqual(["First", "New"]);
  expect(h.session.view()).toMatchObject({ phase: "listening", callId: "c2" });
  h.session.hangUp();
  h.off(ended);
});

it.each(["hung-up", "disconnected"] as const)(
  "#3530: a recorded %s stops both sources without writing or resuming on reconnect",
  async (reason) => {
    const h = harness();
    await h.open();
    const items = [reply("r1", "Still speaking")];
    h.sync(items);
    h.session.sync({ call: call({ ended: reason, endedAt: 5 }), replies: items, working: false });
    h.sync(items);
    h.off(reason === "disconnected" ? { kind: "dropped" } : ended);
    expect(h.sent).toEqual([start]);
    expect(h.voice.stops).toBe(1);
  },
);

it.each(["microphone", "speech"] as const)(
  "#3530: a %s refusal inside listen cancels the returned handle and writes nothing",
  async (what) => {
    const h = harness({ speech: scriptedCallSpeech({ readyAfterMs: 0, refuse: what }) });
    await h.open();
    h.off({ kind: "refused", what });
    expect(h.speech.cancels).toBe(1);
    expect(h.sent).toEqual([]);
  },
);

it.each(["This chat already has a call on.", "Connection unavailable."])(
  "#3530: a rejected start releases the microphone and reports %s",
  async (message) => {
    const h = harness({
      startCall: async () => {
        throw new Error(message);
      },
    });
    await h.open();
    h.off({ kind: "failed", message });
    expect(h.sent).toEqual([start]);
  },
);

it.each(["There was a long pause.", "Listening failed."])(
  "#3530: the listener ending with %s cuts playback and ends the call",
  async (message) => {
    const h = harness({
      speech: scriptedCallSpeech({ readyAfterMs: 0, failAfter: { ms: 270, message } }),
    });
    await h.open();
    h.sync([reply("r1", "One two")]);
    await run(270);
    h.off({ kind: "failed", message });
    expect(h.sent).toEqual([start, heard(3), cut]);
  },
);

it("#3530: a voice failure inside speak ends the call and never reads the next reply", async () => {
  const message = "Voice unavailable.";
  const h = harness({ voice: scriptedVoice({ fail: message }) });
  await h.open();
  h.sync([reply("r1", "First"), reply("r2", "Second")]);
  h.off({ kind: "failed", message });
  expect(h.voice.spoken).toEqual(["First"]);
  expect(h.sent).toEqual([start, heard(0), cut]);
});

it("#3530: a hang-up during a level inside speak stops the returned playback before writing", async () => {
  const voice = scriptedVoice();
  const speak = voice.speak;
  voice.speak = (text, settings, report) => {
    const playback = speak(text, settings, report);
    report({ kind: "level", level: 0.5 });
    return playback;
  };
  const h = harness({
    voice,
    onChange(view) {
      if (view.phase === "speaking" && view.levels.length) h.session.hangUp();
    },
  });
  await h.open();
  h.sync([reply("r1", "First")]);
  h.off(ended);
  expect(h.sent).toEqual([start, heard(0), cut]);
});

it("#3530: leaving as calling begins never opens a late microphone", async () => {
  const h = harness({
    onChange(view) {
      if (view.phase === "calling") h.session.hangUp();
    },
  });
  await h.open();
  h.off(ended);
  expect(h.speech.listens).toBe(0);
  expect(h.sent).toEqual([]);
});

it("#3530: leaving as the call gets its id discards pending speech", async () => {
  const h = harness({
    speech: scriptedCallSpeech({ readyAfterMs: 0, firstWords: "Hello" }),
    onChange(view) {
      if (view.phase === "working") h.session.hangUp();
    },
  });
  await h.open();
  h.off(ended);
  expect(h.sent).toEqual([start, end]);
});

it("#3530: leaving when a reply is selected never starts playback after hang-up", async () => {
  const h = harness({
    onChange(view) {
      if (view.phase === "speaking") h.session.hangUp();
    },
  });
  await h.open();
  h.sync([reply("r1", "Hello")]);
  h.off(ended);
  expect(h.voice.spoken).toEqual([]);
  expect(h.sent).toEqual([start, end]);
});

it("#3530: a finished reply leaves the session working until the turn ends", async () => {
  const h = harness();
  await h.open();
  h.speech.say("Hi");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  const items = [reply("r1", "One")];
  h.sync(items, true);
  await run(240);
  expect(h.session.view().phase).toBe("working");
  h.sync(items, false);
  expect(h.session.view().phase).toBe("listening");
  h.session.hangUp();
  h.off(ended);
});

it("#3530: a failed spoken send ends only the live call and releases the listener", async () => {
  const h = harness({
    sendSpoken: async () => {
      throw new Error("Could not send.");
    },
  });
  await h.open();
  h.speech.say("Hello");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  h.off({ kind: "failed", message: "Could not send." });
  expect(h.sent).toEqual([start, said("Hello"), end]);
});

it("#3530: another window's call and a missing snapshot never take over this microphone", async () => {
  const h = harness();
  const other = {
    call: call({ id: "c2" }),
    replies: [{ ...reply("r2", "Other"), callId: "c2" }],
    working: false,
  };
  h.session.sync(other);
  h.off(null);
  await h.open();
  h.session.sync(other);
  h.session.sync({ call: undefined, replies: [reply("r1", "Wait")], working: false });
  expect(h.voice.spoken).toEqual([]);
  expect(h.session.view()).toMatchObject({ phase: "listening", callId: "c1" });
  const item = reply("r1", "Here");
  h.sync([item]);
  h.session.sync({
    call: call({ feedback: "good" }),
    replies: [{ ...item, heardUpTo: 2 }],
    working: false,
  });
  await run(300);
  expect(h.voice.spoken).toEqual(["Here"]);
  h.session.hangUp();
  h.off(ended);
  expect(h.sent).toEqual([start, end]);
});

it("#3530: hanging up before words settle marks the call incomplete without sending them", async () => {
  const h = harness();
  await h.open();
  h.speech.say("Wait");
  await run(SAY_WORD_MS);
  expect(h.session.view()).toMatchObject({ hearing: "Wait" });
  h.session.hangUp();
  h.off(ended);
  expect(h.sent).toEqual([start, cut]);
});

it.each(["working", "speaking"] as const)(
  "#3530: words heard while %s and settled after listening resumes never go to the bot",
  async (phase) => {
    const h = harness();
    await h.open();
    if (phase === "working") {
      h.speech.say("Hello");
      await run(SAY_WORD_MS + SAY_PAUSE_MS);
      h.sync([], true);
    } else h.sync([reply("r1", "Welcome")]);
    const before = [...h.sent];
    h.speech.say("Ignored");
    await run(SAY_WORD_MS);
    expect(h.session.view().phase).toBe(phase);
    if (phase === "working") h.sync([]);
    await run(SAY_PAUSE_MS);
    expect(h.sent).toEqual(before);
    expect(h.session.view()).toMatchObject({ phase: "listening", hearing: "" });
    h.speech.say("Next");
    await run(SAY_WORD_MS + SAY_PAUSE_MS);
    expect(h.sent).toEqual([...before, said("Next")]);
    h.session.hangUp();
    h.off(ended);
  },
);

it.each(["answer", "history"] as const)(
  "#3530: a silent turn completed between updates lets the person speak again, %s first",
  async (first) => {
    const sent = Promise.withResolvers<{ messageId: string }>();
    const h = harness({ sendSpoken: () => sent.promise });
    await h.open();
    h.speech.say("Quiet");
    await run(SAY_WORD_MS + SAY_PAUSE_MS);
    const message = { ...reply("m1", "Quiet"), role: "user" as const };
    const answer = async () => {
      sent.resolve({ messageId: "m1" });
      await run();
    };
    h.sync([{ ...message, id: "old", messageId: "old" }]);
    if (first === "answer") await answer();
    else h.sync([message]);
    expect(h.session.view().phase).toBe("working");
    if (first === "answer") h.sync([message]);
    else await answer();
    expect(h.session.view().phase).toBe("listening");
    h.speech.say("Again");
    await run(SAY_WORD_MS + SAY_PAUSE_MS);
    expect(h.sent).toEqual([start, said("Quiet"), said("Again")]);
    h.session.hangUp();
    h.off(ended);
  },
);

it("#3530: seeing the spoken message while its turn still runs keeps the session working", async () => {
  const h = harness();
  await h.open();
  h.speech.say("Wait");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  const message = { ...reply("m1", "Wait"), role: "user" as const };
  h.sync([message], true);
  expect(h.session.view().phase).toBe("working");
  h.sync([message]);
  expect(h.session.view().phase).toBe("listening");
  h.session.hangUp();
  h.off(ended);
});

it("#3530: a disconnect recorded before the start answer releases the mic and drops pending words", async () => {
  const pending = Promise.withResolvers<{ callId: string }>();
  const h = harness({ startCall: () => pending.promise });
  await h.open();
  h.speech.say("Wait");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  h.session.sync({
    call: call({ ended: "disconnected", endedAt: 2 }),
    replies: [],
    working: false,
  });
  pending.resolve({ callId: "c1" });
  await run();
  expect(h.sent).toEqual([start]);
  h.off({ kind: "dropped" });
});

it("#3530: a different call ending before the start answer leaves this call listening", async () => {
  const pending = Promise.withResolvers<{ callId: string }>();
  const h = harness({ startCall: () => pending.promise });
  await h.open();
  h.session.sync({
    call: call({ id: "older", ended: "hung-up", endedAt: 2 }),
    replies: [],
    working: false,
  });
  pending.resolve({ callId: "c1" });
  await run();
  expect(h.session.view().phase).toBe("listening");
  h.session.hangUp();
  h.off(ended);
});

it("#3530: a previous message in the idle history cannot settle the next send", async () => {
  const message = { ...reply("m1", "Quiet"), role: "user" as const };
  let id = 0;
  const h = harness({
    sendSpoken: async () => ({ messageId: "m" + ++id }),
    onChange(view) {
      if (view.phase === "working" && id === 1) h.sync([message]);
    },
  });
  await h.open();
  h.speech.say("Quiet");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  h.sync([message]);
  expect(h.session.view().phase).toBe("listening");
  h.speech.say("Next");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  expect(h.session.view().phase).toBe("working");
  h.session.hangUp();
  h.off(ended);
});

it("#3530: leaving after a recorded disconnect sends no second end when the start answer arrives", async () => {
  const pending = Promise.withResolvers<{ callId: string }>();
  const h = harness({ startCall: () => pending.promise });
  await h.open();
  h.session.sync({
    call: call({ ended: "disconnected", endedAt: 2 }),
    replies: [],
    working: false,
  });
  h.session.hangUp();
  pending.resolve({ callId: "c1" });
  await run();
  expect(h.sent).toEqual([start]);
  h.off(ended);
});

it("#3535: disconnect while starting releases the listener and never writes through a late answer", async () => {
  const pending = Promise.withResolvers<{ callId: string }>();
  const h = harness({ startCall: () => pending.promise });
  await h.open();
  h.session.disconnected();
  h.off({ kind: "dropped" });
  pending.resolve({ callId: "c1" });
  await run();
  expect(h.sent).toEqual([start]);
});
