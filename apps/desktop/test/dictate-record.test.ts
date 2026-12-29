// Dictate with a speech service, in the main process and its window: the helper is a stand-in, and
// so is what sends. No microphone, no service and no real key.
import type { SpeechServiceId, SpeechWith } from "@clawtrate/core";
import type { BrowserWindow, IpcRenderer } from "electron";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDictation } from "../../../packages/ui/src/dictation.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { NOTHING_HEARD, record, type Send } from "../src/main/dictate-record.ts";
import { bindDictate } from "../src/main/dictate-window.ts";
import type { Report } from "../src/main/dictate.ts";
import {
  requestsWith,
  type Answer,
  type Carry,
  type Recording,
} from "../src/main/speech-request.ts";
import { speechServices } from "../src/main/speech-services.ts";
import { desktopSpeech } from "../src/preload/dictate.ts";

class Fake extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  kill = vi.fn(() => this.emit("close", null));
  say(value: unknown) {
    this.stdout.write(JSON.stringify(value) + "\n");
  }
}
const PROBE = {
  locale: "xx",
  // A service listens: this Mac needs no recognizer for the language.
  onDevice: false,
  input: true,
  microphone: "authorized",
  speech: "denied",
};
/** The check, answering `value` as its input closes. */
function probe(value: unknown = PROBE) {
  const check = new Fake();
  check.stdin.end = (() => {
    check.say(value);
    check.emit("close", 0);
    return check.stdin;
  }) as typeof check.stdin.end;
  return check;
}
/** `ms` of sound. */
const sound = (ms: number, value = 7) => ({
  sound: Buffer.alloc((ms / 1000) * 32_000, value).toString("base64"),
});
const settled = () => new Promise<void>((done) => setImmediate(done));

/** Each send waits for the test's answer. */
function service() {
  const sends: { recording: Recording; signal: AbortSignal; answer(with_: Answer): void }[] = [];
  const send: Send = (recording, signal) =>
    new Promise((answer) => sends.push({ recording, signal, answer }));
  return { sends, send };
}

function recording({ maxBytes, value }: { maxBytes?: number; value?: unknown } = {}) {
  const child = new Fake();
  const modes: string[] = [];
  const sent: Report[] = [];
  const kept: (Recording | null)[] = [];
  const { sends, send } = service();
  const session = record(
    (mode) => {
      modes.push(mode);
      return mode === "--probe" ? probe(value) : child;
    },
    "openai",
    "de-DE",
    send,
    { report: (event) => sent.push(event), keep: (what) => kept.push(what) },
    maxBytes,
  );
  return { child, modes, sent, kept, sends, session };
}

afterEach(() => vi.useRealTimers());

describe("a dictation for a speech service", () => {
  it("#4658: takes sound while it listens, and sends all of it once, after Done, in order", async () => {
    const { child, modes, sent, kept, sends, session } = recording();
    expect(modes).toEqual(["--probe", "--record"]);
    const commands: string[] = [];
    child.stdin.on("data", (data) => commands.push(String(data)));
    child.say({ ready: true });
    session.received();
    child.say(sound(100, 1));
    child.say({ level: 0.5 });
    await settled();
    expect(sends).toEqual([]);
    session.finish();
    session.finish();
    // What the helper had taken before the microphone went off still counts.
    child.say(sound(100, 2));
    child.say({ recorded: true });
    await settled();
    expect(commands).toEqual(["stop\n"]);
    expect(sends).toHaveLength(1);
    const { samples, ...rest } = sends[0]!.recording;
    expect(rest).toEqual({ service: "openai", language: "de-DE" });
    expect(Buffer.concat(samples)).toEqual(
      Buffer.concat([Buffer.alloc(3_200, 1), Buffer.alloc(3_200, 2)]),
    );
    sends[0]!.answer({ text: "Guten Tag." });
    await settled();
    expect(sent).toEqual([
      { kind: "ready" },
      { kind: "level", level: 0.5 },
      { kind: "sending" },
      { kind: "words", text: "Guten Tag.", final: true },
    ]);
    // Still held: the page says once they are in the message.
    expect(kept).toEqual([sends[0]!.recording]);
  });

  it("#4658: words that don't come leave the recording kept, and nothing sends it again by itself", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { child, sent, kept, sends, session } = recording();
    child.say({ ready: true });
    child.say(sound(200));
    await settled();
    session.finish();
    child.say({ recorded: true });
    await settled();
    sends[0]!.answer({ problem: "unreachable" });
    await settled();
    expect(sent.at(-1)).toEqual({
      kind: "failed",
      message: "Couldn’t reach OpenAI.",
      kept: true,
    });
    expect(kept.at(-1)).toBe(sends[0]!.recording);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(sends).toHaveLength(1);
  });

  it("#4658: a recording as long as it can be stops the microphone and is sent, with not a sample more", async () => {
    const { child, sent, sends, session } = recording({ maxBytes: 6_400 });
    child.say({ ready: true });
    child.say(sound(150, 1));
    child.say(sound(150, 2));
    child.say(sound(150, 3));
    child.say({ recorded: true });
    await settled();
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(sent.map(({ kind }) => kind)).toEqual(["ready", "at-limit"]);
    expect(sends).toEqual([]);
    session.atLimit!();
    session.atLimit!();
    expect(sent.map(({ kind }) => kind)).toEqual(["ready", "at-limit", "limit", "sending"]);
    expect(sends).toHaveLength(1);
    expect(Buffer.concat(sends[0]!.recording.samples)).toEqual(
      Buffer.concat([Buffer.alloc(4_800, 1), Buffer.alloc(1_600, 2)]),
    );
  });

  it("#4658: Discard stops the microphone, or the request, and keeps nothing", async () => {
    const early = recording();
    early.child.say({ ready: true });
    early.child.say(sound(200));
    await settled();
    early.session.cancel();
    expect(early.child.kill).toHaveBeenCalled();
    const late = recording();
    late.child.say({ ready: true });
    late.child.say(sound(200));
    await settled();
    late.session.finish();
    late.child.say({ recorded: true });
    await settled();
    late.session.cancel();
    expect(late.sends[0]!.signal.aborted).toBe(true);
    late.sends[0]!.answer({ text: "too late" });
    await settled();
    expect(late.sent.at(-1)).toEqual({ kind: "sending" });
    expect([early.kept, early.sends, late.kept.at(-1)]).toEqual([[], [], null]);
  });

  it("#4658: a microphone that stops by itself keeps what was said and sends nothing", async () => {
    const { child, sent, kept, sends } = recording();
    child.say({ ready: true });
    child.say(sound(200));
    child.say({ failed: "The microphone changed." });
    await settled();
    expect(sent.at(-1)).toEqual({
      kind: "failed",
      message: "The microphone changed.",
      kept: true,
    });
    expect(kept).toHaveLength(1);
    expect(sends).toEqual([]);
  });

  it("#4658: a helper that never ends after Done costs the person nothing they said", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const { child, sends, session } = recording();
    child.say({ ready: true });
    child.say(sound(200));
    await settled();
    session.finish();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(child.kill).toHaveBeenCalled();
    expect(sends).toHaveLength(1);
  });

  it("#4658: no sound and no words are said as such, and a recording without words still waits", async () => {
    const none = recording();
    none.child.say({ ready: true });
    await settled();
    none.session.finish();
    none.child.say({ recorded: true });
    await settled();
    expect(none.sends).toEqual([]);
    const silent = recording();
    silent.child.say({ ready: true });
    silent.child.say(sound(200));
    await settled();
    silent.session.finish();
    silent.child.say({ recorded: true });
    await settled();
    silent.sends[0]!.answer({ text: "" });
    await settled();
    expect(none.sent.at(-1)).toEqual({ kind: "failed", message: NOTHING_HEARD });
    expect(none.kept).toEqual([]);
    expect(silent.sent.at(-1)).toEqual({ kind: "failed", message: NOTHING_HEARD, kept: true });
    expect(silent.kept).toEqual([silent.sends[0]!.recording]);
  });

  it("#4658: with no microphone nothing is asked for, and a piece that isn't sound ends it", async () => {
    const none = recording({ value: { ...PROBE, input: false } });
    await settled();
    expect(none.modes).toEqual(["--probe"]);
    expect(none.sent).toEqual([{ kind: "failed", message: "There’s no microphone." }]);
    for (const bad of [
      { sound: "AAA" },
      { sound: "AA==" },
      { sound: "" },
      { words: "no" },
      { sound: 7 },
    ]) {
      const { child, sent } = recording();
      child.say({ ready: true });
      child.say(bad);
      await settled();
      expect(sent.at(-1), JSON.stringify(bad)).toMatchObject({ kind: "failed" });
    }
  });
});

/** The window's own rules, asked past the preload as a page that went wrong would. */
function windowCheck(
  chosen: SpeechWith = "openai",
  keys: SpeechServiceId[] = ["openai"],
  /** What sends, in place of the test's own answers. */
  through?: Send,
) {
  const ipc = new EventEmitter();
  const told: { id: number; update: Report }[] = [];
  const contents = Object.assign(new EventEmitter(), {
    ipc,
    send: (channel: string, id: number, update: Report) => {
      if (channel === "clawtrate:dictation") told.push({ id, update });
    },
    isDestroyed: () => false,
  });
  let visible = true;
  const win = Object.assign(new EventEmitter(), {
    webContents: contents,
    isFocused: () => true,
    isVisible: () => visible,
    isMinimized: () => false,
  });
  const helpers: Fake[] = [];
  const modes: string[] = [];
  const { sends, send } = service();
  let dictation = chosen;
  let language: string | null = null;
  const host = bindDictate(
    win as unknown as BrowserWindow,
    (mode) => {
      modes.push(mode);
      if (mode === "--probe") return probe();
      helpers.push(new Fake());
      return helpers.at(-1)!;
    },
    () => () => true,
    () => false,
    async () => {},
    { on: () => dictation !== "off", set: () => {} },
    { chosen: () => language } as never,
    () => {},
    { dictation: () => dictation, has: (service) => keys.includes(service) },
    through ?? send,
  );
  const event = {
    sender: contents,
    reply: (channel: string, id: number, update: Report) => contents.send(channel, id, update),
  };
  const say = (command: string, id: number) => ipc.emit("clawtrate:dictate", event, command, id);
  /** Record and press Done, with the service's answer. */
  const dictate = async (id: number, answer: Answer) => {
    say("listen", id);
    helpers.at(-1)!.say({ ready: true });
    helpers.at(-1)!.say(sound(200));
    await settled();
    say("finish", id);
    helpers.at(-1)!.say({ recorded: true });
    await settled();
    sends.at(-1)!.answer(answer);
    await settled();
  };
  return {
    win,
    contents,
    host,
    helpers,
    modes,
    sends,
    told,
    say,
    dictate,
    last: () => told.at(-1)?.update,
    chooseLanguage: (next: string | null) => {
      language = next;
    },
    choose: (next: SpeechWith) => {
      dictation = next;
      host.sourceChanged();
    },
    hideWindow: (how: "hide" | "close" = "hide") => {
      visible = false;
      win.emit(how);
    },
    showWindow: () => {
      visible = true;
    },
  };
}
const GONE = { kind: "failed", message: "The recording couldn’t be kept. Dictate it again." };
const FOR_OPENAI = {
  kind: "failed",
  message: "This recording is for OpenAI. To transcribe it, choose OpenAI in Settings › Voice.",
  kept: true,
};

describe("the window of a dictation for a speech service", () => {
  /** The bar, with the window's replies waiting until the test lets them through. */
  function delayedWindow() {
    const { win, say, helpers, sends, told, host } = windowCheck();
    const renderer = Object.assign(new EventEmitter(), {
      send: (_channel: string, command: string, id: number) => say(command, id),
    });
    const speech = desktopSpeech(
      renderer as unknown as IpcRenderer,
      () => true,
      () => false,
      () => true,
    );
    speech.services = {
      now: () => ({ dictation: "openai", offered: ["openai"], keys: ["openai"] }),
    } as unknown as NonNullable<typeof speech.services>;
    const insert = vi.fn();
    const box = createDictation(speech, vi.fn(), insert, { now: () => 0 });
    speech.onWindowHidden!(() => box.leave());
    const deliver = () => {
      for (const { id, update } of told.splice(0))
        renderer.emit("clawtrate:dictation", {}, id, update);
    };
    box.start();
    const child = helpers[0]!;
    child.say({ ready: true });
    return { win, say, child, sends, host, box, deliver, insert };
  }

  it("#7227: a window that stops responding keeps the sound until the person asks to transcribe it", async () => {
    const { win, child, sends, host, box, deliver, insert } = delayedWindow();
    child.say(sound(1000));
    await settled();
    win.emit("unresponsive");
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(host.on()).toBe(false);
    child.say(sound(1000, 9));
    child.say({ recorded: true });
    await settled();
    // Even Ready was waiting in the page. Its own clock has seen no recording time.
    win.emit("responsive");
    deliver();
    expect(box.view()).toMatchObject({
      phase: "off",
      kept: { message: "Clawtrate stopped responding.", kept: { sent: false } },
    });
    expect(sends).toEqual([]);
    box.again();
    expect(sends).toHaveLength(1);
    expect(Buffer.concat(sends[0]!.recording.samples)).toEqual(Buffer.alloc(32_000, 7));
    sends[0]!.answer({ text: "A draft." });
    await settled();
    deliver();
    expect(insert).toHaveBeenCalledExactlyOnceWith("A draft.");
  });

  it.each(["responsive", "frozen"])(
    "#7227: at ten minutes a %s window must answer the limit before transcription",
    async (state) => {
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      const { win, say, child, sends, box, deliver, insert } = delayedWindow();
      deliver();
      const piece = sound(4_000);
      for (let ms = 0; ms < 600_000; ms += 4_000) child.say(piece);
      await settled();
      expect(child.kill).toHaveBeenCalledTimes(1);
      // An older receipt, another session and the helper ending all beat Electron's notice.
      say("received", 1);
      say("at-limit", 2);
      child.say({ recorded: true });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(sends).toEqual([]);
      if (state === "frozen") {
        win.emit("unresponsive");
        win.emit("responsive");
        deliver();
        expect(sends).toEqual([]);
        expect(box.view()).toMatchObject({ phase: "off", kept: { kept: { sent: false } } });
        box.again();
      } else {
        deliver();
        expect(sends).toHaveLength(1);
        deliver();
        expect(box.view()).toMatchObject({ phase: "finishing", full: true });
      }
      expect(sends).toHaveLength(1);
      sends[0]!.answer({ text: "All ten minutes." });
      await settled();
      deliver();
      expect(insert).toHaveBeenCalledExactlyOnceWith("All ten minutes.");
    },
  );

  it("#7377: Transcribe and Try again use the language chosen at each press for the same recording and service", async () => {
    const { say, helpers, chooseLanguage, choose, sends, last } = windowCheck("openai", [
      "openai",
      "elevenlabs",
    ]);
    chooseLanguage("en-US");
    say("listen", 1);
    helpers[0]!.say({ ready: true });
    helpers[0]!.say(sound(200));
    await settled();
    say("keep", 1);
    await settled();
    chooseLanguage("fr-FR");
    choose("elevenlabs");
    say("again", 2);
    expect(last()).toEqual(FOR_OPENAI);
    expect(sends).toHaveLength(0);
    choose("openai");
    say("again", 3);
    const first = sends[0]!;
    expect(first.recording).toMatchObject({ language: "fr-FR", service: "openai" });
    first.answer({ problem: "failed" });
    await settled();
    chooseLanguage(null);
    expect(sends).toHaveLength(1);
    say("again", 4);
    expect(sends[1]!.recording).toMatchObject({ language: null, service: "openai" });
    expect(sends[1]!.recording.samples).toBe(first.recording.samples);
    expect(first.recording.language).toBe("fr-FR");
    sends[1]!.answer({ text: "Bonjour" });
    await settled();
  });

  it("#4658: with no key for the service chosen, no microphone opens and nothing is sent", () => {
    const { say, modes, sends, last } = windowCheck("elevenlabs", ["openai"]);
    say("listen", 1);
    expect(last()).toEqual({ kind: "failed", message: "Add your ElevenLabs API key.", key: true });
    expect([modes, sends]).toEqual([[], []]);
  });

  it("#4658: with Dictate off nothing listens or is sent, whatever the page asks", () => {
    const { say, modes, sends, last } = windowCheck("off");
    say("listen", 1);
    say("again", 2);
    expect(last()).toEqual({ kind: "hidden" });
    expect([modes, sends]).toEqual([[], []]);
  });

  it("#4658: Try again sends the same recording to the same service, and it is gone once its words are in the message", async () => {
    const { say, dictate, sends, last, helpers } = windowCheck();
    await dictate(1, { problem: "slow" });
    expect(last()).toMatchObject({ message: "OpenAI took too long to answer.", kept: true });
    say("again", 2);
    expect(helpers).toHaveLength(1);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.recording).toBe(sends[0]!.recording);
    sends[1]!.answer({ text: "A draft." });
    await settled();
    expect(last()).toEqual({ kind: "words", text: "A draft.", final: true });
    // Words that came as the person left are in no message: the recording still waits.
    say("taken", 1);
    say("again", 3);
    expect(sends).toHaveLength(3);
    sends[2]!.answer({ text: "A draft." });
    await settled();
    say("taken", 3);
    say("again", 4);
    expect(last()).toEqual(GONE);
    expect(sends).toHaveLength(3);
  });

  it("#4658: a recording made for one service never goes to another, and waits for its own", async () => {
    for (const other of ["elevenlabs", "device"] as const) {
      const { say, dictate, sends, last, choose } = windowCheck("openai", ["openai", "elevenlabs"]);
      await dictate(1, { problem: "unreachable" });
      choose(other);
      say("again", 2);
      expect(last(), other).toEqual(FOR_OPENAI);
      expect(sends, other).toHaveLength(1);
      choose("openai");
      say("again", 3);
      expect(sends, other).toHaveLength(2);
      expect(sends[1]!.recording, other).toBe(sends[0]!.recording);
    }
  });

  it("#4658: another service or Off chosen while it records, or while it is on its way, ends it and keeps the recording", async () => {
    for (const other of ["elevenlabs", "device", "off"] as const)
      for (const sending of [false, true]) {
        const at = windowCheck("openai", ["openai", "elevenlabs"]);
        const name = `${other} ${sending ? "sending" : "recording"}`;
        at.say("listen", 1);
        at.helpers[0]!.say({ ready: true });
        at.helpers[0]!.say(sound(200));
        await settled();
        if (sending) {
          at.say("finish", 1);
          at.helpers[0]!.say({ recorded: true });
          await settled();
        }
        at.choose(other);
        expect(at.last(), name).toEqual({ kind: "hidden" });
        expect(at.helpers[0]!.kill, name).toHaveBeenCalled();
        if (sending) expect(at.sends[0]!.signal.aborted, name).toBe(true);
        const before = at.sends.length;
        at.choose("openai");
        expect(at.sends, name).toHaveLength(before);
        at.say("again", 2);
        expect(at.sends, name).toHaveLength(before + 1);
      }
  });

  it("#7367: deleting another task's recording while the Mac listens lets the next recording start", async () => {
    const { say, dictate, last, choose, sends } = windowCheck();
    await dictate(1, { problem: "failed" });
    choose("device");
    say("listen", 2);
    say("drop", 3);
    say("cancel", 2);
    choose("openai");
    say("again", 4);
    expect(last()).toEqual(GONE);
    expect(sends).toHaveLength(1);
  });

  it("#4658: a second press never takes the place of a recording that waits, and one on the Mac leaves it alone", async () => {
    const { say, dictate, helpers, sends, last, choose } = windowCheck();
    await dictate(1, { problem: "failed" });
    say("listen", 2);
    expect(last()).toEqual({
      kind: "failed",
      message: "Your recording is still here until you quit Clawtrate.",
      kept: true,
    });
    expect(helpers).toHaveLength(1);
    choose("device");
    say("listen", 3);
    say("cancel", 3);
    choose("openai");
    say("again", 4);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.recording).toBe(sends[0]!.recording);
  });

  it("#4658: a new key for the same service keeps the recording for it", async () => {
    const { say, dictate, sends, last, choose } = windowCheck();
    await dictate(1, { problem: "key" });
    expect(last()).toEqual({
      kind: "failed",
      message: "OpenAI refused the key. Check it in Settings › Voice.",
      kept: true,
      key: true,
    });
    choose("openai");
    say("again", 2);
    expect(sends).toHaveLength(2);
  });

  it("#4658: hiding or closing the window, or leaving the task, stops the microphone, sends nothing and keeps the recording", async () => {
    for (const how of ["hide", "close", "keep"] as const) {
      const { say, helpers, sends, hideWindow, showWindow } = windowCheck();
      say("listen", 1);
      helpers[0]!.say({ ready: true });
      helpers[0]!.say(sound(200));
      await settled();
      if (how === "keep") say("keep", 1);
      else hideWindow(how);
      expect(helpers[0]!.kill, how).toHaveBeenCalled();
      await settled();
      expect(sends, how).toEqual([]);
      showWindow();
      say("again", 2);
      expect(sends, how).toHaveLength(1);
    }
  });

  it("#4658: only Discard, on its line or while it is on its way, lets a recording go, and so does the page itself going", async () => {
    for (const how of ["drop", "cancel", "did-navigate", "render-process-gone"] as const) {
      const { say, dictate, contents, sends, last } = windowCheck();
      await dictate(1, { problem: "failed" });
      if (how === "drop") say(how, 2);
      else if (how === "cancel") {
        say("again", 2);
        say(how, 2);
      } else contents.emit(how);
      const before = sends.length;
      say("again", 3);
      expect(last(), how).toEqual(GONE);
      expect(sends, how).toHaveLength(before);
    }
  });

  it.each<[string, Answer]>([
    ["its words arrive", { text: "A draft." }],
    ["a failure arrives", { problem: "failed" }],
    ["word comes that nothing was heard", { text: "" }],
  ])(
    "#7104: Discard lets the recording go, also as %s, and the next Dictate is a new one",
    async (_, answer) => {
      for (const again of [false, true]) {
        const { say, dictate, helpers, sends, last } = windowCheck();
        await dictate(1, again ? { problem: "slow" } : answer);
        if (again) {
          say("again", 2);
          sends[1]!.answer(answer);
          await settled();
        }
        const id = again ? 2 : 1;
        // The answer is on its way to the page, which hasn't seen it: no "taken" comes.
        say("cancel", id);
        const before = sends.length;
        say("again", 3);
        expect(last(), String(again)).toEqual(GONE);
        say("listen", 4);
        expect(helpers, String(again)).toHaveLength(2);
        helpers[1]!.say({ ready: true });
        await settled();
        expect(last(), String(again)).toEqual({ kind: "ready" });
        expect(sends, String(again)).toHaveLength(before);
      }
    },
  );

  it("#7104: Discard lets the recording go, also as the window is hidden or the service changes", async () => {
    for (const how of ["hidden", "service"] as const) {
      const at = windowCheck("openai", ["openai", "elevenlabs"]);
      at.say("listen", 1);
      at.helpers[0]!.say({ ready: true });
      at.helpers[0]!.say(sound(200));
      await settled();
      if (how === "hidden") at.hideWindow();
      else at.choose("elevenlabs");
      expect(at.last(), how).toEqual({ kind: "hidden" });
      at.say("cancel", 1);
      at.showWindow();
      at.choose("openai");
      at.say("again", 2);
      expect([at.last(), at.sends], how).toEqual([GONE, []]);
    }
  });

  it("#7104: Discard lets the recording go, also as a Try again is refused", async () => {
    const { say, dictate, sends, last, choose } = windowCheck("openai", ["openai", "elevenlabs"]);
    await dictate(1, { problem: "failed" });
    choose("elevenlabs");
    say("again", 2);
    expect(last()).toEqual(FOR_OPENAI);
    say("cancel", 2);
    choose("openai");
    say("again", 3);
    expect(last()).toEqual(GONE);
    expect(sends).toHaveLength(1);
  });

  it("#7104: a recording that waits stays when another dictation is discarded", async () => {
    const { say, dictate, sends, last, choose } = windowCheck();
    await dictate(1, { problem: "failed" });
    // Refused, as one waits: this press has no recording of its own.
    say("listen", 2);
    expect(last()).toMatchObject({ kind: "failed", kept: true });
    say("cancel", 2);
    choose("device");
    say("listen", 3);
    say("cancel", 3);
    say("cancel", 3);
    choose("openai");
    say("again", 4);
    // Left as its answer is still out, it waits, also for a Discard of an earlier one.
    say("keep", 4);
    say("cancel", 1);
    say("again", 5);
    expect(sends).toHaveLength(3);
    expect(sends[2]!.recording).toBe(sends[0]!.recording);
  });
});

describe("the page's side of a recording", () => {
  function page() {
    const sent: unknown[][] = [];
    const renderer = Object.assign(new EventEmitter(), {
      send: (_channel: string, ...args: unknown[]) => sent.push(args),
    });
    const presses = { dictate: true, again: true };
    const speech = desktopSpeech(
      renderer as unknown as IpcRenderer,
      () => presses.dictate,
      () => false,
      () => presses.again,
    );
    sent.length = 0;
    const reports: unknown[] = [];
    const say = (id: number, event: Report) => renderer.emit("clawtrate:dictation", {}, id, event);
    return { sent, speech, presses, reports, say, report: (event: unknown) => reports.push(event) };
  }

  it("#4658: only a real press on Try again asks for the recording to be sent, and a press of Dictate isn't one", () => {
    const { sent, speech, presses, reports, report } = page();
    presses.again = false;
    speech.again!(report);
    expect(sent).toEqual([]);
    expect(reports).toEqual([
      { kind: "failed", message: "The microphone didn’t start.", kept: true },
    ]);
    presses.again = true;
    speech.again!(report);
    expect(sent).toEqual([["again", expect.any(Number)]]);
  });

  it("#4658: the bar hears that the recording is on its way, and leaving keeps it while Discard doesn't", () => {
    for (const how of ["keep", "cancel"] as const) {
      const { sent, speech, reports, say, report } = page();
      const listening = speech.listen(report);
      const id = sent[0]![1] as number;
      say(id, { kind: "ready" });
      listening.finish();
      say(id, { kind: "sending" });
      listening[how]!();
      say(id, { kind: "words", text: "Too late.", final: true });
      expect(reports).toEqual([{ kind: "ready" }, { kind: "sending" }]);
      expect(sent.filter(([command]) => command !== "received")).toEqual([
        ["listen", id],
        ["finish", id],
        [how, id],
      ]);
    }
  });

  it("#4658: main hears that the words were taken only once they are, and a page that failed keeps the recording", () => {
    for (const fails of [false, true]) {
      const { sent, speech, say } = page();
      speech.listen((event) => {
        if (fails && event.kind === "words") throw new Error("the page failed");
      });
      const id = sent[0]![1] as number;
      say(id, { kind: "ready" });
      say(id, { kind: "sending" });
      say(id, { kind: "words", text: "A draft.", final: true });
      const after = sent.slice(1).filter(([command]) => command !== "received");
      expect(after, String(fails)).toEqual(fails ? [] : [["taken", id]]);
    }
  });

  it("#7104: a recording the page kept, or heard the end of, is named by no later Discard", () => {
    const ends: (Report | "keep")[] = [
      "keep",
      { kind: "failed", message: "It failed.", kept: true },
      { kind: "words", text: "A draft.", final: true },
      { kind: "hidden" },
    ];
    for (const end of ends) {
      const { sent, speech, say, report } = page();
      const listening = speech.listen(report);
      const id = sent[0]![1] as number;
      say(id, { kind: "ready" });
      if (end === "keep") listening.keep!();
      else say(id, end);
      listening.cancel();
      expect(sent.map(([command]) => command)).not.toContain("cancel");
    }
  });

  it("#4658: letting a kept recording go tells the main process", () => {
    const { sent, speech } = page();
    speech.drop!();
    expect(sent).toEqual([["drop", expect.any(Number)]]);
  });
});

describe("a key, through a whole dictation", () => {
  /** Made up. No service gave it out. */
  // No six characters of it in a row are ones an id or a time can have.
  const KEY = "made-up-KEY-qrstuvwxyz-klmnop";
  const answers: [string, Carry][] = [
    [
      "a refused key",
      async () =>
        Response.json(
          { error: { message: `Incorrect API key provided: ${KEY}` } },
          { status: 401 },
        ),
    ],
    [
      "no money left",
      async () =>
        Response.json({ error: { message: KEY, code: KEY.slice(0, 12) } }, { status: 429 }),
    ],
    ["part of the key in a page", async () => new Response(`<p>${KEY.slice(4, 20)}</p>`)],
    ["part of the key in place of words", async () => Response.json({ error: KEY.slice(8) })],
    ["a lost network", async () => Promise.reject(new TypeError(`failed: Bearer ${KEY}`))],
    [
      "a header that can't be sent",
      async () => {
        throw new Error(`invalid header ${KEY}`);
      },
    ],
    ["the words", async () => Response.json({ text: "Hello.", request: KEY })],
  ];
  it.each(answers)(
    "#4658: %s puts no part of it in what main sends, starts or logs",
    async (_name, answer) => {
      const logged: unknown[] = [];
      for (const way of ["log", "warn", "error", "info", "debug"] as const)
        vi.spyOn(console, way).mockImplementation(
          (...words) => void logged.push(...words.map(String)),
        );
      const lost = (why: unknown) => void logged.push(String(why));
      process.on("unhandledRejection", lost);
      const box = {
        available: async () => true,
        encrypt: async (text: string) => Buffer.from(text).map((byte) => byte ^ 0xa5),
        decrypt: async (data: Buffer) => Buffer.from(data.map((byte) => byte ^ 0xa5)).toString(),
      };
      const store = speechServices(
        tempDir("dictation-"),
        () => box as never,
        () => {},
        async () => Response.json({ text: "" }),
      );
      expect(await store.use("openai", KEY)).toEqual({ used: true, says: null, result: "works" });
      const carry = vi.fn<Carry>(answer);
      const { say, helpers, modes, told, last } = windowCheck(
        "openai",
        ["openai"],
        requestsWith(store.key, carry),
      );
      say("listen", 1);
      helpers[0]!.say({ ready: true });
      helpers[0]!.say(sound(200));
      await settled();
      say("finish", 1);
      helpers[0]!.say({ recorded: true });
      await vi.waitFor(() => expect(["failed", "words"]).toContain(last()?.kind));
      await settled();
      process.off("unhandledRejection", lost);
      // It did go to the service, in its header alone.
      expect(carry).toHaveBeenCalledTimes(1);
      expect(new Headers(carry.mock.calls[0]![1].headers).get("authorization")).toBe(
        `Bearer ${KEY}`,
      );
      const all = JSON.stringify([told, modes, logged, helpers[0]!.stdin.read()?.toString()]);
      for (let at = 0; at + 6 <= KEY.length; at++) expect(all).not.toContain(KEY.slice(at, at + 6));
      vi.restoreAllMocks();
    },
  );
});
