// Bots on a machine reached over SSH: the app lists the person's machines, sets Clawtrate up on one
// through `@clawtrate/machines` a step at a time, and works with its bots through a forward of its
// own. The forward stays open while another computer has focus.

import {
  createStore,
  GIVE_UP_MS,
  initialState,
  QUIET_RETRY_MS,
  type ConnectionError,
  type BotHome,
  type BridgePolicy,
  type BridgeSession,
  type ClawtrateState,
  type KeptMachineState,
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
  RESTART_RETRY_MS,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  computerOf,
  handedForSave,
  parseEngineLink,
  type EngineClient,
  type EngineSocket,
  type PairedDevice,
  type StartRecovery,
} from "@clawtrate/engine-client";
import {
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
import { isDeviceName } from "@clawtrate/engine/wire";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { BUSY, NOT_FOUND, REMOVED, SAVE_FAILED } from "./computers-queue.ts";
import { windowSession } from "./engine-runtime.ts";
import { throughSocket } from "./machine-socket.ts";
import { keep as keepLatest } from "./phone-wifi.ts";
import {
  botHome,
  entriesOf,
  JOIN_WAIT_MS,
  REVOKE_WAIT_MS,
  savedOf,
  type AddAround,
  type OtherComputerRuntime,
} from "./other-computer.ts";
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

/** A phone's link to the engine at `phone`, its host written as the engine's tunnel writes it. */
const phoneLink = ({ host, port }: PhoneAddress, code: string) =>
  engineLink(port === 443 ? host : `${host}:${port}`, code);

/**
 * What is kept of each machine: its name, this device's session on its engine, its id, and the name
 * it was given here. Nothing else. A file an earlier build wrote has no id and no given name.
 */
export type KeptMachine = {
  name: string;
  device: PairedDevice;
  current: boolean;
  id?: string;
  /** Shown in place of `name`, which `ssh` still reaches it by. */
  label?: string;
};

/** Every machine kept: the first, then the others. A file an earlier build wrote has the first only. */
export type KeptMachines = KeptMachine & { others?: KeptMachine[] };

/** Where the kept machines live between starts. */
export interface MachineStore {
  load(): Promise<KeptMachines | null>;
  save(kept: KeptMachines | null): Promise<void>;
}

const isKept = (value: unknown): value is KeptMachine => {
  const kept = value as Partial<KeptMachine> | null;
  return (
    typeof kept?.name === "string" &&
    isName(kept.name) &&
    typeof kept.device?.id === "string" &&
    typeof kept.device.token === "string" &&
    typeof kept.current === "boolean" &&
    (kept.id === undefined || typeof kept.id === "string") &&
    (kept.label === undefined || (typeof kept.label === "string" && isDeviceName(kept.label)))
  );
};

/** Only the kept fields, whatever else came along. */
const keptFields = ({ name, device, current, id, label }: KeptMachine): KeptMachine => ({
  name,
  device: { id: device.id, token: device.token },
  current,
  ...(id === undefined ? {} : { id }),
  ...(label === undefined ? {} : { label }),
});

/**
 * The kept machines sealed by the system's secure storage in one file of the app's data folder,
 * never in plain text, as the other computers' are. Without secure storage they are kept only while
 * the app runs.
 */
export function sealedMachineStore(path: string, box: SecretBox | null): MachineStore {
  let held: KeptMachines | null = null;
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
        // Each entry on its own: one that can't be used is set aside, and the others load.
        const read = entriesOf(JSON.parse(await box!.decrypt(await readFile(path))), isKept);
        aside = read.aside;
        const [first, ...others] = read.kept;
        if (first === undefined) return null;
        return { ...first, ...(others.length === 0 ? {} : { others }) };
      } catch {
        return null;
      }
    },
    // One write at a time, in the order asked; only the kept fields, whatever else came along,
    // then the entries set aside at load, as they were.
    save(kept) {
      held = kept;
      const write = async () => {
        if (!(await sealed())) return;
        const entries = kept === null ? [] : [kept, ...(kept.others ?? [])].map(keptFields);
        const saved = savedOf(entries, aside);
        if (saved === null) return rm(path, { force: true });
        const text = JSON.stringify(saved);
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
  /** The first wait before reconnecting by itself; each failed try doubles it, up to `RETRY_MAX_MS`. */
  retryFirstMs?: number;
  /** How long it keeps reconnecting by itself while its tries fail; `GIVE_UP_MS` unless a test shortens it. */
  giveUpMs?: number;
  /** How often it tries quietly once it gave up; `QUIET_RETRY_MS` unless a test shortens it. */
  quietRetryMs?: number;
  /** The wait between dials while that engine restarts on its own update; `RESTART_RETRY_MS` unless a test shortens it. */
  restartRetryMs?: number;
  /** Where the last view of the machine or computer in use is kept, to reopen on it at once. */
  views?: SavedViews;
};

/**
 * The runtime the windows use, and what only the host's own page may ask of it. Each machine is
 * named by its bot home's id; a call without one is about the machine in use, else the first kept.
 * Each of these is the one function its button calls, for a later caller to make the same change.
 */
export type MachinesRuntime = OtherComputerRuntime & {
  found(): ReturnType<typeof foundMachines>;
  /**
   * Adds the machine named `name`, beside any others, or sets up again the one kept by that name;
   * its progress is on `connection.machine.run`.
   */
  add(name: string): void;
  /** Connects a machine again over SSH, pairing again when that engine ended this device. */
  connectAgain(homeId?: string): void;
  /**
   * This device let go there, then Clawtrate removed from the machine, then the machine forgotten
   * here. One that fails keeps the machine here, with its result. The others stay as they are.
   */
  remove(homeId?: string): Promise<MachineResult>;
  /** Forgets the machine here only: Clawtrate and its bots stay there. Says what ran. */
  forgetHere(homeId?: string): Promise<MachineResult>;
  useMachine(computer: "this" | "machine", homeId?: string): Promise<void>;
  /** Gives a computer of either kind a name of its own here; false when there is no such one. */
  rename(homeId: string, name: string): Promise<boolean>;
  /** Removes the phone that joined the machine in use with a code made there, and no other device. */
  phoneRemove(deviceId: string): Promise<PhoneRemoval>;
  /** Set once `close` is called: after it every machine command is refused. */
  readonly closed: boolean;
  /** Ends what runs on each machine and closes its forward, for good: before the app quits. */
  close(): Promise<void>;
  /**
   * The page of the Tailscale check the try shown waits on, or (`homeId`) that machine's own while
   * it is shown, for the main process to check and open when the person asks; null when none waits.
   * Never shown, kept or logged.
   */
  checkLink(homeId?: string): string | null;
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

/** The forward a client dials through. */
type Held = { close(): Promise<void> };

/**
 * One machine reached over SSH, and everything of it that is its own: its client and forward, its
 * fence, its reconnect's wait, its Tailscale check, and the phones that joined it. Nothing one
 * machine does touches another's.
 */
type Machine = {
  /** Its bot home's id, kept with it; "" while it is first added, until it is let in there. */
  id: string;
  /** The name `ssh` reaches it by. */
  name: string;
  /** Null while it is first added, and once it is forgotten here. */
  kept: KeptMachine | null;
  /** Forgotten or removed here: nothing it was doing keeps it again. */
  dropped: boolean;
  /** Its client and the forward it dials through, while the app uses or removes it. */
  client: EngineClient | null;
  forward: Held | null;
  /** This device's session there has ended: that engine let it go, or this app revoked it. */
  revoked: boolean;
  /** The latest removal's result, while the machine stays kept. */
  removal: MachineResult | null;
  /**
   * The fence: one thing at a time holds the machine's forward and writes what is kept of it (a
   * run, a reconnect, a switch, a removal). A removal holds it from its start, and a quit ends it
   * for good.
   */
  busy: boolean;
  removing: Promise<MachineResult> | null;
  /** A forget is writing it out: a phone's code still waiting gives way. */
  forgetting: boolean;
  running: Promise<void>;
  stopRun: AbortController;
  /** Reconnecting by itself after a drop: the wait, and how many tries failed in a row. */
  retry: ReturnType<typeof setTimeout> | undefined;
  attempt: number;
  /** When the next try by itself is due, while one is waiting; and whether a try is under way. */
  retryAt: number | null;
  dialing: boolean;
  /** When the wait for it began: it was chosen, the app started, or it dropped. */
  waitSince: number;
  /** Why reconnecting by itself stopped in this wait, once it has; Try now starts a new wait. */
  gaveUp: WaitGaveUp | null;
  /**
   * Its bots, tasks, chats and their read from the client a reconnect replaced, shown until the new
   * client's own read of the same engine lands, as one client keeps them across a reconnect.
   */
  carried: { engineId: string; state: ClawtrateState } | null;
  /** Its engine speaks another version: said until a try lets this device in. */
  mismatch: ConnectionError | null;
  /** Counts each stop of the reconnect, so a try waiting for the fence knows it was stopped. */
  retryStops: number;
  /**
   * Tailscale holds its try under way for a check in the browser: its page, held here only for that
   * try; or null once the try ended with it unanswered. `key` is when the windows' prompt opens by
   * itself again. The next try, a switch away or a quit retires it.
   */
  check: { key: number; link: string | null } | null;
  /** The ids of the codes made there for a phone, and of the phones that joined with them. */
  // Bound: `keepLatest` keeps each to the latest KEPT_CODES; both go with the machine.
  phoneCodes: Set<string>;
  phonesJoined: Set<string>;
  /** The latest phone that joined with a code made there, as its engine said it. */
  phoneJoined: PhoneJoined | null;
  /** Stops following its client; and looks again at it once an SSH try that held its dial is done. */
  unfollow: () => void;
  redial: () => void;
};

/** Its bot home's id: the id it was kept with, else its first pairing's, as before it had one. */
const idOf = (kept: KeptMachine) =>
  kept.id ?? pairingId({ kind: "machine", device: kept.device.id });

export async function withMachines(options: MachinesOptions): Promise<MachinesRuntime> {
  const { computers, transport, store: kept$, pkg, deviceName } = options;
  const views = options.views ?? null;
  const open = options.open ?? throughSocket;
  const joinWaitMs = options.joinWaitMs ?? JOIN_WAIT_MS;
  const revokeWaitMs = options.revokeWaitMs ?? REVOKE_WAIT_MS;
  const retryFirstMs = options.retryFirstMs ?? RETRY_FIRST_MS;
  const giveUpMs = options.giveUpMs ?? GIVE_UP_MS;
  const quietRetryMs = options.quietRetryMs ?? QUIET_RETRY_MS;
  const restartRetryMs = options.restartRetryMs ?? RESTART_RETRY_MS;
  let pairedComputers = computers.pairings();

  const machineOf = (name: string, kept: KeptMachine | null): Machine => ({
    id: kept === null ? "" : idOf(kept),
    name,
    kept: kept && { ...keptFields(kept), id: idOf(kept) },
    dropped: false,
    client: null,
    forward: null,
    revoked: kept?.device.token === "",
    removal: null,
    busy: false,
    removing: null,
    forgetting: false,
    running: Promise.resolve(),
    stopRun: new AbortController(),
    retry: undefined,
    attempt: 0,
    retryAt: null,
    dialing: false,
    waitSince: Date.now(),
    gaveUp: null,
    carried: null,
    mismatch: null,
    retryStops: 0,
    check: null,
    phoneCodes: new Set(),
    phonesJoined: new Set(),
    phoneJoined: null,
    unfollow: () => {},
    redial: () => {},
  });

  /** The machines kept, in the order they were added: at most one is current. */
  // Bound: one per machine the person added and kept; a removal or Forget takes its entry out.
  const machines: Machine[] = [];
  {
    const saved = await kept$.load();
    const loaded = saved === null ? [] : [saved, ...(saved.others ?? [])];
    for (const kept of loaded) {
      if (machines.some((each) => each.id === idOf(kept))) continue;
      const current = kept.current && !machines.some((each) => each.kept!.current);
      machines.push(machineOf(kept.name, { ...kept, current }));
    }
  }
  /** The machine the latest Add was for, while it isn't kept yet: its run and check are shown. */
  let adding: Machine | null = null;
  /** The machine an Add or Connect again is setting up, while it runs: its check is the press's. */
  let settingUp: Machine | null = null;
  /**
   * A setup code's add has written that no machine is in use, and is writing its own: every write
   * meanwhile says so too, until it went through (or failed, and the machines are written again).
   */
  let parked = false;
  /** The host's one queue: every press for a computer of either kind goes through it. */
  const { queue } = computers;
  let run: MachineRun | null = null;
  let closed = false;
  /**
   * The view kept of the pairing the app started on, shown until its live one has replaced it, and
   * never again after; the task a window opened last; and the sessions whose views are known.
   */
  let saved: { id: string; view: SavedView } | null = null;
  let selected: string | null = null;
  /** Where the reader is in each task a window opened, as the windows said. */
  const places = new Map<string, ReadingPlace | null>();
  /** This device's sessions on the machines whose views may be kept. */
  // Bound: rebuilt from `machines` at each refresh, one device id per kept machine.
  let pairedMachines = new Set(
    machines.filter((each) => !each.revoked).map((each) => each.kept!.device.id),
  );
  let readingHome: string | undefined;

  const byId = (homeId: string) => machines.find((each) => each.id === homeId) ?? null;
  /** The machine current here, whether or not its client is there yet. */
  const current = () => machines.find((each) => each.kept!.current) ?? null;
  /** The machine in use: current, with a client. */
  const inUse = () => {
    const machine = current();
    return machine !== null && machine.client !== null ? machine : null;
  };
  const focusedId = () => inUse()?.id ?? computers.client.state.botHomeId!;
  const free = (machine: Machine) => !machine.busy && !closed && machine.removing === null;
  /** The machine a call without an id is about: the one current, else the first kept. */
  const named = (homeId: string | undefined) =>
    homeId === undefined ? (current() ?? machines[0] ?? null) : byId(homeId);
  const shownName = (machine: Machine) => machine.kept?.label ?? machine.name;
  const keptState = (machine: Machine): KeptMachineState => ({
    name: shownName(machine),
    current: machine.kept!.current,
    revoked: machine.revoked,
    removal: machine.removal,
  });
  /**
   * Whether a machine's check is shown: the one in use's, and that of a setup a press started.
   * Another machine's try by itself waits on its check unshown, until it is the one in use.
   */
  const checkShown = (machine: Machine) =>
    machine.check !== null &&
    !machine.dropped &&
    ((machine === adding && machine.kept === null) ||
      machine === settingUp ||
      machine.kept?.current === true);
  /** The check the window's prompt shows: the press's setup's, else the one in use's. */
  const checked = () =>
    [adding?.kept === null ? adding : null, settingUp, current()].find(
      (each) => each !== null && checkShown(each),
    ) ?? null;

  /** A machine's own state: its client's, with what its last client read until its own read lands. */
  const liveOf = (machine: Machine): ClawtrateState => {
    const { client, revoked, carried } = machine;
    const own = revoked || !client ? initialState : client.state;
    const held =
      client &&
      !revoked &&
      carried?.engineId === own.connection.gatewayId &&
      !own.discovery.botsRead
        ? carried.state
        : null;
    return held ? withCarried(own, held) : own;
  };

  /** What the windows see: the engine of the machine in use, else the other runtime's. */
  const shown = (): ClawtrateState => {
    const first = current() ?? machines[0] ?? null;
    const checking = checked();
    const machine =
      first === null && run === null
        ? null
        : {
            kept: first && keptState(first),
            ...(machines.length === 0
              ? {}
              : {
                  list: machines.map((each) => ({
                    id: each.id,
                    target: each.name,
                    ...keptState(each),
                    // Its own check, if Tailscale holds a try of its own: never another's.
                    ...(each.check === null || !checkShown(each)
                      ? {}
                      : {
                          check: {
                            state:
                              each.check.link === null ? ("ended" as const) : ("waiting" as const),
                            name: each.name,
                            key: each.check.key,
                          },
                        }),
                  })),
                }),
            run,
            ...(checking === null
              ? {}
              : {
                  check: {
                    state:
                      checking.check!.link === null ? ("ended" as const) : ("waiting" as const),
                    name: checking.name,
                    key: checking.check!.key,
                  },
                }),
          };
    const base = computers.client.state;
    const here = base.connection;
    const used = inUse();
    const local = used ? base : savedOver(base, false);
    const other =
      machine === null ? local : { ...local, connection: { ...local.connection, machine } };
    if (machines.length === 0) return other;
    const homes = base.botHomes ?? [
      botHome(base.botHomeId!, here.computer ?? "this computer", "here", true, base),
    ];
    let state = initialState;
    const machineHomes = machines.map((each) => {
      const live = liveOf(each);
      if (each !== used) return botHome(each.id, shownName(each), "ssh", false, live, each.revoked);
      state = savedOver(live, each.revoked || each.mismatch !== null);
      return botHome(each.id, shownName(each), "ssh", true, state, each.revoked);
    });
    const botHomes = [
      ...homes.map((home) => (used && home.current ? { ...home, current: false } : home)),
      ...machineHomes,
    ];
    if (used === null) return { ...other, botHomes };
    const name = shownName(used);
    // A session that engine ended reads as such on the machine's cards, whichever client says it.
    // Otherwise, until it is connected, the wait: the client before its first try is connecting.
    const { status } = state.connection;
    const unconnected =
      status === "connected"
        ? {}
        : used.revoked
          ? { status: "error" as const, error: SESSION_ENDED, retryAt: null }
          : used.mismatch
            ? { status: "error" as const, error: used.mismatch, retryAt: used.retryAt }
            : {
                status: status === "idle" ? ("connecting" as const) : status,
                retryAt: used.retryAt,
                wait: {
                  since: used.waitSince,
                  failed: used.attempt,
                  ...(used.gaveUp === null ? {} : { gaveUp: used.gaveUp }),
                },
              };
    return {
      ...state,
      botHomes,
      botHomeId: used.id,
      connection: {
        ...state.connection,
        ...unconnected,
        // Its engine, said by its name, and shown as the other computer is, before its welcome too.
        engine: true,
        computer: name,
        otherComputer: {
          name,
          host: used.name,
          current: true,
          here: here.otherComputer?.here ?? here.computer ?? "this computer",
        },
        ...(machine === null ? {} : { machine }),
        ...(used.phoneJoined === null ? {} : { joined: used.phoneJoined }),
      },
    };
  };
  /** This device's session on the machine or computer in use, while one is. */
  const pairingNow = (): Pairing | null => {
    const used = inUse();
    if (used) return { kind: "machine", device: used.kept!.device.id };
    const device = computers.pairings().get(focusedId());
    return device === undefined ? null : { kind: "computer", device };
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
    const pairedNow = new Set(
      machines.filter((each) => !each.revoked).map((each) => each.kept!.device.id),
    );
    for (const device of pairedMachines)
      if (!pairedNow.has(device)) void views.forget({ kind: "machine", device }).catch(() => {});
    pairedMachines = pairedNow;
    const paired = computers.pairings();
    for (const [id, device] of pairedComputers) {
      if (!paired.has(id)) void views.forget({ kind: "computer", device }).catch(() => {});
    }
    pairedComputers = paired;
    const pairing = pairingNow();
    const used = inUse();
    if (pairing === null || used?.revoked) return;
    const live = used ? used.client!.state : computers.devicesOn()?.client.state;
    if (!live || live.connection.gatewayId === computers.local.state.connection.gatewayId) return;
    // A preview shares the live transcripts. Only a chat a window actually shows
    // can replace its saved text and reading place, even if a preview stays open.
    const transcripts: ClawtrateState["transcripts"] = {};
    for (const { reading } of sessions) {
      if (reading !== null && live.transcripts[reading])
        transcripts[reading] = live.transcripts[reading];
    }
    views.keep(pairing, { ...live, transcripts }, selected, places, opened);
  };
  const homeClients = () => {
    const homes = computers.homeClients();
    for (const { id, client, revoked, mismatch } of machines)
      if (client && !revoked && !mismatch) homes.set(id, client);
    return homes;
  };
  const sidebars = new Map<string, Pick<SavedView, "engineId" | "bots" | "tasksByBot">>();
  let previous: BotHome[] | undefined;
  const snapshot = () => {
    const state = shown();
    const homes = state.botHomes;
    if (sidebars.size) {
      const clients = homeClients();
      for (const [id, view] of sidebars) {
        const live = clients.get(id)?.state;
        if (
          !live ||
          live.discovery.botsRead ||
          live.connection.error?.code === "PROTOCOL_MISMATCH" ||
          (live.connection.gatewayId && live.connection.gatewayId !== view.engineId)
        )
          sidebars.delete(id);
      }
    }
    if (!homes) {
      previous = undefined;
      return state;
    }
    const names = new Map<string, number>();
    for (const { name } of homes) names.set(name, (names.get(name) ?? 0) + 1);
    const named = homes.map((entry) => {
      const view = sidebars.get(entry.id);
      const home = view
        ? {
            ...entry,
            connected: false,
            gatewayId: view.engineId,
            bots: view.bots,
            tasksByBot: view.tasksByBot,
          }
        : entry;
      if (names.get(home.name) === 1) return home;
      let length = 4;
      while (
        homes.some((other) => other.id !== home.id && other.id.startsWith(home.id.slice(0, length)))
      )
        length++;
      return { ...home, name: home.name + " · " + home.id.slice(0, length).toUpperCase() };
    });
    // Streaming changes should not send the whole sidebar to the renderer on each token.
    if (
      previous?.length !== named.length ||
      named.some((home, i) => {
        const last = previous![i]!;
        return (
          home.id !== last.id ||
          home.name !== last.name ||
          home.current !== last.current ||
          home.connected !== last.connected ||
          home.gatewayId !== last.gatewayId ||
          home.bots !== last.bots ||
          home.tasksByBot !== last.tasksByBot ||
          home.sidebar !== last.sidebar
        );
      })
    )
      previous = named;
    return { ...state, botHomes: previous };
  };
  const store: Store<ClawtrateState> = createStore(snapshot());
  const refresh = () => {
    const id = focusedId();
    if (readingHome !== id) {
      readingHome = id;
      selected = null;
      places.clear();
      for (const held of sessions) held.reading = null;
    }
    keepViews();
    store.set(snapshot());
  };
  const unfollowComputers = computers.client.store.subscribe(refresh);
  /** Follows a machine's client, whichever is in use: its drops, its ended session, its phones. */
  const follow = (machine: Machine) => {
    machine.unfollow();
    const followed = machine.client;
    // The engine went and the forward stays up, so nothing else dials: its client is dialled again
    // through that forward, never over a new SSH connection. While the engine restarts on its own
    // update, on an even, short wait until its welcome or the restart's wait ends; after any other
    // drop, on the usual waits, each failed dial doubling the next. A drop of the forward itself
    // reconnects over SSH, as before, and Try now does at once.
    let dial: ReturnType<typeof setTimeout> | undefined;
    let failed = 0;
    let was = followed?.state.connection.status;
    /** `on` is still the machine's client, waiting for its engine through the forward held. */
    const waiting = (on: EngineClient) =>
      on === machine.client &&
      !closed &&
      machine.forward !== null &&
      on.state.connection.status === "reconnecting";
    const restarting = (on: EngineClient) => on.state.engineUpdate?.phase === "restarting";
    const dialAgain = (on: EngineClient) => {
      const { status } = on.state.connection;
      if (status === "connected") failed = 0;
      // The wait begins at the drop, as at a drop of the forward.
      if (status === "reconnecting" && was === "connected" && machine.forward !== null) {
        machine.waitSince = Date.now();
        machine.gaveUp = null;
      }
      was = status;
      if (dial !== undefined || !waiting(on)) return;
      const forRestart = restarting(on);
      const wait = forRestart ? restartRetryMs : Math.min(retryFirstMs * 2 ** failed, RETRY_MAX_MS);
      failed = forRestart ? 0 : failed + 1;
      dial = setTimeout(() => {
        dial = undefined;
        // Read again when it is due. A restart that began or ended meanwhile waits at its own pace.
        if (!waiting(on)) return;
        // An SSH try under way: no dial beside it. Once it is done, this wait is taken again.
        if (machine.dialing) {
          if (!forRestart) failed -= 1;
          return;
        }
        if (restarting(on) !== forRestart) {
          if (forRestart) failed = 0;
          return dialAgain(on);
        }
        on.retry();
      }, wait);
    };
    // Following again (a switch) clears the wait: the client's state now says whether one is due.
    if (followed) dialAgain(followed);
    const unsubscribe =
      followed?.store.subscribe(() => {
        if (followed !== machine.client) return;
        if (followed.state.connection.error?.code === DEVICE_SESSION_ENDED) endPairing(machine);
        // Only the client in use: the one it replaced may still say something after the swap.
        if (followed.state.discovery.botsRead) machine.carried = null;
        dialAgain(followed);
        refresh();
      }) ?? (() => {});
    // A phone that joined with a code made there, as that engine says it, by the code's id.
    const unpaired =
      followed?.onDevicePaired(({ codeId, deviceId, name }) => {
        if (!machine.phoneCodes.has(codeId)) return;
        keepLatest(machine.phonesJoined, deviceId);
        machine.phoneJoined = { codeId, deviceId, name };
        refresh();
      }) ?? (() => {});
    machine.redial = () => {
      if (followed) dialAgain(followed);
    };
    machine.unfollow = () => {
      clearTimeout(dial);
      machine.redial = () => {};
      unsubscribe();
      unpaired();
    };
    refresh();
  };

  /** Each window's session, moved on a switch. On a machine, Try now reconnects it at once. */
  type WindowView = {
    inner: BridgeSession;
    policy: BridgePolicy;
    recovery: StartRecovery;
    reading: string | null;
  };
  const sessions = new Set<WindowView>();
  const sessionOf = (policy: BridgePolicy, recovery: StartRecovery): BridgeSession => {
    const used = inUse();
    if (used === null) return computers.session(policy, recovery);
    const session = windowSession(used.client!, policy, false, undefined, recovery);
    return {
      ...session,
      apply: (command) => {
        if (command.type !== "retry") return session.apply(command);
        reconnect(used, true);
        return Promise.resolve(undefined as never);
      },
    };
  };
  /**
   * `reopen`: the same engine again, where what each window had open is read afresh. `machine`: the
   * one whose client the windows move to or from, followed again.
   */
  const switched = (reopen = false, machine: Machine | null = null) => {
    for (const held of sessions) {
      const open = reopen ? [...held.inner.openTasks()] : [];
      if (!reopen) held.reading = null;
      held.inner.dispose();
      held.inner = sessionOf(held.policy, held.recovery);
      for (const key of open) void held.inner.apply({ type: "openSession", key }).catch(() => {});
    }
    if (machine === null) refresh();
    else follow(machine);
  };

  /** What is kept of each machine, in order: a change is made to a copy before it is here. */
  type KeptList = Map<Machine, KeptMachine>;
  const keptHere = (): KeptList => new Map(machines.map((each) => [each, each.kept!]));
  /** What a write saves of them now. */
  const keptNow = (): KeptList =>
    new Map(
      [...keptHere()].map(([each, kept]) => [
        each,
        parked && kept.current ? { ...kept, current: false } : kept,
      ]),
    );
  const write = (list: KeptList) => {
    const [first, ...others] = list.values();
    return kept$.save(
      first === undefined ? null : { ...first, ...(others.length === 0 ? {} : { others }) },
    );
  };
  /** Writes in turn: each one after the one before it, reading what is kept when its turn comes. */
  let writing: Promise<void> = Promise.resolve();
  const inTurn = (step: () => Promise<void>) => {
    const done = writing.then(step);
    writing = done.catch(() => {});
    return done;
  };
  /** Writes every machine as it is here, as a switch or an ended session left it. */
  const keepNow = () => inTurn(() => write(keptNow()));
  /**
   * An add, a rename or a removal: `change` is written first, and made here only once that write
   * went through. A write that fails changes nothing here, and says so. A quit before it went
   * through leaves the file as it was: what it wrote is written back.
   */
  const keepAfter = (change: (list: KeptList) => void) =>
    inTurn(async () => {
      const was = keptNow();
      const next = keptNow();
      change(next);
      await write(next);
      if (closed) {
        await write(was).catch(() => {});
        throw new Error("Closed.");
      }
      const live = keptHere();
      change(live);
      for (const each of machines)
        if (!live.has(each)) {
          each.kept = null;
          each.dropped = true;
        }
      machines.splice(0, machines.length, ...live.keys());
      for (const [each, kept] of live) each.kept = kept;
    });
  const endPairing = (machine: Machine) => {
    const { kept } = machine;
    if (!kept || machine.revoked) return;
    machine.revoked = true;
    machine.carried = null;
    stopRetry(machine);
    machine.kept = { ...kept, device: { id: kept.device.id, token: "" } };
    void keepNow().catch(() => {});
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
   * Runs `body` inside the machine's fence: null, and nothing run, when something holds it. To wait
   * for the fence, `while (machine.busy) await machine.running;` comes right before, in the same
   * function: another waiter can take the fence between a release and any later step.
   */
  const fenced = <T>(
    machine: Machine,
    body: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> | null => {
    if (machine.busy || closed) return null;
    machine.busy = true;
    // The fence is free again before anyone hears how it went.
    const done = body(machine.stopRun.signal).then(
      (value) => {
        machine.busy = false;
        return value;
      },
      (error: unknown) => {
        machine.busy = false;
        throw error;
      },
    );
    machine.running = done.then(
      () => {},
      () => {},
    );
    return done;
  };
  const stopRetry = (machine: Machine) => {
    clearTimeout(machine.retry);
    machine.retry = undefined;
    machine.retryAt = null;
    machine.retryStops++;
  };
  /** Ends what holds the machine's fence, and waits for it; the wait before a reconnect goes too. */
  const endRun = async (machine: Machine) => {
    stopRetry(machine);
    machine.stopRun.abort();
    await machine.running;
    machine.stopRun = new AbortController();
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
    new Promise<"in" | "ended" | "mismatch" | "failed">((resolve) => {
      const end = (outcome: "in" | "ended" | "mismatch" | "failed") => {
        clearTimeout(timer);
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
      const timer = setTimeout(aborted, joinWaitMs);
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
   * Tailscale SSH's check for one try's SSH calls on `machine`: each page it asks at is shown under
   * `key`, and null, a call that asked came back whole, clears it. `end` closes the try: a page
   * still unanswered is said as ended, until the machine's next try.
   */
  const watch = (machine: Machine, key: number, signal: AbortSignal) => {
    if (machine.check !== null) {
      machine.check = null;
      refresh();
    }
    // A link `ssh` prints after this try settled is never this try's.
    let trying = true;
    return {
      onCheck: (page: string | null) => {
        if (!trying || signal.aborted || (page === null && machine.check === null)) return;
        machine.check = page === null ? null : { key, link: page };
        refresh();
      },
      end: () => {
        trying = false;
        if (machine.check === null) return;
        machine.check = signal.aborted ? null : { key, link: null };
        refresh();
      },
    };
  };

  /**
   * Connects to the machine's engine over SSH, holds the forward, and lets a client in through it:
   * with this device's session there, else (or when that engine ended it, when adding or connecting
   * again by a press) with the code made for this connection, redeemed at once and then dropped.
   * Reconnecting by itself and removing never pair. The machine's client and forward are swapped
   * only once it is in; a machine first added is kept then, beside the others. Null when it is in;
   * else why not, in the package's words.
   */
  const link = async (
    machine: Machine,
    signal: AbortSignal,
    why: "add" | "again" | "auto" | "remove",
    // The prompt opens by itself once a key: tries by themselves share their wait's, a press (Add,
    // Connect again) has its own.
    key = why === "auto" ? machine.waitSince : Date.now(),
  ): Promise<MachineResult | null> => {
    if (closed) throw new Error("Closed.");
    const { name } = machine;
    const watching = watch(machine, key, signal);
    let made: ConnectResult;
    try {
      made = await connect(transport, name, { signal, onCheck: watching.onCheck });
    } finally {
      watching.end();
    }
    if (made.state !== "connected") return made;
    // Nothing kept refers to `made`, which holds the code: only these.
    const { socketPath, engineId, ended } = made;
    const held: Held = { close: made.close };
    const url = engineUrl(`127.0.0.1:${made.enginePort}`);
    const pairsOnPress = why === "add" || why === "again";
    let device = machine.kept !== null && !machine.revoked ? machine.kept.device : null;
    let next: EngineClient | null = null;
    let pairs = device === null && pairsOnPress;
    if (device !== null) {
      next = deviceClient(device, socketPath);
      const outcome = await joined(next, url, engineId, signal);
      if (outcome !== "in") {
        if (outcome === "mismatch") machine.mismatch = next.state.connection.error;
        next.stop();
        next = null;
        if (outcome === "ended") endPairing(machine);
        pairs = outcome === "ended" && pairsOnPress;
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
      const outcome = await joined(pairing, url, engineId, signal);
      if (outcome === "in" && paired !== null) {
        next = pairing;
        device = paired;
      } else {
        if (outcome === "mismatch") machine.mismatch = pairing.state.connection.error;
        pairing.stop();
      }
    }
    if (next === null || device === null || signal.aborted || closed || machine.dropped) {
      next?.stop();
      await held.close();
      // A session that engine ended is said at once.
      refresh();
      // The package's own words for a connection that didn't let this device in.
      const failed: ConnectResult = { state: "connect-failed", at: "pair" };
      return failed;
    }
    // A forward that drops by itself is closed, and the machine reconnects by itself, in a wait of
    // its own. The app's own close takes it out of `forward` first.
    const dropped = () => {
      if (machine.forward !== held) return;
      machine.forward = null;
      void held.close();
      machine.waitSince = Date.now();
      machine.gaveUp = null;
      reconnect(machine);
    };
    void ended.then(dropped, dropped);
    const before = { client: machine.client, forward: machine.forward, kept: machine.kept };
    // Added: in use now, in place of any other machine in use, which stays kept and connected.
    const now = why === "add" || before.kept?.current === true;
    const id = machine.id || pairingId({ kind: "machine", device: device.id });
    const label = before.kept?.label;
    const kept: KeptMachine = {
      name,
      device,
      current: now,
      id,
      ...(label === undefined ? {} : { label }),
    };
    // A new session there, or a machine now in use: written first, and only then made so here.
    const changes =
      before.kept === null ||
      before.kept.device.id !== device.id ||
      before.kept.device.token !== device.token ||
      before.kept.current !== now;
    if (changes) {
      // Its id from the first, so it is never listed without one.
      machine.id = id;
      const written = await keepAfter((list) => {
        if (machine.dropped) return;
        if (now)
          for (const [other, each] of list)
            if (other !== machine && each.current) list.set(other, { ...each, current: false });
        list.set(machine, kept);
      }).then(
        () => !machine.dropped,
        () => false,
      );
      // Once that is written, the add is done: whatever comes after lets go of nothing.
      if (!written) {
        // Nothing here changed: the session just made there is let go, and the forward closed.
        if (before.kept?.device.id === device.id) {
          next.stop();
          await held.close();
        } else await letGo(next, device.id, held);
        refresh();
        return SAVE_FAILED;
      }
    }
    // The same machine again: what its last client read stays shown until this one reads it.
    // Never from another engine, such as one installed there afresh.
    const last = before.client?.state;
    machine.carried =
      last?.discovery.botsRead && last.connection.gatewayId === engineId
        ? { engineId, state: last }
        : machine.carried?.engineId === engineId
          ? machine.carried
          : null;
    machine.mismatch = null;
    machine.client = next;
    machine.forward = held;
    machine.revoked = false;
    machine.removal = null;
    before.client?.stop();
    void before.forward?.close();
    // The same session there, as it was: written after, in turn.
    const writing = changes ? Promise.resolve() : keepNow();
    // The same machine's engine again, the one its last client or its kept view had (read now: the
    // view may have been read meanwhile).
    if (now) {
      switched(
        before.kept?.current === true &&
          before.kept.device.id === device.id &&
          (before.client?.state.connection.gatewayId ?? saved?.view.engineId ?? null) === engineId,
        machine,
      );
    } else follow(machine);
    await writing;
    return null;
  };
  /** Another machine became current: this one is kept as not in use, its client left as it is. */
  const unsetCurrent = (machine: Machine) => {
    if (machine.kept?.current) machine.kept = { ...machine.kept, current: false };
  };

  /**
   * Reconnects a machine by itself, with this device's session only, waiting longer after each
   * failed try (`now`: at once, as Try now; nothing more while a try is under way). Never once that
   * engine ended the session or after a quit. It gives up on a try that failed `giveUpMs` or more
   * into the wait, and then still tries every `quietRetryMs` (`quiet`), the card staying until one
   * gets in. It gives up for good, at once, when `ssh` says why it can't get in and trying again
   * can't change that, or after Tailscale's check held a try unanswered. Try now starts a new wait.
   */
  function reconnect(machine: Machine, now = false, quiet = false) {
    // Try now after it gave up: a new wait, from the press; a quiet try under way is its first.
    if (now && machine.gaveUp !== null && machine.kept && !machine.revoked && !closed) {
      machine.gaveUp = null;
      machine.attempt = 0;
      machine.waitSince = Date.now();
    }
    if (now && machine.dialing) return refresh();
    stopRetry(machine);
    if (machine.kept === null || machine.revoked || closed || machine.removing !== null)
      return refresh();
    const go = async () => {
      machine.retry = undefined;
      machine.retryAt = null;
      const stops = machine.retryStops;
      // Something may hold the fence, a phone's code for minutes: this try waits for it.
      while (machine.busy) await machine.running;
      if (
        stops !== machine.retryStops ||
        machine.kept === null ||
        machine.revoked ||
        machine.removing !== null
      )
        return;
      const { name } = machine;
      const tried = fenced(machine, async (signal) => {
        const failed = await link(machine, signal, "auto");
        // `ssh` itself failed: why, when it is something no later try fixes by itself. Not after
        // Tailscale's check held the try unanswered: asking again would only hold another.
        const at = (failed as { at?: unknown } | null)?.at;
        if (
          failed?.state !== "connect-failed" ||
          at !== "status" ||
          signal.aborted ||
          machine.check !== null
        )
          return failed;
        return lasting(await reach(transport, name, { signal })) ?? failed;
      });
      if (tried === null) return;
      machine.dialing = true;
      // A try that failed, or threw, is counted and tried again; one stopped meanwhile (a switch,
      // a removal, a quit) is neither.
      const settle = (failed: MachineResult | WaitGaveUp | null | undefined) => {
        machine.dialing = false;
        if (failed === null) {
          machine.attempt = 0;
          machine.gaveUp = null;
          // Its client may have gone again while the try finished (a slow save): dialled again
          // through the forward it holds, at its pace.
          machine.redial();
        } else if (stops === machine.retryStops) {
          machine.attempt += 1;
          if (failed !== undefined && "why" in failed) machine.gaveUp = failed;
          else if (machine.gaveUp !== null || Date.now() - machine.waitSince >= giveUpMs)
            machine.gaveUp = { why: "unreachable" };
          if (machine.gaveUp === null) reconnect(machine);
          // Only a machine that didn't answer may answer later; never a try a check would hold.
          else if (machine.gaveUp.why === "unreachable" && machine.check === null)
            reconnect(machine, false, true);
          else refresh();
        }
      };
      void tried.then(settle, () => settle(undefined));
    };
    if (now) void go();
    else if (quiet) machine.retry = setTimeout(() => void go(), quietRetryMs);
    else {
      const wait = Math.min(retryFirstMs * 2 ** machine.attempt, RETRY_MAX_MS);
      machine.retryAt = Date.now() + wait;
      machine.retry = setTimeout(() => void go(), wait);
    }
    refresh();
  }

  const finish = (status: "done" | "stopped", release?: () => void) => {
    // The queue is free before the run's end is shown: a press on seeing it is a press of its own.
    release?.();
    if (run !== null) run = { ...run, status };
    refresh();
  };
  /**
   * Starts a run in the machine's fence, shown at once; one run at a time across the machines. It
   * waits for what holds the fence, such as a phone's code, and is stopped by a removal, a switch
   * or a quit that comes meanwhile. Says how it ended once it has: done or not, or null when it
   * never started. `release` lets go of the queue's turn as it ends.
   */
  const start = async (
    machine: Machine,
    step: StepId,
    body: (signal: AbortSignal) => Promise<boolean>,
    release?: () => void,
  ): Promise<boolean | null> => {
    if (closed || machine.removing !== null || run?.status === "running") return null;
    stopRetry(machine);
    run = { name: machine.name, step, status: "running", results: {} };
    refresh();
    const { signal } = machine.stopRun;
    while (machine.busy) await machine.running;
    const ran = signal.aborted || machine.removing !== null ? null : fenced(machine, body);
    if (ran === null) {
      finish("stopped", release);
      return false;
    }
    return ran.then(
      (done) => {
        finish(done ? "done" : "stopped", release);
        return done;
      },
      () => {
        finish("stopped", release);
        return false;
      },
    );
  };

  /** Runs a setup for `machine` (an Add, Connect again): its check is the press's meanwhile. */
  let setups = 0;
  const setUp = async <T>(machine: Machine, body: () => Promise<T>) => {
    settingUp = machine;
    const mine = ++setups;
    try {
      return await body();
    } finally {
      // A setup pressed once this one's run ended is the press's now.
      if (setups === mine) settingUp = null;
      refresh();
    }
  };

  /** Adds `name`, in the queue's turn; says, once its run ended, the machine it kept, or null. */
  const add = async (name: string, release?: () => void): Promise<Machine | null> => {
    if (closed || run?.status === "running") return null;
    // The machine kept by this name is set up again; any other name is a machine of its own.
    let machine = machines.find((each) => each.name === name) ?? null;
    if (machine === null) {
      machine = adding?.name === name && !adding.dropped ? adding : machineOf(name, null);
      adding = machine;
    }
    const added = machine;
    const done = await setUp(added, () =>
      start(
        added,
        "connected",
        async (signal) => {
          // Reaching a new machine is its first SSH call, the one Tailscale SSH holds for its check:
          // the steps before connecting watch for it too, under the attempt's one key.
          const key = Date.now();
          const watching = watch(added, key, signal);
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
          const failed = await link(added, signal, "add", key);
          if (failed !== null) note("connect", failed);
          return failed === null;
        },
        release,
      ),
    );
    return done && added.kept !== null ? added : null;
  };

  /**
   * Connect again, over SSH, with no code typed, in the queue's turn: for the machine in use, or
   * (`any`) for the one named, in use or not.
   */
  const connectAgain = async (machine: Machine | null, any: boolean, release?: () => void) => {
    if (machine === null || machine.kept === null || (!any && !machine.kept.current)) return false;
    const done = await setUp(machine, () =>
      start(
        machine,
        "connect",
        async (signal) => {
          // Forgotten or switched away from while it waited: connecting would pair it afresh.
          if (machine.kept === null || (!any && !machine.kept.current)) return false;
          const failed = await link(machine, signal, "again");
          if (failed !== null) note("connect", failed);
          machine.attempt = 0;
          return failed === null;
        },
        release,
      ),
    );
    return done === true;
  };

  /**
   * A phone's code from the engine of the machine in use, over SSH, in its fence; `retry` keeps it
   * running first, which makes its Tailscale entry. The code goes only to the page that asked.
   */
  const machinePhoneCode = async (
    machine: Machine,
    retry: boolean,
  ): Promise<OtherComputerPhoneCode> => {
    const { signal: before } = machine.stopRun;
    // After what holds the fence now, such as a reconnect.
    while (machine.busy) await machine.running;
    // A Forget, a switch or a removal that came while it waited wakes after it: it gives way.
    if (before.aborted || machine.removing !== null || machine.forgetting || inUse() !== machine)
      return { kind: "failed" };
    const { name } = machine;
    const asked = fenced(machine, async (signal) => {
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
      if (codeId !== undefined) keepLatest(machine.phoneCodes, codeId);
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

  /** Makes `machine` current, in place of any other, or not current. */
  const setFocus = (machine: Machine, current: boolean) => {
    if (machine.kept === null || machine.kept.current === current) return Promise.resolve();
    if (current) for (const other of machines) if (other !== machine) unsetCurrent(other);
    machine.kept = { ...machine.kept, current };
    const writing = keepNow();
    switched(false, machine);
    return writing;
  };

  /** Back to this computer, or the computer paired by code in use, from the machine in use. */
  const leave = async () => {
    const machine = current();
    if (machine === null || machine.removing !== null || closed) return;
    await endRun(machine);
    machine.check = null;
    await setFocus(machine, false);
    if (machine.client?.state.connection.status !== "connected") reconnect(machine);
  };

  /**
   * Around a setup code's add while a machine is in use: before its write, the machines are written
   * with none in use; once that add went through, the machine is left, as a switch leaves it.
   */
  const aroundCodeAdd = (): AddAround | undefined => {
    if (current() === null) return undefined;
    return {
      before: () => {
        parked = true;
        return keepNow().catch((error: unknown) => {
          parked = false;
          throw error;
        });
      },
      after: () => {
        parked = false;
        const machine = current();
        if (machine === null) return;
        machine.check = null;
        unsetCurrent(machine);
        switched(false, machine);
        void endRun(machine).then(() => {
          if (machine.client?.state.connection.status !== "connected") reconnect(machine);
        });
      },
      undo: () => {
        parked = false;
        return keepNow();
      },
    };
  };

  /**
   * Forgets the machine here, in the queue's turn, then lets go of this device there when `revoke`
   * and it can. The write comes first: one that fails leaves the machine, and whatever it is doing
   * (a try, its check), as it was.
   */
  const forgetMachine = async (machine: Machine, revoke: boolean): Promise<MachineResult> => {
    if (machine.kept === null) return NOT_FOUND;
    const wasUsed = inUse() === machine;
    const { device } = machine.kept;
    machine.forgetting = true;
    const forgotten = await keepAfter((list) => void list.delete(machine)).then(
      () => true,
      () => false,
    );
    machine.forgetting = false;
    if (!forgotten) return SAVE_FAILED;
    // Forgotten: the windows leave it, and then what it was doing ends.
    machine.check = null;
    if (run?.name === machine.name) run = null;
    if (wasUsed) switched();
    else refresh();
    await endRun(machine);
    const [was, held] = [machine.client, machine.forward];
    machine.client = null;
    machine.forward = null;
    machine.carried = null;
    machine.revoked = false;
    machine.removal = null;
    machine.unfollow();
    refresh();
    if (revoke && was !== null) await letGo(was, device.id, held);
    else {
      was?.stop();
      await held?.close();
    }
    return REMOVED;
  };

  /** The removal, in the queue's turn and in the machine's fence from its start. */
  const removeMachine = async (machine: Machine): Promise<MachineResult> => {
    await endRun(machine);
    // Forgotten before its turn, as by Only remove it from here: nothing of it is here to remove.
    if (machine.kept === null) return NOT_FOUND;
    const removed = fenced(machine, async (signal) => {
      const { name } = machine;
      // Revoking needs this device let in there, with no pairing: skipped once it was let go.
      let unreached: MachineResult | null = null;
      if (!machine.revoked && machine.client?.state.connection.status !== "connected")
        unreached = await link(machine, signal, "remove");
      // This device first, so a reinstall there doesn't bring its pairing back.
      const wasUsed = inUse() === machine;
      const [was, held, device] = [machine.client, machine.forward, machine.kept!.device];
      machine.client = null;
      machine.forward = null;
      machine.carried = null;
      if (wasUsed) switched(false, machine);
      else follow(machine);
      if (was !== null && (await letGo(was, device.id, held))) endPairing(machine);
      else await held?.close();
      const result = await remove(transport, name, { signal });
      if (result.state === "removed") {
        machine.revoked = false;
        machine.removal = null;
        if (run?.name === name) run = null;
        machine.unfollow();
        // Removed there either way: a write that fails leaves it listed here, and says so.
        const forgotten = await keepAfter((list) => void list.delete(machine)).then(
          () => true,
          () => false,
        );
        refresh();
        return forgotten ? { ...result } : SAVE_FAILED;
      }
      // It stays here. A box `ssh` couldn't reach to revoke and then to remove is said as that.
      const at = (unreached as { at?: unknown } | null)?.at;
      const unreachable =
        unreached?.state === "connect-failed" && (at === "status" || at === "forward");
      machine.removal = unreachable ? UNREACHED : { ...result };
      machine.kept = { ...machine.kept!, current: false };
      await keepNow().catch(() => {});
      refresh();
      return machine.removal;
    });
    // A quit took the fence first: nothing was removed.
    return (await removed) ?? NO_ANSWER;
  };

  for (const machine of machines) {
    machine.client = deviceClient(machine.kept!.device, "");
    reconnect(machine, true);
    follow(machine);
  }
  // The home read at once, before the saved view: its task chosen below is never cleared by the
  // first refresh, with or without a machine to follow.
  refresh();
  // The view kept of the pairing in use, read while it connects: the first the windows see.
  const launch = pairingNow();
  if (views !== null && launch !== null) {
    const home = focusedId();
    const view = await views.load(launch).catch(() => null);
    const now = pairingNow();
    if (view !== null && now !== null && pairingId(now) === pairingId(launch)) {
      saved = { id: pairingId(launch), view };
      sidebars.set(home, {
        engineId: view.engineId,
        bots: view.bots,
        tasksByBot: view.tasksByBot,
      });
      selected = view.selected;
      if (view.selected !== null) places.set(view.selected, view.place);
    }
    refresh();
  }

  if (views) {
    // Inactive homes need only their sealed sidebar. A slow read must not delay the open chat.
    const others: { id: string; pairing: Pairing }[] = [...computers.pairings().values()].map(
      (device) => {
        const pairing: Pairing = { kind: "computer", device };
        return { id: pairingId(pairing), pairing };
      },
    );
    for (const { id, kept, revoked } of machines)
      if (!revoked) others.push({ id, pairing: { kind: "machine", device: kept!.device.id } });
    for (const { id, pairing } of others) {
      if (id === focusedId()) continue;
      void views
        .load(pairing, "sidebar")
        .then((view) => {
          if (view === null || closed) return;
          sidebars.set(id, view);
          refresh();
        })
        .catch(() => {});
    }
  }

  const refuseClosed = () => {
    if (closed) throw new Error("Closed.");
  };

  /** A forget of either kind, in the queue's turn: the machine in use's, else the one named. */
  const forgetEntry = (homeId?: string) => {
    const machine = homeId === undefined ? inUse() : byId(homeId);
    return machine === null ? computers.inTurn.forget(homeId) : forgetMachine(machine, true);
  };

  /** A rename of either kind, in the queue's turn. */
  const renameEntry = async (homeId: string, name: string) => {
    const machine = byId(homeId);
    if (machine === null) return computers.inTurn.rename(homeId, name);
    const label = name.trim();
    if (machine.kept === null || !isDeviceName(label)) return false;
    // Renamed here once that is written.
    const renamed = await keepAfter((list) => {
      const kept = list.get(machine);
      if (kept !== undefined) list.set(machine, { ...kept, label });
    }).then(
      () => machine.kept !== null,
      () => false,
    );
    refresh();
    return renamed;
  };
  const runtime: MachinesRuntime = {
    client: {
      store,
      get state() {
        return store.get();
      },
      handlingEvent: () => {
        const used = inUse();
        return used ? used.client!.handlingEvent() : computers.client.handlingEvent();
      },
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
            store.set(snapshot());
          }
          const inner = held.inner;
          const done = inner.apply(command);
          if (command.type !== "closeSession") return done;
          // A task no window has open any more holds nothing: no view waits on it.
          return done.then((result) => {
            if (inner !== held.inner) return result;
            const { key } = command;
            if (held.reading === key && !held.inner.openTasks().has(key)) held.reading = null;
            if (selected === key && ![...sessions].some((each) => each.reading === key)) {
              selected = null;
              store.set(snapshot());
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
    handedFile: (stamp, taskId, fileId) => {
      const used = inUse();
      return used
        ? handedForSave(used.client!, stamp, taskId, fileId)
        : computers.handedFile(stamp, taskId, fileId);
    },
    reattach: (engine) => computers.reattach(engine),
    detach: () => computers.detach(),
    async stop() {
      await runtime.close();
      for (const machine of machines) machine.unfollow();
      await computers.stop();
    },

    // The other computers' commands. While a machine is in use they are about it: its cards' way
    // back, Forget and Try now work for it, and a phone's code comes from its engine.
    read: (text) => computers.read(text),
    async connect(text) {
      const link = parseEngineLink(text);
      if (link === null) return { kind: "invalid" };
      // One setup at a time, of either kind, and nothing else beside it.
      return (
        queue.setup(() => runtime.inTurn.connect(text)) ?? {
          kind: "failed",
          name: computerOf(link.host),
        }
      );
    },
    async use(computer) {
      await computers.use(computer);
      if (current() !== null) await leave();
    },
    async forget(homeId) {
      return (await queue.run(() => forgetEntry(homeId))) ?? BUSY;
    },
    async phoneCode(retry = false) {
      refuseClosed();
      const used = inUse();
      return used ? machinePhoneCode(used, retry) : computers.phoneCode();
    },
    async phoneRemove(deviceId) {
      refuseClosed();
      const used = inUse();
      if (used === null || !used.phonesJoined.has(deviceId)) return { kind: "failed" };
      try {
        await used.client!.call("device.revoke", { deviceId });
      } catch {
        // Nothing of the error: its words are the engine's.
        return { kind: "failed" };
      }
      used.phonesJoined.delete(deviceId);
      return { kind: "removed" };
    },

    found() {
      refuseClosed();
      // This computer, by its host name, is This Mac's own row.
      return foundMachines(transport, { here: deviceName });
    },
    add(name) {
      refuseClosed();
      // The run under way is the one shown; one that can't start beside another is said stopped.
      if (run?.status === "running") return;
      if (queue.setup((release) => add(name, release)) === null) {
        run = { name, step: "connected", status: "stopped", results: {} };
        refresh();
      }
    },
    connectAgain(homeId) {
      refuseClosed();
      void queue.setup((release) =>
        connectAgain(
          homeId === undefined ? current() : byId(homeId),
          homeId !== undefined,
          release,
        ),
      );
    },
    async remove(homeId) {
      refuseClosed();
      const removed = queue.run(async () => {
        const machine = named(homeId);
        // An id that names no machine kept here, such as this computer's: nothing ran.
        if (machine === null) return homeId === undefined ? REMOVED : NOT_FOUND;
        const removing = removeMachine(machine);
        machine.removing = removing;
        try {
          return await removing;
        } finally {
          machine.removing = null;
        }
      });
      return (await removed) ?? BUSY;
    },
    async forgetHere(homeId) {
      refuseClosed();
      const forgotten = queue.run(async () => {
        const machine = named(homeId);
        return machine === null ? NOT_FOUND : forgetMachine(machine, false);
      });
      return (await forgotten) ?? BUSY;
    },
    async useMachine(computer, homeId) {
      refuseClosed();
      if (computer === "this") {
        await computers.use("this");
        return leave();
      }
      const machine = named(homeId);
      if (machine === null || !free(machine) || !machine.kept || machine.kept.current) return;
      const disconnected = machine.client?.state.connection.status !== "connected";
      if (disconnected) {
        machine.client ??= deviceClient(machine.kept.device, "");
        machine.attempt = 0;
        machine.waitSince = Date.now();
        machine.gaveUp = null;
        machine.mismatch = null;
        machine.check = null;
      }
      await setFocus(machine, true);
      if (disconnected) reconnect(machine, true);
    },
    async rename(homeId, name) {
      refuseClosed();
      return (await queue.run(() => renameEntry(homeId, name))) ?? false;
    },
    useBotHome(homeId) {
      if (closed || sidebars.has(homeId)) return false;
      const machine = byId(homeId);
      if (
        machine !== null &&
        (machine.revoked ||
          machine.removing ||
          !machine.forward ||
          machine.client?.state.connection.status !== "connected" ||
          !machine.client.state.connection.gatewayId)
      )
        return false;
      if (machine === null && !computers.useBotHome(homeId)) return false;
      const focus = machine ?? current();
      if (focus !== null) void setFocus(focus, machine !== null).catch(() => {});
      return focusedId() === homeId && store.get().connection.status === "connected";
    },
    async retryBotHome(homeId) {
      if (closed) return;
      const machine = byId(homeId);
      if (machine === null) return computers.retryBotHome(homeId);
      // Its session there ended and its check expired: Try again runs its own SSH check again.
      if (machine.revoked && machine.check?.link === null)
        return void queue.setup((release) => connectAgain(machine, true, release));
      if (machine.client?.state.connection.status !== "connected") reconnect(machine, true);
    },
    local: computers.local,
    homeClients,
    get closed() {
      return closed;
    },
    pairings: computers.pairings,
    written: () => computers.written(),
    queue,
    inTurn: {
      connect: (text) => computers.inTurn.connect(text, aroundCodeAdd()),
      forget: (homeId) => forgetEntry(homeId),
      rename: (homeId, name) => renameEntry(homeId, name),
    },
    checkLink: (homeId) => {
      const machine = homeId === undefined ? checked() : byId(homeId);
      return machine !== null && checkShown(machine) ? (machine.check?.link ?? null) : null;
    },
    devicesOn: () => {
      const used = inUse();
      if (used === null) return computers.devicesOn();
      return used.revoked ? null : { client: used.client!, self: used.kept!.device.id };
    },
    async close() {
      closed = true;
      unfollowComputers();
      for (const machine of machines) machine.unfollow();
      computers.client.stop();
      // The last view is written beside the machines' own ending, never before it: a slow disk
      // keeps neither a forward open nor the quit waiting for it.
      const written = Promise.all([views?.flush().catch(() => {}), computers.written()]);
      const all = adding === null || machines.includes(adding) ? machines : [...machines, adding];
      await Promise.all(
        all.map(async (machine) => {
          await endRun(machine);
          machine.client?.stop();
          machine.client = null;
          const held = machine.forward;
          machine.forward = null;
          await held?.close();
        }),
      );
      await written;
    },
  };
  return runtime;
}
