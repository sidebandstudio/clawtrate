// Bots on a machine reached over SSH: the app lists the person's machines, sets Clawtrate up on one
// through `@clawtrate/machines` a step at a time, and works with its bots through a forward of its
// own, one machine at a time, as it does with another computer. Over the other computer's runtime:
// while the machine is in use the windows see its engine, otherwise what that runtime shows.

import {
  createStore,
  type BridgePolicy,
  type BridgeSession,
  type ClawtrateState,
  type MachineCall,
  type MachineResult,
  type MachineRun,
  type Store,
} from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import {
  createEngineClient,
  DEVICE_SESSION_ENDED,
  ENGINE_SEND_LIMITS,
  engineUrl,
  handedForSave,
  type EngineClient,
  type EngineSocket,
  type PairedDevice,
} from "@clawtrate/engine-client";
import {
  connect,
  foundMachines,
  install,
  isName,
  keepRunning,
  look,
  reach,
  remove,
  shownCommands,
  type ConnectResult,
  type Looked,
  type StepId,
  type Transport,
} from "@clawtrate/machines";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { windowSession } from "./engine-runtime.ts";
import { throughSocket } from "./machine-socket.ts";
import { JOIN_WAIT_MS, REVOKE_WAIT_MS, type OtherComputerRuntime } from "./other-computer.ts";

/** What is kept of the machine: its name and this device's session on its engine. Nothing else. */
export type KeptMachine = { name: string; device: PairedDevice; current: boolean };

/** Where the kept machine lives between starts. */
export interface MachineStore {
  load(): Promise<KeptMachine | null>;
  save(kept: KeptMachine | null): Promise<void>;
}

const isKept = (value: unknown): value is KeptMachine => {
  const kept = value as Partial<KeptMachine> | null;
  return (
    typeof kept?.name === "string" &&
    isName(kept.name) &&
    typeof kept.device?.id === "string" &&
    typeof kept.device.token === "string" &&
    typeof kept.current === "boolean"
  );
};

/**
 * The kept machine sealed by the system's secure storage in one file of the app's data folder,
 * never in plain text, as the other computer's is. Without secure storage it is kept only while
 * the app runs.
 */
export function sealedMachineStore(path: string, box: SecretBox | null): MachineStore {
  let held: KeptMachine | null = null;
  let writes: Promise<void> = Promise.resolve();
  const sealed = async () => box !== null && (await box.available().catch(() => false));
  return {
    async load() {
      if (!(await sealed())) return held;
      try {
        const kept: unknown = JSON.parse(await box!.decrypt(await readFile(path)));
        return isKept(kept) ? kept : null;
      } catch {
        return null;
      }
    },
    // One write at a time, in the order asked; only the three fields, whatever else came along.
    save(kept) {
      held = kept;
      const write = async () => {
        if (!(await sealed())) return;
        if (kept === null) return rm(path, { force: true });
        const { name, device, current } = kept;
        const text = JSON.stringify({
          name,
          device: { id: device.id, token: device.token },
          current,
        });
        const next = `${path}.next`;
        await writeFile(next, await box!.encrypt(text), { mode: 0o600 });
        await rename(next, path);
      };
      const written = writes.then(write);
      writes = written.catch(() => {});
      return written;
    },
  };
}

export type MachinesOptions = {
  /** The other computer's runtime, over this computer's engine. */
  computers: OtherComputerRuntime;
  transport: Transport;
  store: MachineStore;
  /** The release's engine package that `install` takes, or null when this build has none. */
  pkg: unknown;
  /** The name this device gives the machine's engine. */
  deviceName: string;
  /** Dials an engine through a forward's socket (`throughSocket`). */
  open?: (socketPath: string, url: string) => EngineSocket;
  joinWaitMs?: number;
  revokeWaitMs?: number;
};

/** The runtime the windows use, and what only the host's own page may ask of it. */
export type MachinesRuntime = OtherComputerRuntime & {
  found(): ReturnType<typeof foundMachines>;
  /** Adds the machine named `name`; its progress is on `connection.machine.run`. */
  add(name: string): void;
  /** What a step runs on the run's machine, else the kept one's ("Show what runs"). */
  shown(step: string): string[];
  connectAgain(): void;
  /** This device let go there, then Clawtrate removed from the machine, then the machine forgotten here. */
  remove(): Promise<MachineResult>;
  useMachine(computer: "this" | "machine"): Promise<void>;
  /** Ends what runs on a machine and closes its forward: before the app quits. */
  close(): Promise<void>;
};

/** The forward a client dials through. */
type Held = { close(): Promise<void> };

export async function withMachines(options: MachinesOptions): Promise<MachinesRuntime> {
  const { computers, transport, store: kept$, pkg, deviceName } = options;
  const open = options.open ?? throughSocket;
  const joinWaitMs = options.joinWaitMs ?? JOIN_WAIT_MS;
  const revokeWaitMs = options.revokeWaitMs ?? REVOKE_WAIT_MS;
  let kept = await kept$.load();
  let run: MachineRun | null = null;
  /** The run's look, for what its install runs. */
  let looked: Looked | null = null;
  /** The machine's client and the forward it dials through, while the app uses or removes it. */
  let client: EngineClient | null = null;
  let forward: Held | null = null;
  /** One run at a time: adding, connecting again or removing. A switch away, a removal or a quit ends it. */
  let busy = false;
  let running: Promise<void> = Promise.resolve();
  let stopRun = new AbortController();

  const using = () => kept?.current === true && client !== null;

  /** What the windows see: the machine's engine while it is in use, else the other runtime's. */
  const shown = (): ClawtrateState => {
    const machine =
      kept === null && run === null
        ? null
        : { kept: kept && { name: kept.name, current: kept.current }, run };
    if (!using()) {
      const state = computers.client.state;
      return machine === null ? state : { ...state, connection: { ...state.connection, machine } };
    }
    const state = client!.state;
    const here = computers.client.state.connection;
    const name = kept!.name;
    return {
      ...state,
      connection: {
        ...state.connection,
        // Its engine, said by its name, and shown as the other computer is, before its welcome too.
        engine: true,
        computer: name,
        otherComputer: {
          name,
          host: name,
          current: true,
          here: here.otherComputer?.here ?? here.computer ?? "this computer",
        },
        ...(machine === null ? {} : { machine }),
      },
    };
  };
  const store: Store<ClawtrateState> = createStore(shown());
  const refresh = () => store.set(shown());
  computers.client.store.subscribe(refresh);
  let unfollow = (): void => {};
  const follow = () => {
    unfollow();
    unfollow = client?.store.subscribe(refresh) ?? (() => {});
    refresh();
  };

  /** Each window's session, moved on a switch. On the machine, Try now connects it again. */
  const sessions = new Set<{ inner: BridgeSession; policy: BridgePolicy }>();
  const sessionOf = (policy: BridgePolicy): BridgeSession => {
    if (!using()) return computers.session(policy);
    const session = windowSession(client!, policy, false);
    return {
      ...session,
      apply: (command) => {
        if (command.type !== "retry") return session.apply(command);
        connectAgain();
        return Promise.resolve(undefined as never);
      },
    };
  };
  const switched = () => {
    for (const held of sessions) {
      held.inner.dispose();
      held.inner = sessionOf(held.policy);
    }
    follow();
  };

  const keep = async (next: KeptMachine | null) => {
    kept = next;
    await kept$.save(next);
  };
  const note = (call: MachineCall, result: MachineResult) => {
    if (run !== null) run = { ...run, results: { ...run.results, [call]: { ...result } } };
    refresh();
  };
  const moveTo = (step: StepId) => {
    if (run !== null) run = { ...run, step };
    refresh();
  };

  const deviceClient = (device: PairedDevice, socketPath: string) =>
    createEngineClient({
      device,
      open: (url) => open(socketPath, url),
      reconnect: false,
      fileLimits: ENGINE_SEND_LIMITS,
    });

  /** Dials `url`: let in by `engineId`, refused as a session that engine ended, or anything else. */
  const joined = (next: EngineClient, url: string, engineId: string, signal: AbortSignal) =>
    new Promise<"in" | "ended" | "failed">((resolve) => {
      const end = (outcome: "in" | "ended" | "failed") => {
        clearTimeout(timer);
        signal.removeEventListener("abort", aborted);
        stop();
        resolve(outcome);
      };
      const aborted = () => end("failed");
      const stop = next.store.subscribe(() => {
        const { status, error, gatewayId } = next.state.connection;
        if (status === "connected") end(gatewayId === engineId ? "in" : "failed");
        else if (status === "error") end(error?.code === DEVICE_SESSION_ENDED ? "ended" : "failed");
        else if (status === "reconnecting") end("failed");
      });
      const timer = setTimeout(aborted, joinWaitMs);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) return aborted();
      void next.connect({ url }).catch(aborted);
    });

  /** Lets go of a session there, the revoke within the wait, then of its client and forward. */
  const letGo = async (was: EngineClient, deviceId: string, held: Held | null) => {
    if (was.state.connection.status === "connected") {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        was.call("device.revoke", { deviceId }).catch(() => {}),
        new Promise((done) => (timer = setTimeout(done, revokeWaitMs))),
      ]);
      clearTimeout(timer);
    }
    was.stop();
    await held?.close();
  };

  /**
   * Connects to the machine's engine over SSH, holds the forward, and lets a client in through it:
   * with this device's session there, else (or when that engine ended it, unless only removing)
   * with the code made for this connection, redeemed at once and then dropped. The machine's client
   * and forward are swapped only once it is in. Null when it is; else why not, in the package's words.
   */
  const link = async (
    name: string,
    signal: AbortSignal,
    why: "add" | "again" | "remove",
  ): Promise<MachineResult | null> => {
    const made = await connect(transport, name, { signal });
    if (made.state !== "connected") return made;
    // Nothing kept refers to `made`, which holds the code: only these.
    const { socketPath, engineId, ended } = made;
    const held: Held = { close: made.close };
    const url = engineUrl(`127.0.0.1:${made.enginePort}`);
    let device = kept?.name === name ? kept.device : null;
    let next: EngineClient | null = null;
    let pairs = device === null;
    if (device !== null) {
      next = deviceClient(device, socketPath);
      const outcome = await joined(next, url, engineId, signal);
      if (outcome !== "in") {
        next.stop();
        next = null;
        pairs = outcome === "ended" && why !== "remove";
      }
    }
    if (pairs) {
      let paired: PairedDevice | null = null;
      const pairing = createEngineClient({
        pair: { code: made.code, name: deviceName },
        onPaired: (given) => (paired = given),
        open: (address) => open(socketPath, address),
        reconnect: false,
        fileLimits: ENGINE_SEND_LIMITS,
      });
      if ((await joined(pairing, url, engineId, signal)) === "in" && paired !== null) {
        next = pairing;
        device = paired;
      } else pairing.stop();
    }
    if (next === null || device === null || signal.aborted) {
      next?.stop();
      await held.close();
      // The package's own words for a code that didn't let this device in.
      const failed: ConnectResult = { state: "connect-failed", at: "pair" };
      return failed;
    }
    // A forward that drops is closed; the client then waits for Connect again.
    const dropped = () => {
      if (forward !== held) return;
      forward = null;
      void held.close();
    };
    void ended.then(dropped, dropped);
    const before = { client, forward, kept };
    client = next;
    forward = held;
    // One machine: a new one takes the last one's place, which is let go there.
    if (before.client !== null && before.kept !== null && before.kept.name !== name)
      void letGo(before.client, before.kept.device.id, before.forward);
    else {
      before.client?.stop();
      void before.forward?.close();
    }
    const current = why === "remove" ? (kept?.current ?? false) : true;
    if (current && kept?.current !== true) await computers.use("this");
    await keep({ name, device, current });
    switched();
    return null;
  };

  const finish = (status: "done" | "stopped") => {
    if (run !== null) run = { ...run, status };
    refresh();
  };
  /** Starts a run, unless one runs. */
  const start = (name: string, step: StepId, body: (signal: AbortSignal) => Promise<boolean>) => {
    if (busy) return;
    busy = true;
    looked = null;
    run = { name, step, status: "running", results: {} };
    refresh();
    // Free for the next one before the windows see how it ended.
    running = body(stopRun.signal)
      .then(
        (done) => (done ? "done" : "stopped"),
        () => "stopped" as const,
      )
      .then((status) => {
        busy = false;
        finish(status);
      });
  };
  /** Ends a run that runs, and waits for it. */
  const endRun = async () => {
    stopRun.abort();
    await running;
    stopRun = new AbortController();
  };

  const add = (name: string) =>
    start(name, "connected", async (signal) => {
      const reached = await reach(transport, name, { signal });
      note("reach", reached);
      if (reached.state !== "reached") return false;
      const seen = await look(transport, name, { signal });
      note("look", seen);
      if (seen.state !== "ready-to-install" && seen.state !== "installed") return false;
      looked = seen;
      moveTo("installing");
      const installed = await install(transport, name, seen, pkg, { signal });
      note("install", installed);
      if (installed.state !== "installed") return false;
      moveTo("keep-running");
      const kept = await keepRunning(transport, name, seen, { signal });
      note("keepRunning", kept);
      if (kept.state !== "running") return false;
      moveTo("connect");
      const failed = await link(name, signal, "add");
      if (failed !== null) note("connect", failed);
      return failed === null;
    });

  /** Connect again, over SSH, for the machine in use: with no code typed. */
  const connectAgain = () => {
    if (kept === null || !kept.current) return;
    start(kept.name, "connect", async (signal) => {
      const failed = await link(kept!.name, signal, "again");
      if (failed !== null) note("connect", failed);
      return failed === null;
    });
  };

  /** Back to the other runtime's bots: the machine kept, its client and forward let go. */
  const leave = async () => {
    await endRun();
    const [was, held] = [client, forward];
    client = null;
    forward = null;
    if (kept?.current) await keep({ ...kept, current: false });
    was?.stop();
    switched();
    await held?.close();
  };

  if (kept?.current) {
    // Shown at once as the machine, not reached yet, while it connects again.
    client = deviceClient(kept.device, "");
    connectAgain();
  }
  follow();

  const runtime: MachinesRuntime = {
    client: {
      store,
      get state() {
        return store.get();
      },
      handlingEvent: () => (using() ? client!.handlingEvent() : computers.client.handlingEvent()),
      start: async () => {},
      stop: () => {},
      connect: async () => {},
      savedSettings: async () => null,
    },
    info: computers.info,
    policy: computers.policy,
    session(policy) {
      const held = { inner: sessionOf(policy), policy };
      sessions.add(held);
      return {
        apply: (command) => held.inner.apply(command),
        openTasks: () => held.inner.openTasks(),
        computerViewer: () => null,
        dispose() {
          sessions.delete(held);
          held.inner.dispose();
        },
      };
    },
    handedFile: (stamp, taskId, fileId) =>
      using()
        ? handedForSave(client!, stamp, taskId, fileId)
        : computers.handedFile(stamp, taskId, fileId),
    reattach: (engine) => computers.reattach(engine),
    detach: () => computers.detach(),
    async stop() {
      await runtime.close();
      unfollow();
      await computers.stop();
    },

    // The other computer's commands. While the machine is in use they are about it: its cards'
    // way back, Forget and Try now work for it, and a phone's code waits for its own way in.
    read: (text) => computers.read(text),
    async connect(text) {
      const answer = await computers.connect(text);
      if (answer.kind === "connected" && kept?.current) await leave();
      return answer;
    },
    async use(computer) {
      if (kept?.current) await leave();
      await computers.use(computer);
    },
    async forget() {
      if (!using()) return computers.forget();
      await endRun();
      const [was, held, device] = [client!, forward, kept!.device];
      client = null;
      forward = null;
      await keep(null);
      switched();
      await letGo(was, device.id, held);
    },
    phoneCode: async () => (using() ? { kind: "failed" as const } : computers.phoneCode()),

    found: () => foundMachines(transport),
    add,
    shown(step) {
      const name = run?.name ?? kept?.name;
      if (name === undefined) return [];
      const given = looked === null ? { pkg } : { looked, pkg };
      return shownCommands(step as StepId, name, given) ?? [];
    },
    connectAgain,
    async remove() {
      if (kept === null) return { state: "removed" };
      await endRun();
      busy = true;
      try {
        const { name } = kept;
        const signal = stopRun.signal;
        if (client?.state.connection.status !== "connected") await link(name, signal, "remove");
        // This device first, so a reinstall there doesn't bring its pairing back.
        const [was, held, device] = [client, forward, kept.device];
        client = null;
        forward = null;
        switched();
        if (was !== null) await letGo(was, device.id, held);
        const removed = await remove(transport, name, { signal });
        await keep(removed.state === "removed" ? null : { ...kept, current: false });
        refresh();
        return { ...removed };
      } finally {
        busy = false;
      }
    },
    async useMachine(computer) {
      if (computer === "this") return leave();
      if (kept === null || kept.current) return;
      await computers.use("this");
      await keep({ ...kept, current: true });
      client = deviceClient(kept.device, "");
      switched();
      connectAgain();
    },
    async close() {
      await endRun();
      client?.stop();
      client = null;
      const held = forward;
      forward = null;
      await held?.close();
    },
  };
  return runtime;
}
