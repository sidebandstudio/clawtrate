// Bots on another computer: the app works with this computer's engine, or with one other
// computer's, paired by the setup link a phone uses, and never mixes the two. The window's client
// and sessions follow whichever is in use; switching deletes nothing, and the other computer's
// session is kept, sealed, until Forget.

import {
  createStore,
  GIVE_UP_MS,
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
import { sealedPairing } from "./sealed-pairing.ts";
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
};

/** Where the kept computer lives between starts. */
export interface ComputerStore {
  load(): Promise<KeptComputer | null>;
  save(kept: KeptComputer | null): Promise<void>;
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
    typeof kept.current === "boolean"
  );
};

/**
 * The kept computer sealed by the system's secure storage in one file of the app's data folder,
 * never in plain text. Without secure storage it is kept only while the app runs.
 */
export function sealedComputerStore(path: string, box: SecretBox | null): ComputerStore {
  return sealedPairing(path, box, isKept, ({ host, name, device, current }) => ({
    host,
    name,
    device: { id: device.id, token: device.token },
    current,
  }));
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
  forget(): Promise<void>;
  /** `retry`: on a machine reached over SSH, keep its engine running first; nothing here. */
  phoneCode(retry?: boolean): Promise<OtherComputerPhoneCode>;
  /**
   * This device's session on the kept computer; null when none is kept. `current` only while the
   * client in use is that session's own, with its own state (`state`); and this computer's engine.
   */
  paired(): {
    device: string;
    current: boolean;
    state: ClawtrateState | null;
    here: string | null;
  } | null;
  /** Paired devices: the client in use, and this app's device there while that is the kept one's. */
  devicesOn(): DevicesOn | null;
};

export async function withOtherComputer(
  options: OtherComputerOptions,
): Promise<OtherComputerRuntime> {
  const { local, store: kept$, open, deviceName } = options;
  const now = options.now ?? Date.now;
  const joinWaitMs = options.joinWaitMs ?? JOIN_WAIT_MS;
  const revokeWaitMs = options.revokeWaitMs ?? REVOKE_WAIT_MS;
  const giveUpMs = options.giveUpMs ?? GIVE_UP_MS;
  const quietRetryMs = options.quietRetryMs ?? QUIET_RETRY_MS;
  /** The next quiet try, once the client gave up. */
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const localClient = local.client as EngineClient;
  let kept = await kept$.load();
  // A failed deletion leaves a row for Try again, without a session to use or a view to keep.
  let removing: Pick<KeptComputer, "host" | "name"> | null = null;
  let forgetting: Promise<void> | null = null;
  let remote: EngineClient | null = null;
  /** The session `remote` is this device's, so a client is never taken for another's. */
  let remoteFor: string | null = null;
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
  let pairing: { host: string; name: null } | null = null;
  // Order the changes as well as the writes. Forget detaches at once and deletes after any
  // write already in progress. A failed change must leave the queue open for Try again.
  let changes = Promise.resolve();
  const change = <T>(job: () => Promise<T>) => {
    const done = changes.then(job);
    changes = done.then(
      () => {},
      () => {},
    );
    return done;
  };
  /**
   * The wait for the other computer's engine, until it is connected: from when it was chosen, the
   * app started on it, or it dropped, with the tries that failed since; and the latest try's time.
   */
  let wait: MachineWait | null = null;
  let triedAt: number | null = null;
  /** Whether a Try now restart is under way, and whether the current client came from one. */
  let retrying = false;
  let freshTried = false;

  const permanentRefusal = (code: string | undefined) =>
    code === DEVICE_SESSION_ENDED ||
    code === PAIR_CODE_REFUSED ||
    code === DEVICE_NAME_INVALID ||
    code === "AUTH_TOKEN_MISMATCH";

  const deviceClient = (device: PairedDevice) =>
    createEngineClient({ device, open, fileLimits: ENGINE_SEND_LIMITS });
  const current = (): EngineClient => (kept?.current && remote) || localClient;

  /** What the windows see: the client in use, and the other computer, when there is one. */
  const shown = (): ClawtrateState => {
    const state = current().state;
    const other = kept ?? removing;
    if (other === null) return state;
    const on = kept?.current === true && remote !== null;
    const name =
      (on && remote!.state.connection.gatewayName) || other.name || computerOf(other.host);
    const here = localClient.state.connection.computer ?? "this computer";
    const otherComputer: OtherComputer = { name, host: other.host, current: on, here };
    const waiting = wait !== null && state.connection.status !== "connected" ? { wait } : {};
    const connection = on
      ? // Its engine, said by its name, before its first welcome too.
        { ...state.connection, engine: true as const, computer: name, otherComputer, ...waiting }
      : { ...state.connection, otherComputer };
    return { ...state, connection };
  };
  const store: Store<ClawtrateState> = createStore(shown());
  const refresh = () => store.set(shown());
  let unfollow = (): void => {};
  /** Follows the client in use, and keeps the name its engine reports. */
  const follow = () => {
    unfollow();
    const client = current();
    if (client === remote) waited(client.state.connection);
    unfollow = client.store.subscribe(() => {
      if (client === remote) waited(client.state.connection);
      const named = client === remote ? client.state.connection.gatewayName : null;
      if (kept !== null && named && named !== kept.name) {
        const updated = { ...kept, name: named };
        kept = updated;
        void change(async () => {
          if (kept === updated) await kept$.save(updated);
        });
      }
      refresh();
    });
    refresh();
  };

  /** Each window's session, moved to the client in use on a switch. */
  const sessions = new Set<{
    inner: BridgeSession;
    policy: BridgePolicy;
    recovery: StartRecovery;
  }>();
  const sessionOf = (policy: BridgePolicy, recovery: StartRecovery) =>
    current() === localClient
      ? local.session(policy, recovery)
      : windowSession(current(), policy, false, retryRemote, recovery);
  /** `reopen`: a fresh client for the same computer, where each window's open tasks are followed again. */
  const switched = (reopen = false) => {
    for (const held of sessions) {
      const open = reopen ? [...held.inner.openTasks()] : [];
      held.inner.dispose();
      held.inner = sessionOf(held.policy, held.recovery);
      for (const key of open) void held.inner.apply({ type: "openSession", key }).catch(() => {});
    }
    follow();
  };

  /**
   * Each try by itself that failed is a new time for the next one (`retryAt`): the first after a
   * connection is a drop, which starts a wait of its own, and each later one a failed try. A try
   * that failed `giveUpMs` or more into the wait is the last by itself: the client then tries only
   * quietly, every `quietRetryMs`, and the card stays until one gets in.
   */
  const waited = ({ status, retryAt, error }: ClawtrateState["connection"]) => {
    if (status === "connected") {
      wait = null;
      freshTried = false;
    } else if (status === "reconnecting" && retryAt !== null && retryAt !== triedAt) {
      wait = wait === null ? { since: now(), failed: 0 } : { ...wait, failed: wait.failed + 1 };
      if (wait.failed > 0 && now() - wait.since >= giveUpMs) {
        wait = { ...wait, gaveUp: { why: "unreachable" } };
        // Outside the client's own update: its next try is called off, its address kept, and a
        // quiet one set.
        const client = remote;
        queueMicrotask(() => {
          if (remote !== client || !wait?.gaveUp || client === null) return;
          client.pause();
          clearTimeout(quiet);
          quiet = setTimeout(() => {
            if (remote === client && wait?.gaveUp) client.retry();
          }, quietRetryMs);
        });
      }
    } else if (status === "error") {
      const code = error?.code;
      // A fresh connection started by Try now was refused again (not an ended session or another
      // version, which have their own screens): say what to do instead of looping on Try now.
      const stopped = freshTried && code !== DEVICE_SESSION_ENDED && code !== "PROTOCOL_MISMATCH";
      wait = {
        ...(wait ?? { since: now(), failed: 0 }),
        ...(stopped ? { stopped: true as const } : {}),
      };
    }
    triedAt = retryAt;
  };
  const startRemote = (device: PairedDevice, host: string) => {
    remote?.stop();
    remote = deviceClient(device);
    remoteFor = device.id;
    wait = { since: now(), failed: 0 };
    triedAt = null;
    void remote.connect({ url: engineUrl(host) });
  };
  const markStopped = () => {
    wait = { ...(wait ?? { since: now(), failed: 0 }), stopped: true };
    refresh();
  };
  /**
   * Try now: a client that still holds its address dials again on its own; one that stopped
   * (`address === null`) starts a fresh connection from its saved details, the same way launch
   * does, or says what to do when a fresh start is impossible.
   */
  const retryRemote = async () => {
    if (retrying || wait?.stopped || !kept?.current || remote === null) return;
    retrying = true;
    try {
      const client = remote;
      const active = kept;
      if ((await client.savedSettings()) !== null) {
        if (remote !== client) return;
        // After it gave up, Try now is a new wait.
        if (wait?.gaveUp) {
          wait = { since: now(), failed: 0 };
          triedAt = null;
        }
        client.retry();
        return;
      }
      if (remote !== client || kept !== active || !kept.current) return;
      const code = client.state.connection.error?.code;
      if (permanentRefusal(code)) {
        if (code !== DEVICE_SESSION_ENDED) markStopped();
        return;
      }
      const saved = await kept$.load().catch(() => null);
      if (remote !== client || kept !== active || !kept.current) return;
      if (
        saved === null ||
        !saved.current ||
        saved.device.id !== active.device.id ||
        saved.device.id.length === 0 ||
        saved.device.token.length === 0 ||
        savedEngineUrl(saved.host, true) === null
      ) {
        markStopped();
        return;
      }
      kept = { ...saved, name: active.name ?? saved.name };
      freshTried = true;
      startRemote(kept.device, kept.host);
      switched(true);
    } finally {
      retrying = false;
    }
  };
  const detachRemote = () => {
    clearTimeout(quiet);
    remote = null;
    remoteFor = null;
    wait = null;
    triedAt = null;
    freshTried = false;
  };

  /** Give the engine a bounded chance to revoke, independently of the local write. */
  const revoke = async ({ device, host }: KeptComputer, existing: EngineClient | null) => {
    const client = existing ?? deviceClient(device);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = (): void => {};
    try {
      if (client.state.connection.error?.code === DEVICE_SESSION_ENDED) return;
      if (existing === null) await client.connect({ url: engineUrl(host) });
      else if (client.state.connection.status !== "connected") client.retry();
      const gone = new Promise<void>((resolve) => (timer = setTimeout(resolve, revokeWaitMs)));
      const connected = new Promise<void>((resolve) => {
        const check = () => {
          if (client.state.connection.status === "connected") resolve();
        };
        stop = client.store.subscribe(check);
        check();
      });
      await Promise.race([
        connected.then(() => client.call("device.revoke", { deviceId: device.id })),
        gone,
      ]);
    } catch {
      // The engine may be unreachable or may already have ended the session.
    } finally {
      clearTimeout(timer);
      stop();
      client.stop();
    }
  };

  const forget = () => {
    if (forgetting !== null) return forgetting;
    const before = kept;
    removing ??= before ? { host: before.host, name: before.name } : pairing;
    if (removing === null) return Promise.resolve();
    const client = remote;
    pairing = null;
    kept = null;
    detachRemote();
    const deleted = change(() => kept$.save(null));
    const revoked = before && revoke(before, client);
    forgetting = deleted
      .finally(() => revoked)
      .then(() => {
        removing = null;
        refresh();
      })
      .finally(() => {
        forgetting = null;
      });
    if (client) switched();
    else refresh();
    return forgetting;
  };

  /** Pairs with a link's code on a connection of its own, which never dials twice. */
  const pair = (url: string, code: string, name: string) =>
    new Promise<PairedDevice | Exclude<OtherComputerAnswer, { kind: "connected" }>>((resolve) => {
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
        if (status === "connected" && paired) end(paired);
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

  if (kept?.current) startRemote(kept.device, kept.host);
  follow();

  const runtime: OtherComputerRuntime = {
    client: {
      store,
      get state() {
        return store.get();
      },
      handlingEvent: () => current().handlingEvent(),
      start: async () => {},
      stop: () => {},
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
      unfollow();
      clearTimeout(quiet);
      remote?.stop();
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
      const name = computerOf(link.host);
      if (pairing || removing) return { kind: "failed", name };
      see(link.code);
      const attempt = { host: link.host, name: null };
      pairing = attempt;
      try {
        const outcome = await pair(link.url, link.code, name);
        if (!("token" in outcome)) return outcome;
        seen.delete(link.code);
        const next = { ...attempt, device: outcome, current: true };
        // Only replace the working session once its replacement is saved. Forget can cancel
        // this pairing either while the engine answers or while the write is in progress.
        const connected = await change(async () => {
          if (pairing !== attempt) return false;
          try {
            await kept$.save(next);
          } catch {
            return false;
          }
          if (pairing !== attempt) return false;
          const before = kept;
          const client = remote;
          detachRemote();
          kept = next;
          startRemote(outcome, link.host);
          switched();
          if (before && client) void revoke(before, client);
          return true;
        });
        if (connected) return { kind: "connected" };
        await revoke(next, null);
        return { kind: "failed", name };
      } finally {
        if (pairing === attempt) pairing = null;
      }
    },
    async use(computer) {
      // A session that engine ended is of no more use: it goes with the way back.
      if (computer === "this" && remote?.state.connection.error?.code === DEVICE_SESSION_ENDED)
        return forget();
      return change(async () => {
        const useOther = computer === "other";
        if (kept === null || kept.current === useOther) return;
        const next = { ...kept, current: useOther };
        await kept$.save(next);
        if (kept === null) return; // Forgotten while this switch was being saved.
        kept = next;
        if (useOther) {
          freshTried = false;
          startRemote(next.device, next.host);
        } else {
          remote?.stop();
          detachRemote();
        }
        switched();
      });
    },
    forget,
    paired: () => {
      if (kept === null) return null;
      const own = kept.current && remote !== null && remoteFor === kept.device.id ? remote : null;
      return {
        device: kept.device.id,
        current: own !== null,
        state: own?.state ?? null,
        here: localClient.state.connection.gatewayId,
      };
    },
    devicesOn: () =>
      current() === localClient
        ? { client: localClient, self: null }
        : remoteFor === kept?.device.id
          ? { client: current(), self: kept.device.id }
          : null,
    async phoneCode() {
      if (!kept?.current || remote?.state.connection.status !== "connected")
        return { kind: "failed" };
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
