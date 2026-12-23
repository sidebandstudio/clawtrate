// The speech services' keys and the person's yes to one, against a stand-in for the system's secure
// storage: no Keychain, no service and no real key.
import type { SecretBox } from "@clawtrate/core/node";
import type { BrowserWindow, IpcMainInvokeEvent, IpcRenderer } from "electron";
import { EventEmitter } from "node:events";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  bindSpeechServices,
  SERVICE_PROBLEMS,
  speechServices,
} from "../src/main/speech-services.ts";
import { desktopServices } from "../src/preload/speech-services.ts";

/** Made up. No service gave it out. */
const KEY = "made-up-KEY-0123456789-abcdef";

/** Turned round and masked, so no part of what went in can be read in what comes out. */
const fakeBox = (over: Partial<SecretBox> = {}): SecretBox => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from(text).map((byte) => byte ^ 0xa5),
  decrypt: async (data) => Buffer.from(data.map((byte) => byte ^ 0xa5)).toString(),
  ...over,
});

/** The store, the main process's side of the bridge and the preload's, joined in memory. */
function check({ box = fakeBox() as SecretBox | null, folder = tempDir("services-") } = {}) {
  const changed = vi.fn();
  const store = speechServices(folder, () => box, changed);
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
  const contents = {
    ipc: { handle: (name: string, handler: never) => void handlers.set(name, handler) },
    send(channel: string, ...args: unknown[]) {
      said.push(...args);
      renderer.emit(channel, {}, ...args);
    },
  };
  let appPage = true;
  const host = bindSpeechServices(
    { webContents: contents } as unknown as BrowserWindow,
    store,
    (event: IpcMainInvokeEvent) => () => appPage && event.sender === (contents as never),
  );
  const pressed = vi.fn(() => true);
  const page = desktopServices(renderer as unknown as IpcRenderer, pressed);
  return {
    folder,
    store,
    changed,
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
    expect(await page.use("openai", KEY)).toBeNull();
    const now = { dictation: "openai", offered: ["openai", "elevenlabs"], keys: ["openai"] };
    expect(page.now()).toEqual(now);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(statSync(keyFile("openai")).mode & 0o777).toBe(0o600);
    for (const name of readdirSync(folder))
      expect(readFileSync(join(folder, name), "latin1")).not.toContain(KEY.slice(0, 8));
    expect(speechServices(folder, () => fakeBox(), changed).now()).toEqual(store.now());
  });

  it("#4658: the preload takes a yes only from a real press, and main answers only the app's own page", async () => {
    const { page, pressed, store, leavePage, handlers } = check();
    pressed.mockReturnValueOnce(false);
    expect(await page.use("openai", KEY)).toBe(SERVICE_PROBLEMS.unsaved);
    expect(store.now()).toMatchObject({ dictation: "device", keys: [] });
    const handler = handlers.get("clawtrate:speech-services")!;
    expect(await handler({ sender: {} }, "use", "openai", KEY)).toBeNull();
    leavePage();
    expect(await page.use("openai", KEY)).toBe(SERVICE_PROBLEMS.unsaved);
    expect(store.now()).toMatchObject({ dictation: "device", keys: [] });
  });

  it("#4658: a yes to one service is none to the other, and none without a key", async () => {
    const { page, store } = check();
    expect(await page.use("openai", null)).toBe(SERVICE_PROBLEMS.noKey);
    await page.use("openai", KEY);
    expect(await page.use("elevenlabs", null)).toBe(SERVICE_PROBLEMS.noKey);
    expect(store.now()).toMatchObject({ dictation: "openai", keys: ["openai"] });
    // Left and taken up again: the key is still here, and only a new yes uses it.
    await page.leave("off");
    expect(store.now()).toMatchObject({ dictation: "off", keys: ["openai"] });
    expect(await page.use("openai", null)).toBeNull();
    expect(store.dictation()).toBe("openai");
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
      expect(await store.use("openai", key)).toBe(SERVICE_PROBLEMS.notKey);
    for (const service of ["anthropic", "../dictate", "constructor", null])
      expect(await store.use(service, KEY)).toBe(SERVICE_PROBLEMS.unsaved);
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
    expect(await page.use("openai", KEY)).toBe(SERVICE_PROBLEMS.unsaved);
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
    expect(heard).toContain(SERVICE_PROBLEMS.unkept);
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
    expect(page.now()).toEqual(store.now());
  });
});
