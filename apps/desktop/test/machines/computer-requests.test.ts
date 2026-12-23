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
import {
  AGAIN_EVERY_MS,
  againLimit,
  carriedAction,
  carryComputers,
  carryOn,
  computersHere,
  type Answer,
  type ComputersHere,
} from "../../src/host/computer-requests.ts";
import {
  sealedMachineStore,
  withMachines,
  type MachinesRuntime,
  type MachineTries,
} from "../../src/host/machines.ts";
import { sealedComputerStore, withOtherComputer } from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { agents, boxTransport, engineBox, PKG, seedBox, until } from "./engine-box.ts";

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
const standHere = (homes: BotHome[], again?: ComputersHere["connectAgain"]): ComputersHere => ({
  shown: () => homes,
  found: async () => [
    { name: "pi", names: ["pi", "pi.example"] },
    { name: "mini-2", names: ["mini-2"] },
  ],
  wayBack: () => "retry",
  connectAgain: again ?? (async ({ name }) => ({ outcome: "connected", name })),
  rename: async () => ({ refused: "not-allowed" }),
});

describe("#3873: the requests the Mac app carries out", () => {
  it("#3873: only the actions of the app's own table, each with exactly its fields", () => {
    const id = "6f1d0c2e-9a7b-4c1d-8e2f-0a1b2c3d4e5f";
    expect(carriedAction({ requestId: id, action: "list" })).toEqual({ action: "list" });
    expect(carriedAction({ requestId: id, action: "connect-again", computer: "home-1" })).toEqual({
      action: "connect-again",
      computer: "home-1",
    });
    for (const refused of [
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
    expect(await stand.ask({ requestId: "r1", action: "remove", computer: "home-1" })).toEqual({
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

  it("#3873: one request at a time for each engine, and each one carried out at most once", async () => {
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

/** The app with a box added over a made-up SSH transport, each with its own engine. */
async function withBox() {
  // This Mac's engine, as the app runs it.
  const local = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("mac-"), "home"), agents: agents(), env: {} },
  });
  onTestFinished(() => local.stop());
  const box = await engineBox();
  await seedBox(box.owner, "Ada");
  const fake = boxTransport(box);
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
  });
  onTestFinished(() => runtime.close());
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
    const stop = carryComputers(runtime);
    onTestFinished(stop);
    // Each engine is told what this app carries, so it asks nothing else.
    for (const spy of [onLocal, onBox])
      expect(spy.mock.calls[0]![1]).toEqual(["list", "connect-again", "rename"]);
    const ask = (spy: typeof onLocal) =>
      new Promise<unknown>((resolve) =>
        spy.mock.calls[0]![0]({ requestId: "r1", action: "list" } as never, resolve),
      );
    const fromBox = (await ask(onBox)) as Answer & { listed: unknown[] };
    expect(fromBox).not.toHaveProperty("found");
    expect(fromBox.listed).toEqual([expect.objectContaining({ name: "box", kind: "ssh" })]);
    const fromHere = (await ask(onLocal)) as Answer & { found: unknown[] };
    expect(Array.isArray(fromHere.found)).toBe(true);
  });
});
