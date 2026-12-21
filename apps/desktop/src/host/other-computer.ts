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
  type MachineResult,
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
import {
  BUSY,
  computersQueue,
  NOT_FOUND,
  REMOVED,
  SAVE_FAILED,
  type ComputersQueue,
} from "./computers-queue.ts";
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
  save(kept: Computers | null): Promise<void>;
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

/**
 * A sealed list as it was saved, its first entry with the others under `others`, each read on its
 * own: the ones `usable` takes, in order, and the ones it doesn't, set aside as they were. A list
 * with no first entry, only `others`, holds only those.
 */
export function entriesOf<T>(
  saved: unknown,
  usable: (value: unknown) => value is T,
): { kept: T[]; aside: unknown[] } {
  const kept: T[] = [];
  const aside: unknown[] = [];
  if (typeof saved !== "object" || saved === null) return { kept, aside };
  const { others, ...first } = saved as { others?: unknown };
  const all = [
    ...(Object.keys(first).length === 0 && others !== undefined ? [] : [first]),
    ...(Array.isArray(others) ? others : others === undefined ? [] : [others]),
  ];
  for (const each of all) (usable(each) ? kept : aside).push(each);
  return { kept, aside };
}

/**
 * What a sealed list saves: `entries` in order, the first with the others under it, then the
 * entries set aside at load, each unchanged under `others`, so none is ever lost, even with no
 * entry left to use. Null when there is nothing at all.
 */
export function savedOf(entries: object[], aside: readonly unknown[]): object | null {
  const [first, ...others] = entries;
  const rest = [...others, ...aside];
  if (first === undefined) return rest.length === 0 ? null : { others: rest };
  return { ...first, ...(rest.length === 0 ? {} : { others: rest }) };
}

/**
 * The kept computer sealed by the system's secure storage in one file of the app's data folder,
 * never in plain text. Without secure storage it is kept only while the app runs. An entry that
 * can't be used is set aside and saved back as it was.
 */
export function sealedComputerStore(path: string, box: SecretBox | null): ComputerStore {
  let held: Computers | null = null;
  let writes: Promise<void> = Promise.resolve();
  // Bound: the entries the file held that couldn't be used, read once at load.
  let aside: unknown[] = [];
  const sealed = async () => box !== null && (await box.available().catch(() => false));
  return {
    async load() {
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
      if (!(await sealed())) return held;
      try {
        const read = entriesOf(JSON.parse(await box!.decrypt(await readFile(path))), isKept);
        aside = read.aside;
        const [first, ...others] = read.kept;
        if (first === undefined) return null;
        return { ...first, ...(others.length === 0 ? {} : { others }) };
      } catch {
        return null;
      }
    },
    // One write at a time, in the order asked: a later one is never overtaken by an earlier.
    save(kept) {
      held = kept;
      const write = async () => {
        if (!(await sealed())) return;
        const { others = [], ...first } = kept ?? {};
        const saved = savedOf(kept === null ? [] : [first, ...others], aside);
        if (saved === null) return rm(path, { force: true });
        const next = `${path}.next`;
        await writeFile(next, await box!.encrypt(JSON.stringify(saved)), { mode: 0o600 });
        await rename(next, path);
      };
      const written = writes.then(write);
      writes = written.catch(() => {});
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

/**
 * What a setup code's add does around its own write, for the machines over SSH: `before` its write
 * (one that throws stops the add, with nothing changed), `after` it went through, in the same turn,
 * and `undo` when its write failed after `before` went through.
 */
export type AddAround = { before(): Promise<void>; after(): void; undo(): Promise<void> };

/** The runtime the windows use, and what only the host's own page may ask of it. */
export type OtherComputerRuntime = EngineHostRuntime & {
  read(text: string): OtherComputerRead;
  connect(text: string): Promise<OtherComputerAnswer>;
  use(computer: "this" | "other"): Promise<void>;
  /** Removes it from this Mac: says `removed`, `not-found`, `save-failed` or `busy`. */
  forget(homeId?: string): Promise<MachineResult>;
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
  /** Once every write under way here has landed or failed: before the app quits. */
  written(): Promise<void>;
  /** The host's one Computers queue, which every window's press goes through. */
  readonly queue: ComputersQueue;
  /** The operations themselves, for a caller that holds the queue's turn already. */
  readonly inTurn: {
    connect(text: string, around?: AddAround): Promise<OtherComputerAnswer>;
    forget(homeId?: string): Promise<MachineResult>;
    rename(homeId: string, name: string): Promise<boolean>;
  };
};

export function botHome(
  id: string,
  name: string,
  kind: NonNullable<BotHome["kind"]>,
  current: boolean,
  state: ClawtrateState,
  ended = false,
): BotHome {
  const { connection, bots, tasksByBot, sidebar } = state;
  const connected = connection.status === "connected" && connection.gatewayId !== null;
  return {
    id,
    name,
    kind,
    current,
    connected,
    ...(ended && { ended: true as const }),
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
  type Change = { add?: KeptComputer; drop?: Remote; set?: [Remote, KeptComputer] };
  /**
   * Every computer kept, as it is here when this is read, with `change` made: one added (`add`,
   * the one in use), one taken out (`drop`), or one kept with another record (`set`). One whose
   * session there ended stays, as it was kept, until it is removed or a fresh code replaces it.
   */
  const keptList = (change: Change = {}): Computers | null => {
    const records = [...remotes.values()]
      .filter((remote) => remote !== change.drop)
      .map((remote) => ({
        remote: remote as Remote | null,
        kept: change.set?.[0] === remote ? change.set[1] : remote.kept,
      }));
    if (change.add) records.push({ remote: null, kept: change.add });
    const first = change.add
      ? records.at(-1)
      : (records.find((each) => last !== null && each.remote === last) ?? records[0]);
    if (!first) return null;
    const others = records
      .filter((each) => each !== first)
      .map(({ kept }) => ({ ...kept, current: false }));
    return {
      ...first.kept,
      current: change.add !== undefined || first.remote === focused,
      ...(others.length && { others }),
    };
  };
  /** Set once the app quits: nothing written after that stays. */
  let closed = false;
  /** Writes in turn: each after the one before it, reading what is kept when its turn comes. */
  let writing: Promise<void> = Promise.resolve();
  const inTurn = (step: () => Promise<void>) => {
    const done = writing.then(step);
    writing = done.catch(() => {});
    return done;
  };
  /** Every computer as it is here: after a switch, or a name its engine said. */
  const keepNow = () => inTurn(() => kept$.save(keptList()));
  /**
   * An add, a rename or a forget: `change` is written first, and `made` makes it here in the same
   * turn, only once that write went through. A write that fails changes nothing here, and throws.
   * A quit before it went through leaves the file as it was: what it wrote is written back.
   */
  const keepAfter = (change: Change, made: () => void) =>
    inTurn(async () => {
      if (closed) throw new Error("Closed.");
      const was = keptList();
      await kept$.save(keptList(change));
      if (closed) {
        await kept$.save(was).catch(() => {});
        throw new Error("Closed.");
      }
      made();
    });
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
          ended(remote),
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
    // One whose session there ended stays listed; the other computer named is one that works.
    if (next === null && focused && ended(focused))
      last = [...remotes.values()].find((each) => !ended(each)) ?? last;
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
        // It stays listed, as it was kept, and says its session there ended.
        remote.stop();
        client.stop();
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
        void keepNow().catch(() => {});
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

  /**
   * Pairs with a link's code on a connection of its own, which never dials twice. Once paired, that
   * connection stays open, as the new session there, for the caller to let go of.
   */
  const pair = (url: string, code: string, name: string) =>
    new Promise<
      | { device: PairedDevice; engineId: string; client: EngineClient }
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
        if (!("client" in outcome)) client.stop();
        resolve(outcome);
      };
      const stop = client.store.subscribe(() => {
        const { status, error } = client.state.connection;
        if (status === "connected" && paired && client.state.connection.gatewayId)
          end({ device: paired, engineId: client.state.connection.gatewayId, client });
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

  /**
   * A setup code's add, in the queue's turn. The pairing there comes first; then `around.before`,
   * then this list's write, the one point where it is kept and made the one in use, with
   * `around.after`. A write that fails changes nothing here, and the session just made there is let
   * go before it answers.
   */
  const connectNow = async (text: string, around?: AddAround): Promise<OtherComputerAnswer> => {
    const link = parseEngineLink(text);
    if (link === null) return { kind: "invalid" };
    see(link.code);
    const outcome = await pair(link.url, link.code, computerOf(link.host));
    if (!("device" in outcome)) return outcome;
    seen.delete(link.code);
    const { device, engineId, client: made } = outcome;
    const failed = async (): Promise<OtherComputerAnswer> => {
      await revoke(made, device.id);
      return { kind: "failed", name: computerOf(link.host) };
    };
    // A second code for the same engine replaces only that pairing, keeping the name it was given.
    const before = [...remotes.values()].find((each) => each.kept.engineId === engineId);
    const label = before?.kept.label;
    const kept: KeptComputer = {
      host: link.host,
      device,
      engineId,
      name: null,
      current: true,
      ...(label === undefined ? {} : { label }),
    };
    try {
      await around?.before();
    } catch {
      return failed();
    }
    try {
      await keepAfter({ add: kept, ...(before ? { drop: before } : {}) }, () => {
        // Kept: the session it paired with is the new entry's own, on a connection of its own.
        made.stop();
        if (before) {
          before.stop();
          remotes.delete(before.id);
          if (last === before) last = null;
        }
        const added = startRemote(kept);
        around?.after();
        focus(added);
      });
    } catch {
      await around?.undo().catch(() => {});
      return failed();
    }
    if (before && !ended(before)) void revoke(before.client, before.kept.device.id);
    return { kind: "connected" };
  };
  /** Forgets one here, in the queue's turn: its write first, then its session there let go. */
  const forgetNow = async (homeId?: string): Promise<MachineResult> => {
    const remote = homeId === undefined ? last : remotes.get(homeId);
    if (!remote) return NOT_FOUND;
    try {
      await keepAfter({ drop: remote }, () => {
        remote.stop();
        remotes.delete(remote.id);
        if (last === remote) last = remotes.values().next().value ?? null;
        if (focused === remote) focus(null);
        else refresh();
      });
    } catch {
      return SAVE_FAILED;
    }
    if (!ended(remote)) await revoke(remote.client, remote.kept.device.id);
    return REMOVED;
  };
  /** Renames one here, in the queue's turn: renamed once that is written. */
  const renameNow = async (homeId: string, name: string) => {
    const remote = remotes.get(homeId);
    const label = name.trim();
    if (!remote || ended(remote) || !isDeviceName(label)) return false;
    try {
      await keepAfter({ set: [remote, { ...remote.kept, label }] }, () => {
        remote.kept = { ...remote.kept, label };
        refresh();
      });
    } catch {
      return false;
    }
    return true;
  };
  const queue = computersQueue();
  const stop = () => {
    closed = true;
    unfollow();
    for (const remote of remotes.values()) {
      remote.stop();
      remote.client.stop();
    }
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
      await writing;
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
      // One setup at a time, and nothing else beside it.
      return queue.setup(() => connectNow(text)) ?? { kind: "failed", name: computerOf(link.host) };
    },
    async use(computer) {
      const next = computer === "this" ? null : last;
      if (next === focused || (next && ended(next))) return;
      focus(next);
      await keepNow();
    },
    useBotHome(homeId) {
      const next = homeId === localId ? null : remotes.get(homeId);
      if (next === undefined) return false;
      const { status, gatewayId } = (next?.client ?? localClient).state.connection;
      if (status !== "connected" || !gatewayId) return false;
      if (next !== focused) {
        focus(next);
        void keepNow().catch(() => {});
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
      return (await queue.run(() => renameNow(homeId, name))) ?? false;
    },
    async forget(homeId) {
      return (await queue.run(() => forgetNow(homeId))) ?? BUSY;
    },
    written: () => writing,
    queue,
    inTurn: { connect: connectNow, forget: forgetNow, rename: renameNow },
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
