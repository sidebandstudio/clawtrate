// A chat opened just as the connection comes up: the main process has the new connection a moment
// before the window hears of it, and refuses what the window still asks of the old one. The host
// here refuses as the main process does (`originOf`, src/main/index.ts), and tells the window only
// when the test says so.
import { readFileSync } from "node:fs";
import {
  CONNECTION_CHANGED,
  diffState,
  emptyActivity,
  initialState,
  type BridgeCommand,
  type ClawtrateState,
  type StatePatch,
  type Transcript,
} from "@clawtrate/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesktopHostApi } from "../src/preload/index.ts";
import { createDesktopBridge } from "../src/renderer/bridge-desktop.ts";

const KEY = "chat";
const OPEN = { type: "openSession", key: KEY } as const;
const CLOSE = { type: "closeSession", key: KEY } as const;
/** What Electron puts before a refusal on its way to the window, which takes it off (#7251). */
const OVER_IPC = "Error invoking remote method 'clawtrate:command': ";
/** The refusal for the connection alone, as the window's bridge passes it on. */
const CHANGED = { name: "Error", message: CONNECTION_CHANGED };

/** The view kept of another computer, with the chat's kept words, while its engine is dialled. */
const kept: ClawtrateState = {
  ...initialState,
  botHomeId: "studio",
  connection: {
    ...initialState.connection,
    status: "connecting",
    engine: true,
    target: 1,
    saved: { at: 1, tasks: [KEY], url: "ws://studio.example.com/ws", engineId: "engine-a" },
  },
  transcripts: {
    [KEY]: { ...emptyActivity, sessionKey: KEY, status: "ready" } as unknown as Transcript,
  },
};

const originOf = ({ botHomeId, connection }: ClawtrateState) =>
  JSON.stringify([botHomeId, connection.gatewayId, connection.target, connection.hello]);

async function appWindow() {
  let now = kept;
  let told = kept;
  let listener!: (patch: StatePatch) => void;
  let refusal: string | null = null;
  const asked: BridgeCommand[] = [];
  const attached: string[] = [];
  const refuse = () => {
    if (originOf(told) !== originOf(now))
      throw new Error(`${OVER_IPC}Error: ${CONNECTION_CHANGED}`);
    if (refusal !== null) throw new Error(refusal);
  };
  const api = {
    hello: async () => ({ info: {}, state: kept }),
    onState: () => () => {},
    onStatePatch: (given: typeof listener) => {
      listener = given;
      return () => {};
    },
    send: async (command: BridgeCommand) => {
      asked.push(command);
      refuse();
    },
    attach: async ({ name }: { name: string }) => {
      attached.push(name);
      refuse();
      return { id: "file-1" };
    },
  };
  return {
    bridge: await createDesktopBridge(api as unknown as DesktopHostApi),
    asked,
    attached,
    /** The engine lets the app in: known to the main process, not yet to the window. */
    welcomed(gatewayId = "engine-a") {
      const { connection } = now;
      const hello = connection.hello + 1;
      now = { ...now, connection: { ...connection, status: "connected", gatewayId, hello } };
    },
    changed(change: Partial<ClawtrateState>) {
      now = { ...now, ...change };
    },
    refuses(words: string) {
      refusal = words;
    },
    /** The window hears of everything until now; what it asks for then has gone. */
    async tell() {
      const patch = diffState(told, now);
      told = now;
      if (patch !== null) listener(patch);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

/** How a command ends: null once it is taken, else why not, and the class other code knows it by. */
const end = (sent: Promise<unknown>) =>
  sent.then(
    () => null,
    (error: unknown) =>
      error instanceof Error ? { name: error.name, message: error.message } : String(error),
  );

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("#6121: a chat opened as the connection comes up is asked for once more on that connection", async () => {
  const { bridge, asked, welcomed, changed, tell } = await appWindow();
  welcomed();
  const opened = end(bridge.send(OPEN));
  await vi.advanceTimersByTimeAsync(10);
  expect(asked).toEqual([OPEN]);
  await tell();
  expect(await opened).toBeNull();
  expect(asked).toEqual([OPEN, OPEN]);
  // Nothing more on this connection, nor on the next one: the host holds the chat open.
  changed({ tasksByBot: { otto: [] } });
  await tell();
  welcomed();
  await tell();
  await vi.runAllTimersAsync();
  expect(asked).toHaveLength(2);
});

it("#6121: a connection that comes up again meanwhile is asked once too", async () => {
  const { bridge, asked, welcomed, tell } = await appWindow();
  welcomed();
  const opened = end(bridge.send(OPEN));
  // The window hears of the first as the main process has the second already.
  await vi.advanceTimersByTimeAsync(10);
  const first = tell();
  welcomed();
  await first;
  expect(asked).toHaveLength(2);
  await tell();
  expect(await opened).toBeNull();
  expect(asked).toHaveLength(3);
});

it("#6121: an open refused for another reason isn't asked for again, and says why", async () => {
  const { bridge, asked, refuses, welcomed, tell } = await appWindow();
  refuses("A view can hold 8 tasks open at once.");
  expect(await end(bridge.send(OPEN))).toEqual({
    name: "Error",
    message: "A view can hold 8 tasks open at once.",
  });
  welcomed();
  await tell();
  await vi.runAllTimersAsync();
  expect(asked).toEqual([OPEN]);
});

it("#6121: a chat left before the window hears of the connection is closed, never opened", async () => {
  const { bridge, asked, welcomed, tell } = await appWindow();
  welcomed();
  const opened = end(bridge.send(OPEN));
  const closed = end(bridge.send(CLOSE));
  await vi.advanceTimersByTimeAsync(10);
  await tell();
  expect(await closed).toBeNull();
  expect(await opened).toEqual(CHANGED);
  expect(asked).toEqual([OPEN, CLOSE, CLOSE]);
});

it("#6121: an open never follows to another computer or another engine", async () => {
  const elsewhere = await appWindow();
  elsewhere.welcomed();
  const first = end(elsewhere.bridge.send(OPEN));
  elsewhere.changed({ botHomeId: "cottage" });
  await vi.advanceTimersByTimeAsync(10);
  await elsewhere.tell();
  expect(await first).toEqual(CHANGED);
  expect(elsewhere.asked).toEqual([OPEN]);

  const replaced = await appWindow();
  replaced.welcomed();
  await replaced.tell();
  replaced.welcomed("engine-b");
  const second = end(replaced.bridge.send(OPEN));
  await vi.advanceTimersByTimeAsync(10);
  await replaced.tell();
  expect(await second).toEqual(CHANGED);
  expect(replaced.asked).toEqual([OPEN]);
});

it("#6121: an open refused with no new connection to come says so after a while", async () => {
  const { bridge, asked, refuses } = await appWindow();
  refuses(`${OVER_IPC}Error: ${CONNECTION_CHANGED}`);
  const opened = end(bridge.send(OPEN));
  await vi.runAllTimersAsync();
  expect(await opened).toEqual(CHANGED);
  expect(asked).toEqual([OPEN]);
});

it("#7253: a press as the connection comes up says that the connection changed, and nothing is sent twice", async () => {
  const { bridge, asked, welcomed, tell } = await appWindow();
  welcomed();
  const pressed = end(bridge.send({ type: "retry" }));
  await tell();
  await vi.runAllTimersAsync();
  expect(await pressed).toEqual(CHANGED);
  expect(asked).toEqual([{ type: "retry" }]);
});

it("#7253: a file added as the connection comes up goes on the new one by itself, never to another computer", async () => {
  const file = { name: "plan.pdf", type: "application/pdf", data: new ArrayBuffer(1) };
  const { bridge, attached, welcomed, tell } = await appWindow();
  welcomed();
  const added = bridge.attach(file);
  await vi.advanceTimersByTimeAsync(10);
  expect(attached).toEqual(["plan.pdf"]);
  await tell();
  expect(await added).toEqual({ id: "file-1" });
  expect(attached).toEqual(["plan.pdf", "plan.pdf"]);

  const elsewhere = await appWindow();
  elsewhere.welcomed();
  const left = end(elsewhere.bridge.attach(file));
  elsewhere.changed({ botHomeId: "cottage" });
  await vi.advanceTimersByTimeAsync(10);
  await elsewhere.tell();
  expect(await left).toEqual(CHANGED);
  expect(elsewhere.attached).toEqual(["plan.pdf"]);

  // The same entry in the list, with another engine there: the view kept of the first one says so.
  const replaced = await appWindow();
  replaced.welcomed("engine-b");
  const other = end(replaced.bridge.attach(file));
  await vi.advanceTimersByTimeAsync(10);
  await replaced.tell();
  expect(await other).toEqual(CHANGED);
  expect(replaced.attached).toEqual(["plan.pdf"]);

  // Taken off the message before the window heard of the connection.
  const removed = await appWindow();
  let held = true;
  removed.welcomed();
  const gone = end(removed.bridge.attach(file, () => held));
  await vi.advanceTimersByTimeAsync(10);
  held = false;
  await removed.tell();
  expect(await gone).toEqual(CHANGED);
  expect(removed.attached).toEqual(["plan.pdf"]);

  // Refused for the file itself, it is asked for once.
  const large = await appWindow();
  large.refuses(`${OVER_IPC}AttachmentTooLargeError: This file is too large.`);
  expect(await end(large.bridge.attach(file))).toEqual({
    name: "AttachmentTooLargeError",
    message: "This file is too large.",
  });
  expect(large.attached).toEqual(["plan.pdf"]);
});

it("#7253: the main process says the connection changed wherever it refuses for that alone", () => {
  const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
  // A command, and a file added.
  expect(main.split("throw new Error(CONNECTION_CHANGED);")).toHaveLength(3);
});
