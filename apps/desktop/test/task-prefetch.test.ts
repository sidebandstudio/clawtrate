// A sidebar preview belongs to this window, and is never the task the window remembers.
import { initialState, type BridgeCommand, type ClawtrateState } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopHostApi } from "../src/preload/index.ts";
import { createDesktopBridge } from "../src/renderer/bridge-desktop.ts";

const first = "first";
const next = "next";
const state: ClawtrateState = {
  ...initialState,
  connection: {
    ...initialState.connection,
    status: "connected",
    engine: true,
    gatewayId: "test-engine",
  },
  tasksByBot: {
    a: [first, next].map((key) => ({
      key,
      botId: "a",
      title: key,
      sessionId: null,
      updatedAt: null,
      preview: null,
      status: "idle",
      unread: true,
    })),
  },
};

async function windowBridge() {
  vi.useFakeTimers();
  const commands: BridgeCommand[] = [];
  let show!: (state: ClawtrateState) => void;
  const api = {
    hello: async () => ({ info: {}, state }),
    onState: (listener: typeof show) => {
      show = listener;
      return () => {};
    },
    send: vi.fn(async (command: BridgeCommand) => {
      commands.push(command);
    }),
  };
  const page = new EventTarget();
  const bridge = await createDesktopBridge(api as unknown as DesktopHostApi, page);
  return { page, bridge, commands, show, prepare: bridge.prefetchTask!, send: api.send };
}

afterEach(() => vi.useRealTimers());

describe("#3461: reading a likely next chat on the desktop", () => {
  it("#3461: passing over rows does nothing and a pause holds just one preview", async () => {
    const { prepare, commands } = await windowBridge();
    const leave = prepare(first, 150);
    vi.advanceTimersByTime(120);
    leave();
    const away = prepare(next, 150);
    vi.advanceTimersByTime(149);
    expect(commands).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(commands).toEqual([{ type: "openSession", key: next, preview: true }]);
    away();
    vi.advanceTimersByTime(1_000);
    expect(commands.at(-1)).toEqual({ type: "closeSession", key: next });
    expect(commands).toHaveLength(2);
  });

  it("#3461: pressing starts the read at once and a click takes it over even after a leave", async () => {
    const { bridge, prepare, commands } = await windowBridge();
    const pass = prepare(next, 150);
    pass();
    const lift = prepare(next, 0);
    lift();
    vi.advanceTimersByTime(35);
    await bridge.send({ type: "openSession", key: next });
    vi.runAllTimers();
    expect(commands).toEqual([
      { type: "openSession", key: next, preview: true },
      { type: "openSession", key: next },
    ]);
  });

  it("#3461: Search takes ownership, and a later hover cannot close its preview", async () => {
    const { bridge, prepare, commands } = await windowBridge();
    const release = prepare(first, 0);
    await bridge.invoke({ type: "openSession", key: first, preview: true });
    release();
    prepare(first, 0)();
    vi.runAllTimers();
    expect(commands).toEqual(Array(2).fill({ type: "openSession", key: first, preview: true }));
    await bridge.send({ type: "closeSession", key: first });
    expect(commands).toHaveLength(3);
  });

  it("#3461: leaving the page closes only the speculative read, including during its grace period", async () => {
    const { page, bridge, prepare, commands } = await windowBridge();
    await bridge.send({ type: "openSession", key: first });
    prepare(next, 0)();
    page.dispatchEvent(new Event("pagehide"));
    expect(commands.at(-1)).toEqual({ type: "closeSession", key: next });
    vi.runAllTimers();
    expect(commands).toHaveLength(3);
  });

  it("#3461: moving on releases the old read, and a stale release cannot close the new one", async () => {
    const { prepare, commands } = await windowBridge();
    const old = prepare(first, 0);
    const current = prepare(next, 0);
    old();
    vi.runAllTimers();
    expect(commands).toEqual([
      { type: "openSession", key: first, preview: true },
      { type: "closeSession", key: first },
      { type: "openSession", key: next, preview: true },
    ]);
    current();
    vi.runAllTimers();
    expect(commands.at(-1)).toEqual({ type: "closeSession", key: next });
  });

  it("#3461: returning during the grace period reuses the read, even after two leave events", async () => {
    const { prepare, commands } = await windowBridge();
    const leave = prepare(first, 0);
    leave();
    leave();
    vi.advanceTimersByTime(500);
    const again = prepare(first, 150);
    leave();
    vi.runAllTimers();
    expect(commands).toEqual([{ type: "openSession", key: first, preview: true }]);
    again();
    vi.runAllTimers();
    expect(commands.at(-1)).toEqual({ type: "closeSession", key: first });
  });

  it("#3461: timers from a previous machine can neither read nor close a task here", async () => {
    const { prepare, show, commands } = await windowBridge();
    const switchTo = (target: number) =>
      show({ ...state, connection: { ...state.connection, target } });
    prepare(first, 150);
    switchTo(22);
    vi.runAllTimers();
    expect(commands).toEqual([]);
    const leave = prepare(next, 0);
    switchTo(23);
    leave();
    vi.runAllTimers();
    expect(commands).toEqual([{ type: "openSession", key: next, preview: true }]);
  });

  it("#3461: a failed preview can be tried again even after re-entering its row", async () => {
    const { prepare, send, commands } = await windowBridge();
    const result = Promise.withResolvers<void>();
    send.mockReturnValueOnce(result.promise);
    prepare(first, 0)();
    const leave = prepare(first, 150);
    result.reject(new Error("read refused"));
    await vi.runAllTimersAsync();
    leave();
    prepare(first, 0);
    vi.runAllTimers();
    expect(send).toHaveBeenCalledTimes(2);
    expect(commands).toEqual([{ type: "openSession", key: first, preview: true }]);
  });

  it("#3461: a selected task and a run preview leave room for the next deliberate open", async () => {
    const { bridge, prepare, commands } = await windowBridge();
    await bridge.send({ type: "openSession", key: first });
    await bridge.send({ type: "openSession", key: "run", preview: true });
    prepare(next, 0)();
    vi.runAllTimers();
    expect(commands).toHaveLength(2);
    await bridge.send({ type: "closeSession", key: "run" });
    prepare(next, 0);
    expect(commands.at(-1)).toEqual({ type: "openSession", key: next, preview: true });
    expect(commands).toHaveLength(4);
  });

  it("#3461: only listed tasks on a connected engine are eligible", async () => {
    const { prepare, show, commands } = await windowBridge();
    prepare("not-listed", 0)();
    show({ ...state, connection: { ...state.connection, status: "connecting" } });
    prepare(first, 0)();
    show({ ...state, connection: { ...initialState.connection, status: "connected" } });
    prepare(first, 0)();
    vi.runAllTimers();
    expect(commands).toEqual([]);
  });
});
