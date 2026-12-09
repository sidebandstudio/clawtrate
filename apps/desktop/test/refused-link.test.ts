// A refusal for one task a command named, across Electron's IPC: main hands it over as a value
// (`crossedRefusal`), as IPC keeps only an error's words, and the window's bridge throws it again
// with that task. Any other error crosses as it is.
import { crossedRefusal, type BridgeCommand } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import type { DesktopHostApi } from "../src/preload/index.ts";
import { createDesktopBridge } from "../src/renderer/bridge-desktop.ts";

/** A window's bridge to main, whose session fails each command with the next of `failures`. */
async function windowBridge(failures: Error[]) {
  const api = {
    hello: async () => ({
      info: { kind: "desktop", version: "test", devGateway: null },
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

  it("lets every other error cross as it is", async () => {
    const plain = new Error("A message links at most 8 threads.");
    const unnamed = Object.assign(new Error("Not sent."), { taskId: "not a task key" });
    const bridge = await windowBridge([plain, unnamed, new Error("Gone.")]);
    await expect(bridge.invoke(send)).rejects.toBe(plain);
    await expect(bridge.invoke(send)).rejects.toBe(unnamed);
    await expect(bridge.send(send)).rejects.toThrow("Gone.");
  });
});
