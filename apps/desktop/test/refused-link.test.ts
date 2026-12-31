// A refusal for one task a command named, across Electron's IPC: main hands it over as a value
// (`crossedRefusal`), as IPC keeps only an error's words, and the window's bridge throws it again
// with that task. Any other error crosses as it is.
import {
  ACTIVE_RUN_MESSAGE,
  ActiveRunError,
  crossedRefusal,
  newTaskMade,
  refusedActiveRun,
  refusedFiles,
  unansweredSend,
  type BridgeCommand,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import type { DesktopHostApi } from "../src/preload/index.ts";
import { createDesktopBridge } from "../src/renderer/bridge-desktop.ts";

/** A window's bridge to main, whose session fails each command with the next of `failures`. */
async function windowBridge(failures: Error[]) {
  const api = {
    hello: async () => ({
      info: { kind: "desktop", version: "test" },
      state: {},
    }),
    onState: () => () => {},
    // As main's handler answers: the session's answer, a named refusal as a value, through a copy.
    send: async (_command: BridgeCommand) =>
      structuredClone(await Promise.reject(failures.shift()!).catch(crossedRefusal)),
  } as unknown as DesktopHostApi;
  return createDesktopBridge(api);
}

const send: BridgeCommand = {
  type: "sendMessage",
  key: "t1",
  text: "hi",
  mode: "auto",
  attachmentIds: [],
};

describe("a refused command, through the desktop's IPC", () => {
  it("reaches the window with the one task it names, and why when it is its state", async () => {
    const linked = "7d1c2b3a-4f5e-4a6b-8c7d-9e0f1a2b3c4d";
    const bridge = await windowBridge([
      Object.assign(new Error("That thread is archived."), {
        taskId: linked,
        linkState: "archived",
        other: "x",
      }),
      Object.assign(new Error("A message can't link its own thread."), {
        taskId: linked,
        linkState: "elsewhere",
      }),
    ]);
    const refused = await bridge.invoke(send).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toBe("That thread is archived.");
    expect({ ...(refused as object) }).toEqual({ taskId: linked, linkState: "archived" });
    const own = await bridge.invoke(send).catch((error: unknown) => error);
    expect({ ...(own as object) }).toEqual({ taskId: linked });
  });

  it("reaches the window marked when it is a send whose answer never came, never by its words", async () => {
    const lost = Object.assign(
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
      { unanswered: true },
    );
    const bridge = await windowBridge([
      lost,
      new Error(
        "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
      ),
    ]);
    const kept = await bridge.invoke(send).catch((error: unknown) => error);
    expect(unansweredSend(kept)).toBe(true);
    expect((kept as Error).message).toBe(
      "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
    );
    const plain = await bridge.invoke(send).catch((error: unknown) => error);
    expect(unansweredSend(plain)).toBe(false);
  });

  it("reaches the window saying a new task's unanswered first message went after its task was made", async () => {
    const words =
      "Your bots' computer didn't confirm this. Check whether it changed before you try again.";
    const made = Object.assign(new Error(words), { unanswered: true, taskMade: true });
    const unsure = Object.assign(new Error(words), { unanswered: true });
    // Only ever beside `unanswered`: alone it is no unanswered send, and doesn't cross.
    const alone = Object.assign(new Error(words), { taskMade: true });
    const bridge = await windowBridge([made, unsure, alone]);
    const create: BridgeCommand = { type: "createTask", botId: "b1", text: "hi", label: null };
    const kept = await bridge.invoke(create).catch((error: unknown) => error);
    expect(unansweredSend(kept)).toBe(true);
    expect(newTaskMade(kept)).toBe(true);
    expect({ ...(kept as object) }).toEqual({ unanswered: true, taskMade: true });
    const notKnown = await bridge.invoke(create).catch((error: unknown) => error);
    expect(unansweredSend(notKnown)).toBe(true);
    expect(newTaskMade(notKnown)).toBe(false);
    await expect(bridge.invoke(create)).rejects.toBe(alone);
  });

  it("F-770: reaches the window marked when it is an archive refused for a working task, never by its words", async () => {
    const bridge = await windowBridge([new ActiveRunError(), new Error(ACTIVE_RUN_MESSAGE)]);
    const archive: BridgeCommand = {
      type: "archiveTask",
      key: "t1",
      stop: false,
      stamp: { gatewayId: "engine-1", target: 1 },
    };
    const working = await bridge.invoke(archive).catch((error: unknown) => error);
    expect(refusedActiveRun(working)).toBe(true);
    expect((working as Error).message).toBe(ACTIVE_RUN_MESSAGE);
    expect({ ...(working as object) }).toEqual({ kind: "active-run" });
    const words = await bridge.invoke(archive).catch((error: unknown) => error);
    expect(refusedActiveRun(words)).toBe(false);
  });

  it("#4791: reaches the window with the files the engine keeps and those that are gone", async () => {
    const file = { id: "e-1", fileName: "beds.txt", mimeType: "text/plain", sizeBytes: 4 };
    const files = {
      kept: [{ id: "host-1", file }],
      missing: [{ id: "host-2", why: "gone" }],
    };
    const bridge = await windowBridge([Object.assign(new Error("Not now."), { files })]);
    const refused = await bridge.invoke(send).catch((error: unknown) => error);
    expect((refused as Error).message).toBe("Not now.");
    expect(refusedFiles(refused)).toEqual(files);
  });

  it("lets every other error cross as it is", async () => {
    const plain = new Error("A message links at most 8 threads.");
    const unnamed = Object.assign(new Error("Not sent."), { taskId: "not a task key" });
    const bridge = await windowBridge([plain, unnamed, new Error("Gone.")]);
    await expect(bridge.invoke(send)).rejects.toBe(plain);
    await expect(bridge.invoke(send)).rejects.toBe(unnamed);
    await expect(bridge.send(send)).rejects.toThrow("Gone.");
  });
});
