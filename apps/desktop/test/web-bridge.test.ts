// The browser's bridge against a real web host: interest survives a reconnect,
// slow viewers are bounded, and uploads arriving together cannot exceed the
// host's room for files.

import {
  AttachmentStore,
  BRIDGE_PATCHES_PARAM,
  createRemoteBridge,
  MAX_VIEWER_OPEN_TASKS,
  createStore,
  initialState,
  type BridgeSession,
  type ClawtrateState,
  type WebSocketLike,
} from "@clawtrate/core";
import { createEngineSession, type EngineClient } from "@clawtrate/engine-client";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import WebSocket from "ws";
import {
  ACCESS_COOKIE,
  createViewerChannel,
  MAX_RESULT_CHARS,
  MAX_SNAPSHOTS_IN_FLIGHT,
  MAX_UNACCEPTED_RESULTS,
  SNAPSHOT_DRAIN_TIMEOUT_MS,
  createSnapshotGate,
  viewerState,
  startWebHost,
  type WebHostOptions,
} from "../src/web-host/server.ts";

const TOKEN = "test-access-token";
const hosts: Array<ReturnType<typeof startWebHost>> = [];
async function endHosts() {
  for (const host of hosts.splice(0)) await host.close();
}
afterEach(endHosts);

const addressOf = ({ server }: ReturnType<typeof startWebHost>) =>
  `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** Never opens and never closes, so a bridge that is given it tries no more. */
const NOWHERE: WebSocketLike = {
  readyState: WebSocket.CONNECTING,
  send() {},
  close() {},
  onopen: null,
  onmessage: null,
  onerror: null,
  onclose: null,
};
/**
 * A browser's bridge to the host at `base`. A bridge goes on trying for as long as its page is there.
 * This one ends with its test: the port can be another test's by then.
 */
const connectTo = (base: string, options: Parameters<typeof createRemoteBridge>[0]) => {
  const itsHost = hosts.find((each) => addressOf(each) === base)!;
  return createRemoteBridge({
    ...options,
    open: () => (hosts.includes(itsHost) ? options.open() : NOWHERE),
  });
};

async function host(
  policy: WebHostOptions["runtime"]["policy"] = {},
  options: { snapshotDrainTimeoutMs?: number } = {},
) {
  const staticDir = tempDir("clawtrate-static-");
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Clawtrate</title>");
  const state = createStore(initialState);
  const interest = new Map<string, number>();
  // Tasks the host refuses to open, as with every task slot taken.
  const refusing = new Set<string>();
  // What the next messages sent fail with, in order: a send is answered here, as the host sends on
  // what its session answers.
  const failures: Error[] = [];
  const client = {
    store: state,
    get state() {
      return state.get();
    },
    follow: (key: string) => interest.set(key, (interest.get(key) ?? 0) + 1),
    unfollow: (key: string) => interest.set(key, (interest.get(key) ?? 1) - 1),
  } as unknown as EngineClient;
  const runtime: WebHostOptions["runtime"] = {
    client: client as unknown as WebHostOptions["runtime"]["client"],
    session: (policy) => {
      const session = createEngineSession(client, policy);
      return {
        ...session,
        apply: ((command) => {
          if (command.type === "openSession" && refusing.has(command.key)) {
            return Promise.reject(new Error("At most 8 tasks can be open at once."));
          }
          if (command.type === "sendMessage") {
            const failure = failures.shift();
            return failure ? Promise.reject(failure) : Promise.resolve({ messageId: "m-1" });
          }
          return session.apply(command);
        }) as BridgeSession["apply"],
      };
    },
    info: { kind: "web", version: "test" },
    policy,
  };
  const started = startWebHost({
    runtime,
    staticDir,
    host: "127.0.0.1",
    port: 0,
    accessToken: TOKEN,
    ...options,
  });
  hosts.push(started);
  await new Promise((resolve) => started.server.once("listening", resolve));
  const base = addressOf(started);
  return { base, interest, refusing, failures, store: state };
}

const until = async (check: () => boolean, ms = 3_000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

it("#6296: no bridge of a test that is over tries its host's port again", async () => {
  const { base } = await host();
  let tries = 0;
  const bridge = await connectTo(base, {
    open: () => {
      tries += 1;
      return new WebSocket(`${base.replace("http", "ws")}/bridge`, {
        headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}`, origin: base },
      }) as unknown as WebSocketLike;
    },
    attach: async () => {
      throw new Error("unused");
    },
  });
  await endHosts();
  await until(() => bridge.getState().connection.status === "reconnecting");
  // Longer than a bridge waits before its first try.
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(tries).toBe(1);
});

describe("browser reconnect (F-104)", () => {
  it("#6366: reports a restored chat even when its first open lost the reply", async () => {
    const { base, interest } = await host();
    const sockets: WebSocket[] = [];
    const bridge = await connectTo(base, {
      open: () => {
        const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
          headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}`, origin: base },
        });
        sockets.push(socket);
        return socket as unknown as WebSocketLike;
      },
      attach: async () => {
        throw new Error("unused");
      },
    });
    const reopened: Array<[string, string | null]> = [];
    bridge.onReopen?.((key, error) => reopened.push([key, error]));
    const first = bridge.send({ type: "openSession", key: "agent:otto:task" });
    sockets[0]!.terminate();
    await expect(first).rejects.toThrow("Lost the preview host");
    await until(() => sockets.length === 2 && interest.get("agent:otto:task") === 1);
    // The selected task's commands work again without the interface reopening it.
    await until(() => sockets[1]!.readyState === WebSocket.OPEN);
    const sent = await bridge.invoke({
      type: "sendMessage",
      key: "agent:otto:task",
      text: "hi",
      mode: "auto",
      attachmentIds: [],
    });
    expect(sent).toEqual({ messageId: "m-1" });
    sockets[1]!.close();
    expect(reopened).toEqual([["agent:otto:task", null]]);
  });
});

describe("what a viewer is sent after its hello, through a reconnect", () => {
  /** A viewer's bridge whose sockets keep every frame type the host sent them, in order. */
  const viewer = async (base: string, query: string) => {
    const sockets: WebSocket[] = [];
    const frames: string[][] = [];
    const bridge = await connectTo(base, {
      open: () => {
        const socket = new WebSocket(`${base.replace("http", "ws")}/bridge${query}`, {
          headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}`, origin: base },
        });
        const types: string[] = [];
        socket.on("message", (data) =>
          types.push((JSON.parse(String(data)) as { type: string }).type),
        );
        sockets.push(socket);
        frames.push(types);
        return socket as unknown as WebSocketLike;
      },
      attach: async () => {
        throw new Error("unused");
      },
    });
    return { bridge, sockets, frames };
  };
  const marked = (marker: string) => (state: ClawtrateState) => ({
    ...state,
    discovery: { ...state.discovery, error: marker },
  });

  it("gives a viewer that did not ask for patches, as an older release, each update whole", async () => {
    const { base, store } = await host();
    const { bridge, sockets, frames } = await viewer(base, "");
    store.update(marked("before"));
    await until(() => bridge.getState().discovery.error === "before");
    // The host goes away and comes back as a new socket, as after a restart: still whole states.
    sockets[0]!.terminate();
    await until(() => sockets.length === 2 && sockets[1]!.readyState === WebSocket.OPEN);
    await until(() => frames[1]!.includes("hello"));
    store.update(marked("after"));
    await until(() => bridge.getState().discovery.error === "after");
    expect(frames.map((types) => types.filter((type) => type !== "result"))).toEqual([
      ["hello", "state"],
      ["hello", "state"],
    ]);
    sockets[1]!.close();
  });

  it("gives a viewer that asked for patches each update as a patch, after a reconnect too", async () => {
    const { base, store } = await host();
    const { bridge, sockets, frames } = await viewer(base, `?${BRIDGE_PATCHES_PARAM}=1`);
    store.update(marked("before"));
    await until(() => bridge.getState().discovery.error === "before");
    sockets[0]!.terminate();
    await until(() => sockets.length === 2 && sockets[1]!.readyState === WebSocket.OPEN);
    await until(() => frames[1]!.includes("hello"));
    store.update(marked("after"));
    await until(() => bridge.getState().discovery.error === "after");
    expect(bridge.getState()).toEqual(store.get());
    expect(frames.map((types) => types.filter((type) => type !== "result"))).toEqual([
      ["hello", "patch"],
      ["hello", "patch"],
    ]);
    sockets[1]!.close();
  });
});

describe("a refused command, through the web host", () => {
  it("names the one task its refusal is for, and why when it is its state; nothing else crosses", async () => {
    const { base, failures } = await host();
    const bridge = await connectTo(base, {
      open: () =>
        new WebSocket(`${base.replace("http", "ws")}/bridge`, {
          headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}`, origin: base },
        }) as unknown as WebSocketLike,
      attach: async () => {
        throw new Error("unused");
      },
    });
    const key = "agent:otto:task";
    await bridge.send({ type: "openSession", key });
    const send = () =>
      bridge.invoke({ type: "sendMessage", key, text: "hi", mode: "auto", attachmentIds: [] }).then(
        () => new Error("sent") as Error & { taskId?: string },
        (error: unknown) => error as Error & { taskId?: string },
      );
    const linked = "agent:otto:linked";
    failures.push(
      Object.assign(new Error("That thread is archived."), {
        taskId: linked,
        linkState: "archived",
        other: "x",
      }),
      Object.assign(new Error("A message can't link its own thread."), {
        taskId: linked,
        linkState: "open",
      }),
      Object.assign(new Error("A message links at most 8 threads."), { linkState: "gone" }),
      Object.assign(new Error("Not sent."), { taskId: "not a task key", linkState: "gone" }),
      Object.assign(new Error("Not sent either."), { taskId: 7 }),
    );
    const named = await send();
    expect(named.message).toBe("That thread is archived.");
    expect({ ...named }).toEqual({ taskId: linked, linkState: "archived" });
    const own = await send();
    expect({ ...own }).toEqual({ taskId: linked });
    for (const words of ["A message links at most 8 threads.", "Not sent.", "Not sent either."]) {
      const other = await send();
      expect(other.message).toBe(words);
      expect(Object.keys(other)).toEqual([]);
    }
  });
});

describe("a browser that loses the preview host", () => {
  it("F-614: keeps the last state on screen, but not a restart the host was timing", async () => {
    const { base, store } = await host();
    store.set({
      ...initialState,
      connection: { ...initialState.connection, status: "reconnecting", restart: "restarting" },
    });
    const sockets: WebSocket[] = [];
    const bridge = await connectTo(base, {
      open: () => {
        const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
          headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}`, origin: base },
        });
        sockets.push(socket);
        return socket as unknown as WebSocketLike;
      },
      attach: async () => {
        throw new Error("unused");
      },
    });
    expect(bridge.getState().connection.restart).toBe("restarting");
    const seen: ClawtrateState[] = [];
    bridge.subscribe((state) => seen.push(state));
    sockets[0]!.terminate();
    await until(() => seen.some((state) => state.connection.error?.code === "HOST_UNREACHABLE"));
    expect(
      seen.find((state) => state.connection.error?.code === "HOST_UNREACHABLE")!.connection.restart,
    ).toBeNull();
    await until(() => sockets.length === 2 && sockets[1]!.readyState === WebSocket.OPEN);
    sockets[1]!.close();
  });
});

describe("the tasks a browser asks to have open again", () => {
  it("are the ones the host accepted: a refused open is not asked again after a reconnect", async () => {
    const { base, interest } = await host();
    const sockets: WebSocket[] = [];
    const bridge = await connectTo(base, {
      open: () => {
        const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
          headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}`, origin: base },
        });
        sockets.push(socket);
        return socket as unknown as WebSocketLike;
      },
      attach: async () => {
        throw new Error("unused");
      },
    });
    const keys = Array.from({ length: MAX_VIEWER_OPEN_TASKS + 1 }, (_, i) => `agent:otto:t${i}`);
    for (const key of keys.slice(0, -1)) await bridge.send({ type: "openSession", key });
    // One more than a viewer may hold: the host refuses it.
    await expect(bridge.send({ type: "openSession", key: keys.at(-1)! })).rejects.toThrow(
      "open at once",
    );
    // A slot frees up before the socket drops: the refused task must not take it on its own.
    await bridge.send({ type: "closeSession", key: keys[0]! });
    sockets[0]!.terminate();
    await until(() => sockets.length === 2);
    await until(() => keys.slice(1, -1).every((key) => interest.get(key) === 1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The accepted ones are open again; the refused one was never asked for again.
    expect(interest.get(keys.at(-1)!)).toBeUndefined();
    sockets[1]!.close();
  });
});

describe("a task the host refuses to open again after a reconnect", () => {
  it("F-105: is told to the view with the host's reason, and not asked for again", async () => {
    const { base, interest, refusing } = await host();
    const sockets: WebSocket[] = [];
    const sentBySocket: Array<Array<{ type: string; key?: string }>> = [];
    const bridge = await connectTo(base, {
      open: () => {
        const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
          headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}`, origin: base },
        });
        const outgoing: Array<{ type: string; key?: string }> = [];
        sentBySocket.push(outgoing);
        const send = socket.send.bind(socket);
        socket.send = ((data: unknown, ...rest: unknown[]) => {
          if (typeof data === "string") {
            const parsed = JSON.parse(data) as {
              type?: string;
              command?: { type: string; key?: string };
            };
            if (parsed.type === "command" && parsed.command) outgoing.push(parsed.command);
          }
          return (send as (...args: unknown[]) => void)(data, ...rest);
        }) as typeof socket.send;
        sockets.push(socket);
        return socket as unknown as WebSocketLike;
      },
      attach: async () => {
        throw new Error("unused");
      },
    });
    const refused: Array<[string, string | null]> = [];
    const stop = bridge.onReopen?.((key, error) => refused.push([key, error]));
    const statuses: string[] = [];
    bridge.subscribe((state) => statuses.push(state.connection.status));
    const preview = { type: "openSession", key: "agent:otto:task", preview: true } as const;
    await bridge.send(preview);
    refusing.add("agent:otto:task");
    sockets[0]!.terminate();
    await until(() => refused.length > 0);
    expect(sentBySocket[1]).toEqual([preview]);
    expect(refused).toEqual([["agent:otto:task", "At most 8 tasks can be open at once."]]);
    expect(interest.get("agent:otto:task")).toBe(0);

    stop?.();
    refusing.clear();
    const lostAt = statuses.length;
    sockets[1]!.terminate();
    // The new socket's hello is the first state after the lost one's "reconnecting", and the
    // bridge writes any reopen as it reads it; the host answers a later command after that.
    await until(() => {
      const lost = statuses.indexOf("reconnecting", lostAt);
      return lost >= 0 && statuses.slice(lost + 1).some((status) => status !== "reconnecting");
    });
    await bridge.send({ type: "closeSession", key: "agent:otto:other" });
    expect(sentBySocket[2]).toEqual([{ type: "closeSession", key: "agent:otto:other" }]);
    expect(interest.get("agent:otto:task")).toBe(0);
    sockets[2]!.close();
  });

  it("F-105: a late refusal of a reopen does not erase a newer open of the same task", async () => {
    const { base, interest, refusing } = await host();
    const sockets: WebSocket[] = [];
    // Hold the host's refusal frames so a reopen's refusal can be delivered after a fresh open
    // of the same task has already succeeded. `deliver` is each socket's bridge-side handler.
    let holdRefusals = false;
    const held: string[] = [];
    const deliver = new Map<WebSocket, (event: { data: unknown }) => void>();
    const bridge = await connectTo(base, {
      open: () => {
        const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
          headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}`, origin: base },
        });
        sockets.push(socket);
        const proxy = new Proxy(socket as unknown as WebSocketLike, {
          get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
          set(target, prop, value) {
            if (prop === "onmessage") {
              const handler = value as (event: { data: unknown }) => void;
              deliver.set(socket, handler);
              (socket as unknown as WebSocket).onmessage = (event) => {
                const data = String((event as { data: unknown }).data);
                let parsed: { type?: string; ok?: boolean } = {};
                try {
                  parsed = JSON.parse(data);
                } catch {
                  /* forward malformed frames as is */
                }
                if (holdRefusals && parsed.type === "result" && parsed.ok === false) {
                  held.push(data);
                  return;
                }
                handler(event);
              };
              return true;
            }
            return Reflect.set(target, prop, value);
          },
        });
        return proxy;
      },
      attach: async () => {
        throw new Error("unused");
      },
    });
    const refused: Array<[string, string | null]> = [];
    bridge.onReopen?.((key, error) => refused.push([key, error]));
    const statuses: string[] = [];
    bridge.subscribe((state) => statuses.push(state.connection.status));
    await bridge.send({ type: "openSession", key: "agent:otto:task" });

    // The reconnect's reopen is refused, but its refusal is held at the socket.
    holdRefusals = true;
    refusing.add("agent:otto:task");
    const lostAt = statuses.length;
    sockets[0]!.terminate();
    await until(() => {
      const lost = statuses.indexOf("reconnecting", lostAt);
      return lost >= 0 && statuses.slice(lost + 1).some((status) => status !== "reconnecting");
    });
    await until(() => held.length > 0);

    // A fresh open of the same task arrives and the host accepts it.
    holdRefusals = false;
    refusing.clear();
    await bridge.send({ type: "openSession", key: "agent:otto:task" });
    expect(interest.get("agent:otto:task")).toBe(1);

    // Now the stale reopen refusal is delivered. It must not erase the newer open from `wanted`.
    const socket = sockets.at(-1)!;
    const handler = deliver.get(socket)!;
    for (const data of held.splice(0)) handler({ data });
    expect(refused).toEqual([]);

    // The next reconnect restores the task: the bridge kept the newer open in `wanted`.
    refusing.clear();
    const before = sockets.length;
    socket.terminate();
    await until(() => interest.get("agent:otto:task") === 0);
    await until(() => sockets.length > before);
    await until(() => interest.get("agent:otto:task") === 1);
    sockets.at(-1)!.close();
  });
});

describe("a second viewer of a task the host already follows", () => {
  it("gets the task's transcript when it opens it, with nothing else changing", async () => {
    const { base, interest, store } = await host();
    const sockets: WebSocket[] = [];
    const viewer = () =>
      connectTo(base, {
        open: () => {
          const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
            headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}`, origin: base },
          });
          sockets.push(socket);
          return socket as unknown as WebSocketLike;
        },
        attach: async () => {
          throw new Error("unused");
        },
      });
    const key = "agent:otto:already-loaded";
    const first = await viewer();
    await first.send({ type: "openSession", key });
    // Its history read lands: the one store update this task gets.
    const loaded = {
      sessionKey: key,
      status: "ready",
    } as (typeof initialState.transcripts)[string];
    store.set({ ...initialState, transcripts: { [key]: loaded } });
    await until(() => first.getState().transcripts[key] !== undefined);
    // A second tab opens it: the host follows it already, so the store does not change.
    const second = await viewer();
    expect(second.getState().transcripts[key]).toBeUndefined();
    await second.send({ type: "openSession", key });
    expect(interest.get(key)).toBe(2);
    await until(() => second.getState().transcripts[key] !== undefined);
    expect(second.getState().transcripts[key]).toEqual(loaded);
    for (const socket of sockets) socket.close();
  });
});

describe("slow viewers (one snapshot per viewer beyond what its socket accepted)", () => {
  const fakeSocket = (buffered = 0) => {
    const sent: string[] = [];
    const closed: number[] = [];
    return {
      sent,
      closed,
      socket: {
        readyState: 1,
        OPEN: 1,
        bufferedAmount: buffered,
        send(data: string) {
          sent.push(data);
          this.bufferedAmount += data.length;
        },
        close: (code?: number) => closed.push(code ?? 0),
      },
    };
  };
  const state = (marker: string) => ({
    ...initialState,
    discovery: { ...initialState.discovery, error: marker },
  });
  const markers = (sent: string[]) =>
    sent.map((each) => (JSON.parse(each) as { state: typeof initialState }).state.discovery.error);

  it("writes the next snapshot only once the socket accepted the last, and then only the newest", async () => {
    const viewer = fakeSocket();
    const channel = createViewerChannel(viewer.socket, createSnapshotGate());
    channel.sendState(state("first"));
    channel.sendState(state("second"));
    channel.sendState(state("third"));
    expect(markers(viewer.sent)).toEqual(["first"]);
    viewer.socket.bufferedAmount = 0;
    await until(() => viewer.sent.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(markers(viewer.sent)).toEqual(["first", "third"]);
    channel.stop();
  });

  it("writes a send's snapshot at once when the socket took the last, without waiting out the retry", () => {
    const viewer = fakeSocket();
    const channel = createViewerChannel(viewer.socket, createSnapshotGate());
    channel.sendState(state("first"));
    channel.sendStateNow(state("held"));
    expect(markers(viewer.sent)).toEqual(["first"]);
    viewer.socket.bufferedAmount = 0;
    channel.sendState(state("waits"));
    expect(markers(viewer.sent)).toEqual(["first"]);
    channel.sendStateNow(state("sent"));
    expect(markers(viewer.sent)).toEqual(["first", "sent"]);
    channel.stop();
  });

  it(`lets MAX_SNAPSHOTS_IN_FLIGHT (${MAX_SNAPSHOTS_IN_FLIGHT}) viewers hold an unaccepted snapshot, and makes one more wait`, async () => {
    const gate = createSnapshotGate();
    const viewers = Array.from({ length: MAX_SNAPSHOTS_IN_FLIGHT + 1 }, () => fakeSocket());
    const channels = viewers.map((viewer) => createViewerChannel(viewer.socket, gate));
    channels.forEach((channel) => channel.sendState(state("s")));
    expect(viewers.map((viewer) => viewer.sent.length)).toEqual([
      ...Array(MAX_SNAPSHOTS_IN_FLIGHT).fill(1),
      0,
    ]);
    viewers[0]!.socket.bufferedAmount = 0;
    await until(() => viewers.at(-1)!.sent.length === 1);
    channels.forEach((channel) => channel.stop());
  });

  it(`closes a viewer whose socket does not accept its snapshot within the drain time (SNAPSHOT_DRAIN_TIMEOUT_MS = ${SNAPSHOT_DRAIN_TIMEOUT_MS})`, async () => {
    const drain = 200;
    const kept = fakeSocket();
    const keptChannel = createViewerChannel(kept.socket, createSnapshotGate(), undefined, drain);
    keptChannel.sendState(state("s"));
    await new Promise((resolve) => setTimeout(resolve, drain / 2));
    kept.socket.bufferedAmount = 0;
    await new Promise((resolve) => setTimeout(resolve, drain));
    expect(kept.closed).toEqual([]);
    const slow = fakeSocket();
    const slowChannel = createViewerChannel(slow.socket, createSnapshotGate(), undefined, drain);
    slowChannel.sendState(state("s"));
    await until(() => slow.closed.length === 1);
    expect(slow.closed).toEqual([1013]);
    keptChannel.stop();
    slowChannel.stop();
  });

  it(`answers a result longer than MAX_RESULT_CHARS (${MAX_RESULT_CHARS}) with an error`, () => {
    const viewer = fakeSocket();
    const channel = createViewerChannel(viewer.socket, createSnapshotGate());
    channel.send({ type: "result", id: "c1", ok: true, value: "r".repeat(MAX_RESULT_CHARS) });
    channel.send({ type: "result", id: "c2", ok: true, value: "r".repeat(100) });
    const [long, short] = viewer.sent.map((each) => JSON.parse(each) as Record<string, unknown>);
    expect(long).toEqual({ type: "result", id: "c1", ok: false, error: "result too large" });
    expect(short).toMatchObject({ id: "c2", ok: true });
    expect(viewer.sent.every((each) => each.length <= MAX_RESULT_CHARS)).toBe(true);
    channel.stop();
  });

  it(`drops a viewer that leaves more than MAX_UNACCEPTED_RESULTS (${MAX_UNACCEPTED_RESULTS}) results unaccepted`, () => {
    const viewer = fakeSocket();
    const channel = createViewerChannel(viewer.socket, createSnapshotGate());
    for (let i = 0; i < MAX_UNACCEPTED_RESULTS; i += 1) {
      channel.send({ type: "result", id: `c${i}`, ok: true });
    }
    expect(viewer.closed).toEqual([]);
    channel.send({ type: "result", id: "one-more", ok: true });
    expect(viewer.closed).toEqual([1013]);
    expect(viewer.sent).toHaveLength(MAX_UNACCEPTED_RESULTS);
    // Accepted results free their room.
    const reading = fakeSocket();
    const readingChannel = createViewerChannel(reading.socket, createSnapshotGate());
    for (let i = 0; i < MAX_UNACCEPTED_RESULTS * 3; i += 1) {
      readingChannel.send({ type: "result", id: `c${i}`, ok: true });
      reading.socket.bufferedAmount = 0;
    }
    expect(reading.closed).toEqual([]);
    channel.stop();
    readingChannel.stop();
  });

  it("holds at most one unaccepted snapshot for a viewer whose socket stops accepting, and drops it after the drain time", async () => {
    const drain = 2_000;
    const { base, store } = await host({}, { snapshotDrainTimeoutMs: drain });
    // The host's own socket to the viewer, with what its kernel accepts in the check's hands. While
    // `accepting` is false, a write stays in the socket, so `bufferedAmount` stays above 0. How
    // much a real kernel takes from a viewer that stopped reading, and how soon, depends on the
    // machine's buffers and load, so the check doesn't leave that to it.
    let accepting = true;
    let untilEmpty = false;
    const held: Array<() => void> = [];
    const control = (socket: Socket) => {
      const pass =
        (callback: (error?: Error | null) => void) =>
        (error?: Error | null): void => {
          callback(error);
          // Everything it held is accepted: it stops again before the host can write the next.
          if (untilEmpty && socket.writableLength === 0) accepting = untilEmpty = false;
        };
      const write = socket._write.bind(socket);
      const writev = socket._writev!.bind(socket);
      socket._write = (chunk, encoding, callback) => {
        const go = () => write(chunk, encoding, pass(callback));
        if (accepting) go();
        else held.push(go);
      };
      socket._writev = (chunks, callback) => {
        const go = () => writev(chunks, pass(callback));
        if (accepting) go();
        else held.push(go);
      };
    };
    const acceptWhatItHolds = () => {
      accepting = untilEmpty = true;
      for (const go of held.splice(0)) go();
    };
    // The snapshots the host writes, counted where it writes them.
    const written: string[] = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (this: WebSocket, data: unknown, ...rest: unknown[]) {
      if (typeof data === "string" && data.startsWith('{"type":"hello"')) {
        control((this as unknown as { _socket: Socket })._socket);
      }
      if (typeof data === "string" && data.startsWith('{"type":"state"')) written.push(data);
      return (send as (...args: unknown[]) => void).call(this, data, ...rest);
    } as typeof send;
    const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
      headers: { cookie: `${ACCESS_COOKIE}=${TOKEN}`, origin: base },
    });
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    try {
      await once(socket, "message");
      const delivered: string[] = [];
      socket.on("message", (data) => delivered.push(String(data)));
      const closed = once(socket, "close") as Promise<[number, Buffer]>;
      // The viewer's socket stops accepting. Ten updates, 25 ms apart, give the host a chance to
      // write at each of its looks: it writes one, and the newer ones wait as one reference.
      accepting = false;
      for (let update = 1; update <= 10; update += 1) {
        store.update(() => state(`${update}`));
        await sleep(25);
      }
      await sleep(100);
      expect(written).toHaveLength(1);
      expect(delivered).toEqual([]);
      // It accepts that one, and the host writes only the newest.
      const acceptedAt = Date.now();
      acceptWhatItHolds();
      await until(() => written.length === 2);
      expect(markers(written)).toEqual([markers(written)[0], "10"]);
      await until(() => delivered.length === 1);
      // It stops accepting again. After the drain time the host drops the viewer without a close
      // frame (1006), and the snapshot it left unaccepted never arrives. A graceful close would
      // deliver it too, and then a 1013 close frame.
      const [code] = await closed;
      expect(Date.now() - acceptedAt).toBeGreaterThan(drain);
      expect(code).toBe(1006);
      expect(written).toHaveLength(2);
      expect(delivered).toEqual([written[0]]);
    } finally {
      WebSocket.prototype.send = send;
      socket.terminate();
    }
  }, 15_000);

  it("sends each viewer only the tasks it has open", () => {
    const transcripts = { a: { sessionKey: "a" }, b: { sessionKey: "b" } } as never;
    const shown = viewerState({ ...initialState, transcripts }, new Set(["b"]));
    expect(Object.keys(shown.transcripts)).toEqual(["b"]);
  });
});

describe("uploads arriving together (F-074)", () => {
  it("refuses an upload that would exceed the room held by one still arriving", async () => {
    let id = 0;
    const store = new AttachmentStore({ newId: () => `up-${(id += 1)}`, maxTotalBytes: 1_000 });
    const { base } = await host({ attachments: store });
    const cookie = `${ACCESS_COOKIE}=${TOKEN}`;
    const post = (length: number, body: Buffer | null) =>
      new Promise<{ status: number; finish: (rest: Buffer) => void; done: Promise<number> }>(
        (resolve) => {
          let settle!: (status: number) => void;
          const done = new Promise<number>((r) => (settle = r));
          const req = request(
            `${base}/attachments?name=a.bin&type=application%2Foctet-stream`,
            { method: "POST", headers: { cookie, origin: base, "content-length": String(length) } },
            (res) => {
              res.resume();
              res.on("end", () => settle(res.statusCode ?? 0));
              resolve({ status: res.statusCode ?? 0, finish: () => {}, done });
            },
          );
          req.on("error", () => settle(0));
          if (body) {
            req.write(body);
            // Hold the rest of the body.
            setTimeout(() => resolve({ status: -1, finish: (rest) => req.end(rest), done }), 50);
          } else req.end();
        },
      );
    const first = await post(800, Buffer.alloc(10));
    expect(first.status).toBe(-1);
    const second = await post(300, null);
    expect(second.status).toBe(400);
    first.finish(Buffer.alloc(790));
    expect(await first.done).toBe(200);
  });
});
