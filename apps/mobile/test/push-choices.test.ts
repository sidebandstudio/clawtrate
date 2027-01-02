// The kinds and bots switched off on this phone (F-789, F-795), and its quiet hours (F-203,
// F-368): kept on it, sent with the push address at once and on each connection, and a deleted bot
// let go.

import { createStore, QUIET_HOURS_DEFAULT, type ClawtrateState, type Task } from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeliveredAlert, Permission, PushHost } from "../src/host/push.ts";
import { createPush } from "../src/push.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function setUp(
  settings = new Map<string, string>(),
  said: Permission = "granted",
  pushKinds = true,
  engineId?: string,
) {
  vi.stubGlobal("fetch", async () => Response.json({ address: "address-1" }));
  const calls: { kind: string; payload: Record<string, unknown> }[] = [];
  const store = createStore({
    connection: { gatewayId: "engine-1", pushKinds },
    tasksByBot: { "bot-pip": [{ key: "task" }] },
    bots: [
      { id: "bot-otto", name: "Otto" },
      { id: "bot-pip", name: "Pip" },
    ],
  } as unknown as ClawtrateState);
  const shells = new Set<() => void>();
  const host: PushHost = {
    sender: "https://push.example.invalid",
    system: {
      permission: async () => said,
      ask: async () => said,
      registration: async () => ({ apnsToken: "a1b2c3", environment: "development" }),
    },
    briefs: null,
    keychain: { get: async () => null, set: async () => {}, delete: async () => {} },
  };
  const kept = {
    get: (key: string) => settings.get(key) ?? null,
    set: settings.set.bind(settings),
  };
  let held: Promise<void> | null = null;
  const call = async (kind: string, payload: Record<string, unknown>) => {
    calls.push({ kind, payload });
    await held;
    return null;
  };
  /** The engine still does what it is told, and its answers wait for what this returns. */
  const holdAnswers = () => {
    let answer!: () => void;
    held = new Promise((done) => (answer = done));
    return () => {
      held = null;
      answer();
    };
  };
  const onShell = (listener: () => void) => (shells.add(listener), () => shells.delete(listener));
  const removed = new Set<string>();
  const bot = (id: string) =>
    (removed.has(id)
      ? { id, status: "removed" }
      : store.get().bots.find((each) => each.id === id)) as ReturnType<EngineClient["bot"]>;
  const push = createPush(host, { bot, call, store, onShell }, kept, engineId);
  const sets = () => calls.filter(({ kind }) => kind === "device.push.set").map((c) => c.payload);
  const shell = () => shells.forEach((listener) => listener());
  return { push, store, calls, sets, shell, removed, holdAnswers, system: host.system };
}

function alerts() {
  const { push, store, shell, system } = setUp();
  const tap = { engineId: "engine-1", botId: "code", taskId: "task" };
  const shown: DeliveredAlert[] = [];
  const show = (kind: string, fields = {}, date = 10) => {
    const dismiss = vi.fn(async () => {});
    shown.push({ date, payload: { ...tap, kind, ...fields }, dismiss });
    return dismiss;
  };
  system.delivered = async () => shown.slice();
  const read = (task: Partial<Task>, connectedAt = 20) => {
    const stamp = { gatewayId: tap.engineId, target: 1, connectedAt };
    store.update((state) => ({
      ...state,
      connection: { ...state.connection, ...stamp, status: "connected" },
      discovery: { ...state.discovery, tasksRead: stamp },
      tasksByBot: {
        pip: [
          {
            key: tap.taskId,
            sessionId: tap.taskId,
            botId: "pip",
            status: "done",
            unread: false,
            ...task,
          } as Task,
        ],
      },
    }));
    shell();
  };
  return { push, store, show, read };
}

it("#8398: an answered approval leaves while another still waits and a stopped run loses its alerts", async () => {
  const { show, read } = alerts();
  const first = show("approval", { turnId: "first", requestId: "ask" });
  const second = show("approval", { turnId: "second", requestId: "ask" });
  const question = show("question");
  const generic = show("approval");
  read({ status: "waiting", openRequests: ["second:ask"] });
  await vi.waitFor(() => expect(first).toHaveBeenCalledOnce());
  expect(second).not.toHaveBeenCalled();
  expect(question).not.toHaveBeenCalled();
  expect(generic).not.toHaveBeenCalled();
  read({
    status: "stopped",
    unread: true,
    serviceWaits: [{ seq: 1, service: "slack", stands: "post", place: null, at: 5 }],
  });
  await vi.waitFor(() => expect(second).toHaveBeenCalledOnce());
  expect(question).toHaveBeenCalledOnce();
  expect(generic).not.toHaveBeenCalled();
  read({ status: "stopped", unread: true });
  await vi.waitFor(() => expect(generic).toHaveBeenCalledOnce());
});

it("#8398: a read chat loses its reply and routine alerts while a question waits for the last request to close", async () => {
  const { show, read } = alerts();
  const reply = show("finished");
  const routine = show("routine");
  const question = show("question");
  read({ status: "running", unread: true });
  await Promise.resolve();
  expect(reply).not.toHaveBeenCalled();
  expect(routine).not.toHaveBeenCalled();
  read({ status: "running" });
  await vi.waitFor(() => expect(reply).toHaveBeenCalledOnce());
  expect(routine).toHaveBeenCalledOnce();
  expect(question).not.toHaveBeenCalled();
  read({ status: "running", openRequests: [] });
  await vi.waitFor(() => expect(question).toHaveBeenCalledOnce());
});

it("#8398: coming to the front checks only this connection’s rows and alerts older than its welcome", async () => {
  const { push, store, show, read } = alerts();
  read({});
  await Promise.resolve();
  const old = show("approval");
  const newer = show("question", {}, 21);
  const away = show("approval", { engineId: "other" });
  const missing = show("finished", { taskId: "missing" });
  const unknown = show("other");
  const failure = show("failed");
  const lost = show("disconnected");
  const { connection } = store.get();
  store.update((state) => ({ ...state, connection: { ...connection, connectedAt: 22 } }));
  push.foreground(true);
  await Promise.resolve();
  expect(old).not.toHaveBeenCalled();
  store.update((state) => ({ ...state, connection }));
  push.foreground(true);
  await vi.waitFor(() => expect(old).toHaveBeenCalledOnce());
  expect(newer).not.toHaveBeenCalled();
  read({}, 30);
  await vi.waitFor(() => expect(newer).toHaveBeenCalledOnce());
  expect(away).not.toHaveBeenCalled();
  expect(missing).not.toHaveBeenCalled();
  expect(unknown).not.toHaveBeenCalled();
  expect(failure).not.toHaveBeenCalled();
  expect(lost).not.toHaveBeenCalled();
});

it("#8398: a computer that disconnects while iOS lists alerts keeps them until it reconnects", async () => {
  const { store, show, read } = alerts();
  const question = show("question");
  read({});
  store.update((state) => ({
    ...state,
    connection: { ...state.connection, status: "disconnected" },
  }));
  await Promise.resolve();
  expect(question).not.toHaveBeenCalled();
  read({}, 30);
  await vi.waitFor(() => expect(question).toHaveBeenCalledOnce());
});

it("#7632: local approval notes follow the kept ends, including a coded bot, and resume without a write", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const settings = new Map<string, string>();
    const first = setUp(settings).push;
    const end = Date.now() + 60_000;
    first.setDevice(end);
    first.setBot("bot-pip", end + 1);
    const { push } = setUp(settings);
    const note = { engineId: "engine-1", botId: "code", taskId: "task" };
    const other = { ...note, taskId: "other" };
    expect(await push.allowsApprovalNote(other)).toBe(false);
    vi.setSystemTime(end);
    expect(await push.allowsApprovalNote(other)).toBe(true);
    expect(await push.allowsApprovalNote(note)).toBe(false);
    vi.setSystemTime(end + 1);
    expect(await push.allowsApprovalNote(note)).toBe(true);
    push.setBot("bot-pip", end + 100);
    push.setBot("bot-pip", true);
    expect(await push.allowsApprovalNote(note)).toBe(true);
    push.setDevice(end + 100);
    push.setDevice(false);
    vi.setSystemTime(end + 100);
    expect(await setUp(settings).push.allowsApprovalNote(note)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("#9388: notifications switched off, on and off again before the first answer end up off", async () => {
  const { push, store, calls, sets, holdAnswers } = setUp();
  store.update((state) => ({
    ...state,
    connection: { ...state.connection, status: "connected" },
  }));
  push.connected();
  await vi.waitFor(() => expect(sets()).toHaveLength(1));
  const answer = holdAnswers();
  push.setDevice(false);
  await vi.waitFor(() => expect(calls.at(-1)!.kind).toBe("device.push.clear"));
  push.setDevice(true);
  await vi.waitFor(() => expect(sets()).toHaveLength(2));
  answer();
  await new Promise((done) => setTimeout(done, 0));
  push.setDevice(false);
  await vi.waitFor(() => expect(calls.at(-1)!.kind).toBe("device.push.clear"));
});

describe("F-789: notifications by kind on iPhone", () => {
  it("are all on until switched, and a switch sends every choice with the address at once", async () => {
    const { push, sets } = setUp();
    expect(push.choices.get()).toEqual({ offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT });
    push.connected();
    await vi.waitFor(() => expect(sets()).toEqual([{ address: "address-1" }]));

    push.setKind("finished", false);
    push.setBot("bot-pip", false);
    await vi.waitFor(() =>
      expect(sets().at(-1)).toEqual({
        address: "address-1",
        offKinds: ["finished"],
        off: ["bot-pip"],
      }),
    );
    push.setKind("routine", false);
    push.setKind("finished", true);
    await vi.waitFor(() =>
      expect(sets().at(-1)).toEqual({
        address: "address-1",
        offKinds: ["routine"],
        off: ["bot-pip"],
      }),
    );
  });

  it("are kept across a launch and sent again at its first connection", async () => {
    const settings = new Map<string, string>();
    setUp(settings).push.setKind("question", false);
    const { push, sets } = setUp(settings);
    expect(push.choices.get()).toEqual({
      offKinds: ["question"],
      off: [],
      quiet: QUIET_HOURS_DEFAULT,
    });
    push.connected();
    await vi.waitFor(() =>
      expect(sets().at(-1)).toEqual({ address: "address-1", offKinds: ["question"] }),
    );
  });

  it("go only to an engine whose welcome says it takes them, and to a newer one once it connects", async () => {
    const settings = new Map<string, string>();
    const first = setUp(settings);
    first.push.setKind("finished", false);
    first.push.setBot("bot-pip", false);
    const { push, store, sets } = setUp(settings, "granted", false);
    push.connected();
    // An older engine refuses a set with a key it doesn't know, so the bots still go alone.
    await vi.waitFor(() => expect(sets()).toEqual([{ address: "address-1", off: ["bot-pip"] }]));
    store.set({ ...store.get(), connection: { ...store.get().connection, pushKinds: true } });
    push.connected();
    await vi.waitFor(() =>
      expect(sets().at(-1)).toEqual({
        address: "address-1",
        offKinds: ["finished"],
        off: ["bot-pip"],
      }),
    );
  });

  it("are kept but not sent while iOS says notifications are off", async () => {
    const { push, sets } = setUp(new Map(), "denied");
    await vi.waitFor(() => expect(push.permission.get()).toBe("denied"));
    push.setKind("failed", false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(push.choices.get().offKinds).toEqual(["failed"]);
    expect(sets()).toEqual([]);
  });
});

describe("F-795: a bot's notifications switch on iPhone", () => {
  it("lets go of a bot switched off once the engine no longer lists it", () => {
    const settings = new Map<string, string>();
    const { push, store, shell } = setUp(settings);
    push.setBot("bot-otto", false);
    push.setBot("bot-pip", false);
    shell();
    expect(push.choices.get().off).toEqual(["bot-otto", "bot-pip"]);
    store.set({ ...store.get(), bots: store.get().bots.filter(({ id }) => id !== "bot-pip") });
    shell();
    expect(push.choices.get().off).toEqual(["bot-otto"]);
    expect(setUp(settings).push.choices.get().off).toEqual(["bot-otto"]);
  });

  it("#8881: a deleted bot put back with Undo keeps its notifications off", () => {
    const { push, store, shell, removed } = setUp();
    const until = Date.now() + 3_600_000;
    push.setBot("bot-otto", until);
    push.setBot("bot-pip", false);
    const chosen = push.choices.get();
    expect(chosen).toMatchObject({ off: ["bot-pip"], bots: [{ id: "bot-otto", until }] });
    const { bots } = store.get();
    for (const { id } of bots) removed.add(id);
    store.set({ ...store.get(), bots: [] });
    shell();
    removed.clear();
    store.set({ ...store.get(), bots });
    shell();
    expect(push.choices.get()).toEqual(chosen);
  });
});

describe("F-203 F-368: quiet hours on iPhone", () => {
  /** The phone's time zone from now on: Node's `Intl` follows `TZ`. */
  const inZone = (timeZone: string) => vi.stubEnv("TZ", timeZone);
  const night = { hour: 22, minute: 0 };
  const morning = { hour: 8, minute: 0 };

  it("are off until turned on, and nothing of them is sent", async () => {
    const { push, sets } = setUp();
    expect(push.choices.get().quiet).toEqual({ on: false, from: night, to: morning });
    push.connected();
    await vi.waitFor(() => expect(sets()).toEqual([{ address: "address-1" }]));
  });

  it("turned on, go from 10 PM to 8 AM in the phone's time zone, and a new time goes at once", async () => {
    inZone("Europe/Lisbon");
    const { push, sets } = setUp();
    push.connected();
    await vi.waitFor(() => expect(sets()).toHaveLength(1));
    push.setQuiet({ ...push.choices.get().quiet, on: true });
    await vi.waitFor(() =>
      expect(sets().at(-1)).toEqual({
        address: "address-1",
        quiet: { on: true, from: night, to: morning, timeZone: "Europe/Lisbon" },
      }),
    );
    push.setQuiet({ ...push.choices.get().quiet, from: { hour: 23, minute: 30 } });
    await vi.waitFor(() =>
      expect(sets().at(-1)).toMatchObject({
        quiet: { from: { hour: 23, minute: 30 }, to: morning },
      }),
    );
    push.setQuiet({ ...push.choices.get().quiet, to: { hour: 6, minute: 45 } });
    await vi.waitFor(() =>
      expect(sets().at(-1)).toMatchObject({
        quiet: { from: { hour: 23, minute: 30 }, to: { hour: 6, minute: 45 } },
      }),
    );
    push.setQuiet({ ...push.choices.get().quiet, on: false });
    await vi.waitFor(() => expect(sets().at(-1)).toEqual({ address: "address-1" }));
  });

  it("are kept for each computer the phone knows", async () => {
    const settings = new Map<string, string>();
    const home = setUp(settings, "granted", true, "engine-home");
    home.push.setQuiet({ on: true, from: { hour: 21, minute: 15 }, to: morning });
    expect(setUp(settings, "granted", true, "engine-work").push.choices.get().quiet).toEqual(
      QUIET_HOURS_DEFAULT,
    );
    const again = setUp(settings, "granted", true, "engine-home");
    expect(again.push.choices.get().quiet).toEqual({
      on: true,
      from: { hour: 21, minute: 15 },
      to: morning,
    });
    again.push.connected();
    await vi.waitFor(() =>
      expect(again.sets().at(-1)).toMatchObject({
        quiet: { on: true, from: { hour: 21, minute: 15 } },
      }),
    );
  });

  it("go again in the new time zone when the app comes back in one, and only then", async () => {
    inZone("America/New_York");
    const { push, sets } = setUp();
    push.setQuiet({ ...QUIET_HOURS_DEFAULT, on: true });
    push.connected();
    await vi.waitFor(() =>
      expect(sets().at(-1)).toMatchObject({ quiet: { timeZone: "America/New_York" } }),
    );
    const before = sets().length;
    push.foreground(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sets()).toHaveLength(before);
    inZone("Asia/Tokyo");
    push.foreground(true);
    await vi.waitFor(() =>
      expect(sets().at(-1)).toEqual({
        address: "address-1",
        quiet: { on: true, from: night, to: morning, timeZone: "Asia/Tokyo" },
      }),
    );
  });

  it("go only to an engine whose welcome says it takes the phone's choices", async () => {
    const { push, sets } = setUp(new Map(), "granted", false);
    push.setQuiet({ ...QUIET_HOURS_DEFAULT, on: true });
    push.connected();
    await vi.waitFor(() => expect(sets().length).toBeGreaterThan(0));
    expect(sets().every((set) => !("quiet" in set))).toBe(true);
  });
});
