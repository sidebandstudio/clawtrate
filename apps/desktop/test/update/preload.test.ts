import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { DesktopHostApi } from "../../src/preload/index.ts";

it("delivers each update to later subscribers when the first throws", async () => {
  const events = new EventEmitter();
  const expose = vi.fn();
  vi.doMock("electron", () => ({
    ipcRenderer: events,
    contextBridge: { exposeInMainWorld: expose },
  }));
  await import("../../src/preload/index.ts");
  const api: DesktopHostApi = expose.mock.calls[0]![1];
  const first = vi.fn(() => {
    throw Error("subscriber closed");
  });
  const later = vi.fn();
  const stopFirst = api.desktopUpdates.subscribe(first);
  const stopLater = api.desktopUpdates.subscribe(later);
  const channel = "clawtrate:update:changed";
  for (const state of [{ kind: "checking" }, { kind: "failed", reason: "unreachable" }])
    events.emit(channel, {}, { state });
  expect(later.mock.calls).toEqual(first.mock.calls);
  expect(later).toHaveBeenCalledTimes(2);
  stopLater();
  events.emit(channel, {}, { state: { kind: "checking" } });
  expect(first).toHaveBeenCalledTimes(3);
  expect(later).toHaveBeenCalledTimes(2);
  stopFirst();
  expect(events.listenerCount(channel)).toBe(0);
});

it("sends only the declared update arguments over IPC", async () => {
  vi.resetModules();
  const invoke = vi.fn(),
    expose = vi.fn();
  vi.doMock("electron", () => ({
    ipcRenderer: { invoke },
    contextBridge: { exposeInMainWorld: expose },
  }));
  await import("../../src/preload/index.ts");
  const api: DesktopHostApi = expose.mock.calls[0]![1];
  const updates = api.desktopUpdates;
  const check = updates.check as (...args: unknown[]) => unknown;
  check("stable", 7, "https://unused.example");
  expect(invoke).toHaveBeenLastCalledWith("clawtrate:update:check", "stable", 7);
  for (const args of [[], ["other", 7], ["nightly", {}], ["stable", -1]]) {
    check(...args);
    expect(invoke).toHaveBeenLastCalledWith("clawtrate:update:check");
  }
  (updates.moveToApplications as (...args: unknown[]) => unknown)("/somewhere/else");
  expect(invoke).toHaveBeenLastCalledWith("clawtrate:update:move");
  for (const [name, channel, ...declared] of [
    ["chooseTrack", "track", "nightly"],
    ["download", "download", "opaque-id"],
    ["restart", "restart", "verified-id", 7],
  ] as const) {
    const call = updates[name] as (...args: unknown[]) => unknown;
    call(...declared, "https://unused.example");
    expect(invoke).toHaveBeenLastCalledWith("clawtrate:update:" + channel, ...declared);
    for (const input of [
      [],
      [{}],
      ...(name === "download" || name === "restart" ? [] : [["other"]]),
    ]) {
      call(...input);
      expect(invoke).toHaveBeenLastCalledWith("clawtrate:update:" + channel);
    }
  }
});

it("#8164: the list change event carries no computer data and stops on unsubscribe", async () => {
  vi.resetModules();
  const events = new EventEmitter();
  const expose = vi.fn();
  vi.doMock("electron", () => ({
    ipcRenderer: events,
    contextBridge: { exposeInMainWorld: expose },
  }));
  vi.doMock("../../src/main/chat-updates.ts", () => ({ CHAT_UPDATES: true }));
  try {
    await import("../../src/preload/index.ts");
    const api: DesktopHostApi = expose.mock.calls[0]![1];
    const changed = vi.fn();
    const stop = api.desktopUpdates.onComputersChanged!(changed);
    events.emit("clawtrate:update:computers-changed", {}, ["unexpected"]);
    stop();
    events.emit("clawtrate:update:computers-changed", {});
    expect(changed.mock.calls).toEqual([[]]);
  } finally {
    vi.doUnmock("../../src/main/chat-updates.ts");
    vi.resetModules();
  }
});

it("#9097: this Mac's update is offered only with chat updates on, and sends only what it declares", async () => {
  const load = async (on: boolean) => {
    vi.resetModules();
    const events = new EventEmitter();
    const invoke = vi.fn(async () => null);
    const expose = vi.fn();
    vi.doMock("electron", () => ({
      ipcRenderer: Object.assign(events, { invoke }),
      contextBridge: { exposeInMainWorld: expose },
    }));
    vi.doMock("../../src/main/chat-updates.ts", () => ({ CHAT_UPDATES: on }));
    await import("../../src/preload/index.ts");
    const api: DesktopHostApi = expose.mock.calls[0]![1];
    return { events, invoke, updates: api.desktopUpdates };
  };
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  try {
    expect((await load(false)).updates).not.toHaveProperty("thisMac");
    const { events, invoke, updates } = await load(true);
    const mac = updates.thisMac!;
    await (mac.update as (...args: unknown[]) => unknown)("a|", { now: true, path: "/x" }, "more");
    expect(invoke).toHaveBeenLastCalledWith("clawtrate:update:this-mac:update", "a|", {
      now: true,
    });
    await mac.stop();
    expect(invoke).toHaveBeenLastCalledWith("clawtrate:update:this-mac:stop");
    await (mac.openDownloadPage as (...args: unknown[]) => unknown)("https://elsewhere.example/");
    expect(invoke).toHaveBeenLastCalledWith("clawtrate:update:this-mac:download-page");
    invoke.mockRejectedValueOnce(new Error("no handler"));
    expect(await mac.get()).toBeNull();
    const listener = vi.fn();
    const stop = mac.subscribe(listener);
    events.emit("clawtrate:update:this-mac-changed", {}, { revision: 1 });
    stop();
    events.emit("clawtrate:update:this-mac-changed", {}, { revision: 2 });
    expect(listener.mock.calls).toEqual([[{ revision: 1 }]]);
  } finally {
    Object.defineProperty(process, "platform", platform);
    vi.doUnmock("../../src/main/chat-updates.ts");
    vi.resetModules();
  }
});
