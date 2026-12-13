// Opening a task reads it on the engine (F-022), as the chat does it (`useGatewayRead` in
// `Chat.tsx`), against a real engine in this process: a task another device marked unread is read
// once its chat is open with the app in the foreground, never while the app is away, and for a
// task that isn't unread the engine's client sends the engine nothing. Out of tsconfig.node.json,
// as engine.test.ts is: the chat's read brings React Native's globals, which the engine's Node
// sources don't type-check under. Every name and text is invented.

import type { Task } from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  bot,
  engine,
  peer,
  stamp,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import { useGatewayRead } from "../src/gateway-read.ts";

// The app in the foreground or not, as iOS reports it.
const app = vi.hoisted(() => ({ state: "active", heard: new Set<() => void>() }));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return app.state;
    },
    addEventListener: (_event: string, heard: () => void) => {
      app.heard.add(heard);
      return { remove: () => app.heard.delete(heard) };
    },
  },
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function appGoes(state: "active" | "background") {
  await act(async () => {
    app.state = state;
    for (const heard of app.heard) heard();
  });
}

/** The reads this phone sent the engine. */
const reads = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.kind === "task.mark")
    .map((frame) => frame.payload);

/** A task another device made and the bot answered, marked unread there when `unread`. */
async function answered(unread: boolean) {
  app.state = "active";
  const { address } = await engine([[{ type: "say", pieces: ["The beds are watered."] }]]);
  const me = await peer(address);
  const other = await peer(address);
  const botId = await bot(me);
  const { key } = await other.apply({ type: "createTask", botId, text: "Water", label: null });
  const row = () => me.client.state.tasksByBot[botId]?.find((each) => each.key === key);
  await until(me.client, () => row()?.status === "done");
  if (unread) {
    await other.apply({
      type: "markTask",
      key,
      unread: true,
      opened: false,
      stamp: stamp(other.client),
    });
    await until(me.client, () => row()?.unread === true);
  }
  return { me, key, row };
}

/**
 * The task's chat on screen: what it reads, as `Chat.tsx` runs it. Gives the reads it asked for.
 * With `refuseFirst`, the first read fails before it reaches the engine, as one can when the
 * connection drops.
 */
async function openChat(me: Peer, key: string, refuseFirst = false) {
  const asked: unknown[] = [];
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  // One send for the screen's life, as the chat's own is.
  const send = (command: Parameters<Peer["apply"]>[0]) => {
    if (command.type === "markTask") {
      asked.push(command);
      if (refuseFirst && asked.length === 1)
        return Promise.reject(new Error("The connection closed."));
    }
    return me.apply(command);
  };
  function ChatReads() {
    const state = useSyncExternalStore(me.client.store.subscribe, me.client.store.get);
    const task = Object.values(state.tasksByBot)
      .flat()
      .find((each) => each.key === key) as Task;
    useGatewayRead(state.connection, task, true, send);
    return null;
  }
  let renderer!: ReturnType<typeof create>;
  await act(async () => {
    renderer = create(createElement(ChatReads));
  });
  onTestFinished(async () => {
    await act(async () => renderer.unmount());
  });
  return asked;
}

describe("F-022 on the engine: opening a task reads it", () => {
  it("reads a task another device marked unread once its chat is open in the foreground, and not again", async () => {
    const { me, key, row } = await answered(true);
    await appGoes("background");
    const asked = await openChat(me, key);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Away: nothing is read, and the task stays unread.
    expect(asked).toEqual([]);
    expect(reads(me)).toEqual([]);
    expect(row()?.unread).toBe(true);
    await appGoes("active");
    await until(me.client, () => row()?.unread === false);
    expect(asked).toEqual([{ type: "markTask", key, unread: false, opened: true }]);
    expect(reads(me)).toEqual([{ taskId: key, unread: false }]);
    // Away and back with nothing new: no second read.
    await appGoes("background");
    await appGoes("active");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked).toHaveLength(1);
    expect(reads(me)).toHaveLength(1);
  });

  it("reads again when the app comes back after a read that failed, and not before", async () => {
    const { me, key, row } = await answered(true);
    const asked = await openChat(me, key, true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The read failed: the engine heard nothing, the task is still unread, and nothing retries it
    // while the app stays in the foreground.
    expect(asked).toHaveLength(1);
    expect(reads(me)).toEqual([]);
    expect(row()?.unread).toBe(true);
    // Away and back: the chat reads it again, and this time it lands.
    await appGoes("background");
    await appGoes("active");
    await until(me.client, () => row()?.unread === false);
    expect(asked).toHaveLength(2);
    expect(reads(me)).toEqual([{ taskId: key, unread: false }]);
  });

  it("asks once on opening a task that isn't unread, and the engine's client sends the engine nothing for it", async () => {
    const { me, key, row } = await answered(false);
    expect(row()?.unread).toBe(false);
    const asked = await openChat(me, key);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The chat's read goes on opening, as for any task; the engine's client keeps it for one that
    // is unread (packages/engine-client's `markTask`).
    expect(asked).toEqual([{ type: "markTask", key, unread: false, opened: true }]);
    expect(reads(me)).toEqual([]);
  });
});
