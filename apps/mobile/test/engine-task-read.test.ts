// Opening a task reads it on the engine (F-022), as the chat does it (`useGatewayRead` in
// `Chat.tsx`), against a real engine in this process: a task another device marked unread is read
// once its chat is open with the app in the foreground, never while the app is away, and for a
// task that isn't unread the engine's client sends the engine nothing.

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
import { TaskVisit, useGatewayRead, useTaskVisit } from "../src/gateway-read.ts";
import type { Route } from "../src/navigation.ts";
import { connected } from "./fixtures/plain-chat.ts";
import { mount } from "./fixtures/render.ts";
import { task } from "./fixtures/run-model.ts";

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
  it.each([10, null])(
    "#6366: a mark made while history loads survives the visit (opening marker %s)",
    async (unreadMarker) => {
      app.state = "active";
      const { connection } = connected();
      const send = vi.fn(async () => {});
      const route = { name: "task", botId: "otto", key: "disk", main: true } as const;
      const initial = task({
        key: route.key,
        botId: route.botId,
        unread: unreadMarker !== null,
        unreadMarker,
      });
      const marked = { ...initial, unread: true, unreadMarker: 20 };
      function Chat({ row, ready }: { row: Task; ready: boolean }) {
        useGatewayRead(connection, row, ready, send);
        return null;
      }
      function Screen({
        row,
        ready,
        chat,
        shown = route,
      }: {
        row: Task;
        ready: boolean;
        chat: number;
        shown?: Route;
      }) {
        const visit = useTaskVisit(shown);
        if (shown.name !== "task") return null;
        return createElement(
          TaskVisit.Provider,
          { value: visit },
          createElement(Chat, { key: chat, row, ready }),
        );
      }
      const loading = { row: initial, ready: false, chat: 1 };
      const ready = { row: marked, ready: true, chat: 1 };
      const renderer = await mount(createElement(Screen, loading));
      await act(async () => renderer.update(createElement(Screen, { ...loading, row: marked })));
      await act(async () => renderer.update(createElement(Screen, ready)));
      expect(send).not.toHaveBeenCalled();
      await appGoes("background");
      await act(async () => renderer.update(createElement(Screen, { ...ready, chat: 2 })));
      await appGoes("active");
      expect(send).not.toHaveBeenCalled();
      const profile = {
        name: "profile",
        page: "overview",
        botId: route.botId,
        target: connection.target,
        gatewayId: connection.gatewayId,
        fromChat: route,
      } as const;
      const routines = {
        name: "routines",
        botId: route.botId,
        id: null,
        gatewayId: connection.gatewayId,
        target: connection.target,
        profile,
      } as const;
      const otherTasks = { name: "bot", botId: route.botId } as const;
      for (const shown of [profile, routines, profile, route, otherTasks, route])
        await act(async () => renderer.update(createElement(Screen, { ...ready, shown })));
      expect(send).not.toHaveBeenCalled();
      await act(async () =>
        renderer.update(createElement(Screen, { ...ready, shown: { ...route } })),
      );
      expect(send).toHaveBeenCalledExactlyOnceWith({
        type: "markTask",
        key: route.key,
        opened: true,
        unread: false,
        unreadMarker: 20,
      });
    },
  );

  it("#3801: the open chat asks once even when the list shows the read before its answer", async () => {
    const { me, key, row } = await answered(true);
    const unreadMarker = row()?.unreadMarker;
    const readThrough = row()?.readThrough;
    await appGoes("background");
    const asked = await openChat(me, key);
    // Away: nothing is read, and the task stays unread.
    expect(asked).toEqual([]);
    expect(reads(me)).toEqual([]);
    expect(row()?.unread).toBe(true);
    // Deliver the task list change first, then let React draw it with the answer still held.
    const answer = Promise.withResolvers<void>();
    me.hold.when = (frame) => frame.t === "result";
    me.hold.onHeld = answer.resolve;
    await appGoes("active");
    await act(async () => {
      await Promise.all([answer.promise, until(me.client, () => row()?.unread === false)]);
    });
    expect(asked).toHaveLength(1);
    me.hold.when = null;
    await act(async () => {
      for (const held of me.hold.frames.splice(0)) held.deliver();
    });
    expect(asked).toEqual([
      { type: "markTask", key, unread: false, opened: true, unreadMarker, readThrough },
    ]);
    expect(reads(me)).toEqual([
      { taskId: key, unread: false, ifMarkedAt: unreadMarker, readThrough: expect.any(Number) },
    ]);
    // Away and back with nothing new: no second read.
    await appGoes("background");
    await appGoes("active");
    expect(asked).toHaveLength(1);
    expect(reads(me)).toHaveLength(1);
  });

  it("#6366: a marked chat still open reads the newer reply its first read missed", async () => {
    const { me, row } = await answered(true);
    const first = Promise.withResolvers<void>();
    const send = vi.fn(async () => {}).mockReturnValueOnce(first.promise);
    function Chat({ task }: { task: Task }) {
      useGatewayRead(me.client.state.connection, task, true, send);
      return null;
    }
    const task = row()!;
    expect(task.unreadMarker).toBeDefined();
    const next = { ...task, readThrough: task.readThrough! + 1 };
    let renderer!: ReturnType<typeof create>;
    await act(async () => {
      renderer = create(createElement(Chat, { task }));
    });
    onTestFinished(async () => {
      await act(async () => renderer.unmount());
    });
    await act(async () => renderer.update(createElement(Chat, { task: next })));
    expect(send).toHaveBeenCalledOnce();
    await act(async () => first.resolve());
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ readThrough: next.readThrough, unreadMarker: task.unreadMarker }),
    );
  });

  it.each([
    { change: "a newer reply", unreadMarker: null, calls: 2 },
    { change: "Mark as unread", unreadMarker: 2, calls: 1 },
  ])(
    "#3801: the pending read finishes before the chat handles $change",
    async ({ unreadMarker, calls }) => {
      const { me, row } = await answered(true);
      const first = Promise.withResolvers<void>();
      const send = vi.fn(async () => {}).mockReturnValueOnce(first.promise);
      function Chat({ task }: { task: Task }) {
        useGatewayRead(me.client.state.connection, task, true, send);
        return null;
      }
      const task = row()!;
      let renderer!: ReturnType<typeof create>;
      await act(async () => {
        renderer = create(createElement(Chat, { task }));
      });
      onTestFinished(async () => {
        await act(async () => renderer.unmount());
      });
      // The list shows the first read, then a new unread row before the reply to that read.
      await act(async () =>
        renderer.update(createElement(Chat, { task: { ...task, unread: false } })),
      );
      const next = { ...task, updatedAt: (task.updatedAt ?? 0) + 1, unreadMarker };
      await act(async () => renderer.update(createElement(Chat, { task: next })));
      expect(send).toHaveBeenCalledOnce();
      await act(async () => first.resolve());
      expect(send).toHaveBeenCalledTimes(calls);
    },
  );

  it("reads again when the app comes back after a read that failed, and not before", async () => {
    const { me, key, row } = await answered(true);
    const unreadMarker = row()?.unreadMarker;
    const asked = await openChat(me, key, true);
    // The read failed: the engine heard nothing, the task is still unread, and nothing retries it
    // while the app stays in the foreground.
    expect(asked).toHaveLength(1);
    expect(reads(me)).toEqual([]);
    expect(row()?.unread).toBe(true);
    // Away and back: the chat reads it again, and this time it lands.
    await appGoes("background");
    await appGoes("active");
    await act(async () => {
      await until(me.client, () => row()?.unread === false);
    });
    expect(asked).toHaveLength(2);
    expect(reads(me)).toEqual([
      { taskId: key, unread: false, ifMarkedAt: unreadMarker, readThrough: expect.any(Number) },
    ]);
  });

  it("asks once on opening a task that isn't unread, and the engine's client sends the engine nothing for it", async () => {
    const { me, key, row } = await answered(false);
    expect(row()?.unread).toBe(false);
    const asked = await openChat(me, key);
    // The chat's read goes on opening, as for any task; the engine's client keeps it for one that
    // is unread (packages/engine-client's `markTask`).
    expect(asked).toEqual([
      { type: "markTask", key, unread: false, opened: true, readThrough: row()?.readThrough },
    ]);
    expect(reads(me)).toEqual([]);
  });
});
