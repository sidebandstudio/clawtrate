// The speech services' keys and the person's yes to one, against a stand-in for the system's secure
// storage: no Keychain, no service and no real key.
import type { SecretBox } from "@clawtrate/core/node";
import type { BrowserWindow, IpcMainInvokeEvent, IpcRenderer } from "electron";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  bindSpeechServices,
  SERVICE_PROBLEMS,
  speechServices,
} from "../src/main/speech-services.ts";
import type { SpeechKeyAsks } from "../src/main/speech-key-asks.ts";
import type { Carry } from "../src/main/speech-request.ts";
import { desktopServices } from "../src/preload/speech-services.ts";

/** Made up. No service gave it out. */
// No six characters of it in a row are ones an id or a time can have.
const KEY = "made-up-KEY-qrstuvwxyz-klmnop";
const USED = { used: true, says: null };
const refused = (says: string | null) => ({ used: false, says });
/** A service that hears no words in the silence, as one does with a key that works. */
const heardNothing: Carry = async () => Response.json({ text: "" });

/** Turned round and masked, so no part of what went in can be read in what comes out. */
const fakeBox = (over: Partial<SecretBox> = {}): SecretBox => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from(text).map((byte) => byte ^ 0xa5),
  decrypt: async (data) => Buffer.from(data.map((byte) => byte ^ 0xa5)).toString(),
  ...over,
});

/** The store, the main process's side of the bridge and the preload's, joined in memory. */
function check({
  box = fakeBox() as SecretBox | null,
  folder = tempDir("services-"),
  answer = heardNothing,
} = {}) {
  const changed = vi.fn();
  const send = vi.fn<Carry>(answer);
  const store = speechServices(folder, () => box, changed, send);
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  /** Everything the main process says to the page. */
  const said: unknown[] = [];
  const renderer = Object.assign(new EventEmitter(), {
    invoke: async (channel: string, ...args: unknown[]) => {
      const answer = await handlers.get(channel)!({ sender: contents }, ...args);
      said.push(answer);
      return answer;
    },
  });
  const contents = Object.assign(new EventEmitter(), {
    ipc: { handle: (name: string, handler: never) => void handlers.set(name, handler) },
    send(channel: string, ...args: unknown[]) {
      said.push(...args);
      renderer.emit(channel, {}, ...args);
    },
  });
  let appPage = true;
  const host = bindSpeechServices(
    { webContents: contents } as unknown as BrowserWindow,
    store,
    (event: IpcMainInvokeEvent) => () => appPage && event.sender === (contents as never),
    // No bot waits for a key here (speech-key-asks.test.ts).
    { shown: () => [], on() {}, came() {}, closed() {} } as unknown as SpeechKeyAsks,
  );
  const pressed = vi.fn(() => true);
  const page = desktopServices(renderer as unknown as IpcRenderer, pressed);
  return {
    folder,
    store,
    changed,
    send,
    said,
    host,
    page,
    pressed,
    handlers,
    contents,
    leavePage: () => {
      appPage = false;
    },
    keyFile: (service: string) => join(folder, `speech-key-${service}`),
  };
}

afterEach(() => vi.restoreAllMocks());

describe("the speech services", () => {
  it("#4658: a key and a yes are kept together, encrypted, and are there at the next launch", async () => {
    const { page, store, folder, keyFile, changed } = check();
    expect(await page.use("openai", KEY)).toEqual(USED);
    const now = { dictation: "openai", offered: ["openai", "elevenlabs"], keys: ["openai"] };
    expect(page.now()).toEqual({ ...now, asks: [] });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(statSync(keyFile("openai")).mode & 0o777).toBe(0o600);
    for (const name of readdirSync(folder))
      expect(readFileSync(join(folder, name), "latin1")).not.toContain(KEY.slice(0, 8));
    expect(speechServices(folder, () => fakeBox(), changed, heardNothing).now()).toEqual(
      store.now(),
    );
  });

  it("#4658: the preload takes a yes only from a real press, and main answers only the app's own page", async () => {
    const { page, pressed, store, leavePage, handlers } = check();
    pressed.mockReturnValueOnce(false);
    expect(await page.use("openai", KEY)).toEqual(refused(SERVICE_PROBLEMS.unsaved));
    expect(store.now()).toMatchObject({ dictation: "device", keys: [] });
    const handler = handlers.get("clawtrate:speech-services")!;
    expect(await handler({ sender: {} }, "use", "openai", KEY)).toBeNull();
    leavePage();
    expect(await page.use("openai", KEY)).toEqual(refused(SERVICE_PROBLEMS.unsaved));
    expect(store.now()).toMatchObject({ dictation: "device", keys: [] });
  });

  it("#4658: a yes to one service is none to the other, and none without a key", async () => {
    const { page, store } = check();
    expect(await page.use("openai", null)).toEqual(refused(SERVICE_PROBLEMS.noKey));
    await page.use("openai", KEY);
    expect(await page.use("elevenlabs", null)).toEqual(refused(SERVICE_PROBLEMS.noKey));
    expect(store.now()).toMatchObject({ dictation: "openai", keys: ["openai"] });
    // Left and taken up again: the key is still here, and only a new yes uses it.
    await page.leave("off");
    expect(store.now()).toMatchObject({ dictation: "off", keys: ["openai"] });
    expect(await page.use("openai", null)).toEqual(USED);
    expect(store.dictation()).toBe("openai");
  });

  it("#7442: an unreadable saved key leaves dictation on this Mac until a new key is given", async () => {
    const first = check();
    await first.page.use("openai", KEY);
    await first.page.leave("device");
    const box = fakeBox();
    const decrypt = vi.fn(box.decrypt).mockRejectedValueOnce(new Error("Unavailable"));
    const { page, store, send, changed, said } = check({
      folder: first.folder,
      box: { ...box, decrypt },
    });
    expect(await page.use("openai", null)).toEqual(
      refused("Couldn’t read the saved key on this Mac. Paste a new API key."),
    );
    expect(send).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(store.dictation()).toBe("device");
    expect(check({ folder: first.folder }).store.dictation()).toBe("device");
    expect(await store.key("openai")).toBe(KEY);
    expect(await page.use("openai", KEY + "new")).toEqual(USED);
    expect(await store.key("openai")).toBe(KEY + "new");
    expect(JSON.stringify(said)).not.toContain(KEY);
  });

  it("#7442: leaving while the saved key opens cancels the switch", async () => {
    const reading = Promise.withResolvers<string>();
    const began = Promise.withResolvers<void>();
    const { page, store } = check({
      box: fakeBox({
        decrypt: () => {
          began.resolve();
          return reading.promise;
        },
      }),
    });
    await page.use("openai", KEY);
    await page.leave("device");
    const using = page.use("openai", null);
    expect(await Promise.race([began.promise, using])).toBeUndefined();
    store.stopUse();
    reading.resolve(KEY);
    expect(await using).toEqual(refused(null));
    expect(store.dictation()).toBe("device");
  });

  it("#4658: what isn't a key or a service is refused, and changes nothing", async () => {
    const { store, folder } = check();
    for (const key of [
      "short",
      `${KEY} b`,
      `${KEY}\nX: y`,
      "ключ-ключ-ключ",
      "k".repeat(513),
      7,
      {},
    ])
      expect(await store.use("openai", key)).toEqual(refused(SERVICE_PROBLEMS.notKey));
    for (const service of ["anthropic", "../dictate", "constructor", null])
      expect(await store.use(service, KEY)).toEqual(refused(SERVICE_PROBLEMS.unsaved));
    expect(await store.leave("openai")).toBe(SERVICE_PROBLEMS.unsaved);
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#4658: Disconnect takes every key and yes away, and the device does the work again", async () => {
    const { page, store, folder } = check();
    await page.use("openai", KEY);
    await page.use("elevenlabs", KEY);
    expect(store.now().keys).toEqual(["openai", "elevenlabs"]);
    // As a crash between writing a key and putting it in place leaves it.
    writeFileSync(join(folder, "speech-key-openai.new"), "sealed");
    expect(await page.disconnect()).toBeNull();
    expect(page.now()).toMatchObject({ dictation: "device", keys: [] });
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#4658: a key still being encrypted as Disconnect is pressed is not kept after it", async () => {
    const sealing = Promise.withResolvers<void>();
    const box = fakeBox({
      encrypt: async (text) => {
        await sealing.promise;
        return Buffer.from(text).reverse();
      },
    });
    const { store, folder } = check({ box });
    const used = store.use("openai", KEY);
    const gone = store.disconnect();
    sealing.resolve();
    await Promise.all([used, gone]);
    expect(store.now()).toMatchObject({ dictation: "device", keys: [] });
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#4658: without secure storage no service is offered and no key is written", async () => {
    const { page, store, folder } = check({ box: null });
    expect(await page.use("openai", KEY)).toEqual(refused(SERVICE_PROBLEMS.unsaved));
    expect(store.now()).toEqual({ dictation: "device", offered: [], keys: [] });
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#4658: a kept choice that is anything else is the device", () => {
    for (const kept of ["openai ", "OPENAI", "", "toString"]) {
      const folder = tempDir("services-");
      writeFileSync(join(folder, "dictate-with"), kept);
      expect(check({ folder }).store.dictation(), JSON.stringify(kept)).toBe("device");
    }
  });

  it("#4658: nothing the main process says, throws or logs holds any part of a key", async () => {
    const logged: unknown[] = [];
    for (const way of ["log", "warn", "error", "info", "debug"] as const)
      vi.spyOn(console, way).mockImplementation((...words) => void logged.push(...words));
    const boxes: SecretBox[] = [
      fakeBox(),
      fakeBox({ available: async () => false }),
      fakeBox({ available: () => Promise.reject(new Error(`available ${KEY}`)) }),
      fakeBox({ encrypt: (text) => Promise.reject(new Error(`encrypt ${text}`)) }),
    ];
    const heard: unknown[] = [];
    for (const box of boxes) {
      const { page, host, said, store } = check({ box });
      heard.push(await page.use("openai", KEY), await page.use("openai", `${KEY} `));
      host.tell();
      heard.push(await page.disconnect(), store.now(), page.now(), ...said);
    }
    // A folder that can't be written.
    const missing = check({ folder: join(tempDir("services-"), "gone") });
    heard.push(await missing.page.use("openai", KEY), ...missing.said);
    expect(heard).toContainEqual(refused(SERVICE_PROBLEMS.unkept));
    const all = JSON.stringify([heard, logged]);
    for (let at = 0; at + 6 <= KEY.length; at++) expect(all).not.toContain(KEY.slice(at, at + 6));
    expect(existsSync(missing.folder)).toBe(false);
  });

  it("#4658: a page that asked too early is told once the app is up", () => {
    const { page, host, store } = check();
    const listener = vi.fn();
    page.subscribe(listener);
    host.tell();
    expect(listener).toHaveBeenCalled();
    expect(page.now()).toEqual({ ...store.now(), asks: [] });
  });
});

describe("a new speech key, tried before it is kept", () => {
  /** As a request ends that is let go: only then, and with an error. */
  const unanswered: Carry = (_url, { signal }) =>
    new Promise((_answer, end) => signal!.addEventListener("abort", () => end(signal!.reason)));
  const says =
    (status: number, body: unknown = {}): Carry =>
    async () =>
      Response.json(body, { status });
  const keptIn = (folder: string) =>
    Object.fromEntries(readdirSync(folder).map((name) => [name, readFileSync(join(folder, name))]));

  it.each([
    ["openai", "https://api.openai.com/v1/audio/transcriptions", "authorization", `Bearer ${KEY}`],
    ["elevenlabs", "https://api.elevenlabs.io/v1/speech-to-text", "xi-api-key", KEY],
  ] as const)(
    "#5131: %s is asked once, on the press, with a second of silence, and a key that works is used",
    async (service, url, header, value) => {
      const { page, send, store } = check();
      expect(send).not.toHaveBeenCalled();
      expect(await page.use(service, KEY)).toEqual(USED);
      expect(send).toHaveBeenCalledTimes(1);
      const [to, { headers, body, redirect }] = send.mock.calls[0]!;
      expect(to).toBe(url);
      expect(redirect).toBe("error");
      expect(headers).toEqual({ [header]: value });
      const sound = Buffer.from(await ((body as FormData).get("file") as File).arrayBuffer());
      expect(sound.subarray(44)).toEqual(Buffer.alloc(32_000));
      expect(store.now()).toMatchObject({ dictation: service, keys: [service] });
      // The key kept already is never tried again, also not when its service is taken up again.
      await page.leave("device");
      expect(await page.use(service, null)).toEqual(USED);
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("#5131: a refused key isn't kept, and an earlier key and the choice stay as they were", async () => {
    const { page, send, folder, changed, store } = check();
    send.mockImplementation(says(401, { error: { message: `Incorrect API key: ${KEY}` } }));
    expect(await page.use("openai", KEY)).toEqual(
      refused("OpenAI refused the key. Paste another one."),
    );
    expect(readdirSync(folder)).toEqual([]);
    expect(page.now()).toMatchObject({ dictation: "device", keys: [] });
    send.mockImplementation(heardNothing);
    await page.use("elevenlabs", KEY);
    await page.use("openai", KEY);
    await page.leave("off");
    const before = keptIn(folder);
    changed.mockClear();
    send.mockImplementation(says(401));
    expect(await page.use("elevenlabs", `${KEY}-2`)).toEqual(
      refused("ElevenLabs refused the key. Paste another one."),
    );
    expect(keptIn(folder)).toEqual(before);
    expect(changed).not.toHaveBeenCalled();
    expect(store.now()).toMatchObject({ dictation: "off", keys: ["openai", "elevenlabs"] });
    expect(await store.key("elevenlabs")).toBe(KEY);
  });

  const UNCHECKED = "The key is saved, but Clawtrate couldn’t check it with OpenAI.";
  it.each<[string, Carry, string]>([
    [
      "an account without credit",
      says(429, { error: { code: "credit_balance_exhausted" } }),
      "Your OpenAI account is out of credit or over its limit. Check it with OpenAI.",
    ],
    [
      "a service that can't be reached",
      () => Promise.reject(new TypeError(`fetch failed ${KEY}`)),
      UNCHECKED,
    ],
    ["a busy service", says(429, { error: { code: "rate_limit_exceeded" } }), UNCHECKED],
    [
      "a key that isn't allowed to do this",
      says(403),
      "OpenAI didn’t allow this request. Check what this key may do with OpenAI.",
    ],
    ["a service that failed", says(500, { error: KEY }), UNCHECKED],
  ])("#5131: %s keeps the key and uses it, and says so", async (_what, answer, sentence) => {
    const { page, send, store, said } = check({ answer });
    expect(await page.use("openai", KEY)).toEqual({ used: true, says: sentence });
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.now()).toMatchObject({ dictation: "openai", keys: ["openai"] });
    expect(await store.key("openai")).toBe(KEY);
    const all = JSON.stringify(said);
    for (let at = 0; at + 6 <= KEY.length; at++) expect(all).not.toContain(KEY.slice(at, at + 6));
  });

  it("#5131: a service that takes too long keeps the key too, within half a minute", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    const { page } = check({
      answer: (_url, { signal }) => Promise.reject(signal!.reason as Error),
    });
    expect(await page.use("openai", KEY)).toEqual({ used: true, says: UNCHECKED });
    expect(timeout.mock.lastCall![0]).toBeLessThan(30_000);
  });

  type Page = ReturnType<typeof check>;
  it.each<[string, (at: Page) => void]>([
    ["the sheet", ({ page }) => page.stopUse()],
    [
      "the page as another begins to load",
      ({ contents }) =>
        contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false }),
    ],
    ["the page for another", ({ contents }) => contents.emit("did-navigate")],
    ["a page that crashed", ({ contents }) => contents.emit("render-process-gone")],
    ["the window", ({ contents }) => contents.emit("destroyed")],
  ])("#5131: leaving %s ends the request, and the key isn't kept", async (_what, leave) => {
    const at = check({ answer: unanswered });
    const { page, send, folder, contents, changed } = at;
    const used = page.use("openai", KEY);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    // A step within the page leaves nothing, nor does a frame in it.
    contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
    contents.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
    expect(send.mock.calls[0]![1].signal!.aborted).toBe(false);
    leave(at);
    expect(await used).toEqual(refused(null));
    expect(send.mock.calls[0]![1].signal!.aborted).toBe(true);
    expect(readdirSync(folder)).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
    // The next press is a new one.
    send.mockImplementation(heardNothing);
    expect(await page.use("openai", KEY)).toEqual(USED);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("#5131: a key that works isn't kept either when the person left before it was written", async () => {
    const sealing = Promise.withResolvers<void>();
    const encrypt = vi.fn(async (text: string) => {
      await sealing.promise;
      return Buffer.from(text).reverse();
    });
    const { page, folder } = check({ box: fakeBox({ encrypt }) });
    const used = page.use("openai", KEY);
    await vi.waitFor(() => expect(encrypt).toHaveBeenCalled());
    page.stopUse();
    sealing.resolve();
    expect(await used).toEqual(refused(null));
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#5131: Disconnect pressed while a key is tried leaves no key and no choice", async () => {
    const answered = Promise.withResolvers<Response>();
    const { store, send, folder } = check({ answer: () => answered.promise });
    const used = store.use("openai", KEY);
    await vi.waitFor(() => expect(send).toHaveBeenCalled());
    const gone = store.disconnect();
    answered.resolve(Response.json({ text: "" }));
    await used;
    expect(await gone).toBeNull();
    expect(store.now()).toMatchObject({ dictation: "device", keys: [] });
    expect(readdirSync(folder)).toEqual([]);
  });

  it("#5131: a choice that couldn't be saved says so, with the key kept and the choice as it was", async () => {
    const { page, store, folder, changed } = check();
    // Where the choice is written first: a folder in its place can't be written over.
    mkdirSync(join(folder, "dictate-with.new"));
    expect(await page.use("openai", KEY)).toEqual(refused(SERVICE_PROBLEMS.unsaved));
    expect(page.now()).toMatchObject({ dictation: "device", keys: ["openai"] });
    expect(await store.key("openai")).toBe(KEY);
    expect(changed).not.toHaveBeenCalled();
  });

  it("#5131: nothing is sent without a press, for what isn't a key, or where none can be kept", async () => {
    const { page, pressed, send } = check();
    pressed.mockReturnValueOnce(false);
    await page.use("openai", KEY);
    await page.use("openai", "short");
    await page.use("openai", null);
    expect(send).not.toHaveBeenCalled();
    for (const box of [null, fakeBox({ available: async () => false })]) {
      const without = check({ box });
      await without.page.use("openai", KEY);
      expect(without.send).not.toHaveBeenCalled();
    }
  });
});
