// A machine reached over SSH, over a made-up transport in front of a real engine in this process,
// next to this Mac's engine as the app runs it.
import { ScriptedAgent } from "@clawtrate/agents";
import {
  botMainConversation,
  GIVE_UP_MS,
  initialState,
  RESTART_WAIT_MS,
  shownKeyOf,
  type ClawtrateState,
  type DesktopUpdateSnapshot,
  type MachineRun,
} from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import type { EngineSocket } from "@clawtrate/engine-client";
import { engineCard } from "../../../../packages/ui/src/engine-update.ts";
import { engineBehind } from "../../../../packages/ui/src/update-reading.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import { throughSocket } from "../../src/host/machine-socket.ts";
import {
  lasting,
  ownJoins,
  sealedMachineStore,
  withCarried,
  withMachines,
  type MachineStore,
} from "../../src/host/machines.ts";
import { withOtherComputer, sealedComputerStore } from "../../src/host/other-computer.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { runsBeside, type RunsHere } from "../../src/host/same-computer.ts";
import { answerMachineCommand } from "../../src/main/machine-commands.ts";
import { LOOK_AGAIN_MS, STAYS_MS } from "../../src/host/update-over-ssh.ts";
import { pairedDevicesHost } from "../../src/host/paired-devices.ts";
import { answerOtherComputerCommand } from "../../src/main/other-computer-commands.ts";
import {
  botsAtWork,
  chatsReadNow,
  createEngineClient,
  createEngineSession,
  createStartRecovery,
  engineLink,
  parseEngineLink,
  START_ELSEWHERE,
  type PairedDevice,
} from "@clawtrate/engine-client";
import {
  agents,
  answering,
  closesAfter,
  boxTransport,
  byAccount,
  chat,
  doorCode,
  engineBox,
  hadDevice,
  hostKey,
  heldWaits,
  PHONE_CODE,
  PHONE_HOST,
  PKG,
  seedBox,
  showingNoKey,
  stampOf,
  tellsOfWait,
  until,
  type Say,
} from "./engine-box.ts";

/** A stand-in for the system's secure storage: what it seals isn't the text. */
const fakeBox = (): SecretBox => ({
  available: async () => true,
  encrypt: async (text) => Buffer.from(text, "utf8").map((byte) => byte ^ 0x5a),
  decrypt: async (data) =>
    Buffer.from(Buffer.from(data).map((byte) => byte ^ 0x5a)).toString("utf8"),
});

/** Machine commands open no page in these tests. */
const noOpen = async () => {};

const botNames = (state: ClawtrateState) => state.bots.map((bot) => bot.name).sort();

/** This Mac's engine, as the app runs it, with one bot. */
async function thisMac() {
  const runtime = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("mac-"), "home"), agents: agents(), env: {} },
  });
  onTestFinished(() => runtime.stop());
  const session = runtime.session({});
  await session.apply({
    type: "createBot",
    name: "Mia",
    avatar: null,
    account: null,
    provider: "codex",
    model: "",
    effort: null,
    job: "Keeps this Mac tidy.",
    stamp: stampOf(runtime.client.state),
  });
  await until(runtime.client.store, (state) => state.bots.length === 1);
  session.dispose();
  return runtime;
}

/** How often the machine is tried quietly once the host gave up on it, here. */
const QUIET_MS = 400;

/** The app's runtime: this Mac's, the other computer's over it, and the machine's over both. */
async function app(
  local: Awaited<ReturnType<typeof thisMac>>,
  transport: ReturnType<typeof boxTransport>["transport"],
  store: MachineStore,
  retryFirstMs = 60_000,
  open?: (socketPath: string, url: string) => EngineSocket,
  restartRetryMs?: number,
  joinWaitMs?: number,
  /** Where it runs; by default this computer has no engine's folder of its own. */
  runsHere: RunsHere = runsBeside({ home: join(tempDir("beside-"), "none") }),
  giveUpMs?: number,
  /** Its engine shows its key, which the app then keeps. */
  keyed = false,
) {
  const computers = await withOtherComputer({
    local,
    store: sealedComputerStore(join(tempDir("other-"), "other"), fakeBox()),
    open: (url) => new WebSocket(url) as unknown as EngineSocket,
    deviceName: "Studio Mac",
  });
  const runtime = await withMachines({
    computers,
    transport,
    store,
    runsHere,
    pkg: PKG,
    deviceName: "Studio Mac",
    revokeWaitMs: 2_000,
    retryFirstMs,
    quietRetryMs: QUIET_MS,
    open: keyed ? throughSocket : showingNoKey(open),
    ...(restartRetryMs === undefined ? {} : { restartRetryMs }),
    ...(joinWaitMs === undefined ? {} : { joinWaitMs }),
    ...(giveUpMs === undefined ? {} : { giveUpMs }),
  });
  onTestFinished(() => runtime.close());
  return runtime;
}

/**
 * The machine's sockets, as each is when it opens: every frame after the welcome but a refusal held
 * until `list()` settles (a late bot list), its close until `close()` does, and its welcome answered as
 * another version would while `refuse()`, or saying that it is on `version()`.
 */
type Holds = {
  list?: () => Promise<void>;
  close?: () => Promise<void>;
  refuse?: () => boolean;
  version?: () => string;
};
const heldSockets =
  ({ list, close, refuse, version }: Holds) =>
  (socketPath: string, url: string): EngineSocket => {
    const inner = throughSocket(socketPath, url);
    const held = list?.() ?? Promise.resolve();
    const closed = close?.();
    let later = Promise.resolve();
    const outer: EngineSocket = {
      get readyState() {
        return inner.readyState;
      },
      send: (data) => inner.send(data),
      close: (code) => inner.close(code),
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    inner.onopen = ((event: never) => outer.onopen?.(event)) as never;
    inner.onclose = ((event: never) =>
      closed ? void closed.then(() => outer.onclose?.(event)) : outer.onclose?.(event)) as never;
    inner.onerror = ((event: never) => outer.onerror?.(event)) as never;
    inner.onmessage = ((event: { data: unknown }) => {
      const kind = (JSON.parse(String(event.data)) as { t?: string }).t;
      const welcome = kind === "welcome";
      if (welcome && refuse?.())
        return outer.onmessage?.({
          data: JSON.stringify({ t: "refused", reason: "protocol" }),
        } as never);
      if (welcome && version)
        return outer.onmessage?.({
          data: JSON.stringify({ ...JSON.parse(String(event.data)), version: version() }),
        } as never);
      if (welcome || kind === "refused") return outer.onmessage?.(event as never);
      later = later.then(() => held).then(() => outer.onmessage?.(event as never));
    }) as never;
    return outer;
  };
const lateList = (list: () => Promise<void>) => heldSockets({ list });

/** A store whose saves wait for `gate` while it is set, and the next one fails while `fail` is. */
function gatedStore() {
  const inner = sealedMachineStore(join(tempDir("kept-"), "machine"), fakeBox());
  const gated = {
    gate: null as Promise<void> | null,
    saving: Promise.withResolvers<void>(),
    fail: false,
    store: {
      load: () => inner.load(),
      async save(kept) {
        if (gated.fail) {
          gated.fail = false;
          throw new Error("The disk is full.");
        }
        if (gated.gate) {
          gated.saving.resolve();
          await gated.gate;
        }
        return inner.save(kept);
      },
    } as MachineStore,
  };
  return gated;
}

/** This Mac, a box with Ada, and the app with `store` and `open`, in use on the box. */
async function onBoxWith(store: MachineStore, open: Holds, runs?: Parameters<typeof engineBox>[1]) {
  const local = await thisMac();
  const box = await engineBox({}, runs);
  await seedBox(box.owner);
  const fake = boxTransport(box, {});
  const runtime = await app(local, fake.transport, store, 20, heldSockets(open));
  runtime.add("box");
  expect((await ended(runtime)).status).toBe("done");
  await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
  return { local, box, fake, runtime };
}

const runOf = (state: ClawtrateState) => state.connection.machine?.run ?? null;
const ended = (runtime: Awaited<ReturnType<typeof app>>) =>
  until(runtime.client.store, (state) => {
    const run = runOf(state);
    return run !== null && run.status !== "running" && run;
  });
const onMachine = (runtime: Awaited<ReturnType<typeof app>>) =>
  until(
    runtime.client.store,
    (state) =>
      state.connection.status === "connected" &&
      state.connection.machine?.kept?.current === true &&
      state,
  );

/** A machine to add, with a bot of its own, and the app beside it. */
async function added(
  say: Say = {},
  retryFirstMs?: number,
  boxed?: Parameters<typeof engineBox>[0],
  open?: Parameters<typeof app>[4],
  joinWaitMs?: number,
  runsHere?: (boxHome: string) => RunsHere,
) {
  const local = await thisMac();
  const box = await engineBox(boxed);
  await seedBox(box.owner);
  const fake = boxTransport(box, say);
  const path = join(tempDir("kept-"), "machine");
  const runtime = await app(
    local,
    fake.transport,
    sealedMachineStore(path, fakeBox()),
    retryFirstMs,
    open,
    undefined,
    joinWaitMs,
    runsHere?.(box.home),
  );
  return { local, box, fake, path, runtime };
}

/** The same, added through every step and in use. */
async function inUse(
  say: Say = {},
  retryFirstMs?: number,
  boxed?: Parameters<typeof engineBox>[0],
  open?: Parameters<typeof app>[4],
  runsHere?: Parameters<typeof added>[5],
) {
  const made = await added(say, retryFirstMs, boxed, open, undefined, runsHere);
  made.runtime.add("box");
  expect((await ended(made.runtime)).status).toBe("done");
  await onMachine(made.runtime);
  return made;
}

const keptOf = (runtime: Awaited<ReturnType<typeof app>>) =>
  runtime.client.state.connection.machine?.kept ?? null;
/** Each try to connect, by its first SSH call, the engine's status there. */
const triesOf = (fake: ReturnType<typeof boxTransport>) =>
  fake.calls.filter((call) => call === "status").length;
const forwardsOf = (fake: ReturnType<typeof boxTransport>) =>
  fake.calls.filter((call) => call === "forward").length;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The package's answer for a removal that worked, as the fake machine gives it. */
const REMOVED = { state: "removed", lingering: null, lingerOffCommand: null };

/** The join's own wait, which only these tests end. */
const JOIN_WAIT = 20_001;
/** An engine whose devices with a code from its control socket wait for a yes, after its first. */
const WAITING = {
  waitForYes: "always",
  administratorCommand: "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine",
  control: { platform: process.platform },
} as const;
const count = (calls: string[], call: string) => calls.filter((each) => each === call).length;

describe("a machine whose engine has this app wait for a yes", () => {
  /** An Add that waits there, past the join's own wait, with a device there that may answer. */
  async function waiting({ leaving, by }: { leaving?: () => Promise<void>; by?: string } = {}) {
    // What is let go of there would wait the second: it isn't needed.
    const wait = heldWaits(JOIN_WAIT, 2_000);
    const { told, open } = tellsOfWait(
      leaving ? closesAfter(throughSocket, leaving) : throughSocket,
    );
    const made = await added({ pair: "door" }, undefined, WAITING, open, JOIN_WAIT);
    const tablet = await answering(made.box.owner, made.box.engine.port);
    made.runtime.add("box", by);
    await told;
    wait.pass(JOIN_WAIT);
    return { ...made, tablet };
  }

  it("#4124: an Add goes on past the join's own wait, no other starts meanwhile, and a yes there lists it without going to it", async () => {
    const { fake, runtime, tablet } = await waiting();
    expect(runOf(runtime.client.state)).toMatchObject({ step: "connect", status: "running" });
    expect(runtime.client.state.connection.machine?.setup).toEqual({
      join: {
        expiresAt: expect.any(Number),
        command: "sudo ~/.local/bin/clawtrate-engine pair --home ~/.clawtrate-engine",
        way: "here",
      },
    });
    expect(runtime.add("attic")).toEqual({ state: "busy" });
    expect(await runtime.connect(engineLink("127.0.0.1:1", PHONE_CODE))).toMatchObject({
      kind: "failed",
      reason: "A computer is being added or removed. Try again when that's done.",
    });
    expect(count(fake.calls, "close")).toBe(0);
    await tablet.says(true);
    expect(await ended(runtime)).toMatchObject({ status: "done", opened: false });
    await until(runtime.client.store, ({ botHomes }) => botHomes?.some((home) => home.connected));
    expect(runtime.client.state.connection.machine?.kept?.current).not.toBe(true);
    // One code and one forward for all of it.
    expect(fake.codes).toHaveLength(1);
    expect(count(fake.calls, "forward")).toBe(1);
  });

  it.each(["a no", "a forward that drops"] as const)(
    "#4124: %s while an Add waits stops it and says so, and its forward closes",
    async (end) => {
      const { box, fake, runtime, tablet } = await waiting();
      if (end === "a no") await tablet.says(false);
      else await fake.drop();
      const run = await ended(runtime);
      expect(run.status).toBe("stopped");
      expect(run.results.connect).toEqual({
        state: end === "a no" ? "join-declined" : "join-closed",
      });
      expect(runtime.client.state.connection.machine?.setup).toBeUndefined();
      await vi.waitFor(() => expect(count(fake.calls, "close")).toBe(1));
      await until(box.owner.store, (state) => state.joining?.requests.length === 0);
      expect((await box.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
      expect(fake.codes).toHaveLength(1);
    },
  );

  it("#4124: with nobody there to say yes an Add stops and says so, and Try again waits once the account is an administrator's", async () => {
    const { administrator, start } = byAccount();
    const { box, fake, runtime } = await added({ pair: "door" }, undefined, start);
    await hadDevice(box.owner, box.engine.port);
    runtime.add("box");
    const run = await ended(runtime);
    expect(run.status).toBe("stopped");
    expect(run.results.connect).toEqual({ state: "join-nobody" });
    await vi.waitFor(() => expect(count(fake.calls, "close")).toBe(1));
    administrator.now = true;
    expect(runtime.add("box")).toEqual({ state: "started" });
    await vi.waitFor(() =>
      expect(runtime.client.state.connection.machine?.setup?.join).toMatchObject({
        command: start.administratorCommand,
      }),
    );
    runtime.setup.cancel();
  });

  it("#4124: Cancel while an Add waits ends the wait there at once, and the next add starts", async () => {
    const { box, fake, runtime } = await waiting();
    await answerOtherComputerCommand({ type: "otherComputerCancel" }, runtime, () => true);
    const run = await ended(runtime);
    expect(run.results.connect).toEqual({ state: "join-cancelled" });
    await until(box.owner.store, (state) => state.joining?.requests.length === 0);
    await vi.waitFor(() => expect(count(fake.calls, "close")).toBe(1));
    expect(runtime.add("box")).toEqual({ state: "started" });
    await until(box.owner.store, (state) => state.joining?.requests.length === 1);
  });

  it("#4124: an Add's wait ends as Cancel ends it once the page that pressed Add is gone", async () => {
    const { box, runtime } = await waiting({ by: "window-one" });
    runtime.setup.leave();
    const run = await ended(runtime);
    expect(run.results.connect).toEqual({ state: "join-cancelled" });
    await until(box.owner.store, (state) => state.joining?.requests.length === 0);
  });

  it.each(["Cancel", "a quit"])(
    "#4124: a yes that crosses %s of an Add's wait leaves no device there",
    async (by) => {
      let says = async () => {};
      const crossed = vi.fn(() => says());
      const { box, fake, runtime, tablet } = await waiting({ leaving: crossed });
      says = () => tablet.says(true);
      if (by === "Cancel") runtime.setup.cancel();
      // What a quit waits for.
      await runtime.close();
      // The yes was given before that wait was over, not after.
      expect(crossed.mock.settledResults).toMatchObject([{ type: "fulfilled" }]);
      expect((await box.devices()).map(({ name }) => name)).toEqual(["Tablet"]);
      expect(count(fake.calls, "close")).toBe(1);
    },
  );

  it("#4124: Cancel, and a quit, end the wait there at once and close its forward", async () => {
    const { box, fake, runtime } = await inUse({}, undefined, WAITING);
    // What is let go of there, and a quit, would wait these long: neither is needed.
    heldWaits(2_000, 2_500);
    const [device] = await box.devices();
    await box.owner.call("device.revoke", { deviceId: device!.id });
    await until(runtime.client.store, (state) => state.connection.machine?.kept?.revoked === true);
    fake.say.pair = "door";
    const again = async () => {
      expect(runtime.connectAgain()).toEqual({ state: "started" });
      await until(box.owner.store, (state) => state.joining?.requests.length === 1);
    };
    const gone = async (forwards: number) => {
      await until(box.owner.store, (state) => state.joining?.requests.length === 0);
      await vi.waitFor(() => expect(count(fake.calls, "close")).toBe(forwards));
      expect(await box.devices()).toEqual([]);
    };
    await again();
    expect(runtime.cancelConnectAgain()).toEqual({ state: "stopped" });
    expect((await ended(runtime)).status).toBe("stopped");
    // The one the machine had before stays until it is connected again, or a quit.
    await gone(1);
    await again();
    await runtime.close();
    await gone(3);
  });
});

describe("a machine reached over SSH", () => {
  describe("where the app says it runs", () => {
    /** Every frame the app sent on each socket through a forward. */
    function recorder() {
      const sockets: Record<string, unknown>[][] = [];
      const open = (socketPath: string, url: string): EngineSocket => {
        const socket = throughSocket(socketPath, url);
        const sent: Record<string, unknown>[] = [];
        sockets.push(sent);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          sent.push(JSON.parse(data) as Record<string, unknown>);
          send(data);
        };
        return socket;
      };
      const said = (key: "pair" | "credential") =>
        sockets
          .filter(([hello]) => hello !== undefined && key in hello)
          .map((sent) => sent.filter((frame) => frame.kind === "device.here"));
      return { sockets, open, said };
    }

    it.each([
      ["another computer", undefined, false],
      ["this computer, by its own name", (home: string) => runsBeside({ home }), true],
    ])(
      "#4124: at %s: said after the welcome of its pairing and of each later connection, in no hello",
      async (_, runsHere, here) => {
        const { sockets, open, said } = recorder();
        const control = { control: { platform: process.platform } };
        const { fake } = await inUse({}, 20, control, open, runsHere);
        await vi.waitFor(() =>
          expect(said("pair")).toEqual([[expect.objectContaining({ payload: { here } })]]),
        );
        await fake.drop();
        await vi.waitFor(
          () => expect(said("credential").flat()).toMatchObject([{ payload: { here } }]),
          { timeout: 10_000 },
        );
        const hellos = sockets.flatMap(([hello]) => (hello === undefined ? [] : [hello]));
        for (const hello of hellos)
          expect(Object.keys(hello)).toEqual(
            "pair" in hello ? ["t", "protocol", "pair", "waits"] : ["t", "protocol", "credential"],
          );
      },
    );

    it("#4124: nothing, while this computer's folder doesn't say which engine it has", async () => {
      const { open, said } = recorder();
      const home = join(tempDir("beside-"), "h");
      mkdirSync(home, { mode: 0o700 });
      const looks: ReturnType<RunsHere>[] = [];
      await inUse({}, undefined, {}, open, () => (...asked) => {
        const told = runsBeside({ home })(...asked);
        looks.push(told);
        return told;
      });
      expect(await Promise.all(looks)).toEqual([undefined]);
      await new Promise(setImmediate);
      expect(said("pair")).toEqual([[]]);
    });
  });

  it("#4124: answers by itself only its own codes' requests, once, while it may say yes", () => {
    const request = (id: string, codeId: string) => ({
      id,
      codeId,
      name: "iPhone",
      askedAt: 1,
      expiresAt: 2,
    });
    const asked = new Set(["mine"]);
    const joining = { letIn: true, requests: [request("r1", "mine"), request("r2", "other")] };
    expect(ownJoins(joining, asked, new Set())).toEqual([request("r1", "mine")]);
    // A second one with the same name and another code, and one already answered, get none.
    expect(ownJoins(joining, asked, new Set(["mine"]))).toEqual([]);
    expect(ownJoins({ ...joining, letIn: false }, asked, new Set())).toEqual([]);
    expect(ownJoins(undefined, asked, new Set())).toEqual([]);
  });

  it("is added step by step, pairs once, and then the app lists only that engine's bots", async () => {
    const { box, fake, runtime } = await added();
    expect(botNames(runtime.client.state)).toEqual(["Mia"]);
    const steps: string[] = [];
    runtime.client.store.subscribe(() => {
      const step = runOf(runtime.client.state)?.step;
      if (step !== undefined && steps.at(-1) !== step) steps.push(step);
    });

    runtime.add("box");
    const run = await ended(runtime);
    expect(run.status).toBe("done");
    expect(steps).toEqual(["connected", "installing", "keep-running", "connect"]);
    expect(fake.calls).toEqual([
      "true",
      "look",
      "install",
      "service",
      "tunnel-on",
      "status",
      "forward",
      "pair",
    ]);
    // Each call's result as the package gave it.
    expect(run.results.reach).toEqual({
      state: "reached",
      user: "sam",
      hostName: "box.example",
      port: 22,
    });
    expect(run.results.install).toEqual({ state: "installed", version: "1.4.0" });
    expect(run.results.keepRunning).toEqual({
      state: "running",
      lingering: "on",
      lingerCommand: null,
      phone: null,
    });
    expect((await box.devices()).map((device) => device.name)).toEqual(["Studio Mac"]);

    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
    const { connection } = await onMachine(runtime);
    expect(connection.engine).toBe(true);
    expect(connection.computer).toBe("box");
    expect(connection.otherComputer).toMatchObject({ name: "box", current: true });
    expect(connection.machine?.kept).toEqual({
      name: "box",
      current: true,
      revoked: false,
      removal: null,
    });
  });

  it("never puts the pairing code in the store, the log or any state a window sees", async () => {
    const said: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, method).mockImplementation((...args) => void said.push(args.join(" ")));
    const local = await thisMac();
    const box = await engineBox();
    const fake = boxTransport(box);
    const path = join(tempDir("kept-"), "machine");
    const runtime = await app(local, fake.transport, sealedMachineStore(path, fakeBox()));
    const states: string[] = [];
    runtime.client.store.subscribe(() => states.push(JSON.stringify(runtime.client.state)));

    runtime.add("box");
    expect((await ended(runtime)).status).toBe("done");
    // Connect again makes a code of its own, which this device, already let in, never uses.
    runtime.connectAgain();
    expect(runOf(runtime.client.state)).toMatchObject({ step: "connect", status: "running" });
    expect((await ended(runtime)).status).toBe("done");
    expect(fake.codes).toHaveLength(2);
    const sealed = readFileSync(path);
    const opened = await fakeBox().decrypt(sealed);
    expect(Object.keys(JSON.parse(opened) as object).sort()).toEqual([
      "current",
      "device",
      "engineId",
      "id",
      "name",
    ]);
    for (const code of fake.codes) {
      for (const text of [...states, JSON.stringify(runtime.client.state), opened, ...said])
        expect(text).not.toContain(code);
      expect(sealed.toString("latin1")).not.toContain(code);
    }
  });

  it.each<[string, Say, keyof MachineRun["results"], string, object]>([
    [
      "a computer on the way that isn't known",
      { proof: { code: 255, stderr: "Host key verification failed.\n" }, jump: true, known: false },
      "reach",
      "connected",
      { state: "host-unknown", why: "jump", via: "gate" },
    ],
    [
      "a refused sign-in",
      { proof: { code: 255, stderr: "Permission denied.\n" } },
      "reach",
      "connected",
      { state: "sign-in-failed" },
    ],
    [
      "a key-only refusal without a verified public key",
      { proof: { code: 255, stderr: "Permission denied (publickey).\n" } },
      "reach",
      "connected",
      { state: "sign-in-failed", why: "keys-only", identity: "unavailable" },
    ],
    [
      "a machine it can't reach",
      {
        proof: {
          code: 255,
          stderr: "ssh: connect to host box.example port 22: Connection refused\n",
        },
      },
      "reach",
      "connected",
      { state: "unreachable" },
    ],
    ["a root user", { user: "root" }, "reach", "connected", { state: "root" }],
    ["no download", { install: "no-download" }, "install", "installing", { state: "no-download" }],
  ])("stops at %s, with the package's own words", async (_case, say, call, step, result) => {
    const { runtime } = await added(say);
    runtime.add("box");
    const run = await ended(runtime);
    expect(run).toMatchObject({ name: "box", step, status: "stopped" });
    expect(run.results[call]).toEqual(result);
    // The bridge shows nothing but the package's words: no `ssh` text came through.
    expect(JSON.stringify(runtime.client.state.connection.machine)).not.toMatch(
      /Permission|refused|verification/,
    );
  });

  it.each([
    ["a newer one that runs", { version: "1.5.0", running: true }, false],
    ["a newer one that is stopped", { version: "1.5.0", running: false }, false],
    ["an older one that runs", { version: "1.3.0", running: true }, false],
    ["an older one that doesn't say whether it runs", { version: "1.3.0" }, false],
    ["an older one that is stopped", { version: "1.3.0", running: false }, true],
  ])(
    "#9544: an Add to a computer that has Clawtrate installs over nothing but an older version that is stopped: %s",
    async (_case, there, installs) => {
      const { fake, runtime } = await added({ there });
      runtime.add("box");
      const run = await ended(runtime);
      expect(run.status).toBe("done");
      expect(fake.calls.includes("install")).toBe(installs);
      expect(run.results.install).toEqual({
        state: "installed",
        version: installs ? "1.4.0" : there.version,
      });
    },
  );

  it("#9544: an older version that an Add left running is offered its update at once, by the app that added it", async () => {
    const version = "1.3.0";
    const open = heldSockets({ version: () => version });
    const { fake, runtime } = await added(
      { there: { version, running: true } },
      20,
      undefined,
      open,
    );
    runtime.add("box");
    expect((await ended(runtime)).status).toBe("done");
    expect(fake.calls).not.toContain("install");
    const state = await onMachine(runtime);
    const snapshot = {
      runningVersion: "1.4.0",
      state: { kind: "idle" },
    } as unknown as DesktopUpdateSnapshot;
    const behind = engineBehind(state.connection, snapshot, { kind: "desktop", version: "1.4.0" });
    expect(behind).toEqual({ computer: "box", version, app: "1.4.0" });
    expect(engineCard(behind, state)?.title).toBe(
      "Clawtrate 1.3.0 on box is older than this app (1.4.0)",
    );
  });

  it("goes through on a Linux machine that stops at sign-out, with the one line to run there", async () => {
    const { runtime } = await added({
      service: { installed: true, running: true, lingering: "off" },
    });
    runtime.add("box");
    const run = await ended(runtime);
    expect(run.status).toBe("done");
    expect(run.results.keepRunning).toEqual({
      state: "running",
      lingering: "off",
      lingerCommand: "sudo loginctl enable-linger sam",
      phone: null,
    });
  });

  it("goes on to connect after a Mac with nobody signed in, and stops there when the engine isn't running", async () => {
    const { runtime } = await added({ service: { refused: "no-session" }, stopped: true });
    runtime.add("box");
    const run = await ended(runtime);
    expect(run).toMatchObject({ step: "connect", status: "stopped" });
    expect(run.results.keepRunning).toEqual({ state: "no-session" });
    expect(run.results.connect).toEqual({ state: "not-running" });
  });

  it("reconnects by itself when the forward drops, showing the machine not reached meanwhile", async () => {
    const { box, fake, runtime } = await inUse({}, 20);
    await fake.drop();
    // The forward is closed, and the app keeps its frame: the machine, not reached.
    await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
    expect(fake.calls).toContain("close");
    expect(runtime.client.state.connection.otherComputer).toMatchObject({
      name: "box",
      current: true,
    });
    // No press: it connects again over SSH, with this device's session.
    await onMachine(runtime);
    expect(forwardsOf(fake)).toBe(2);
    expect(await box.devices()).toHaveLength(1);
    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
  });

  it("#4268: after the forward drops, a reply in a task a window only previews is still left unread, and one in the chat it shows is read", async () => {
    const { fake, runtime } = await inUse({}, 20);
    // Connected comes first, the machine's bots after it.
    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
    const window = runtime.session({});
    onTestFinished(() => window.dispose());
    const ada = runtime.client.state.bots[0]!.id;
    const chat = botMainConversation(ada, runtime.client.state.tasksByBot[ada] ?? []).key;
    const { key: task } = await window.apply({ type: "newTask", botId: ada, label: "Seed order" });
    await window.apply({ type: "closeSession", key: task });
    await window.apply({ type: "openSession", key: chat });
    // Search's preview of the other task, left open.
    await window.apply({ type: "openSession", key: task, preview: true });

    await fake.drop();
    await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
    await onMachine(runtime);
    for (const key of [chat, task])
      await window.apply({ type: "sendMessage", key, text: "Hi", mode: "auto", attachmentIds: [] });
    const done = await until(runtime.client.store, (state) => {
      const tasks = state.tasksByBot[ada] ?? [];
      const each = [chat, task].map((key) => tasks.find((row) => row.key === key));
      return each.every((row) => row?.status === "done") && each;
    });
    expect(done.map((row) => row?.unread)).toEqual([false, true]);
  });

  it("#6091: the machine's engine hears which of its chats somebody is at, and when nobody is", async () => {
    const said: unknown[] = [];
    const { runtime } = await inUse({}, 20, undefined, (socketPath, url) => {
      const socket = throughSocket(socketPath, url);
      const send = socket.send.bind(socket);
      socket.send = (data) => {
        const frame = JSON.parse(String(data));
        if (frame.kind === "task.present") said.push(frame.payload.taskId);
        send(data);
      };
      return socket;
    });
    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
    const window = runtime.session({});
    onTestFinished(() => window.dispose());
    const ada = runtime.client.state.bots[0]!.id;
    const { key } = await window.apply({ type: "newTask", botId: ada, label: "Seed order" });
    await window.apply({ type: "openSession", key });
    window.present!(key);
    window.present!(null);
    expect(said).toEqual([key, null]);
  });

  it("#4730: tells the machine's engine it reads the mark on a bot's notes, as it pairs and once it is kept", async () => {
    /** What each socket to the machine said, in the order dialled: how it was let in, and of the mark. */
    const said: { pairs?: boolean; progress?: unknown }[] = [];
    const { fake, runtime } = await inUse({}, 20, undefined, (socketPath, url) => {
      const socket = throughSocket(socketPath, url);
      const send = socket.send.bind(socket);
      const mine: (typeof said)[number] = {};
      said.push(mine);
      socket.send = (data) => {
        const frame = JSON.parse(String(data));
        if (frame.t === "hello") mine.pairs = frame.pair !== undefined;
        if (frame.kind === "connection.understands" && "progress" in frame.payload)
          mine.progress = frame.payload.progress;
        send(data);
      };
      return socket;
    });
    expect(said).toEqual([{ pairs: true, progress: true }]);
    await fake.drop();
    await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
    await onMachine(runtime);
    expect(said.at(-1)).toEqual({ pairs: false, progress: true });
  });

  it.each([
    ["its forward drops", "words"],
    ["its forward drops", "answer"],
    ["its forward drops and the next tries fail", "words"],
    ["its engine moves to another port", "words"],
    ["its engine moves to another port", "answer"],
  ] as const)(
    "#2195: a message sent just as %s gets there once, with its %s lost",
    async (when, lost) => {
      let socket!: EngineSocket;
      const { box, fake, runtime } = await inUse({}, 20, undefined, (socketPath, url) => {
        const opened = throughSocket(socketPath, url);
        if (url.endsWith("/ws")) socket = opened;
        return opened;
      });
      const { send, received } = await chat(runtime, box.owner);
      if (lost === "words") socket.send = () => {};
      else socket.onmessage = () => {};
      const sent = send("Water the roses");
      if (lost === "answer") await received("Water the roses");
      // The way there opens again, and nothing answers in it.
      if (when !== "its forward drops") fake.say.leadsTo = 1;
      await fake.drop();
      await until(runtime.client.store, (state) => state.connection.status !== "connected");
      if (when !== "its forward drops") {
        const { port } = box.engine;
        await vi.waitFor(() => expect(forwardsOf(fake)).toBeGreaterThan(3));
        if (when === "its engine moves to another port") {
          await box.restart(undefined, true);
          expect(box.engine.port).not.toBe(port);
        }
        delete fake.say.leadsTo;
      }
      await onMachine(runtime);
      await sent;
      expect(await received("Water the roses")).toBe(1);
    },
  );

  it("reconnects at once on Try now, not waiting for its next try", async () => {
    const { fake, runtime } = await inUse({}, 60_000);
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    await fake.drop();
    await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
    await pause(100);
    expect(forwardsOf(fake)).toBe(1);
    await session.apply({ type: "retry" });
    await onMachine(runtime);
    expect(forwardsOf(fake)).toBe(2);
  });

  describe("F-716: Tailscale SSH's check", () => {
    const PAGE = "https://login.tailscale.com/a/0example1";

    /** The machine in use, dropped, and its next try held by Tailscale for a check with `page`. */
    async function heldForCheck(page = PAGE) {
      const made = await inUse({}, 60_000);
      const session = made.runtime.session({});
      onTestFinished(() => session.dispose());
      const answered = Promise.withResolvers<"approved" | "expired">();
      made.fake.say.check = { link: page, answered: answered.promise };
      await made.fake.drop();
      await until(made.runtime.client.store, (state) => state.connection.status === "reconnecting");
      await session.apply({ type: "retry" });
      await until(
        made.runtime.client.store,
        (state) => state.connection.machine?.check?.state === "waiting",
      );
      return { ...made, session, answered };
    }
    const checkOf = (runtime: Awaited<ReturnType<typeof app>>) =>
      runtime.client.state.connection.machine?.check?.state;
    const statusCalls = (fake: ReturnType<typeof boxTransport>) =>
      fake.calls.filter((call) => call === "status").length;

    it("waits on the check, opens its page only on Verify, and the same try goes on once approved", async () => {
      const { fake, runtime, answered } = await heldForCheck();
      // The windows hear that a check waits, and nothing of its page.
      expect(JSON.stringify(runtime.client.state)).not.toContain("tailscale.com");
      expect(runtime.client.state.connection.status).not.toBe("connected");
      expect(runtime.checkLink()).toBe(PAGE);
      const opened: string[] = [];
      const check = runtime.client.state.connection.machine!.check!;
      await answerMachineCommand(
        { type: "machineVerify", homeId: check.id!, key: check.key },
        runtime,
        () => true,
        async (page) => {
          opened.push(page);
        },
      );
      expect(opened).toEqual([PAGE]);

      const [statuses, forwards] = [statusCalls(fake), forwardsOf(fake)];
      answered.resolve("approved");
      const { connection } = await onMachine(runtime);
      expect(connection.machine?.check).toBeUndefined();
      expect(runtime.checkLink()).toBeNull();
      // The try that waited is the one that connected: no other started.
      expect(statusCalls(fake)).toBe(statuses);
      expect(forwardsOf(fake)).toBe(forwards + 1);
    });

    it("says a check left unanswered ended; the next try retires it and brings a page of its own", async () => {
      const { fake, runtime, session, answered } = await heldForCheck();
      answered.resolve("expired");
      // Said as ended once that try is counted as failed, until the next try.
      const failed = await until(
        runtime.client.store,
        (state) => state.connection.wait?.failed === 1 && state.connection,
      );
      expect(failed.machine?.check?.state).toBe("ended");
      expect(runtime.checkLink()).toBeNull();
      const opened: string[] = [];
      const check = runtime.client.state.connection.machine!.check!;
      await answerMachineCommand(
        { type: "machineVerify", homeId: check.id!, key: check.key },
        runtime,
        () => true,
        async (page) => {
          opened.push(page);
        },
      );
      expect(opened).toEqual([]);

      const next = "https://login.tailscale.com/a/0example2";
      const again = Promise.withResolvers<"approved" | "expired">();
      fake.say.check = { link: next, answered: again.promise };
      const seen: (string | undefined)[] = [];
      const stop = runtime.client.store.subscribe(() => seen.push(checkOf(runtime)));
      onTestFinished(stop);
      await session.apply({ type: "retry" });
      await until(
        runtime.client.store,
        (state) => state.connection.machine?.check?.state === "waiting",
      );
      expect(seen.indexOf(undefined)).toBeGreaterThan(-1);
      expect(seen.indexOf(undefined)).toBeLessThan(seen.lastIndexOf("waiting"));
      expect(runtime.checkLink()).toBe(next);
      again.resolve("approved");
      await onMachine(runtime);
    });

    it("names the machine during its first Add, and keys the prompt on that try", async () => {
      const { fake, runtime } = await added();
      const answered = Promise.withResolvers<"approved" | "expired">();
      fake.say.check = { link: PAGE, answered: answered.promise };
      runtime.add("box");
      const asked = await until(
        runtime.client.store,
        (state) => state.connection.machine?.check?.state === "waiting" && state.connection,
      );
      // Nothing is kept yet and there is no wait: the check itself names the machine.
      expect(asked.machine?.kept).toBeNull();
      expect(asked.wait).toBeUndefined();
      expect(asked.machine?.check).toMatchObject({ name: "box", key: expect.any(Number) });
      expect(runtime.checkLink()).toBe(PAGE);
      answered.resolve("approved");
      expect((await ended(runtime)).status).toBe("done");
      expect(checkOf(runtime)).toBeUndefined();
    });

    it("prompts when Tailscale holds a first Add's reach, clears once it comes through, and goes on", async () => {
      const { fake, runtime } = await added();
      const answered = Promise.withResolvers<"approved" | "expired">();
      fake.say.check = { link: PAGE, answered: answered.promise, at: "true" };
      const keys = new Set<number>();
      const stop = runtime.client.store.subscribe(() => {
        const key = runtime.client.state.connection.machine?.check?.key;
        if (key !== undefined) keys.add(key);
      });
      onTestFinished(stop);
      runtime.add("box");
      const asked = await until(
        runtime.client.store,
        (state) => state.connection.machine?.check?.state === "waiting" && state.connection,
      );
      expect(fake.calls).toEqual(["true"]);
      expect(asked.machine?.check?.name).toBe("box");
      expect(runtime.checkLink()).toBe(PAGE);
      answered.resolve("approved");
      await until(runtime.client.store, () => fake.calls.includes("look"));
      expect(checkOf(runtime)).toBeUndefined();
      expect((await ended(runtime)).status).toBe("done");
      expect(fake.calls).toContain("pair");
      // One attempt, one key: the prompt opens by itself once.
      expect(keys.size).toBe(1);
    });

    it("says a first Add's check ended when reach times out unanswered", async () => {
      const { fake, runtime } = await added();
      const answered = Promise.withResolvers<"approved" | "expired">();
      fake.say.check = { link: PAGE, answered: answered.promise, at: "true" };
      runtime.add("box");
      await until(
        runtime.client.store,
        (state) => state.connection.machine?.check?.state === "waiting",
      );
      answered.resolve("expired");
      expect((await ended(runtime)).status).toBe("stopped");
      expect(checkOf(runtime)).toBe("ended");
      expect(runtime.checkLink()).toBeNull();
    });

    it("gives Connect again on a revoked machine a prompt of its own, beside the wait's", async () => {
      const { box, fake, runtime } = await inUse({}, 50);
      const [device] = await box.devices();
      await fake.drop();
      await box.owner.call("device.revoke", { deviceId: device!.id });
      await until(
        runtime.client.store,
        (state) => state.connection.machine?.kept?.revoked === true,
      );
      const answered = Promise.withResolvers<"approved" | "expired">();
      fake.say.check = { link: PAGE, answered: answered.promise };
      runtime.connectAgain();
      const asked = await until(
        runtime.client.store,
        (state) => state.connection.machine?.check?.state === "waiting" && state.connection,
      );
      expect(asked.wait).toBeUndefined();
      expect(asked.machine?.check?.name).toBe("box");
      answered.resolve("approved");
      await onMachine(runtime);
      expect(checkOf(runtime)).toBeUndefined();
    });

    it("clears a check once its step came through, and never says a later failure ended it", async () => {
      const { fake, runtime, answered } = await heldForCheck();
      const atForward: unknown[] = [];
      fake.transport.forward = async () => {
        atForward.push(checkOf(runtime), runtime.checkLink());
        return {
          state: "forward-failed",
          answer: { code: 255, stdout: "", stderr: "", timedOut: false, cut: false },
        };
      };
      answered.resolve("approved");
      await until(runtime.client.store, (state) => state.connection.wait?.failed === 1);
      expect(atForward).toEqual([undefined, null]);
      expect(checkOf(runtime)).toBeUndefined();
    });

    it("takes no page `ssh` prints after its try settled", async () => {
      const { fake, runtime } = await inUse({}, 60_000);
      expect(fake.onChecks.length).toBeGreaterThan(0);
      for (const late of fake.onChecks) late("https://login.tailscale.com/a/0late1");
      expect(checkOf(runtime)).toBeUndefined();
      expect(runtime.checkLink()).toBeNull();
    });

    it("retires the check when the app switches to this Mac mid-check", async () => {
      const { runtime } = await heldForCheck();
      await answerMachineCommand(
        { type: "machineUse", computer: "this" },
        runtime,
        () => true,
        noOpen,
      );
      expect(checkOf(runtime)).toBeUndefined();
      expect(runtime.checkLink()).toBeNull();
      expect(keptOf(runtime)).toMatchObject({ name: "box", current: false });
    });

    it("never offers a check for an ordinary failure", async () => {
      const { fake, runtime } = await inUse({}, 60_000);
      const session = runtime.session({});
      onTestFinished(() => session.dispose());
      const seen: (string | undefined)[] = [];
      const stop = runtime.client.store.subscribe(() => seen.push(checkOf(runtime)));
      onTestFinished(stop);
      fake.say.down = true;
      await fake.drop();
      await session.apply({ type: "retry" });
      await until(runtime.client.store, (state) => state.connection.wait?.failed === 1);
      expect(seen.filter((check) => check !== undefined)).toEqual([]);
      expect(runtime.checkLink()).toBeNull();
    });
  });

  it("F-003: waits for a kept machine held at its start, never failing, until its bot list comes", async () => {
    const { local, fake, path, runtime } = await inUse();
    await runtime.close();
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const since = Date.now();
    const forward = Promise.withResolvers<void>();
    const list = Promise.withResolvers<void>();
    fake.say.hold = forward.promise;
    const again = await app(
      local,
      fake.transport,
      sealedMachineStore(path, fakeBox()),
      60_000,
      lateList(() => list.promise),
    );
    const seen = [again.client.state.connection];
    again.client.store.subscribe(() => seen.push(again.client.state.connection));
    expect(again.client.state.connection).toMatchObject({
      status: "connecting",
      wait: { since, failed: 0 },
    });
    // The first connection sits idle for 110 seconds, then the welcome, then the bot list.
    vi.setSystemTime(since + 110_000);
    await pause(50);
    forward.resolve();
    const { connection, discovery } = await onMachine(again);
    expect(connection.wait).toBeUndefined();
    expect(discovery.botsRead ?? null).toBeNull();
    list.resolve();
    await until(again.client.store, (state) => botNames(state).join() === "Ada");
    for (const shown of seen) {
      expect(shown.error).toBeNull();
      expect(["connecting", "connected"]).toContain(shown.status);
      if (shown.status !== "connected") expect(shown.wait).toEqual({ since, failed: 0 });
    }
  });

  it("F-150 #3721: keeps the machine's bots through reconnect and focus changes", async () => {
    const { local, fake, path, runtime } = await inUse({}, 20);
    await runtime.close();
    let list = Promise.resolve();
    const again = await app(
      local,
      fake.transport,
      sealedMachineStore(path, fakeBox()),
      20,
      lateList(() => list),
    );
    const first = await until(
      again.client.store,
      (state) =>
        state.connection.status === "connected" && botNames(state).join() === "Ada" && state,
    );
    const read = first.discovery.botsRead!;
    // The forward drops; the new client's list comes late.
    const late = Promise.withResolvers<void>();
    list = late.promise;
    const seen: ClawtrateState[] = [];
    again.client.store.subscribe(() => seen.push(again.client.state));
    await fake.drop();
    while (forwardsOf(fake) < 3) await pause(10);
    await until(again.client.store, (state) => state.connection.status === "connected");
    await pause(100);
    for (const state of seen) {
      expect(botNames(state)).toEqual(["Ada"]);
      expect(state.discovery.botsRead).toBe(read);
    }
    // Its own read replaces them.
    late.resolve();
    const reread = await until(
      again.client.store,
      (state) => state.discovery.botsRead !== read && state.discovery.botsRead,
    );
    expect(reread).toMatchObject({ gatewayId: read.gatewayId, target: read.target });
    expect(botNames(again.client.state)).toEqual(["Ada"]);
    // Returning uses the same live connection and its latest read.
    await again.useMachine("this");
    expect(botNames(again.client.state)).toEqual(["Mia"]);
    list = new Promise(() => {});
    await again.useMachine("machine");
    const back = await onMachine(again);
    expect(botNames(back)).toEqual(["Ada"]);
    expect(back.discovery.botsRead).toBe(reread);
  });

  it("F-782: keeps a window's starts whose answer never came on its outer record, through each switch: read only on their own engine", async () => {
    const { runtime } = await inUse({});
    const recovery = createStartRecovery();
    const window = runtime.session({}, recovery);
    onTestFinished(() => window.dispose());
    const stamp = () => {
      const { gatewayId, target, hello, clientId } = runtime.client.state.connection;
      return { gatewayId, target, hello, clientId: clientId! };
    };
    const startOn = () => {
      const { gatewayId, target } = runtime.client.state.connection;
      return recovery.install(
        recovery.attempt(gatewayId!, target),
        `import-start:${"1".repeat(32)}`,
      )!;
    };
    const read = (ref: string) => window.apply({ type: "importStarted", ref, stamp: stamp() });
    // One kept on the machine: read there.
    const onBox = startOn();
    expect(await read(onBox)).toEqual({ state: "no-receipt" });
    // To this Mac, through the inner sessions made again: not read there, and one kept there is.
    await runtime.useMachine("this");
    await until(runtime.client.store, (state) => state.connection.status === "connected");
    await expect(read(onBox)).rejects.toThrow(START_ELSEWHERE);
    const onMac = startOn();
    expect(await read(onMac)).toEqual({ state: "no-receipt" });
    // And back: the machine's is read again, on its new connection.
    await runtime.useMachine("machine");
    await onMachine(runtime);
    expect(await read(onBox)).toEqual({ state: "no-receipt" });
    await expect(read(onMac)).rejects.toThrow(START_ELSEWHERE);
  });

  it("F-150: counts failed tries and says when the next is due; Try now runs one, and no second meanwhile", async () => {
    const { fake, runtime } = await inUse({}, 10_000);
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    fake.say.down = true;
    await fake.drop();
    const dropped = await until(
      runtime.client.store,
      (state) => state.connection.retryAt !== null && state.connection,
    );
    expect(dropped.wait?.failed).toBe(0);
    expect(dropped.retryAt! - Date.now()).toBeGreaterThan(5_000);
    await session.apply({ type: "retry" });
    const failed = await until(
      runtime.client.store,
      (state) =>
        state.connection.wait?.failed === 1 &&
        state.connection.retryAt !== null &&
        state.connection,
    );
    // The next try by itself waits twice as long, in the same wait.
    expect(failed.retryAt! - Date.now()).toBeGreaterThan(15_000);
    expect(failed.wait?.since).toBe(dropped.wait?.since);
    await session.apply({ type: "retry" });
    await until(runtime.client.store, (state) => state.connection.wait?.failed === 2);
    // A try under way: a second press starts nothing.
    fake.say.down = false;
    const held = Promise.withResolvers<void>();
    fake.say.hold = held.promise;
    const forwards = forwardsOf(fake);
    await session.apply({ type: "retry" });
    while (forwardsOf(fake) === forwards) await pause(10);
    await session.apply({ type: "retry" });
    await pause(100);
    expect(forwardsOf(fake)).toBe(forwards + 1);
    held.resolve();
    const { connection } = await onMachine(runtime);
    expect(connection.wait).toBeUndefined();
    expect(forwardsOf(fake)).toBe(forwards + 1);
  });

  it("F-150: starts a new wait on each switch to the machine, and a late answer for the last changes nothing", async () => {
    const { fake, runtime } = await inUse({}, 60_000);
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    fake.say.down = true;
    await fake.drop();
    await session.apply({ type: "retry" });
    const first = await until(
      runtime.client.store,
      (state) => state.connection.wait?.failed === 1 && state.connection.wait,
    );
    // A try under way when the app switches to this Mac: its answer comes after.
    fake.say.down = false;
    const late = Promise.withResolvers<void>();
    fake.say.hold = late.promise;
    const forwards = forwardsOf(fake);
    await session.apply({ type: "retry" });
    while (forwardsOf(fake) === forwards) await pause(10);
    const switching = runtime.useMachine("this");
    late.resolve();
    await switching;
    await pause(100);
    const here = runtime.client.state.connection;
    expect(here.otherComputer?.current ?? false).toBe(false);
    expect(here.wait).toBeUndefined();
    expect(keptOf(runtime)?.current).toBe(false);
    // Back on the machine later: a wait of its own, from then, with no failed try.
    vi.setSystemTime(first.since + 300_000);
    const next = Promise.withResolvers<void>();
    fake.say.hold = next.promise;
    await runtime.useMachine("machine");
    expect(runtime.client.state.connection).toMatchObject({
      status: "reconnecting",
      wait: { since: first.since + 300_000, failed: 0 },
    });
    next.resolve();
    await onMachine(runtime);
  });

  it("F-150: an answer of the replaced client after the swap leaves the carried bots in place", async () => {
    const close = Promise.withResolvers<void>();
    let closing: () => Promise<void> = () => close.promise;
    const gated = gatedStore();
    const { fake, runtime } = await onBoxWith(gated.store, { close: () => closing() });
    // Later sockets close at once; the save after the swap waits.
    closing = () => Promise.resolve();
    const gate = Promise.withResolvers<void>();
    gated.gate = gate.promise;
    gated.saving = Promise.withResolvers<void>();
    const seen: ClawtrateState[] = [];
    runtime.client.store.subscribe(() => seen.push(runtime.client.state));
    await fake.drop();
    await gated.saving.promise;
    // The new client is in, its save waits: the replaced client's socket only closes now.
    close.resolve();
    await pause(100);
    gate.resolve();
    await until(runtime.client.store, (state) => state.connection.status === "connected");
    expect(seen.length).toBeGreaterThan(0);
    for (const state of seen) expect(botNames(state)).toEqual(["Ada"]);
  });

  it("F-150: carries nothing to another engine behind the same name", async () => {
    const local = await thisMac();
    const first = await engineBox();
    await seedBox(first.owner);
    const second = await engineBox();
    const fakes = [boxTransport(first, {}), boxTransport(second, {})];
    let at = 0;
    // One name, the box it leads to chosen by `at`.
    const now = () => fakes[at]!.transport;
    const transport: (typeof fakes)[0]["transport"] = {
      run: (...args) => now().run(...args),
      resolve: (...args) => now().resolve(...args),
      known: (...args) => now().known(...args),
      newKey: (...args) => now().newKey(...args),
      keepKey: (...args) => now().keepKey(...args),
      forward: (...args) => now().forward(...args),
      settingsText: (...args) => now().settingsText(...args),
      peersText: (...args) => now().peersText(...args),
    };
    let list = Promise.resolve();
    const runtime = await app(
      local,
      transport,
      sealedMachineStore(join(tempDir("kept-"), "machine"), fakeBox()),
      20,
      lateList(() => list),
    );
    runtime.add("box");
    expect((await ended(runtime)).status).toBe("done");
    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
    // Reinstalled there: another engine, which lets this device in only by Connect again.
    list = new Promise(() => {});
    at = 1;
    await fakes[0]!.drop();
    await until(runtime.client.store, (state) => state.connection.machine?.kept?.revoked === true);
    const seen: ClawtrateState[] = [];
    runtime.client.store.subscribe(() => seen.push(runtime.client.state));
    runtime.connectAgain();
    const { connection } = await onMachine(runtime);
    expect(connection.gatewayId).toBe(second.engine.engineId);
    for (const state of seen.filter((each) => each.connection.status === "connected")) {
      expect(state.bots).toEqual([]);
      expect(state.discovery.botsRead ?? null).toBeNull();
    }
  });

  it("F-263: says at once that the machine runs another version, and opens once it doesn't", async () => {
    let refuse = false;
    const { fake, runtime } = await onBoxWith(
      sealedMachineStore(join(tempDir("kept-"), "machine"), fakeBox()),
      { refuse: () => refuse },
    );
    refuse = true;
    await fake.drop();
    await until(
      runtime.client.store,
      (state) => state.connection.error?.code === "PROTOCOL_MISMATCH",
    );
    const seen: ClawtrateState["connection"][] = [];
    runtime.client.store.subscribe(() => seen.push(runtime.client.state.connection));
    // It keeps trying by itself, and says the same each time: never loading again.
    const tries = forwardsOf(fake);
    while (forwardsOf(fake) < tries + 2) await pause(10);
    for (const shown of seen) {
      expect(shown).toMatchObject({ status: "error", error: { code: "PROTOCOL_MISMATCH" } });
      expect(shown.wait).toBeUndefined();
    }
    refuse = false;
    const { connection } = await onMachine(runtime);
    expect(connection.error).toBeNull();
  });

  it("F-150: a carried chat gives way to the new client's, unless that one is still loading", () => {
    const chat = (status: "loading" | "ready", text: string) =>
      ({ sessionKey: "task-1", status, items: [text], error: null, hasMore: false }) as never;
    const held = { ...initialState, transcripts: { "task-1": chat("ready", "before the drop") } };
    const fresh = { ...initialState, transcripts: { "task-1": chat("ready", "after it") } };
    const loading = { ...initialState, transcripts: { "task-1": chat("loading", "") } };
    expect(withCarried(fresh, held).transcripts["task-1"]).toBe(fresh.transcripts["task-1"]);
    expect(withCarried(loading, held).transcripts["task-1"]).toBe(held.transcripts["task-1"]);
  });

  it("F-150: a try that throws is counted and tried again", async () => {
    const gated = gatedStore();
    const { fake, runtime } = await onBoxWith(gated.store, {});
    const forwards = forwardsOf(fake);
    gated.fail = true;
    await fake.drop();
    while (forwardsOf(fake) < forwards + 2) await pause(10);
    await onMachine(runtime);
    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
  });

  it("F-150: a switch back after a long wait with failed tries starts a fresh wait", async () => {
    const { fake, runtime } = await inUse({}, 10_000);
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const start = Date.now();
    fake.say.down = true;
    await fake.drop();
    await session.apply({ type: "retry" });
    await until(runtime.client.store, (state) => state.connection.wait?.failed === 1);
    await session.apply({ type: "retry" });
    await until(runtime.client.store, (state) => state.connection.wait?.failed === 2);
    vi.setSystemTime(start + 3 * 60_000);
    // A try under way when the app switches to this Mac: stopped, it isn't a failed try.
    fake.say.down = false;
    const late = Promise.withResolvers<void>();
    fake.say.hold = late.promise;
    const forwards = forwardsOf(fake);
    await session.apply({ type: "retry" });
    while (forwardsOf(fake) === forwards) await pause(10);
    const switching = runtime.useMachine("this");
    late.resolve();
    await switching;
    vi.setSystemTime(start + 4 * 60_000);
    const next = Promise.withResolvers<void>();
    fake.say.hold = next.promise;
    const seen: ClawtrateState["connection"][] = [];
    runtime.client.store.subscribe(() => seen.push(runtime.client.state.connection));
    await runtime.useMachine("machine");
    const back = seen.filter((shown) => shown.otherComputer?.current);
    expect(back.length).toBeGreaterThan(0);
    for (const shown of back) expect(shown.wait).toEqual({ since: start + 4 * 60_000, failed: 0 });
    next.resolve();
    await onMachine(runtime);
  });

  it("keeps trying through a drop of a minute or two, and gives up only on a try that fails five minutes in", async () => {
    const { fake, runtime } = await inUse({}, 10_000);
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const start = Date.now();
    fake.say.down = true;
    await fake.drop();
    // Tries that fail a minute and two minutes in: it keeps trying, in the same wait.
    for (const [at, failed] of [
      [60_000, 1],
      [2 * 60_000, 2],
      [GIVE_UP_MS - 1_000, 3],
    ] as const) {
      vi.setSystemTime(start + at);
      await session.apply({ type: "retry" });
      const trying = await until(
        runtime.client.store,
        (state) => state.connection.wait?.failed === failed && state.connection,
      );
      expect(trying.wait?.gaveUp).toBeUndefined();
      expect(trying.retryAt).not.toBeNull();
    }
    // A try that fails past it is the last by itself: no next try is due.
    vi.setSystemTime(start + GIVE_UP_MS + 1_000);
    await session.apply({ type: "retry" });
    const gaveUp = await until(
      runtime.client.store,
      (state) => state.connection.wait?.gaveUp !== undefined && state.connection,
    );
    expect(gaveUp.wait).toEqual({ since: start, failed: 4, gaveUp: { why: "unreachable" } });
    expect(gaveUp.retryAt).toBeNull();
    // Try now: a new wait, from the press, that connects.
    vi.setSystemTime(start + 2 * GIVE_UP_MS);
    fake.say.down = false;
    const next = Promise.withResolvers<void>();
    fake.say.hold = next.promise;
    await session.apply({ type: "retry" });
    const fresh = await until(
      runtime.client.store,
      (state) => state.connection.wait?.since === start + 2 * GIVE_UP_MS && state.connection,
    );
    expect(fresh.wait).toEqual({ since: start + 2 * GIVE_UP_MS, failed: 0 });
    next.resolve();
    const { connection } = await onMachine(runtime);
    expect(connection.wait).toBeUndefined();
  });

  it("once it gave up, still tries quietly with the card up, and the card goes once a try gets in", async () => {
    const { fake, runtime } = await inUse({}, 10_000);
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const start = Date.now();
    fake.say.down = true;
    await fake.drop();
    vi.setSystemTime(start + GIVE_UP_MS);
    await session.apply({ type: "retry" });
    await until(runtime.client.store, (state) => state.connection.wait?.gaveUp !== undefined);
    // A quiet try that fails: the card stays, with its cause, through it and after.
    const shown: ClawtrateState["connection"][] = [];
    const unsubscribe = runtime.client.store.subscribe(() =>
      shown.push(runtime.client.state.connection),
    );
    const tries = triesOf(fake);
    while (triesOf(fake) === tries) await pause(20);
    await until(runtime.client.store, (state) => state.connection.wait?.failed === 2);
    unsubscribe();
    for (const each of shown) expect(each.wait?.gaveUp).toEqual({ why: "unreachable" });
    // The machine is back: the next quiet try gets in, with no press, and the card goes.
    fake.say.down = false;
    const { connection } = await onMachine(runtime);
    expect(connection.wait).toBeUndefined();
    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
  });

  it("#5442: stops at once when ssh says the host isn't known any more, and reads no key by itself", async () => {
    const { fake, runtime } = await inUse({}, 10_000);
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    fake.say.shows = "one";
    fake.kept.length = 0;
    await fake.drop();
    await session.apply({ type: "retry" });
    const stopped = await until(
      runtime.client.store,
      (state) => state.connection.wait?.gaveUp !== undefined && state.connection,
    );
    expect(stopped.wait?.gaveUp).toEqual({ why: "host-unknown" });
    expect(fake.calls).not.toContain("key");
    expect(stopped.wait?.failed).toBe(1);
    expect(stopped.retryAt).toBeNull();
    // Only the person can fix it: nothing is tried quietly.
    const tries = triesOf(fake);
    await pause(QUIET_MS * 3);
    expect(triesOf(fake)).toBe(tries);
    expect(runtime.client.state.connection.wait?.gaveUp?.why).toBe("host-unknown");
  });

  it("#5442: stops at once when it shows another key than the one known, and only a press tries it again", async () => {
    const { fake, runtime } = await inUse({}, 50);
    const wait = () => runtime.client.state.connection.wait;
    const { line } = hostKey("one");
    fake.kept.push(line);
    fake.say.shows = "two";
    await fake.drop();
    await until(runtime.client.store, (state) => state.connection.wait?.gaveUp !== undefined);
    const result = {
      ...{ state: "ssh-failed", hostKey: true },
      forget: "ssh-keygen -R box.example -f ~/.ssh/known_hosts",
    };
    const card = { why: "other-key", result };
    expect(wait()).toMatchObject({ failed: 1, gaveUp: card });
    expect(runtime.client.state.connection.retryAt).toBeNull();

    // Its own key again, or not: nothing is tried by itself, and the card stays.
    fake.say.shows = "one";
    const tries = triesOf(fake);
    await pause(QUIET_MS * 3);
    expect(triesOf(fake)).toBe(tries);
    expect(wait()?.gaveUp).toEqual(card);

    // Try again, on a computer that is off, or shows that key still: the card stays, untried.
    const pressed = async () => {
      const before = runOf(runtime.client.state);
      runtime.connectAgain(undefined, "w1");
      await until(runtime.client.store, (state) => {
        const run = runOf(state);
        return run?.status !== "running" && run?.results !== before?.results;
      });
    };
    for (const away of [{ down: true }, { down: false, shows: "two" }]) {
      Object.assign(fake.say, away);
      await pressed();
      const after = triesOf(fake);
      await pause(QUIET_MS * 3);
      expect(triesOf(fake)).toBe(after);
      expect(wait()?.gaveUp).toEqual(card);
    }
    expect(fake.kept).toEqual([line]);

    // Its known key: connected as usual, and the card goes.
    fake.say.shows = "one";
    await pressed();
    const { connection } = await onMachine(runtime);
    expect(connection.wait).toBeUndefined();
    expect(fake.calls).not.toContain("key");
  });

  it("#5442: asks for the person's OK in place of that card once the old key was forgotten", async () => {
    const { fake, runtime } = await inUse({}, 50);
    fake.kept.push(hostKey("one").line);
    fake.say.shows = "two";
    await fake.drop();
    await until(runtime.client.store, (state) => state.connection.wait?.gaveUp !== undefined);
    fake.kept.length = 0;
    runtime.connectAgain(undefined, "w1");
    await until(
      runtime.client.store,
      (state) => state.connection.wait?.gaveUp?.why === "host-unknown",
    );
    await until(runtime.client.store, (state) => runOf(state)?.status === "stopped");
    expect(runOf(runtime.client.state)?.results.connect).toMatchObject({
      key: hostKey("two").key,
    });
    expect(fake.kept).toEqual([]);
  });

  it("keeps trying, without giving up, when ssh can't connect for now", () => {
    expect(lasting({ state: "unreachable" })).toBeNull();
    expect(lasting({ state: "ssh-failed" })).toBeNull();
    expect(lasting({ state: "reached" })).toBeNull();
    expect(lasting({ state: "key-not-kept" })).toEqual({ why: "key-not-kept" });
    expect(lasting({ state: "sign-in-failed" })).toEqual({ why: "sign-in-failed" });
  });

  it("stops reconnecting once that engine ended this device's session, and says it isn't connected", async () => {
    const { box, fake, runtime } = await inUse({}, 50);
    const [device] = await box.devices();
    await fake.drop();
    await box.owner.call("device.revoke", { deviceId: device!.id });
    await until(runtime.client.store, (state) => state.connection.machine?.kept?.revoked === true);
    expect(runtime.client.state.connection.error?.code).toBe("DEVICE_SESSION_ENDED");
    const tries = forwardsOf(fake);
    await pause(500);
    expect(forwardsOf(fake)).toBe(tries);
    // Reconnecting by itself never pairs: no device came in in its place.
    expect(await box.devices()).toEqual([]);
  });

  it("#7436: Remove checks the installation again even with a live connection", async () => {
    const { fake, runtime, box } = await inUse();
    fake.say.engineId = "0b7c4f2e-9a1d-4c3b-8e5f-6a7b8c9d0e1f";
    const before = fake.calls.length;
    expect(await runtime.remove()).toEqual({ state: "installation-unverified" });
    expect(await box.devices()).toHaveLength(1);
    expect(keptOf(runtime)?.current).toBe(true);
    expect(await runtime.forgetHere()).toMatchObject({ state: "removed" });
    expect(fake.calls.slice(before)).not.toContain("tunnel-off");
    expect(fake.calls).not.toContain("uninstall");
    expect(fake.calls).not.toContain("remove");
  });

  it("#7436: a replacement with the same id must show the original engine's key", async () => {
    const box = await engineBox();
    const fake = boxTransport(box, { key: box.owner.engineKey! });
    const store = sealedMachineStore(join(tempDir("kept-"), "machine"), fakeBox());
    const none = undefined;
    const runtime = await app(
      await thisMac(),
      fake.transport,
      store,
      20,
      none,
      none,
      none,
      none,
      none,
      true,
    );
    runtime.add("box");
    expect((await ended(runtime)).status).toBe("done");
    await onMachine(runtime);
    const stranger = await engineBox();
    fake.say.leadsTo = fake.say.port = stranger.engine.port;
    expect(await runtime.remove()).toEqual({ state: "installation-unverified" });
    expect(fake.calls).not.toContain("tunnel-off");
    expect(await box.devices()).toHaveLength(1);
  });

  it.each([
    ["a different record", { engineId: "0b7c4f2e-9a1d-4c3b-8e5f-6a7b8c9d0e1f" }],
    ["no readable record", { missingRecord: true }],
    ["no program", { missingProgram: true }],
  ] as const)(
    "#7862: Remove leaves a stopped installation with %s alone and offers Forget here",
    async (_what, change) => {
      const { fake, runtime, box } = await inUse();
      Object.assign(fake.say, { stopped: true }, change);
      const before = fake.calls.length;
      expect(await runtime.remove()).toEqual({ state: "installation-unverified" });
      expect(keptOf(runtime)?.current).toBe(true);
      expect(await box.devices()).toHaveLength(1);
      expect(await runtime.forgetHere()).toMatchObject({ state: "removed" });
      for (const step of ["tunnel-off", "uninstall", "remove", "pair", "service"])
        expect(fake.calls.slice(before)).not.toContain(step);
    },
  );

  it("#7862: a crash before removal keeps the restart hint without ending the pairing", async () => {
    const { fake, runtime, box } = await inUse();
    Object.assign(fake.say, { stopped: true, unsettled: true });
    const before = fake.calls.length;
    const failed = { state: "installation-unverified", at: "unsettled" };
    expect(await runtime.remove()).toEqual(failed);
    expect(keptOf(runtime)?.removal).toEqual(failed);
    expect(await box.devices()).toHaveLength(1);
    expect(fake.calls.slice(before)).toEqual(["status"]);
  });

  it("#7862: a disconnected entry requests no pairing code from a running replacement", async () => {
    const { fake, runtime } = await inUse({}, 60_000);
    await runtime.useMachine("this");
    await fake.drop();
    await until(runtime.client.store, (state) =>
      state.botHomes?.some((home) => home.kind === "ssh" && !home.connected),
    );
    fake.say.engineId = "0b7c4f2e-9a1d-4c3b-8e5f-6a7b8c9d0e1f";
    const before = fake.calls.length;
    expect(await runtime.remove()).toEqual({ state: "installation-unverified" });
    expect(fake.calls.slice(before)).toEqual(["status"]);
  });

  it("#7862: losing SSH after checking the stopped engine leaves the service and program alone", async () => {
    const { fake, runtime } = await inUse();
    fake.say.stopped = true;
    const run = fake.transport.run.bind(fake.transport);
    fake.transport.run = async (...args) => {
      const answer = await run(...args);
      if (fake.calls.at(-1) === "status") fake.say.down = true;
      return answer;
    };
    expect(await runtime.remove()).toEqual({ state: "remove-failed", at: "reach" });
    expect(fake.calls).not.toContain("uninstall");
    expect(fake.calls).not.toContain("remove");
    expect(keptOf(runtime)).not.toBeNull();
  });

  it("#7436: Remove still uninstalls a stopped engine without starting or pairing it", async () => {
    const { fake, runtime } = await inUse({}, 60_000);
    await runtime.useMachine("this");
    fake.say.stopped = true;
    await fake.drop();
    await until(runtime.client.store, (state) =>
      state.botHomes?.some((home) => home.kind === "ssh" && !home.connected),
    );
    const before = fake.calls.length;
    expect(await runtime.remove()).toEqual(REMOVED);
    const calls = fake.calls.slice(before);
    expect(calls.slice(-4)).toEqual(["tunnel-off", "uninstall", "status", "remove"]);
    expect(calls).not.toContain("service");
    expect(calls).not.toContain("pair");
    expect(keptOf(runtime)).toBeNull();
  });

  it("removes: revokes this Mac there first, then removes Clawtrate, then forgets the machine", async () => {
    const { fake, path, runtime } = await inUse();
    expect(await runtime.remove()).toEqual(REMOVED);
    expect(fake.devicesAtRemoval).toEqual([[]]);
    expect(fake.calls.slice(-5)).toEqual(["close", "tunnel-off", "uninstall", "status", "remove"]);
    expect(await sealedMachineStore(path, fakeBox()).load()).toBeNull();
    expect(keptOf(runtime)).toBeNull();
    await until(runtime.client.store, (state) => botNames(state).join() === "Mia");
  });

  it("#3721: a failed SSH removal keeps the same empty home for Try again without retaining a token", async () => {
    const { fake, runtime, path } = await inUse();
    const id = runtime.client.state.botHomeId!;
    const missing: boolean[] = [];
    const stop = runtime.client.store.subscribe((state) =>
      missing.push(!state.botHomes?.some((home) => home.id === id)),
    );
    const { say } = fake;
    say.remove = { result: "remove-failed", at: "program" };
    const failed = { state: "remove-failed", at: "program" };
    expect(await runtime.remove()).toEqual(failed);
    stop();
    expect(missing).not.toContain(true);
    expect(runtime.client.state.botHomes?.find((home) => home.id === id)).toMatchObject({
      connected: false,
      current: false,
      bots: [],
      tasksByBot: {},
    });
    expect((await sealedMachineStore(path, fakeBox()).load())?.device.token).toBe("");
    expect(keptOf(runtime)).toEqual({
      name: "box",
      current: false,
      revoked: true,
      removal: failed,
    });
    await until(runtime.client.store, (state) => botNames(state).join() === "Mia");

    delete say.remove;
    const before = fake.calls.length;
    expect(
      await answerMachineCommand({ type: "machineRemove" }, runtime, () => true, noOpen),
    ).toEqual(REMOVED);
    expect(fake.calls.slice(before)).toEqual([
      "status",
      "tunnel-off",
      "uninstall",
      "status",
      "remove",
    ]);
    expect(fake.codes).toHaveLength(1);
    expect(keptOf(runtime)).toBeNull();
  });

  it.each([
    [{ result: "cut" }, "no-answer"],
    [{ result: "remove-failed", at: "program" }, "program"],
  ] as const)("#7443: a failed reconnect cannot hide the removal's %s result", async (last, at) => {
    const { fake, runtime } = await inUse({}, 60_000);
    await runtime.useMachine("this");
    await fake.drop();
    await until(runtime.client.store, (state) =>
      state.botHomes?.some((home) => home.kind === "ssh" && !home.connected),
    );
    // The reconnect misses the machine. The next SSH call reaches it again.
    const run = fake.transport.run;
    fake.transport.run = async (...args) => {
      fake.transport.run = run;
      fake.say.down = true;
      try {
        return await run(...args);
      } finally {
        fake.say.down = false;
      }
    };
    fake.say.remove = last;
    const result = await runtime.remove();
    expect(fake.calls).toContain("remove");
    expect(result).toEqual({ state: "remove-failed", at });
    expect(keptOf(runtime)?.removal).toEqual(result);
  });

  it("says a removal couldn't reach the machine when neither the revoke nor the removal got there", async () => {
    const { fake, runtime } = await inUse();
    const { say } = fake;
    await runtime.useMachine("this");
    say.down = true;
    await fake.drop();
    await until(runtime.client.store, (state) =>
      state.botHomes?.some((home) => home.kind === "ssh" && !home.connected),
    );
    const unreached = { state: "remove-failed", at: "reach" };
    expect(await runtime.remove()).toEqual(unreached);
    expect(keptOf(runtime)).toEqual({
      name: "box",
      current: false,
      revoked: false,
      removal: unreached,
    });
  });

  it("only forgets the machine here: Clawtrate and this Mac's session stay there", async () => {
    const { box, fake, path, runtime } = await inUse();
    await answerMachineCommand({ type: "machineForget" }, runtime, () => true, noOpen);
    expect(fake.calls.at(-1)).toBe("close");
    expect(fake.calls).not.toContain("tunnel-off");
    expect(await box.devices()).toHaveLength(1);
    expect(await sealedMachineStore(path, fakeBox()).load()).toBeNull();
    expect(keptOf(runtime)).toBeNull();
    await until(runtime.client.store, (state) => botNames(state).join() === "Mia");
  });

  it("leaves the machine as it is when Use is pressed during a removal", async () => {
    const { runtime } = await inUse();
    await runtime.useMachine("this");
    const run = runtime.client.state.connection.machine?.run;
    const removing = runtime.remove();
    await answerMachineCommand(
      { type: "machineUse", computer: "machine" },
      runtime,
      () => true,
      noOpen,
    );
    expect(keptOf(runtime)).toMatchObject({ name: "box", current: false });
    expect(runtime.client.state.connection.machine?.run).toBe(run);
    expect(await removing).toEqual(REMOVED);
    expect(keptOf(runtime)).toBeNull();
  });

  it("#3721: local, SSH and code homes sharing a name keep distinct labels across rapid switches", async () => {
    const { runtime } = await inUse();
    runtime.local.store.update((state) => ({
      ...state,
      connection: { ...state.connection, computer: "box" },
    }));
    const remote = await engineBox();
    await seedBox(remote.owner);
    const { code } = (await remote.owner.call("device.code.create", {})) as { code: string };
    expect(await runtime.connect(engineLink("127.0.0.1:" + remote.engine.port, code))).toEqual({
      kind: "connected",
    });
    const homes = await until(
      runtime.client.store,
      (state) =>
        state.botHomes?.length === 3 &&
        state.botHomes.every((home) => home.connected && home.bots.length) &&
        state.botHomes,
    );
    const names = homes.map((home) => home.name);
    expect(new Set(names).size).toBe(3);
    for (const home of homes) {
      expect(home.name).toMatch(/^box · [A-F0-9]{4,}$/);
      expect(runtime.useBotHome(home.id)).toBe(true);
      expect(runtime.client.state.connection.gatewayId).toBe(home.gatewayId);
      expect(runtime.client.state.botHomes?.map((each) => each.name)).toEqual(names);
    }
  });

  it("#3721: a background SSH reconnect leaves the local chat focused and keeps its own home", async () => {
    const { fake, runtime } = await inUse();
    const ssh = runtime.client.state.botHomeId!;
    const local = runtime.client.state.botHomes!.find((home) => home.kind === "here")!;
    expect(runtime.useBotHome(local.id)).toBe(true);
    fake.say.down = true;
    await fake.drop();
    const ready = (state: ClawtrateState) =>
      state.botHomes?.find((home) => home.id === ssh)?.connected;
    await until(runtime.client.store, (state) => ready(state) === false);
    expect(runtime.useBotHome(ssh)).toBe(false);
    expect(runtime.client.state.botHomeId).toBe(local.id);
    fake.say.down = false;
    await runtime.retryBotHome(ssh);
    await until(runtime.client.store, ready);
    expect(runtime.client.state.botHomeId).toBe(local.id);
    expect(runtime.useBotHome(ssh)).toBe(true);
    expect(runtime.client.state.connection.computer).toBe("box");
  });

  it("#3721: keeps the forward on a switch and closes it on quit, then refuses machine commands", async () => {
    const { fake, runtime } = await inUse();
    await answerMachineCommand(
      { type: "machineUse", computer: "this" },
      runtime,
      () => true,
      noOpen,
    );
    expect(fake.calls).not.toContain("close");
    expect(botNames(runtime.client.state)).toEqual(["Mia"]);
    expect(keptOf(runtime)).toMatchObject({ name: "box", current: false });

    await answerMachineCommand(
      { type: "machineUse", computer: "machine" },
      runtime,
      () => true,
      noOpen,
    );
    await onMachine(runtime);
    expect(forwardsOf(fake)).toBe(1);
    await runtime.close();
    expect(fake.calls.at(-1)).toBe("close");

    const calls = fake.calls.length;
    const ask = (command: Parameters<typeof answerMachineCommand>[0]) =>
      answerMachineCommand(command, runtime, () => true, noOpen);
    expect(await ask({ type: "machinesFound" })).toEqual([]);
    expect(await ask({ type: "machineAdd", name: "box" })).toEqual({ state: "stopped" });
    expect(await ask({ type: "machineRemove" })).toEqual({ state: "unconfirmed" });
    await ask({ type: "machineConnectAgain" });
    await ask({ type: "machineUse", computer: "machine" });
    expect(fake.calls.length).toBe(calls);
  });

  describe("a phone's code", () => {
    const ask = (runtime: Awaited<ReturnType<typeof app>>, retry?: boolean) =>
      answerOtherComputerCommand(
        { type: "otherComputerPhoneCode", ...(retry === undefined ? {} : { retry }) },
        runtime,
        () => true,
      );

    it("comes from the machine's engine while it is in use, as a link to its Tailscale address", async () => {
      const { fake, runtime } = await inUse();
      expect(await ask(runtime)).toEqual({
        kind: "made",
        link: engineLink(PHONE_HOST, PHONE_CODE),
        expiresAtMs: Date.parse("2026-12-10T12:05:00.000Z"),
        host: PHONE_HOST,
      });
      expect(fake.calls.at(-1)).toBe("phone");
      // Another port is written as the engine's tunnel writes it.
      fake.say.phone = {
        stdout: `${JSON.stringify({ code: PHONE_CODE, host: `${PHONE_HOST}:8443`, expiresAt: "2026-12-10T12:05:00.000Z" })}\n`,
      };
      expect(await ask(runtime)).toMatchObject({
        link: engineLink(`${PHONE_HOST}:8443`, PHONE_CODE),
      });
    });

    it.each<[string, object, object]>([
      ["no-phone", { code: 1, stdout: '{"refused":"tunnel"}\n' }, { state: "no-phone" }],
      [
        "not-installed",
        { code: 127, stderr: "sh: 1: exec: not found\n" },
        { state: "not-installed" },
      ],
      ["not-running", { code: 1, stdout: '{"refused":"no-engine"}\n' }, { state: "not-running" }],
      [
        "phone-code-failed at pair",
        { code: 1, stdout: '{"refused":"busy"}\n' },
        { state: "phone-code-failed", at: "pair" },
      ],
      ["phone-code-failed at status", { code: 255 }, { state: "phone-code-failed", at: "status" }],
    ])("comes back refused as %s", async (_case, phone, refused) => {
      const { fake, runtime } = await inUse();
      fake.say.phone = phone;
      expect(await ask(runtime)).toEqual({ kind: "refused", ...refused });
    });

    it("#4551: names the engine's key in its link, and says when that key is missing", async () => {
      const { fake, runtime } = await inUse();
      const key = "madeupKEY".padEnd(42, "q") + "A";
      fake.say.phone = {
        stdout: `${JSON.stringify({ code: PHONE_CODE, host: PHONE_HOST, expiresAt: "2026-12-10T12:05:00.000Z", key })}\n`,
      };
      expect(await ask(runtime)).toMatchObject({
        link: engineLink(PHONE_HOST, PHONE_CODE, undefined, key),
      });
      fake.say.phone = { code: 1, stdout: '{"refused":"key-gone"}\n' };
      expect(await ask(runtime)).toEqual({ kind: "no-key", why: "gone" });
    });

    it("#7445: a lost renewal answer lets the phone code continue without replacing the live connection", async () => {
      const box = await engineBox();
      await box.restart(() => rmSync(join(box.home, "lan"), { recursive: true, force: true }));
      await until(box.owner.store, (state) => state.connection.status === "connected");
      const fake = boxTransport(box, { newKey: "cut" });
      const store = sealedMachineStore(join(tempDir("kept-"), "machine"), fakeBox());
      const none = undefined;
      const runtime = await app(
        await thisMac(),
        fake.transport,
        store,
        20,
        none,
        none,
        none,
        none,
        none,
        true,
      );
      runtime.add("box");
      expect((await ended(runtime)).status).toBe("done");
      await onMachine(runtime);
      // A frame on the live connection can advance both activity times.
      const pairings = async () =>
        (await box.devices()).map(({ activeAt: _active, lastSeenAt: _seen, ...device }) => device);
      const devices = await pairings();
      const { client, self } = runtime.devicesOn()!;
      const { hello } = client.state.connection;
      expect(devices).toMatchObject([{ id: self, connected: true }]);
      const before = fake.calls.length;
      expect(await runtime.makeKey()).toEqual({ state: "done" });
      expect(fake.say.key).toBeDefined();
      expect(fake.calls.slice(before)).toEqual(["new-key", "status", "forward", "pair", "close"]);
      expect(runtime.client.state.connection.status).toBe("connected");
      const live = runtime.devicesOn()!;
      expect(live.client).toBe(client);
      expect(live.client.state.connection.hello).toBe(hello);
      expect(live.self).toBe(self);
      expect(await pairings()).toEqual(devices);
    });

    it("#7445: a new key made for a phone's code leaves the connection there as it is", async () => {
      const { box, fake, runtime } = await inUse();
      const before = fake.calls.length;
      const make = () =>
        answerMachineCommand(
          { type: "machineConnectAgain", newKey: true, by: "window-one" },
          runtime,
          () => true,
          noOpen,
        );
      expect(await make()).toEqual({ state: "done" });
      fake.say.newKey = "refused";
      delete fake.say.key;
      expect(await make()).toEqual({ state: "no-new-key" });
      expect(fake.calls.slice(before)).toEqual([
        "new-key",
        "new-key",
        "status",
        "forward",
        "pair",
        "close",
      ]);
      expect(runtime.client.state.connection.status).toBe("connected");
      expect(await box.devices()).toHaveLength(1);
    });

    it("#3617: says that the phone will wait to be marked, and why there is no code where none can be", async () => {
      const { fake, runtime } = await inUse();
      fake.say.phone = {
        stdout: `${JSON.stringify({ code: PHONE_CODE, host: PHONE_HOST, expiresAt: "2026-12-10T12:05:00.000Z", waitsForMark: true })}\n`,
      };
      expect(await ask(runtime)).toMatchObject({ kind: "made", waitsForMark: true });
      fake.say.phone = { code: 1, stdout: '{"refused":"mark-unconfirmable"}\n' };
      expect(await ask(runtime)).toEqual({ kind: "no-mark", why: "unconfirmable" });
    });

    it("keeps the engine running first on Try again, which makes its Tailscale entry, then asks again", async () => {
      const { fake, runtime } = await inUse();
      fake.say.phone = { code: 1, stdout: '{"refused":"tunnel"}\n' };
      expect(await ask(runtime)).toEqual({ kind: "refused", state: "no-phone" });
      delete fake.say.phone;
      const before = fake.calls.length;
      expect(await ask(runtime, true)).toMatchObject({ kind: "made" });
      expect(fake.calls.slice(before)).toEqual(["look", "service", "tunnel-on", "phone"]);
    });

    /** A phone or tablet let in to the box's engine with `code`, as it pairs with any code. */
    const pairs = async (
      box: Awaited<ReturnType<typeof engineBox>>,
      code: string,
      name: string,
    ) => {
      let paired: PairedDevice | null = null;
      const device = createEngineClient({
        pair: { code, name },
        onPaired: (given) => (paired = given),
        waits: true,
        open: (url) => new WebSocket(url) as unknown as EngineSocket,
      });
      onTestFinished(() => device.stop());
      void device.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` });
      await until(device.store, (state) => state.connection.status === "connected");
      return paired! as PairedDevice;
    };
    const removes = (runtime: Awaited<ReturnType<typeof app>>, deviceId: string) =>
      answerMachineCommand({ type: "machinePhoneRemove", deviceId }, runtime, () => true, noOpen);

    it("says the phone that joined with the code on screen, through the machine's own connection, and Remove takes that phone alone", async () => {
      const { box, fake, runtime } = await inUse();
      fake.say.phone = "real";
      const made = await ask(runtime);
      expect(made).toMatchObject({ kind: "made", host: PHONE_HOST, codeId: expect.any(String) });
      if (made.kind !== "made") throw new Error("No code.");
      const seen: unknown[] = [];
      runtime.client.store.subscribe(() => {
        const { joined } = runtime.client.state.connection;
        if (joined !== undefined && seen.at(-1) !== joined) seen.push(joined);
      });

      // A tablet let in with a code the box's owner made, not this page: never said, never removed.
      const other = (await box.owner.call("device.code.create", { host: null })) as {
        code: string;
      };
      const tablet = await pairs(box, other.code, "Tablet");
      const phone = await pairs(box, parseEngineLink(made.link)!.code, "iPhone");
      const joined = await until(
        runtime.client.store,
        (state) => state.connection.joined?.deviceId === phone.id && state.connection.joined,
      );
      expect(joined).toEqual({ codeId: made.codeId, deviceId: phone.id, name: "iPhone" });
      // The machine's connection hears the tablet first: it was never said.
      expect(seen).toEqual([joined]);

      expect(await removes(runtime, tablet.id)).toEqual({ kind: "failed" });
      expect(await removes(runtime, "not-a-device")).toEqual({ kind: "failed" });
      expect(await removes(runtime, phone.id)).toEqual({ kind: "removed" });
      const names = (await box.devices()).map((device) => device.name);
      expect(names).toContain("Tablet");
      expect(names).not.toContain("iPhone");
      // Back on this Mac, Remove reaches no machine.
      await runtime.useMachine("this");
      expect(await removes(runtime, tablet.id)).toEqual({ kind: "failed" });
      expect((await box.devices()).map((device) => device.name)).toContain("Tablet");
    });

    it("#4124: a phone that waits with the code asked for here is let in by this app; no other request is answered", async () => {
      const { box, fake, runtime } = await inUse({}, undefined, {
        waitForYes: "always",
        control: { platform: process.platform },
      });
      // Another code from that computer, given by a device that calls itself the same.
      const another = (await doorCode(box.home)) as unknown as { code: string; codeId: string };
      const stranger = createEngineClient({
        pair: { code: another.code, name: "iPhone" },
        onPaired() {},
        waits: true,
        open: (url) => new WebSocket(url) as unknown as EngineSocket,
      });
      onTestFinished(() => stranger.stop());
      void stranger.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` });
      await until(stranger.store, (state) => state.connection.join !== undefined);

      fake.say.phone = "door";
      const made = await ask(runtime);
      if (made.kind !== "made") throw new Error("No code.");
      // What this app's windows are shown: the other request, never the one it answers itself.
      const shown = new Set<string>();
      const followed = new Set<string>();
      const look = (into: Set<string>, { joining }: ClawtrateState) =>
        joining?.requests.forEach(({ codeId }) => into.add(codeId));
      onTestFinished(runtime.client.store.subscribe(() => look(shown, runtime.client.state)));
      onTestFinished(box.owner.store.subscribe(() => look(followed, box.owner.state)));
      const phone = await pairs(box, parseEngineLink(made.link)!.code, "iPhone");
      expect((await box.devices()).map((device) => device.id)).toContain(phone.id);
      await until(runtime.client.store, ({ joining }) => joining?.answered?.yes === true);
      expect(followed.size).toBe(2);
      expect([...shown]).toEqual([another.codeId]);
      const waiting = await until(
        box.owner.store,
        (state) => state.joining?.requests.length === 1 && state.joining.requests,
      );
      expect(waiting).toMatchObject([{ codeId: another.codeId, name: "iPhone" }]);
      expect(stranger.state.connection.status).toBe("connecting");
    });

    it("#4124: a device that waits there is shown all through a reconnect", async () => {
      const { box, fake, runtime } = await inUse({}, 20, WAITING);
      const another = (await doorCode(box.home)) as unknown as { code: string };
      const waits = createEngineClient({
        pair: { code: another.code, name: "MacBook" },
        onPaired() {},
        waits: true,
        open: (url) => new WebSocket(url) as unknown as EngineSocket,
      });
      onTestFinished(() => waits.stop());
      void waits.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` });
      const { store } = runtime.client;
      await until(store, ({ joining }) => joining?.requests.length === 1);
      const shown = new Set<number | undefined>();
      onTestFinished(
        store.subscribe(() => {
          const { connection, joining } = runtime.client.state;
          if (connection.status === "connected") shown.add(joining?.requests.length);
        }),
      );
      await fake.drop();
      await until(store, ({ connection }) => connection.status === "reconnecting");
      await until(store, ({ connection }) => connection.status === "connected");
      // Its own first read of that computer: the device let go of is gone from it.
      waits.stop();
      await until(store, ({ joining }) => joining?.requests.length === 0);
      expect([...shown]).toEqual([1, 0]);
    });

    it("#4124: this app's yes for that code, lost with its connection, is said again on the next one", async () => {
      const said: string[] = [];
      let lose = async () => {};
      const open = (socketPath: string, url: string): EngineSocket => {
        const socket = throughSocket(socketPath, url);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          if (!data.includes('"device.join.answer"')) return send(data);
          said.push(data);
          if (said.length > 1) return send(data);
          void lose();
        };
        return socket;
      };
      const { box, fake, runtime } = await inUse({}, 20, WAITING, open);
      lose = fake.drop;
      fake.say.phone = "door";
      const made = await ask(runtime);
      if (made.kind !== "made") throw new Error("No code.");
      const phone = await pairs(box, parseEngineLink(made.link)!.code, "iPhone");
      expect((await box.devices()).map((device) => device.id)).toContain(phone.id);
      expect(said).toHaveLength(2);
    });

    it("#4124: this app's yes for that code isn't said again once the engine refused it", async () => {
      let said = 0;
      const open = (socketPath: string, url: string): EngineSocket => {
        const socket = throughSocket(socketPath, url);
        const send = socket.send.bind(socket);
        socket.send = (data) => {
          if (!data.includes('"device.join.answer"')) return send(data);
          said += 1;
          // As for one that is no longer waiting.
          const frame = JSON.parse(data) as { payload: object };
          send(JSON.stringify({ ...frame, payload: { ...frame.payload, requestId: "gone" } }));
        };
        return socket;
      };
      const { box, fake, runtime } = await inUse({}, undefined, WAITING, open);
      fake.say.phone = "door";
      const made = await ask(runtime);
      if (made.kind !== "made") throw new Error("No code.");
      const phone = createEngineClient({
        pair: { code: parseEngineLink(made.link)!.code, name: "iPhone" },
        onPaired() {},
        waits: true,
        open: (url) => new WebSocket(url) as unknown as EngineSocket,
      });
      onTestFinished(() => phone.stop());
      void phone.connect({ url: `ws://127.0.0.1:${box.engine.port}/ws` });
      await vi.waitFor(() => expect(said).toBe(1));
      // A change there after the refusal, which this app is shown.
      await seedBox(box.owner, "Wren");
      await until(runtime.client.store, (state) => botNames(state).includes("Wren"));
      expect(said).toBe(1);
      expect(phone.state.connection.status).toBe("connecting");
    });

    it("Paired devices: the machine's own connection with this app's device there; the joining sheet keeps its guard", async () => {
      const { box, runtime } = await inUse();
      const own = runtime.devicesOn()?.self;
      expect((await box.devices()).map((device) => device.id)).toContain(own);
      // A tablet let in with a code the box's owner made: not the joining sheet's to remove.
      const code = (await box.owner.call("device.code.create", { host: null })) as { code: string };
      const tablet = await pairs(box, code.code, "Tablet");
      expect(await removes(runtime, tablet.id)).toEqual({ kind: "failed" });
      // Paired devices lists it on the machine, and removes that one alone.
      const host = pairedDevicesHost(() => runtime.devicesOn());
      const read = await host.list(() => true);
      if (read.kind !== "listed") throw new Error("not listed");
      expect(read.self).toBe(own);
      expect(await host.remove(read.stamp, own!, () => true)).toEqual({
        kind: "failed",
        reason: "other",
      });
      expect(await host.remove(read.stamp, tablet.id, () => true)).toEqual({ kind: "done" });
      expect((await box.devices()).map((device) => device.id)).toEqual([own]);
      // Back on this Mac: this Mac's own engine, no device of the app's, and the box's list stale.
      await runtime.useMachine("this");
      expect(runtime.devicesOn()?.self).toBeNull();
      expect(await host.rename(read.stamp, own!, "Renamed", () => true)).toEqual({ kind: "stale" });
    });

    /** Until the box is asked for the code. */
    const asking = async (fake: { calls: string[] }) => {
      while (fake.calls.at(-1) !== "phone") await pause(5);
    };

    it("ends with a switch away and with a quit, and a quit refuses the next", async () => {
      const { fake, runtime } = await inUse();
      fake.say.phone = "wait";
      const asked = ask(runtime);
      await asking(fake);
      await runtime.useMachine("this");
      expect(await asked).toEqual({ kind: "failed" });

      await runtime.useMachine("machine");
      await onMachine(runtime);
      const again = ask(runtime);
      await asking(fake);
      await runtime.close();
      expect(await again).toEqual({ kind: "failed" });
      const calls = fake.calls.length;
      expect(await ask(runtime)).toEqual({ kind: "failed" });
      expect(fake.calls.length).toBe(calls);
    });

    it("#2225: holds Connect again, pressed while a code is being made, until the code is made, then connects", async () => {
      const { fake, runtime } = await inUse();
      const held = Promise.withResolvers<void>();
      fake.say.phone = held.promise;
      const asked = ask(runtime);
      await asking(fake);
      const forwards = forwardsOf(fake);
      runtime.connectAgain();
      expect(runOf(runtime.client.state)).toMatchObject({ step: "connect", status: "running" });
      await pause(50);
      expect(forwardsOf(fake)).toBe(forwards);
      held.resolve();
      expect(await asked).toMatchObject({ kind: "made" });
      expect((await ended(runtime)).status).toBe("done");
      expect(forwardsOf(fake)).toBe(forwards + 1);
    });

    it("#3973: a Forget pressed while Connect again waits for a phone's code answers busy, and Connect again goes on", async () => {
      const { box, fake, runtime } = await inUse();
      const held = Promise.withResolvers<void>();
      fake.say.phone = held.promise;
      const asked = ask(runtime);
      await asking(fake);
      const forwards = forwardsOf(fake);
      runtime.connectAgain();
      expect(await runtime.forgetHere()).toEqual({ state: "busy" });
      held.resolve();
      await asked;
      expect((await ended(runtime)).status).toBe("done");
      expect(keptOf(runtime)).toMatchObject({ name: "box", current: true });
      expect(forwardsOf(fake)).toBe(forwards + 1);
      expect(await box.devices()).toHaveLength(1);
    });

    it("#2225: makes each code asked for while another is being made, one after another", async () => {
      const { fake, runtime } = await inUse();
      const held = Promise.withResolvers<void>();
      fake.say.phone = held.promise;
      const first = ask(runtime);
      await asking(fake);
      const later = [ask(runtime), ask(runtime)];
      held.resolve();
      for (const code of await Promise.all([first, ...later]))
        expect(code).toMatchObject({ kind: "made" });
      expect(fake.calls.filter((call) => call === "phone")).toHaveLength(3);
    });

    for (const [what, stop] of [
      ["a Forget", (runtime) => runtime.forgetHere()],
      ["a switch back to this Mac", (runtime) => runtime.useMachine("this")],
    ] as const satisfies ReadonlyArray<
      readonly [string, (runtime: Awaited<ReturnType<typeof app>>) => Promise<unknown>]
    >)
      it(`#2225: gives up a code still waiting when ${what} comes, and lets it through`, async () => {
        const { fake, runtime } = await inUse();
        const held = Promise.withResolvers<void>();
        fake.say.phone = held.promise;
        const first = ask(runtime);
        await asking(fake);
        const waiting = ask(runtime);
        const stopped = stop(runtime);
        held.resolve();
        await first;
        expect(await waiting).toEqual({ kind: "failed" });
        await stopped;
        expect(keptOf(runtime)?.current ?? false).toBe(false);
        expect(fake.calls.filter((call) => call === "phone")).toHaveLength(1);
      });

    it("#2225: reconnects on Try now, pressed while a code is being made, once the code is made", async () => {
      const { fake, runtime } = await inUse({}, 60_000);
      const session = runtime.session({});
      onTestFinished(() => session.dispose());
      const held = Promise.withResolvers<void>();
      fake.say.phone = held.promise;
      const asked = ask(runtime);
      await asking(fake);
      await fake.drop();
      await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
      await session.apply({ type: "retry" });
      held.resolve();
      expect(await asked).toMatchObject({ kind: "made" });
      await onMachine(runtime);
      expect(forwardsOf(fake)).toBe(2);
    });

    it("is in no state, store or log line", async () => {
      const said: string[] = [];
      for (const method of ["log", "info", "warn", "error", "debug"] as const)
        vi.spyOn(console, method).mockImplementation((...args) => void said.push(args.join(" ")));
      const { path, runtime } = await inUse();
      const states: string[] = [];
      runtime.client.store.subscribe(() => states.push(JSON.stringify(runtime.client.state)));
      expect(await ask(runtime)).toMatchObject({ kind: "made" });
      expect(await ask(runtime, true)).toMatchObject({ kind: "made" });
      const sealed = readFileSync(path);
      const opened = await fakeBox().decrypt(sealed);
      for (const text of [...states, JSON.stringify(runtime.client.state), opened, ...said])
        expect(text).not.toContain(PHONE_CODE);
      expect(sealed.toString("latin1")).not.toContain(PHONE_CODE);
    });
  });

  it("keeps the session through a restart, sealed, and connects again by itself", async () => {
    const { local, box, fake, path, runtime } = await inUse();
    await runtime.close();

    const again = await app(local, fake.transport, sealedMachineStore(path, fakeBox()));
    const { connection } = await onMachine(again);
    expect(connection.computer).toBe("box");
    await until(again.client.store, (state) => botNames(state).join() === "Ada");
    expect(await box.devices()).toHaveLength(1);
  });
});

describe("#3744 #3772: the machine's engine restarting with the forward up", () => {
  /**
   * In use on a box with Ada, whose update program restarts its engine on the same home and port,
   * back once `back` resolves, with the forward up all along. Each dial of the machine is counted,
   * and when it went (`at`); one made while `away.held` goes nowhere, as one to an engine that
   * isn't back yet. `retryFirstMs` is the first of the usual waits, `restartRetryMs` the wait
   * between dials while it restarts, `giveUpMs` when the app stops trying over SSH.
   */
  async function updating({
    retryFirstMs = 20,
    restartRetryMs = 20,
    giveUpMs,
  }: { retryFirstMs?: number; restartRetryMs?: number; giveUpMs?: number } = {}) {
    const local = await thisMac();
    const back = Promise.withResolvers<void>();
    const box = await engineBox({
      update: () => {
        void box.restart(back.promise);
        return new Promise(() => {});
      },
    });
    await seedBox(box.owner);
    const fake = boxTransport(box, {});
    const away = { held: false, dials: 0, at: [] as number[] };
    const nowhere = join(tempDir("gone-"), "e.sock");
    const store = sealedMachineStore(join(tempDir("kept-"), "machine"), fakeBox());
    const dial = (socketPath: string, url: string) => {
      away.dials += 1;
      away.at.push(performance.now());
      return throughSocket(away.held ? nowhere : socketPath, url);
    };
    const runtime = await app(
      local,
      fake.transport,
      store,
      retryFirstMs,
      dial,
      restartRetryMs,
      undefined,
      undefined,
      giveUpMs,
    );
    runtime.add("box");
    expect((await ended(runtime)).status).toBe("done");
    await onMachine(runtime);
    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    const owner = createEngineSession(box.owner);
    onTestFinished(() => owner.dispose());
    return { box, fake, runtime, session, owner, away, back };
  }
  /** Waits for `count` more dials of the machine. */
  const dials = async (away: { dials: number }, count: number) => {
    const from = away.dials;
    while (away.dials < from + count) await pause(10);
  };
  const said = (state: ClawtrateState, key: string) =>
    state.transcripts[key]?.items.map((item) => [item.role, item.blocks[0]]);

  it("dials again through the forward it holds until the engine is back, then the chat, the bots and the open task are current with no press", async () => {
    const { box, fake, runtime, session, owner, away, back } = await updating();
    const ada = runtime.client.state.bots[0]!.id;
    const chat = botMainConversation(ada, runtime.client.state.tasksByBot[ada] ?? []).key;
    const { key: task } = await session.apply({ type: "newTask", botId: ada, label: "Seed order" });
    await session.apply({ type: "openSession", key: chat });
    await session.apply({ type: "openSession", key: task });

    await session.apply({ type: "updateEngine", now: true });
    await until(runtime.client.store, (state) => state.engineUpdate?.phase === "restarting");
    // Away: each dial fails, and another follows by itself, through the same forward.
    away.held = true;
    await dials(away, 3);
    expect(runtime.client.state.connection.status).not.toBe("connected");
    back.resolve();

    // Back, and another app changes the bots, the chat and the task before this one is in.
    await until(box.owner.store, (state) => state.connection.status === "connected");
    await owner.apply({
      type: "createBot",
      name: "Grace",
      avatar: null,
      account: null,
      provider: "codex",
      model: "",
      effort: null,
      job: "Keeps the seed list.",
      stamp: stampOf(box.owner.state),
    });
    for (const key of [chat, task]) {
      await owner.apply({ type: "openSession", key });
      await owner.apply({ type: "sendMessage", key, text: "Hi", mode: "auto", attachmentIds: [] });
      await until(
        box.owner.store,
        (state) => state.transcripts[key]?.runs[0]?.state === "completed",
      );
    }

    // The next dial is let in, with nothing pressed and no new SSH connection, and catches up.
    away.held = false;
    await onMachine(runtime);
    await until(
      runtime.client.store,
      (state) =>
        botNames(state).join() === "Ada,Grace" &&
        [chat, task].every(
          (key) =>
            state.transcripts[key]?.behind === undefined &&
            state.transcripts[key]?.runs[0]?.state === "completed",
        ),
    );
    expect(forwardsOf(fake)).toBe(1);
    expect(said(runtime.client.state, chat)).toEqual(said(box.owner.state, chat));
    expect(said(runtime.client.state, task)).toEqual(said(box.owner.state, task));
    expect(said(runtime.client.state, task)).toHaveLength(2);
    expect(runtime.client.state.engineUpdate?.phase).toBe("rolled-back");
  });

  it("keeps dialling the machine after a switch to this Mac's bot while a dial waits, and its home comes back with this Mac in focus", async () => {
    const { fake, runtime, session, away, back } = await updating({ restartRetryMs: 1_000 });
    const ssh = runtime.client.state.botHomeId!;
    const local = runtime.client.state.botHomes!.find((home) => home.kind === "here")!;
    away.held = true;
    await session.apply({ type: "updateEngine", now: true });
    await until(runtime.client.store, (state) => state.engineUpdate?.phase === "restarting");
    // A dial waits a second: this Mac's bot is chosen meanwhile.
    expect(runtime.useBotHome(local.id)).toBe(true);
    away.held = false;
    back.resolve();
    // The machine's home is back by itself, through the same forward, and this Mac stays in focus.
    await until(
      runtime.client.store,
      (state) => state.botHomes?.find((home) => home.id === ssh)?.connected,
    );
    expect(runtime.client.state.botHomeId).toBe(local.id);
    expect(forwardsOf(fake)).toBe(1);
  });

  it("dials at the restart's pace no more once its wait ends, though a dial was already waiting", async () => {
    // The usual waits begin at a minute here: none of them is due in this test's time.
    const { runtime, session, away } = await updating({
      retryFirstMs: 60_000,
      restartRetryMs: 500,
    });
    away.held = true;
    // The client's restart wait, held here to end it at once; every other wait as it is.
    const real = globalThis.setTimeout;
    let endWait: (() => void) | null = null;
    const held = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      ms?: number,
    ) => {
      if (ms !== RESTART_WAIT_MS) return real(run, ms);
      endWait = run;
      return real(() => {}, ms).unref();
    }) as never);
    onTestFinished(() => held.mockRestore());
    await session.apply({ type: "updateEngine", now: true });
    await until(runtime.client.store, (state) => state.engineUpdate?.phase === "restarting");
    held.mockRestore();
    expect(endWait).not.toBeNull();
    // A dial waits half a second; the restart's wait ends first.
    const from = away.dials;
    endWait!();
    expect(runtime.client.state.engineUpdate).toMatchObject({
      phase: "failed",
      reason: "not-running",
    });
    // Three times the dial's wait: it never came, and the usual waits take over from the first.
    await pause(1_500);
    expect(away.dials).toBe(from);
  });

  it("#5984: goes on trying over SSH while the engine restarts on its update, past the time an ordinary wait ends, and gives up once the restart's own wait is over", async () => {
    const { fake, runtime, session } = await updating({ giveUpMs: 0 });
    const waits = heldWaits(RESTART_WAIT_MS);
    await session.apply({ type: "updateEngine", now: true });
    await until(runtime.client.store, (state) => state.engineUpdate?.phase === "restarting");
    // SSH goes too: each try over it fails, and an ordinary wait would end at the first.
    fake.say.down = true;
    await fake.drop();
    await until(runtime.client.store, (state) => (state.connection.wait?.failed ?? 0) >= 3);
    expect(runtime.client.state.connection.wait?.gaveUp).toBeUndefined();
    expect(runtime.client.state.engineUpdate).toEqual({ phase: "restarting" });
    waits.pass(RESTART_WAIT_MS);
    expect(runtime.client.state.engineUpdate).toMatchObject({
      phase: "failed",
      reason: "not-running",
    });
    await until(
      runtime.client.store,
      (state) => state.connection.wait?.gaveUp?.why === "unreachable",
    );
  });

  it("dials again through the forward it holds on the usual waits after an ordinary restart, and is back with no press", async () => {
    const { box, fake, runtime, away } = await updating();
    const from = away.dials;
    const back = Promise.withResolvers<void>();
    const dropped = Date.now();
    const restarted = box.restart(back.promise);
    await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
    // The wait begins at the drop.
    expect(runtime.client.state.connection.wait?.since).toBeGreaterThanOrEqual(dropped);
    await dials(away, 4);
    expect(runtime.client.state.engineUpdate).toBeUndefined();
    // Each wait at least doubles the one before, from the first: a slower runner only lengthens them.
    const gaps = away.at
      .slice(from, from + 4)
      .map((at, i, all) => (i === 0 ? 0 : at - all[i - 1]!));
    for (const [i, gap] of gaps.entries())
      if (i > 0) expect(gap).toBeGreaterThanOrEqual(20 * 2 ** i - 2);
    back.resolve();
    await restarted;
    // In at a later dial, through the same forward: no new SSH connection, nothing pressed.
    await onMachine(runtime);
    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
    expect(forwardsOf(fake)).toBe(1);
  });

  it("#3873: dials again through the forward it holds after a Retry that Tailscale's check held unanswered, and is back with no press", async () => {
    // The check outlasts the app's own tries, as its ten minutes do.
    const { box, fake, runtime, away } = await updating({ giveUpMs: 0 });
    const back = Promise.withResolvers<void>();
    const restarted = box.restart(back.promise);
    await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
    const answered = Promise.withResolvers<"approved" | "expired">();
    fake.say.check = {
      link: "https://login.tailscale.com/a/0example1",
      answered: answered.promise,
    };
    const id = runtime.client.state.botHomeId!;
    await runtime.retryBotHome(id);
    await until(
      runtime.client.store,
      (state) => state.connection.machine?.check?.state === "waiting",
    );
    // The dial that was due meanwhile met the try under way, and nobody answers the check.
    await pause(200);
    answered.resolve("expired");
    await until(runtime.client.store, () => runtime.tries(id)?.goOn === false);
    await dials(away, 1);
    back.resolve();
    await restarted;
    await onMachine(runtime);
    expect(forwardsOf(fake)).toBe(1);
  });

  it("reconnects at once on Retry now after an ordinary restart, not waiting for the next dial", async () => {
    // The usual waits begin at a minute here: only the press brings it back in this test's time.
    const { box, fake, runtime, session, away } = await updating({ retryFirstMs: 60_000 });
    await box.restart();
    await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
    // Try now connects over SSH again, and the box's answers come from its engine through its
    // owner's client: once that is back, as the box's own programs are once its engine is.
    await until(box.owner.store, (state) => state.connection.status === "connected");
    const from = away.dials;
    await session.apply({ type: "retry" });
    await onMachine(runtime);
    expect(away.dials).toBeGreaterThan(from);
    expect(forwardsOf(fake)).toBe(2);
  });

  it("reconnects over a new SSH connection when the forward itself drops, as before", async () => {
    const { fake, runtime } = await updating();
    await fake.drop();
    await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
    await onMachine(runtime);
    expect(forwardsOf(fake)).toBe(2);
    expect(fake.calls).toContain("close");
  });

  it("dials again after its engine goes while the machine of a new SSH connection is being saved, with no press", async () => {
    const gated = gatedStore();
    const { box, fake, runtime } = await onBoxWith(gated.store, {});
    // The forward drops, and the SSH try that follows waits on saving the machine.
    const saved = Promise.withResolvers<void>();
    gated.gate = saved.promise;
    gated.saving = Promise.withResolvers<void>();
    await fake.drop();
    await gated.saving.promise;
    // Its new client is in; then its engine goes and is back, while the save still waits.
    await onMachine(runtime);
    const back = Promise.withResolvers<void>();
    const restarted = box.restart(back.promise);
    await until(runtime.client.store, (state) => state.connection.status === "reconnecting");
    // Ten times the first of the usual waits: the dial due meanwhile met the try under way.
    await pause(200);
    back.resolve();
    await restarted;
    gated.gate = null;
    saved.resolve();
    // Once the try is done, the client still waiting is dialled through the same forward.
    await onMachine(runtime);
    await until(runtime.client.store, (state) => botNames(state).join() === "Ada");
    expect(forwardsOf(fake)).toBe(2);
  });
});

describe("a computer this one never signed in to", () => {
  const stopOf = (runtime: Awaited<ReturnType<typeof app>>) => {
    const run = runOf(runtime.client.state);
    return run?.results.connect ?? run?.results.reach;
  };
  /** Until the run after `before` ended: a yes starts one of its own. */
  const next = (runtime: Awaited<ReturnType<typeof app>>, before: MachineRun) =>
    until(runtime.client.store, (state) => {
      const run = runOf(state);
      return run !== null && run.status !== "running" && run.results !== before.results && run;
    });
  /** The one line for a person who knows why: it forgets that name's key, and accepts none. */
  const CHANGED = {
    state: "ssh-failed",
    hostKey: true,
    forget: "ssh-keygen -R box.example -f ~/.ssh/known_hosts",
  };
  const print = (word: string) => hostKey(word).key.fingerprint;

  it("#5442: stops at its key, keeps nothing, and goes on once the person said yes to that very key", async () => {
    const { runtime, fake } = await added({ shows: "one" });
    expect(runtime.add("box", "w1")).toEqual({ state: "started" });
    const run = await ended(runtime);
    expect(run).toMatchObject({ name: "box", step: "connected", status: "stopped", by: "w1" });
    expect(shownKeyOf(run)).toEqual(hostKey("one").key);
    expect(fake.kept).toEqual([]);
    expect(fake.calls).toEqual(["true", "key"]);
    // The windows are told its kind and fingerprint, never the line the host holds.
    expect(JSON.stringify(runtime.client.state)).not.toContain(hostKey("one").line.split(" ")[2]);

    expect(runtime.add("box", "w1", print("one"))).toEqual({ state: "started" });
    expect((await next(runtime, run)).status).toBe("done");
    expect(fake.kept).toEqual([hostKey("one").line]);
    await onMachine(runtime);
    expect(fake.calls.filter((call) => call === "key")).toHaveLength(1);
  });

  it("#5442: goes no further when another key answers right after the one shown", async () => {
    const { runtime, fake } = await added({ shows: "one", thenShows: "two" });
    runtime.add("box", "w1");
    const run = await ended(runtime);
    expect(shownKeyOf(run)).toEqual(hostKey("one").key);
    runtime.add("box", "w1", print("one"));
    const stopped = await next(runtime, run);
    // The key shown is the one kept, and the other one is refused: a stop, and nothing to say yes to.
    expect(fake.kept).toEqual([hostKey("one").line]);
    expect(stopOf(runtime)).toEqual(CHANGED);
    expect(shownKeyOf(stopped)).toBeNull();
    expect(fake.calls).not.toContain("look");
    runtime.add("box", "w1", print("two"));
    await next(runtime, stopped);
    expect(fake.kept).toEqual([hostKey("one").line]);
    expect(stopOf(runtime)).toEqual(CHANGED);
  });

  it("#5442: keeps nothing for a yes to any key but the one that name's last run stopped at", async () => {
    const { runtime, fake } = await added({ shows: "one" });
    // Before any was shown.
    runtime.add("box", "w1", print("one"));
    let run = await ended(runtime);
    expect(shownKeyOf(run)).toEqual(hostKey("one").key);
    expect(fake.kept).toEqual([]);
    // Another key's, and that key's for another name.
    for (const [name, yes] of [
      ["box", print("two")],
      ["sam@box", print("one")],
    ] as const) {
      runtime.add(name, "w1", yes);
      run = await next(runtime, run);
      expect(shownKeyOf(run)).toEqual(hostKey("one").key);
      expect(fake.kept).toEqual([]);
    }
    // And one shown before the latest run read the key again.
    fake.say.shows = "two";
    runtime.add("box", "w1", print("one"));
    run = await next(runtime, run);
    expect(shownKeyOf(run)).toEqual(hostKey("two").key);
    expect(fake.kept).toEqual([]);
  });

  it("#5442: does one press's work for two, and one computer's at a time", async () => {
    const reading = Promise.withResolvers<void>();
    const { runtime, fake } = await added({ shows: "one", reading: reading.promise });
    expect(runtime.add("box", "w1")).toEqual({ state: "started" });
    // A second computer, from another window, while the first one's key is read.
    expect(runtime.add("mini", "w2")).toEqual({ state: "busy" });
    reading.resolve();
    const first = await ended(runtime);
    expect(first).toMatchObject({ name: "box", by: "w1" });
    // Then the second: its key is the one in question, and the first one's yes comes too late.
    runtime.add("mini", "w2");
    const second = await next(runtime, first);
    expect(second).toMatchObject({ name: "mini", by: "w2" });
    runtime.add("box", "w1", print("one"));
    const again = await next(runtime, second);
    expect(again.name).toBe("box");
    expect(shownKeyOf(again)).toEqual(hostKey("one").key);
    expect(fake.kept).toEqual([]);
    // Connect pressed twice: one run, one line.
    expect(runtime.add("box", "w1", print("one"))).toEqual({ state: "started" });
    expect(runtime.add("box", "w1", print("one"))).toEqual({ state: "busy" });
    expect((await next(runtime, again)).status).toBe("done");
    expect(fake.kept).toEqual([hostKey("one").line]);
  });

  it("#5442: says so when its key couldn't be read, or couldn't be kept, and signs in to nothing", async () => {
    const { runtime, fake } = await added({ shows: "one", unwritable: true });
    runtime.add("box", "w1");
    const run = await ended(runtime);
    runtime.add("box", "w1", print("one"));
    const stopped = await next(runtime, run);
    expect(stopOf(runtime)).toEqual({ state: "host-unknown", why: "unsaved" });
    expect(fake.calls).toEqual(["true", "key"]);
    // It went away between the refusal and the reading.
    delete fake.say.unwritable;
    const read = fake.transport.newKey;
    fake.transport.newKey = async () => null;
    runtime.add("box", "w1");
    await next(runtime, stopped);
    expect(stopOf(runtime)).toEqual({ state: "host-unknown", why: "unread" });
    fake.transport.newKey = read;
  });

  it("#5442: asks a bot's own add nothing: it reads no key, and keeps none", async () => {
    const { runtime, fake } = await added({ shows: "one" });
    const run = await runtime.addStaying("box", new AbortController().signal);
    expect(run).toMatchObject({ status: "stopped" });
    expect(stopOf(runtime)).toEqual({ state: "host-unknown" });
    expect(fake.calls).toEqual(["true"]);
    expect(fake.kept).toEqual([]);
  });

  it("#5442: asks again for one already added whose key is gone, and is a clear stop for one that shows another", async () => {
    const { runtime, fake } = await inUse({}, 10_000);
    fake.say.shows = "one";
    await fake.drop();
    // Pressed by no window, as for a bot: nobody is asked, so its key isn't read.
    const added = runOf(runtime.client.state)!;
    runtime.connectAgain();
    const quiet = await next(runtime, added);
    expect(stopOf(runtime)).toEqual({ state: "host-unknown" });
    expect(fake.calls).not.toContain("key");
    runtime.connectAgain(undefined, "w1");
    const run = await next(runtime, quiet);
    expect(run).toMatchObject({ again: true, by: "w1", status: "stopped" });
    expect(shownKeyOf(run)).toEqual(hostKey("one").key);
    runtime.connectAgain(undefined, "w1", print("one"));
    expect((await next(runtime, run)).status).toBe("done");
    expect(fake.kept).toEqual([hostKey("one").line]);

    fake.say.shows = "two";
    await fake.drop();
    const before = runOf(runtime.client.state)!;
    runtime.connectAgain(undefined, "w1");
    const other = await next(runtime, before);
    expect(stopOf(runtime)).toEqual(CHANGED);
    expect(shownKeyOf(other)).toBeNull();
    expect(fake.kept).toEqual([hostKey("one").line]);
  });
});

describe("#5412: the machine's engine updated over SSH", () => {
  /** No program can listen on it, so a forward there ends as it is dialled. */
  const NOBODY = 0;
  const OLD = "0.2.60";
  const NEW = "0.3.0";
  /** In use on a box whose engine is on `OLD`, and whose update ends as the test says. */
  async function tooOld(from = OLD) {
    const engine = { version: from };
    /** What each new connection's list of chats waits for. */
    let list = Promise.resolve();
    const store = sealedMachineStore(join(tempDir("kept-"), "machine"), fakeBox());
    const asks = { type: "ask", id: "q", kind: "question", prompt: "Which bed?" } as const;
    const made = await onBoxWith(
      store,
      { version: () => engine.version, list: () => list },
      new Map([["codex", new ScriptedAgent({ turns: [[asks]] })]]),
    );
    const { runtime, fake, box } = made;
    await until(
      runtime.client.store,
      (state) => state.connection.serverVersion === from && chatsReadNow(state),
    );
    fake.calls.length = 0;
    const homeId = runtime.client.state.botHomeId!;
    const said = Promise.withResolvers<object | "cut">();
    fake.say.update = said.promise;
    const session = runtime.session({});
    onTestFinished(() => session.dispose());
    return {
      ...made,
      ...{ homeId, said, session, engine },
      /** `stops`: the card named the bots at work. */
      press: (id = homeId, stops?: true) =>
        answerMachineCommand(
          { type: "machineUpdateEngine", homeId: id, ...(stops && { stops }) },
          runtime,
          () => true,
          noOpen,
        ),
      update: () => runtime.client.state.engineUpdate,
      shows: (pick: (update: ClawtrateState["engineUpdate"]) => boolean) =>
        until(runtime.client.store, (state) => pick(state.engineUpdate) && state),
      runs: (count: number) =>
        vi.waitFor(() =>
          expect(fake.calls.filter((call) => call.startsWith("update"))).toHaveLength(count),
        ),
      /** Ada starts to work on something, and asks: she waits for the answer. */
      async works() {
        const ada = runtime.client.state.bots[0]!.id;
        const { key } = botMainConversation(ada, runtime.client.state.tasksByBot[ada] ?? []);
        const hi = { type: "sendMessage", text: "Hi", mode: "auto" } as const;
        await session.apply({ type: "openSession", key });
        await session.apply({ ...hi, key, attachmentIds: [] });
        await until(runtime.client.store, ({ tasksByBot }) =>
          tasksByBot[ada]?.some(({ status }) => status === "waiting"),
        );
      },
      /** Its connection goes, and it is connected again, its list of chats held until `read`. */
      async again(read = Promise.resolve()) {
        list = read;
        const { store } = runtime.client;
        const went = until(store, ({ connection }) => connection.status !== "connected");
        await fake.drop();
        await went;
        await onMachine(runtime);
      },
      /** The update there restarts the engine, on `version`. */
      async restart(version: string) {
        await box.restart(() => void (engine.version = version));
      },
    };
  }

  it("looks that it is the engine it knows, runs its update once however often it is pressed, and says the version it came back on", async () => {
    const { fake, runtime, press, update, shows, runs, restart, said, session } = await tooOld();
    await press();
    await press();
    expect(update()).toEqual({ phase: "updating", stopsBots: true });
    await runs(1);
    await press();
    // Its own connection there stays as it was: the look has one of its own, which is closed first.
    expect(fake.calls).toEqual(["status", "forward", "close", "update-waits"]);
    expect(runtime.client.state.connection.status).toBe("connected");
    await restart(NEW);
    said.resolve({ updated: true, from: OLD, to: NEW });
    await shows((each) => each?.phase === "updated");
    expect(update()).toEqual({ phase: "updated", from: OLD, to: NEW });
    // The home's own row says the same, and once it was said it is put away.
    expect(runtime.client.state.botHomes?.find((home) => home.current)?.engineUpdate).toEqual(
      update(),
    );
    await session.apply({ type: "dismissEngineUpdate" });
    expect(update()).toBeUndefined();
    await runs(1);
  });

  it("outlives a connection cut in the middle: it is still under way on the new connection, and ends by what that shows", async () => {
    const { fake, runtime, press, update, shows, runs, restart, said } = await tooOld();
    const waits = heldWaits(STAYS_MS);
    await press();
    await runs(1);
    // The network goes: the forward and the command's own connection with it.
    const [forward] = fake.forwards;
    await forward!.front.close();
    forward!.end();
    said.resolve("cut");
    await shows((each) => each?.phase === "restarting");
    await onMachine(runtime);
    await shows((each) => each?.phase === "updating");
    await press();
    await restart(NEW);
    await until(runtime.client.store, (state) => state.connection.serverVersion === NEW);
    expect(update()).toEqual({ phase: "restarting" });
    await vi.waitFor(() => {
      waits.pass(STAYS_MS);
      expect(update()).toEqual({ phase: "updated", from: OLD, to: NEW });
    });
    await runs(1);
  });

  it("runs nothing where another engine answers, by its id or by the key kept for it", async () => {
    const byId = await tooOld();
    byId.fake.say.engineId = "0b7c4f2e-9a1d-4c3b-8e5f-6a7b8c9d0e1f";
    await byId.press();
    const other = { phase: "failed", reason: "not-connected", asked: true, ssh: "other" };
    await byId.shows((each) => each?.phase === "failed");
    expect(byId.update()).toEqual(other);
    await byId.runs(0);

    // The same id said over SSH, at an engine that can't show the key.
    const local = await thisMac();
    const box = await engineBox();
    const key = box.owner.engineKey!;
    const fake = boxTransport(box, { key });
    const store = sealedMachineStore(join(tempDir("kept-"), "machine"), fakeBox());
    const none = undefined;
    const runtime = await app(local, fake.transport, store, 20, none, none, none, none, none, true);
    runtime.add("box");
    expect((await ended(runtime)).status).toBe("done");
    await onMachine(runtime);
    await until(runtime.client.store, chatsReadNow);
    expect((await store.load())?.key).toBe(key);
    const press = () => runtime.updateEngine(runtime.client.state.botHomeId!, false);
    const over = async () =>
      (
        await until(
          runtime.client.store,
          (state) => state.engineUpdate?.phase !== "updating" && state,
        )
      ).engineUpdate;
    fake.say.update = Promise.resolve({ refused: "busy" });
    const stranger = await engineBox();
    // An engine answers only to its own port's name, so the stranger is dialled by its own.
    fake.say.leadsTo = fake.say.port = stranger.engine.port;
    press();
    expect(await over()).toEqual(other);
    expect(fake.calls).not.toContain("update-waits");
    // A forward that drops shows nothing: nobody else is known to answer there.
    delete fake.say.port;
    fake.say.leadsTo = NOBODY;
    press();
    expect(await over()).toEqual({ ...other, ssh: "no-answer" });
    expect(fake.calls).not.toContain("update-waits");
    // The one it knows shows it.
    delete fake.say.leadsTo;
    press();
    expect(await over()).toMatchObject({ reason: "busy", ssh: "ran" });
    expect(fake.calls).toContain("update-waits");
  });

  it("says whether signing in failed or no answer came, with nothing run, and trying again goes over SSH again", async () => {
    const { fake, press, update, shows, runs, said } = await tooOld();
    const failed = { phase: "failed", reason: "not-connected", asked: true };
    for (const [say, ssh] of [
      [{ down: "Permission denied (publickey).\n" }, "sign-in"],
      [{ down: "Host key verification failed.\n" }, "sign-in"],
      [{ down: true }, "no-answer"],
      [{ stopped: true }, "no-answer"],
      [{ port: 0 }, "no-answer"],
    ] as const) {
      Object.assign(fake.say, say);
      await press();
      await shows((each) => each?.phase === "failed");
      expect(update(), JSON.stringify(say)).toEqual({ ...failed, ssh });
      for (const key of Object.keys(say)) delete fake.say[key as keyof typeof fake.say];
    }
    await runs(0);
    // Another app's update holds the engine's one place for it.
    said.resolve({ refused: "busy" });
    await press();
    await shows((each) => each?.phase === "failed" && each.reason === "busy");
    expect(update()).toEqual({ phase: "failed", reason: "busy", asked: true, ssh: "ran" });
    await runs(1);
  });

  it("runs nothing when a bot started since the card was drawn, and asks again", async () => {
    const { fake, press, update, shows, runs, works } = await tooOld();
    const holding = Promise.withResolvers<void>();
    fake.say.hold = holding.promise;
    await press();
    await vi.waitFor(() => expect(fake.calls).toContain("forward"));
    await works();
    expect(update()).toMatchObject({ phase: "updating" });
    holding.resolve();
    // The engine's own state counts again, so the card names the bot now.
    await shows((each) => each?.phase !== "updating");
    expect(update()).toBeUndefined();
    await runs(0);
    // The person was told whom it stops.
    await press(undefined, true);
    await runs(1);
    expect(fake.calls).toContain("update");
    expect(update()).toEqual({ phase: "updating", stopsBots: true });
  });

  it("#5589: runs nothing before the chats were read on this connection, and names the bot at work once they are", async () => {
    const { press, update, shows, runs, works, again, runtime } = await tooOld();
    await works();
    const read = Promise.withResolvers<void>();
    await again(read.promise);
    await press();
    await shows((each) => each?.phase !== "updating");
    expect(update()).toBeUndefined();
    await runs(0);
    read.resolve();
    await until(runtime.client.store, chatsReadNow);
    expect(botsAtWork(runtime.client.state)).toBe(true);
    await press(undefined, true);
    await runs(1);
  });

  it("#5589: runs nothing when it was connected again since the press, and does on the next one", async () => {
    const { fake, press, update, shows, runs, again, runtime } = await tooOld();
    const looking = Promise.withResolvers<void>();
    fake.say.hold = looking.promise;
    await press();
    await vi.waitFor(() => expect(fake.calls).toContain("forward"));
    delete fake.say.hold;
    await again();
    await until(runtime.client.store, chatsReadNow);
    looking.resolve();
    await shows((each) => each?.phase !== "updating");
    expect(update()).toBeUndefined();
    await runs(0);
    await press();
    await runs(1);
  });

  it.each([
    ["on 0.2.192, that can't wait", "0.2.192", undefined, true],
    ["on 0.2.193, that waits", "0.2.193", undefined, false],
    ["on 0.2.193, asked to stop them", "0.2.193", true, true],
  ] as const)(
    "says that bots starting now are stopped only of an engine that can't wait for them: %s",
    async (_, from, stops, stopsBots) => {
      const { press, update, runs, fake } = await tooOld(from);
      await press(undefined, stops);
      await runs(1);
      expect(update()).toEqual({ phase: "updating", ...(stopsBots && { stopsBots }) });
      expect(fake.calls.at(-1)).toBe(stops ? "update" : "update-waits");
    },
  );

  it("puts away how it ended once the engine was updated another way", async () => {
    const { press, update, shows, restart, said, runtime } = await tooOld();
    said.resolve({ refused: "no-feed" });
    await press();
    await shows((each) => each?.phase === "failed");
    // The same engine again changes nothing about it.
    await restart(OLD);
    await onMachine(runtime);
    expect(update()).toMatchObject({ reason: "no-feed" });
    await restart(NEW);
    await until(runtime.client.store, (state) => state.connection.serverVersion === NEW);
    expect(update()).toBeUndefined();
  });

  /** Its update gave up on both versions: no engine runs there until `back`, on `version` then. */
  async function neither() {
    const made = await tooOld();
    const { box, engine, fake, press, runs, said, shows } = made;
    await press();
    await runs(1);
    const away = Promise.withResolvers<void>();
    const restarted = box.restart(away.promise);
    await shows((each) => each?.phase === "restarting");
    fake.say.stopped = true;
    said.resolve({ refused: "not-running" });
    await shows((each) => each?.phase === "failed");
    fake.calls.length = 0;
    onTestFinished(async () => {
      away.resolve();
      await restarted;
    });
    return {
      ...made,
      /** What the update there says the next time. */
      says(): (said: object | "cut") => void {
        const next = Promise.withResolvers<object | "cut">();
        fake.say.update = next.promise;
        return next.resolve;
      },
      async back(version: string) {
        engine.version = version;
        delete fake.say.stopped;
        away.resolve();
        await restarted;
      },
    };
  }
  const DOWN = { phase: "failed", reason: "not-running", asked: true, ssh: "down" };

  it("says that neither version started, and that it went back once the old one answers after all", async () => {
    const { update, shows, back } = await neither();
    expect(update()).toEqual(DOWN);
    await back(OLD);
    await shows((each) => each?.phase === "rolled-back");
  });

  it("tries again with no engine there, by the same command once however often it is pressed, and says the version it came back on", async () => {
    const { fake, press, update, shows, runs, says, back } = await neither();
    const answers = says();
    await press();
    await press();
    expect(update()).toEqual({ phase: "updating" });
    await runs(1);
    await press();
    // Only SSH is needed: no forward to an engine, and the command that waits for bots.
    expect(fake.calls).toEqual(["status", "update-waits"]);
    answers({ updated: true, from: OLD, to: NEW });
    await shows((each) => each?.phase === "restarting");
    await back(NEW);
    await shows((each) => each?.phase === "updated");
    expect(update()).toEqual({ phase: "updated", from: OLD, to: NEW });
    await runs(1);
  });

  it("is as it was when neither version starts again, and can be tried once more, also after another failure", async () => {
    const { fake, press, update, shows, runs, says } = await neither();
    let count = 0;
    for (const [answer, state] of [
      [{ refused: "not-running" }, DOWN],
      // It is on the newest one already, and that doesn't run.
      [{ updated: false, current: OLD }, DOWN],
      [{ refused: "busy" }, { ...DOWN, reason: "busy", ssh: "ran" }],
      [{ refused: "not-running" }, DOWN],
    ] as const) {
      const answers = says();
      await press();
      expect(update()).toEqual({ phase: "updating" });
      await runs(++count);
      answers(answer);
      await shows((each) => each?.phase === "failed");
      expect(update()).toEqual(state);
    }
    // SSH doesn't get in: nothing is run, and the next press goes on from there.
    fake.say.down = "Permission denied (publickey).\n";
    await press();
    await shows((each) => each?.phase === "failed");
    expect(update()).toEqual({ ...DOWN, reason: "not-connected", ssh: "sign-in" });
    await runs(count);
    delete fake.say.down;
    says();
    await press();
    await runs(count + 1);
  });

  it("runs nothing on trying again once the engine it knows answers there: that one's state counts", async () => {
    const { fake, press, shows, runs } = await neither();
    delete fake.say.stopped;
    await press();
    await shows((each) => each === undefined);
    await runs(0);
  });

  it("runs nothing on trying again where another engine answers by then", async () => {
    const { fake, press, update, shows, runs } = await neither();
    delete fake.say.stopped;
    fake.say.engineId = "0b7c4f2e-9a1d-4c3b-8e5f-6a7b8c9d0e1f";
    await press();
    await shows((each) => each?.phase === "failed" && each.ssh !== "down");
    expect(update()).toEqual({ ...DOWN, reason: "not-connected", ssh: "other" });
    await runs(0);
  });

  it("#5484: cut off with neither version up, says so once status does twice, and looks no more once SSH asked who the person is until they press; a press over an update that still runs is refused there", async () => {
    const { box, fake, press, runs, runtime, said, session, shows, update } = await tooOld();
    const waits = heldWaits(RESTART_WAIT_MS, LOOK_AGAIN_MS);
    await press();
    await runs(1);
    const away = Promise.withResolvers<void>();
    const restarted = box.restart(away.promise);
    onTestFinished(async () => {
      away.resolve();
      await restarted;
    });
    await shows((each) => each?.phase === "restarting");
    said.resolve("cut");
    fake.say.stopped = true;
    // Tailscale's check: nobody pressed, so its page isn't shown, and the look says nothing.
    const link = "https://login.tailscale.com/a/made-up";
    const answered = Promise.withResolvers<"approved">();
    fake.say.check = { link, answered: answered.promise };
    fake.calls.length = 0;
    await vi.waitFor(() => {
      waits.pass(RESTART_WAIT_MS);
      expect(update()).toMatchObject({ phase: "failed", ssh: "ran" });
    });
    await vi.waitFor(() => expect(fake.calls).toEqual(["status"]));
    for (let turns = 0; turns < 50; turns += 1) {
      waits.pass(LOOK_AGAIN_MS);
      await new Promise(setImmediate);
    }
    expect(fake.calls).toEqual(["status"]);
    expect(runtime.checkLink()).toBeNull();
    // Try now: the page is the person's to answer, and no look asks beside it.
    await session.apply({ type: "retry" });
    await vi.waitFor(() => expect(runtime.checkLink()).toBe(link));
    for (let turns = 0; turns < 50; turns += 1) {
      waits.pass(LOOK_AGAIN_MS);
      await new Promise(setImmediate);
    }
    expect(fake.calls).toEqual(["status", "status"]);
    delete fake.say.check;
    answered.resolve("approved");
    await vi.waitFor(() => {
      waits.pass(LOOK_AGAIN_MS);
      expect(update()).toEqual(DOWN);
    });
    // It does run still, and holds the engine's lock.
    fake.say.update = Promise.resolve({ refused: "busy" });
    await press();
    await shows((each) => each?.phase === "failed" && each.reason === "busy");
    expect(fake.calls.filter((call) => call.startsWith("update"))).toEqual(["update-waits"]);
  });

  it("#5484: Connect again is a press too: the looks go on after one was asked for a sign-in", async () => {
    const { box, fake, homeId, press, runs, runtime, said, shows, update } = await tooOld();
    const waits = heldWaits(RESTART_WAIT_MS, LOOK_AGAIN_MS);
    await press();
    await runs(1);
    const away = Promise.withResolvers<void>();
    const restarted = box.restart(away.promise);
    onTestFinished(async () => {
      away.resolve();
      await restarted;
    });
    await shows((each) => each?.phase === "restarting");
    said.resolve("cut");
    fake.say.stopped = true;
    const link = "https://login.tailscale.com/a/made-up";
    fake.say.check = { link, answered: new Promise(() => {}) };
    fake.calls.length = 0;
    await vi.waitFor(() => {
      waits.pass(RESTART_WAIT_MS);
      expect(fake.calls).toEqual(["status"]);
    });
    delete fake.say.check;
    expect(runtime.connectAgain(homeId)).toEqual({ state: "started" });
    expect((await ended(runtime)).status).toBe("stopped");
    await vi.waitFor(() => {
      waits.pass(LOOK_AGAIN_MS);
      expect(update()).toEqual(DOWN);
    });
  });

  it.each([
    [
      "no room",
      { refused: "no-room", missing: 5 },
      {
        phase: "failed",
        reason: "failed",
        asked: true,
        detail: "no-room",
        missing: 5,
        ssh: "ran",
      },
    ],
    [
      "#8386: no room, with what is needed and what is free",
      { refused: "no-room", missing: 1, room: { needed: 3, free: 2 } },
      {
        phase: "failed",
        reason: "failed",
        asked: true,
        detail: "no-room",
        missing: 1,
        room: { needed: 3, free: 2 },
        ssh: "ran",
      },
    ],
    ["went back", { refused: "rolled-back" }, { phase: "rolled-back", version: OLD, ssh: "ran" }],
    [
      "neither runs",
      { refused: "not-running" },
      { phase: "failed", reason: "not-running", detail: "unfinished", asked: true, ssh: "ran" },
    ],
    [
      "nothing newer",
      { updated: false, current: OLD },
      { phase: "current", current: OLD, asked: true },
    ],
  ] as const)(
    "says why its update refused, and that it went back, as the update from the app does: %s",
    async (_, answer, state) => {
      const { press, update, shows, said } = await tooOld();
      said.resolve(answer);
      await press();
      await shows((each) => each?.phase !== "updating");
      expect(update()).toEqual(state);
    },
  );

  it("starts nothing on a machine it doesn't know, and lets go of the command once the machine is forgotten", async () => {
    const { fake, runtime, press, runs, homeId } = await tooOld();
    await press("home-gone");
    expect(fake.calls).toEqual([]);
    await press();
    await runs(1);
    const forgot = { type: "machineForget", homeId } as const;
    expect(await answerMachineCommand(forgot, runtime, () => true, noOpen)).toMatchObject({
      state: "removed",
    });
    expect(runtime.client.state.engineUpdate).toBeUndefined();
    await runs(1);
  });
});
