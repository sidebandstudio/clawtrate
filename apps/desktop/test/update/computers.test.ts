import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createStore,
  initialState,
  type BotHome,
  type ClawtrateState,
  type DesktopUpdateSnapshot,
} from "@clawtrate/core";
import { EngineRefusal, NotAvailable } from "@clawtrate/engine-client";
import { afterEach, expect, it, vi } from "vitest";
import { startUpdateList } from "../../src/main/update/computers.ts";
import { CHAT_UPDATES, observeUpdates } from "../../src/main/chat-updates.ts";
import { tempDir } from "./harness.ts";

const folders: ReturnType<typeof tempDir>[] = [];
afterEach(() => {
  for (const dir of folders.splice(0)) dir.remove();
});

function stand() {
  const dir = tempDir();
  folders.push(dir);
  const desktop: DesktopUpdateSnapshot = {
    revision: 1,
    runningVersion: "0.2.257",
    runningTrack: "stable",
    tracks: [],
    selectedTrack: "stable",
    pendingTrack: null,
    lastCheck: null,
    preferenceIssue: null,
    lastAttempt: null,
    state: { kind: "verified", offerId: "a", version: "0.2.258", size: 12 },
    install: { kind: "restart-available", offerId: "a" },
  };
  const homes: BotHome[] = [];
  const store = createStore<ClawtrateState>({ ...initialState, botHomes: homes });
  function add(id: string, version = "0.2.255", engine = id, start = id) {
    const home: BotHome = {
      id,
      name: id,
      kind: id === "local" ? "here" : "code",
      current: id === "local",
      connected: true,
      gatewayId: engine,
      engineVersion: version,
      tasksRead: true,
      bots: [],
      tasksByBot: {},
    };
    homes.push(home);
    const state: ClawtrateState = {
      ...initialState,
      connection: {
        ...initialState.connection,
        status: "connected",
        gatewayId: engine,
        engineStartId: start,
        serverVersion: version,
        scopes: ["manage"],
        canManage: true,
        ...(id === "local" && { bundledEngine: true as const }),
      },
    };
    const call = vi.fn(async (_kind: string, _params: unknown): Promise<unknown> => ({
      result: "available",
      current: version,
      newest: "0.2.258",
    }));
    const client = { state, call };
    clients.set(id, client);
    return { home, client, call };
  }
  const clients = new Map<
    string,
    { state: ClawtrateState; call: (kind: string, params: unknown) => Promise<unknown> }
  >();
  const local = add("local", "0.2.257");
  const open = () =>
    startUpdateList({
      store,
      clients: () => clients,
      desktop: () => desktop,
      directory: dir.path,
      platform: "darwin",
      now: () => 12345,
    });
  const tick = () => {
    desktop.lastCheck = { track: "stable", readAt: new Date(++desktop.revision).toISOString() };
  };
  return { dir, local, add, homes, clients, store, desktop, open, tick };
}

it("#8164: release builds leave chat updates off without loading code, checking engines or writing files", async () => {
  const s = stand();
  const remote = s.add("Remote");
  const load = vi.fn(s.open);
  expect(CHAT_UPDATES).toBe(false);
  await observeUpdates(CHAT_UPDATES, load);
  expect(load).not.toHaveBeenCalled();
  expect(remote.call).not.toHaveBeenCalled();
  expect(s.local.call).not.toHaveBeenCalled();
  expect(await readdir(s.dir.path)).toEqual([]);
});

it("#8164: one bundle counts once, only its matching verified app offer is ready", async () => {
  const s = stand();
  const alias = s.add("second", "0.2.257", "local", "local");
  const list = await s.open();
  s.tick();
  await list.check();
  expect(list.read()).toMatchObject([
    {
      kind: "bundle",
      name: "This Mac",
      running: "0.2.257",
      engineVersion: "0.2.257",
      offered: "0.2.258",
      reason: null,
    },
  ]);
  expect(alias.call).not.toHaveBeenCalled();
  expect(s.local.call).not.toHaveBeenCalled();
  s.desktop.install = { kind: "restart-available", offerId: "old" };
  expect(list.read()[0]?.reason).toBe("not-verified");
  s.desktop.install = { kind: "unavailable-in-this-build", reason: "mac-translocated" };
  expect(list.read()[0]?.reason).toBe("mac-translocated");
  delete s.local.client.state.connection.bundledEngine;
  expect(list.read().map((r) => r.kind)).toEqual(["app", "engine"]);
  await list.close();
});

it("#8164: one engine reached two ways counts once, copies, ended sessions and changed keys stay named", async () => {
  const s = stand();
  const a = s.add("Studio");
  const alias = s.add("Tunnel", "0.2.255", "Studio", "Studio");
  const copy = s.add("Copy", "0.2.256", "Studio", "different");
  s.homes.push(
    { ...a.home, id: "old", name: "Old", connected: false, ended: true },
    { ...a.home, id: "key", name: "Desk", connected: false, keyFound: "other" },
  );
  const list = await s.open();
  expect(a.call).not.toHaveBeenCalled();
  s.tick();
  await Promise.all([list.check(), list.check()]);
  s.desktop.revision++;
  await list.check();
  expect(a.call).toHaveBeenCalledExactlyOnceWith("engine.update.check", {});
  expect(alias.call).not.toHaveBeenCalled();
  expect(copy.call).toHaveBeenCalledOnce();
  expect(list.read().slice(1)).toMatchObject([
    { name: "Studio", reason: null },
    { name: "Copy", reason: null },
    { name: "Old", reason: "ended" },
    { name: "Desk", reason: "key-changed" },
  ]);
  s.tick();
  await list.check();
  expect(a.call).toHaveBeenCalledTimes(2);
  await list.close();
});

it("#8164: the three released engines join with today's call, refusal and missing calls stay distinct", async () => {
  const s = stand();
  const engines = ["0.2.255", "0.2.256", "0.2.257"].map((version) => s.add(version, version));
  s.add("Older").call.mockRejectedValue(new NotAvailable());
  s.add("Shared").call.mockRejectedValue(new EngineRefusal("not allowed"));
  const manager = s.add("Manager");
  manager.client.state.connection.cantRunComputer = true;
  const view = s.add("View");
  view.client.state.connection.scopes = ["read"];
  const list = await s.open();
  s.tick();
  await list.check();
  for (const { call } of engines)
    expect(call).toHaveBeenCalledExactlyOnceWith("engine.update.check", {});
  expect(list.read().slice(1)).toMatchObject([
    ...engines.map(({ home }) => ({
      running: home.engineVersion,
      offered: "0.2.258",
      reason: null,
      checkedAt: 12345,
    })),
    { reason: "not-available" },
    { reason: "not-allowed" },
    { reason: "not-allowed" },
    { reason: "not-allowed" },
  ]);
  expect(manager.call).not.toHaveBeenCalled();
  expect(view.call).not.toHaveBeenCalled();
  await list.close();
});

it("#8164: only the live welcome says what runs, even after a staged install or rollback", async () => {
  const s = stand();
  const a = s.add("Studio");
  a.home.engineUpdate = { phase: "updated", from: "0.2.254", to: "0.2.259" };
  a.call.mockResolvedValue({ result: "updated", from: "0.2.255", to: "0.2.258" });
  const list = await s.open();
  s.tick();
  await list.check();
  expect(list.read()[1]).toMatchObject({ running: "0.2.255", reason: "next-start", offered: null });
  const delayed = Promise.withResolvers<unknown>();
  a.call.mockReturnValue(delayed.promise);
  s.tick();
  const pending = list.check();
  a.client.state.connection.engineStartId = "another";
  delayed.resolve({ result: "available", current: "0.2.255", newest: "0.2.258" });
  await pending;
  expect(list.read()[1]).toMatchObject({ reason: "unchecked", offered: null });
  await list.close();
});

it("#8164: only visible current work is named, and coming back starts nothing", async () => {
  const s = stand();
  const a = s.add("Studio");
  a.home.bots = [{ id: "one", name: "Maple" } as BotHome["bots"][number]];
  a.home.tasksByBot = {
    one: [
      {
        botId: "one",
        title: "Notes",
        status: "running",
      } as ClawtrateState["tasksByBot"][string][number],
    ],
  };
  const list = await s.open();
  expect(list.read()[1]?.work).toEqual([{ bot: "Maple", title: "Notes" }]);
  delete a.home.tasksRead;
  expect(list.read()[1]?.work).toEqual([]);
  a.home.connected = false;
  s.tick();
  await list.check();
  a.home.connected = true;
  await list.check();
  expect(a.call).not.toHaveBeenCalled();
  await list.close();
});

it("#8164: on, off and on preserves dated last sightings by home and engine, without trusting damaged data", async () => {
  const s = stand();
  const a = s.add("Studio");
  const file = join(s.dir.path, "computer-versions.json");
  await writeFile(file, "{");
  const list = await s.open();
  await list.close();
  const saved = await readFile(file, "utf8");
  expect(JSON.parse(saved)).toContainEqual({
    home: "Studio",
    engine: "Studio",
    version: "0.2.255",
    at: 12345,
  });
  await observeUpdates(false, s.open);
  expect(await readFile(file, "utf8")).toBe(saved);
  a.home.connected = false;
  s.clients.delete("Studio");
  s.store.set({ ...initialState, botHomes: [s.local.home] });
  const back = await s.open();
  s.store.set({ ...initialState, botHomes: s.homes });
  expect(back.read()[1]).toMatchObject({
    running: null,
    reason: "offline",
    lastSeen: { version: "0.2.255", at: 12345 },
  });
  a.home.gatewayId = "replacement";
  expect(back.read()[1]?.lastSeen).toBeNull();
  await back.close();
});

it("#8164: the sole local home still joins its bundled app without a list of other homes", async () => {
  const s = stand();
  s.store.set({ ...s.local.client.state, botHomeId: "local" });
  const list = await s.open();
  expect(list.read()).toMatchObject([
    { kind: "bundle", engineVersion: "0.2.257", homeId: "local" },
  ]);
  await list.close();
});

it("#8164: old checks, changed authority and a check for another version cannot leave a ready row", async () => {
  const s = stand();
  const a = s.add("Study");
  const late = Promise.withResolvers<unknown>();
  a.call
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({ result: "current", current: "0.2.255" });
  const list = await s.open();
  s.tick();
  const first = list.check();
  s.tick();
  await list.check();
  late.resolve({ result: "available", current: "0.2.255", newest: "0.2.258" });
  await first;
  expect(list.read()[1]).toMatchObject({ reason: "current", offered: null });
  a.call.mockResolvedValueOnce({ result: "available", current: "0.2.240", newest: "0.2.258" });
  s.tick();
  await list.check();
  expect(list.read()[1]).toMatchObject({ reason: "failed", offered: null });
  s.tick();
  await list.check();
  expect(list.read()[1]?.reason).toBeNull();
  a.client.state.connection.cantRunComputer = true;
  s.store.update((state) => ({ ...state }));
  expect(list.read()[1]).toMatchObject({ reason: "not-allowed", offered: null });
  await list.close();
});

it("#8164: a silent computer holds up no other row and its late reply cannot replace the timeout", async () => {
  const s = stand();
  const late = Promise.withResolvers<unknown>();
  s.add("Slow").call.mockReturnValue(late.promise);
  s.add("Other");
  const list = await s.open();
  vi.useFakeTimers();
  try {
    s.tick();
    const pending = list.check();
    await vi.advanceTimersByTimeAsync(1);
    expect(
      list
        .read()
        .slice(1)
        .map((row) => row.reason),
    ).toEqual(["checking", null]);
    await vi.advanceTimersByTimeAsync(60_000);
    await pending;
    late.resolve({ result: "available", current: "0.2.255", newest: "0.2.258" });
    await Promise.resolve();
    expect(list.read()[1]).toMatchObject({ reason: "failed", offered: null });
  } finally {
    vi.useRealTimers();
    await list.close();
  }
});
