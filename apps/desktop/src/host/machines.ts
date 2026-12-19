// Bots on a machine reached over SSH: the app lists the person's machines, sets Clawtrate up on one
// through `@clawtrate/machines` a step at a time, and works with its bots through a forward of its
// own, one machine at a time, as it does with another computer. Over the other computer's runtime:
// while the machine is in use the windows see its engine, otherwise what that runtime shows.

import {
  createStore,
  GIVE_UP_MS,
  QUIET_RETRY_MS,
  type ConnectionError,
  type BridgePolicy,
  type BridgeSession,
  type ClawtrateState,
  type MachineCall,
  type MachineResult,
  type MachineRun,
  type OtherComputerPhoneCode,
  type PhoneJoined,
  type PhoneRemoval,
  type ReadingPlace,
  type Store,
  type Transcript,
  type WaitGaveUp,
} from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import {
  createEngineClient,
  createStartRecovery,
  DEVICE_SESSION_ENDED,
  ENGINE_SEND_LIMITS,
  engineLink,
  engineUrl,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  handedForSave,
  type EngineClient,
  type EngineSocket,
  type PairedDevice,
  type StartRecovery,
} from "@clawtrate/engine-client";
import {
  CHECK_WAIT_MS,
  connect,
  foundMachines,
  install,
  isName,
  keepRunning,
  look,
  phoneCode,
  reach,
  remove,
  type ConnectResult,
  type PhoneAddress,
  type StepId,
  type Transport,
} from "@clawtrate/machines";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { Duplex } from "node:stream";
import { windowSession } from "./engine-runtime.ts";
import { throughSocket, throughStream } from "./machine-socket.ts";
import { keep as keepLatest } from "./phone-wifi.ts";
import { JOIN_WAIT_MS, REVOKE_WAIT_MS, type OtherComputerRuntime } from "./other-computer.ts";
import { pairingId, type Pairing, type SavedView, type SavedViews } from "./saved-view.ts";

/**
 * Why `ssh` can't get in, when trying again can't change it by itself: the host isn't known yet,
 * its key can't be checked, or it refused the sign-in. Null for anything a later try may get past.
 */
export function lasting(reached: MachineResult): WaitGaveUp | null {
  switch (reached.state) {
    case "host-unknown": {
      const runOnce = (reached as { runOnce?: unknown }).runOnce;
      return typeof runOnce === "string" ? { why: "host-unknown", runOnce } : null;
    }
    case "key-not-kept":
      return { why: "key-not-kept" };
    case "sign-in-failed":
      return { why: "sign-in-failed" };
    default:
      return null;
  }
}

/** What the machine's cards read once its engine let this device go, whichever client saw it. */
const SESSION_ENDED: ConnectionError = {
  code: DEVICE_SESSION_ENDED,
  message: "This device is no longer let in to the engine. Pair it again.",
  hint: null,
};

/**
 * A removal that failed after `ssh` couldn't reach the machine to revoke this device either: said
 * as not reached. `no-answer` stays the package's: the machine answered, the uninstall didn't.
 */
const UNREACHED: MachineResult & { at: string } = { state: "remove-failed", at: "reach" };
const NO_ANSWER: MachineResult & { at: string } = { state: "remove-failed", at: "no-answer" };

/**
 * A pairing code is sent only while at least this much of it is left, by its `expiresAt` on this
 * computer's clock, so that it reaches the engine before its end.
 */
export const PAIR_SEND_MARGIN_MS = 15_000;

/** A phone's link to the engine at `phone`, its host written as the engine's tunnel writes it. */
const phoneLink = ({ host, port }: PhoneAddress, code: string) =>
  engineLink(port === 443 ? host : `${host}:${port}`, code);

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
  transport: Transport<Duplex>;
  store: MachineStore;
  /** The release's engine package that `install` takes, or null when this build has none. */
  pkg: unknown;
  /** The name this device gives the machine's engine. */
  deviceName: string;
  /** Dials an engine through a forward's socket (`throughSocket`). */
  open?: (socketPath: string, url: string) => EngineSocket;
  joinWaitMs?: number;
  revokeWaitMs?: number;
  /** The first wait before reconnecting by itself; each failed try doubles it, up to `RETRY_MAX_MS`. */
  retryFirstMs?: number;
  /** How long it keeps reconnecting by itself while its tries fail; `GIVE_UP_MS` unless a test shortens it. */
  giveUpMs?: number;
  /** How often it tries quietly once it gave up; `QUIET_RETRY_MS` unless a test shortens it. */
  quietRetryMs?: number;
  /** Where the last view of the machine or computer in use is kept, to reopen on it at once. */
  views?: SavedViews;
};

/** The runtime the windows use, and what only the host's own page may ask of it. */
export type MachinesRuntime = OtherComputerRuntime & {
  found(): ReturnType<typeof foundMachines>;
  /** Adds the machine named `name`; its progress is on `connection.machine.run`. */
  add(name: string): void;
  /** Connects the machine in use again over SSH, pairing again when that engine ended this device. */
  connectAgain(): void;
  /** Retries only the ended check the window displayed. */
  retryCheck(name: string, key: number): void;
  /**
   * This device let go there, then Clawtrate removed from the machine, then the machine forgotten
   * here. One that fails keeps the machine here, with its result.
   */
  remove(): Promise<MachineResult>;
  /** Forgets the machine here only: Clawtrate and its bots stay there. */
  forgetHere(): Promise<void>;
  useMachine(computer: "this" | "machine"): Promise<void>;
  /** Removes the phone that joined the machine in use with a code made there, and no other device. */
  phoneRemove(deviceId: string): Promise<PhoneRemoval>;
  /** Set once `close` is called: after it every machine command is refused. */
  readonly closed: boolean;
  /** Ends what runs on a machine and closes its forward, for good: before the app quits. */
  close(): Promise<void>;
  /**
   * The page of the Tailscale check the try under way waits on, for the main process to check and
   * open when the person asks; null when none waits. Never shown, kept or logged.
   */
  checkLink(): string | null;
};

/**
 * The new client's state with the bots, tasks and their read its last client had, until its own
 * read lands. A chat it has read itself wins; one it is still loading shows the last one meanwhile.
 */
export function withCarried(own: ClawtrateState, held: ClawtrateState): ClawtrateState {
  const transcripts = { ...held.transcripts };
  for (const [taskId, transcript] of Object.entries(own.transcripts))
    if (transcript.status !== "loading" || !(taskId in transcripts))
      transcripts[taskId] = transcript;
  return {
    ...own,
    bots: held.bots,
    tasksByBot: held.tasksByBot,
    transcripts,
    discovery: {
      ...own.discovery,
      tasksRead: held.discovery.tasksRead,
      botsRead: held.discovery.botsRead ?? null,
    },
  };
}

/** Whether `key` is one of the tasks listed. */
const listed = (state: ClawtrateState, key: string) =>
  Object.values(state.tasksByBot).some((tasks) => tasks.some((task) => task.key === key));

/**
 * The live state with the saved view of the same pairing and engine where its own reads haven't
 * come, carried as a reconnect's are (`withCarried`): its bots and tasks until the bot list lands,
 * and the task it had open, while a window still has it open (`selected`) and it is still listed,
 * until that task's own read does: with its kept chat, or held with none kept. Marked as saved
 * while any of it shows; null once none does. Never the discovery, connection or access it had.
 */
export function withSaved(
  own: ClawtrateState,
  view: SavedView,
  selected: string | null = view.selected,
): ClawtrateState | null {
  const sidebarLive = Boolean(own.discovery.botsRead);
  const key = view.selected;
  const mine = key === null ? undefined : own.transcripts[key];
  const waiting =
    key !== null &&
    key === selected &&
    (mine === undefined || mine.status === "loading") &&
    (!sidebarLive || listed(own, key));
  if (sidebarLive && !waiting) return null;
  const chat = waiting ? view.chat : null;
  const transcripts: Record<string, Transcript> = chat === null ? {} : { [key!]: chat };
  const state = sidebarLive
    ? { ...own, transcripts: { ...own.transcripts, ...transcripts } }
    : withCarried(own, {
        ...own,
        bots: view.bots,
        tasksByBot: view.tasksByBot,
        transcripts,
        discovery: own.discovery,
      });
  const saved = {
    at: view.at,
    tasks: waiting ? [key!] : [],
    url: view.url,
    engineId: view.engineId,
    // Only a view an older build kept proves whose its drafts were: one this build kept, never.
    ...(view.draftsPerEngine
      ? {}
      : {
          covers: Object.values(view.tasksByBot).flatMap((tasks) => tasks.map((task) => task.key)),
        }),
    ...(chat !== null && view.place !== null ? { place: view.place } : {}),
  };
  return { ...state, connection: { ...state.connection, saved } };
}

type Operation = "add" | "again" | "auto" | "remove";
/** The forward a client dials through. */
type Held = { close(): Promise<void>; streamDropped?: () => void };
type Route = string | { dial: () => Duplex; onOpen: () => void };

export async function withMachines(options: MachinesOptions): Promise<MachinesRuntime> {
  const { computers, transport, store: kept$, pkg, deviceName } = options;
  const views = options.views ?? null;
  const open = (route: Route, url: string) =>
    typeof route === "string"
      ? (options.open ?? throughSocket)(route, url)
      : throughStream(route.dial, url, route.onOpen);
  const joinWaitMs = options.joinWaitMs ?? JOIN_WAIT_MS;
  const revokeWaitMs = options.revokeWaitMs ?? REVOKE_WAIT_MS;
  const retryFirstMs = options.retryFirstMs ?? RETRY_FIRST_MS;
  const giveUpMs = options.giveUpMs ?? GIVE_UP_MS;
  const quietRetryMs = options.quietRetryMs ?? QUIET_RETRY_MS;
  let kept = await kept$.load();
  let run: MachineRun | null = null;
  /** The machine's client and the forward it dials through, while the app uses or removes it. */
  let client: EngineClient | null = null;
  let forward: Held | null = null;
  /** This device's session there has ended: that engine let it go, or this app revoked it. */
  let revoked = false;
  /** The latest removal's result, while the machine stays kept. */
  let removal: MachineResult | null = null;
  let closed = false;
  /**
   * The fence: one thing at a time holds the machine's forward and writes `kept` (a run, a
   * reconnect, a switch, a removal). A removal holds it from its start, and a quit ends it for good.
   */
  let busy = false;
  let removing: Promise<MachineResult> | null = null;
  let running: Promise<void> = Promise.resolve();
  let stopRun = new AbortController();
  /** Reconnecting by itself after a drop: the wait, and how many tries failed in a row. */
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  /** When the next try by itself is due, while one is waiting; and whether a try is under way. */
  let retryAt: number | null = null;
  let dialing = false;
  /** When the wait for the machine in use began: it was chosen, the app started, or it dropped. */
  let waitSince = Date.now();
  /** Why reconnecting by itself stopped in this wait, once it has; Try now starts a new wait. */
  let gaveUp: WaitGaveUp | null = null;
  /**
   * The machine's bots, tasks, chats and their read from the client a reconnect replaced, shown
   * until the new client's own read of the same machine lands, as one client keeps them across a
   * reconnect of its own. Another machine never takes them.
   */
  let carried: { name: string; engineId: string; state: ClawtrateState } | null = null;
  /** The machine's engine speaks another version: said until a try lets this device in. */
  let mismatch: ConnectionError | null = null;
  /** Counts each stop of the reconnect, so a try waiting for the fence knows it was stopped. */
  let retryStops = 0;
  /**
   * Tailscale holds the try under way, on the machine `name`, for a check in the browser: its page,
   * held here only for that try, or null once it ended unanswered. Keep the operation here.
   * Two attempts can start in the same millisecond.
   */
  let checkKey = 0;
  let check: { name: string; key: number; why: Operation; link: string | null } | null = null;
  /** The ids of the codes made here for a phone, and of the phones that joined with them. */
  const phoneCodes = new Set<string>();
  const phonesJoined = new Set<string>();
  /** The latest phone that joined with a code made here, as the machine's engine said it. */
  let phoneJoined: PhoneJoined | null = null;
  /**
   * The view kept of the pairing the app started on, shown until its live one has replaced it, and
   * never again after; the task a window opened last; and the sessions whose views are known.
   */
  let saved: { id: string; view: SavedView } | null = null;
  let selected: string | null = null;
  /** Where the reader is in each task a window opened, as the windows said. */
  const places = new Map<string, ReadingPlace | null>();
  let pairedMachine: string | null = null;
  let pairedComputer: string | null = null;

  const using = () => kept?.current === true && client !== null;
  const free = () => !busy && !closed && removing === null;

  /** What the windows see: the machine's engine while it is in use, else the other runtime's. */
  const shown = (): ClawtrateState => {
    const machine =
      kept === null && run === null
        ? null
        : {
            kept: kept && { name: kept.name, current: kept.current, revoked, removal },
            run,
            ...(check === null
              ? {}
              : {
                  check: {
                    state: check.link === null ? ("ended" as const) : ("waiting" as const),
                    name: check.name,
                    key: check.key,
                  },
                }),
          };
    if (!using()) {
      const state = savedOver(computers.client.state, false);
      return machine === null ? state : { ...state, connection: { ...state.connection, machine } };
    }
    const here = computers.client.state.connection;
    const name = kept!.name;
    const own = client!.state;
    const held =
      carried?.name === name &&
      carried.engineId === own.connection.gatewayId &&
      !own.discovery.botsRead
        ? carried.state
        : null;
    const state = savedOver(held ? withCarried(own, held) : own, revoked || mismatch !== null);
    // A session that engine ended reads as such on the machine's cards, whichever client says it.
    // Otherwise, until it is connected, the wait: the client before its first try is connecting.
    const { status } = state.connection;
    const unconnected =
      status === "connected"
        ? {}
        : revoked
          ? { status: "error" as const, error: SESSION_ENDED, retryAt: null }
          : mismatch
            ? { status: "error" as const, error: mismatch, retryAt }
            : {
                status: status === "idle" ? ("connecting" as const) : status,
                retryAt,
                wait: {
                  since: waitSince,
                  failed: attempt,
                  ...(gaveUp === null ? {} : { gaveUp }),
                },
              };
    return {
      ...state,
      connection: {
        ...state.connection,
        ...unconnected,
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
        ...(phoneJoined === null ? {} : { joined: phoneJoined }),
      },
    };
  };
  /** This device's session on the machine or computer in use, while one is. */
  const pairingNow = (): Pairing | null => {
    if (using()) return { kind: "machine", device: kept!.device.id };
    // The computer only while the windows are on it and its own client is the one in use.
    const other = computers.paired();
    return other?.current && computers.client.state.connection.otherComputer?.current === true
      ? { kind: "computer", device: other.device }
      : null;
  };
  /**
   * `state` with the saved view, while it is of the pairing in use and of the engine that answers,
   * and that pairing can be used. An engine of another id there replaced the one it was kept from.
   */
  function savedOver(state: ClawtrateState, refused: boolean): ClawtrateState {
    if (saved === null) return state;
    const pairing = pairingNow();
    const { error, gatewayId } = state.connection;
    const ended =
      refused || error?.code === DEVICE_SESSION_ENDED || error?.code === "PROTOCOL_MISMATCH";
    const replaced = gatewayId !== null && gatewayId !== saved.view.engineId;
    const over =
      pairing === null || pairingId(pairing) !== saved.id || ended || replaced
        ? null
        : withSaved(state, saved.view, selected);
    if (over !== null) return over;
    // A folder the disk wouldn't let go is never read: no pairing in use names it again.
    if (replaced && pairing !== null && pairingId(pairing) === saved.id)
      void views?.clear(pairing).catch(() => {});
    saved = null;
    return state;
  }
  /**
   * A session no longer of use here (forgotten, removed, replaced, or ended by that engine) takes
   * what was kept of its view with it; the live view of the one in use is kept, now and then.
   */
  const keepViews = (opened: string | null = null) => {
    // After a quit, nothing more is kept.
    if (views === null || closed) return;
    const machineNow = kept?.device.id ?? null;
    if (pairedMachine !== null && (machineNow !== pairedMachine || revoked))
      void views.forget({ kind: "machine", device: pairedMachine }).catch(() => {});
    pairedMachine = revoked ? null : machineNow;
    const other = computers.paired();
    const otherEnded =
      other?.current === true &&
      !using() &&
      computers.client.state.connection.error?.code === DEVICE_SESSION_ENDED;
    const computerNow = other?.device ?? null;
    if (pairedComputer !== null && (computerNow !== pairedComputer || otherEnded))
      void views.forget({ kind: "computer", device: pairedComputer }).catch(() => {});
    pairedComputer = otherEnded ? null : computerNow;
    const pairing = pairingNow();
    if (pairing === null || (using() && revoked)) return;
    // Only the pairing's own client's state is kept as its view, never another's shown meanwhile,
    // and never this computer's own engine's.
    const live = using() ? client!.state : other?.state;
    if (!live || live.connection.gatewayId === other?.here) return;
    // A preview shares the live transcripts. Only a chat a window actually shows
    // can replace its saved text and reading place, even if a preview stays open.
    const transcripts: ClawtrateState["transcripts"] = {};
    for (const { reading } of sessions) {
      if (reading !== null && live.transcripts[reading])
        transcripts[reading] = live.transcripts[reading];
    }
    views.keep(pairing, { ...live, transcripts }, selected, places, opened);
  };
  const store: Store<ClawtrateState> = createStore(shown());
  const refresh = () => {
    keepViews();
    store.set(shown());
  };
  computers.client.store.subscribe(refresh);
  let unfollow = (): void => {};
  const follow = () => {
    unfollow();
    const followed = client;
    const changed = () => {
      if (followed !== client) return;
      if (followed?.state.connection.error?.code === DEVICE_SESSION_ENDED) revoked = true;
      // A WebSocket close handshake can finish ssh cleanly even when the engine went away.
      if (followed?.state.connection.status === "reconnecting") forward?.streamDropped?.();
      if (followed?.state.discovery.botsRead) carried = null;
      refresh();
    };
    const unsubscribe = followed?.store.subscribe(changed) ?? (() => {});
    // A phone that joined with a code made here, as that engine says it, by the code's id.
    const unpaired =
      followed?.onDevicePaired(({ codeId, deviceId, name }) => {
        if (!phoneCodes.has(codeId)) return;
        keepLatest(phonesJoined, deviceId);
        phoneJoined = { codeId, deviceId, name };
        refresh();
      }) ?? (() => {});
    unfollow = () => {
      unsubscribe();
      unpaired();
    };
    // A close between the welcome and saving this machine can predate the subscription.
    changed();
  };

  /** Each window's session, moved on a switch. On the machine, Try now reconnects at once. */
  type WindowView = {
    inner: BridgeSession;
    policy: BridgePolicy;
    recovery: StartRecovery;
    reading: string | null;
  };
  const sessions = new Set<WindowView>();
  const sessionOf = (policy: BridgePolicy, recovery: StartRecovery): BridgeSession => {
    if (!using()) return computers.session(policy, recovery);
    const session = windowSession(client!, policy, false, undefined, recovery);
    return {
      ...session,
      apply: (command) => {
        if (command.type !== "retry") return session.apply(command);
        reconnect(true);
        return Promise.resolve(undefined as never);
      },
    };
  };
  /** `reopen`: the same engine again, where what each window had open is read afresh. */
  const switched = (reopen = false) => {
    for (const held of sessions) {
      const open = reopen ? [...held.inner.openTasks()] : [];
      if (!reopen) held.reading = null;
      held.inner.dispose();
      held.inner = sessionOf(held.policy, held.recovery);
      for (const key of open) void held.inner.apply({ type: "openSession", key }).catch(() => {});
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

  /**
   * Runs `body` inside the fence: null, and nothing run, when something holds it. To wait for the
   * fence, `while (busy) await running;` comes right before, in the same function: another waiter
   * can take the fence between a release and any later step.
   */
  const fenced = <T>(body: (signal: AbortSignal) => Promise<T>): Promise<T> | null => {
    if (busy || closed) return null;
    busy = true;
    // The fence is free again before anyone hears how it went.
    const done = body(stopRun.signal).then(
      (value) => {
        busy = false;
        return value;
      },
      (error: unknown) => {
        busy = false;
        throw error;
      },
    );
    running = done.then(
      () => {},
      () => {},
    );
    return done;
  };
  const stopRetry = () => {
    clearTimeout(retry);
    retry = undefined;
    retryAt = null;
    retryStops++;
  };
  /** Ends what holds the fence, and waits for it; the wait before a reconnect goes too. */
  const endRun = async () => {
    stopRetry();
    stopRun.abort();
    if (check !== null) {
      check = null;
      refresh();
    }
    await running;
    stopRun = new AbortController();
  };

  const deviceClient = (device: PairedDevice, route: Route) =>
    createEngineClient({
      device,
      open: (url) => open(route, url),
      reconnect: false,
      fileLimits: ENGINE_SEND_LIMITS,
    });

  /**
   * Dials `url`: let in by `engineId`, refused as a session that engine ended, or anything else.
   * A dial still short of its upgrade at `sendBy` is let go.
   */
  const joined = (
    next: EngineClient,
    url: string,
    engineId: string,
    signal: AbortSignal,
    watching: ReturnType<typeof watch>,
    sendBy?: number,
  ) =>
    new Promise<"in" | "ended" | "mismatch" | "failed">((resolve) => {
      const end = (outcome: "in" | "ended" | "mismatch" | "failed") => {
        stopWaiting();
        signal.removeEventListener("abort", aborted);
        stop();
        resolve(outcome);
      };
      const aborted = () => end("failed");
      const stop = next.store.subscribe(() => {
        const { status, error, gatewayId } = next.state.connection;
        if (status === "connected") end(gatewayId === engineId ? "in" : "failed");
        else if (status === "error")
          end(
            error?.code === DEVICE_SESSION_ENDED
              ? "ended"
              : error?.code === "PROTOCOL_MISMATCH"
                ? "mismatch"
                : "failed",
          );
        else if (status === "reconnecting") end("failed");
      });
      const stopWaiting = watching.joining(aborted, sendBy);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) return aborted();
      void next.connect({ url }).catch(aborted);
    });

  /**
   * Lets go of a session there, the revoke within the wait, then of its client and forward. Says
   * whether that engine took the revoke.
   */
  const letGo = async (was: EngineClient, deviceId: string, held: Held | null) => {
    let taken = false;
    if (was.state.connection.status === "connected") {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        was
          .call("device.revoke", { deviceId })
          .then(() => (taken = true))
          .catch(() => {}),
        new Promise((done) => (timer = setTimeout(done, revokeWaitMs))),
      ]);
      clearTimeout(timer);
    }
    was.stop();
    await held?.close();
    return taken;
  };

  /**
   * Tailscale SSH's check for one try's SSH calls: each page it asks at is shown under `key`, and
   * null, a call that asked came back whole, clears it. `end` closes the try: a page still
   * unanswered is said as ended, until the next try.
   */
  const watch = (name: string, key: number, why: Operation, signal: AbortSignal) => {
    if (check !== null) {
      check = null;
      refresh();
    }
    // A link `ssh` prints after this try settled is never this try's.
    let trying = true;
    let changeWait: ((waiting: boolean) => void) | undefined;
    const onCheck = (page: string | null) => {
      if (!trying || signal.aborted || (page === null && check === null)) return;
      // Only the first page extends this dial.
      if (page !== null && check === null) changeWait?.(true);
      check = page === null ? null : { name, key, why, link: page };
      refresh();
    };
    return {
      /** Until the upgrade, the wait never runs past `sendBy`, when a code would go too late. */
      joining: (expired: () => void, sendBy = Infinity) => {
        const until = (ms: number) => setTimeout(expired, Math.min(ms, sendBy - Date.now()));
        let timer = until(joinWaitMs);
        changeWait = (waiting) => {
          clearTimeout(timer);
          timer = waiting ? until(CHECK_WAIT_MS) : setTimeout(expired, joinWaitMs);
        };
        return () => {
          changeWait = undefined;
          clearTimeout(timer);
        };
      },
      onCheck,
      /** A stream's upgrade went through: its check was answered, and the welcome wait starts. */
      opened: () => {
        if (trying && !signal.aborted) changeWait?.(false);
        onCheck(null);
      },
      end: () => {
        if (!trying) return;
        trying = false;
        if (check === null) return;
        check = signal.aborted || why === "remove" ? null : { ...check, link: null };
        refresh();
      },
    };
  };

  /**
   * Connects to the machine's engine over SSH, holds the forward, and lets a client in through it:
   * with this device's session there, else (or when that engine ended it, when adding or connecting
   * again by a press) with the code made for this connection, redeemed at once and then dropped.
   * Reconnecting by itself and removing never pair. The machine's client and forward are swapped
   * only once it is in. Null when it is; else why not, in the package's words.
   */
  const link = async (
    name: string,
    signal: AbortSignal,
    why: Operation,
    key = ++checkKey,
  ): Promise<MachineResult | null> => {
    if (closed) throw new Error("Closed.");
    const watching = watch(name, key, why, signal);
    const pairsOnPress = why === "add" || why === "again";
    return establish(name, signal, pairsOnPress, watching).finally(watching.end);
  };

  const establish = async (
    name: string,
    signal: AbortSignal,
    pairsOnPress: boolean,
    watching: ReturnType<typeof watch>,
  ): Promise<MachineResult | null> => {
    const made = await connect(transport, name, { signal, onCheck: watching.onCheck });
    if (made.state !== "connected") return made;
    // Nothing kept refers to `made`, which holds the code: only these.
    const { engineId, ended } = made;
    const route =
      made.socketPath === null ? { dial: made.dial, onOpen: watching.opened } : made.socketPath;
    const held: Held = { close: made.close };
    const url = engineUrl(`127.0.0.1:${made.enginePort}`);
    let device = kept?.name === name ? kept.device : null;
    let next: EngineClient | null = null;
    let pairs = device === null && pairsOnPress;
    // The package's own words for a connection that didn't let this device in.
    let failed: ConnectResult = { state: "connect-failed", at: "pair" };
    if (device !== null) {
      next = deviceClient(device, route);
      const outcome = await joined(next, url, engineId, signal, watching);
      if (outcome !== "in") {
        if (outcome === "mismatch") mismatch = next.state.connection.error;
        next.stop();
        next = null;
        if (outcome === "ended") revoked = true;
        pairs = outcome === "ended" && pairsOnPress;
      }
    }
    // Over Windows streams the code is made only now: a check the saved session's dial waited on
    // spent none of its time.
    const coded = !pairs
      ? null
      : made.socketPath !== null
        ? ({ state: "made", code: made.code, expiresAt: made.expiresAt } as const)
        : await made.pair().catch(async (error: unknown) => {
            await held.close();
            throw error;
          });
    if (coded !== null && coded.state !== "made") failed = coded;
    // The code goes while `PAIR_SEND_MARGIN_MS` of it is left; a dial a check still holds then is
    // let go unsent.
    const sendBy = coded?.state === "made" ? Date.parse(coded.expiresAt) - PAIR_SEND_MARGIN_MS : 0;
    if (coded?.state === "made" && Date.now() < sendBy) {
      let paired: PairedDevice | null = null;
      const pairing = createEngineClient({
        pair: { code: coded.code, name: deviceName },
        pairBy: sendBy,
        onPaired: (given) => (paired = given),
        open: (address) => open(route, address),
        reconnect: false,
        fileLimits: ENGINE_SEND_LIMITS,
      });
      const outcome = await joined(pairing, url, engineId, signal, watching, sendBy);
      if (outcome === "in" && paired !== null) {
        next = pairing;
        device = paired;
      } else {
        if (outcome === "mismatch") mismatch = pairing.state.connection.error;
        pairing.stop();
      }
    }
    if (next === null || device === null || signal.aborted || closed) {
      next?.stop();
      // Nothing `ssh` says from here on is this try's.
      watching.end();
      await held.close();
      // A session that engine ended is said at once.
      refresh();
      return failed;
    }
    // A forward that drops by itself is closed, and the machine in use reconnects by itself, in a
    // wait of its own. The app's own close takes it out of `forward` first.
    const dropped = () => {
      if (forward !== held) return;
      forward = null;
      void held.close();
      waitSince = Date.now();
      gaveUp = null;
      reconnect();
    };
    if (made.socketPath === null) held.streamDropped = dropped;
    void ended.then(dropped, dropped);
    const before = { client, forward, kept };
    // The same machine again: what its last client read stays shown until this one reads it.
    // Never from another engine, such as one installed there afresh.
    const last = before.kept?.name === name ? before.client?.state : undefined;
    carried =
      last?.discovery.botsRead && last.connection.gatewayId === engineId
        ? { name, engineId, state: last }
        : carried?.name === name && carried.engineId === engineId
          ? carried
          : null;
    mismatch = null;
    client = next;
    forward = held;
    revoked = false;
    removal = null;
    // One machine: a new one takes the last one's place, which is let go there.
    if (before.client !== null && before.kept !== null && before.kept.name !== name)
      void letGo(before.client, before.kept.device.id, before.forward);
    else {
      before.client?.stop();
      void before.forward?.close();
    }
    const current = pairsOnPress || (kept?.current ?? false);
    if (current && kept?.current !== true) await computers.use("this");
    await keep({ name, device, current });
    // The same machine's engine again, the one its last client or its kept view had (read now: the
    // view may have been read meanwhile).
    switched(
      before.kept?.name === name &&
        (before.client?.state.connection.gatewayId ?? saved?.view.engineId ?? null) === engineId,
    );
    return null;
  };

  /**
   * Reconnects the machine in use by itself, with this device's session only, waiting longer
   * after each failed try (`now`: at once, as Try now; nothing more while a try is under way).
   * Never once that engine ended the session, after a switch away, or after a quit. It gives up on
   * a try that failed `giveUpMs` or more into the wait, and then still tries every `quietRetryMs`
   * (`quiet`), the card staying until one gets in. It gives up for good, at once, when `ssh` says
   * why it can't get in and trying again can't change that, or after Tailscale's check held a try
   * unanswered. Try now starts a new wait.
   */
  function reconnect(now = false, quiet = false) {
    // Try now after it gave up: a new wait, from the press; a quiet try under way is its first.
    if (now && gaveUp !== null && kept?.current && !revoked && !closed) {
      gaveUp = null;
      attempt = 0;
      waitSince = Date.now();
    }
    if (now && dialing) return refresh();
    stopRetry();
    if (kept === null || !kept.current || revoked || closed || removing !== null) return refresh();
    const go = async () => {
      retry = undefined;
      retryAt = null;
      const stops = retryStops;
      // Something may hold the fence, a phone's code for minutes: this try waits for it.
      while (busy) await running;
      const name = kept?.current ? kept.name : null;
      if (stops !== retryStops || name === null || revoked || removing !== null) return;
      const tried = fenced(async (signal) => {
        const failed = await link(name, signal, "auto");
        // `ssh` itself failed: why, when it is something no later try fixes by itself. Not after
        // Tailscale's check held the try unanswered: asking again would only hold another.
        const at = (failed as { at?: unknown } | null)?.at;
        if (
          failed?.state !== "connect-failed" ||
          at !== "status" ||
          signal.aborted ||
          check !== null
        )
          return failed;
        return lasting(await reach(transport, name, { signal })) ?? failed;
      });
      if (tried === null) return;
      dialing = true;
      // A try that failed, or threw, is counted and tried again; one stopped meanwhile (a switch,
      // a removal, a quit) is neither.
      const settle = (failed: MachineResult | WaitGaveUp | null | undefined) => {
        dialing = false;
        if (failed === null) {
          attempt = 0;
          gaveUp = null;
        } else if (stops === retryStops) {
          attempt += 1;
          if (failed !== undefined && "why" in failed) gaveUp = failed;
          else if (gaveUp !== null || Date.now() - waitSince >= giveUpMs)
            gaveUp = { why: "unreachable" };
          if (gaveUp === null) reconnect();
          // Only a machine that didn't answer may answer later; never a try a check would hold.
          else if (gaveUp.why === "unreachable" && check === null) reconnect(false, true);
          else refresh();
        }
      };
      void tried.then(settle, () => settle(undefined));
    };
    if (now) void go();
    else if (quiet) retry = setTimeout(() => void go(), quietRetryMs);
    else {
      const wait = Math.min(retryFirstMs * 2 ** attempt, RETRY_MAX_MS);
      retryAt = Date.now() + wait;
      retry = setTimeout(() => void go(), wait);
    }
    refresh();
  }

  const finish = (status: "done" | "stopped") => {
    if (run !== null) run = { ...run, status };
    refresh();
  };
  /**
   * Starts a run in the fence, shown at once. It waits for what holds the fence, such as a phone's
   * code, and is stopped by a removal, a switch or a quit that comes meanwhile.
   */
  const start = async (
    name: string,
    step: StepId,
    body: (signal: AbortSignal) => Promise<boolean>,
  ) => {
    if (closed || removing !== null || run?.status === "running") return;
    stopRetry();
    check = null;
    run = { name, step, status: "running", results: {} };
    refresh();
    const { signal } = stopRun;
    while (busy) await running;
    const ran = signal.aborted || removing !== null ? null : fenced(body);
    if (ran === null) return finish("stopped");
    void ran.then(
      (done) => finish(done ? "done" : "stopped"),
      () => finish("stopped"),
    );
  };

  const add = (name: string) =>
    void start(name, "connected", async (signal) => {
      // Reaching a new machine is its first SSH call, the one Tailscale SSH holds for its check:
      // the steps before connecting watch for it too, under the attempt's one key.
      const key = ++checkKey;
      const watching = watch(name, key, "add", signal);
      const { onCheck } = watching;
      try {
        const reached = await reach(transport, name, { signal, onCheck });
        note("reach", reached);
        if (reached.state !== "reached") return false;
        const seen = await look(transport, name, { signal, onCheck });
        note("look", seen);
        if (seen.state !== "ready-to-install" && seen.state !== "installed") return false;
        moveTo("installing");
        const installed = await install(transport, name, seen, pkg, { signal, onCheck });
        note("install", installed);
        if (installed.state !== "installed") return false;
        moveTo("keep-running");
        const onBox = await keepRunning(transport, name, seen, { signal, onCheck });
        note("keepRunning", onBox);
        // A Mac with nobody signed in starts it at the next sign-in: connecting says whether it runs.
        if (onBox.state !== "running" && onBox.state !== "no-session") return false;
      } finally {
        watching.end();
      }
      moveTo("connect");
      const failed = await link(name, signal, "add", key);
      if (failed !== null) note("connect", failed);
      return failed === null;
    });

  /** Connect again, over SSH, for the machine in use: with no code typed. */
  const connectAgain = () => {
    if (kept === null || !kept.current) return;
    const { name } = kept;
    void start(name, "connect", async (signal) => {
      // Forgotten or switched away from while it waited: connecting would pair it afresh.
      if (kept?.name !== name || !kept.current) return false;
      const failed = await link(name, signal, "again");
      if (failed !== null) note("connect", failed);
      attempt = 0;
      return failed === null;
    });
  };

  /**
   * A phone's code from the machine's engine, over SSH, in the fence; `retry` keeps it running
   * first, which makes its Tailscale entry. The code goes only to the page that asked.
   */
  const machinePhoneCode = async (
    name: string,
    retry: boolean,
  ): Promise<OtherComputerPhoneCode> => {
    const { signal: before } = stopRun;
    // After what holds the fence now, such as a reconnect.
    while (busy) await running;
    // A Forget, a switch or a removal that came while it waited wakes after it: it gives way.
    if (before.aborted || removing !== null || kept?.name !== name || !using())
      return { kind: "failed" };
    const asked = fenced(async (signal) => {
      if (retry) {
        const seen = await look(transport, name, { signal });
        if (seen.state === "ready-to-install" || seen.state === "installed")
          await keepRunning(transport, name, seen, { signal });
      }
      return phoneCode(transport, name, { signal });
    });
    if (asked === null) return { kind: "failed" };
    const made = await asked;
    if (made.state === "made") {
      const { codeId } = made;
      if (codeId !== undefined) keepLatest(phoneCodes, codeId);
      return {
        kind: "made",
        link: phoneLink(made.phone, made.code),
        expiresAtMs: Date.parse(made.expiresAt),
        host: made.phone.host,
        ...(codeId === undefined ? {} : { codeId }),
      };
    }
    return made.state === "phone-code-failed"
      ? { kind: "refused", state: made.state, at: made.at }
      : { kind: "refused", state: made.state };
  };

  /** Back to the other runtime's bots: the machine kept, its client and forward let go. */
  const leave = async () => {
    if (removing !== null || closed) return;
    await endRun();
    await fenced(async () => {
      const [was, held] = [client, forward];
      client = null;
      forward = null;
      carried = null;
      mismatch = null;
      check = null;
      attempt = 0;
      gaveUp = null;
      if (kept?.current) await keep({ ...kept, current: false });
      was?.stop();
      switched();
      await held?.close();
    });
  };

  /** Forgets the machine here, revoking this device there first when `revoke` and it can. */
  const forgetMachine = async (revoke: boolean) => {
    if (removing !== null || closed) return;
    await endRun();
    await fenced(async () => {
      const [was, held, device] = [client, forward, kept?.device];
      client = null;
      forward = null;
      carried = null;
      check = null;
      revoked = false;
      removal = null;
      run = null;
      await keep(null);
      switched();
      if (revoke && was !== null && device !== undefined) await letGo(was, device.id, held);
      else {
        was?.stop();
        await held?.close();
      }
    });
  };

  /** The removal, in the fence from its start. */
  const removeMachine = async (): Promise<MachineResult> => {
    await endRun();
    const removed = fenced(async (signal) => {
      const { name } = kept!;
      // Revoking needs this device let in there, with no pairing: skipped once it was let go.
      let unreached: MachineResult | null = null;
      if (!revoked && client?.state.connection.status !== "connected")
        unreached = await link(name, signal, "remove");
      // This device first, so a reinstall there doesn't bring its pairing back.
      const [was, held, device] = [client, forward, kept!.device];
      client = null;
      forward = null;
      carried = null;
      switched();
      if (was !== null && (await letGo(was, device.id, held))) revoked = true;
      else await held?.close();
      const result = await remove(transport, name, { signal });
      if (result.state === "removed") {
        revoked = false;
        removal = null;
        run = null;
        await keep(null);
        refresh();
        return { ...result };
      }
      // It stays here. A box `ssh` couldn't reach to revoke and then to remove is said as that.
      const at = (unreached as { at?: unknown } | null)?.at;
      const unreachable =
        unreached?.state === "connect-failed" && (at === "status" || at === "forward");
      removal = unreachable ? UNREACHED : { ...result };
      await keep({ ...kept!, current: false });
      refresh();
      return removal;
    });
    // A quit took the fence first: nothing was removed.
    return (await removed) ?? NO_ANSWER;
  };

  if (kept?.current) {
    // Shown at once as the machine, connecting, while it reconnects.
    client = deviceClient(kept.device, "");
    reconnect(true);
  }
  follow();
  // The view kept of the pairing in use, read while it connects: the first the windows see.
  const launch = pairingNow();
  if (views !== null && launch !== null) {
    const view = await views.load(launch).catch(() => null);
    const now = pairingNow();
    if (view !== null && now !== null && pairingId(now) === pairingId(launch)) {
      saved = { id: pairingId(launch), view };
      selected = view.selected;
      if (view.selected !== null) places.set(view.selected, view.place);
    }
    refresh();
  }

  const refuseClosed = () => {
    if (closed) throw new Error("Closed.");
  };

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
    session(policy, recovery = createStartRecovery()) {
      const held: WindowView = {
        inner: sessionOf(policy, recovery),
        policy,
        recovery,
        reading: null,
      };
      sessions.add(held);
      return {
        apply: (command) => {
          // Where the reader is, kept with the task's view: nothing for an engine to answer.
          if (command.type === "keepPlace") {
            const { key, item, offset } = command;
            places.set(key, item === null ? null : { item, offset });
            keepViews();
            return Promise.resolve(undefined as never);
          }
          // Each window shows one task. The last one opened across the windows is
          // the one to restore. A sidebar or Search preview changes neither.
          if (command.type === "openSession" && command.preview !== true) {
            held.reading = command.key;
            selected = command.key;
            keepViews(command.key);
            store.set(shown());
          }
          const done = held.inner.apply(command);
          if (command.type !== "closeSession") return done;
          // A task no window has open any more holds nothing: no view waits on it.
          return done.then((result) => {
            const { key } = command;
            if (held.reading === key && !held.inner.openTasks().has(key)) held.reading = null;
            if (selected === key && ![...sessions].some((each) => each.reading === key)) {
              selected = null;
              store.set(shown());
            }
            return result;
          });
        },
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
    // way back, Forget and Try now work for it, and a phone's code comes from its engine.
    read: (text) => computers.read(text),
    async connect(text) {
      const answer = await computers.connect(text);
      if (answer.kind === "connected" && (kept?.current || check || run?.status === "running"))
        await leave();
      return answer;
    },
    async use(computer) {
      if (kept?.current || check || run?.status === "running") await leave();
      await computers.use(computer);
    },
    async forget() {
      if (!using()) return computers.forget();
      await forgetMachine(true);
    },
    async phoneCode(retry = false) {
      refuseClosed();
      return using() ? machinePhoneCode(kept!.name, retry) : computers.phoneCode();
    },
    async phoneRemove(deviceId) {
      refuseClosed();
      if (!using() || !phonesJoined.has(deviceId)) return { kind: "failed" };
      try {
        await client!.call("device.revoke", { deviceId });
      } catch {
        // Nothing of the error: its words are the engine's.
        return { kind: "failed" };
      }
      phonesJoined.delete(deviceId);
      return { kind: "removed" };
    },

    found() {
      refuseClosed();
      // This computer, by its host name, is This Mac's own row.
      return foundMachines(transport, { here: deviceName });
    },
    add(name) {
      refuseClosed();
      add(name);
    },
    connectAgain() {
      refuseClosed();
      connectAgain();
    },
    retryCheck(name, key) {
      if (!free() || run?.status === "running" || check?.link !== null) return;
      if (check.key !== key || check.name !== name) return;
      const { why } = check;
      if (why === "remove") return;
      if (why !== "add" && (!kept?.current || kept.name !== name)) return;
      if (why === "auto" && revoked) return;
      // Retire it before the first state change can reach another window.
      check = null;
      if (why === "add") add(name);
      else if (why === "again") connectAgain();
      else reconnect(true);
    },
    remove() {
      refuseClosed();
      if (kept === null) return Promise.resolve({ state: "removed" });
      removing ??= removeMachine().finally(() => (removing = null));
      return removing;
    },
    forgetHere() {
      refuseClosed();
      return forgetMachine(false);
    },
    async useMachine(computer) {
      refuseClosed();
      if (computer === "this") return leave();
      if (!free()) return;
      const on = await fenced(async () => {
        if (kept === null || kept.current) return false;
        await computers.use("this");
        await keep({ ...kept, current: true });
        // A wait of its own, from now, before anything shows it.
        attempt = 0;
        waitSince = Date.now();
        gaveUp = null;
        mismatch = null;
        check = null;
        client = deviceClient(kept.device, "");
        switched();
        return true;
      });
      if (on !== true) return;
      reconnect(true);
    },
    get closed() {
      return closed;
    },
    paired: () => computers.paired(),
    checkLink: () => check?.link ?? null,
    devicesOn: () => (using() ? { client: client!, self: kept!.device.id } : computers.devicesOn()),
    async close() {
      closed = true;
      // The last view is written beside the machine's own ending, never before it: a slow disk
      // keeps neither the forward open nor the quit waiting for it.
      const written = views?.flush().catch(() => {});
      await endRun();
      client?.stop();
      client = null;
      const held = forward;
      forward = null;
      await held?.close();
      await written;
    },
  };
  return runtime;
}
