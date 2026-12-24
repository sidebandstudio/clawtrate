// The Mac app carries out a change to the person's computers a bot asked an engine for (#3873).
// The app decides: its own table of actions, ids of its own list, the buttons' own functions. The
// machines are made-up boxes behind a made-up SSH transport, each a real engine in this process,
// and This Mac's engine is the app's own; no computer or account here is real.
import type { BotHome, ClawtrateState, KeptMachineEntry, MachineRun } from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import type { EngineClient } from "@clawtrate/engine-client";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { ASK_MS, computerAsking, QUIET_AFTER_NO_MS } from "../../src/host/computer-asks.ts";
import {
  AGAIN_EVERY_MS,
  againLimit,
  CARRIED,
  carriedAction,
  carryComputers,
  carryOn,
  computersHere,
  type Answer,
  type ComputersHere,
  type Elsewhere,
} from "../../src/host/computer-requests.ts";
import {
  sealedMachineStore,
  withMachines,
  type MachinesRuntime,
  type MachineTries,
} from "../../src/host/machines.ts";
import { sealedComputerStore, withOtherComputer } from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import {
  agents,
  answering,
  boxTransport,
  engineBox,
  PKG,
  seedBox,
  showingNoKey,
  until,
  type Say,
} from "./engine-box.ts";

const fakeBox = (): SecretBox => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decrypt: async (data) =>
    Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8"),
});

type Listener = Parameters<EngineClient["carryComputers"]>[0];

/** A client the test drives: the listener the app gave it, and what was answered on it. */
function standClient() {
  const answers: unknown[] = [];
  let listener: Listener | null = null;
  const client = {
    carryComputers(given: Listener) {
      listener = given;
      return () => (listener = null);
    },
  };
  /** The engine sends `request`; resolves with what the app answered. */
  const ask = (request: unknown) =>
    new Promise<unknown>((resolve) => {
      listener!(request as never, (value) => {
        answers.push(value);
        resolve(value);
      });
    });
  return { client, answers, ask, listening: () => listener !== null };
}

const home = (
  id: string,
  name: string,
  kind: NonNullable<BotHome["kind"]>,
  connected = false,
): BotHome => ({
  id,
  name,
  kind,
  current: false,
  connected,
  bots: [],
  tasksByBot: {},
});

/** The app's list, as a stand-in. */
const standHere = (
  homes: BotHome[],
  again?: ComputersHere["connectAgain"],
  add: ComputersHere["add"] = async () => ({ refused: "not-allowed" }),
): ComputersHere => ({
  shown: () => homes,
  found: async () => [
    { name: "pi", names: ["pi", "pi.example"] },
    { name: "mini-2", names: ["mini-2"] },
  ],
  address: async ({ name }) => `${name}.example`,
  wayBack: () => "retry",
  connectAgain: again ?? (async ({ name }) => ({ outcome: "connected", name })),
  rename: async () => ({ refused: "not-allowed" }),
  add,
  remove: async () => ({ refused: "not-allowed" }),
  offersOnlyHere: () => false,
  forget: async () => ({ refused: "not-allowed" }),
  mayBeGone: () => false,
  stoppedAt: () => "unknown",
});

describe("#3873: the requests the Mac app carries out", () => {
  it("#3873: only the actions of the app's own table, each with exactly its fields", () => {
    const id = "6f1d0c2e-9a7b-4c1d-8e2f-0a1b2c3d4e5f";
    expect(carriedAction({ requestId: id, action: "list" })).toEqual({ action: "list" });
    expect(carriedAction({ requestId: id, action: "connect-again", computer: "home-1" })).toEqual({
      action: "connect-again",
      computer: "home-1",
    });
    expect(carriedAction({ requestId: id, action: "add", found: "mini-2" })).toEqual({
      action: "add",
      found: "mini-2",
    });
    const address = "box.example";
    expect(carriedAction({ requestId: id, action: "add", found: "mini-2", address })).toEqual({
      ...{ action: "add", found: "mini-2", address },
    });
    expect(carriedAction({ requestId: id, action: "find", found: "mini-2" })).toEqual({
      action: "find",
      found: "mini-2",
    });
    const computer = "home-1";
    expect(carriedAction({ requestId: id, action: "removal", computer })).toEqual({
      ...{ action: "removal", computer },
    });
    expect(carriedAction({ requestId: id, action: "remove", computer, kind: "code" })).toEqual({
      ...{ action: "remove", computer, kind: "code" },
    });
    expect(carriedAction({ requestId: id, action: "removal", computer, here: true })).toEqual({
      ...{ action: "removal", computer, here: true },
    });
    expect(carriedAction({ requestId: id, action: "forget", computer })).toEqual({
      ...{ action: "forget", computer },
    });
    for (const refused of [
      { requestId: id, action: "removal", computer, here: false },
      { requestId: id, action: "remove", computer, kind: "ssh", here: true },
      { requestId: id, action: "forget" },
      { requestId: id, action: "forget", computer, kind: "ssh" },
      { requestId: id, action: "removal" },
      { requestId: id, action: "removal", computer, kind: "ssh" },
      { requestId: id, action: "remove", computer, kind: "here" },
      { requestId: id, action: "remove", computer, kind: "ssh", name: "mini-2" },
      { requestId: id, action: "find" },
      { requestId: id, action: "find", found: "mini-2", address },
      { requestId: id, action: "add", address },
      { requestId: id, action: "add", found: "mini-2", address: "" },
      { requestId: id, action: "add", found: "mini-2", address: 7 },
      { requestId: id, action: "add", found: "mini-2", address: "x".repeat(301) },
      { requestId: id, action: "add" },
      { requestId: id, action: "add", found: "" },
      { requestId: id, action: "add", found: 7 },
      { requestId: id, action: "add", found: "x".repeat(287) },
      { requestId: id, action: "add", found: "mini-2", host: "mini-2.example" },
      { requestId: id, action: "add", computer: "home-1" },
      { requestId: id, action: "remove", computer: "home-1" },
      { requestId: id, action: "constructor" },
      { requestId: id, action: "list", computer: "home-1" },
      { requestId: id, action: "connect-again" },
      { requestId: id, action: "connect-again", computer: "home-1", host: "mini-2.example" },
      { requestId: id, action: "connect-again", computer: "ssh -o ProxyCommand=x box" },
      { requestId: id, action: "connect-again", computer: 7 },
      { requestId: id, action: "rename", computer: "home-1" },
      { requestId: id, action: "rename", computer: "home-1", name: "" },
      { requestId: id, action: "rename", computer: "home-1", name: "two\nlines" },
      { requestId: id, action: "rename", computer: "home-1", name: "x".repeat(61) },
      { requestId: id, action: "rename", computer: "home-1", name: "Office", was: 7 },
      { requestId: id, action: "rename", computer: "home-1", name: "Office", host: "x" },
      { requestId: id, action: "rename", name: "Office" },
      { requestId: "../x", action: "list" },
      { action: "list" },
      "list",
      null,
    ])
      expect(carriedAction(refused), JSON.stringify(refused)).toBeUndefined();
  });

  it("#3873: anything else is refused, and a computer is named only by an id of the app's own list", async () => {
    const stand = standClient();
    const again = vi.fn(async ({ name }: BotHome) => ({ outcome: "connected" as const, name }));
    const homes = [
      home("here", "This Mac", "here"),
      { ...home("background", "This Mac", "code"), thisMac: true as const },
      home("home-1", "mini-2", "ssh"),
    ];
    carryOn(stand.client, "this-mac", standHere(homes, again));
    expect(await stand.ask({ requestId: "r1", action: "move", computer: "home-1" })).toEqual({
      refused: "not-allowed",
    });
    // Its name, an address, or either entry of This Mac: none is in the list it names computers from.
    for (const [n, computer] of ["mini-2", "mini-2.example", "here", "background"].entries())
      expect(await stand.ask({ requestId: `r2-${n}`, action: "connect-again", computer })).toEqual({
        refused: "not-found",
      });
    expect(again).not.toHaveBeenCalled();
    expect(
      await stand.ask({ requestId: "r3", action: "connect-again", computer: "home-1" }),
    ).toEqual({
      outcome: "connected",
      name: "mini-2",
    });
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("#3873: another computer's engine is told only the computers this app shows, never what this Mac finds", async () => {
    const homes = [
      home("here", "This Mac", "here"),
      { ...home("background", "This Mac", "code", true), thisMac: true as const },
      home("home-1", "mini-2", "ssh", true),
    ];
    const here = standClient();
    const away = standClient();
    carryOn(here.client, "this-mac", standHere(homes));
    carryOn(away.client, "elsewhere", standHere(homes));
    const listed = [{ id: "home-1", name: "mini-2", kind: "ssh", connected: true }];
    expect(await away.ask({ requestId: "r1", action: "list" })).toEqual({ listed });
    // This Mac's engine is also told what this Mac finds, but for the computers already added.
    expect(await here.ask({ requestId: "r1", action: "list" })).toEqual({ listed, found: ["pi"] });
  });

  it("#3873: a computer added under another of its names is never named as one that isn't added", async () => {
    const { client, ask } = standClient();
    carryOn(client, "this-mac", standHere([home("home-1", "Pi.Example", "ssh", true)]));
    expect(await ask({ requestId: "r1", action: "list" })).toMatchObject({ found: ["mini-2"] });
  });

  it("#3873: an add names only a computer this Mac finds now, by the name its list gave, and only this Mac's engine asks", async () => {
    const add = vi.fn(async (name: string): Promise<Answer> => {
      return { added: { name, connected: true, bots: 2 } };
    });
    const here = {
      ...standHere([home("home-1", "Pi.Example", "ssh", true)], undefined, add),
    };
    const found = vi.spyOn(here, "found");
    const [own, away] = [standClient(), standClient()];
    carryOn(own.client, "this-mac", here);
    carryOn(away.client, "elsewhere", here);
    expect(await away.ask({ requestId: "r1", action: "add", found: "mini-2" })).toEqual({
      refused: "elsewhere",
    });
    expect(found).not.toHaveBeenCalled();
    // Another of its names, an address or anything else picks nothing.
    for (const [n, name] of ["MINI-2", "mini-2.example", "sam@mini-2", "nothing"].entries())
      expect(await own.ask({ requestId: `r2-${n}`, action: "add", found: name })).toEqual({
        refused: "not-found",
      });
    // One added under another of its names, or whose name is one of the list's own.
    for (const [n, name] of ["pi", "pi.example"].entries())
      expect(await own.ask({ requestId: `r3-${n}`, action: "add", found: name })).toEqual({
        outcome: "already",
        name: "Pi.Example",
      });
    expect(add).not.toHaveBeenCalled();
    const once = { requestId: "r4", action: "add", found: "mini-2" };
    expect(await own.ask(once)).toEqual({ added: { name: "mini-2", connected: true, bots: 2 } });
    // The same request again starts nothing.
    void own.ask(once);
    expect(await own.ask({ requestId: "r5", action: "list" })).toHaveProperty("listed");
    expect(add.mock.calls).toEqual([["mini-2"]]);
  });

  it("#3873: a find says where a computer is before the person is asked, adds nothing, and an add for another address is refused", async () => {
    const add = vi.fn(async (name: string): Promise<Answer> => {
      return { added: { name, connected: true } };
    });
    const here = standHere([home("home-1", "Pi.Example", "ssh", true)], undefined, add);
    const [own, away] = [standClient(), standClient()];
    carryOn(own.client, "this-mac", here);
    carryOn(away.client, "elsewhere", here);
    const found = "mini-2";
    expect(await away.ask({ requestId: "r1", action: "find", found })).toEqual({
      refused: "elsewhere",
    });
    expect(await own.ask({ requestId: "r1", action: "find", found })).toEqual({
      found: { name: "mini-2", address: "mini-2.example" },
    });
    expect(await own.ask({ requestId: "r2", action: "find", found: "nothing" })).toEqual({
      refused: "not-found",
    });
    expect(await own.ask({ requestId: "r3", action: "find", found: "pi" })).toEqual({
      outcome: "already",
      name: "Pi.Example",
    });
    const other = { action: "add", found, address: "elsewhere.example" };
    expect(await own.ask({ requestId: "r4", ...other })).toEqual({ refused: "changed" });
    vi.spyOn(here, "address").mockResolvedValueOnce(null);
    expect(await own.ask({ requestId: "r5", action: "find", found })).toEqual({
      ...{ outcome: "not-added", name: "mini-2", step: "reach" },
    });
    expect(add).not.toHaveBeenCalled();
    const same = { action: "add", found, address: "mini-2.example" };
    expect(await own.ask({ requestId: "r6", ...same })).toHaveProperty("added");
    expect(add.mock.calls).toEqual([["mini-2"]]);
  });

  it("#3873: a name the person gave another computer never makes the real one of that name added", async () => {
    const add = vi.fn(async (name: string): Promise<Answer> => {
      return { added: { name, connected: true } };
    });
    const nicknamed = { ...home("home-1", "mini-2", "ssh", true), ownName: "attic" };
    const { client, ask } = standClient();
    carryOn(client, "this-mac", standHere([{ ...nicknamed, called: "mini-2" }], undefined, add));
    expect(await ask({ requestId: "r1", action: "list" })).toMatchObject({
      found: ["pi", "mini-2"],
    });
    expect(await ask({ requestId: "r2", action: "add", found: "mini-2" })).toHaveProperty("added");
    // Under a name the person gave it, a computer is still known by its own.
    const own = standClient();
    const office = { ...home("home-1", "Office", "ssh", true), ownName: "mini-2" };
    carryOn(own.client, "this-mac", standHere([{ ...office, called: "Office" }], undefined, add));
    expect(await own.ask({ requestId: "r1", action: "add", found: "mini-2" })).toEqual({
      outcome: "already",
      name: "Office",
    });
    expect(add).toHaveBeenCalledTimes(1);
  });

  it("#3873: while an add runs a list is answered and a computer renamed; another add or a connect waits its turn", async () => {
    const held = Promise.withResolvers<Answer>();
    const homes = [home("home-1", "Attic", "ssh")];
    const here = standHere(homes, undefined, () => held.promise);
    const renamed = {
      renamed: { from: { name: "Attic", called: null }, to: { name: "Office", called: "Office" } },
    };
    here.rename = async () => renamed;
    const { client, ask } = standClient();
    carryOn(client, "this-mac", here);
    const adding = ask({ requestId: "r1", action: "add", found: "mini-2" });
    // Answered at any time, and what comes after it still waits for the add.
    expect(await ask({ requestId: "r2", action: "list" })).toMatchObject({
      listed: [{ id: "home-1", name: "Attic" }],
    });
    const rename = { action: "rename", computer: "home-1", name: "Office" };
    expect(await ask({ requestId: "r3", ...rename })).toEqual(renamed);
    for (const [n, change] of [
      { action: "add", found: "pi" },
      { action: "find", found: "pi" },
      { action: "connect-again", computer: "home-1" },
      { action: "removal", computer: "home-1" },
      { action: "remove", computer: "home-1", kind: "ssh" },
    ].entries())
      expect(await ask({ requestId: `r4-${n}`, ...change })).toEqual({ refused: "busy" });
    held.resolve({ added: { name: "mini-2", connected: true } });
    expect(await adding).toHaveProperty("added");
    expect(await ask({ requestId: "r5", action: "find", found: "pi" })).toHaveProperty("found");
  });

  it("#3873: one change at a time for each engine, and each request carried out at most once", async () => {
    const stand = standClient();
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    const again = vi.fn(async ({ name }: BotHome) => {
      await held;
      return { outcome: "connected" as const, name };
    });
    carryOn(stand.client, "elsewhere", standHere([home("home-1", "mini-2", "ssh")], again));
    const first = stand.ask({ requestId: "r1", action: "connect-again", computer: "home-1" });
    expect(
      await stand.ask({ requestId: "r2", action: "connect-again", computer: "home-1" }),
    ).toEqual({
      refused: "busy",
    });
    // The same request again, as after a reconnect, while it runs and once it has ended: never
    // carried out, never answered twice. Either would show at once.
    const repeat = { requestId: "r1", action: "connect-again", computer: "home-1" };
    void stand.ask(repeat);
    finish();
    const connected = { outcome: "connected", name: "mini-2" };
    expect(await first).toEqual(connected);
    void stand.ask(repeat);
    expect(stand.answers).toEqual([{ refused: "busy" }, connected]);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("#3873: engines on other computers share one limit for every computer: one try at a time, and none for a minute after one ended", async () => {
    let at = 0;
    let finish = () => {};
    const again = vi.fn(async ({ name }: BotHome, started: () => void): Promise<Answer> => {
      started();
      await new Promise<void>((resolve) => (finish = resolve));
      return { outcome: "connected", name };
    });
    const homes = [home("home-1", "mini-2", "ssh"), home("home-2", "pi", "ssh")];
    const limit = againLimit(() => at);
    const [one, two, own] = [standClient(), standClient(), standClient()];
    carryOn(one.client, "elsewhere", standHere(homes, again), limit);
    carryOn(two.client, "elsewhere", standHere(homes, again), limit);
    carryOn(own.client, "this-mac", standHere(homes, again), limit);
    let sent = 0;
    const connect = (stand: typeof one, computer: string) =>
      stand.ask({ requestId: `r${++sent}`, action: "connect-again", computer });

    const first = connect(one, "home-1");
    // Another engine, another computer, while that one runs.
    expect(await connect(two, "home-2")).toEqual({ refused: "busy" });
    // It took longer than a minute: the next minute starts at its end.
    at = 2 * AGAIN_EVERY_MS;
    finish();
    expect(await first).toEqual({ outcome: "connected", name: "mini-2" });
    at += AGAIN_EVERY_MS - 1;
    expect(await connect(one, "home-1")).toEqual({ refused: "too-soon" });
    expect(await connect(two, "home-2")).toEqual({ refused: "too-soon" });
    expect(again).toHaveBeenCalledTimes(1);
    // This Mac's own engine has no such limit.
    const mine = connect(own, "home-2");
    finish();
    expect(await mine).toEqual({ outcome: "connected", name: "pi" });
    at += 1;
    const later = connect(two, "home-2");
    finish();
    expect(await later).toEqual({ outcome: "connected", name: "pi" });
  });

  it("#3873: a try that never started, and a computer that is connected, leave the next one free", async () => {
    const stand = standClient();
    let busy = true;
    const again = vi.fn(async ({ name }: BotHome, started: () => void): Promise<Answer> => {
      if (busy) return { refused: "busy" };
      started();
      return { outcome: "connected", name };
    });
    const homes = [home("home-1", "mini-2", "ssh"), home("home-2", "pi", "ssh", true)];
    const limit = againLimit(() => 0);
    carryOn(stand.client, "elsewhere", standHere(homes, again), limit);
    const connect = (requestId: string, computer: string) =>
      stand.ask({ requestId, action: "connect-again", computer });
    expect(await connect("r1", "home-1")).toEqual({ refused: "busy" });
    busy = false;
    // Not "a moment ago": nothing was tried.
    expect(await connect("r2", "home-1")).toEqual({ outcome: "connected", name: "mini-2" });
    expect(await connect("r3", "home-1")).toEqual({ refused: "too-soon" });
    expect(await connect("r4", "home-2")).toEqual({ outcome: "connected", name: "pi" });
  });

  it("#3873: what the app stops carrying for, it answers nothing more for", () => {
    const stand = standClient();
    const stop = carryOn(stand.client, "this-mac", standHere([]));
    expect(stand.listening()).toBe(true);
    stop();
    expect(stand.listening()).toBe(false);
  });
});

/** A machines runtime the test moves by hand: its homes, its machine state and its presses. */
function standRuntime(entry: BotHome) {
  let state = {
    botHomes: [entry],
    connection: { machine: { kept: null, list: [] as KeptMachineEntry[], run: null } },
  } as unknown as ClawtrateState;
  const listeners = new Set<() => void>();
  const set = (change: (state: ClawtrateState) => ClawtrateState) => {
    state = change(state);
    for (const listener of [...listeners]) listener();
  };
  const presses = { connectAgain: 0, cancel: 0, retry: 0 };
  /** The app starts no try for a Retry while it removes that computer. */
  const refuses = { retry: false };
  let tries: MachineTries = { pressed: false, goOn: true, failed: null };
  const runtime = {
    client: {
      get state() {
        return state;
      },
      store: {
        get: () => state,
        subscribe: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
    found: async () => [
      { name: "mini-2", names: ["mini-2"] },
      { name: "pi", names: ["pi"] },
    ],
    tries: () => tries,
    connectAgain: () => {
      presses.connectAgain += 1;
      return { state: "started" };
    },
    cancelConnectAgain: () => {
      presses.cancel += 1;
      return { state: "stopped" };
    },
    retryBotHome: async () => {
      presses.retry += 1;
      if (!refuses.retry) tries = { pressed: true, goOn: true, failed: null };
    },
  } as unknown as MachinesRuntime;
  /** The machine's latest run ended `status`, with `failed` on its entry. */
  const ran = (status: MachineRun["status"], failed?: { state: string }, name = entry.name) =>
    set((now) => ({
      ...now,
      connection: {
        ...now.connection,
        machine: {
          ...now.connection.machine!,
          list: [{ id: entry.id, ...(failed && { failed }) } as KeptMachineEntry],
          run: { name, step: "connect", status, results: {}, again: true },
        },
      },
    }));
  /** The try a Retry started ended, and `goOn` says whether the app tries again by itself. */
  const triedOnce = (failed: MachineTries["failed"], goOn: boolean) => {
    tries = { pressed: false, goOn, failed };
    set((now) => now);
  };
  return { runtime, presses, refuses, ran, set, triedOnce };
}

const ended = (each: BotHome): BotHome => ({ ...each, ended: true });
const unheard = () => {};

describe("#3873: a computer brought back as its page does it, when a bot asks", () => {
  const away = home("home-1", "mini-2", "ssh");

  it("#3873: one that is only offline gets Retry, and Connect again only once its session ended", async () => {
    const offline = standRuntime(away);
    const retried = computersHere(offline.runtime, 5_000).connectAgain(away, unheard);
    offline.triedOnce({ state: "unreachable" }, true);
    expect(await retried).toEqual({
      outcome: "away",
      name: "mini-2",
      answered: false,
      trying: true,
    });
    expect(offline.presses).toEqual({ connectAgain: 0, cancel: 0, retry: 1 });

    const over = standRuntime(ended(away));
    const again = computersHere(over.runtime, 5_000).connectAgain(ended(away), unheard);
    over.ran("stopped", { state: "not-running" });
    // Its page shows why.
    expect(await again).toEqual({ outcome: "not-connected", name: "mini-2" });
    expect(over.presses).toEqual({ connectAgain: 1, cancel: 0, retry: 0 });

    // Added with a code, only a new one brings it back, which the person pastes.
    const byCode = ended(home("home-2", "pi", "code"));
    const code = standRuntime(byCode);
    expect(await computersHere(code.runtime, 5_000).connectAgain(byCode, unheard)).toEqual({
      outcome: "needs-person",
      name: "pi",
    });
    expect(code.presses).toEqual({ connectAgain: 0, cancel: 0, retry: 0 });
  });

  it("#4551: a computer that didn't show its key needs the person, however it was added", async () => {
    const keyFound = "other" as const;
    const byCode = { ...home("home-2", "pi", "code"), keyFound };
    const listed = { ...standRuntime(byCode).runtime, homeClients: () => new Map() };
    expect(await computersHere(listed, 5_000).connectAgain(byCode, unheard)).toEqual({
      outcome: "needs-person",
      name: "pi",
    });
    const { runtime, triedOnce } = standRuntime(away);
    const said = computersHere(runtime, 5_000).connectAgain(away, unheard);
    triedOnce({ why: "key", found: "other" }, true);
    expect(await said).toEqual({ outcome: "needs-person", name: "mini-2" });
  });

  it("#3873: it says the app keeps trying only while it does, and that a computer didn't answer only when it didn't", async () => {
    for (const [failed, goOn, answered] of [
      [{ state: "unreachable" }, false, false],
      [{ state: "unreachable" }, true, false],
      [{ state: "not-running" }, true, true],
    ] as const) {
      const { runtime, triedOnce } = standRuntime(away);
      const said = computersHere(runtime, 5_000).connectAgain(away, unheard);
      triedOnce(failed, goOn);
      expect(await said).toEqual({ outcome: "away", name: "mini-2", answered, trying: goOn });
    }
  });

  it("#3873: it stops where only the person can go on, and says so", async () => {
    const needed = { outcome: "needs-person", name: "mini-2" };
    for (const failed of [
      { why: "sign-in-failed" },
      { why: "key-not-kept" },
      { state: "ssh-failed", hostKey: true },
    ] as MachineTries["failed"][]) {
      const { runtime, triedOnce } = standRuntime(away);
      const said = computersHere(runtime, 5_000).connectAgain(away, unheard);
      triedOnce(failed, false);
      expect(await said, JSON.stringify(failed)).toEqual(needed);
    }
    for (const failed of [{ state: "key-not-kept" }, { state: "ssh-failed", hostKey: true }]) {
      const { runtime, ran } = standRuntime(ended(away));
      const said = computersHere(runtime, 5_000).connectAgain(ended(away), unheard);
      ran("stopped", failed);
      expect(await said, JSON.stringify(failed)).toEqual(needed);
    }
  });

  it("#3873: a Retry the app doesn't start is busy, and never counts as a try", async () => {
    const { runtime, refuses } = standRuntime(away);
    refuses.retry = true;
    const started = vi.fn();
    expect(await computersHere(runtime, 5_000).connectAgain(away, started)).toEqual({
      refused: "busy",
    });
    expect(started).not.toHaveBeenCalled();
  });

  it("#3873: a run that ended before the press, of another computer, says nothing of this one", async () => {
    const { runtime, ran } = standRuntime(ended(away));
    ran("done", undefined, "pi");
    const answered = computersHere(runtime, 5_000).connectAgain(ended(away), unheard);
    // Its own run starts only now, and is stopped, which its page says nothing of.
    ran("running");
    ran("stopped");
    expect(await answered).toEqual({
      outcome: "away",
      name: "mini-2",
      answered: true,
      trying: false,
    });
  });

  it("#3873: it answers in bounded time: a Connect again is stopped, a Retry is left to go on", async () => {
    const over = standRuntime(ended(away));
    expect(await computersHere(over.runtime, 30).connectAgain(ended(away), unheard)).toMatchObject({
      outcome: "away",
      trying: false,
    });
    expect(over.presses).toEqual({ connectAgain: 1, cancel: 1, retry: 0 });

    const offline = standRuntime(away);
    expect(await computersHere(offline.runtime, 30).connectAgain(away, unheard)).toEqual({
      outcome: "away",
      name: "mini-2",
      answered: false,
      trying: true,
    });
    expect(offline.presses).toEqual({ connectAgain: 0, cancel: 0, retry: 1 });
  });

  it("#3873: a computer that is connected is left as it is", async () => {
    const connected = home("home-1", "mini-2", "ssh", true);
    const { runtime, presses } = standRuntime(connected);
    expect(await computersHere(runtime, 30).connectAgain(connected, unheard)).toEqual({
      outcome: "connected",
      name: "mini-2",
    });
    expect(presses).toEqual({ connectAgain: 0, cancel: 0, retry: 0 });
  });

  it("#3873: one whose removal was started is listed for no bot, and none connects it again", async () => {
    for (const left of [
      { unfinished: true as const, removal: null },
      { removal: { state: "save-failed" } },
    ]) {
      const { runtime, presses, set } = standRuntime(ended(away));
      set((now) => ({
        ...now,
        connection: {
          ...now.connection,
          machine: {
            ...now.connection.machine!,
            list: [{ id: "home-1", ...left } as KeptMachineEntry],
          },
        },
      }));
      const stand = standClient();
      carryOn(stand.client, "this-mac", computersHere(runtime, 5_000));
      // Nor is it named as one that Mac finds and that isn't added.
      expect(await stand.ask({ requestId: "r1", action: "list" })).toEqual({
        listed: [],
        found: ["pi"],
      });
      expect(
        await stand.ask({ requestId: "r2", action: "connect-again", computer: "home-1" }),
      ).toEqual({ refused: "not-found" });
      expect(presses).toEqual({ connectAgain: 0, cancel: 0, retry: 0 });
    }
  });
});

/** The app and a box it finds over a made-up SSH transport, each with its own engine. */
async function besideBox(say: Say = {}, boxed?: Parameters<typeof engineBox>[0]) {
  // This Mac's engine, as the app runs it.
  const local = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("mac-"), "home"), agents: agents(), env: {} },
  });
  onTestFinished(() => local.stop());
  const box = await engineBox(boxed);
  await seedBox(box.owner, "Ada");
  const fake = boxTransport(box, say);
  const computers = await withOtherComputer({
    local,
    store: sealedComputerStore(join(tempDir("kept-"), "other"), fakeBox()),
    open: () => {
      throw new Error("no computer by code here");
    },
    deviceName: "Studio Mac",
  });
  const runtime = await withMachines({
    computers,
    transport: fake.transport,
    store: sealedMachineStore(join(tempDir("kept-"), "machine"), fakeBox()),
    pkg: PKG,
    deviceName: "Studio Mac",
    retryFirstMs: 50,
    open: showingNoKey(),
  });
  onTestFinished(() => runtime.close());
  return { runtime, fake, box };
}

/** The same, with the box added. */
async function withBox() {
  const { runtime, fake } = await besideBox();
  runtime.add("box");
  await until(runtime.client.store, (state) => {
    const run = state.connection.machine?.run;
    return run?.name === "box" && run.status === "done";
  });
  const boxHome = () => runtime.client.state.botHomes!.find((each) => each.kind === "ssh")!;
  const connected = (is: boolean) => until(runtime.client.store, () => boxHome().connected === is);
  await connected(true);
  return { runtime, fake, boxHome, connected };
}

describe("#3873: a bot's try leaves a computer no worse than it was", () => {
  const SILENT = "ssh: connect to host box.example port 22: Operation timed out\n";

  it("#3873: offline, tried for a bot and failed, it comes back by itself once it wakes", async () => {
    const { runtime, fake, boxHome, connected } = await withBox();
    fake.say.down = SILENT;
    await fake.drop();
    await connected(false);
    expect(await computersHere(runtime).connectAgain(boxHome(), unheard)).toEqual({
      outcome: "away",
      name: "box",
      answered: false,
      trying: true,
    });
    fake.say.down = false;
    await connected(true);
  });

  it.each(["the longest wait passed", "the app stopped carrying for that engine"])(
    "#3873: offline, and %s in the middle of a bot's try, it still comes back by itself",
    async (when) => {
      const { runtime, fake, boxHome, connected } = await withBox();
      const forward = Promise.withResolvers<void>();
      fake.say.hold = forward.promise;
      await fake.drop();
      await connected(false);
      const trying = (is: boolean) =>
        until(
          runtime.client.store,
          (state) => (state.connection.machine?.list?.[0]?.trying === true) === is,
        );
      if (when === "the longest wait passed")
        expect(await computersHere(runtime, 30).connectAgain(boxHome(), unheard)).toMatchObject({
          outcome: "away",
          trying: true,
        });
      else {
        const stand = standClient();
        const stop = carryOn(stand.client, "this-mac", computersHere(runtime));
        void stand.ask({ requestId: "r1", action: "connect-again", computer: boxHome().id });
        await trying(true);
        stop();
      }
      // That try fails, and the computer wakes only then.
      fake.say.down = SILENT;
      forward.resolve();
      await trying(false);
      expect(boxHome().connected).toBe(false);
      fake.say.down = false;
      await connected(true);
    },
  );

  it("#3873: a host key that changed needs the person, and no key is accepted", async () => {
    const { runtime, fake, boxHome, connected } = await withBox();
    fake.say.down = "Host key verification failed.\n";
    await fake.drop();
    await connected(false);
    expect(await computersHere(runtime).connectAgain(boxHome(), unheard)).toEqual({
      outcome: "needs-person",
      name: "box",
    });
    expect(boxHome().connected).toBe(false);
  });
});

describe("#3873: a bot's rename of a computer, as the app makes it", () => {
  /** The app with a box, and what it answers a rename of it asked by an engine elsewhere. */
  async function renaming() {
    const { runtime, boxHome } = await withBox();
    const stand = standClient();
    carryOn(stand.client, "elsewhere", computersHere(runtime));
    let n = 0;
    const rename = (fields: object) =>
      stand.ask({ requestId: `r${++n}`, action: "rename", computer: boxHome().id, ...fields });
    return { runtime, boxHome, rename };
  }
  const own = { name: "box", called: null };
  const office = { name: "Office", called: "Office" };

  it("#3873: the computer has the new name in Computers, and Undo gives it its own name back", async () => {
    const { boxHome, rename } = await renaming();
    expect(await rename({ name: "Office" })).toEqual({ renamed: { from: own, to: office } });
    expect(boxHome()).toMatchObject({ name: "Office", ownName: "box" });
    expect(await rename({ name: null, was: "Office" })).toEqual({
      renamed: { from: office, to: own },
    });
    expect(boxHome().name).toBe("box");
    expect(boxHome().called).toBeUndefined();
    // The same Undo again, as after its answer was lost: it is done already.
    expect(await rename({ name: null, was: "Office" })).toEqual({
      renamed: { from: own, to: own },
    });
  });

  it("#3873: Undo leaves a name the person gave it since, and an id that isn't listed names nothing", async () => {
    const { runtime, boxHome, rename } = await renaming();
    await rename({ name: "Office" });
    expect(await runtime.rename(boxHome().id, "Den")).toEqual({ state: "renamed" });
    expect(await rename({ name: null, was: "Office" })).toEqual({ refused: "changed" });
    expect(boxHome().name).toBe("Den");
    expect(await rename({ computer: "home-9", name: "Lab" })).toEqual({ refused: "not-found" });
    expect(boxHome().name).toBe("Den");
  });

  it("#3873: an Undo and the person's own rename in the same moment: the person's name stands", async () => {
    const { runtime, boxHome, rename } = await renaming();
    await rename({ name: "Office" });
    // The app still shows Office as the Undo comes: only the write itself can tell.
    const person = runtime.rename(boxHome().id, "Den");
    const undoing = rename({ name: null, was: "Office" });
    expect(boxHome().name).toBe("Office");
    expect(await person).toEqual({ state: "renamed" });
    expect(await undoing).toEqual({ refused: "changed" });
    expect(boxHome().name).toBe("Den");
  });

  it("#3873: a bot's rename right after the person's own says the person's name as the one before", async () => {
    const { runtime, boxHome, rename } = await renaming();
    // The app still shows the computer's own name as the bot's rename comes.
    const person = runtime.rename(boxHome().id, "Den");
    const bots = rename({ name: "Office" });
    expect(boxHome().name).toBe("box");
    expect(await person).toEqual({ state: "renamed" });
    expect(await bots).toEqual({
      renamed: { from: { name: "Den", called: "Den" }, to: office },
    });
    expect(await rename({ name: "Den", was: "Office" })).toMatchObject({
      renamed: { to: { called: "Den" } },
    });
  });

  it("#3873: a name that couldn't be written is said so, and the old one stands", async () => {
    const { runtime, boxHome, rename } = await renaming();
    vi.spyOn(runtime, "rename").mockResolvedValue({ state: "save-failed" });
    expect(await rename({ name: "Office" })).toEqual({ outcome: "not-saved", name: "box" });
    expect(boxHome().name).toBe("box");
  });
});

describe("#3873: a bot's add of a computer, as the app makes it", () => {
  /** The app beside a box, and what it answers this Mac's own engine that asks it to add one. */
  async function asking(say?: Say, boxed?: Parameters<typeof engineBox>[0]) {
    const made = await besideBox(say, boxed);
    const stand = standClient();
    carryOn(stand.client, "this-mac", computersHere(made.runtime));
    let n = 0;
    const add = (found = "box") =>
      stand.ask({ requestId: `r${++n}`, action: "add", found }) as Promise<Answer>;
    const homes = () => made.runtime.client.state.botHomes ?? [];
    const run = () => made.runtime.client.state.connection.machine?.run;
    return { ...made, stand, add, homes, run };
  }
  const count = (calls: string[], call: string) => calls.filter((each) => each === call).length;

  it("#3873: it is put there, connected and read back, and the app stays on the computer it was on", async () => {
    const { runtime, fake, add, homes, run } = await asking();
    // Alone, this Mac isn't in a list of computers: the app says only which one it is on.
    const before = await until(runtime.client.store, (state) => state.botHomeId);
    expect(await add()).toEqual({ added: { name: "box", connected: true, bots: 1 } });
    expect(run()).toMatchObject({ name: "box", status: "done" });
    expect(run()).not.toHaveProperty("opened");
    expect(homes().find((each) => each.kind === "ssh")).toMatchObject({
      ...{ name: "box", connected: true, current: false },
    });
    expect(homes().find((each) => each.current)).toMatchObject({ id: before, kind: "here" });
    expect(runtime.client.state.connection.machine?.setup).toBeUndefined();
    // Asked again, it is there already: nothing is done there.
    const calls = fake.calls.length;
    expect(await add()).toEqual({ outcome: "already", name: "box" });
    expect(fake.calls).toHaveLength(calls);
    expect(count(fake.calls, "install")).toBe(1);
  });

  it("#3873: while the person adds one, a bot's add starts nothing", async () => {
    const forward = Promise.withResolvers<void>();
    const { runtime, fake, add, run } = await asking({ hold: forward.promise });
    runtime.add("box");
    await until(runtime.client.store, () => run()?.step === "connect");
    expect(await add()).toEqual({ refused: "busy" });
    forward.resolve();
    await until(runtime.client.store, () => run()?.status === "done");
    expect(count(fake.calls, "install")).toBe(1);
  });

  it.each([
    ["a password or another key", "Permission denied (publickey).\n"],
    ["a key that changed", "Host key verification failed.\n"],
  ])(
    "#3873: where only the person can give %s, it stops at once and adds nothing",
    async (_, down) => {
      const { fake, add, homes, run } = await asking({ down });
      expect(await add()).toEqual({ outcome: "needs-person", name: "box" });
      expect(run()?.status).toBe("stopped");
      expect(homes().some((each) => each.kind === "ssh")).toBe(false);
      expect(fake.calls).toEqual(["true"]);
    },
  );

  it("#3873: a new key is accepted for no bot", async () => {
    const down = "Host key verification failed.\n";
    const { fake, add } = await asking({ known: false, down });
    expect(await add()).toEqual({ outcome: "needs-person", name: "box" });
    expect(fake.calls).not.toContain("look");
  });

  it("#3873: Tailscale's check in the browser ends it, unanswered", async () => {
    const link = "https://login.tailscale.com/a/made-up-box";
    const answered = new Promise<"approved" | "expired">(() => {});
    const { runtime, fake, add, run } = await asking({ check: { at: "true", link, answered } });
    expect(await add()).toEqual({ outcome: "needs-person", name: "box" });
    // It is over by then: nothing more is done there, and the person's own add starts at once.
    expect(run()?.status).toBe("stopped");
    expect(runtime.checkLink()).toBeNull();
    expect(fake.calls).toEqual(["true"]);
    delete fake.say.check;
    expect(runtime.add("box")).toEqual({ state: "started" });
    await until(runtime.client.store, () => run()?.status === "done");
  });

  it("#3873: a computer that waits for a yes there ends it too, with nothing added", async () => {
    const { box, fake, add, homes, run } = await asking(
      { pair: "door" },
      {
        waitForYes: "always",
        administratorCommand: "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine",
        control: { platform: process.platform },
      },
    );
    // The first device joins with no yes: only once one can give it does the next one wait.
    await answering(box.owner, box.engine.port);
    // Clawtrate stays installed there, and it is said so.
    expect(await add()).toEqual({ outcome: "needs-person", name: "box", installed: true });
    expect(run()).toMatchObject({
      status: "stopped",
      results: { connect: { state: "join-cancelled" } },
    });
    expect(homes().some((each) => each.kind === "ssh")).toBe(false);
    // Nothing waits there any more, and no device was let in.
    await until(box.owner.store, (state) => state.joining?.requests.length === 0);
    await vi.waitFor(() => expect(count(fake.calls, "close")).toBe(1));
    expect((await box.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
  });

  it("#3873: where a computer is comes from the person's SSH settings, with nothing dialled", async () => {
    const say: Say = {};
    const { runtime, fake } = await asking(say);
    const { address } = computersHere(runtime);
    const box = { name: "box", names: ["box"] };
    Object.assign(fake.transport, { localUser: "sam" });
    expect(await address(box)).toBe("box.example");
    // Another person there than this Mac's is said too.
    say.user = "kit";
    expect(await address(box)).toBe(["kit", "box.example"].join("@"));
    expect(await address({ name: "-box", names: ["-box"] })).toBeNull();
    expect(fake.calls).toEqual([]);
  });

  it("#3873: an add that couldn't begin because of the app itself says so, and isn't called busy", async () => {
    const { runtime, set } = standRuntime(home("home-1", "mini-2", "ssh"));
    const wasNot = { outcome: "not-added", name: "pi", step: "app" };
    for (const addStaying of [
      async () => null,
      async () => {
        throw new Error("made-up failure");
      },
    ]) {
      Object.assign(runtime, { addStaying });
      expect(await computersHere(runtime, 5_000).add("pi")).toEqual(wasNot);
    }
    // Another computer's run that began first is what it waits for.
    const run: MachineRun = { name: "attic", step: "connected", status: "running", results: {} };
    set((now) => ({
      ...now,
      connection: { ...now.connection, machine: { ...now.connection.machine!, run } },
    }));
    Object.assign(runtime, { addStaying: async () => null });
    expect(await computersHere(runtime, 5_000).add("pi")).toEqual({ refused: "busy" });
  });

  it("#3873: one that stops for another reason says the step, and the next one goes on from there", async () => {
    const say: Say = { install: "no-download" };
    const { add } = await asking(say);
    expect(await add()).toEqual({ outcome: "not-added", name: "box", step: "install" });
    delete say.install;
    say.service = { installed: true, running: false };
    expect(await add()).toEqual({ outcome: "not-added", name: "box", step: "keep-running" });
    delete say.service;
    expect(await add()).toMatchObject({ added: { name: "box", connected: true } });
  });

  it("#3873: one that never ends is stopped at the longest an add may take", async () => {
    const { runtime } = standRuntime(home("home-1", "mini-2", "ssh"));
    let stopped = false;
    const addStaying: MachinesRuntime["addStaying"] = (name, stop) =>
      new Promise((resolve) =>
        stop.addEventListener("abort", () => {
          stopped = true;
          resolve({ name, step: "installing", status: "stopped", results: {} });
        }),
      );
    Object.assign(runtime, { addStaying });
    expect(await computersHere(runtime, 5_000, 30).add("pi")).toEqual({
      ...{ outcome: "not-added", name: "pi", step: "time" },
    });
    expect(stopped).toBe(true);
  });

  it("#3873: another computer's own check says nothing of the add", async () => {
    const { runtime, set } = standRuntime(home("home-1", "mini-2", "ssh"));
    const ended = Promise.withResolvers<MachineRun | null>();
    let stops = 0;
    const addStaying: MachinesRuntime["addStaying"] = (_, stop) => {
      stop.addEventListener("abort", () => (stops += 1));
      return ended.promise;
    };
    Object.assign(runtime, { addStaying });
    const adding = computersHere(runtime, 5_000).add("pi");
    const run: MachineRun = { name: "pi", step: "connected", status: "running", results: {} };
    const check = { state: "waiting" as const, name: "mini-2", key: 1, id: "home-1" };
    set((now) => ({
      ...now,
      connection: {
        ...now.connection,
        machine: { ...now.connection.machine!, run, check },
      },
    }));
    expect(stops).toBe(0);
    ended.resolve({ ...run, status: "stopped", results: { reach: { state: "unreachable" } } });
    expect(await adding).toEqual({ outcome: "not-added", name: "pi", step: "reach" });
  });
});

describe("#3873: a bot's removal of a computer, as the app makes it", () => {
  const SSH = home("home-1", "Office", "ssh", true);
  const CODE = home("home-2", "Studio", "code", true);

  it("#3873: what Remove would do is said from the app's own list, changes nothing, and only this Mac's engine asks", async () => {
    const shown = { ...SSH, called: "Office", ownName: "mini-2.local", ownShown: "mini-2" };
    const here = standHere([
      home("here", "This Mac", "here"),
      { ...home("background", "This Mac", "code", true), thisMac: true as const },
      { ...shown, current: true },
      CODE,
    ]);
    const remove = vi.spyOn(here, "remove");
    const [own, away] = [standClient(), standClient()];
    carryOn(own.client, "this-mac", here);
    carryOn(away.client, "elsewhere", here);
    const removal = { action: "removal", computer: "home-1" };
    expect(await own.ask({ requestId: "r1", ...removal })).toEqual({
      removal: { name: "Office", kind: "ssh", ownName: "mini-2", shown: true },
    });
    expect(await own.ask({ requestId: "r2", ...removal, computer: "home-2" })).toEqual({
      removal: { name: "Studio", kind: "code" },
    });
    // Neither entry of this Mac, nor a name.
    for (const [n, computer] of ["here", "background", "Office"].entries())
      for (const change of [{ action: "removal" }, { action: "remove", kind: "code" }])
        expect(
          await own.ask({ requestId: `r3-${n}-${change.action}`, ...change, computer }),
        ).toEqual({ refused: "not-found" });
    // One of the other kind does something else than the person allowed.
    const other = { action: "remove", computer: "home-1", kind: "code" };
    expect(await own.ask({ requestId: "r4", ...other })).toEqual({ refused: "changed" });
    for (const [n, change] of [removal, { ...other, kind: "ssh" }].entries())
      expect(await away.ask({ requestId: `r5-${n}`, ...change })).toEqual({
        refused: "elsewhere",
      });
    expect(remove).not.toHaveBeenCalled();
  });

  it("#3873: a removal says when another computer is called the same, here or by itself", async () => {
    const office = { ...SSH, called: "Office", ownName: "mini-2" };
    for (const [other, alike] of [
      [home("home-3", "office", "code"), true],
      // As the app lists two of one name.
      [
        { ...home("home-3", "Office · AB12", "ssh"), ownName: "office.local", ownShown: "Office" },
        true,
      ],
      [{ ...home("home-3", "Attic", "ssh"), called: "Attic", ownName: "Office" }, true],
      [{ ...home("home-3", "Attic", "ssh"), called: "Attic", ownName: "mini-2" }, false],
      [home("home-3", "Office 2", "ssh"), false],
    ] as const) {
      const { client, ask } = standClient();
      const listed = other.name.includes("·") ? { ...office, name: "Office · 9F3C" } : office;
      carryOn(client, "this-mac", standHere([listed, other]));
      expect(await ask({ requestId: "r1", action: "removal", computer: "home-1" })).toEqual({
        removal: {
          ...{ name: "Office", kind: "ssh", ownName: "mini-2" },
          ...(alike && { alike: true }),
        },
      });
    }
  });

  it("#3873: one over SSH is removed as Remove does it, one with a code is only forgotten, and what stopped it is said", async () => {
    const results: [string | { state: string; at?: string }, Answer][] = [
      ["removed", { removed: { name: "Office", kind: "ssh" } }],
      ["busy", { refused: "busy" }],
      ["not-found", { refused: "not-found" }],
      ["save-failed", { outcome: "not-removed", name: "Office", stop: "list" }],
    ];
    for (const [at, stop] of [
      ["reach", "reach"],
      ["no-answer", "unknown"],
      ["program", "half"],
      ["service", "there"],
    ] as const)
      results.push([
        { state: "remove-failed", at },
        { outcome: "not-removed", name: "Office", stop },
      ]);
    for (const [result, said] of results) {
      const answer = typeof result === "string" ? { state: result } : result;
      const [remove, forget] = [vi.fn(async () => answer), vi.fn(async () => answer)];
      const here = computersHere({ remove, forget } as unknown as MachinesRuntime);
      expect(await here.remove(SSH)).toEqual(said);
      expect(remove.mock.calls).toEqual([["home-1"]]);
      expect(forget).not.toHaveBeenCalled();
    }
    const forget = vi.fn(async () => ({ state: "removed" }));
    const here = computersHere({ forget } as unknown as MachinesRuntime);
    expect(await here.remove(CODE)).toEqual({ removed: { name: "Studio", kind: "code" } });
    expect(forget.mock.calls).toEqual([["home-2"]]);
    // One that fails in the app itself may have been done.
    forget.mockRejectedValueOnce(new Error("closed"));
    expect(await here.remove(CODE)).toEqual({
      ...{ outcome: "not-removed", name: "Studio", stop: "unknown" },
    });
  });

  it("#3873: one is only taken off the list where its page offers that, looked at again when it is done, and never for another computer's engine", async () => {
    const here = standHere([SSH, CODE]);
    let offered = true;
    here.offersOnlyHere = ({ id }) => offered && id === "home-1";
    here.forget = async ({ name, kind }) => ({ removed: { name, kind: kind as "ssh" } });
    const [forget, remove] = [vi.spyOn(here, "forget"), vi.spyOn(here, "remove")];
    const [own, away] = [standClient(), standClient()];
    carryOn(own.client, "this-mac", here);
    carryOn(away.client, "elsewhere", here);
    let sent = 0;
    const asks = (stand: typeof own, asked: object) =>
      stand.ask({ requestId: `r${(sent += 1)}`, computer: "home-1", ...asked });
    const removal = { name: "Office", kind: "ssh" };
    here.stoppedAt = () => "reach";
    // Where it failed is said only where that is asked.
    expect(await asks(own, { action: "removal" })).toEqual({ removal });
    expect(await asks(own, { action: "removal", here: true })).toEqual({
      removal: { ...removal, failed: "reach" },
    });
    // An earlier try got no answer: that one couldn't be reached since doesn't say it is there.
    here.mayBeGone = () => true;
    expect(await asks(own, { action: "removal", here: true })).toEqual({
      removal: { ...removal, failed: "unknown" },
    });
    for (const asked of [{ action: "removal", here: true }, { action: "forget" }])
      expect(await asks(away, asked)).toEqual({ refused: "elsewhere" });
    const changed = { refused: "changed" };
    expect(await asks(own, { action: "forget", computer: "home-2" })).toEqual(changed);
    offered = false;
    expect(await asks(own, { action: "removal", here: true })).toEqual({ removal });
    expect(await asks(own, { action: "forget" })).toEqual(changed);
    expect(forget).not.toHaveBeenCalled();
    offered = true;
    expect(await asks(own, { action: "forget" })).toEqual({ removed: removal });
    expect(forget).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });

  it("#3873: its page offers that for one over SSH whose Remove failed, and it is the page's own button", async () => {
    const { runtime, set } = standRuntime(SSH);
    const forgetHere = vi.fn(async () => ({ state: "removed" }));
    const here = computersHere(Object.assign(runtime, { forgetHere }));
    const last = (id: string, removal: object | null) =>
      set((now) => ({
        ...now,
        connection: {
          ...now.connection,
          machine: { ...now.connection.machine!, list: [{ id, removal } as KeptMachineEntry] },
        },
      }));
    expect(here.offersOnlyHere(SSH)).toBe(false);
    for (const [removal, offered, stop, unsure] of [
      [null, false, "unknown", false],
      [{ state: "remove-failed", at: "reach" }, true, "reach", false],
      [{ state: "remove-failed", at: "reach", unsure: true }, true, "reach", true],
      [{ state: "remove-failed", at: "no-answer" }, true, "unknown", true],
      [{ state: "unconfirmed" }, true, "unknown", true],
      // Only the list couldn't be written: its page has only the same try again.
      [{ state: "save-failed" }, false, "list", false],
    ] as const) {
      last("home-1", removal);
      expect(here.offersOnlyHere(SSH), JSON.stringify(removal)).toBe(offered);
      expect(here.stoppedAt(SSH), JSON.stringify(removal)).toBe(stop);
      expect(here.mayBeGone(SSH), JSON.stringify(removal)).toBe(unsure);
    }
    last("home-2", { state: "remove-failed", at: "reach" });
    expect(here.offersOnlyHere(CODE)).toBe(false);
    expect(await here.forget(SSH)).toEqual({ removed: { name: "Office", kind: "ssh" } });
    expect(forgetHere.mock.calls).toEqual([["home-1"]]);
    forgetHere.mockResolvedValueOnce({ state: "save-failed" });
    expect(await here.forget(SSH)).toEqual({
      ...{ outcome: "not-removed", name: "Office", stop: "list" },
    });
  });

  it("#3873: with a real engine there, Clawtrate is taken off it, and it leaves the list", async () => {
    const { runtime, fake, boxHome } = await withBox();
    const stand = standClient();
    carryOn(stand.client, "this-mac", computersHere(runtime));
    const { id } = boxHome();
    const asked = { computer: id, kind: "ssh" };
    expect(await stand.ask({ requestId: "r1", action: "remove", ...asked })).toEqual({
      removed: { name: "box", kind: "ssh" },
    });
    expect(fake.calls).toContain("remove");
    expect((runtime.client.state.botHomes ?? []).some((each) => each.kind === "ssh")).toBe(false);
    expect(await stand.ask({ requestId: "r2", action: "remove", ...asked })).toEqual({
      refused: "not-found",
    });
  });
});

describe("#3873: a bot on another computer asks, and the person answers in this app", () => {
  const MINUTE = 60_000;
  const OFFICE = {
    ...home("home-1", "Office", "ssh", true),
    ...{ called: "Office", ownName: "mini-2", current: true },
  };
  const STUDIO = home("home-2", "Studio", "code", true);
  const DONE = { asked: "done" };

  /** The app with OFFICE and STUDIO listed, asked by the engine on `from`, at a time the test moves. */
  function asked(from: BotHome = STUDIO, homes = [OFFICE, STUDIO]) {
    const clock = { at: 1_000_000 };
    const asking = computerAsking(() => clock.at);
    const here = standHere(homes, undefined, async (name) => ({
      added: { name, connected: false },
    }));
    here.remove = async ({ name, kind }) => ({ removed: { name, kind: kind as "ssh" | "code" } });
    const [add, remove] = [vi.spyOn(here, "add"), vi.spyOn(here, "remove")];
    const limit = againLimit(() => clock.at);
    let gone = () => {};
    const elsewhere = (id: string, name: string): Elsewhere => ({
      ...{ asking, limit, id, name: () => name },
      whenGone(listener) {
        gone = listener;
        return () => (gone = () => {});
      },
    });
    const stand = standClient();
    const leave = carryOn(
      ...([stand.client, "elsewhere", here, limit, elsewhere(from.id, from.name)] as const),
    );
    let sent = 0;
    const wants = (action: "ask-add" | "ask-remove", found: string, computer?: string) =>
      stand.ask({
        ...{ requestId: `r${(sent += 1)}`, action, found },
        ...(computer !== undefined && { computer }),
      });
    /** The question that waits, once the app has looked up what it is about. */
    const question = () => vi.waitFor(() => asking.now!.ask ?? Promise.reject(new Error("none")));
    const say = async (yes: boolean) => asking.answer((await question()).id, yes);
    return {
      ...{ clock, asking, here, add, remove, limit, elsewhere, stand, leave, wants, question, say },
      lost: () => gone(),
      last: () => `r${sent}`,
    };
  }

  it("#3873: an add is asked with this Mac's own facts, and made only on a yes; the engine is told only that it was done", async () => {
    const e = asked();
    const answer = e.wants("ask-add", " PI ");
    expect(await e.question()).toEqual({
      ...{ id: "ask-1", from: "Studio", what: "add", name: "pi", address: "pi.example" },
      ...{ askedAt: e.clock.at, expiresAt: e.clock.at + ASK_MS },
    });
    expect(e.add).not.toHaveBeenCalled();
    expect(await e.say(true)).toEqual({ kind: "answered" });
    expect(await answer).toEqual(DONE);
    expect(e.add.mock.calls).toEqual([["pi"]]);
    expect(e.asking.now).toBeUndefined();
    // A second press of the same button.
    expect(e.asking.answer("ask-1", true)).toEqual({ kind: "gone" });
    expect(e.add).toHaveBeenCalledTimes(1);
  });

  it("#3873: a removal says which of the two it is, what the app shows, and where the bot that asks works", async () => {
    const own = asked(OFFICE);
    const removing = own.wants("ask-remove", "office");
    expect(await own.question()).toMatchObject({
      ...{ what: "remove", from: "Office", name: "Office", kind: "ssh" },
      ...{ ownName: "mini-2", shown: true, asker: true },
    });
    await own.say(true);
    expect(await removing).toEqual(DONE);
    expect(own.remove.mock.calls).toEqual([[OFFICE]]);
    // One that only leaves the list stops no bot.
    const code = asked(STUDIO);
    void code.wants("ask-remove", "Studio");
    const { id: _, askedAt: __, expiresAt: ___, ...facts } = await code.question();
    expect(facts).toEqual({ what: "remove", from: "Studio", name: "Studio", kind: "code" });
  });

  it("#3873: a name that is no computer here, one listed already, or more than one is only not found, with nobody asked", async () => {
    const twins = [
      { ...home("home-3", "Attic · 1A2B", "ssh"), ownName: "Attic" },
      { ...home("home-4", "Attic · 3C4D", "ssh"), ownName: "Attic" },
    ];
    const added = home("home-5", "mini-2", "ssh");
    const thisMac = { ...home("home-6", "Den", "code"), thisMac: true as const };
    for (const [action, found] of [
      ["ask-add", "nothing"],
      ["ask-add", "pi.example"],
      ["ask-add", "mini-2"],
      ["ask-remove", "nothing"],
      ["ask-remove", "home-1"],
      ["ask-remove", "Attic"],
      ["ask-remove", "Attic · 1A2B"],
      ["ask-remove", "Den"],
    ] as const) {
      const e = asked(STUDIO, [STUDIO, ...twins, added, thisMac]);
      const shown = vi.fn();
      e.asking.follow(shown);
      expect(await e.wants(action, found), found).toEqual({ refused: "not-found" });
      expect(shown).not.toHaveBeenCalled();
    }
  });

  it("#3873: an id and a name that don't belong together are not found, and together they ask of that one", async () => {
    for (const [found, computer] of [
      ["Office", "home-2"],
      ["Studio", "home-1"],
      ["Office", "home-9"],
    ] as const) {
      const e = asked();
      const answer = await e.wants("ask-remove", found, computer);
      expect(answer, `${found} ${computer}`).toEqual({ refused: "not-found" });
      expect(e.asking.now).toBeUndefined();
    }
    const e = asked();
    void e.wants("ask-remove", "Studio", "home-2");
    expect(await e.question()).toMatchObject({ what: "remove", name: "Studio", kind: "code" });
  });

  it("#3873: a no changes nothing, and the next one within ten minutes doesn't open by itself", async () => {
    const e = asked();
    const first = e.wants("ask-add", "pi");
    await e.say(false);
    expect(await first).toEqual({ asked: "declined" });
    expect(e.add).not.toHaveBeenCalled();
    e.clock.at += QUIET_AFTER_NO_MS - 1;
    const second = e.wants("ask-add", "pi");
    expect((await e.question()).quiet).toBe(true);
    await e.say(true);
    expect(await second).toEqual(DONE);
    e.clock.at += QUIET_AFTER_NO_MS;
    void e.wants("ask-remove", "Office");
    expect(await e.question()).not.toHaveProperty("quiet");
  });

  it("#3873: one question at a time for every computer, and one request a minute, also when a name wasn't found", async () => {
    const e = asked();
    const other = standClient();
    carryOn(other.client, "elsewhere", e.here, e.limit, e.elsewhere("home-1", "Office"));
    let sent = 0;
    const second = () =>
      other.ask({ requestId: `o${(sent += 1)}`, action: "ask-add", found: "pi" });
    expect(await e.wants("ask-add", "nothing")).toEqual({ refused: "not-found" });
    expect(await second()).toEqual({ refused: "too-soon" });
    // A computer isn't tried again for another engine in that minute either.
    const again = { requestId: "a1", action: "connect-again", computer: "home-1" };
    OFFICE.connected = false;
    expect(await other.ask(again)).toEqual({ refused: "too-soon" });
    OFFICE.connected = true;
    e.clock.at += AGAIN_EVERY_MS;
    const held = Promise.withResolvers<Answer>();
    e.add.mockReturnValueOnce(held.promise);
    const first = e.wants("ask-add", "pi");
    await e.question();
    e.clock.at += AGAIN_EVERY_MS;
    expect(await second()).toEqual({ refused: "asking" });
    // Allowed, it is being made.
    await e.say(true);
    expect(await second()).toEqual({ refused: "busy" });
    held.resolve({ added: { name: "pi", connected: true } });
    expect(await first).toEqual(DONE);
    void second();
    expect(await e.question()).toMatchObject({ from: "Office", name: "pi" });
  });

  it("#3873: a stopped bot's question goes, as does one whose computer's connection goes, and no yes comes after it", async () => {
    for (const end of ["withdraw", "lost", "leave"] as const) {
      const e = asked();
      const answer = e.wants("ask-add", "pi");
      const { id } = await e.question();
      if (end === "withdraw") void e.stand.ask({ requestId: e.last(), action: "withdraw" });
      else e[end]();
      expect(await answer, end).toEqual({ asked: "declined" });
      expect(e.asking.now).toBeUndefined();
      expect(e.asking.answer(id, true)).toEqual({ kind: "gone" });
      expect(e.add).not.toHaveBeenCalled();
      // One that comes soon after it doesn't open by itself either.
      if (end !== "withdraw") continue;
      e.clock.at += MINUTE;
      void e.wants("ask-add", "pi");
      expect((await e.question()).quiet).toBe(true);
    }
  });

  it("#3873: past its ten minutes a yes isn't taken, also while the question still stands", async () => {
    const e = asked();
    const answer = e.wants("ask-add", "pi");
    const { id } = await e.question();
    e.clock.at += ASK_MS;
    expect(e.asking.answer(id, true)).toEqual({ kind: "gone" });
    expect(await answer).toEqual({ asked: "declined" });
    expect(e.add).not.toHaveBeenCalled();
    expect(e.asking.now).toBeUndefined();
    void e.wants("ask-add", "pi");
    expect((await e.question()).quiet).toBe(true);
  });

  it("#3873: once allowed, a Stop doesn't end it, and one that didn't work says only that, here with its name and why", async () => {
    const e = asked();
    const held = Promise.withResolvers<Answer>();
    e.add.mockReturnValueOnce(held.promise);
    const answer = e.wants("ask-add", "pi");
    await e.say(true);
    void e.stand.ask({ requestId: e.last(), action: "withdraw" });
    held.resolve({ outcome: "not-added", name: "pi", step: "reach" });
    expect(await answer).toEqual({ asked: "not-done" });
    expect(e.asking.now).toEqual({
      notDone: { id: "ask-1", what: "add", name: "pi", why: "reach" },
    });
    // The next question takes its place.
    e.clock.at += MINUTE;
    void e.wants("ask-remove", "Office");
    await e.question();
    expect(e.asking.now).not.toHaveProperty("notDone");
  });

  it("#3873: why an allowed change didn't work is kept here, whatever stopped it, and never told", async () => {
    const [NAME, ADD] = [{ name: "pi" }, { id: "ask-1", what: "add", name: "pi" }];
    for (const [answer, why] of [
      [{ outcome: "not-added", ...NAME, step: "install" }, { why: "install" }],
      [{ outcome: "needs-person", ...NAME }, { why: "needs-person" }],
      [
        { outcome: "needs-person", ...NAME, installed: true },
        { why: "needs-person", installed: true },
      ],
      [{ refused: "busy" }, { why: "busy" }],
      [{ refused: "changed" }, { why: "changed" }],
      [null, { why: "app" }],
      [{ outcome: "already", ...NAME }, null],
    ] as [Answer | null, object | null][]) {
      const e = asked();
      e.add.mockImplementationOnce(async () => answer ?? Promise.reject(new Error("x")));
      const told = e.wants("ask-add", "pi");
      await e.say(true);
      expect(await told).toEqual(why === null ? DONE : { asked: "not-done" });
      expect(e.asking.now).toEqual(why === null ? undefined : { notDone: { ...ADD, ...why } });
    }
    const REMOVE = { id: "ask-1", what: "remove", name: "Office", kind: "ssh" };
    for (const [answer, why] of [
      ...(["list", "unknown", "reach", "half", "there"] as const).map(
        (stop) => [{ outcome: "not-removed", name: "Office", stop }, stop] as const,
      ),
      [{ refused: "busy" }, "busy"],
      [null, "unknown"],
      // Off the list already.
      [{ refused: "not-found" }, null],
    ] as (readonly [Answer | null, string | null])[]) {
      const homes = [OFFICE, STUDIO];
      const e = asked(STUDIO, homes);
      e.remove.mockImplementationOnce(async () => answer ?? Promise.reject(new Error("x")));
      const told = e.wants("ask-remove", "Office");
      await e.question();
      if (why === null) homes.shift();
      await e.say(true);
      expect(await told).toEqual(why === null ? DONE : { asked: "not-done" });
      expect(e.asking.now).toEqual(why === null ? undefined : { notDone: { ...REMOVE, why } });
    }
  });

  it("#3873: a computer the person removed meanwhile whose entry stayed in the list isn't said as removed", async () => {
    const gone = { ...OFFICE, connected: false, ended: true as const };
    const homes: BotHome[] = [OFFICE, STUDIO];
    const list = [{ id: "home-1", removal: { state: "save-failed" } } as KeptMachineEntry];
    const { runtime, set } = standRuntime(gone);
    set((now) => ({
      ...now,
      connection: { ...now.connection, machine: { ...now.connection.machine!, list } },
    }));
    const e = asked(STUDIO, homes);
    const page = computersHere(runtime);
    e.here.wayBack = page.wayBack;
    e.here.stoppedAt = page.stoppedAt;
    const told = e.wants("ask-remove", "Office");
    await e.question();
    // Clawtrate is off it, and the list couldn't be written: its page offers only Remove.
    homes[0] = gone;
    await e.say(true);
    expect(await told).toEqual({ asked: "not-done" });
    expect(e.remove).not.toHaveBeenCalled();
    expect(e.asking.now).toEqual({
      notDone: { id: "ask-1", what: "remove", name: "Office", kind: "ssh", why: "list" },
    });
  });

  it("#3873: after ten minutes with no answer the question goes, and the engine is told no", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const e = asked();
    const answer = e.wants("ask-add", "pi");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(ASK_MS - 1);
    expect(e.asking.now?.ask).toBeDefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toEqual({ asked: "declined" });
    expect(e.asking.now).toBeUndefined();
  });

  it("#3873: what it is asked is a name, for a removal with its own id, and nothing else, and this Mac's own engine asks no question this way", async () => {
    const id = "6f1d0c2e-9a7b-4c1d-8e2f-0a1b2c3d4e5f";
    for (const action of ["ask-add", "ask-remove"] as const) {
      const asks = { requestId: id, action, found: "pi" };
      expect(carriedAction(asks)).toEqual({ action, found: "pi" });
      const own = { computer: "home-1" };
      if (action === "ask-remove")
        expect(carriedAction({ ...asks, ...own })).toEqual({ action, found: "pi", ...own });
      const noId = action === "ask-add" ? own : { computer: "home 1" };
      for (const wrong of [{ address: "pi.example" }, noId, { found: "" }])
        expect(carriedAction({ ...asks, ...wrong }), JSON.stringify(wrong)).toBeUndefined();
      const { client, ask } = standClient();
      carryOn(client, "this-mac", standHere([OFFICE]));
      expect(await ask(asks)).toEqual({ refused: "not-allowed" });
    }
  });
});

describe("#3873: which engine asks is known from the client it came on", () => {
  it("#3873: this Mac's engine and a machine's engine over SSH are each carried for, as what they are", async () => {
    const { runtime } = await withBox();
    const boxClient = await until(runtime.client.store, () => {
      const id = runtime.client.state.botHomes?.find((each) => each.kind === "ssh")?.id;
      const client = id === undefined ? undefined : runtime.homeClients().get(id);
      return client?.state.connection.status === "connected" && client;
    });
    const onLocal = vi.spyOn(runtime.local, "carryComputers");
    const onBox = vi.spyOn(boxClient, "carryComputers");
    const asking = computerAsking();
    asking.follow((asks) => runtime.showComputerAsks(asks));
    const stop = carryComputers(runtime, asking);
    onTestFinished(stop);
    // Each engine is told what this app carries for it, so it asks nothing else.
    const every = Object.keys(CARRIED);
    expect(onBox.mock.calls[0]![1]).toEqual(every);
    expect(onLocal.mock.calls[0]![1]).toEqual(every.filter((action) => !action.startsWith("ask-")));
    const ask = (spy: typeof onLocal) =>
      new Promise<unknown>((resolve) =>
        spy.mock.calls[0]![0]({ requestId: "r1", action: "list" } as never, resolve),
      );
    const fromBox = (await ask(onBox)) as Answer & { listed: unknown[] };
    expect(fromBox).not.toHaveProperty("found");
    expect(fromBox.listed).toEqual([expect.objectContaining({ name: "box", kind: "ssh" })]);
    const fromHere = (await ask(onLocal)) as Answer & { found: unknown[] };
    expect(Array.isArray(fromHere.found)).toBe(true);
    // The question stands in the state every window reads, with the asking computer's name here.
    const answered = new Promise<unknown>((resolve) =>
      onBox.mock.calls[0]![0](
        { requestId: "r2", action: "ask-remove", found: "BOX" } as never,
        resolve,
      ),
    );
    const question = await until(
      runtime.client.store,
      () => runtime.client.state.computerAsks?.ask,
    );
    expect(question).toMatchObject({
      ...{ what: "remove", from: "box", name: "box", kind: "ssh", asker: true },
    });
    expect(asking.answer(question.id, false)).toEqual({ kind: "answered" });
    expect(await answered).toEqual({ asked: "declined" });
    expect(runtime.client.state).not.toHaveProperty("computerAsks");
  });
});
