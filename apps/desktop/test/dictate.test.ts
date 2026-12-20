// In-memory pipes stand in for both modes. No test invokes the Mac's helper or settings.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { BrowserWindow, IpcRenderer } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sandboxSpeech } from "../src/setup/dictate.ts";
import { listen, probe, type Report } from "../src/main/dictate.ts";
import { bindDictate } from "../src/main/dictate-window.ts";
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
function listening() {
  const child = new Fake();
  const sent: Report[] = [];
  const session = listen(
    () => child,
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

  it("#3636: checks capability without listening and keeps refused access actionable", async () => {
    const child = new Fake();
    const start = vi.fn(() => child);
    const offered = probe(start, new AbortController().signal);
    child.say(capable);
    child.emit("close", 0);
    expect(await offered).toBe(true);
    expect(start).toHaveBeenCalledExactlyOnceWith("--probe");
  });

  it("#3636: a bad, unsupported, stalled or interrupted probe offers nothing", async () => {
    vi.useFakeTimers();
    for (const value of [
      { ...capable, input: false },
      { ...capable, onDevice: false },
      { ...capable, speech: "yes" },
      { ...capable, extra: 1 },
      "x".repeat(4096),
      "duplicate",
      "stalled",
      "quit",
    ]) {
      const child = new Fake();
      const controller = new AbortController();
      const offered = probe(() => child, controller.signal);
      if (value === "quit") controller.abort();
      else if (value === "stalled") vi.advanceTimersByTime(3000);
      else {
        if (value === "duplicate") {
          child.say(capable);
          child.say(capable);
        } else child.say(value);
        child.emit("close", 0);
      }
      expect(await offered).toBe(false);
      expect(child.kill).toHaveBeenCalledTimes(1);
    }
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

// The real handlers on both sides, with synchronous delivery in both directions.
function windowCheck() {
  const helpers: Fake[] = [];
  const ipc = new EventEmitter();
  const contents = Object.assign(new EventEmitter(), { ipc });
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
  let current = true;
  const host = bindDictate(
    win as unknown as BrowserWindow,
    () => {
      const child = new Fake();
      helpers.push(child);
      return child;
    },
    (incoming) => () => incoming === (event as unknown) && current,
    () => false,
    open,
  );
  const pressed = vi.fn(() => true);
  const speech = desktopSpeech(renderer as unknown as IpcRenderer, pressed);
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
    start,
    navigate: () => {
      current = false;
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
