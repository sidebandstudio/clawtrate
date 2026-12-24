// In-memory pipes stand in for the helper's listening and voice. No test here opens a microphone,
// plays a sound or asks the system for anything.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ClawtrateBridge, SpeechEvent, VoiceEvent } from "@clawtrate/core";
import type { BrowserWindow, IpcRenderer } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCallSession,
  type CallRecord,
  type CallView,
} from "../../../packages/ui/src/call-session.ts";
import { listenCall, type CallHeard } from "../src/main/call-listen.ts";
import { callSounds, type CallSound } from "../src/main/call-sound.ts";
import { bindCall, callCheck, callsHere, type CallCheck } from "../src/main/call-window.ts";
import type { StartSpeech } from "../src/main/dictate.ts";
import { desktopCall } from "../src/preload/call.ts";
import { sandboxCalls } from "../src/setup/call.ts";

const AWAY = "This Mac was locked or went to sleep.";
const problem = { kind: "failed", message: "Speech recognition ran into a problem." };
const notStarted = { kind: "failed", message: "The microphone didn’t start." };
const granted = {
  locale: "en-US",
  onDevice: true,
  input: true,
  microphone: "authorized",
  speech: "authorized",
};

class Fake extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  kill = vi.fn(() => this.emit("close", null));
  written: string[] = [];
  /** Answer each pause and resume at once, as the helper does. */
  answers = true;
  constructor() {
    super();
    this.stdin.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().trim().split("\n")) {
        this.written.push(line);
        if (this.answers && line === "pause") this.say({ paused: true });
        if (this.answers && line === "resume") this.say({ resumed: true });
      }
    });
  }
  say(...values: unknown[]) {
    for (const value of values) this.stdout.write(JSON.stringify(value) + "\n");
  }
  get released() {
    return this.kill.mock.calls.length > 0 || this.stdin.destroyed;
  }
}

/** A `--call-probe` that answers `value` as soon as its input closes. */
function answering(value: unknown) {
  const check = new Fake();
  check.stdin.end = (() => {
    check.say(value);
    check.emit("close", 0);
    return check.stdin;
  }) as typeof check.stdin.end;
  return check;
}

function hearing({ mayAsk = true, access = granted as unknown } = {}) {
  const child = new Fake();
  const modes: string[] = [];
  const sent: CallHeard[] = [];
  const session = listenCall(
    (mode) => {
      modes.push(mode);
      return mode === "--call-probe" ? answering(access) : child;
    },
    mayAsk,
    (event) => sent.push(event),
  );
  return { child, modes, sent, session };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a call's listening on the Mac", () => {
  it("#3665: only a settled phrase is a message, and an empty one clears the caption", () => {
    const { child, modes, sent } = hearing();
    child.say({ ready: true }, { words: "How much" }, { utterance: "" }, { level: 0.5 });
    child.say({ words: "How much is" }, { utterance: "How much is free?" });
    expect(modes).toEqual(["--call-probe", "--call-listen"]);
    expect(sent).toEqual([
      { kind: "ready" },
      { kind: "words", text: "How much", final: false },
      { kind: "words", text: "", final: false },
      { kind: "level", level: 0.5 },
      { kind: "words", text: "How much is", final: false },
      { kind: "words", text: "How much is free?", final: true },
    ]);
  });

  it("#3665: only a press may have the system ask; without one, an unanswered or refused access is a refusal", () => {
    const unanswered = { ...granted, microphone: "not-determined", speech: "not-determined" };
    expect(hearing({ access: unanswered }).modes).toEqual(["--call-probe", "--call-listen"]);
    for (const [access, what] of [
      [unanswered, "microphone"],
      [{ ...granted, microphone: "denied" }, "microphone"],
      [{ ...granted, speech: "not-determined" }, "speech"],
    ] as const) {
      const { modes, sent } = hearing({ mayAsk: false, access });
      expect(modes).toEqual(["--call-probe"]);
      expect(sent).toEqual([{ kind: "refused", what }]);
    }
    expect(hearing({ mayAsk: false }).modes).toEqual(["--call-probe", "--call-listen"]);
  });

  it("#3665: a pause is reported only once the helper has gone quiet, and drops what was on its way", () => {
    const { child, sent, session } = hearing();
    child.answers = false;
    // Asked for before the microphone is on: held until it is.
    session.pause();
    expect(child.written).toEqual([]);
    child.say({ ready: true });
    expect(child.written).toEqual(["pause"]);
    child.say({ words: "Left over" }, { utterance: "Left over" }, { level: 0.9 });
    expect(sent).toEqual([{ kind: "ready" }]);
    child.say({ paused: true });
    expect(sent.splice(0)).toEqual([{ kind: "ready" }, { kind: "paused" }]);
    // On and off again before the helper answers: the first answer isn't the last pause's.
    session.resume();
    session.pause();
    child.say({ resumed: true }, { words: "The reply itself" });
    expect(sent).toEqual([]);
    child.say({ paused: true });
    expect(sent.splice(0)).toEqual([{ kind: "paused" }]);
    session.resume();
    child.say({ words: "Too soon" }, { resumed: true }, { words: "Next" });
    expect(sent).toEqual([{ kind: "resumed" }, { kind: "words", text: "Next", final: false }]);
  });

  it("#3665: a helper that doesn't go quiet, doesn't come on, or says something else ends the listening", () => {
    vi.useFakeTimers();
    const stuck = hearing();
    stuck.child.answers = false;
    stuck.child.say({ ready: true });
    stuck.session.pause();
    vi.advanceTimersByTime(1_999);
    expect(stuck.child.released).toBe(false);
    vi.advanceTimersByTime(1);
    expect(stuck.sent.at(-1)).toEqual(problem);
    expect(stuck.child.released).toBe(true);
    // The system may take as long as the person does to answer it.
    const asked = hearing({ access: { ...granted, speech: "not-determined" } });
    // With nothing to ask, on a press too, the microphone comes on or the call says it didn't.
    const others = [hearing(), hearing({ mayAsk: false })];
    vi.advanceTimersByTime(10_000);
    expect(asked.sent).toEqual([]);
    for (const { sent } of others) expect(sent).toEqual([problem]);
    asked.session.cancel();
    for (const bad of [
      { paused: true },
      { resumed: true },
      { ready: true },
      { utterance: 4 },
      { utterance: "ok", more: 1 },
      { final: "ok" },
      { level: 2 },
      [],
    ]) {
      const { child, sent } = hearing();
      child.say({ ready: true }, bad, { words: "late" });
      expect(sent).toEqual([{ kind: "ready" }, problem]);
      expect(child.released).toBe(true);
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#3665: letting go stops the helper at once, also during its check, and nothing later is heard", () => {
    const { child, sent, session } = hearing();
    child.say({ ready: true });
    session.cancel();
    child.say({ utterance: "late" });
    expect(child.released).toBe(true);
    expect(sent).toEqual([{ kind: "ready" }]);
    const check = new Fake();
    const start = vi.fn(() => check);
    listenCall(start, true, (event) => sent.push(event)).cancel();
    check.say(granted);
    check.emit("close", 0);
    expect(start).toHaveBeenCalledExactlyOnceWith("--call-probe");
    expect(check.kill).toHaveBeenCalledOnce();
    expect(sent).toHaveLength(1);
  });
});

describe("the launch's check for calls", () => {
  it("#3665: finds calls only where this Mac recognizes speech and has a voice, asking for nothing; a microphone can come later", async () => {
    const able = { available: true };
    for (const [access, voice, offered] of [
      [granted, able, true],
      [{ ...granted, microphone: "not-determined", speech: "denied" }, able, true],
      [{ ...granted, input: false }, able, true],
      [{ ...granted, onDevice: false }, able, false],
      [granted, { available: false }, false],
      ["?", able, false],
    ] as const) {
      const modes: string[] = [];
      const start: StartSpeech = (mode) => {
        modes.push(mode);
        const child = new Fake();
        queueMicrotask(() => {
          child.say(mode === "--voice" ? voice : access);
          child.emit("close", 0);
        });
        return child;
      };
      const found = await callsHere(start, new AbortController().signal);
      expect(found !== null, JSON.stringify([access, voice])).toBe(offered);
      expect(modes).toEqual(["--call-probe", "--voice"]);
    }
  });

  it("#3665: quitting during its checks ends both, and it offers no calls", async () => {
    const started: Fake[] = [];
    const quit = new AbortController();
    const found = callsHere(() => {
      started.push(new Fake());
      return started.at(-1)!;
    }, quit.signal);
    quit.abort();
    expect(await found).toBeNull();
    expect(started.map((child) => child.released)).toEqual([true, true]);
  });

  it("#3665: a window that is up before the check ends shows Call once it has passed, and nothing checks before a window is shown", async () => {
    const modes: string[] = [];
    const held: Fake[] = [];
    const start: StartSpeech = (mode) => {
      modes.push(mode);
      held.push(new Fake());
      return held.at(-1)!;
    };
    const page = bound(callCheck(start, new AbortController().signal), false);
    const told = vi.fn();
    page.speech.offered!.subscribe(told);
    expect(modes).toEqual([]);
    page.win.isVisible = () => true;
    page.win.emit("show");
    expect(modes).toEqual(["--call-probe", "--voice"]);
    // The window is up, and Call waits for the check.
    await Promise.resolve();
    expect(page.speech.offered!.on()).toBe(false);
    const [probe, voice] = held;
    voice!.say({ available: true });
    voice!.emit("close", 0);
    probe!.say(granted);
    probe!.emit("close", 0);
    await vi.waitFor(() => expect(page.speech.offered!.on()).toBe(true));
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("#3665: a Mac that can't recognize the language on the device or has no voice never offers Call, and no press starts one", async () => {
    for (const can of ["language", "voice"] as const) {
      const helper = launchHelper();
      if (can === "language") helper.allow({ ...granted, onDevice: false });
      else helper.voiced({ available: false });
      const calls = callCheck(helper.start, new AbortController().signal);
      const page = bound(calls);
      const told = vi.fn();
      page.speech.offered!.subscribe(told);
      expect(await calls.ask()).toBe(false);
      await Promise.resolve();
      expect(page.speech.offered!.on()).toBe(false);
      expect(told).not.toHaveBeenCalled();
      const report = heard();
      page.speech.listen(report);
      page.renderer.send("clawtrate:call", "start", 7);
      page.renderer.send("clawtrate:call", "speak", 8, "Hello", null, 1);
      expect(report.mock.calls).toEqual([[notStarted]]);
      expect(helper.ears).toHaveLength(0);
      expect(helper.mouths).toHaveLength(0);
      expect(page.awake).not.toHaveBeenCalled();
    }
  });

  it("#3665: one check in a launch, for a second window and a reloaded page too", async () => {
    const helper = launchHelper();
    const calls = callCheck(helper.start, new AbortController().signal);
    const first = bound(calls);
    first.speech.offered!.subscribe(() => {});
    first.speech.offered!.subscribe(() => {});
    await vi.waitFor(() => expect(first.speech.offered!.on()).toBe(true));
    const again = desktopCall(first.renderer as unknown as IpcRenderer, () => true);
    again.speech.offered!.subscribe(() => {});
    const second = bound(calls);
    second.speech.offered!.subscribe(() => {});
    await vi.waitFor(() => expect(second.speech.offered!.on()).toBe(true));
    expect(again.speech.offered!.on()).toBe(true);
    expect(helper.modes).toEqual(["--call-probe", "--voice"]);
  });

  it("#4658: a call listens for the language chosen when it was pressed until it is over, also after an unmute, and the next call for the one chosen since", async () => {
    const helper = launchHelper();
    let chosen: string | null = null;
    const given: unknown[] = [];
    const start: StartSpeech = (...args) => {
      given.push(args);
      return helper.start(args[0]);
    };
    const calls = callCheck(start, new AbortController().signal, () => chosen);
    const page = bound(calls);
    page.speech.offered!.subscribe(() => {});
    await vi.waitFor(() => expect(page.speech.offered!.on()).toBe(true));
    expect(given).toEqual([["--call-probe"], ["--voice"]]);
    chosen = "de-DE";
    page.speech.listen(heard()).cancel();
    chosen = "fr-FR";
    page.speech.listen(heard());
    page.speech.over!();
    page.speech.listen(heard());
    page.speech.over!();
    chosen = null;
    page.speech.listen(heard());
    expect(given.slice(2)).toEqual([
      ["--call-probe", "de-DE"],
      ["--call-listen", "de-DE"],
      ["--call-probe", "de-DE"],
      ["--call-listen", "de-DE"],
      ["--call-probe", "fr-FR"],
      ["--call-listen", "fr-FR"],
      ["--call-probe"],
      ["--call-listen"],
    ]);
  });

  it("#4658: Call stays when the chosen language is gone, and its press says so and opens no microphone", async () => {
    const helper = launchHelper();
    helper.allow({ ...granted, locale: "de-DE", onDevice: false });
    const page = bound(callCheck(helper.start, new AbortController().signal, () => "de-DE"));
    page.speech.offered!.subscribe(() => {});
    await vi.waitFor(() => expect(page.speech.offered!.on()).toBe(true));
    const report = heard();
    page.speech.listen(report);
    expect(report.mock.calls).toEqual([
      [
        {
          kind: "failed",
          message: "This Mac can’t recognize German (Germany). Choose another language.",
          language: true,
        },
      ],
    ]);
    expect(helper.ears).toHaveLength(0);
  });

  it("#4658: a Mac that doesn't recognize its own language offers Call once another is chosen, and one that offers it isn't checked again", async () => {
    const helper = launchHelper();
    helper.allow({ ...granted, onDevice: false });
    const page = bound(callCheck(helper.start, new AbortController().signal));
    page.speech.offered!.subscribe(() => {});
    await vi.waitFor(() => expect(helper.modes).toHaveLength(2));
    expect(page.speech.offered!.on()).toBe(false);
    helper.allow(granted);
    page.host.recheck();
    await vi.waitFor(() => expect(page.speech.offered!.on()).toBe(true));
    page.host.recheck();
    await Promise.resolve();
    expect(page.speech.offered!.on()).toBe(true);
    expect(helper.modes).toHaveLength(4);
  });

  it("#3665: only a Mac setup sandbox with the test switch gets the stand-in for a call", () => {
    expect(sandboxCalls("darwin", "production", true)).toBeUndefined();
    expect(sandboxCalls("darwin", "refused", true)).toBeUndefined();
    expect(sandboxCalls("darwin", "sandbox", false)).toBeUndefined();
    expect(sandboxCalls("win32", "sandbox", true)).toBeUndefined();
    expect(sandboxCalls("darwin", "sandbox", true)).toBeTypeOf("function");
  });
});

/** A launch's helper: the check's probe and voice answer at once, then a call's ears and mouths. */
function launchHelper() {
  const ears: Fake[] = [];
  const mouths: Fake[] = [];
  const modes: string[] = [];
  let access: unknown = granted;
  let voice: unknown = { available: true };
  const start: StartSpeech = (mode) => {
    modes.push(mode);
    if (mode === "--call-probe") return answering(access);
    const child = new Fake();
    if (mode === "--voice")
      queueMicrotask(() => {
        child.say(voice);
        child.emit("close", 0);
      });
    else if (mode === "--speak") mouths.push(child);
    else ears.push(child);
    return child;
  };
  return {
    ears,
    mouths,
    modes,
    start,
    allow: (value: unknown) => {
      access = value;
    },
    voiced: (value: unknown) => {
      voice = value;
    },
  };
}

/** A window and its page on the real handlers, with synchronous delivery in both directions. */
function bound(calls: CallCheck, visible = true) {
  const ipc = new EventEmitter();
  const renderer = Object.assign(new EventEmitter(), {
    send(channel: string, ...args: unknown[]) {
      ipc.emit(channel, event, ...args);
    },
  });
  const contents = Object.assign(new EventEmitter(), {
    ipc,
    isDestroyed: () => false,
    send: (channel: string, ...args: unknown[]) => renderer.emit(channel, {}, ...args),
  });
  const event = {
    sender: contents,
    reply: (channel: string, ...args: unknown[]) => renderer.emit(channel, {}, ...args),
  };
  const win = Object.assign(new EventEmitter(), {
    webContents: contents,
    isFocused: () => true,
    isVisible: (): boolean => visible,
    isMinimized: () => false,
  });
  const open = vi.fn(async (_url: string) => {});
  const awake = vi.fn();
  const dictating = vi.fn((): boolean => false);
  const sound = vi.fn((_which: CallSound) => {});
  const times = vi.fn((_line: string) => {});
  let current = true;
  let quitting = false;
  const host = bindCall(
    win as unknown as BrowserWindow,
    calls,
    (incoming) => () => incoming === (event as unknown) && current,
    () => quitting,
    open,
    awake,
    dictating,
    sound,
    times,
  );
  const pressed = vi.fn((): boolean => true);
  const page = desktopCall(renderer as unknown as IpcRenderer, pressed);
  return {
    ...page,
    contents,
    event,
    renderer,
    win,
    host,
    open,
    awake,
    dictating,
    sound,
    times,
    pressed,
    navigate: () => {
      current = false;
    },
    quit: () => {
      quitting = true;
    },
  };
}

/** A shown window whose page has asked, and been told, that this Mac can hold a call. */
async function windowCheck() {
  const helper = launchHelper();
  const shown = bound(callCheck(helper.start, new AbortController().signal));
  shown.speech.offered!.subscribe(() => {});
  await vi.waitFor(() => expect(shown.speech.offered!.on()).toBe(true));
  return { ...shown, ...helper };
}

type Check = Awaited<ReturnType<typeof windowCheck>>;
const heard = () => vi.fn<(event: SpeechEvent) => void>();
const read = () => vi.fn<(event: VoiceEvent) => void>();
const settings = { voice: null, pace: 1 };

/** The interface's own call session, on the window's speech and voice. */
function called({ speech, voice }: Pick<Check, "speech" | "voice">) {
  const sent: unknown[] = [];
  let view: CallView | undefined;
  const invoke = (command: { type: string }) => {
    sent.push(command);
    return Promise.resolve(
      command.type === "startCall"
        ? { callId: "c1" }
        : command.type === "sendSpoken"
          ? { messageId: `m${sent.length}` }
          : undefined,
    );
  };
  const session = createCallSession({
    key: "k",
    speech,
    voice,
    invoke: invoke as unknown as ClawtrateBridge["invoke"],
    onChange: (next) => {
      view = next;
    },
  });
  const replies: CallRecord["replies"][number][] = [];
  const sync = (record: Partial<CallRecord>) =>
    session.sync({
      call: { id: "c1", startedAt: 1, ended: null } as unknown as CallRecord["call"],
      replies: [...replies],
      working: false,
      ...record,
    });
  /** The bot's stored reply on this call. */
  const answer = (id: string, text: string) => {
    replies.push({
      id,
      messageId: id,
      role: "assistant",
      callId: "c1",
      timestamp: 1,
      model: null,
      blocks: [{ kind: "text", text }],
    });
    sync({});
  };
  return { session, sent, view: () => view, sync, answer };
}

describe("the call's sounds", () => {
  it("#4658: one plays as listening begins and goes on, one as words are taken, only once nothing more is heard, and none while muted", async () => {
    const check = await windowCheck();
    const { ears, mouths, sound } = check;
    const { session, sync, answer, view } = called(check);
    const played = () => sound.mock.calls.splice(0).map(([which]) => which);
    session.start();
    expect(played()).toEqual([]);
    const ear = ears[0]!;
    ear.say({ ready: true });
    expect(played()).toEqual(["listening"]);
    await vi.waitFor(() => expect(view()).toMatchObject({ phase: "listening" }));
    ear.answers = false;
    ear.say({ words: "Ask" }, { utterance: "Ask" });
    expect(ear.written.at(-1)).toBe("pause");
    expect(played()).toEqual([]);
    ear.say({ paused: true });
    expect(played()).toEqual(["taken"]);
    sync({ working: true });
    answer("r1", "Answer");
    mouths[0]!.say({ done: true });
    expect(ear.written.at(-1)).toBe("resume");
    expect(played()).toEqual([]);
    ear.say({ resumed: true });
    expect(played()).toEqual(["listening"]);
    // A reply that comes while the person talks pauses them: nothing of theirs was taken.
    ear.answers = true;
    ear.say({ words: "And" });
    answer("r2", "One more");
    expect(played()).toEqual([]);
    session.mute();
    mouths[1]!.say({ done: true });
    expect(view()).toMatchObject({ phase: "listening", muted: true });
    expect(played()).toEqual([]);
    session.unmute();
    expect(played()).toEqual([]);
    ears[1]!.say({ ready: true });
    expect(played()).toEqual(["listening"]);
    session.hangUp();
    expect(played()).toEqual([]);
  });

  it("#4658: a microphone that comes on while it is to stay quiet begins no listening", async () => {
    const { ears, sound, speech } = await windowCheck();
    const listening = speech.listen(heard());
    listening.pause(() => {});
    ears[0]!.say({ ready: true });
    expect(sound).not.toHaveBeenCalled();
    listening.resume();
    expect(sound.mock.calls).toEqual([["listening"]]);
    listening.cancel();
  });

  it("#4658: they are the Mac's own, and none plays with its interface sound effects off", () => {
    const run = vi.fn((_file: string) => {});
    for (const effects of ["", "1", "0"]) callSounds(() => effects, run)("listening");
    callSounds(() => "", run)("taken");
    expect(run.mock.calls.map(([file]) => file)).toEqual([
      "/System/Library/Sounds/Tink.aiff",
      "/System/Library/Sounds/Tink.aiff",
      "/System/Library/Sounds/Pop.aiff",
    ]);
  });

  it("#4658: the wait from the last word to the first sound and sentence is told once for each thing said, with no words", async () => {
    vi.useFakeTimers();
    const helper = launchHelper();
    const check = bound(callCheck(helper.start, new AbortController().signal));
    check.speech.offered!.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    const { session, sync, answer } = called(check);
    session.start();
    const ear = helper.ears[0]!;
    ear.say({ ready: true });
    await vi.advanceTimersByTimeAsync(0);
    for (const turn of [0, 1]) {
      ear.say({ words: "What" });
      await vi.advanceTimersByTimeAsync(300);
      ear.say({ words: "What now" });
      await vi.advanceTimersByTimeAsync(1_200);
      ear.say({ utterance: "What now" });
      sync({ working: true });
      await vi.advanceTimersByTimeAsync(800);
      answer(`r${turn}`, "Secret words here");
      helper.mouths[turn]!.say({ spoken: 6 }, { spoken: 12 }, { done: true });
      expect(check.times.mock.calls).toHaveLength(turn + 1);
    }
    expect(check.times.mock.calls).toEqual(
      Array(2).fill(["After the last word: first sound 1200 ms, first sentence 2000 ms"]),
    );
    session.hangUp();
  });
});

describe("the call's window", () => {
  it("#3665: a call of several turns hears, goes quiet, reads the reply, and hears again on one microphone", async () => {
    const check = await windowCheck();
    const { ears, mouths, awake } = check;
    const { session, sent, view, answer, sync } = called(check);
    session.start();
    expect(awake.mock.calls).toEqual([[true]]);
    const ear = ears[0]!;
    ear.say({ ready: true });
    await vi.waitFor(() => expect(view()).toMatchObject({ phase: "listening" }));
    for (const turn of [1, 2]) {
      ear.say({ words: `Ask ${turn}` }, { utterance: `Ask ${turn}` });
      expect(sent.at(-1)).toMatchObject({ type: "sendSpoken", text: `Ask ${turn}` });
      expect(ear.written.at(-1)).toBe("pause");
      sync({ working: true });
      answer(`r${turn}`, `Answer ${turn}`);
      const mouth = mouths[turn - 1]!;
      expect(mouth.written).toEqual([JSON.stringify({ text: `Answer ${turn}`, ...settings })]);
      // Whatever the microphone picked up of the reply goes nowhere.
      ear.say({ utterance: `Answer ${turn}` });
      mouth.say({ done: true });
      expect(ear.written.at(-1)).toBe("resume");
      expect(view()).toMatchObject({ phase: "listening" });
    }
    expect(ears).toHaveLength(1);
    expect(sent).toHaveLength(3);
    session.hangUp();
    expect(ear.released).toBe(true);
    expect(sent.at(-1)).toMatchObject({ type: "endCall", callId: "c1" });
    expect(awake.mock.calls).toEqual([[true], [false]]);
  });

  it("#3665: the microphone first opens on a press of Call; in that call it comes back after a mute or a card", async () => {
    const check = await windowCheck();
    const { ears, pressed, speech, renderer, awake } = check;
    pressed.mockReturnValue(false);
    const report = heard();
    speech.listen(report);
    expect(report.mock.calls).toEqual([[notStarted]]);
    // Past the preload too: no call is on, so there is nothing to come back to.
    renderer.send("clawtrate:call", "listen", 1);
    renderer.send("clawtrate:call", "speak", 2, "Hello", null, 1);
    expect(ears).toHaveLength(0);
    expect(check.mouths).toHaveLength(0);
    expect(awake).not.toHaveBeenCalled();

    pressed.mockReturnValueOnce(true);
    const { session, view, sync } = called(check);
    session.start();
    ears[0]!.say({ ready: true });
    await vi.waitFor(() => expect(view()).toMatchObject({ phase: "listening" }));
    session.mute();
    expect(ears[0]!.released).toBe(true);
    session.unmute();
    expect(ears).toHaveLength(2);
    sync({ asking: true });
    expect(ears[1]!.released).toBe(true);
    sync({ asking: false });
    expect(ears).toHaveLength(3);
    // Access taken back meanwhile: the listening's own refusal ends the call.
    session.mute();
    session.unmute();
    expect(ears).toHaveLength(4);
    ears[3]!.say({ refused: "microphone" });
    await vi.waitFor(() =>
      expect(view()).toEqual({ phase: "off", line: { kind: "refused", what: "microphone" } }),
    );
    // The call is over: the microphone needs a press again.
    speech.listen(report);
    expect(report).toHaveBeenCalledTimes(2);
    expect(ears).toHaveLength(4);
  });

  it("#4658: once a call's microphone was on, it comes back at once after Unmute and after a card, with no second check", async () => {
    const helper = launchHelper();
    // The launch's check and the press's answer; every check after them never would.
    let checks = 0;
    const start: StartSpeech = (mode, ...language) =>
      mode === "--call-probe" && ++checks > 2 ? new Fake() : helper.start(mode, ...language);
    const page = bound(callCheck(start, new AbortController().signal));
    page.speech.offered!.subscribe(() => {});
    await vi.waitFor(() => expect(page.speech.offered!.on()).toBe(true));
    const { session, view, sync } = called(page);
    session.start();
    helper.ears[0]!.say({ ready: true });
    await vi.waitFor(() => expect(view()).toMatchObject({ phase: "listening", ready: true }));
    session.mute();
    session.unmute();
    expect(helper.ears).toHaveLength(2);
    helper.ears[1]!.say({ ready: true });
    await vi.waitFor(() => expect(view()).toMatchObject({ muted: false, ready: true }));
    sync({ asking: true });
    sync({ asking: false });
    expect(helper.ears).toHaveLength(3);
    helper.ears[2]!.say({ ready: true });
    await vi.waitFor(() => expect(view()).toMatchObject({ asking: false, ready: true }));
    expect(checks).toBe(2);
    // The next call checks again before its first listening.
    session.hangUp();
    session.start();
    expect(checks).toBe(3);
    expect(helper.ears).toHaveLength(3);
    session.hangUp();
  });

  it("#3665: a covered, hidden or minimized window keeps its call", async () => {
    const check = await windowCheck();
    const report = heard();
    check.speech.listen(report);
    check.ears[0]!.say({ ready: true });
    for (const name of ["blur", "hide", "minimize", "restore"]) check.win.emit(name);
    check.win.isVisible = () => false;
    check.ears[0]!.say({ utterance: "Still here" });
    expect(check.ears[0]!.released).toBe(false);
    expect(report).toHaveBeenLastCalledWith({ kind: "words", text: "Still here", final: true });
    // A press can't come from a window nobody sees.
    check.speech.over!();
    check.speech.listen(report);
    expect(report).toHaveBeenLastCalledWith(notStarted);
    expect(check.ears).toHaveLength(1);
  });

  it("#3665: locking the Mac ends the call and says so, also while muted or while a reply is read", async () => {
    for (const when of ["listening", "muted", "reading"] as const) {
      const check = await windowCheck();
      const { ears, mouths, host, awake } = check;
      // With no call on it is nothing.
      host.stop(AWAY);
      expect(host.going()).toBe(false);
      const { session, sent, view, answer } = called(check);
      session.start();
      ears[0]!.say({ ready: true });
      await vi.waitFor(() => expect(view()).toMatchObject({ phase: "listening" }));
      if (when === "muted") session.mute();
      if (when === "reading") {
        ears[0]!.say({ utterance: "Tell me" });
        answer("r1", "Once upon a time");
        mouths[0]!.say({ spoken: 4 });
      }
      // On all the while: Connect waits for it (#4124).
      expect(host.going()).toBe(true);
      host.stop(AWAY);
      expect(host.going()).toBe(false);
      expect(view()).toEqual({ phase: "off", line: { kind: "failed", message: AWAY } });
      expect(ears.every((ear) => ear.released)).toBe(true);
      expect(mouths.every((mouth) => mouth.released)).toBe(true);
      expect(awake.mock.calls).toEqual([[true], [false]]);
      expect(sent.at(-1)).toMatchObject({ type: "endCall", callId: "c1" });
      if (when === "reading")
        expect(sent.at(-2)).toMatchObject({ type: "heard", messageId: "r1", upTo: 4 });
    }
  });

  it("#3665: a window that hangs lets go of the microphone and stops the voice at once, and says so", async () => {
    const check = await windowCheck();
    const { ears, mouths, awake } = check;
    const { session, view, answer } = called(check);
    session.start();
    ears[0]!.say({ ready: true });
    await vi.waitFor(() => expect(view()).toMatchObject({ phase: "listening" }));
    ears[0]!.say({ utterance: "Tell me" });
    answer("r1", "Once upon a time");
    mouths[0]!.say({ spoken: 4 });
    check.win.emit("unresponsive");
    expect(ears.every((ear) => ear.released)).toBe(true);
    expect(mouths.every((mouth) => mouth.released)).toBe(true);
    expect(awake.mock.calls).toEqual([[true], [false]]);
    expect(view()).toEqual({
      phase: "off",
      line: { kind: "failed", message: "Clawtrate stopped responding." },
    });
  });

  it("#3665: quitting stops both and ends the call, and nothing starts after it", async () => {
    const check = await windowCheck();
    const { session, sent, view } = called(check);
    session.start();
    check.ears[0]!.say({ ready: true });
    await vi.waitFor(() => expect(view()).toMatchObject({ phase: "listening" }));
    check.quit();
    check.host.stop(null);
    expect(check.ears[0]!.released).toBe(true);
    expect(view()).toEqual({ phase: "off", line: { kind: "ended" } });
    expect(sent.at(-1)).toMatchObject({ type: "endCall" });
    session.start();
    expect(check.ears).toHaveLength(1);
    expect(view()).toEqual({ phase: "off", line: notStarted });
  });

  it("#3665: closing, reloading or losing the page lets go of the microphone and stops the voice", async () => {
    for (const name of ["closed", "destroyed", "render-process-gone", "did-start-navigation"]) {
      const check = await windowCheck();
      const report = heard();
      const said = read();
      check.speech.listen(report);
      check.voice.speak("A reply", settings, said);
      check.contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
      expect(check.ears[0]!.released).toBe(false);
      const on = name === "closed" ? check.win : check.contents;
      on.emit(name, { isMainFrame: true, isSameDocument: false });
      check.ears[0]!.say({ ready: true });
      check.mouths[0]!.say({ done: true });
      expect(check.ears[0]!.released).toBe(true);
      expect(check.mouths[0]!.released).toBe(true);
      expect(report).not.toHaveBeenCalled();
      expect(said).not.toHaveBeenCalled();
      expect(check.awake).toHaveBeenLastCalledWith(false);
    }
  });

  it("#3665: only the document that started the call hears it or controls it", async () => {
    const check = await windowCheck();
    const { contents, event, ears, renderer, speech } = check;
    contents.ipc.emit("clawtrate:call", { ...event }, "start", 1);
    renderer.send("clawtrate:call", "start", "bad");
    expect(ears).toHaveLength(0);
    const report = heard();
    speech.listen(report);
    contents.ipc.emit("clawtrate:call", { ...event }, "over");
    renderer.send("clawtrate:call", "cancel", 99);
    expect(ears[0]!.released).toBe(false);
    check.navigate();
    ears[0]!.say({ ready: true });
    expect(report).not.toHaveBeenCalled();
    expect(ears[0]!.released).toBe(true);
  });

  it("#3665: a stopped reading reports how far it was heard, and its late words go nowhere", async () => {
    const check = await windowCheck();
    check.speech.listen(heard());
    const [first, second] = [read(), read()];
    const one = check.voice.speak("One two three", settings, first);
    check.mouths[0]!.say({ spoken: 3 });
    expect(one.stop()).toBe(3);
    expect(check.mouths[0]!.released).toBe(true);
    const two = check.voice.speak("Four", settings, second);
    check.mouths[0]!.say({ spoken: 7 }, { done: true });
    one.stop();
    expect(check.mouths[1]!.released).toBe(false);
    check.mouths[1]!.say({ done: true });
    expect(first.mock.calls).toEqual([[{ kind: "spoken", upTo: 3 }]]);
    expect(second.mock.calls).toEqual([[{ kind: "done" }]]);
    expect(one.stop()).toBe(3);
    expect(two.stop()).toBe(4);
  });

  it("#3665: a refusal opens only its own settings pane", async () => {
    const check = await windowCheck();
    check.speech.openSettings!("speech");
    check.speech.listen(heard());
    check.ears[0]!.say({ refused: "speech" });
    check.speech.over!();
    check.speech.openSettings!("microphone");
    check.speech.openSettings!("speech");
    check.renderer.send("clawtrate:call", "settings", "https://example.invalid");
    expect(check.open.mock.calls).toEqual([
      ["x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"],
    ]);
  });
});

describe("Settings' voices and their sample", () => {
  const listing = (helper: ReturnType<typeof launchHelper>, line: unknown): StartSpeech => {
    return (mode) => {
      if (mode !== "--voices") return helper.start(mode);
      const child = new Fake();
      queueMicrotask(() => {
        child.say(line);
        child.emit("close", 0);
      });
      return child;
    };
  };
  const shown = async (line: unknown = { voices: ["Ava", "Tom"] }) => {
    const helper = launchHelper();
    const page = bound(callCheck(listing(helper, line), new AbortController().signal));
    page.speech.offered!.subscribe(() => {});
    await vi.waitFor(() => expect(page.speech.offered!.on()).toBe(true));
    return { ...page, ...helper };
  };

  it("#4658: the page gets this Mac's voices, or hears that they couldn't be read", async () => {
    expect(await (await shown()).voice.voices!()).toEqual(["Ava", "Tom"]);
    await expect((await shown("?")).voice.voices!()).rejects.toThrow(
      "The voices couldn’t be read.",
    );
  });

  it("#4658: a sample is read with no call and no microphone, in the chosen voice and speed, and stops at once", async () => {
    const page = await shown();
    const report = read();
    const playing = page.voice.sample!("A sample.", { voice: "Ava", pace: 1.15 }, report);
    const mouth = page.mouths[0]!;
    expect(mouth.written).toEqual([
      JSON.stringify({ text: "A sample.", voice: "Ava", pace: 1.15 }),
    ]);
    playing.stop();
    expect(mouth.stdin.destroyed).toBe(true);
    page.voice.sample!("A sample.", settings, report);
    page.mouths[1]!.say({ done: true });
    expect(report.mock.calls).toEqual([[{ kind: "done" }]]);
    expect(page.ears).toHaveLength(0);
    expect(page.awake).not.toHaveBeenCalled();
  });

  it("#4658: a call ends a sample before its microphone opens, and none plays while the call is on", async () => {
    const page = await shown();
    page.voice.sample!("A sample.", settings, read());
    page.speech.listen(heard());
    expect(page.mouths[0]!.stdin.destroyed).toBe(true);
    const report = read();
    page.voice.sample!("A sample.", settings, report);
    expect(page.mouths).toHaveLength(1);
    expect(report.mock.calls).toEqual([
      [{ kind: "failed", message: "The sample can’t play during a call." }],
    ]);
  });

  it("#4658: a sample asked for while a reply is read leaves the call as it is: the reply ends, and only then the microphone hears again", async () => {
    const page = await shown();
    const { session, view, answer } = called(page);
    session.start();
    const ear = page.ears[0]!;
    ear.say({ ready: true });
    await vi.waitFor(() => expect(view()).toMatchObject({ phase: "listening" }));
    ear.say({ utterance: "Tell me" });
    answer("r1", "Once upon a time");
    const mouth = page.mouths[0]!;
    page.voice.sample!("A sample.", settings, read()).stop();
    // Past the preload too.
    page.renderer.send("clawtrate:call", "sample", 99, "A sample.", null, 1);
    expect(page.mouths).toHaveLength(1);
    expect(mouth.released).toBe(false);
    expect(view()).toMatchObject({ phase: "speaking" });
    expect(ear.written.at(-1)).toBe("pause");
    mouth.say({ done: true });
    expect(view()).toMatchObject({ phase: "listening" });
    expect(ear.written.at(-1)).toBe("resume");
    session.hangUp();
  });

  it("#4658: no sample plays while the person dictates, and one that plays ends as dictation begins", async () => {
    const page = await shown();
    page.dictating.mockReturnValue(true);
    const refused = read();
    page.voice.sample!("A sample.", settings, refused);
    expect(page.mouths).toHaveLength(0);
    expect(refused.mock.calls).toEqual([
      [{ kind: "failed", message: "The sample can’t play right now." }],
    ]);
    page.dictating.mockReturnValue(false);
    const report = read();
    page.voice.sample!("A sample.", settings, report);
    page.host.stopSample();
    expect(page.mouths[0]!.stdin.destroyed).toBe(true);
    expect(report.mock.calls).toEqual([[{ kind: "done" }]]);
  });

  it("#4658: locking the Mac or reloading the page ends a sample, and the page is told of the first", async () => {
    const page = await shown();
    const report = read();
    page.voice.sample!("A sample.", settings, report);
    page.host.stop(AWAY);
    expect(page.mouths[0]!.stdin.destroyed).toBe(true);
    expect(report.mock.calls).toEqual([[{ kind: "done" }]]);
    page.voice.sample!("A sample.", settings, read());
    page.contents.emit("did-navigate");
    expect(page.mouths[1]!.stdin.destroyed).toBe(true);
  });
});
