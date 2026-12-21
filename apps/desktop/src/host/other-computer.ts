// Each paired computer follows its own engine. Only the focused client answers a window's
// commands and supplies its conversation, even when two engines use the same task keys.

import {
  createStore,
  GIVE_UP_MS,
  initialState,
  type BotHome,
  QUIET_RETRY_MS,
  type BridgePolicy,
  type BridgeSession,
  type ClawtrateState,
  type MachineWait,
  type OtherComputer,
  type OtherComputerAnswer,
  type OtherComputerPhoneCode,
  type OtherComputerRead,
  type Store,
} from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import {
  computerOf,
  createEngineClient,
  createStartRecovery,
  DEVICE_NAME_INVALID,
  DEVICE_SESSION_ENDED,
  ENGINE_SEND_LIMITS,
  engineLink,
  engineUrl,
  handedForSave,
  savedEngineUrl,
  PAIR_CODE_REFUSED,
  parseEngineLink,
  type EngineClient,
  type EngineSocket,
  type PairedDevice,
  type StartRecovery,
} from "@clawtrate/engine-client";
import { isDeviceName } from "@clawtrate/engine/wire";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { pairingId, savedBot, savedTask } from "./saved-view.ts";
import { windowSession } from "./engine-runtime.ts";
import type { DevicesOn } from "./paired-devices.ts";
import type { EngineHostRuntime } from "./runtime.ts";

/** A code lasts five minutes from when its computer made it: one held longer has surely expired. */
export const ENGINE_CODE_MS = 5 * 60_000;
/** How long a pairing waits for the hello to go, and then for the engine's welcome. */
export const JOIN_WAIT_MS = 20_000;
/** How many pasted codes the host remembers when it first saw. */
export const SEEN_CODES = 8;
/** How long Forget waits for the other engine, to be let in and to take the revoke. */
export const REVOKE_WAIT_MS = 5_000;

/** What is kept of the other computer: its address, this device's session there, and its name. */
export type KeptComputer = {
  host: string;
  device: PairedDevice;
  /** The name its engine reported, once it has. */
  name: string | null;
  current: boolean;
  engineId?: string;
  /** The name it was given here, shown in place of its engine's. */
  label?: string;
};

type Computers = KeptComputer & { others?: KeptComputer[] };

/** Where the kept computer lives between starts. */
export interface ComputerStore {
  load(): Promise<Computers | null>;
  /**
   * Whether it is kept as this store keeps anything: false when a store that keeps a file couldn't
   * write it now. A store with no secure storage keeps nothing past the run, so it says true.
   */
  save(kept: Computers | null): Promise<boolean>;
}

const isKept = (value: unknown): value is KeptComputer => {
  const kept = value as Partial<KeptComputer> | null;
  return (
    typeof kept?.host === "string" &&
    // Checked again at every start, as a new link's host is; a loopback engine is this Mac's own.
    savedEngineUrl(kept.host, true) !== null &&
    typeof kept.device?.id === "string" &&
    typeof kept.device.token === "string" &&
    (kept.name === null || typeof kept.name === "string") &&
    (kept.engineId === undefined || typeof kept.engineId === "string") &&
    (kept.label === undefined || (typeof kept.label === "string" && isDeviceName(kept.label))) &&
    typeof kept.current === "boolean"
  );
};

/** The computers kept, the first and then the others. */
const listOf = (kept: Computers | null): KeptComputer[] => {
  if (kept === null) return [];
  const { others = [], ...first } = kept;
  return [first, ...others];
};

/**
 * The kept computer sealed by the system's secure storage in one file of the app's data folder,
 * never in plain text. Without secure storage it is kept only while the app runs. A file a launch
 * passed over, secure storage not available then, is read at the first write once it is, and the
 * computers in it are kept.
 */
export function sealedComputerStore(path: string, box: SecretBox | null): ComputerStore {
  let held: Computers | null = null;
  let writes: Promise<void> = Promise.resolve();
  /** The first load takes the list for the run; a later one, such as Try now's, only looks. */
  let loaded = false;
  /** That first load passed over the file, and no write has read it since. */
  let skipped = false;
  /** The computers that file held, none of them this run's. */
  let carried: KeptComputer[] = [];
  /** Each pairing and engine this run saved, written or not: none of them is carried back. */
  const devices = new Set<string>();
  const engines = new Set<string>();
  const sealed = async () => box !== null && (await box.available().catch(() => false));
  const unseal = async (): Promise<Computers | null> => {
    try {
      const kept: unknown = JSON.parse(await box!.decrypt(await readFile(path)));
      if (!isKept(kept)) return null;
      const { others } = kept as Computers;
      return others === undefined || (Array.isArray(others) && others.every(isKept)) ? kept : null;
    } catch {
      return null;
    }
  };
  return {
    async load() {
      const first = !loaded;
      loaded = true;
      // With no secure storage there is nothing to unseal: kept only while the app runs.
      if (box === null) return held;
      // Nothing held and no file saved: nothing to unseal, so secure storage is not asked, as it
      // can wait on the person. A file there, or one that cannot be looked at, is read as before.
      if (held === null) {
        // Only "not found" says no file is there; any other error is no answer, and is read on.
        const missing = await stat(path).then(
          () => false,
          (error: NodeJS.ErrnoException) => error.code === "ENOENT",
        );
        if (missing) return null;
      }
      if (!(await sealed())) {
        if (first) skipped = true;
        return held;
      }
      return unseal();
    },
    // One write at a time, in the order asked: a later one is never overtaken by an earlier.
    save(kept) {
      held = kept;
      const here = listOf(kept);
      for (const { host, device, engineId } of here) {
        devices.add(device.id);
        if (engineId !== undefined) engines.add(JSON.stringify([host, engineId]));
      }
      const write = async () => {
        // Kept only while the app runs, as always without secure storage: no file to protect.
        if (box === null) return true;
        if (!(await sealed())) return false;
        if (skipped) {
          // Read as a launch reads it: a file it can't unseal or use is replaced, as then.
          carried = listOf(await unseal()).map((each) => ({ ...each, current: false }));
          skipped = false;
        }
        // One this run saved, by its pairing, or by its engine at the same address, takes a
        // carried one's place for good, even when it was since forgotten. Any other stays: an
        // engine id alone, or an address alone, doesn't say it is the same computer.
        carried = carried.filter(
          ({ host, device, engineId }) =>
            !devices.has(device.id) &&
            (engineId === undefined || !engines.has(JSON.stringify([host, engineId]))),
        );
        const [first, ...others] = [...here, ...carried];
        const all = carried.length === 0 ? kept : { ...first, ...(others.length && { others }) };
        if (all === null) await rm(path, { force: true });
        else {
          const next = `${path}.next`;
          await writeFile(next, await box!.encrypt(JSON.stringify(all)), { mode: 0o600 });
          await rename(next, path);
        }
        return true;
      };
      const written = writes.then(write);
      writes = written.then(
        () => {},
        () => {},
      );
      return written;
    },
  };
}

/** The name this device gives the other engine: the computer's own, else the app's. */
export function deviceNameOf(hostname: string): string {
  const name = hostname.replace(/\.local\.?$/i, "").trim();
  return isDeviceName(name) ? name : "Clawtrate Desktop";
}

export type OtherComputerOptions = {
  /** This computer's engine, as the host started it. */
  local: EngineHostRuntime;
  store: ComputerStore;
  /** A socket with the browser's shape. */
  open(url: string): EngineSocket;
  /** The name this device gives the other engine. */
  deviceName: string;
  now?: () => number;
  joinWaitMs?: number;
  revokeWaitMs?: number;
  /** How long its client keeps reconnecting while its tries fail; `GIVE_UP_MS` unless a test shortens it. */
  giveUpMs?: number;
  /** How often its client tries quietly once it gave up; `QUIET_RETRY_MS` unless a test shortens it. */
  quietRetryMs?: number;
};

/** The runtime the windows use, and what only the host's own page may ask of it. */
export type OtherComputerRuntime = EngineHostRuntime & {
  read(text: string): OtherComputerRead;
  connect(text: string): Promise<OtherComputerAnswer>;
  use(computer: "this" | "other"): Promise<void>;
  forget(homeId?: string): Promise<void>;
  useBotHome(homeId: string): boolean;
  retryBotHome(homeId: string): Promise<void>;
  /** Gives the computer paired by code under `homeId` a name of its own here; false when none is. */
  rename(homeId: string, name: string): Promise<boolean>;
  readonly local: EngineClient;
  homeClients(): Map<string, EngineClient>;
  /** `retry`: on a machine reached over SSH, keep its engine running first; nothing here. */
  phoneCode(retry?: boolean): Promise<OtherComputerPhoneCode>;
  pairings(): Map<string, string>;
  /** Paired devices: the client in use, and this app's device there while that is the kept one's. */
  devicesOn(): DevicesOn | null;
};

export function botHome(
  id: string,
  name: string,
  kind: NonNullable<BotHome["kind"]>,
  current: boolean,
  state: ClawtrateState,
): BotHome {
  const { connection, bots, tasksByBot, sidebar } = state;
  const connected = connection.status === "connected" && connection.gatewayId !== null;
  return {
    id,
    name,
    kind,
    current,
    connected,
    gatewayId: connection.gatewayId,
    ...(sidebar && { sidebar }),
    bots: connected ? bots : bots.map(savedBot),
    tasksByBot: connected
      ? tasksByBot
      : Object.fromEntries(
          Object.entries(tasksByBot).map(([key, tasks]) => [key, tasks.map(savedTask)]),
        ),
  };
}

export async function withOtherComputer(
  options: OtherComputerOptions,
): Promise<OtherComputerRuntime> {
  const { local, store: kept$, open, deviceName } = options;
  const now = options.now ?? Date.now;
  const joinWaitMs = options.joinWaitMs ?? JOIN_WAIT_MS;
  const revokeWaitMs = options.revokeWaitMs ?? REVOKE_WAIT_MS;
  const giveUpMs = options.giveUpMs ?? GIVE_UP_MS;
  const quietRetryMs = options.quietRetryMs ?? QUIET_RETRY_MS;
  const localClient = local.client as EngineClient;
  const localId = pairingId({ kind: "local", device: localClient.state.connection.gatewayId! });
  type Remote = {
    id: string;
    kept: KeptComputer;
    client: EngineClient;
    wait: MachineWait | null;
    triedAt: number | null;
    retrying: boolean;
    freshTried: boolean;
    quiet?: ReturnType<typeof setTimeout>;
    stop(): void;
  };
  const remotes = new Map<string, Remote>();
  let focused: Remote | null = null;
  let last: Remote | null = null;
  const current = () => focused?.client ?? localClient;
  const ended = ({ client }: Remote) =>
    client.state.connection.error?.code === DEVICE_SESSION_ENDED;
  const nameOf = ({ kept }: Remote) => kept.label || kept.name || computerOf(kept.host);
  const load = async () => {
    const saved = await kept$.load();
    if (!saved) return [];
    const { others = [], ...first } = saved;
    return [first, ...others];
  };
  /**
   * Pairings a new code for the same engine replaced, still let in there: each is let go once a
   * save asked after it was replaced is kept, so the next launch never reads one already revoked.
   */
  const replaced = new Set<Remote>();
  const save = () => {
    const going = [...replaced];
    const records = [...remotes.values()].filter((remote) => !ended(remote));
    const first = last && records.includes(last) ? last : records[0];
    const others = records
      .filter((each) => each !== first)
      .map(({ kept }) => ({ ...kept, current: false }));
    const saved = !first
      ? kept$.save(null)
      : kept$.save({
          ...first.kept,
          current: first === focused,
          ...(others.length && { others }),
        });
    return saved.then((written) => {
      for (const each of written ? going : []) {
        if (!replaced.delete(each)) continue;
        if (ended(each)) each.client.stop();
        else void revoke(each.client, each.kept.device.id);
      }
      return written;
    });
  };
  /**
   * When each of the latest codes was first seen here: one refused past its five minutes has
   * expired. Only the latest few are kept.
   */
  const seen = new Map<string, number>();
  const see = (code: string) => {
    if (seen.has(code)) return;
    seen.set(code, now());
    for (const old of seen.keys()) if (seen.size > SEEN_CODES) seen.delete(old);
  };
  let pairing = false;
  const shown = (): ClawtrateState => {
    const here = localClient.state.connection.computer ?? "this computer";
    const botHomeId = focused?.id ?? localId;
    const other = focused ?? last;
    if (!other) return { ...localClient.state, botHomeId };
    const state =
      ended(other) && focused
        ? {
            ...initialState,
            connection: {
              ...initialState.connection,
              status: "error" as const,
              error: other.client.state.connection.error,
            },
          }
        : current().state;
    const name = nameOf(other);
    const otherComputer: OtherComputer = { name, host: other.kept.host, current: !!focused, here };
    const botHomes = [botHome(localId, here, "here", !focused, localClient.state)];
    for (const remote of remotes.values()) {
      const own = remote === focused ? state : remote.client.state;
      botHomes.push(
        botHome(
          remote.id,
          remote.kept.label || remote.kept.name || "Other computer",
          "code",
          remote === focused,
          own,
        ),
      );
    }
    const connection = focused
      ? {
          ...state.connection,
          engine: true as const,
          computer: name,
          otherComputer,
          ...(focused.wait && { wait: focused.wait }),
        }
      : { ...state.connection, otherComputer };
    return { ...state, botHomeId, botHomes, connection };
  };
  const store: Store<ClawtrateState> = createStore(shown());
  const refresh = () => store.set(shown());
  const unfollow = localClient.store.subscribe(refresh);
  const sessions = new Set<{
    inner: BridgeSession;
    policy: BridgePolicy;
    recovery: StartRecovery;
  }>();
  const sessionOf = (policy: BridgePolicy, recovery: StartRecovery) => {
    const remote = focused;
    return remote
      ? windowSession(remote.client, policy, false, () => retryRemote(remote), recovery)
      : local.session(policy, recovery);
  };
  const focus = (next: Remote | null) => {
    if (focused === next) return;
    if (focused && ended(focused)) {
      remotes.delete(focused.id);
      last = remotes.values().next().value ?? null;
    }
    focused = next;
    if (next) last = next;
    for (const held of sessions) {
      held.inner.dispose();
      held.inner = sessionOf(held.policy, held.recovery);
    }
    refresh();
  };

  /**
   * Each try by itself that failed is a new time for the next one (`retryAt`): the first after a
   * connection is a drop, which starts a wait of its own, and each later one a failed try. A try
   * that failed `giveUpMs` or more into the wait is the last by itself: the client then tries only
   * quietly, every `quietRetryMs`, and the card stays until one gets in.
   */
  const waited = (remote: Remote) => {
    const { client, wait, freshTried } = remote;
    const { status, retryAt, error } = client.state.connection;
    if (status === "connected") {
      remote.wait = null;
      remote.freshTried = false;
    } else if (status === "reconnecting" && retryAt !== null && retryAt !== remote.triedAt) {
      const next =
        wait === null ? { since: now(), failed: 0 } : { ...wait, failed: wait.failed + 1 };
      remote.wait = next;
      if (next.failed > 0 && now() - next.since >= giveUpMs) {
        remote.wait = { ...next, gaveUp: { why: "unreachable" } };
        queueMicrotask(() => {
          if (remotes.get(remote.id) !== remote || !remote.wait?.gaveUp) return;
          client.pause();
          clearTimeout(remote.quiet);
          remote.quiet = setTimeout(() => {
            if (remote.wait?.gaveUp) client.retry();
          }, quietRetryMs);
        });
      }
    } else if (status === "error") {
      const stopped =
        freshTried && error?.code !== DEVICE_SESSION_ENDED && error?.code !== "PROTOCOL_MISMATCH";
      remote.wait = {
        ...(wait ?? { since: now(), failed: 0 }),
        ...(stopped ? { stopped: true as const } : {}),
      };
    }
    remote.triedAt = retryAt;
  };
  const startRemote = (kept: KeptComputer) => {
    const id = pairingId({ kind: "computer", device: kept.device.id });
    const client = createEngineClient({
      device: kept.device,
      open,
      fileLimits: ENGINE_SEND_LIMITS,
      liveness: true,
    });
    const remote: Remote = {
      id,
      kept,
      client,
      wait: { since: now(), failed: 0 },
      triedAt: null,
      retrying: false,
      freshTried: false,
      stop() {
        unsubscribe();
        clearTimeout(remote.quiet);
      },
    };
    remotes.set(id, remote);
    const unsubscribe = client.store.subscribe(({ connection }) => {
      const { gatewayName, gatewayId, status } = connection;
      if (status === "connected" && remote.kept.engineId && gatewayId !== remote.kept.engineId) {
        client.store.update(() => ({
          ...initialState,
          connection: {
            ...initialState.connection,
            status: "error",
            error: { code: DEVICE_SESSION_ENDED, message: "Another engine answered.", hint: null },
          },
        }));
        return;
      }
      waited(remote);
      if (ended(remote)) {
        remote.stop();
        client.stop();
        if (remote !== focused) {
          remotes.delete(id);
          if (last === remote) last = remotes.values().next().value ?? null;
        }
        void save().catch(() => {});
      } else if (
        status === "connected" &&
        gatewayId &&
        (gatewayId !== remote.kept.engineId || (gatewayName && gatewayName !== remote.kept.name))
      ) {
        remote.kept = {
          ...remote.kept,
          engineId: gatewayId,
          name: gatewayName || remote.kept.name,
        };
        void save().catch(() => {});
      }
      refresh();
    });
    void client.connect({ url: engineUrl(kept.host) });
    return remote;
  };

  const retryRemote = async (remote: Remote) => {
    if (remote.retrying || remote.wait?.stopped || ended(remote)) return;
    const { client, id, kept } = remote;
    remote.retrying = true;
    try {
      const settings = await client.savedSettings();
      if (remotes.get(id) !== remote) return;
      if (settings !== null) {
        if (remote.wait?.gaveUp) {
          remote.wait = { since: now(), failed: 0 };
          remote.triedAt = null;
        }
        client.retry();
        return;
      }
      const code = client.state.connection.error?.code;
      const saved = (await load().catch(() => [])).find(
        (item) => item.device.id === kept.device.id,
      );
      if (remotes.get(id) !== remote || remote.kept !== kept || ended(remote)) return;
      if (
        code === PAIR_CODE_REFUSED ||
        code === DEVICE_NAME_INVALID ||
        code === "AUTH_TOKEN_MISMATCH" ||
        !saved?.device.token ||
        !saved.device.id ||
        saved.device.token !== kept.device.token ||
        saved.host !== kept.host ||
        savedEngineUrl(saved.host, true) === null
      ) {
        remote.wait = { ...(remote.wait ?? { since: now(), failed: 0 }), stopped: true };
        refresh();
        return;
      }
      remote.freshTried = true;
      await client.connect({ url: engineUrl(saved.host) });
    } finally {
      remote.retrying = false;
    }
  };

  /** Lets go of a session: the revoke goes once it is let in, within the wait; nothing waits on its answer. */
  const revoke = async (client: EngineClient, deviceId: string) => {
    const { status } = client.state.connection;
    if (status !== "connected") client.retry();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gone = new Promise<void>((resolve) => (timer = setTimeout(resolve, revokeWaitMs)));
    const connected = new Promise<void>((resolve) => {
      const check = () => {
        if (client.state.connection.status !== "connected") return;
        stop();
        resolve();
      };
      const stop = client.store.subscribe(check);
      check();
      void gone.then(stop);
    });
    await Promise.race([
      connected.then(() => client.call("device.revoke", { deviceId })).catch(() => {}),
      gone,
    ]);
    clearTimeout(timer);
    client.stop();
  };

  /** Pairs with a link's code on a connection of its own, which never dials twice. */
  const pair = (url: string, code: string, name: string) =>
    new Promise<
      | { device: PairedDevice; engineId: string }
      | Exclude<OtherComputerAnswer, { kind: "connected" }>
    >((resolve) => {
      let sent = false;
      let paired: PairedDevice | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const refusedOrDropped = (): Exclude<OtherComputerAnswer, { kind: "connected" }> =>
        !sent
          ? { kind: "unreachable", name }
          : now() - (seen.get(code) ?? now()) > ENGINE_CODE_MS
            ? { kind: "expired" }
            : { kind: "used" };
      const limit = () => {
        clearTimeout(timer);
        timer = setTimeout(() => end(refusedOrDropped()), joinWaitMs);
      };
      const client = createEngineClient({
        open: (address) => {
          const socket = open(address);
          const send = socket.send.bind(socket);
          // The hello carries the code: once it went, the code may be used up.
          socket.send = (data) => {
            if (!sent) {
              sent = true;
              limit();
            }
            send(data);
          };
          return socket;
        },
        reconnect: false,
        pair: { code, name: deviceName },
        onPaired: (device) => (paired = device),
      });
      let done = false;
      const end = (outcome: Awaited<ReturnType<typeof pair>>) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stop();
        client.stop();
        resolve(outcome);
      };
      const stop = client.store.subscribe(() => {
        const { status, error } = client.state.connection;
        if (status === "connected" && paired && client.state.connection.gatewayId)
          end({ device: paired, engineId: client.state.connection.gatewayId });
        else if (status === "error")
          end(
            error?.code === PAIR_CODE_REFUSED
              ? refusedOrDropped()
              : { kind: "failed", name, ...(error ? { reason: error.message } : {}) },
          );
        else if (status === "reconnecting") end(refusedOrDropped());
      });
      limit();
      void client.connect({ url }).catch(() => end({ kind: "failed", name }));
    });

  for (const kept of await load()) {
    const remote = startRemote(kept);
    last ??= remote;
    if (kept.current) focused = remote;
  }
  refresh();
  const stop = () => {
    unfollow();
    for (const remote of remotes.values()) {
      remote.stop();
      remote.client.stop();
    }
    // Not let go: the next launch reads them as the disk has them.
    for (const remote of replaced) remote.client.stop();
    replaced.clear();
  };

  const runtime: OtherComputerRuntime = {
    client: {
      store,
      get state() {
        return store.get();
      },
      handlingEvent: () => current().handlingEvent(),
      start: async () => {},
      stop,
      connect: async () => {},
      savedSettings: async () => null,
    },
    info: local.info,
    policy: local.policy,
    session(policy, recovery = createStartRecovery()) {
      const held = { inner: sessionOf(policy, recovery), policy, recovery };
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
      current() === localClient
        ? local.handedFile(stamp, taskId, fileId)
        : handedForSave(current(), stamp, taskId, fileId),
    reattach: (engine) => local.reattach(engine),
    detach: () => local.detach(),
    async stop() {
      stop();
      await local.stop();
    },

    read(text) {
      const link = parseEngineLink(text);
      if (link === null) return { kind: "invalid" };
      see(link.code);
      return { kind: "read", host: link.host, here: link.loopback };
    },
    async connect(text) {
      const link = parseEngineLink(text);
      if (link === null) return { kind: "invalid" };
      if (pairing) return { kind: "failed", name: computerOf(link.host) };
      see(link.code);
      pairing = true;
      let outcome: Awaited<ReturnType<typeof pair>>;
      try {
        outcome = await pair(link.url, link.code, computerOf(link.host));
      } finally {
        pairing = false;
      }
      if (!("device" in outcome)) return outcome;
      seen.delete(link.code);
      const { device, engineId } = outcome;
      // A second code for the same engine at the same address replaces only that pairing: an engine
      // id alone doesn't say it is the same computer. It is let go there once this pairing is kept;
      // until then, it is what the next launch reads.
      const before = [...remotes.values()].find(
        (each) => each.kept.engineId === engineId && each.kept.host === link.host,
      );
      if (before) {
        before.stop();
        remotes.delete(before.id);
        if (ended(before)) before.client.stop();
        else replaced.add(before);
      }
      const next = startRemote({ host: link.host, device, engineId, name: null, current: true });
      focus(next);
      await save();
      return { kind: "connected" };
    },
    async use(computer) {
      const next = computer === "this" ? null : last;
      if (next === focused || (next && ended(next))) return;
      focus(next);
      await save();
    },
    useBotHome(homeId) {
      const next = homeId === localId ? null : remotes.get(homeId);
      if (next === undefined) return false;
      const { status, gatewayId } = (next?.client ?? localClient).state.connection;
      if (status !== "connected" || !gatewayId) return false;
      if (next !== focused) {
        focus(next);
        void save().catch(() => {});
      }
      return store.get().botHomeId === homeId && store.get().connection.status === "connected";
    },
    async retryBotHome(homeId) {
      const remote = remotes.get(homeId);
      if ((remote?.client ?? localClient).state.connection.status === "connected") return;
      if (remote) return retryRemote(remote);
      if (homeId !== localId) return;
      const session = local.session({});
      try {
        await session.apply({ type: "retry" });
      } finally {
        session.dispose();
      }
    },
    async rename(homeId, name) {
      const remote = remotes.get(homeId);
      const label = name.trim();
      if (!remote || ended(remote) || !isDeviceName(label)) return false;
      remote.kept = { ...remote.kept, label };
      refresh();
      await save();
      return true;
    },
    async forget(homeId) {
      const remote = homeId === undefined ? last : remotes.get(homeId);
      if (!remote) return;
      remote.stop();
      remotes.delete(remote.id);
      if (last === remote) last = remotes.values().next().value ?? null;
      if (focused === remote) focus(null);
      else refresh();
      await save();
      if (!ended(remote)) await revoke(remote.client, remote.kept.device.id);
    },
    local: localClient,
    homeClients() {
      const clients = new Map([[localId, localClient]]);
      for (const remote of remotes.values())
        if (!ended(remote)) clients.set(remote.id, remote.client);
      return clients;
    },
    pairings() {
      const pairings = new Map<string, string>();
      for (const remote of remotes.values())
        if (!ended(remote)) pairings.set(remote.id, remote.kept.device.id);
      return pairings;
    },
    devicesOn: () =>
      focused && ended(focused)
        ? null
        : { client: current(), self: focused?.kept.device.id ?? null },
    async phoneCode() {
      const remote = focused?.client;
      if (remote?.state.connection.status !== "connected") return { kind: "failed" };
      try {
        const made = (await remote.call("device.code.create", {})) as {
          code: string;
          host: string;
          expiresAt: number;
        };
        return {
          kind: "made",
          link: engineLink(made.host, made.code),
          expiresAtMs: made.expiresAt,
        };
      } catch {
        return { kind: "failed" };
      }
    },
  };
  return runtime;
}
