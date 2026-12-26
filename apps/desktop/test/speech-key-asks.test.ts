// Where a bot asked for a speech service's key that isn't there yet (#5132), over the app's own host
// code and store, against stand-ins for the system's storage and the service. No engine, no window,
// no real key, and nothing is sent anywhere.
import type { NoticeState, SpeechServiceId } from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import type { BrowserWindow, IpcRenderer } from "electron";
import { EventEmitter } from "node:events";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { askOf, carryOn, type AppSettingsPart } from "../src/host/app-settings.ts";
import { JUST_NOW_MS, speechKeyAsks } from "../src/main/speech-key-asks.ts";
import type { Carry } from "../src/main/speech-request.ts";
import { bindSpeechServices, speechServices } from "../src/main/speech-services.ts";
import { desktopServices } from "../src/preload/speech-services.ts";

/** Made up. No service gave it out. */
// No six characters of it in a row are ones an id or a time can have.
const KEY = "made-up-KEY-qrstuvwxyz-klmnop";
/** Every run of six characters of it, so that no part of it goes unseen. */
const PARTS = Array.from({ length: KEY.length - 5 }, (_, at) => KEY.slice(at, at + 6));
const partsIn = (text: string) => PARTS.filter((part) => text.includes(part));

const says = {
  works: () => Response.json({ text: "" }),
  refused: () => Response.json({ error: { code: "invalid_api_key" } }, { status: 401 }),
  credit: () => Response.json({ error: { code: "insufficient_quota" } }, { status: 429 }),
  notAllowed: () => Response.json({}, { status: 403 }),
  failed: () => Response.json({}, { status: 500 }),
};
const box: SecretBox = {
  available: async () => true,
  encrypt: async (text) => Buffer.from(text).map((byte) => byte ^ 0xa5),
  decrypt: async (data) => Buffer.from(data.map((byte) => byte ^ 0xa5)).toString(),
};
type Answer = (value: unknown) => void;
type Listener = (request: { requestId: string }, answer: Answer) => void;

/** The app: its store, its page's bridge, and the engine it carries for, which the test drives. */
async function app({ offered = true, page: hasPage = true, microphone = true } = {}) {
  let answer: () => Response | Promise<Response> = says.works;
  const send = vi.fn<Carry>(async () => answer());
  const folder = tempDir("key-asks-");
  const store = speechServices(
    folder,
    () => (offered ? box : null),
    () => {},
    send,
  );
  const clock = { now: 0 };
  let host: ReturnType<typeof bindSpeechServices> | undefined;
  const asks = speechKeyAsks({
    services: () => store.now(),
    microphone: () => microphone,
    hasPage: () => hasPage,
    changed: () => host?.tell(),
    now: () => clock.now,
  });
  let handler: (event: unknown, ...args: unknown[]) => unknown;
  /** Everything that crosses between the page and the main process, but the key on its way in. */
  const said: unknown[] = [];
  const contents = Object.assign(new EventEmitter(), {
    ipc: { handle: (_: string, given: typeof handler) => void (handler = given) },
    send(channel: string, ...args: unknown[]) {
      said.push(...args);
      renderer.emit(channel, {}, ...args);
    },
  });
  const renderer = Object.assign(new EventEmitter(), {
    async invoke(_: string, ...args: unknown[]) {
      const given = await handler({ sender: contents }, ...args);
      said.push(given);
      return given;
    },
  });
  const window = { webContents: contents } as unknown as BrowserWindow;
  host = bindSpeechServices(window, store, () => () => true, asks);
  const page = desktopServices(renderer as unknown as IpcRenderer, () => true);

  let listener: Listener;
  const state = { tasksByBot: { ada: [{ key: "t-1" }, { key: "t-2" }] } } as unknown as NoticeState;
  const client = {
    state,
    carryAppSettings: (given: Listener) => ((listener = given), () => {}),
  };
  const other: AppSettingsPart = { settings: ["appearance"], ask: () => ({ refused: "busy" }) };
  let queue: Promise<unknown> = Promise.resolve();
  carryOn(client as never, [other, asks.part], (work) => {
    const next = queue.then(work);
    queue = next;
    return next;
  });
  // The page's own first look has its answer.
  await tick();
  let requests = 0;
  /** A bot's call, and what the engine is sent for it. */
  const ask = (taskId = "t-1", service: string = "openai") => {
    const answered = vi.fn<Answer>();
    const request = { do: "open", setting: "speech_key", value: service, of: taskId };
    listener({ requestId: `r-${++requests}`, ...request }, answered);
    return { answered };
  };
  const line = (taskId: string, service: SpeechServiceId) =>
    page.now()!.asks!.find((each) => each.taskId === taskId && each.service === service)!.id;
  return {
    ...{ ask, page, store, asks, said, folder, contents, send, clock },
    answers: (next: typeof answer) => (answer = next),
    request: (given: object) =>
      new Promise((resolve) => listener({ requestId: `r-${++requests}`, ...given }, resolve)),
    /** The chats that show a button, as the page is told. */
    buttons: () => (page.now()?.asks ?? []).map(({ taskId, service }) => `${taskId} ${service}`),
    /** The person presses the button of the chat's line, which opens its sheet. */
    async open(taskId = "t-1", service: SpeechServiceId = "openai") {
      page.onAsked!(line(taskId, service));
      await tick();
    },
    /** They close the line instead. */
    async dismiss(taskId = "t-1", service: SpeechServiceId = "openai") {
      page.closeAsked!(line(taskId, service));
      await tick();
    },
    /** A press of Use on the sheet. */
    async use(...given: Parameters<typeof page.use>) {
      const came = await page.use(...given);
      await tick();
      return came;
    },
    async close() {
      page.stopUse();
      page.onAsked!(null);
      await tick();
    },
  };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
const key = (result: string, microphone = true) => ({ key: { result, microphone } });

describe("#5132: a bot waits while the person adds a speech service's key", () => {
  it("#5132: no part of a key is in what a bot is answered, what the page is told, what is logged or what is kept", async () => {
    const written: string[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      const spy = vi.spyOn(stream, "write").mockImplementation((text) => {
        written.push(String(text));
        return true;
      });
      onTestFinished(() => spy.mockRestore());
    }
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      const spy = vi.spyOn(console, level).mockImplementation((...args) => {
        written.push(args.map(String).join(" "));
      });
      onTestFinished(() => spy.mockRestore());
    }
    // A service that gives the key back in all it says is the worst there is.
    const echoes = (status: number) => () =>
      new Response(JSON.stringify({ text: KEY, error: { code: KEY, message: KEY } }), {
        status,
        statusText: KEY,
      });
    const seen: unknown[] = [];
    for (const answer of [200, 401, 402, 403, 429, 500].map(echoes).concat(() => {
      throw new Error(KEY);
    })) {
      const e = await app();
      e.answers(answer);
      const { answered } = e.ask();
      await tick();
      await e.open();
      seen.push(await e.use("openai", KEY));
      expect(answered).toHaveBeenCalledOnce();
      seen.push(...answered.mock.calls.flat(), ...e.said, e.asks.shown(), e.page.now());
      for (const name of readdirSync(e.folder))
        seen.push(name, readFileSync(join(e.folder, name), "latin1"));
      // The key did go where it should: once, to the service.
      expect(e.send).toHaveBeenCalledOnce();
    }
    const all = JSON.stringify(seen) + written.join("\n");
    expect(partsIn(KEY)).toHaveLength(PARTS.length);
    expect(partsIn(all)).toEqual([]);
  });

  it("#5132: each end of a key reaches the bot as its one word, with whether the microphone shows", async () => {
    for (const [answer, word] of [
      [says.works, "works"],
      [says.refused, "refused"],
      [says.credit, "no-credit"],
      [says.notAllowed, "not-allowed"],
      [says.failed, "unchecked"],
    ] as const)
      for (const microphone of [true, false]) {
        const e = await app({ microphone });
        e.answers(answer);
        const { answered } = e.ask();
        await tick();
        await e.open();
        await e.use("openai", KEY);
        expect(answered.mock.calls, word).toEqual([[key(word, microphone)]]);
      }
    // One kept before is used as it is, and never tried.
    const e = await app();
    await e.store.use("openai", KEY);
    await e.store.leave("device");
    e.send.mockClear();
    const { answered } = e.ask();
    await tick();
    await e.open();
    await e.use("openai", null);
    expect(answered.mock.calls).toEqual([[key("kept")]]);
    expect(e.send).not.toHaveBeenCalled();
  });

  it("#5132: what isn't a key, or couldn't be kept, ends no wait: the sheet says why, and stays", async () => {
    const e = await app();
    const { answered } = e.ask();
    await tick();
    await e.open();
    expect(await e.use("openai", "short")).toMatchObject({ used: false });
    expect(await e.use("openai", null)).toMatchObject({ used: false });
    expect(answered).not.toHaveBeenCalled();
  });

  it("#5132: the line stays after the page is closed and after the bot has gone on, until a key is there", async () => {
    const e = await app();
    expect(e.buttons()).toEqual([]);
    const first = e.ask();
    await tick();
    expect(e.buttons()).toEqual(["t-1 openai"]);
    await e.open();
    await e.close();
    expect(first.answered.mock.calls).toEqual([[key("closed")]]);
    expect(e.buttons()).toEqual(["t-1 openai"]);
    // A key that comes with no bot waiting is used all the same, and takes the line with it.
    await e.open();
    await e.use("openai", KEY);
    expect(e.store.dictation()).toBe("openai");
    expect(e.buttons()).toEqual([]);
    await e.close();
    expect(first.answered).toHaveBeenCalledOnce();
  });

  it("#5132: a line the person closes is gone, and the bot that waits on it is told that there is no key yet", async () => {
    const e = await app();
    const [one, two] = [e.ask("t-1"), e.ask("t-2")];
    await tick();
    await e.dismiss("t-1");
    expect(one.answered.mock.calls).toEqual([[key("later")]]);
    expect(two.answered).not.toHaveBeenCalled();
    expect(e.buttons()).toEqual(["t-2 openai"]);
    // Asked again, the chat has one again.
    e.ask("t-1");
    await tick();
    expect(e.buttons()).toEqual(["t-2 openai", "t-1 openai"]);
  });

  it("#5132: two chats that ask for one service each show a line, and a key that works is one for both", async () => {
    const e = await app();
    const [one, two] = [e.ask("t-1"), e.ask("t-2")];
    await tick();
    expect(e.buttons()).toEqual(["t-1 openai", "t-2 openai"]);
    await e.open("t-1");
    // A refused key, and a sheet closed, are the news of the chat it was opened from alone.
    e.answers(says.refused);
    await e.use("openai", KEY);
    expect(one.answered.mock.calls).toEqual([[key("refused")]]);
    expect(two.answered).not.toHaveBeenCalled();
    expect(e.buttons()).toEqual(["t-1 openai", "t-2 openai"]);
    const again = e.ask("t-1");
    e.answers(says.works);
    await e.use("openai", KEY);
    expect(again.answered.mock.calls).toEqual([[key("works")]]);
    expect(two.answered.mock.calls).toEqual([[key("works")]]);
    expect(e.buttons()).toEqual([]);
  });

  it("#5132: two chats that ask for two services are answered each by its own", async () => {
    const e = await app();
    const [one, two] = [e.ask("t-1", "openai"), e.ask("t-2", "elevenlabs")];
    await tick();
    await e.open("t-1", "openai");
    await e.use("openai", KEY);
    await e.close();
    expect(one.answered.mock.calls).toEqual([[key("works")]]);
    expect(two.answered).not.toHaveBeenCalled();
    expect(e.buttons()).toEqual(["t-2 elevenlabs"]);
  });

  it("#5132: a second ask in one chat, also while the page is open, waits on the same line", async () => {
    const e = await app();
    const first = e.ask();
    const second = e.ask();
    await tick();
    expect(e.buttons()).toEqual(["t-1 openai"]);
    await e.open();
    const third = e.ask();
    await tick();
    expect(e.buttons()).toEqual(["t-1 openai"]);
    await e.close();
    for (const { answered } of [first, second, third])
      expect(answered.mock.calls).toEqual([[key("closed")]]);
  });

  it("#5132: a service that Dictate uses already is answered at once with no line: as just tried for a minute, then as saved earlier", async () => {
    const e = await app();
    e.ask();
    await tick();
    await e.open();
    e.answers(says.refused);
    await e.use("openai", KEY);
    // The next key is pasted before the bot that was told of the refused one can ask again.
    e.answers(says.works);
    await e.use("openai", KEY);
    for (const [wait, word] of [
      [JUST_NOW_MS - 1, "works"],
      [1, "in-use"],
    ] as const) {
      e.clock.now += wait;
      for (const chat of ["t-1", "t-2"]) {
        const { answered } = e.ask(chat);
        await tick();
        expect(answered.mock.calls).toEqual([[key(word)]]);
      }
    }
    expect(e.buttons()).toEqual([]);
    // A key that is there while the device does the work waits for the person's own press.
    await e.page.leave("device");
    const { answered } = e.ask();
    await tick();
    expect(answered).not.toHaveBeenCalled();
    expect(e.buttons()).toEqual(["t-1 openai"]);
    await e.open();
    await e.use("openai", null);
    expect(answered.mock.calls).toEqual([[key("kept")]]);
    // The press is over: asked again a moment later, no page was opened.
    const again = e.ask();
    await tick();
    expect(again.answered.mock.calls).toEqual([[key("in-use")]]);
  });

  it("#5132: a key that is saved while Dictate can't be set to use it leaves the line there, and the page hears of the key", async () => {
    const e = await app();
    const { answered } = e.ask();
    await tick();
    await e.open();
    // Nothing can be written where the choice is kept.
    mkdirSync(join(e.folder, "dictate-with"));
    expect(await e.use("openai", KEY)).toMatchObject({ used: false });
    expect(answered).not.toHaveBeenCalled();
    expect(e.buttons()).toEqual(["t-1 openai"]);
    expect(e.page.now()).toMatchObject({ dictation: "device", keys: ["openai"] });
  });

  it("#5132: the other service's page, open already or used from this one, is no answer to this one", async () => {
    const e = await app();
    const [eleven, open] = [e.ask("t-1", "elevenlabs"), e.ask("t-1", "openai")];
    await tick();
    await e.open("t-1", "openai");
    e.answers(says.refused);
    await e.use("elevenlabs", KEY);
    expect(open.answered).not.toHaveBeenCalled();
    e.answers(says.works);
    await e.use("openai", KEY);
    await e.close();
    expect(open.answered.mock.calls).toEqual([[key("works")]]);
    expect(eleven.answered).not.toHaveBeenCalled();
    expect(e.buttons()).toEqual(["t-1 elevenlabs"]);
    // Going from one line's page to the other's leaves the first.
    e.ask("t-2", "elevenlabs");
    await tick();
    await e.open("t-1", "elevenlabs");
    await e.open("t-2", "elevenlabs");
    expect(eleven.answered.mock.calls).toEqual([[key("closed")]]);
    await e.close();
    // The person who opens that page in Settings by themselves answers it all the same.
    const later = e.ask("t-1", "elevenlabs");
    await tick();
    await e.use("elevenlabs", KEY);
    expect(later.answered.mock.calls).toEqual([[key("works")]]);
    expect(e.buttons()).toEqual([]);
  });

  it("#5132: a page that loads again, crashes or closes has left the key's page, and every line stays", async () => {
    for (const [event, ...args] of [
      ["did-start-navigation", { isMainFrame: true, isSameDocument: false }],
      ["render-process-gone"],
      ["destroyed"],
    ] as const) {
      const e = await app();
      const [one, two] = [e.ask("t-1"), e.ask("t-2")];
      await tick();
      await e.open("t-1");
      e.contents.emit(event, ...args);
      await tick();
      expect(one.answered.mock.calls, event).toEqual([[key("closed")]]);
      expect(two.answered).not.toHaveBeenCalled();
      expect(e.buttons()).toEqual(["t-1 openai", "t-2 openai"]);
    }
  });

  it("#5132: where no key can be kept, with no window, or for a chat the app doesn't show, no line shows", async () => {
    for (const [e, taskId, refused] of [
      [await app({ offered: false }), "t-1", "not-here"],
      [await app({ page: false }), "t-1", "no-window"],
      [await app(), "t-9", "not-found"],
    ] as const) {
      const { answered } = e.ask(taskId);
      await tick();
      expect(answered.mock.calls).toEqual([[{ refused }]]);
      expect(e.asks.shown()).toEqual([]);
    }
  });

  it("#5132: a request is taken only with exactly its fields, and nothing sets or reads a key", async () => {
    const open = { do: "open", setting: "speech_key", value: "openai", of: "t-1" };
    expect(askOf({ requestId: "r-1", ...open })).toEqual(open);
    for (const bad of [
      { ...open, setting: "appearance" },
      { ...open, of: undefined },
      { ...open, of: "" },
      { ...open, was: "x" },
      { ...open, key: "x" },
      { ...open, value: "" },
    ])
      expect(askOf({ requestId: "r-1", ...bad }), JSON.stringify(bad)).toBeUndefined();
    const e = await app();
    expect(await e.request({ ...open, value: "anthropic" })).toEqual({ refused: "not-allowed" });
    expect(await e.request({ do: "set", setting: "speech_key", value: "x" })).toEqual({
      refused: "not-allowed",
    });
    expect(e.asks.part.ask({ do: "read" })).toEqual({ settings: [] });
  });

  it("#5132: a bot that waits holds up no change of a setting", async () => {
    const e = await app();
    const { answered } = e.ask();
    expect(await e.request({ do: "set", setting: "appearance", value: "dark" })).toEqual({
      refused: "busy",
    });
    expect(answered).not.toHaveBeenCalled();
  });
});
