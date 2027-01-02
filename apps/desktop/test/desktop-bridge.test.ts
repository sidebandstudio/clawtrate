// The window's bridge over the preload script's API: whatever a system's preload offers reaches the
// interface. The preload is the real one, over a stand-in for Electron.

import type { ClawtrateBridge } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopHostApi } from "../src/preload/index.ts";
import { createDesktopBridge } from "../src/renderer/bridge-desktop.ts";

const { platform, argv } = process;
afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  process.argv = argv;
  vi.unstubAllGlobals();
  vi.doUnmock("electron");
  vi.resetModules();
});

/** What a system's preload offers the page, with dictation and calls ready, and the page's bridge. */
async function windowOn(system: string, answer: (channel: string) => unknown = () => undefined) {
  Object.defineProperty(process, "platform", { value: system });
  process.argv = [...argv, "--clawtrate-dictate-ready", "--clawtrate-call-ready"];
  vi.stubGlobal("window", new EventTarget());
  vi.resetModules();
  const send = vi.fn();
  const expose = vi.fn();
  const hello = {
    info: { kind: "desktop", version: "test" },
    state: { connection: {} },
    origin: "test",
  };
  vi.doMock("electron", () => ({
    ipcRenderer: {
      send,
      invoke: vi.fn(async (channel: string) =>
        channel === "clawtrate:hello" ? hello : answer(channel),
      ),
      on: vi.fn(),
      removeListener: vi.fn(),
    },
    contextBridge: { exposeInMainWorld: expose },
    webFrame: { getZoomFactor: () => 1 },
  }));
  await import("../src/preload/index.ts");
  const api = expose.mock.calls[0]![1] as DesktopHostApi;
  return { api, bridge: await createDesktopBridge(api), send };
}

/** What the page's own script takes from the preload; the types keep out all that the bridge has. */
const PAGE_ONLY = [
  "platform",
  "zoomFactor",
  "draftPlace",
  "hello",
  "onState",
  "onStatePatch",
  "setBadge",
  "setUnsent",
  "onRestartWarning",
  "storageWritten",
  "draftCopy",
  "draftsAre",
  "draftsChanged",
  "onDraftCopyState",
  "copiedTheme",
  "setBackground",
  "computerKeys",
  "windowMenu",
  "onWindowMenuKey",
  "onFullScreen",
  "onDifferentiateColor",
  "onMenuShortcut",
  "onMenuUndo",
  "undoInPage",
] as const satisfies readonly Exclude<keyof DesktopHostApi, keyof ClawtrateBridge>[];

describe("the window's bridge to the app", () => {
  it("#8165: the preload offers the calls for a place in a draft", async () => {
    const { api } = await windowOn("darwin");
    expect(Object.keys(api.draftPlace!).sort()).toEqual(["save", "take"]);
  });

  it("#7027: a file the app doesn't take says why in the app's words alone", async () => {
    const { api } = await windowOn("darwin");
    const full = "Too many files are waiting to be sent. Send or remove some first.";
    const bridge = await createDesktopBridge({
      ...api,
      attach: async () => {
        throw new Error(`Error invoking remote method 'clawtrate:attach': Error: ${full}`);
      },
    });
    const file = { name: "beds.pdf", type: "application/pdf", data: new ArrayBuffer(1) };
    await expect(bridge.attach(file)).rejects.toMatchObject({ name: "Error", message: full });
  });

  it.each(["darwin", "win32"])(
    "#6091: on %s the app hears which chat is on screen, and none once it closes",
    async (system) => {
      const { bridge, send } = await windowOn(system);
      send.mockClear();
      bridge.chatOnScreen!("plan");
      bridge.chatOnScreen!(null);
      expect(send.mock.calls).toEqual([
        ["clawtrate:chat-on-screen", "plan"],
        ["clawtrate:chat-on-screen", null],
      ]);
    },
  );

  it("#7251: a refusal by the app's main process reads in its own words, whatever the page asked", async () => {
    let thrown: Error;
    const { bridge } = await windowOn("darwin", (channel) => {
      // The preload reads speech settings before the page asks for anything.
      if (channel === "clawtrate:speech-services") return null;
      // As Electron hands it to the page.
      throw new Error(`Error invoking remote method '${channel}': ${String(thrown)}`);
    });
    const named = (name: string, message: string) => Object.assign(new Error(message), { name });
    const file = { name: "plan.pdf", type: "application/pdf", data: new ArrayBuffer(1) };
    const asks: Record<string, () => Promise<unknown>> = {
      send: () => bridge.send({ type: "retry" }),
      invoke: () => bridge.invoke({ type: "readRoutine", id: "garden" }),
      attach: () => bridge.attach(file),
      save: () => bridge.save!(file),
      openPicture: () => bridge.openPicture!(file),
      chooseFolder: () => bridge.chooseFolder!(),
    };
    for (const [asked, ask] of Object.entries(asks))
      for (const each of [
        named("EngineRefusal", "That bot is not ready."),
        named("OutcomeUnknownError", "The engine didn't confirm it."),
        new Error("Choose a file: this one is empty."),
        // One with a name and no words, as a message taken back has.
        named("Withdrawn", ""),
      ]) {
        thrown = each;
        await expect(ask(), asked).rejects.toMatchObject({
          name: each.name,
          message: each.message,
        });
      }
  });

  it.each(["darwin", "win32", "linux"])(
    "#6091: on %s everything the preload offers the interface is on the bridge",
    async (system) => {
      const { api, bridge } = await windowOn(system);
      const offered = Object.keys(api).filter((name) => !PAGE_ONLY.includes(name as never));
      // A call's two parts go by names of their own.
      const names = offered.flatMap((name) => (name === "call" ? ["callSpeech", "voice"] : name));
      expect(names).toContain("onLowPower");
      expect(names.includes("callSpeech")).toBe(system === "darwin");
      expect(names.filter((name) => !bridge[name as keyof ClawtrateBridge])).toEqual([]);
    },
  );
});

describe("a command the main process refuses", () => {
  it("#6619: reaches every screen with the engine's words alone, its class as its name", async () => {
    const { api } = await windowOn("darwin");
    const refused = vi.fn(async () => {
      throw new Error(
        "Error invoking remote method 'clawtrate:command': EngineRefusal: Kiro: sign in first.",
      );
    });
    const bridge = await createDesktopBridge({ ...api, send: refused });
    const command = { type: "refreshAccounts", fresh: true } as const;
    for (const ask of [() => bridge.invoke(command), () => bridge.send(command)])
      await expect(ask()).rejects.toMatchObject({
        name: "EngineRefusal",
        message: "Kiro: sign in first.",
      });
    expect(refused).toHaveBeenCalledTimes(2);
  });
});
