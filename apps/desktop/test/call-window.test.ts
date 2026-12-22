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
import { listenCall, type CallReport } from "../src/main/call-listen.ts";
import { macVoice } from "../src/main/call-voice.ts";
import { bindCall } from "../src/main/call-window.ts";
import { desktopCall } from "../src/preload/call.ts";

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
  const sent: CallReport[] = [];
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
    expect(sent).toEqual([{ kind: "words", text: "Next", final: false }]);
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

// The real handlers on both sides, with synchronous delivery in both directions.
async function windowCheck() {
  const ears: Fake[] = [];
  const mouths: Fake[] = [];
  let access: unknown = granted;
  const voice = await macVoice((mode) => {
    const child = new Fake();
    if (mode === "--voice")
      queueMicrotask(() => {
        child.say({ available: true });
        child.emit("close", 0);
      });
    else mouths.push(child);
    return child;
  }, new AbortController().signal);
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
    isVisible: (): boolean => true,
    isMinimized: () => false,
  });
  const open = vi.fn(async (_url: string) => {});
  const awake = vi.fn();
  let current = true;
  let quitting = false;
  const host = bindCall(
    win as unknown as BrowserWindow,
    {
      listen: (mode) => {
        if (mode === "--call-probe") return answering(access);
        ears.push(new Fake());
        return ears.at(-1)!;
      },
      voice: voice!,
    },
    (incoming) => () => incoming === (event as unknown) && current,
    () => quitting,
    open,
    awake,
  );
  const pressed = vi.fn((): boolean => true);
  const page = desktopCall(renderer as unknown as IpcRenderer, pressed);
  return {
    ...page,
    ears,
    mouths,
    contents,
    event,
    renderer,
    win,
    host,
    open,
    awake,
    pressed,
    allow: (value: unknown) => {
      access = value;
    },
    navigate: () => {
      current = false;
    },
    quit: () => {
      quitting = true;
    },
  };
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

  it("#3665: the microphone first opens on a press of Call; in that call it comes back after a mute or a card, and never asks", async () => {
    const check = await windowCheck();
    const { ears, pressed, speech, renderer, allow, awake } = check;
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
    // Access taken back meanwhile: a refusal, and still no question from the system.
    session.mute();
    allow({ ...granted, microphone: "not-determined" });
    session.unmute();
    expect(ears).toHaveLength(3);
    expect(view()).toEqual({ phase: "off", line: { kind: "refused", what: "microphone" } });
    // The call is over: the microphone needs a press again.
    speech.listen(report);
    expect(report).toHaveBeenCalledTimes(2);
    expect(ears).toHaveLength(3);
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
      host.stop(AWAY);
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
