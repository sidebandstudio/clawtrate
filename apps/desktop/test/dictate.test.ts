// In-memory pipes stand in for both modes. No test here invokes the Mac's helper or settings.
import { EventEmitter } from "node:events";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { BrowserWindow, IpcRenderer, PowerMonitor } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDictation } from "../../../packages/ui/src/dictation.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { SPEECH_FILE } from "../packaging/speech.ts";
import { sandboxSpeech } from "../src/setup/dictate.ts";
import {
  dictateSwitch,
  listen,
  macSpeech,
  readDictateSwitch,
  SPEECH_HELPER,
  writeDictateSwitch,
  type Report,
} from "../src/main/dictate.ts";
import { bindDictate, hideWhenAway } from "../src/main/dictate-window.ts";
import { speechLanguage } from "../src/main/speech-language.ts";
import { desktopSpeech, dictatePress } from "../src/preload/dictate.ts";

class Fake extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  kill = vi.fn(() => this.emit("close", null));
  say(value: unknown) {
    this.stdout.write(JSON.stringify(value) + "\n");
  }
}
const ready = { ready: true };
const capable = {
  locale: "en-US",
  onDevice: true,
  input: true,
  microphone: "not-determined",
  speech: "denied",
};
const result = { kind: "words", text: "Draft", final: false };
const problem = { kind: "failed", message: "Speech recognition ran into a problem." };
/** A `--probe` that answers `value` and exits with `code` as soon as its input closes. */
function answering(value: unknown = capable, code = 0) {
  const check = new Fake();
  check.stdin.end = (() => {
    check.say(value);
    check.emit("close", code);
    return check.stdin;
  }) as typeof check.stdin.end;
  return check;
}
function listening() {
  const child = new Fake();
  const sent: Report[] = [];
  const session = listen(
    (mode) => (mode === "--probe" ? answering() : child),
    (event) => sent.push(event),
  );
  return { child, sent, session };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the Mac's speech helper", () => {
  it("#3636: only a Mac setup sandbox with the test switch gets a speech source", () => {
    expect(sandboxSpeech("darwin", "production", false)).toBeUndefined();
    expect(sandboxSpeech("darwin", "production", true)).toBeUndefined();
    expect(sandboxSpeech("darwin", "refused", true)).toBeUndefined();
    expect(sandboxSpeech("darwin", "sandbox", false)).toBeUndefined();
    expect(sandboxSpeech("win32", "sandbox", true)).toBeUndefined();
    expect(sandboxSpeech("darwin", "sandbox", true)).toBeTypeOf("function");
  });

  it("#3636: a packaged Mac app on a person's launch starts its own helper, and nothing else does", () => {
    const dir = tempDir("speech-helper-");
    const resources = join(dir, "Resources");
    expect(SPEECH_HELPER).toBe(SPEECH_FILE);
    expect(macSpeech(true, resources)).toBeUndefined();
    mkdirSync(join(dir, "Helpers"));
    writeFileSync(join(dir, "Helpers", SPEECH_HELPER), "");
    expect(macSpeech(false, resources)).toBeUndefined();
    // Never called here: it would start the real helper.
    expect(macSpeech(true, resources)).toBeTypeOf("function");
  });

  it("#3636: each press checks this Mac, asking for nothing, before the helper asks for access", () => {
    const modes: string[] = [];
    const child = new Fake();
    const checks: Fake[] = [];
    const sent: Report[] = [];
    const session = listen(
      (mode) => {
        modes.push(mode);
        if (mode === "--listen") return child;
        checks.push(new Fake());
        return checks.at(-1)!;
      },
      (event) => sent.push(event),
    );
    expect(modes).toEqual(["--probe"]);
    expect(checks[0]!.stdin.writableEnded).toBe(true);
    checks[0]!.say(capable);
    checks[0]!.emit("close", 0);
    expect(modes).toEqual(["--probe", "--listen"]);
    // The finished check's pipes can no longer end the listening.
    checks[0]!.emit("error", new Error("late"));
    child.say(ready);
    expect(sent).toEqual([{ kind: "ready" }]);
    session.cancel();
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it("#3636: a Mac that can't recognize speech on the device, or has no microphone, is never asked for access", () => {
    vi.useFakeTimers();
    for (const [check, why] of [
      [
        answering({ ...capable, locale: "fr_FR", onDevice: false }),
        "This Mac can’t recognize French (France).",
      ],
      [
        answering({ ...capable, locale: "en-GB", onDevice: false, input: false }),
        "This Mac can’t recognize English (United Kingdom).",
      ],
      [answering({ ...capable, input: false }), "There’s no microphone."],
      [answering({ ...capable, speech: "yes" }), problem.message],
      [answering({ ...capable, locale: "x".repeat(65) }), problem.message],
      [answering({ ...capable, extra: 1 }), problem.message],
      [answering(capable, 1), problem.message],
      [new Fake(), problem.message],
    ] as const) {
      const start = vi.fn(() => check);
      const sent: Report[] = [];
      listen(start, (event) => sent.push(event));
      vi.advanceTimersByTime(10_000);
      expect(sent).toEqual([{ kind: "failed", message: why }]);
      expect(start).toHaveBeenCalledExactlyOnceWith("--probe");
      expect(check.kill).toHaveBeenCalledTimes(1);
    }
  });

  it("#3636: a slow first check has ten seconds to answer, and Discard ends it meanwhile", () => {
    vi.useFakeTimers();
    for (const how of ["answer", "discard", "nothing"] as const) {
      const check = new Fake();
      const child = new Fake();
      const start = vi.fn((mode: string) => (mode === "--probe" ? check : child));
      const sent: Report[] = [];
      const session = listen(start, (event) => sent.push(event));
      vi.advanceTimersByTime(9_999);
      expect(sent).toEqual([]);
      expect(check.kill).not.toHaveBeenCalled();
      if (how === "discard") session.cancel();
      if (how === "answer") {
        check.say(capable);
        check.emit("close", 0);
      }
      vi.advanceTimersByTime(1);
      expect(start).toHaveBeenCalledTimes(how === "answer" ? 2 : 1);
      expect(sent).toEqual(how === "nothing" ? [problem] : []);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  it("#3636: a check cut short by Discard, a hidden window or Done starts no listening", () => {
    for (const how of ["cancel", "hide", "finish"] as const) {
      const check = new Fake();
      const start = vi.fn(() => check);
      const sent: Report[] = [];
      const session = listen(start, (event) => sent.push(event));
      session[how]();
      check.say(capable);
      check.emit("close", 0);
      expect(start).toHaveBeenCalledExactlyOnceWith("--probe");
      expect(check.kill).toHaveBeenCalledTimes(1);
      expect(sent).toEqual(how === "cancel" ? [] : [{ kind: "hidden" }]);
    }
  });

  it("#3636: the switch is kept only as a whole file, and reads Off otherwise", () => {
    const dir = tempDir("dictate-switch-");
    const file = join(dir, "dictate");
    expect(readDictateSwitch(file)).toBe(false);
    expect(writeDictateSwitch(file, true)).toBe(true);
    expect(readDictateSwitch(file)).toBe(true);
    expect(readdirSync(dir)).toEqual(["dictate"]);
    // A write cut short: the whole file never came, or only part of it did.
    writeFileSync(file, "o");
    expect(readDictateSwitch(file)).toBe(false);
    expect(writeDictateSwitch(file, false)).toBe(true);
    writeFileSync(`${file}.new`, "on");
    expect(readDictateSwitch(file)).toBe(false);
    expect(writeDictateSwitch(file, false)).toBe(true);
    // Nowhere to keep it: the switch stays as it was.
    expect(writeDictateSwitch(join(dir, "missing", "dictate"), true)).toBe(false);
  });

  it("#3636: a data folder that can't take the switch is a plain no, never an error", () => {
    const dir = tempDir("dictate-switch-");
    const file = join(dir, "dictate");
    // A folder where the second file goes can be neither written nor removed.
    mkdirSync(`${file}.new`);
    expect(writeDictateSwitch(file, true)).toBe(false);
    expect(readDictateSwitch(file)).toBe(false);
  });

  it("#3636: On counts only once it is kept, and Off counts at once even when the file stays", () => {
    const dir = tempDir("dictate-switch-");
    const file = join(dir, "dictate");
    writeFileSync(file, "on");
    const choice = dictateSwitch(file);
    expect(choice.on()).toBe(true);
    choice.set(false);
    expect(choice.on()).toBe(false);
    expect(dictateSwitch(file).on()).toBe(false);
    choice.set(true);
    expect(dictateSwitch(file).on()).toBe(true);
    // The file can't be removed any more, nor another put in its place: a folder stands there.
    rmSync(file);
    mkdirSync(file);
    choice.set(false);
    expect(choice.on()).toBe(false);
    choice.set(true);
    expect(choice.on()).toBe(false);
  });

  it("#3636: an unread revision and level are replaced, including across split UTF-8 lines", () => {
    const { child, sent, session } = listening();
    child.say(ready);
    for (let n = 0; n < 200; n++) {
      child.say({ words: String(n) });
      child.say({ level: n / 200 });
    }
    for (const byte of Buffer.from('{"words":"Hi 🌊"}\n')) child.stdout.write(Buffer.of(byte));
    expect(sent).toEqual([{ kind: "ready" }]);
    session.received();
    session.received();
    session.received();
    expect(sent).toEqual([
      { kind: "ready" },
      { ...result, text: "Hi 🌊" },
      { kind: "level", level: 0.995 },
    ]);
    session.cancel();
  });

  it("#3636: invalid reports close the helper and keep the last good words", () => {
    for (const bad of [
      "not json\n",
      "null\n",
      "[]\n",
      '{"refused":"speech"}\n',
      '{"level":-1}\n',
      '{"level":1.1}\n',
      '{"level":1e999}\n',
      '{"ready":true}\n',
      '{"final":"too soon"}\n',
      '{"words":"ok","bytes":"x"}\n',
      '{"words":4}\n',
      '{"words":""}\n',
      '{"words":"\\ud800"}\n',
      '{"failed":""}\n',
      JSON.stringify({ failed: "x".repeat(257) }) + "\n",
      JSON.stringify({ words: "x".repeat(32001) }) + "\n",
      "x".repeat(193000),
      Buffer.of(255, 10),
    ]) {
      const { child, sent } = listening();
      child.say(ready);
      child.say({ words: "Draft" });
      child.stdout.write(bad);
      child.say({ words: "late" });
      expect(sent).toEqual([
        { kind: "ready" },
        result,
        expect.objectContaining({ kind: "failed" }),
      ]);
      expect(child.kill).toHaveBeenCalledTimes(1);
    }
  });

  it("#3636: a partial line at EOF or a failed pipe releases the helper without waiting for exit", async () => {
    for (const error of ["end", "read", "write", "start"]) {
      const { child, sent } = listening();
      if (error === "end") {
        child.stdout.end('{"ready":');
        await vi.waitFor(() => expect(child.kill).toHaveBeenCalled());
      } else {
        const pipe: EventEmitter =
          error === "read" ? child.stdout : error === "write" ? child.stdin : child;
        pipe.emit("error", new Error("private detail"));
      }
      expect(child.stdin.writableEnded).toBe(true);
      expect(sent).toEqual([{ kind: "failed", message: "Speech recognition ran into a problem." }]);
    }
  });

  it("#3636: Done writes stop once immediately and accepts a final answer inside the write", () => {
    const { child, sent, session } = listening();
    child.say(ready);
    const command = vi.fn((chunk: Buffer) => {
      expect(chunk.toString()).toBe("stop\n");
      child.say({ final: "Settled." });
    });
    child.stdin.on("data", command);
    session.finish();
    session.finish();
    session.cancel();
    expect(command).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([{ kind: "ready" }, { kind: "words", text: "Settled.", final: true }]);
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it("#3636: Done waits at most one second even when the helper never settles", () => {
    vi.useFakeTimers();
    const { child, sent, session } = listening();
    child.say(ready);
    child.say({ words: "Draft" });
    session.finish();
    vi.advanceTimersByTime(999);
    session.finish();
    expect(child.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    child.say({ final: "Late." });
    expect(sent).toEqual([{ kind: "ready" }, result, expect.objectContaining({ kind: "failed" })]);
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it("#6486: Done stops the helper at one second and reads a final already in the pipe", () => {
    vi.useFakeTimers();
    const { child, sent, session } = listening();
    child.kill.mockImplementation(() => true);
    child.say(ready);
    child.say({ words: "Draft" });
    session.finish();
    vi.advanceTimersByTime(990);
    child.stdout.pause();
    child.say({ final: "Draft complete." });
    vi.advanceTimersByTime(10);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(child.stdin.writableEnded).toBe(true);
    child.stdin.emit("error", new Error("closed"));
    child.stdout.read();
    child.emit("close", 0);
    expect(sent).toEqual([{ kind: "ready" }, { ...result, text: "Draft complete.", final: true }]);
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it("#6486: a pipe that never closes gives up once and later words stay out", () => {
    vi.useFakeTimers();
    const { child, sent, session } = listening();
    child.kill.mockImplementation(() => true);
    child.say(ready);
    child.say({ words: "Draft" });
    session.finish();
    vi.advanceTimersByTime(1_499);
    expect(sent).toEqual([{ kind: "ready" }]);
    vi.advanceTimersByTime(1);
    child.say({ final: "Too late." });
    child.emit("close", 0);
    expect(sent).toEqual([{ kind: "ready" }, result, problem]);
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it("#3636: cancel closes input once and ignores grants during and after close", () => {
    const { child, sent, session } = listening();
    child.kill.mockImplementation(() => {
      child.say(ready);
      return true;
    });
    session.cancel();
    session.cancel();
    session.finish();
    child.say(ready);
    expect(child.stdin.writableEnded).toBe(true);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });
});

// The real handlers on both sides, with synchronous delivery in both directions. `launching`: the
// main process doesn't take the page for the app's yet, as while the engine starts.
function windowCheck({
  launching = false,
  kept,
  language = speechLanguage(
    () => new Fake(),
    join(tempDir("speech-"), "language"),
    () => {},
  ),
}: { launching?: boolean; kept?: string; language?: ReturnType<typeof speechLanguage> } = {}) {
  const helpers: Fake[] = [];
  const spoken: unknown[] = [];
  const ipc = new EventEmitter();
  const contents = Object.assign(new EventEmitter(), {
    ipc,
    send: (channel: string, ...args: unknown[]): boolean => renderer.emit(channel, {}, ...args),
    isDestroyed: () => false,
  });
  const win = Object.assign(new EventEmitter(), {
    webContents: contents,
    isFocused: (): boolean => true,
    isVisible: (): boolean => true,
    isMinimized: (): boolean => false,
  });
  const renderer = Object.assign(new EventEmitter(), {
    send(channel: string, ...args: unknown[]) {
      ipc.emit(channel, event, ...args);
    },
  });
  const event = {
    sender: contents,
    reply: (channel: string, ...args: unknown[]) => renderer.emit(channel, {}, ...args),
  };
  const open = vi.fn(async (_url: string) => {});
  let current = !launching;
  let on = true;
  const checks: Fake[] = [];
  const memory = { on: () => on, set: (next: boolean) => void (on = next) };
  const { on: chosen, set } = kept ? dictateSwitch(kept) : memory;
  const choice = { on: chosen, set: vi.fn((next: boolean) => set(next)) };
  const began = vi.fn();
  /** Each check answers at once unless a test holds the next one. */
  let held = false;
  const host = bindDictate(
    win as unknown as BrowserWindow,
    (mode, ...rest) => {
      spoken.push([mode, ...rest]);
      if (mode === "--probe") {
        checks.push(held ? new Fake() : answering());
        return checks.at(-1)!;
      }
      const child = new Fake();
      helpers.push(child);
      return child;
    },
    (incoming) => () => incoming === (event as unknown) && current,
    () => false,
    open,
    choice,
    language,
    began,
    { dictation: () => "device", has: () => false },
    async () => ({ problem: "failed" }),
  );
  const pressed = vi.fn(() => true);
  const switched = vi.fn(() => true);
  const load = () => desktopSpeech(renderer as unknown as IpcRenderer, pressed, switched);
  const speech = load();
  const reports: Report[] = [];
  speech.onWindowHidden!(() => reports.push({ kind: "hidden" }));
  const start = () => speech.listen((e) => reports.push(e));
  return {
    win,
    contents,
    renderer,
    event,
    host,
    open,
    pressed,
    speech,
    reports,
    helpers,
    checks,
    spoken,
    choice,
    began,
    switched,
    start,
    hold: () => {
      held = true;
    },
    turnOff: () => {
      on = false;
    },
    navigate: () => {
      current = false;
    },
    /** The app is up: main takes the page for the app's. */
    started: () => {
      current = true;
    },
    /** A new document in the same window: the old one's listeners go with it. */
    reload: () => {
      renderer.removeAllListeners();
      return load();
    },
  };
}

describe("the Dictate window", () => {
  it("#3636: the isolated preload consumes only a trusted Dictate click, once during dispatch", () => {
    const addEventListener = vi.fn();
    vi.stubGlobal("window", { addEventListener });
    const pressed = dictatePress();
    const click = addEventListener.mock.calls[0]![1];
    const event = {
      isTrusted: true,
      target: { closest: (selector: string) => selector === 'button[data-testid="dictate"]' },
      eventPhase: 3,
    };
    click({ ...event, isTrusted: false });
    expect(pressed()).toBe(false);
    click({ ...event, target: { closest: () => false } });
    expect(pressed()).toBe(false);
    click(event);
    expect(pressed()).toBe(true);
    expect(pressed()).toBe(false);
    click(event);
    event.eventPhase = 0;
    expect(pressed()).toBe(false);
  });

  it("#3636: only a press in the requesting document can listen or control its session", () => {
    const { contents, event, pressed, helpers, start, renderer, reports, navigate } = windowCheck();
    pressed.mockReturnValueOnce(false);
    start();
    expect(reports.pop()?.kind).toBe("failed");
    contents.ipc.emit("clawtrate:dictate", { ...event }, "listen", 1);
    renderer.send("clawtrate:dictate", "listen", "bad");
    expect(helpers).toHaveLength(0);
    const session = start();
    const child = helpers[0]!;
    child.say(ready);
    contents.ipc.emit("clawtrate:dictate", { ...event }, "cancel", 1);
    renderer.send("clawtrate:dictate", "cancel", 2);
    expect(child.kill).not.toHaveBeenCalled();
    navigate();
    child.say({ words: "private" });
    session.cancel();
    expect(reports).toEqual([{ kind: "ready" }]);
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it("#3636: each refusal opens only its fixed settings pane, never a caller's URL", () => {
    const { start, speech, helpers, reports, open, renderer } = windowCheck();
    speech.openSettings!("speech");
    for (const what of ["speech", "microphone"] as const) {
      start();
      helpers.at(-1)!.say({ refused: what });
      expect(reports.pop()).toEqual({ kind: "refused", what });
      renderer.send("clawtrate:dictate", "settings", "https://example.invalid");
      speech.openSettings!(what === "microphone" ? "speech" : "microphone");
      speech.openSettings!(what);
    }
    expect(open.mock.calls).toEqual([
      ["x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"],
      ["x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"],
    ]);
  });

  it("#3636: a trusted press can arrive before focus, but a hidden or minimized window cannot start", () => {
    const { win, start, helpers, reports } = windowCheck();
    win.isFocused = () => false;
    win.isVisible = () => false;
    start();
    win.isVisible = () => true;
    win.isMinimized = () => true;
    start();
    expect(helpers).toHaveLength(0);
    expect(reports).toEqual([{ kind: "hidden" }, { kind: "hidden" }]);
    win.isMinimized = () => false;
    start().cancel();
    expect(helpers).toHaveLength(1);
  });

  it("#3636: a cover keeps listening but hide, minimize, close and quit end it immediately", () => {
    for (const action of ["hide", "minimize", "close", "quit"]) {
      const { win, host, start, helpers, reports } = windowCheck();
      start();
      const child = helpers[0]!;
      child.say(ready);
      win.emit("blur");
      child.say({ words: "Draft" });
      expect(child.kill).not.toHaveBeenCalled();
      if (action === "hide") win.isVisible = () => false;
      if (action === "quit") host.hide();
      else win.emit(action);
      child.say({ words: "late" });
      expect(reports).toEqual([{ kind: "ready" }, result, { kind: "hidden" }]);
      expect(child.kill).toHaveBeenCalledTimes(1);
    }
  });

  it("#3636: hiding an already covered window ends dictation even without a second visibility event", () => {
    vi.useFakeTimers();
    const { win, start, helpers, reports } = windowCheck();
    start();
    const child = helpers[0]!;
    child.say(ready);
    win.emit("hide");
    vi.advanceTimersByTime(500);
    child.say({ words: "Draft" });
    expect(child.kill).not.toHaveBeenCalled();
    win.isVisible = () => false;
    vi.advanceTimersByTime(100);
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(reports).toEqual([{ kind: "ready" }, result, { kind: "hidden" }]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#3636: renderer crash, reload and destruction release a pending request before a late grant", () => {
    for (const name of ["render-process-gone", "did-start-navigation", "destroyed"]) {
      const { contents, start, helpers, reports } = windowCheck();
      start();
      contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
      expect(helpers[0]!.kill).not.toHaveBeenCalled();
      contents.emit(name, { isMainFrame: true, isSameDocument: false });
      helpers[0]!.say(ready);
      expect(reports).toEqual([]);
      expect(helpers[0]!.kill).toHaveBeenCalledTimes(1);
    }
  });

  it("#3636: a stale grant and old controls cannot reach a second press, even on synchronous finish", () => {
    const { start, helpers, reports, renderer } = windowCheck();
    const first = start();
    first.cancel();
    first.cancel();
    const second = start();
    helpers[0]!.say(ready);
    renderer.emit("clawtrate:dictation", {}, 1, { kind: "ready" });
    first.finish();
    const child = helpers[1]!;
    child.say(ready);
    child.stdin.on("data", () => child.say({ final: "Done." }));
    second.finish();
    second.finish();
    second.cancel();
    expect(reports).toEqual([{ kind: "ready" }, { ...result, text: "Done.", final: true }]);
    expect(child.kill).toHaveBeenCalledTimes(1);
  });

  it("#3636: a synchronous startup failure reports a single plain reason", () => {
    const failed = vi.fn();
    const handle = listen(() => {
      throw new Error("private detail");
    }, failed);
    expect(failed).toHaveBeenCalledExactlyOnceWith({
      kind: "failed",
      message: "Speech recognition ran into a problem.",
    });
    handle.finish();
    handle.cancel();
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("#3636: with the switch Off, a page that asks to listen is refused by the app itself", () => {
    const { start, renderer, helpers, checks, reports, turnOff, speech } = windowCheck();
    expect(speech.choice!.on()).toBe(true);
    turnOff();
    start();
    // Past the preload too: straight to the main process, as a page that is not trusted might.
    renderer.send("clawtrate:dictate", "listen", 7);
    expect(checks).toHaveLength(0);
    expect(helpers).toHaveLength(0);
    expect(reports).toEqual([{ kind: "hidden" }]);
  });

  it("#3636: a switch kept On shows On after a relaunch, whenever the page asks", () => {
    // It asks while the engine starts, before main knows its window: told once it does.
    const early = windowCheck({ launching: true });
    const changed = vi.fn();
    early.speech.choice!.subscribe(changed);
    expect(early.speech.choice!.on()).toBe(false);
    early.started();
    early.host.tell();
    expect(early.speech.choice!.on()).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    // Reloaded while the engine starts: the document there then is the one told.
    const again = windowCheck({ launching: true });
    const second = again.reload();
    expect(second.choice!.on()).toBe(false);
    again.started();
    again.host.tell();
    expect(second.choice!.on()).toBe(true);
    // Told before any document listens, or reloaded later: the page's own question is answered.
    const late = windowCheck({ launching: true });
    late.renderer.removeAllListeners();
    late.started();
    late.host.tell();
    expect(late.reload().choice!.on()).toBe(true);
    expect(late.reload().choice!.on()).toBe(true);
    // A window opened after the launch, reopened or the first after a login launch: no telling.
    expect(windowCheck().speech.choice!.on()).toBe(true);
    // Kept Off, it is told Off.
    const off = windowCheck({ launching: true });
    off.turnOff();
    off.started();
    off.host.tell();
    expect(off.speech.choice!.on()).toBe(false);
  });

  it("#7227: a window that stops responding releases the microphone and gets its words on return", () => {
    const { win, start, helpers, reports, event, host } = windowCheck();
    const pending: (() => void)[] = [];
    const reply = event.reply;
    event.reply = (...args) => {
      pending.push(() => reply(...args));
      return true;
    };
    start();
    const child = helpers[0]!;
    child.say(ready);
    child.say({ words: "Draft" });
    win.emit("unresponsive");
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(host.on()).toBe(false);
    child.say({ words: "Late" });
    expect(reports).toEqual([]);
    event.reply = reply;
    win.emit("responsive");
    for (const deliver of pending) deliver();
    expect(reports).toEqual([{ kind: "ready" }, result, { kind: "hidden" }]);
    expect(helpers).toHaveLength(1);
    start().cancel();
    expect(helpers).toHaveLength(2);
  });

  it("#3636: locking the Mac or its going to sleep ends a dictation and keeps its words", () => {
    for (const event of ["lock-screen", "suspend"]) {
      const { host, start, helpers, reports } = windowCheck();
      const power = new EventEmitter();
      hideWhenAway(power as unknown as PowerMonitor, host.hide);
      // With nothing listening it is nothing.
      power.emit(event);
      expect(reports).toEqual([]);
      start();
      const child = helpers[0]!;
      child.say(ready);
      child.say({ words: "Draft" });
      power.emit("unlock-screen");
      power.emit("resume");
      expect(child.kill).not.toHaveBeenCalled();
      power.emit(event);
      child.say({ words: "late" });
      expect(child.kill).toHaveBeenCalledTimes(1);
      expect(reports).toEqual([{ kind: "ready" }, result, { kind: "hidden" }]);
    }
  });

  it("#3636: Off ends a dictation and shows Off even when its file can't be removed", () => {
    const kept = join(tempDir("dictate-switch-"), "dictate");
    writeFileSync(kept, "on");
    const { speech, start, helpers, checks, reports } = windowCheck({ kept });
    expect(speech.choice!.on()).toBe(true);
    rmSync(kept);
    mkdirSync(kept);
    start();
    helpers[0]!.say(ready);
    helpers[0]!.say({ words: "Draft" });
    const heard: boolean[] = [];
    speech.choice!.subscribe(() => heard.push(speech.choice!.on()));
    speech.choice!.set(false);
    expect(helpers[0]!.kill).toHaveBeenCalledTimes(1);
    expect(reports).toEqual([{ kind: "ready" }, result, { kind: "hidden" }]);
    start();
    expect(checks).toHaveLength(1);
    // On can't be kept either: the page hears an answer all the same, and it is Off.
    speech.choice!.set(true);
    expect(heard).toEqual([false, false]);
  });

  it("#4658: the window knows while it dictates, and is told as it begins, so no sample is heard", () => {
    const { host, start, began, turnOff } = windowCheck();
    expect(host.on()).toBe(false);
    const listening = start();
    expect(began).toHaveBeenCalledTimes(1);
    expect(host.on()).toBe(true);
    listening.cancel();
    expect(host.on()).toBe(false);
    turnOff();
    start();
    expect(began).toHaveBeenCalledTimes(1);
    expect(host.on()).toBe(false);
  });

  it("#3636: the switch changes only from a person's press, and every page hears it change", () => {
    const { speech, choice, switched, renderer } = windowCheck();
    switched.mockReturnValueOnce(false);
    speech.choice!.set(false);
    renderer.send("clawtrate:dictate", "switch", "off");
    expect(choice.set).not.toHaveBeenCalled();
    expect(speech.choice!.on()).toBe(true);
    const changed = vi.fn();
    const unsubscribe = speech.choice!.subscribe(changed);
    speech.choice!.set(false);
    expect(choice.set).toHaveBeenCalledExactlyOnceWith(false);
    expect(speech.choice!.on()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
    unsubscribe();
    speech.choice!.set(true);
    expect(speech.choice!.on()).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("#3636: turning the switch Off ends a dictation, even one still starting, and keeps its words", () => {
    for (const when of ["checking", "asking", "listening"] as const) {
      const { speech, start, hold, checks, helpers, reports } = windowCheck();
      if (when === "checking") hold();
      start();
      if (when === "listening") {
        helpers[0]!.say(ready);
        helpers[0]!.say({ words: "Draft" });
      }
      speech.choice!.set(false);
      const child = when === "checking" ? checks[0]! : helpers[0]!;
      child.say(ready);
      expect(child.kill).toHaveBeenCalledTimes(1);
      expect(helpers).toHaveLength(when === "checking" ? 0 : 1);
      expect(reports).toEqual(
        when === "listening"
          ? [{ kind: "ready" }, result, { kind: "hidden" }]
          : [{ kind: "hidden" }],
      );
    }
  });

  function finishing(delay = 40) {
    vi.useFakeTimers();
    const { speech, helpers, event } = windowCheck();
    const put: string[] = [];
    const box = createDictation(speech, vi.fn(), (words) => put.push(words));
    box.start();
    const child = helpers[0]!;
    child.say(ready);
    child.say({ words: "Draft" });
    box.done();
    vi.advanceTimersByTime(990);
    const reply = event.reply;
    event.reply = (...args) => {
      setTimeout(() => reply(...args), delay);
      return true;
    };
    return { box, child, put };
  }

  it.each([
    ["settled words", { final: "Draft complete." }, "Draft complete.", null],
    ["a failure", { failed: "Unconfirmed." }, "Draft revised", { kind: "unconfirmed" }],
  ] as const)("#6486: Done waits for %s on the way to the window", (_, last, text, line) => {
    const { box, child, put } = finishing();
    child.say({ words: "Draft revised" });
    child.say(last);
    vi.advanceTimersByTime(10);
    expect(put).toEqual([]);
    vi.advanceTimersByTime(30);
    expect(put).toEqual([text]);
    expect(box.view()).toEqual({ phase: "off", line });
    child.say({ final: "Too late." });
    vi.advanceTimersByTime(2_000);
    expect(put).toEqual([text]);
  });

  it("#6486: a final that misses the window’s deadline cannot replace the draft", () => {
    const { box, child, put } = finishing(1_020);
    child.say({ final: "Draft complete." });
    vi.advanceTimersByTime(1_010);
    expect(put).toEqual(["Draft"]);
    expect(box.view()).toEqual({ phase: "off", line: { kind: "unconfirmed" } });
    box.clearLine();
    vi.advanceTimersByTime(10);
    expect(box.view()).toEqual({ phase: "off", line: null });
    expect(put).toEqual(["Draft"]);
  });

  it("#6486: leaving takes the last words once even with a final on the way", () => {
    const { box, child, put } = finishing();
    child.say({ final: "Draft complete." });
    vi.advanceTimersByTime(11);
    expect(box.leave()).toBe("Draft");
    vi.advanceTimersByTime(50);
    expect(put).toEqual([]);
    expect(box.view()).toEqual({ phase: "off", line: null });
  });

  it("#3636: a helper crash keeps the last revision and a fresh press starts cleanly", () => {
    const { start, helpers, reports } = windowCheck();
    start();
    const child = helpers[0]!;
    child.say(ready);
    child.say({ words: "Draft" });
    child.emit("close", 1);
    child.say({ words: "stale" });
    start().cancel();
    expect(helpers).toHaveLength(2);
    expect(reports).toEqual([
      { kind: "ready" },
      result,
      expect.objectContaining({ kind: "failed" }),
    ]);
  });
});

describe("the language Dictate listens for", () => {
  /** The real choice in a folder of its own, on a stand-in for `--languages`. */
  function choosing(line: unknown = { own: "en-US", languages: ["de-DE", "en-US"] }, code = 0) {
    const file = join(tempDir("speech-language-"), "speech-language");
    const changed = vi.fn();
    const modes: unknown[] = [];
    const launch = () =>
      speechLanguage(
        (...given) => {
          modes.push(given);
          const child = new Fake();
          queueMicrotask(() => {
            child.say(line);
            child.emit("close", code);
          });
          return child;
        },
        file,
        changed,
      );
    return { file, changed, modes, launch, language: launch() };
  }
  const here = ["de-DE", "en-US"];

  it("#4658: a language the person chose is the one checked and listened for, also in the next launch, and the Mac's own again names none", async () => {
    const { launch, language, changed, modes } = choosing();
    const first = windowCheck({ language });
    expect(await first.speech.languages!.read()).toEqual({ chosen: null, own: "en-US", here });
    first.start().cancel();
    expect(first.spoken).toEqual([["--probe"], ["--listen"]]);
    expect(await first.speech.languages!.choose("de-DE")).toMatchObject({ chosen: "de-DE" });
    expect(changed).toHaveBeenCalledTimes(1);
    const next = windowCheck({ language: launch() });
    next.start().cancel();
    expect(next.spoken).toEqual([
      ["--probe", "de-DE"],
      ["--listen", "de-DE"],
    ]);
    expect(await next.speech.languages!.choose(null)).toMatchObject({ chosen: null });
    next.start();
    expect(next.spoken.slice(2)).toEqual([["--probe"], ["--listen"]]);
    // Choosing asks the helper nothing, and no list is read for a launch or a press.
    expect(modes).toEqual([["--languages"]]);
  });

  it("#4658: main refuses a language that isn't in the helper's list, whatever the page sends", async () => {
    const { file, language, changed } = choosing();
    const { speech, renderer, start, spoken } = windowCheck({ language });
    // Before the list was ever read, too.
    expect(await speech.languages!.choose("de-DE")).toMatchObject({ chosen: null });
    await speech.languages!.read();
    for (const value of ["fr-FR", "--speak", "de-DE\n", "", 4, undefined, ["de-DE"], {}])
      renderer.send("clawtrate:dictate", "language", 99, value);
    expect(language.chosen()).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    expect(() => readFileSync(file)).toThrow();
    start();
    expect(spoken).toEqual([["--probe"], ["--listen"]]);
  });

  it("#4658: languages that can't be read are none, and the choice stays", async () => {
    for (const [line, code] of [
      ["?", 0],
      [{ own: "en-US", languages: "en-US" }, 0],
      [{ own: "en-US", languages: ["en-US", "--listen"] }, 0],
      [{ own: 1, languages: [] }, 0],
      [{ own: "en-US", languages: here }, 1],
      [{ own: null, languages: Array(2_000).fill("en-US") }, 0],
    ] as const) {
      const { file, launch } = choosing(line, code);
      writeFileSync(file, "de-DE");
      const language = launch();
      expect(await language.read()).toEqual({ chosen: "de-DE", own: null, here: null });
      expect(language.choose("en-US").chosen).toBe("de-DE");
      expect(language.choose(null).chosen).toBeNull();
    }
  });

  it("#4658: a kept file that names no language is the Mac's own, and a choice that can't be kept doesn't count", async () => {
    const { file, launch } = choosing();
    writeFileSync(file, "--speak");
    expect(launch().chosen()).toBeNull();
    rmSync(file);
    const language = launch();
    await language.read();
    mkdirSync(file);
    expect(language.choose("de-DE").chosen).toBeNull();
    expect(language.chosen()).toBeNull();
  });

  it("#4658: a chosen language that is gone starts no listening, and the reason names it and leads to the choice; the Mac's own leads nowhere", () => {
    for (const chosen of ["de-DE", null]) {
      const start = vi.fn(() => answering({ ...capable, locale: "de-DE", onDevice: false }));
      const sent: Report[] = [];
      listen(start, (event) => sent.push(event), chosen);
      expect(sent).toEqual([
        {
          kind: "failed",
          message: `This Mac can’t recognize German (Germany).${chosen ? " Choose another language." : ""}`,
          ...(chosen ? { language: true } : {}),
        },
      ]);
      expect(start).toHaveBeenCalledTimes(1);
    }
  });
});
