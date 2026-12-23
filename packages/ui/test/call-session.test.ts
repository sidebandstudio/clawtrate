// Only scripted sources. Even startup, reports during shutdown and the pause between words
// run on the test clock.
import {
  SAY_PAUSE_MS,
  SAY_WORD_MS,
  scriptedCallSpeech,
  scriptedVoice,
  type BridgeCommand,
  type ClawtrateBridge,
  type Run,
  type ScriptedVoice,
  type TaskCall,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createCallSession,
  QUIET_LINE,
  QUIET_MS,
  type CallLine,
  type CallRecord,
  type CallView,
} from "../src/call-session.ts";
import { NAMED_WORDS } from "../src/call-words.ts";
import { callWorking, liveReply, unfinishedReplies } from "../src/calls.ts";

const KEY = "agent:otto:disk";
const start = { type: "startCall", key: KEY, voice: null, pace: 1 };
const end = { type: "endCall", key: KEY, callId: "c1" };
const cut = { ...end, incomplete: true };
const heard = (upTo: number, messageId = "r1") => ({
  type: "heard",
  key: KEY,
  callId: "c1",
  messageId,
  upTo,
});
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
  language,
}: {
  speech?: ReturnType<typeof scriptedCallSpeech>;
  voice?: ScriptedVoice;
  startCall?: () => Promise<{ callId: string }>;
  sendSpoken?: () => Promise<{ messageId: string }>;
  onChange?: (view: CallView) => void;
  language?: () => Promise<string | null>;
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
    ...(language && { language }),
  });
  const open = async () => {
    session.start();
    await run();
  };
  const sync = (replies: TranscriptItem[], working = false, asking = false) =>
    session.sync({ call: call(), replies, working, asking });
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
  // Only the call's quiet minutes are counted: nothing listens.
  expect(vi.getTimerCount()).toBe(1);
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

it("#3665: hanging up keeps each reply still waiting to be read as not heard, but an empty one", async () => {
  const h = harness();
  await h.open();
  h.sync([reply("r1", "One"), reply("r2", "Two"), reply("r3", ""), reply("r4", "Four")]);
  await run(240);
  expect(h.voice.spoken).toEqual(["One", "Two"]);
  h.session.hangUp();
  expect(h.sent).toEqual([start, heard(0, "r2"), heard(0, "r4"), cut]);
  h.off(ended);
});

it("#3665: a call that ended elsewhere writes nothing of the replies still waiting", async () => {
  const h = harness();
  await h.open();
  h.sync([reply("r1", "One two"), reply("r2", "Next")]);
  const over = call({ ended: "disconnected", endedAt: 1 });
  h.session.sync({ call: over, replies: [], working: false });
  expect(h.sent).toEqual([start]);
  h.off({ kind: "dropped" });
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
  expect(h.sent).toEqual([start, heard(3), heard(0, "r2"), cut]);
  expect(h.endings).toEqual([
    { microphone: false, playing: false },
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
  expect(h.sent).toEqual([start, heard(0), heard(0, "r2"), cut]);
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
  expect(h.sent).toEqual([start, heard(0), cut]);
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

const AT_LIMIT = {
  botId: "otto",
  botName: "Otto",
  tokens: 5_000_000,
  resetsAt: 9_000,
  mayChange: true,
};
const REACHED = "Otto has used its 5M tokens this week. New work can start on Monday.";
const refusedAtLimit = () => Object.assign(new Error(REACHED), { weekLimit: AT_LIMIT });
const unsentLine = (text: string): CallLine => ({
  kind: "failed",
  message: REACHED,
  unsent: { text, reason: REACHED, refused: AT_LIMIT },
});

it("#4659: words refused at the bot's weekly limit end the call and are kept for the message box", async () => {
  const h = harness({ sendSpoken: () => Promise.reject(refusedAtLimit()) });
  await h.open();
  h.speech.say("Hello");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  h.off(unsentLine("Hello"));
  expect(h.sent).toEqual([start, said("Hello"), end]);
});

it("#4659: words refused there after the person hung up are kept too, unless another call is on", async () => {
  for (const another of [false, true]) {
    const pending = Promise.withResolvers<{ messageId: string }>();
    const h = harness({ sendSpoken: () => pending.promise });
    await h.open();
    h.speech.say("Hello");
    await run(SAY_WORD_MS + SAY_PAUSE_MS);
    h.session.hangUp();
    h.off(ended);
    if (another) await h.open();
    pending.reject(refusedAtLimit());
    await run();
    if (another) expect(h.session.view()).toMatchObject({ phase: "listening" });
    else h.off(unsentLine("Hello"));
    h.session.hangUp();
  }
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

it("#3665: the listening pauses once words are sent, and a reply is read only when nothing more is heard", async () => {
  const h = harness({ speech: scriptedCallSpeech({ readyAfterMs: 0, pausedAfterMs: 50 }) });
  await h.open();
  expect(h.speech.hearing).toBe(true);
  h.speech.say("Hi");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  expect(h.speech.hearing).toBe(false);
  expect(h.speech.say("Ignored")).toBe(false);
  h.sync([reply("r1", "One")], true);
  expect(h.session.view().phase).toBe("speaking");
  await run(49);
  expect(h.voice.spoken).toEqual([]);
  await run(1);
  expect(h.voice.spoken).toEqual(["One"]);
  await run(240);
  expect(h.session.view().phase).toBe("working");
  expect(h.speech.hearing).toBe(false);
  h.sync([reply("r1", "One")]);
  expect(h.session.view().phase).toBe("listening");
  expect(h.speech.hearing).toBe(true);
  // The microphone stayed open from turn to turn.
  expect(h.speech.listens).toBe(1);
  expect(h.sent).toEqual([start, said("Hi")]);
  h.speech.say("Bye");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  expect(h.sent).toEqual([start, said("Hi"), said("Bye")]);
  h.session.hangUp();
  h.off(ended);
});

it("#3665: a reply that comes while the person speaks drops that phrase, and waits for the pause", async () => {
  const h = harness({ speech: scriptedCallSpeech({ readyAfterMs: 0, pausedAfterMs: 50 }) });
  await h.open();
  h.speech.say("Wait a");
  await run(SAY_WORD_MS);
  h.sync([reply("r1", "One")]);
  expect(h.speech.hearing).toBe(false);
  await run(49);
  expect(h.voice.spoken).toEqual([]);
  await run(1 + 240 + SAY_WORD_MS + SAY_PAUSE_MS);
  expect(h.voice.spoken).toEqual(["One"]);
  expect(h.session.view()).toMatchObject({ phase: "listening", hearing: "" });
  expect(h.sent).toEqual([start]);
  h.session.hangUp();
  h.off(ended);
});

it.each(["mute", "stopSpeaking", "hangUp"] as const)(
  "#3665: %s before the pause has taken hold leaves no reply to start later twice or after the end",
  async (press) => {
    const h = harness({ speech: scriptedCallSpeech({ readyAfterMs: 0, pausedAfterMs: 50 }) });
    await h.open();
    h.sync([reply("r1", "One")]);
    expect(h.voice.spoken).toEqual([]);
    h.session[press]();
    // The reply that was stopped is kept as not heard at all.
    expect(h.sent).toEqual(
      { mute: [start], stopSpeaking: [start, heard(0)], hangUp: [start, heard(0), cut] }[press],
    );
    await run(500);
    // Muted, nothing is heard at once, so the reply is read. Stopped or hung up, it never is.
    expect(h.voice.spoken).toEqual(press === "mute" ? ["One"] : []);
    h.session.hangUp();
    h.off(ended);
  },
);

it("#3665: an open request lets the microphone go, and listening comes back when it closes", async () => {
  const h = harness();
  await h.open();
  h.speech.say("Which one");
  await run(SAY_WORD_MS);
  h.sync([], true, true);
  expect(h.session.view()).toMatchObject({ phase: "listening", asking: true, hearing: "" });
  expect(h.speech.microphoneOn).toBe(false);
  expect(h.speech.say("The first")).toBe(false);
  h.sync([], true, true);
  expect(h.speech.listens).toBe(1);
  h.sync([], false, false);
  expect(h.session.view()).toMatchObject({ phase: "listening", asking: false });
  expect(h.speech.listens).toBe(2);
  expect(h.speech.hearing).toBe(true);
  h.speech.say("Thanks");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  expect(h.sent).toEqual([start, said("Thanks")]);
  h.session.hangUp();
  h.off(ended);
});

it("#3665: a request answered while the bot goes on working opens no microphone until its turn is over", async () => {
  const h = harness();
  await h.open();
  h.speech.say("Hi");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  h.sync([], true, true);
  expect(h.speech.microphoneOn).toBe(false);
  h.sync([], true);
  expect(h.speech.microphoneOn).toBe(false);
  h.sync([reply("r1", "One")], false);
  expect(h.voice.spoken).toEqual(["One"]);
  expect(h.speech.microphoneOn).toBe(false);
  await run(240);
  expect(h.speech.hearing).toBe(true);
  expect(h.speech.listens).toBe(2);
  h.session.hangUp();
  h.off(ended);
});

it("#3665: a request that opens during a reply lets it finish, and a call muted meanwhile stays muted", async () => {
  const h = harness();
  await h.open();
  h.sync([reply("r1", "One two")]);
  h.sync([reply("r1", "One two")], true, true);
  expect(h.session.view()).toMatchObject({ phase: "speaking", asking: true });
  h.session.mute();
  await run(480);
  expect(h.voice).toMatchObject({ spoken: ["One two"], stops: 0, speaking: false });
  h.sync([reply("r1", "One two")]);
  expect(h.session.view()).toMatchObject({ phase: "listening", asking: false, muted: true });
  expect(h.speech.microphoneOn).toBe(false);
  h.session.unmute();
  expect(h.speech.hearing).toBe(true);
  h.session.hangUp();
  h.off(ended);
});

it("#3665: Unmute with a request open, or while a reply is read, waits for the person's turn", async () => {
  const h = harness();
  await h.open();
  h.session.mute();
  h.sync([], true, true);
  h.session.unmute();
  expect(h.session.view()).toMatchObject({ muted: false, asking: true });
  expect(h.speech.microphoneOn).toBe(false);
  h.sync([reply("r1", "One")]);
  expect(h.session.view().phase).toBe("speaking");
  h.session.mute();
  h.session.unmute();
  expect(h.speech.microphoneOn).toBe(false);
  await run(240);
  expect(h.speech.hearing).toBe(true);
  h.session.hangUp();
  h.off(ended);
});

it("#3665: a reply that was cut short is never read, also once its run is forgotten", async () => {
  const h = harness();
  await h.open();
  const replies = [reply("r1", "One"), reply("r2", "Half a")];
  h.session.sync({ call: call(), replies, cut: new Set(["r2"]), working: false });
  await run(240);
  h.sync(replies);
  await run(500);
  expect(h.voice.spoken).toEqual(["One"]);
  h.session.hangUp();
  h.off(ended);
});

it("#3665: a note not read by the end of its run never is, and the answer is", async () => {
  const h = harness();
  await h.open();
  h.sync([
    { ...reply("n1", "Let me look at your calendar."), progress: true },
    reply("r1", "Two meetings."),
  ]);
  await run(5_000);
  expect(h.voice.spoken).toEqual(["Two meetings."]);
  expect(h.session.view().phase).toBe("listening");
  h.session.hangUp();
  expect(h.sent).toEqual([start, end]);
  h.off(ended);
});

it("#3665: the microphone counts as on only once it says so: at the start, after Unmute and after a card", async () => {
  const h = harness({ speech: scriptedCallSpeech({ readyAfterMs: 120 }) });
  const comesOn = async (phase: string) => {
    expect(h.session.view()).toMatchObject({ phase, ready: false });
    expect(h.speech.say("Too early")).toBe(false);
    await run(119);
    expect(h.session.view()).toMatchObject({ phase, ready: false });
    await run(1);
    expect(h.session.view()).toMatchObject({ phase: "listening", ready: true });
    expect(h.speech.hearing).toBe(true);
  };
  h.session.start();
  await comesOn("calling");
  h.session.mute();
  expect(h.session.view()).toMatchObject({ muted: true, ready: false });
  h.session.unmute();
  await comesOn("listening");
  h.sync([], false, true);
  expect(h.session.view()).toMatchObject({ asking: true, ready: false });
  h.sync([], false, false);
  await comesOn("listening");
  // A pause keeps the microphone on.
  h.sync([reply("r1", "One")]);
  expect(h.session.view()).toMatchObject({ phase: "speaking", ready: true });
  h.session.hangUp();
  h.off(ended);
});

it("#3665: a microphone that doesn't come back after Unmute ends the call with its own message", async () => {
  for (const [event, line] of [
    [
      { kind: "refused", what: "microphone" },
      { kind: "refused", what: "microphone" },
    ],
    [{ kind: "failed", message: "The microphone didn’t start." }, null],
  ] as const) {
    const speech = scriptedCallSpeech({ readyAfterMs: 0 });
    const listen = speech.listen;
    const h = harness({ speech });
    await h.open();
    h.session.mute();
    speech.listen = (report) => {
      const handle = listen(() => {});
      setTimeout(() => report(event), 50);
      return handle;
    };
    h.session.unmute();
    expect(h.session.view()).toMatchObject({ phase: "listening", ready: false });
    await run(50);
    h.off(line ?? event);
  }
});

it("#3665: Mute lets the microphone go for good, also when it lets a waiting reply with no words finish", async () => {
  const h = harness({ speech: scriptedCallSpeech({ readyAfterMs: 0, pausedAfterMs: 50 }) });
  await h.open();
  h.sync([reply("r1", "")]);
  h.session.mute();
  await run(500);
  expect(h.session.view()).toMatchObject({ phase: "listening", muted: true });
  expect(h.speech.microphoneOn).toBe(false);
  expect(h.speech.listens).toBe(1);
  h.session.hangUp();
  h.off(ended);
});

const quiet = { kind: "failed", message: QUIET_LINE } as const;

it("#3665: a call in which nobody says anything for ten minutes ends by itself, muted or not, and says why", async () => {
  for (const muted of [false, true]) {
    const h = harness();
    await h.open();
    if (muted) h.session.mute();
    await run(QUIET_MS - 1);
    expect(h.session.view()).toMatchObject({ phase: "listening", muted });
    // The record changing meanwhile is nothing said.
    h.sync([]);
    await run(1);
    h.off(quiet);
    expect(h.sent).toEqual([start, end]);
  }
});

it("#3665: what is said, also a phrase still being heard, starts the ten minutes again", async () => {
  const h = harness();
  await h.open();
  await run(QUIET_MS - SAY_WORD_MS - 1);
  h.speech.say("Hello there");
  await run(SAY_WORD_MS);
  expect(h.session.view()).toMatchObject({ phase: "listening", hearing: "Hello" });
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  h.sync([], true);
  h.sync([]);
  expect(h.session.view().phase).toBe("listening");
  await run(QUIET_MS - 1);
  expect(h.session.view().phase).toBe("listening");
  await run(1);
  h.off(quiet);
});

it("#3665: the ten minutes wait for the call's own run and for its reply to be read, and start after both", async () => {
  const h = harness();
  await h.open();
  h.speech.say("Take your time");
  await run(3 * SAY_WORD_MS + SAY_PAUSE_MS);
  h.sync([], true);
  await run(2 * QUIET_MS);
  expect(h.session.view().phase).toBe("working");
  h.sync([reply("r1", "Done")]);
  expect(h.session.view().phase).toBe("speaking");
  await run(1000);
  expect(h.voice.spoken).toEqual(["Done"]);
  expect(h.session.view().phase).toBe("listening");
  await run(QUIET_MS - 1000);
  expect(h.session.view().phase).toBe("listening");
  await run(1000);
  h.off(quiet);
});

it("#3665: a run the call didn't start, and a request that waits for the person, don't stop the ten minutes", async () => {
  const typed = harness();
  await typed.open();
  typed.sync([], true);
  await run(QUIET_MS);
  typed.off(quiet);

  const asked = harness();
  await asked.open();
  asked.speech.say("Delete it");
  await run(2 * SAY_WORD_MS + SAY_PAUSE_MS);
  asked.sync([], true);
  await run(QUIET_MS);
  asked.sync([], true, true);
  await run(QUIET_MS - 1);
  expect(asked.session.view()).toMatchObject({ asking: true });
  // Answered: the run goes on, and the minutes wait for it again.
  asked.sync([], true);
  await run(QUIET_MS);
  expect(asked.session.view().phase).toBe("working");
  asked.sync([], true, true);
  await run(QUIET_MS);
  asked.off(quiet);
});

it("#3665: Unmute starts the ten minutes again, and a call that is over keeps no clock", async () => {
  const h = harness();
  await h.open();
  h.session.mute();
  await run(QUIET_MS - 1);
  h.session.unmute();
  await run(QUIET_MS - 1);
  expect(h.session.view()).toMatchObject({ phase: "listening", muted: false });
  h.session.hangUp();
  h.off(ended);
});

/** A person's message typed, or said in the call. */
const typed = (id: string): TranscriptItem => ({
  id,
  role: "user",
  timestamp: 1,
  blocks: [{ kind: "text", text: id }],
  model: null,
  messageId: id,
});
const asked = (id: string, extra: Partial<TranscriptItem> = {}): TranscriptItem => ({
  ...typed(id),
  callId: "c1",
  ...extra,
});

/** The task's messages, runs (id, state, the message it started from) and waiting messages. */
function transcriptOf(
  items: TranscriptItem[],
  runs: [id: string, state: Run["state"], from: string][],
  outbox: { id: string; runId: string; callId?: string }[] = [],
) {
  return {
    items,
    runs: runs.map(([id, state, anchorItemId]) => ({ id, state, anchorItemId })),
    outbox,
  } as unknown as Pick<Transcript, "items" | "runs" | "outbox">;
}

/** The call's record as the chat gives it. */
function recorded(...of: Parameters<typeof transcriptOf>): CallRecord {
  const transcript = transcriptOf(...of);
  return {
    call: call(),
    replies: transcript.items,
    unfinished: unfinishedReplies(transcript),
    working: callWorking(transcript, "c1"),
  };
}

it("#4658: once a reply is read the call listens again, while another run of the chat waits or goes, but not while its own does", async () => {
  let sends = 0;
  const h = harness({ sendSpoken: () => Promise.resolve({ messageId: `m${++sends}` }) });
  await h.open();
  const answer = (id: string, text: string, runId: string) => ({ ...reply(id, text), runId });
  // A message typed on another device waits behind the call's run.
  const other = { id: "m9", runId: "t9" };
  h.speech.say("Hi");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  h.session.sync(
    recorded(
      [asked("m1")],
      [
        ["t1", "running", "m1"],
        ["t9", "queued", "m9"],
      ],
      [other],
    ),
  );
  expect(h.session.view().phase).toBe("working");
  const first = [asked("m1"), answer("r1", "One", "t1")];
  h.session.sync(
    recorded(
      first,
      [
        ["t1", "completed", "m1"],
        ["t9", "queued", "m9"],
      ],
      [other],
    ),
  );
  expect(h.voice.spoken).toEqual(["One"]);
  await run(240);
  expect(h.session.view().phase).toBe("listening");
  expect(h.speech.hearing).toBe(true);
  const typing = [...first, typed("m9")];
  h.session.sync(
    recorded(typing, [
      ["t1", "completed", "m1"],
      ["t9", "running", "m9"],
    ]),
  );
  expect(h.session.view().phase).toBe("listening");
  expect(h.speech.hearing).toBe(true);

  // Said now, it waits for that run, and the call doesn't listen until its own is over.
  h.speech.say("Then");
  await run(SAY_WORD_MS + SAY_PAUSE_MS);
  const mine = { id: "m2", runId: "t2", callId: "c1" };
  const queued: Parameters<typeof transcriptOf>[1] = [
    ["t1", "completed", "m1"],
    ["t9", "running", "m9"],
    ["t2", "queued", "m2"],
  ];
  h.session.sync(recorded(typing, queued, [mine]));
  expect(h.session.view().phase).toBe("working");
  const going: Parameters<typeof transcriptOf>[1] = [
    ["t1", "completed", "m1"],
    ["t9", "completed", "m9"],
    ["t2", "running", "m2"],
  ];
  h.session.sync(recorded([...typing, asked("m2")], going));
  expect(h.session.view().phase).toBe("working");
  expect(h.speech.hearing).toBe(false);
  const over: typeof going = [
    ["t1", "completed", "m1"],
    ["t9", "completed", "m9"],
    ["t2", "completed", "m2"],
  ];
  h.session.sync(recorded([...typing, asked("m2"), answer("r2", "Two", "t2")], over));
  expect(h.voice.spoken).toEqual(["One", "Two"]);
  await run(240);
  expect(h.session.view().phase).toBe("listening");
  expect(h.speech.hearing).toBe(true);
  h.session.hangUp();
  h.off(ended);
});

it("#4658: a run is the call's when it started from something said in it, or something said in it was steered into it", () => {
  const working = (...of: Parameters<typeof transcriptOf>) =>
    callWorking(transcriptOf(...of), "c1");
  // Typed, or a routine's: not the call's, also while it waits.
  expect(working([typed("m1")], [["t1", "running", "m1"]])).toBe(false);
  expect(working([], [["t1", "queued", "m1"]], [{ id: "m1", runId: "t1" }])).toBe(false);
  // Said in the call, while it waits, goes, waits on the person or stops; not once it is over.
  for (const state of ["queued", "running", "waiting", "stopping"] as const)
    expect(working([asked("m1")], [["t1", state, "m1"]])).toBe(true);
  expect(working([asked("m1")], [["t1", "completed", "m1"]])).toBe(false);
  expect(working([], [["t1", "queued", "m1"]], [{ id: "m1", runId: "t1", callId: "c1" }])).toBe(
    true,
  );
  // Said in another call.
  expect(working([asked("m1", { callId: "c0" })], [["t1", "running", "m1"]])).toBe(false);
  // Steered into a typed run: the call's from then on, but an earlier run's steer is not.
  const steer = asked("m2", { steered: true });
  expect(working([typed("m1"), steer], [["t1", "running", "m1"]])).toBe(true);
  expect(working([steer, typed("m3")], [["t3", "running", "m3"]])).toBe(false);
});

/** The call's turn as its record goes: replies already whole, and the one being written. */
function turn(h: ReturnType<typeof harness>) {
  const items: TranscriptItem[] = [];
  let live: CallRecord["live"];
  const cut = new Set<string>();
  const told = (over: boolean, asking = false) =>
    h.session.sync({
      call: call(),
      replies: [...items],
      live,
      cut,
      unfinished: new Set(over ? [] : items.map((item) => item.id)),
      working: !over,
      asking,
    });
  return {
    async begin() {
      await h.open();
      h.speech.say("Go");
      await run(SAY_WORD_MS + SAY_PAUSE_MS);
      told(false);
    },
    /** `text` so far, `stored` of it kept by the engine. */
    write(id: string, text: string, stored = text.length) {
      live = { messageId: id, callId: "c1", text, storedUpTo: stored };
      told(false);
    },
    whole(id: string, text: string, extra: Partial<TranscriptItem> = {}) {
      live = undefined;
      const at = items.findIndex((item) => item.id === id);
      items.splice(at < 0 ? items.length : at, 1, { ...reply(id, text), ...extra });
      told(false);
    },
    ask: (open: boolean) => told(false, open),
    over: () => told(true),
    /** The run stops or fails in `id`, whose words are closed as they are. */
    breaks(id: string, text: string) {
      live = undefined;
      items.push(reply(id, text));
      cut.add(id);
      told(true);
    },
  };
}
/** Longer than the voice needs for anything here. */
const LONG = 60_000;

it.each([1, 2, 3, 7, 20, 1000])(
  "#4658: a reply that comes %i characters at a time is read from its first finished sentence, whole, in order and once",
  async (size) => {
    const text =
      "You have two meetings, e.g. Budget at 3.5 hours. The first is at nine.\n\nDr. Osei moved the second! Anything else";
    const h = harness();
    const t = turn(h);
    await t.begin();
    for (let upTo = size; upTo < text.length; upTo += size) {
      t.write("r1", text.slice(0, upTo));
      await run(50);
    }
    t.whole("r1", text);
    if (size < 20)
      expect(h.voice.spoken[0]).toBe("You have two meetings, e.g. Budget at 3.5 hours.");
    await run(LONG);
    // The last words have no end mark: they wait for the run's end.
    expect(h.voice.spoken.join(" ")).not.toContain("Anything else");
    expect(h.session.view().phase).toBe("working");
    expect(h.speech.hearing).toBe(false);
    t.over();
    await run(LONG);
    expect(h.voice.spoken.join(" ").split(/\s+/)).toEqual(text.split(/\s+/));
    expect(h.voice.stops).toBe(0);
    expect(h.session.view().phase).toBe("listening");
    expect(h.speech.hearing).toBe(true);
    h.session.hangUp();
    // Heard whole: nothing is written of it.
    expect(h.sent).toEqual([start, said("Go"), end]);
    h.off(ended);
  },
);

it("#4658: the first finished sentence is read at once, and everything finished meanwhile as one next piece", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  t.write("r1", "Two are open.");
  expect(h.voice.spoken).toEqual([]);
  t.write("r1", "Two are open. The");
  expect(h.voice.spoken).toEqual(["Two are open."]);
  expect(h.session.view()).toMatchObject({ phase: "speaking", speaking: "r1" });
  t.write("r1", "Two are open. The first is old. The second is new. Shall");
  expect(h.voice.spoken).toHaveLength(1);
  await run(1_000);
  expect(h.voice.spoken).toEqual(["Two are open.", "The first is old. The second is new."]);
  await run(LONG);
  // Nothing more is finished: the bot works on, and nothing is listened to.
  expect(h.session.view()).toMatchObject({ phase: "working", speaking: null });
  expect(h.speech.hearing).toBe(false);
  t.whole("r1", "Two are open. The first is old. The second is new. Shall I close it?");
  expect(h.voice.spoken.at(-1)).toBe("Shall I close it?");
  t.over();
  await run(LONG);
  expect(h.voice.spoken).toHaveLength(3);
  h.session.hangUp();
  h.off(ended);
});

it("#4658: early reading stops before a list, which is only named once the run is over", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  const text = "Three are left.\n\n- One. Old\n- Two. New\n\nThat is all.\n\n- Three. Odd\n";
  for (let upTo = 1; upTo <= text.length; upTo++) t.write("r1", text.slice(0, upTo));
  t.whole("r1", text);
  await run(LONG);
  expect(h.voice.spoken).toEqual(["Three are left."]);
  t.over();
  await run(LONG);
  expect(h.voice.spoken.map((each) => each.trim().replace(/\s+/g, " "))).toEqual([
    "Three are left.",
    "I put the list in the chat. That is all.",
  ]);
  h.session.hangUp();
  expect(h.sent.at(-1)).toEqual(end);
  h.off(ended);
});

it("#4658: Stop reading ends the whole reply at its place in the record, and the next reply is read", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  t.write("r1", "One is done. Two is", 3);
  await run(1_000);
  t.write("r1", "One is done. Two is late. Three", 3);
  expect(h.voice.spoken).toEqual(["One is done.", "Two is late."]);
  await run(240);
  h.session.stopSpeaking();
  // "One is done. Two": the engine has three characters of it yet, so the rest follows.
  expect(h.sent.at(-1)).toEqual(heard(3));
  expect(h.session.view().phase).toBe("working");
  t.write("r1", "One is done. Two is late. Three is", 15);
  expect(h.sent.at(-1)).toEqual(heard(3));
  t.write("r1", "One is done. Two is late. Three is on. Four", 25);
  expect(h.sent.at(-1)).toEqual(heard(16));
  const written = h.sent.length;
  t.whole("r1", "One is done. Two is late. Three is on. Four too.");
  await run(LONG);
  expect(h.voice.spoken).toHaveLength(2);
  t.whole("r2", "Next one.");
  t.over();
  await run(LONG);
  expect(h.voice.spoken.slice(2)).toEqual(["Next one."]);
  expect(h.sent).toHaveLength(written);
  h.session.hangUp();
  expect(h.sent.at(-1)).toEqual(end);
  h.off(ended);
});

it("#4658: hanging up in a reply still being written keeps its place, exactly once the engine has it", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  const text = "One is done. Two is late. Three";
  t.write("r1", text, 5);
  await run(240);
  h.session.hangUp();
  h.off(ended);
  expect(h.sent.slice(2)).toEqual([heard(3), cut]);

  await t.begin();
  t.write("r1", text, 5);
  await run(1_000);
  h.session.hangUp();
  expect(h.sent.slice(-2)).toEqual([heard(5), cut]);
  const live = { messageId: "r1", callId: "c1", text, storedUpTo: 8 };
  const count = h.sent.length;
  h.session.settle({ replies: [], live });
  expect(h.sent).toHaveLength(count);
  h.session.settle({ replies: [reply("r1", text)] });
  h.session.settle({ replies: [reply("r1", text)] });
  expect(h.sent.slice(count)).toEqual([heard(12)]);
  h.off(ended);
});

it("#4658: hanging up between two pieces keeps how far the reply was read, and leaves to the engine whether more came", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  t.write("r1", "One is done. Two");
  await run(LONG);
  expect(h.session.view().phase).toBe("working");
  h.session.hangUp();
  expect(h.sent.slice(2)).toEqual([heard(12), end]);
  h.off(ended);
});

it("#4658: hanging up before anything was heard of a reply keeps that nothing was, but of a note", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  t.write("r1", "Two are");
  h.session.hangUp();
  expect(h.sent.slice(2)).toEqual([heard(0), end]);
  h.off(ended);

  // Whole, with no end mark, while its run goes on.
  const late = harness();
  const l = turn(late);
  await l.begin();
  l.whole("r1", "Two are open");
  expect(late.voice.spoken).toEqual([]);
  late.session.hangUp();
  expect(late.sent.slice(2)).toEqual([heard(0), end]);
  late.off(ended);

  const noted = harness();
  const n = turn(noted);
  await n.begin();
  n.whole("n1", "Looking", { progress: true });
  noted.session.mute();
  n.whole("n2", "Still looking", { progress: true });
  noted.session.hangUp();
  expect(noted.sent.slice(2)).toEqual([heard(0, "n1"), cut]);
  noted.off(ended);
});

it.each([
  ["de-DE", "Fertig."],
  ["zh-TW", "Fertig."],
  ["en-GB", `Fertig. ${NAMED_WORDS.list}`],
  ["en", `Fertig. ${NAMED_WORDS.list}`],
  [null, `Fertig. ${NAMED_WORDS.list}`],
])("#4658: a call that listens in %s says of a list: %j", async (tag, words) => {
  const h = harness({ language: () => Promise.resolve(tag) });
  const t = turn(h);
  await t.begin();
  t.whole("r1", "Fertig.\n\n- Eins\n- Zwei\n");
  t.over();
  await run(LONG);
  // With nothing to say of the list, the voice isn't started for it.
  expect(h.voice.spoken.map((each) => each.trim()).join(" ")).toBe(words);
  expect(h.voice.spoken).toHaveLength(words === "Fertig." ? 1 : 2);
  expect(h.session.view().phase).toBe("listening");
  h.session.hangUp();
  expect(h.sent.slice(2)).toEqual([end]);
  h.off(ended);
});

it("#4658: a note its program marks (Codex) is read as it comes, and one still waiting gives way to a newer note", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  const note = { progress: true } as const;
  t.whole("n1", "I'll look at the list. It is long.", note);
  expect(h.voice.spoken).toEqual(["I'll look at the list. It is long."]);
  t.whole("n2", "Two files are odd.", note);
  t.whole("n3", "I'm checking the last one.", note);
  // The one being read is finished, and only the newest waits.
  expect(h.voice.stops).toBe(0);
  await run(LONG);
  expect(h.voice.spoken.slice(1)).toEqual(["I'm checking the last one."]);
  // The answer begins while one waits: it goes too.
  t.whole("n4", "I'm nearly there with it.", note);
  t.whole("n5", "One moment.", note);
  t.write("r1", "All");
  await run(LONG);
  expect(h.voice.spoken.slice(2)).toEqual(["I'm nearly there with it."]);
  t.whole("r1", "All is well.");
  t.over();
  await run(LONG);
  expect(h.voice.spoken.slice(3)).toEqual(["All is well."]);
  h.session.hangUp();
  // What was dropped is no reply that was cut.
  expect(h.sent).toEqual([start, said("Go"), end]);
  h.off(ended);
});

it("#4658: a note known only once an action follows it (Claude Code) is dropped as the answer begins, unless it is being read", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  const first = "I'll look at the list. Then the files.";
  t.write("n1", first.slice(0, 25));
  expect(h.voice.spoken).toEqual(["I'll look at the list."]);
  t.whole("n1", first);
  t.whole("n1", first, { progress: true });
  t.whole("n2", "The list is long.");
  t.whole("n2", "The list is long.", { progress: true });
  t.write("r1", "Two are open. One");
  await run(LONG);
  // The one begun is read to its end, the one waiting never, and the answer comes next.
  expect(h.voice.spoken).toEqual(["I'll look at the list.", "Then the files.", "Two are open."]);
  t.whole("r1", "Two are open. One is old.");
  t.over();
  await run(LONG);
  expect(h.voice.spoken.slice(3)).toEqual(["One is old."]);
  h.session.hangUp();
  expect(h.sent).toEqual([start, said("Go"), end]);
  h.off(ended);
});

it("#4658: words not marked as a note count as the answer, also when more words follow them", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  t.whole("r1", "Two are open.");
  t.whole("r2", "One is old");
  t.write("r3", "The other is new. Shall");
  await run(LONG);
  expect(h.voice.spoken).toEqual(["Two are open.", "One is old", "The other is new."]);
  h.session.hangUp();
  h.off(ended);
});

it("#4658: a run that stops or fails in a reply ends its reading after the piece being read, at its place", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  t.write("r1", "One is done. Two is late. Three");
  t.breaks("r1", "One is done. Two is late. Three is");
  expect(h.voice.spoken).toEqual(["One is done. Two is late."]);
  await run(LONG);
  expect(h.voice.stops).toBe(0);
  expect(h.voice.spoken).toHaveLength(1);
  expect(h.sent.slice(2)).toEqual([heard(25)]);
  expect(h.session.view().phase).toBe("listening");
  h.session.hangUp();
  expect(h.sent.slice(3)).toEqual([end]);
  h.off(ended);

  // Between two pieces: at once.
  const between = harness();
  const b = turn(between);
  await b.begin();
  b.write("r1", "One is done. Two");
  await run(LONG);
  b.breaks("r1", "One is done. Two is late. Three");
  expect(between.voice.spoken).toHaveLength(1);
  expect(between.sent.slice(2)).toEqual([heard(12)]);
  expect(between.session.view().phase).toBe("listening");
  between.session.hangUp();
  between.off(ended);
});

it("#4658: a question that opens, and Mute, leave the finished words to be read, and nothing is listened to meanwhile", async () => {
  const h = harness();
  const t = turn(h);
  await t.begin();
  t.write("r1", "One is done. Two is late. Three");
  t.whole("r1", "One is done. Two is late. Which first?");
  t.ask(true);
  expect(h.session.view()).toMatchObject({ phase: "speaking", asking: true });
  await run(LONG);
  expect(h.voice.spoken).toEqual(["One is done. Two is late.", "Which first?"]);
  expect(h.session.view()).toMatchObject({ phase: "working", asking: true });
  expect(h.speech.microphoneOn).toBe(false);
  h.session.mute();
  t.ask(false);
  t.write("r2", "Then two it is. Now");
  await run(LONG);
  expect(h.voice.spoken.slice(2)).toEqual(["Then two it is."]);
  expect(h.session.view()).toMatchObject({ phase: "working", muted: true });
  t.whole("r2", "Then two it is. Now the rest.");
  t.over();
  await run(LONG);
  expect(h.voice.spoken.slice(3)).toEqual(["Now the rest."]);
  expect(h.speech.microphoneOn).toBe(false);
  h.session.unmute();
  expect(h.speech.hearing).toBe(true);
  h.session.hangUp();
  h.off(ended);
});

it("#4658: only the call's own reply is read while it is written, and none of a run being stopped", () => {
  const writing = (state: Run["state"], extra: Partial<Run> = {}) =>
    liveReply({
      runs: [
        {
          state,
          text: "Two are open.",
          textItemId: "r1",
          textCall: { id: "c1", storedUpTo: 3 },
          ...extra,
        } as Run,
      ],
    });
  const live = { messageId: "r1", callId: "c1", text: "Two are open.", storedUpTo: 3 };
  expect(writing("running")).toEqual(live);
  expect(writing("waiting")).toEqual(live);
  for (const state of ["stopping", "completed", "stopped", "failed"] as const)
    expect(writing(state)).toBeUndefined();
  // Typed, a routine's, or not known to be the call's yet.
  expect(writing("running", { textCall: undefined } as object)).toBeUndefined();
});

it("#4658: a reply said in another call, or to typed words, is never read while it is written", async () => {
  const h = harness();
  await h.open();
  h.session.sync({
    call: call(),
    replies: [],
    live: { messageId: "r1", callId: "c0", text: "Two are open. One", storedUpTo: 17 },
    working: true,
  });
  await run(1_000);
  expect(h.voice.spoken).toEqual([]);
  h.session.hangUp();
  h.off(ended);
});
