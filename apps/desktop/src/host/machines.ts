// Bots on a machine reached over SSH: the app lists the person's machines, sets Clawtrate up on one
// through `@clawtrate/machines` a step at a time, and works with its bots through a forward of its
// own. The forward stays open while another computer has focus.

import {
  createStore,
  GIVE_UP_MS,
  initialState,
  QUIET_RETRY_MS,
  removalLimitWords,
  removalStop,
  type ConnectionError,
  type BotHome,
  type BridgePolicy,
  type BridgeSession,
  type ClawtrateState,
  type EngineUpdateSsh,
  type Joining,
  type JoinRequest,
  type KeyFound,
  type KeptMachineState,
  type MachineCall,
  type MachineCheck,
  type MachineResult,
  type MachineRun,
  type OtherComputerAnswer,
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
  EngineRefusal,
  createStartRecovery,
  DEVICE_SESSION_ENDED,
  ENGINE_SEND_LIMITS,
  engineLink,
  RESTART_RETRY_MS,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  botsAtWork,
  chatsReadNow,
  computerOf,
  handedForSave,
  parseEngineLink,
  updateFailure,
  type EngineClient,
  type EngineClock,
  type EngineLink,
  type EngineSocket,
  type PairedDevice,
  type StartRecovery,
  type Took,
  workFileForSave,
} from "@clawtrate/engine-client";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { compareVersions } from "@clawtrate/engine/version";
import { NO_SUCH_DEVICE } from "@clawtrate/engine/wire";
import {
  CHECK_WAIT_MS,
  connect,
  FORWARD_TIMEOUT_MS,
  foundMachines,
  install,
  isName,
  keepKey,
  keepRunning,
  look,
  makeEngineKey,
  placeOf,
  phoneCode,
  reach,
  remove,
  saysStopped,
  update,
  UPDATE_TIMEOUT_MS,
  UPDATE_WAITING_TIMEOUT_MS,
  type ConnectFailed,
  type ConnectResult,
  type ForwardRoute,
  type NewKey,
  type PhoneAddress,
  type StepId,
  type Transport,
} from "@clawtrate/machines";
import { cancelledDevices, revokeCancelled, type RemovalSlot } from "./cancelled-devices.ts";
import { loopbackEngineUrl, windowSession } from "./engine-runtime.ts";
import { deviceJoins, deviceMarks, markedAlready } from "./device-marks.ts";
import type { JoinedDevice } from "./paired-devices.ts";
import { keyedSocket, keyUrl, showsKey } from "./key-way.ts";
import { overOwnForward, throughSocket, throughStream } from "./machine-socket.ts";
import { keep as keepLatest } from "./phone-wifi.ts";
import {
  botHome,
  BUSY,
  calledBy,
  closeWait,
  codeBusy,
  ENGINE_CODE_MS,
  homeHere,
  isOnItself,
  JOIN_WAIT_MS,
  leaveWait,
  LIST_WAIT_MS,
  listAtLaunch,
  NAME_CHANGED,
  NOT_FOUND,
  nameStands,
  REMOVED,
  RENAMED,
  REVOKE_WAIT_MS,
  SAVE_FAILED,
  sealedListStore,
  waitsForYes,
  YES_WAIT_MS,
  type OtherComputerRuntime,
} from "./other-computer.ts";
import type { RunsHere } from "./same-computer.ts";
import { pairingId, type Pairing, type SavedView, type SavedViews } from "./saved-view.ts";
import { updateOverSsh, type CommandEnd, type UpdateOverSsh } from "./update-over-ssh.ts";

/**
 * Why `ssh` can't get in, when trying again can't change it by itself: the host isn't known here,
 * its key can't be checked or isn't the one known, or it refused the sign-in; or that the engine
 * there didn't show its key.
 * Null for anything a later try may get past.
 */
export function lasting(reached: MachineResult): WaitGaveUp | null {
  switch (reached.state) {
    case "host-unknown":
      return { why: "host-unknown" };
    case "key-not-kept":
      return { why: "key-not-kept" };
    case "sign-in-failed":
      return {
        why: "sign-in-failed",
        ...("why" in reached && reached.why === "passphrase" && { passphrase: true }),
      };
    case "key":
      return { why: "key", found: (reached as KeyResult).found };
    case "ssh-failed":
      return (reached as Partial<typeof OTHER_KEY>).hostKey === true
        ? { why: "other-key", result: reached }
        : null;
    default:
      return null;
  }
}

/** The engine there didn't show its key: neither a code nor a sign-in was sent. */
type KeyResult = MachineResult & { found: KeyFound };
const keyResult = (found: KeyFound): KeyResult => ({ state: "key", found });

/** What the machine's cards read once its engine let this device go, whichever client saw it. */
const SESSION_ENDED: ConnectionError = {
  code: DEVICE_SESSION_ENDED,
  message: "This device is no longer let in to the engine. Pair it again.",
  hint: null,
};

/** The check before removal could not reach the machine. */
const UNREACHED: MachineResult & { at: string } = { state: "remove-failed", at: "reach" };
const NO_ANSWER: MachineResult & { at: string } = { state: "remove-failed", at: "no-answer" };
/** What a removal that couldn't reach it adds when an earlier one got no answer (`removalUnsure`). */
const UNSURE = { unsure: true };
/**
 * The longest a quit waits, in all, on what is let go of there, before the forwards close: the app's
 * own limit for a quit (`MACHINES_CLOSE_MS`) still leaves an `ssh` its time to end.
 */
const QUIT_WAIT_MS = 2_500;
/** Connect again started: its progress is the run's. */
const STARTED: MachineResult = { state: "started" };
const STOPPED: MachineResult = { state: "stopped" };
/** Why Connect again failed where no call of the package's says it (`KeptMachineEntry.failed`). */
const CHECK_ENDED: MachineResult = { state: "check-ended" };
/** `ssh`'s own refusal of a key that isn't the one known, as `reach` gives it. */
const OTHER_KEY: MachineResult & { hostKey: true } = { state: "ssh-failed", hostKey: true };
const KEY_UNSAVED: MachineResult & { why: string } = { state: "host-unknown", why: "unsaved" };
const OTHER_VERSION: MachineResult = { state: "other-version" };
const NO_SESSION: MachineResult = { state: "no-session" };
/** A Connect again that made a new key there first: it is in, or its engine still has no key. */
const DONE: MachineResult = { state: "done" };
const NO_NEW_KEY: MachineResult = { state: "no-new-key" };
const KEY_UNCONFIRMED: MachineResult = { state: "key-unconfirmed" };
/** Why a Connect again failed that its next press answers by starting Clawtrate there first. */
const STARTS_NEXT = new Set(["not-running", "no-session", "port-in-use", "keep-running-failed"]);
/** The package's own words for a connection that didn't let this device in. */
const CONNECT_FAILED: ConnectResult = { state: "connect-failed", at: "pair" };
/** How a wait for a yes there ended without one, as the windows are told it. */
const NOT_LET_IN = {
  declined: { state: "join-declined" },
  expired: { state: "join-expired" },
  closed: { state: "join-closed" },
  nobody: { state: "join-nobody" },
  cancelled: { state: "join-cancelled" },
} as const satisfies Record<string, MachineResult>;

/** A phone's link to the engine at `phone`, its host written as the engine's tunnel writes it. */
const phoneLink = ({ host, port }: PhoneAddress, code: string, key?: string) =>
  engineLink(port === 443 ? host : `${host}:${port}`, code, undefined, key);

/**
 * What is kept of each machine: its names, this device's session on its engine, and its id. Nothing
 * else. A file an earlier build wrote has no id.
 */
export type KeptMachine = {
  /** The name `ssh` reaches it by. */
  name: string;
  /** The person's own name for it, shown in place of that one. */
  called?: string;
  device: PairedDevice;
  current: boolean;
  id?: string;
  /** The engine it was last let in to: what is typed for its bots is kept by it. */
  engineId?: string;
  /** Its engine's key, checked on every connection: as it was said over SSH, or learned (`learnKey`). */
  key?: string;
  /** Written before Clawtrate is removed there, until that failed or the machine is let in again. */
  removing?: boolean;
  /** A removal got no answer, and nothing since showed that Clawtrate is still there. */
  unsure?: boolean;
  /** Its session ended because another engine answers there now (`BotHome.replaced`). */
  replaced?: boolean;
  /** This device's earlier entries there, by their ids, still to be removed (`endReplaced`). */
  toEnd?: string[];
};

/** Every machine kept: the first, then the others. A file an earlier build wrote has the first only. */
export type KeptMachines = KeptMachine & { others?: KeptMachine[] };

/** Where the kept machines live between starts. */
export interface MachineStore {
  /** Separate from the list. Only a cancelled device's own removal can use its sign-in. */
  cancelled?: ReturnType<typeof cancelledDevices>;
  load(): Promise<KeptMachines | null>;
  /** Whether it is kept as this store keeps anything, as `ComputerStore.save` says it. */
  save(kept: KeptMachines | null): Promise<boolean>;
}

const isKept = (value: unknown): value is KeptMachine => {
  const kept = value as Partial<KeptMachine> | null;
  return (
    typeof kept?.name === "string" &&
    isName(kept.name) &&
    (kept.called === undefined || typeof kept.called === "string") &&
    typeof kept.device?.id === "string" &&
    typeof kept.device.token === "string" &&
    typeof kept.current === "boolean" &&
    (kept.id === undefined || typeof kept.id === "string") &&
    (kept.engineId === undefined || typeof kept.engineId === "string") &&
    (kept.key === undefined || typeof kept.key === "string") &&
    (kept.removing === undefined || typeof kept.removing === "boolean") &&
    (kept.unsure === undefined || typeof kept.unsure === "boolean") &&
    (kept.replaced === undefined || typeof kept.replaced === "boolean") &&
    (kept.toEnd === undefined ||
      (Array.isArray(kept.toEnd) && kept.toEnd.every((id) => typeof id === "string")))
  );
};

/** Only the kept fields, whatever else came along. */
const keptFields = ({
  name,
  called,
  device,
  current,
  id,
  engineId,
  key,
  removing,
  unsure,
  replaced,
  toEnd,
}: KeptMachine): KeptMachine => ({
  name,
  ...(called === undefined ? {} : { called }),
  device: { id: device.id, token: device.token },
  current,
  ...(id === undefined ? {} : { id }),
  ...(engineId === undefined ? {} : { engineId }),
  ...(key === undefined ? {} : { key }),
  ...(removing ? { removing } : {}),
  ...(unsure ? { unsure } : {}),
  ...(replaced ? { replaced } : {}),
  ...(toEnd ? { toEnd } : {}),
});

/** The entry with no removal of it under way, and none whose end isn't known. */
const settledEntry = ({ removing: _, unsure: _unsure, ...kept }: KeptMachine): KeptMachine => kept;

/**
 * The kept machines, sealed as the other computers' are. Two entries are the same machine by their
 * id or by their pairing: a name alone doesn't say so, as two may have the same one.
 */
export const sealedMachineStore = (path: string, box: SecretBox | null): MachineStore => ({
  ...sealedListStore<KeptMachine>(path, box, {
    usable: isKept,
    marks: (kept) => [`id ${idOf(kept)}`, `device ${kept.device.id}`],
    fields: keptFields,
  }),
  cancelled: cancelledDevices(path, box),
});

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
  /** Where this app runs, by an engine's id alone (`runsBeside`); without it nothing is said. */
  runsHere?: RunsHere;
  joinWaitMs?: number;
  revokeWaitMs?: number;
  /** `QUIT_WAIT_MS` unless a test changes it. */
  quitWaitMs?: number;
  /** The first wait before reconnecting by itself; each failed try doubles it, up to `RETRY_MAX_MS`. */
  retryFirstMs?: number;
  /** How long it keeps reconnecting by itself while its tries fail; `GIVE_UP_MS` unless a test shortens it. */
  giveUpMs?: number;
  /** How often it tries quietly once it gave up; `QUIET_RETRY_MS` unless a test shortens it. */
  quietRetryMs?: number;
  /** The wait between dials while that engine restarts on its own update; `RESTART_RETRY_MS` unless a test shortens it. */
  restartRetryMs?: number;
  /** How long the start waits for the kept list; `LIST_WAIT_MS` unless a test changes it. */
  listWaitMs?: number;
  /** The time its clients go by (`EngineClock`), unless a test moves it by hand. */
  clock?: EngineClock;
  /** Where the last view of the machine or computer in use is kept, to reopen on it at once. */
  views?: SavedViews;
};

/**
 * The runtime the windows use, and what only the host's own page may ask of it. Each machine is
 * named by its bot home's id; a call without one is about the machine in use, else the first kept.
 * Each of these is the one function its button calls, for a later caller to make the same change.
 */
export type MachinesRuntime = OtherComputerRuntime & {
  /** This computer woke: each connection over SSH is asked at once whether it still works. */
  afterWake(): void;
  found(): ReturnType<typeof foundMachines>;
  /**
   * Where `ssh` goes for a machine found, in one line: its host, with the user when it isn't this
   * Mac's own and the port when it isn't 22. Read from the person's settings, with nothing dialled;
   * null when `ssh` can't say.
   */
  addressOf(machine: { name: string; names: readonly string[] }): Promise<string | null>;
  /**
   * Adds the machine named `name`, beside any others, or sets up again the one kept by that name,
   * then switches to it as Switch does; its progress is on `connection.machine.run`. `by`: the
   * window that pressed it. `busy`, with nothing done and nothing kept for later, while another
   * change runs; else `started`. `trust`: the person's yes to the key that name's last run stopped
   * at (`shownKeyOf`), by its fingerprint. That very key is kept first; for any other the run stops
   * at the key shown now.
   */
  add(name: string, by?: string, trust?: string): MachineResult;
  /**
   * The same add for a caller that is no window, as a bot's request: the app stays on the computer it
   * is on. Resolves once it has ended, with its run, or with null when it started none, as for a
   * machine kept by that name already. `stop` ends it. Null, with nothing done, while another change
   * runs.
   */
  addStaying(name: string, stop: AbortSignal): Promise<MachineRun | null> | null;
  /**
   * Connects the machine `homeId` names (as `remove` names it) again over SSH, pairing again when
   * that engine ended this device, as the change that runs: which computer is in use stays as it
   * is. `busy`, with nothing done and nothing kept for later, while another change runs;
   * `not-found` for an id not listed; else `started`, its progress on `connection.machine.run`.
   * `trust`: as for `add`.
   */
  connectAgain(homeId?: string, by?: string, trust?: string): MachineResult;
  /**
   * Has that machine's engine make a new key over SSH, where the one devices check is gone or can't
   * be read, then connects it again as `connectAgain` does; one that is connected stays so. Resolves
   * once that is over: `done`; `no-new-key`, its engine still has none; `key-unconfirmed`, the key
   * check got no answer; `other-installation`, a different engine answered; `busy` and `not-found` as
   * for `connectAgain`; else why it isn't connected again, which its page says too.
   */
  makeKey(homeId?: string, by?: string): Promise<MachineResult>;
  /** Ends the Connect again under way for that machine, if one is: it stays as it was. */
  cancelConnectAgain(homeId?: string): MachineResult;
  /**
   * Updates that machine's engine over SSH, by the engine's own `update` there, as its bots' state
   * then says (`engineUpdate`): for an engine too old to be asked. Nothing while one is under way.
   * `stops`: the person was told which bots at work it stops; without it, a bot that starts work
   * before the update does ends it with nothing run.
   */
  updateEngine(homeId: string, stops: boolean): void;
  /**
   * This device let go there, then Clawtrate removed from the machine, then the machine forgotten
   * here. One that fails keeps the machine here, with its result; one removed there whose entry
   * couldn't be written says `save-failed`, and a press again only writes it. The others stay as
   * they are. `busy`, with nothing done, while another change runs; `not-found` for an id not listed.
   */
  remove(homeId?: string): Promise<MachineResult>;
  /**
   * Forgets the machine here only: Clawtrate and its bots stay there. Its entry's write comes first:
   * `save-failed`, with nothing changed, when it fails. `busy` and `not-found` as for `remove`.
   */
  forgetHere(homeId?: string): Promise<MachineResult>;
  useMachine(computer: "this" | "machine", homeId?: string): Promise<void>;
  /** How the tries of the machine `homeId` names stand; null for an id not listed. */
  tries(homeId: string): MachineTries | null;
  /** Removes the phone that joined the machine in use with a code made there, and no other device. */
  phoneRemove(deviceId: string): Promise<PhoneRemoval>;
  /** Shows every window what a bot on another computer asks for; undefined for nothing. */
  showComputerAsks(asks: ClawtrateState["computerAsks"]): void;
  /** Set once `close` is called: after it every machine command is refused. */
  readonly closed: boolean;
  /** Ends what runs on each machine and closes its forward, for good: before the app quits. */
  close(): Promise<void>;
  /**
   * The page of the Tailscale check the try shown waits on, for the main process to check and open
   * when the person asks; null when none waits. `homeId`: that machine's own check only, while it
   * is shown. Verify supplies the check the person saw. Its page is never shown, kept or logged.
   */
  checkLink(homeId?: string, expected?: Pick<MachineCheck, "key" | "target">): string | null;
  /** The device a notice of one that joined as this person is about, while that is known here. */
  joinedDevice(id: string): JoinedDevice | null;
};

/** The tries of one machine over SSH, for what a Retry came to. */
export type MachineTries = {
  /** Retry was pressed, and its try is under way. */
  pressed: boolean;
  /** One is under way, or the app will try again by itself. */
  goOn: boolean;
  /** Why the last try since Retry was pressed failed; null while none has. */
  failed: MachineResult | WaitGaveUp | null;
};

/**
 * The new client's state with the bots, tasks, the devices waiting there and their read its last
 * client had, until its own read lands. A chat it has read itself wins; one it is still loading
 * shows the last one meanwhile.
 */
export function withCarried(own: ClawtrateState, held: ClawtrateState): ClawtrateState {
  const transcripts = { ...held.transcripts };
  for (const [taskId, transcript] of Object.entries(own.transcripts))
    if (transcript.status !== "loading" || !(taskId in transcripts))
      transcripts[taskId] = transcript;
  return {
    ...own,
    ...(held.joining && { joining: held.joining }),
    ...(held.cantMakeBots && { cantMakeBots: true }),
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
        ...(view.cantMakeBots && { cantMakeBots: true }),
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

/**
 * The forward a client dials through. `dial`: a socket for `link`, which a computer made for itself:
 * it opens only at an engine that shows the link's key (`keyedSocket`); null where the engine there
 * listens at another address than the link's.
 */
type Held = {
  close(): Promise<void>;
  dial(link: EngineLink): EngineSocket | null;
  /** Whether the engine it leads to shows `key`, on a connection that says nothing. */
  shows(key: string): Promise<boolean>;
  /**
   * Only where each dial is a stream of its own: nothing there drops by itself, so a client that
   * lost its connection says so, and the machine reconnects over SSH.
   */
  dropped?: () => void;
  /** Nothing came in through it any more: it is dead, and the machine reconnects over SSH. */
  silent?: () => void;
};

/** One try's watch over the checks Tailscale SSH holds its calls and dials at (`watch`). */
type Watching = {
  trying(): boolean;
  onCheck(page: string | null): void;
  /** Set while a dial is waited for: a check holds it, or it opened. */
  held(asks: boolean): void;
  end(): void;
};

/** How long an engine joined by a link has to say whether a message still without an answer came. */
const CAME_WAIT_MS = 4_000;
/** Until the machine or endMade takes over, the try owns the slot and forward together. */
type PairingAttempt = { pending?: { slot: RemovalSlot; held: Held } };

/** Such a link, whose code a connect uses; `sent`: once the code went. */
type GivenLink = { link: EngineLink; sent?: true };
/** How long before its end a code made there isn't sent any more: it was made a while before it came. */
const CODE_MARGIN_MS = 30_000;
/** The first engine whose update, without `--now`, waits for its bots before the restart. */
const WAITS_FOR_BOTS = "0.2.193";
const NOT_CONNECTED = { phase: "failed", reason: "not-connected", asked: true } as const;
const NOT_REACHED = { kind: "not-reached" } as const satisfies OtherComputerAnswer;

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
   * Clawtrate was removed there, and its entry's write here failed: that result, until the entry is
   * written. A removal then only writes it.
   */
  uninstalled: MachineResult | null;
  /** An earlier launch started a removal there, and it is still kept (`KeptMachine.removing`). */
  unfinished: boolean;
  /** Clawtrate may be gone there: a removal got no answer, or was cut off, and none since said. */
  unsure: boolean;
  /** Why the latest Connect again of it failed (`KeptMachineEntry.failed`). */
  failed: MachineResult | null;
  /** A Forget is writing the list: a phone's code still waiting its turn gives way to it. */
  leaving: boolean;
  /**
   * The fence: one thing at a time holds the machine's forward and writes what is kept of it (a
   * run, a reconnect, a switch, a removal). A removal holds it from its start, and a quit ends it
   * for good.
   */
  busy: boolean;
  removing: Promise<MachineResult> | null;
  running: Promise<void>;
  stopRun: AbortController;
  /** Reconnecting by itself after a drop: the wait, and how many tries failed in a row. */
  retry: ReturnType<typeof setTimeout> | undefined;
  attempt: number;
  /** When the next try by itself is due, while one is waiting; and whether a try is under way. */
  retryAt: number | null;
  dialing: boolean;
  /** Retry was pressed for it: its try, and that try's check, are shown until the try ends. */
  pressed: boolean;
  /** Why the last try since Retry was pressed failed (`MachineTries.failed`). */
  tried: MachineTries["failed"];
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
   * itself again. `adds`: an Add's try, which Try again makes again. The next try, a switch away or
   * a quit retires it.
   */
  check: { key: number; link: string | null; adds: boolean } | null;
  /** Tailscale's last check there wasn't answered, also once it isn't shown: a try may bring it back. */
  checkOpen: boolean;
  /** The ids of the codes made there for a phone, and of the phones that joined with them. */
  // Bound: `keepLatest` keeps each to the latest KEPT_CODES; both go with the machine.
  phoneCodes: Set<string>;
  phonesJoined: Set<string>;
  /** Of those codes, the ones whose wait for a yes this app said yes to (`ownJoins`). */
  phonesLetIn: Set<string>;
  /** The latest phone that joined with a code made there, as its engine said it. */
  phoneJoined: PhoneJoined | null;
  /** The connection (its count of hellos) its key was last looked for on (`learnKey`). */
  keyAsked: number;
  /** The same, for the devices its own took the place of (`endReplaced`). */
  endAsked: number;
  /** The latest update of its engine over SSH, until it is put away. */
  update: UpdateOverSsh | null;
  /** Stops following its client; and looks again at it once an SSH try that held its dial is done. */
  unfollow: () => void;
  redial: () => void;
};

/** Its bot home's id: the id it was kept with, else its first pairing's, as before it had one. */
const idOf = (kept: KeptMachine) =>
  kept.id ?? pairingId({ kind: "machine", device: kept.device.id });

/**
 * The devices waiting for a yes that this app lets in by itself: each that gave a phone's code it
 * asked for over SSH (`asked`, by the code's id), once (`letIn`), and only while this connection
 * may say yes. Never one that gave another code, whatever it calls itself.
 */
export const ownJoins = (
  joining: Joining | undefined,
  asked: ReadonlySet<string>,
  letIn: ReadonlySet<string>,
): JoinRequest[] =>
  joining?.letIn === true
    ? joining.requests.filter(({ codeId }) => asked.has(codeId) && !letIn.has(codeId))
    : [];

export async function withMachines(options: MachinesOptions): Promise<MachinesRuntime> {
  const { computers, transport, store: kept$, pkg, deviceName } = options;
  const cancelled = kept$.cancelled ?? cancelledDevices("", null);
  const views = options.views ?? null;
  const open = options.open ?? throughSocket;
  const joinWaitMs = options.joinWaitMs ?? JOIN_WAIT_MS;
  const revokeWaitMs = options.revokeWaitMs ?? REVOKE_WAIT_MS;
  const quitWaitMs = options.quitWaitMs ?? QUIT_WAIT_MS;
  const retryFirstMs = options.retryFirstMs ?? RETRY_FIRST_MS;
  const giveUpMs = options.giveUpMs ?? GIVE_UP_MS;
  const quietRetryMs = options.quietRetryMs ?? QUIET_RETRY_MS;
  const restartRetryMs = options.restartRetryMs ?? RESTART_RETRY_MS;
  const listWaitMs = options.listWaitMs ?? LIST_WAIT_MS;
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
    uninstalled: null,
    unfinished: kept?.removing === true,
    unsure: kept?.removing === true || kept?.unsure === true,
    failed: null,
    leaving: false,
    busy: false,
    removing: null,
    running: Promise.resolve(),
    stopRun: new AbortController(),
    retry: undefined,
    attempt: 0,
    retryAt: null,
    dialing: false,
    pressed: false,
    tried: null,
    waitSince: Date.now(),
    gaveUp: null,
    carried: null,
    mismatch: null,
    retryStops: 0,
    check: null,
    checkOpen: false,
    phoneCodes: new Set(),
    phonesJoined: new Set(),
    phonesLetIn: new Set(),
    phoneJoined: null,
    keyAsked: 0,
    endAsked: 0,
    update: null,
    unfollow: () => {},
    redial: () => {},
  });

  /** The machines kept, in the order they were added: at most one is current. */
  // Bound: one per machine the person added and kept; a removal or Forget takes its entry out.
  const machines: Machine[] = [];
  /** The machine the latest Add was for, while it isn't kept yet: its run and check are shown. */
  let adding: Machine | null = null;
  /** A setup whose check ended on the prompt can be tried again even away from that computer. */
  let lastEnded: Machine["check"] = null;
  /** The machine an Add or Connect again is setting up, while it runs: its check is the press's. */
  let settingUp: Machine | null = null;
  let run: MachineRun | null = null;
  /** The key the last run a window pressed stopped at, until the next run: what a yes is for. */
  let newKey: { name: string; key: NewKey } | null = null;
  let closed = false;
  /** Until the view the app opens on is read: no view is written over it meanwhile. */
  let opening = true;
  /**
   * The view kept of the pairing the app started on, shown until its live one has replaced it, and
   * never again after; the task a window opened last; and the sessions whose views are known.
   */
  let saved: { id: string; view: SavedView } | null = null;
  let selected: string | null = null;
  /** Where the reader is in each task a window opened, as the windows said. */
  const places = new Map<string, ReadingPlace | null>();
  /** This device's sessions on the machines whose views may be kept. */
  // Bound: rebuilt from `machines` as the list comes and at each refresh, one id per kept machine.
  let pairedMachines = new Set<string>();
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
  /** What it is called here. `ssh`, a run and a repeated Add go by `machine.name`, never by this. */
  const shownName = (machine: Machine) =>
    machine.kept?.called ?? shownComputer(machine.name, knownNames());
  /**
   * What the computers a window shows are called, each in full: the ones listed, and the ones that
   * run the bots of the engine in use. Without the one listed as `but`, to compare it with the rest.
   */
  const knownNames = (but?: string): string[] => {
    const { state } = inUse()?.client ?? computers.client;
    return [
      ...machines.filter((each) => each.id !== but).map((each) => each.kept?.called ?? each.name),
      ...(computers.client.state.botHomes ?? [])
        .filter((each) => each.id !== but)
        .map((each) => each.called ?? each.name),
      ...(state.workMachines ?? []).map((each) => each.name),
    ];
  };
  /** The other runtime's state with its computers' names as the windows show them. */
  const withShownNames = (state: ClawtrateState): ClawtrateState => {
    if (!state.botHomes) return state;
    const known = knownNames();
    const botHomes = state.botHomes.map((home) => ({
      ...home,
      name: home.called ?? shownComputer(home.name, known),
      ...(home.ownName !== undefined && {
        ownShown: shownComputer(home.ownName, knownNames(home.id)),
      }),
    }));
    const { otherComputer } = state.connection;
    if (!otherComputer) return { ...state, botHomes };
    const name = codeName(otherComputer.name, known);
    const { computer } = state.connection;
    const connection = {
      ...state.connection,
      otherComputer: { ...otherComputer, name },
      // This Mac's background engine is listed as "This Mac", and `computer` stays "this Mac".
      ...(otherComputer.current && computer === otherComputer.name && { computer: name }),
    };
    return { ...state, botHomes, connection };
  };
  /** What a computer added with a setup code is shown as, by what the other runtime calls it. */
  const codeName = (name: string, known = knownNames()) =>
    computers.client.state.botHomes?.some((home) => home.called === name)
      ? name
      : shownComputer(name, known);
  const keptState = (machine: Machine): KeptMachineState => ({
    name: shownName(machine),
    current: machine.kept!.current,
    revoked: machine.revoked,
    removal: machine.removal,
  });
  /**
   * Whether a machine's check is shown: the one in use's, and that of a setup or a try a press
   * started, an Add's also once it ended, for Try again. Another machine's try by itself waits on its
   * check unshown, until it is the one in use.
   */
  const checkShown = (machine: Machine) =>
    machine.check !== null &&
    !machine.dropped &&
    ((machine === adding && machine.kept === null) ||
      machine === settingUp ||
      machine.check.adds ||
      machine.pressed ||
      machine.kept?.current === true);
  /** A setup or the computer in use can ask now. An old check must never hide either. */
  const checked = () => {
    const used = current();
    const first = adding?.kept === null && !adding.dropped ? adding : null;
    const waiting = [settingUp, used].find(
      (each) => each !== null && checkShown(each) && each.check!.link !== null,
    );
    if (waiting) return waiting;
    // A Connect again can leave the prompt open after its page has moved on to the failure.
    if (lastEnded !== null) {
      if (first?.check === lastEnded) return first;
      const last = machines.find((each) => each.check === lastEnded);
      if (last) return last;
    }
    return [used, first].find((each) => each !== null && checkShown(each)) ?? null;
  };
  /** A machine's check as the windows are told it, without its page. */
  const checkOf = (machine: Machine): MachineCheck => ({
    state: machine.check!.link === null ? "ended" : "waiting",
    name: shownName(machine),
    key: machine.check!.key,
    ...(machine.id === "" ? {} : { id: machine.id }),
    ...(machine.id === "" || machine.check!.adds ? { target: machine.name } : {}),
  });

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
    const live = held ? withCarried(own, held) : own;
    return machine.update && !revoked ? { ...live, engineUpdate: machine.update.state } : live;
  };

  /** A machine's bots, under what it is called here, with its own name. */
  const homeOf = (machine: Machine, used: boolean, state: ClawtrateState): BotHome => ({
    ...botHome(machine.id, shownName(machine), "ssh", used, state, machine.gaveUp !== null),
    ownName: machine.name,
    ownShown: shownComputer(machine.name, knownNames(machine.id)),
    ...(machine.kept?.called === undefined ? {} : { called: machine.kept.called }),
    ...(state.connection.gatewayId === null &&
      machine.kept?.engineId !== undefined && { engineId: machine.kept.engineId }),
    ...(machine.gaveUp?.why === "key" &&
      !machine.revoked &&
      state.connection.status !== "connected" && { keyFound: machine.gaveUp.found }),
    ...(machine.gaveUp?.why === "sign-in-failed" &&
      machine.gaveUp.passphrase &&
      !machine.revoked &&
      state.connection.status !== "connected" && { passphrase: true }),
  });

  /** What the windows see: the engine of the machine in use, else the other runtime's. */
  const shown = (): ClawtrateState => {
    const first = current() ?? machines[0] ?? null;
    const checking = checked();
    // The setup under way, of either kind, and the window that pressed it.
    const by = computers.setup.by;
    const machine =
      first === null && run === null && by === null
        ? null
        : {
            kept: first && keptState(first),
            ...(machines.length === 0
              ? {}
              : {
                  list: machines.map((each) => {
                    const check = checkShown(each) ? checkOf(each) : null;
                    return {
                      id: each.id,
                      target: each.name,
                      ...keptState(each),
                      ...(each.pressed ? { trying: true as const } : {}),
                      ...(each.failed === null ? {} : { failed: each.failed }),
                      ...(each.unfinished ? { unfinished: true as const } : {}),
                      ...(check === null ? {} : { check }),
                    };
                  }),
                }),
            run,
            ...(by === null
              ? {}
              : {
                  setup: {
                    ...(by === "" ? {} : { by }),
                    ...(computers.setup.removal ? { removal: true as const } : {}),
                    ...(computers.setup.join === null ? {} : { join: computers.setup.join }),
                  },
                }),
            ...(checking === null ? {} : { check: checkOf(checking) }),
          };
    const base = withShownNames(computers.client.state);
    const here = base.connection;
    const used = inUse();
    const local = used ? base : savedOver(base, false);
    const other =
      machine === null ? local : { ...local, connection: { ...local.connection, machine } };
    if (machines.length === 0) return other;
    const homes = base.botHomes ?? [
      homeHere(base.botHomeId!, here.computer ?? "this computer", true, base),
    ];
    let state = initialState;
    const machineHomes = machines.map((each) => {
      const live = liveOf(each);
      if (each === used) state = savedOver(live, each.revoked || each.mismatch !== null);
      const home = homeOf(each, each === used, each === used ? state : live);
      // It ended the session, or Clawtrate may be gone there: it isn't offered as one that is only
      // offline.
      return (each.revoked || (each.unfinished && each !== used)) && !home.connected
        ? {
            ...home,
            ended: true as const,
            ...(each.kept?.replaced && { replaced: true as const }),
          }
        : home;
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
    // One this app lets in by itself is never asked about.
    const own = new Set(ownJoins(state.joining, used.phoneCodes, new Set()));
    return {
      ...state,
      ...(own.size > 0 && {
        joining: {
          ...state.joining!,
          requests: state.joining!.requests.filter((request) => !own.has(request)),
        },
      }),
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
        // This Mac's, whichever computer's bots show.
        ...(here.backgroundEngine && { backgroundEngine: here.backgroundEngine }),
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
    if (views === null || closed || opening) return;
    const pairedNow = new Set(
      machines.filter((each) => !each.revoked).map((each) => each.kept!.device.id),
    );
    for (const device of pairedMachines)
      if (!pairedNow.has(device)) void views.forget({ kind: "machine", device }).catch(() => {});
    pairedMachines = pairedNow;
    const paired = computers.pairings();
    for (const [id, device] of pairedComputers) {
      if (paired.get(id) !== device)
        void views.forget({ kind: "computer", device }).catch(() => {});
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
  const sidebars = new Map<
    string,
    Pick<SavedView, "engineId" | "bots" | "cantMakeBots" | "tasksByBot">
  >();
  const marks = deviceMarks(() => refresh());
  const joins = deviceJoins(() => refresh());
  const already = markedAlready(() => refresh());
  let previous: BotHome[] | undefined;
  let work: ClawtrateState["workMachines"];
  /** The computers that run the bots, by their shown names; the same list while none changed. */
  const withShownWork = (state: ClawtrateState): ClawtrateState => {
    if (!state.workMachines?.length) return state;
    const known = knownNames();
    const next = state.workMachines.map((each) => ({
      ...each,
      name: shownComputer(each.name, known),
    }));
    if (JSON.stringify(next) !== JSON.stringify(work)) work = next;
    return { ...state, workMachines: work! };
  };
  /**
   * The computer one of the person's other devices is told on. Said inside a sentence, where this
   * Mac's background engine is "this Mac", unless it was named.
   */
  const toldOn = (
    state: ClawtrateState,
    { homeId, client }: { homeId: string; client: EngineClient },
  ): string => {
    const home = state.botHomes?.find((each) => each.id === homeId);
    return home?.thisMac && home.called === undefined
      ? "this Mac"
      : (home?.name ?? client.state.connection.gatewayName ?? "");
  };
  /** With the next device marked as the owner's own to say. */
  let saying: ClawtrateState["deviceMarked"];
  const withMarked = (state: ClawtrateState): ClawtrateState => {
    const mark = marks.next();
    if (mark === null) return state;
    const computer = toldOn(state, mark);
    if (saying?.id !== mark.id || saying.computer !== computer)
      saying = { id: mark.id, name: mark.name, computer, app: mark.app };
    return { ...state, deviceMarked: saying };
  };
  /** A press paired anew with a computer whose engine has another key: until a window said it. */
  let newEngine: { id: string; homeId: string } | null = null;
  let newEngines = 0;
  let sayingEngine: ClawtrateState["newEngine"];
  const withNewEngine = (state: ClawtrateState): ClawtrateState => {
    const machine = newEngine && byId(newEngine.homeId);
    if (newEngine === null || !machine) return state;
    const name = shownName(machine);
    if (sayingEngine?.id !== newEngine.id || sayingEngine.name !== name)
      sayingEngine = { id: newEngine.id, name };
    return { ...state, newEngine: sayingEngine };
  };
  /** On a computer added just now, with how many devices are marked there already. */
  let sayingAlready: ClawtrateState["markedAlready"];
  const withAlready = (state: ClawtrateState): ClawtrateState => {
    const homeId = focusedId();
    const told = already.on(homeId);
    if (told === null) return state;
    const { id, count, client } = told;
    const computer = toldOn(state, { homeId, client });
    if (sayingAlready?.id !== id || sayingAlready.computer !== computer)
      sayingAlready = { id, computer, count };
    return { ...state, markedAlready: sayingAlready };
  };
  /** With the next device that joined as this person to say. */
  let sayingJoined: ClawtrateState["deviceJoined"];
  const withJoined = (state: ClawtrateState): ClawtrateState => {
    const joined = joins.next();
    if (joined === null) return state;
    const { id, name, by } = joined;
    const computer = toldOn(state, joined);
    if (sayingJoined?.id !== id || sayingJoined.computer !== computer)
      sayingJoined = { id, name, computer, by };
    return { ...state, deviceJoined: sayingJoined };
  };
  /** What a bot on another computer asks of the person (`computerAsking`), whichever is shown. */
  let computerAsks: ClawtrateState["computerAsks"];
  const snapshot = (): ClawtrateState => {
    const state = withAlready(
      withNewEngine(withJoined(withMarked(withHomes(withShownWork(shown()))))),
    );
    const pendingRemovals = cancelled.pending((engineId, key, via) => {
      if (via === undefined) {
        const machine = machines.find(
          ({ kept }) => kept?.engineId === engineId && kept.key === key,
        );
        if (machine) return machine.id;
      }
      return computers.removalHome(engineId, key, via);
    });
    if (pendingRemovals.length === 0 && computerAsks === undefined) return state;
    return {
      ...state,
      ...(pendingRemovals.length && { pendingRemovals }),
      ...(computerAsks && { computerAsks }),
    };
  };
  const withHomes = (state: ClawtrateState): ClawtrateState => {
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
      const reading = view !== undefined && entry.connected;
      const home = view
        ? {
            ...entry,
            connected: false,
            ...(reading && { connecting: true as const }),
            gatewayId: view.engineId,
            bots: view.bots,
            ...(view.cantMakeBots && { cantMakeBots: true as const }),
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
          home.ownName !== last.ownName ||
          home.ownShown !== last.ownShown ||
          home.called !== last.called ||
          home.current !== last.current ||
          home.connected !== last.connected ||
          home.gatewayId !== last.gatewayId ||
          home.engineId !== last.engineId ||
          home.tasksRead !== last.tasksRead ||
          home.canOperate !== last.canOperate ||
          home.engineVersion !== last.engineVersion ||
          home.engineUpdate !== last.engineUpdate ||
          home.ended !== last.ended ||
          home.unsavedPairing !== last.unsavedPairing ||
          home.replaced !== last.replaced ||
          home.keyFound !== last.keyFound ||
          home.passphrase !== last.passphrase ||
          home.connecting !== last.connecting ||
          home.bots !== last.bots ||
          home.cantMakeBots !== last.cantMakeBots ||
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
    // A task gone from the list takes its place with it. Only the engine's own list, read since it
    // connected, says so: never the saved view's part of it shown meanwhile, or one from before.
    // An archived chat leaves that list too, and the host never holds the archived ones: the task
    // a window shows keeps its place.
    const focused = (inUse()?.client ?? computers.client).state;
    const read = focused.discovery.tasksRead;
    if (
      read?.gatewayId === focused.connection.gatewayId &&
      read.connectedAt === focused.connection.connectedAt
    ) {
      const keys = new Set<string | null>(
        Object.values(focused.tasksByBot).flatMap((tasks) => tasks.map(({ key }) => key)),
      );
      for (const { reading } of sessions) keys.add(reading);
      for (const key of places.keys()) if (!keys.has(key)) places.delete(key);
    }
    // Each client writes its computer's name into its own state ("Runs on", a subscription's line),
    // by what that computer's engine calls it, which may be neither its SSH name nor the person's.
    const clients = homeClients();
    const { local } = computers;
    // This computer's own engine isn't told: it is "this Mac" there, not a name.
    for (const [home, client] of clients)
      if (client !== local)
        client.computersBeside([
          ...knownNames(home),
          ...[...clients.values()].flatMap((each) =>
            each === client || each === local ? [] : (each.state.connection.gatewayName ?? []),
          ),
        ]);
    marks.follow(clients);
    joins.follow(clients);
    keepViews();
    store.set(snapshot());
  };
  const unfollowComputers = computers.client.store.subscribe(refresh);
  const unfollowRemovals = cancelled.follow(() => store.set(snapshot()));
  /**
   * Keeps the key of a machine added before the app kept one, as `learnKey` does for a computer
   * added with a code: the one its welcome named, once the engine there shows it.
   */
  const learnKey = async (machine: Machine) => {
    const { client, forward, kept } = machine;
    if (client === null || forward === null || kept === null || kept.key !== undefined) return;
    const { status, gatewayId, hello } = client.state.connection;
    const key = client.engineKey;
    if (status !== "connected" || key === null || gatewayId !== kept.engineId) return;
    if (machine.keyAsked === hello) return;
    machine.keyAsked = hello;
    if (!(await forward.shows(key)) || machine.client !== client || closed) return;
    // A session made there meanwhile came with a key of its own.
    if (machine.kept === null || machine.revoked || machine.kept.key !== undefined) return;
    machine.kept = { ...machine.kept, key };
    await keepEntry(machine, (each) => ({ ...each, key }));
  };
  /**
   * Ends there each device `machine`'s own took the place of: only one the engine it is let in to
   * now has in its list, and only once the file holds the new one, so the next launch never reads
   * one already ended. What isn't answered, or is refused, is asked again on the next connection.
   */
  const endReplaced = async (machine: Machine) => {
    const { client, kept } = machine;
    if (client === null || !kept?.toEnd || machine.revoked || closed) return;
    const { status, hello } = client.state.connection;
    if (status !== "connected" || !inFile.has(kept.device.id) || machine.endAsked === hello) return;
    machine.endAsked = hello;
    const there = (await client.read("devices.list", {})) as { id: string }[];
    for (const deviceId of kept.toEnd)
      if (there.some(({ id }) => id === deviceId)) await client.call("device.revoke", { deviceId });
    if (machine.kept?.device.id !== kept.device.id) return;
    const done = ({ toEnd: _, ...rest }: KeptMachine): KeptMachine => rest;
    machine.kept = done(machine.kept);
    await keepEntry(machine, done);
  };
  /** What each connection of a machine's settles, once it is let in. */
  const onceIn = (machine: Machine) => {
    void learnKey(machine).catch(() => {});
    void endReplaced(machine).catch(() => {});
  };
  /** Follows a machine's client, whichever is in use: its drops, its ended session, its phones. */
  const follow = (machine: Machine) => {
    machine.unfollow();
    const followed = machine.client;
    // The engine went and the forward stays up, so nothing else dials: its client is dialled again
    // through that forward, never over a new SSH connection. While the engine restarts on its own
    // update, on an even, short wait until its welcome or the restart's wait ends; after any other
    // drop, on the usual waits, each failed dial doubling the next. A drop of the forward itself
    // reconnects over SSH, as before, and Try now does at once. So does any drop where each dial is an
    // `ssh` of its own, and a forward nothing came in through (`silent`).
    let dial: ReturnType<typeof setTimeout> | undefined;
    let failed = 0;
    let was = followed?.state.connection.status;
    /** `on` is still the machine's client, waiting for its engine through the forward held. */
    const waiting = (on: EngineClient) =>
      on === machine.client &&
      !closed &&
      machine.forward !== null &&
      on.state.connection.status === "reconnecting";
    const dialAgain = (on: EngineClient) => {
      const { status } = on.state.connection;
      if (status === "connected") failed = 0;
      // The wait begins at the drop, as at a drop of the forward.
      if (status === "reconnecting" && was === "connected" && machine.forward !== null) {
        machine.waitSince = Date.now();
        machine.gaveUp = null;
        leaveEndedCheck(machine);
      }
      was = status;
      if (dial !== undefined || !waiting(on)) return;
      if (machine.forward?.dropped) return machine.forward.dropped();
      const forRestart = restarts(machine, on);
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
        if (restarts(machine, on) !== forRestart) {
          if (forRestart) failed = 0;
          return dialAgain(on);
        }
        on.retry();
      }, wait);
    };
    machine.update?.look();
    // Following again (a switch) clears the wait: the client's state now says whether one is due.
    if (followed) dialAgain(followed);
    // At once: it is let in already, and may have nothing more to say.
    onceIn(machine);
    const unsubscribe =
      followed?.store.subscribe(() => {
        if (followed !== machine.client) return;
        if (followed.state.connection.error?.code === DEVICE_SESSION_ENDED) endPairing(machine);
        for (const { id, codeId } of ownJoins(
          followed.state.joining,
          machine.phoneCodes,
          machine.phonesLetIn,
        )) {
          keepLatest(machine.phonesLetIn, codeId);
          followed
            .call("device.join.answer", { requestId: id, yes: true })
            .catch((error: unknown) => {
              // Lost with its connection: said again while that one still waits.
              if (!(error instanceof EngineRefusal)) machine.phonesLetIn.delete(codeId);
            });
        }
        // Only the client in use: the one it replaced may still say something after the swap.
        if (followed.state.discovery.botsRead) machine.carried = null;
        machine.update?.look();
        dialAgain(followed);
        onceIn(machine);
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
    const heeded = followed?.onSilent(() => machine.forward?.silent?.()) ?? (() => {});
    machine.redial = () => {
      if (followed) dialAgain(followed);
    };
    machine.unfollow = () => {
      clearTimeout(dial);
      machine.redial = () => {};
      unsubscribe();
      unpaired();
      heeded();
    };
    refresh();
  };

  /** Each window's session, moved on a switch. On a machine, Try now reconnects it at once. */
  type WindowView = {
    inner: BridgeSession;
    policy: BridgePolicy;
    recovery: StartRecovery;
    reading: string | null;
    /** The window is put away: the session it is given next is told too (#4760). */
    away: boolean;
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
      if (held.away) held.inner.away?.(true);
      // Only the task the window shows is its own; the rest stay previews, read by no one (#4268).
      for (const key of open) {
        const preview = key !== held.reading && { preview: true as const };
        void held.inner.apply({ type: "openSession", key, ...preview }).catch(() => {});
      }
    }
    if (machine === null) refresh();
    else follow(machine);
  };

  /**
   * The list as the store holds it, and its one write chain: each change is made to that list in
   * its turn, never to one read before it, and the list is the new one only once its write landed.
   * One the store couldn't keep now (`MachineStore.save`) is the list for this run all the same. It
   * answers whether the write was kept. A removal names the entry it takes out (`gone`) and answers
   * whether that is done: while the file holds it, only once a write is kept, and nothing changes
   * until then. One the file never held is gone once it is out of the list. It is empty until the
   * kept one is read (`atLaunch`), and no change is made before that.
   */
  // Bound: one entry per machine kept, as `machines`.
  let listed: KeptMachine[] = [];
  /**
   * Which of them the saved file holds, by its id and its device's, as the last write that was kept
   * left it. One added while secure storage was away isn't there until a later write is kept.
   */
  // Bound: two per machine in the list last written.
  let inFile: ReadonlySet<string> = new Set();
  const idsOf = (list: readonly KeptMachine[]) =>
    new Set(list.flatMap((each) => [idOf(each), each.device.id]));
  let writing: Promise<void> = Promise.resolve();
  const keep = (change: (list: readonly KeptMachine[]) => KeptMachine[], gone?: string) => {
    const done = writing.then(async () => {
      if (!atLaunch.here) await atLaunch.ready;
      const next = change(listed);
      const [first, ...others] = next;
      const needed = gone === undefined || inFile.has(gone);
      const kept = await kept$
        .save(first === undefined ? null : { ...first, ...(others.length === 0 ? {} : { others }) })
        .catch((error: unknown) => {
          if (needed) throw error;
          return false;
        });
      if (gone !== undefined && needed && !kept) return false;
      if (kept) inFile = idsOf(next);
      listed = next;
      if (kept) for (const machine of machines) void endReplaced(machine).catch(() => {});
      return kept || gone !== undefined;
    });
    writing = done.then(
      () => {},
      () => {},
    );
    return done;
  };
  /**
   * Changes the entry of `machine` in the list, while it is there: one taken out meanwhile stays
   * out, whatever was asked of it.
   */
  const keepEntry = (machine: Machine, change: (kept: KeptMachine) => KeptMachine) =>
    keep((list) => list.map((each) => (idOf(each) === machine.id ? change(each) : each)));
  /** Takes the entry of `machine` out of the list: whether that is done, never throwing. */
  const keepWithout = (machine: Machine) =>
    keep((list) => list.filter((each) => idOf(each) !== machine.id), machine.id).catch(() => false);
  /** Once every write asked so far has landed or failed, those asked meanwhile too. */
  const written = async () => {
    let tail: Promise<void>;
    do {
      tail = writing;
      await tail;
    } while (tail !== writing);
  };
  /** Its engine's update over SSH isn't followed any more; one under way goes on there. */
  const leaveUpdate = (machine: Machine) => {
    machine.update?.stop();
    machine.update = null;
  };
  /** Takes `machine` off the list here: nothing it was doing keeps it again. */
  const drop = (machine: Machine) => {
    const at = machines.indexOf(machine);
    if (at !== -1) machines.splice(at, 1);
    machine.kept = null;
    machine.dropped = true;
    leaveUpdate(machine);
    machine.unfollow();
  };
  /** The connection there went: a check that ended before says nothing of why. */
  const leaveEndedCheck = (machine: Machine) => {
    if (machine.check?.link === null) machine.check = null;
  };
  /** This device's session there is over. `replaced`: another engine answers there now. */
  const endPairing = (machine: Machine, replaced = false) => {
    const { kept } = machine;
    if (!kept || machine.revoked) return;
    machine.revoked = true;
    machine.carried = null;
    leaveEndedCheck(machine);
    leaveUpdate(machine);
    stopRetry(machine);
    const ended = (each: KeptMachine) => ({
      ...each,
      device: { id: each.device.id, token: "" },
      ...(replaced ? { replaced } : {}),
    });
    machine.kept = ended(kept);
    void keepEntry(machine, ended).catch(() => {});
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
   * A run's start, with the yes it came with: keeps the key it was for, the bytes held here and
   * never the window's. Null to go on, else why it couldn't. A yes to any other key keeps nothing.
   */
  const trusted = async (
    name: string,
    held: typeof newKey,
    trust: string | undefined,
    signal: AbortSignal,
  ): Promise<MachineResult | null> => {
    if (trust === undefined || held?.name !== name || held.key.fingerprint !== trust) return null;
    const kept = await keepKey(transport, name, held.key, { signal });
    if (kept === "kept") return null;
    return kept === "other" ? OTHER_KEY : KEY_UNSAVED;
  };
  /** For a run a window pressed: reads a new computer's key, to ask about it. */
  const asksFor = (name: string, by: string | undefined) =>
    by === undefined ? {} : { onNewKey: (key: NewKey) => void (newKey = { name, key }) };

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

  // By the engine's id, never the address: a forward's is loopback wherever it leads, and `ssh` to
  // this computer's own name leads back here.
  const here = async (engineId: string) => options.runsHere?.(engineId);
  /**
   * What became of a message, by the engine `client` is connected to: it closes the message's id, so
   * one it doesn't have can't come any more, also not from a session that still holds there. Null
   * where it can't say: then the message may still have come.
   */
  const closedBy =
    (client: EngineClient): Took =>
    async (taskId, id) => {
      const made = await client.settleSend(taskId, id);
      return typeof made === "string" || made;
    };
  /** The same as `asks` finds it, or null when that takes too long for a link just used. */
  const inTime =
    (asks: Took): Took =>
    (...asked) => {
      const late = Promise.withResolvers<null>();
      const timer = setTimeout(() => late.resolve(null), CAME_WAIT_MS);
      return Promise.race([asks(...asked), late.promise]).finally(() => clearTimeout(timer));
    };
  /** How each machine's client dials: a later connection may bring the same client a new way. */
  const dials = new WeakMap<EngineClient, (url: string) => EngineSocket>();
  /** How each asks whether its engine still answers: over an SSH connection of its own. */
  const asks = new WeakMap<EngineClient, (url: string) => EngineSocket>();
  /** Its silence is noticed, as with the computers joined with a code (`onSilent` in `follow`). */
  const watched = (client: () => EngineClient) => ({
    liveness: true,
    beside: (url: string) => (asks.get(client()) ?? dials.get(client())!)(url),
    ...(options.clock && { clock: options.clock }),
  });
  /** Without `dial` it is only the machine's until its first connection, which brings its own. */
  const deviceClient = (device: PairedDevice, dial = (url: string) => open("", url)) => {
    const client: EngineClient = createEngineClient({
      device,
      open: (url) => dials.get(client)!(url),
      ...watched(() => client),
      here,
      reconnect: false,
      fileLimits: ENGINE_SEND_LIMITS,
      shownComputer: (name) => shownComputer(name),
      showsFiles: true,
      showsMailFiles: true,
      showsT3Code: true,
      showsDrafts: true,
      showsNeedsPlan: true,
      showsWidgets: true,
      readsProgress: true,
      showsLimit: true,
      showsServiceWaits: true,
      showsWorkspaces: true,
      readsBack: true,
      readsRoutineFiles: true,
    });
    dials.set(client, dial);
    return client;
  };

  /**
   * Dials `url`, or `again` for the engine `next` lost: let in by `engineId`, refused as a session
   * that engine ended, or anything else. Once that engine says it waits for a yes, it goes on until
   * the wait ends there, or `signal` or a Cancel ends it here, and says how it ended. `openMs`: how
   * long it has to open where it signs in first, before its own time starts; a check that Tailscale
   * holds it for (`watching`) has its own wait, until `by` at most.
   */
  const joined = (
    next: EngineClient,
    url: string,
    engineId: string,
    signal: AbortSignal,
    watching: Watching,
    openMs = joinWaitMs,
    by = Infinity,
    again = false,
  ) =>
    new Promise<"in" | "ended" | "mismatch" | "failed" | keyof typeof NOT_LET_IN>((resolve) => {
      const end = (outcome: "in" | "ended" | "mismatch" | "failed" | keyof typeof NOT_LET_IN) => {
        clearTimeout(timer);
        watching.held = () => {};
        signal.removeEventListener("abort", aborted);
        stop();
        if (waited) computers.setup.waits(null);
        resolve(outcome);
      };
      let waited = false;
      const aborted = () => end(waited ? "cancelled" : "failed");
      const stop = next.store.subscribe(() => {
        const { status, error, gatewayId } = next.state.connection;
        if (!waited && waitsForYes(next)) {
          waited = true;
          clearTimeout(timer);
          timer = setTimeout(() => end("expired"), YES_WAIT_MS);
          // A forward ends at that computer's own loopback.
          const join = { ...next.state.connection.join!, way: "here" } as const;
          computers.setup.waits({ join, cancel: aborted });
        }
        if (status === "connected") end(gatewayId === engineId ? "in" : "failed");
        else if (status === "error")
          end(
            waited || next.state.connection.join !== undefined
              ? (next.state.connection.join?.ended ?? "closed")
              : error?.code === DEVICE_SESSION_ENDED
                ? "ended"
                : error?.code === "PROTOCOL_MISMATCH"
                  ? "mismatch"
                  : "failed",
          );
        else if (status === "reconnecting") end("failed");
      });
      let timer = setTimeout(aborted, openMs);
      watching.held = (asks) => {
        if (waited) return;
        clearTimeout(timer);
        timer = setTimeout(aborted, asks ? Math.min(CHECK_WAIT_MS, by - Date.now()) : joinWaitMs);
      };
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) return aborted();
      // The same address keeps its stamps; another port of the same engine keeps what waits.
      if (again && next.state.connection.gatewayUrl === url) next.retry();
      else void next.connect({ url, ...(again && { engineId }) }).catch(aborted);
    });

  /** Settles once a quit has waited `quitWaitMs`: nothing there is waited on any longer. */
  const quitWaited = Promise.withResolvers<void>();
  const quitLimit = new AbortController();
  void quitWaited.promise.then(() => quitLimit.abort());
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
          .catch(
            (error) => (taken = error instanceof EngineRefusal && error.reason === NO_SUCH_DEVICE),
          ),
        new Promise((done) => (timer = setTimeout(done, revokeWaitMs))),
        quitWaited.promise,
      ]);
      clearTimeout(timer);
    }
    was.stop();
    await held?.close();
    return taken;
  };

  // Bound: the engines on which a cancelled pairing is still ending.
  const endings = new Map<string, Promise<void>>();
  /**
   * Lets go, once, of the session `pairing` made there, or is still making: its code may be used
   * already, so its answer is waited for, within the revoke's wait. One that waits for a yes there
   * is left by closing its socket. A new connection there waits for the outcome before retrying.
   */
  const endMade = (
    slot: RemovalSlot,
    pairing: EngineClient,
    device: () => PairedDevice | null,
    held: Held,
    engineId: string,
    key: string | undefined,
    dial: (key: string) => EngineSocket,
    socket: EngineSocket | null = null,
  ) => {
    const heard = new Promise<void>((resolve) => {
      const end = () => {
        clearTimeout(timer);
        quitLimit.signal.removeEventListener("abort", end);
        stop();
        resolve();
      };
      const check = () => {
        if (pairing.state.connection.status !== "connecting" || waitsForYes(pairing)) end();
      };
      const timer = setTimeout(end, revokeWaitMs);
      const stop = pairing.store.subscribe(check);
      quitLimit.signal.addEventListener("abort", end);
      if (quitLimit.signal.aborted) end();
      else check();
    });
    // A late yes can arrive long before the socket acknowledges the close. Seal it while
    // the quit still has time, even if the socket takes the rest of that wait.
    const remember = () => {
      const made = device();
      if (!made || !key) return;
      const entry = { engineId, key, deviceId: made.id, token: made.token };
      slot.remember(entry);
      return entry;
    };
    let entry = remember();
    const stopSaving = pairing.store.subscribe(() => {
      entry ??= remember();
    });
    const over = heard
      .then(async () => {
        const waiting = waitsForYes(pairing);
        if (waiting) {
          // An older engine without a key: keep the immediate try, never save an unpinned sign-in.
          if (!key) {
            await Promise.race([
              leaveWait(pairing, socket, device, revokeWaitMs),
              quitWaited.promise,
            ]);
            return;
          }
          await Promise.race([closeWait(pairing, socket, revokeWaitMs), quitWaited.promise]);
          pairing.stop();
        }
        if (!entry) {
          if (!waiting) await letGo(pairing, device()?.id ?? "", null);
          return;
        }
        const removed = waiting
          ? await revokeCancelled(entry, dial, revokeWaitMs, quitLimit.signal).catch(() => false)
          : await letGo(pairing, entry.deviceId, null);
        if (removed) cancelled.forget(entry);
      })
      .finally(() => {
        stopSaving();
        slot.release();
        return held.close();
      });
    endings.set(engineId, over);
    const done = () => {
      if (endings.get(engineId) === over) endings.delete(engineId);
    };
    void over.then(done, done);
  };

  /**
   * Tailscale SSH's check for one try's SSH calls on `machine`: each page it asks at is shown under
   * `key`, and null, a call that asked came back whole, clears it. `end` closes the try: a page
   * still unanswered is said as ended, until the machine's next try. `held` hears when a check
   * holds one of its calls, and when it doesn't any more. `adds`: it is an Add's try.
   */
  const watch = (machine: Machine, key: number, signal: AbortSignal, adds = false): Watching => {
    if (machine.check !== null) {
      machine.check = null;
      refresh();
    }
    // A link `ssh` prints after this try settled is never this try's.
    let trying = true;
    const watching: Watching = {
      trying: () => trying,
      held: () => {},
      onCheck: (page) => {
        if (!trying || signal.aborted || (page === null && machine.check === null)) return;
        machine.check = page === null ? null : { key, link: page, adds };
        machine.checkOpen = page !== null;
        refresh();
        watching.held(page !== null);
      },
      end: () => {
        if (!trying) return;
        trying = false;
        if (machine.check === null || machine.check.key !== key) return;
        const onPrompt = !signal.aborted && checked() === machine;
        machine.check = signal.aborted ? null : { key, link: null, adds };
        // A reconnect by itself belongs on the prompt only while that computer is in use.
        if (onPrompt) lastEnded = machine === settingUp ? machine.check : null;
        // Why an earlier Connect again failed is older than what stopped this Add.
        if (adds && !signal.aborted) machine.failed = null;
        refresh();
      },
    };
    return watching;
  };

  /**
   * Dials the engine a connect leads to: through its forward's socket, or over a stream of its own
   * each time. With `key`, it opens only at an engine that shows it (`keyedSocket`). A stream's dial
   * signs in first, in the forward's own time, and `watching` hears of the check that holds it. Once
   * that try is over nobody would see one, and it has no time for it.
   */
  const wayIn = ({ socketPath, dial }: ForwardRoute, watching: Watching) => {
    const plain =
      socketPath !== null
        ? (address: string) => open(socketPath, address)
        : (address: string) => {
            const limitMs = FORWARD_TIMEOUT_MS + (watching.trying() ? CHECK_WAIT_MS : 0);
            return throughStream(dial, address, limitMs, () => {
              watching.onCheck(null);
              watching.held(false);
            });
          };
    return (address: string, key?: string, found?: (what: KeyFound | null) => void) => {
      if (key === undefined) return plain(address);
      const carrier = plain(keyUrl(address));
      const timed = socketPath === null;
      const received = () => carrier.received?.() ?? 0;
      return Object.assign(keyedSocket(carrier, key, found, timed), { received, timed });
    };
  };

  /** The engine last let in to there, by its id. */
  const engineOf = (machine: Machine): string | null =>
    machine.client?.state.connection.gatewayId ?? sidebars.get(machine.id)?.engineId ?? null;

  /**
   * Connects to the machine's engine over SSH, holds the forward, and lets a client in through it:
   * with this device's session there, else (or when that engine ended it, when adding or connecting
   * again by a press) with the code made for this connection, redeemed at once and then dropped. Over
   * streams, whose dials may wait for a check, that code is made only once it is needed: for such a
   * press, or for the key it comes with where none is kept, as a removal may find.
   * With `given`, its code takes that one's place, and each dial of that client first has the engine
   * show its key on the same connection (`Held.dial`).
   * The engine there first shows its key, before a code or a sign-in: the one kept, or, on a press,
   * the one just said over SSH, which is then kept. One that doesn't is told nothing. The sign-in is
   * for the engine that shows the key kept: with any other, a press pairs anew by the code.
   * Reconnecting by itself and removing never pair. The machine's client and forward are swapped
   * only once it is in; a machine first added is kept then, beside the others. Null when it is in;
   * else why not, in the package's words.
   */
  const connectOver = async (
    machine: Machine,
    signal: AbortSignal,
    why: "add" | "again" | "auto" | "remove",
    // The prompt opens by itself once a key: tries by themselves share their wait's, a press (Add,
    // Connect again) has its own.
    key = why === "auto" ? machine.waitSince : Date.now(),
    given?: GivenLink,
    expectedEngineId?: string,
  ): Promise<MachineResult | null> => {
    if (closed) throw new Error("Closed.");
    // A pasted link's try only connects by that link.
    const watching = watch(machine, key, signal, why === "add" && given === undefined);
    const attempt: PairingAttempt = {};
    try {
      return await connectWatched(machine, signal, why, watching, attempt, given, expectedEngineId);
    } finally {
      try {
        watching.end();
      } finally {
        if (attempt.pending) {
          attempt.pending.slot.release();
          await attempt.pending.held.close();
        }
      }
    }
  };
  const connectWatched = async (
    machine: Machine,
    signal: AbortSignal,
    why: "add" | "again" | "auto" | "remove",
    watching: Watching,
    attempt: PairingAttempt,
    given?: GivenLink,
    expectedEngineId?: string,
  ): Promise<MachineResult | null> => {
    const { name } = machine;
    const made = await connect(transport, name, {
      signal,
      onCheck: watching.onCheck,
      ...(why === "remove" && { removing: machine.kept?.engineId ?? engineOf(machine) }),
      ...((given || (why === "remove" && machine.kept?.key !== undefined)) && { code: false }),
      ...(expectedEngineId !== undefined && { expectedEngineId }),
    });
    if (made.state !== "connected") return made;
    // Nothing kept refers to `made`, which holds the code: only these.
    const { engineId, ended, pair } = made;
    const way = wayIn(made, watching);
    const url = loopbackEngineUrl(made.enginePort);
    const openMs = pair === undefined ? joinWaitMs : FORWARD_TIMEOUT_MS;
    /** The end of each forward made only to ask by (`asks`). */
    let asked = Promise.resolve();
    const held: Held = {
      close: async () => void (await Promise.all([made.close(), asked])),
      dial: (link) =>
        // A URL leaves out the port its scheme has anyway.
        Number(new URL(link.url).port || 80) === made.enginePort ? way(url, link.key!) : null,
      shows: (key) => showsKey(way(url, key)),
    };
    const removeDial = (key: string) => way(url, key);
    // A previous ending or secure storage may still be waiting when this try is cancelled.
    const stopped = Promise.withResolvers<void>();
    const stop = () => stopped.resolve();
    signal.addEventListener("abort", stop, { once: true });
    try {
      if (!signal.aborted) await Promise.race([endings.get(engineId), stopped.promise]);
      if (!signal.aborted)
        await Promise.race([
          cancelled.retry(engineId, removeDial, revokeWaitMs, signal),
          stopped.promise,
        ]);
    } finally {
      signal.removeEventListener("abort", stop);
    }
    if (signal.aborted || closed) {
      await held.close();
      return CONNECT_FAILED;
    }
    const pairsOnPress = why === "add" || why === "again";
    const known = machine.kept?.key;
    let itsKey: string | undefined;
    /** Another engine than the one the sign-in kept is for, by its key. */
    let another = false;
    /** The key said over SSH, with the code. */
    const says = (said: string | undefined) => {
      itsKey = given?.link.key ?? (pairsOnPress ? (said ?? known) : (known ?? said));
      another = known !== undefined && itsKey !== known;
    };
    says(why === "auto" ? undefined : made.key);
    let code = made.code ?? "";
    /** When the code isn't sent any more, by this computer's clock: the two may differ. */
    let sendBy = Infinity;
    /** Over streams, has the code made, for itself or the key with it; else why there is none. */
    const madeCode = async (): Promise<ConnectFailed | null> => {
      if (pair === undefined || given || (code !== "" && Date.now() < sendBy)) return null;
      const its = await pair().catch(async (error: unknown) => {
        await held.close();
        throw error;
      });
      if (its.state !== "made") {
        await held.close();
        return its;
      }
      code = its.code;
      sendBy = Date.now() + ENGINE_CODE_MS - CODE_MARGIN_MS;
      says(its.key);
      return null;
    };
    let found = null as KeyFound | null;
    let dialled: EngineSocket | null = null;
    const dial = (address: string) => {
      found = null;
      dialled = way(address, itsKey ?? machine.kept?.key, (what) => {
        found = what;
        // Said of the latest dial alone, behind the forward the machine holds.
        if (machine.forward !== held) return;
        if (what !== null) machine.gaveUp = { why: "key", found: what };
        else if (machine.gaveUp?.why === "key") machine.gaveUp = null;
      });
      return dialled;
    };
    const refused = (): MachineResult => (found === null ? CONNECT_FAILED : keyResult(found));
    const signedIn = () =>
      !given && !another && machine.kept !== null && !machine.revoked ? machine.kept.device : null;
    // As over a socket, the code's answer also says the key of an engine whose key isn't kept yet.
    if ((pairsOnPress && signedIn() === null) || (why !== "auto" && known === undefined)) {
      const failed = await madeCode();
      if (failed !== null) return failed;
    }
    let device = signedIn();
    let next: EngineClient | null = null;
    let pairs = device === null && pairsOnPress;
    const own = machine.client;
    let ownWay = own && dials.get(own);
    /**
     * This try is over: the machine's own client waits on, for the next one. A dial still opening
     * would have it sign in and send what waits, so that one ends here.
     */
    const leave = (client: EngineClient) => {
      if (client !== own) return client.stop();
      dials.set(client, ownWay!);
      dialled?.close();
    };
    if (device !== null) {
      const { status, gatewayId } = own?.state.connection ?? {};
      // Its own client, where that waits for this very engine: it keeps what a drop left without an
      // answer and sends it once more, under the same id. With another client that would be lost.
      const again = why !== "remove" && status === "reconnecting" && gatewayId === engineId;
      next = again ? own! : deviceClient(device, dial);
      dials.set(next, dial);
      const outcome = await joined(next, url, engineId, signal, watching, openMs, Infinity, again);
      if (outcome !== "in") {
        if (outcome === "mismatch") machine.mismatch = next.state.connection.error;
        leave(next);
        next = null;
        if (outcome === "ended") {
          // This engine's id was read over SSH: another than the one last let in to there.
          const had = engineOf(machine);
          endPairing(machine, had !== null && had !== engineId);
        }
        pairs = outcome === "ended" && pairsOnPress;
        // An engine that showed another key may be a new one: over a socket that was told above.
        if (pairs || (found !== null && pairsOnPress)) {
          const failed = await madeCode();
          if (failed !== null) return failed;
          pairs ||= another;
        }
      }
    }
    if (pairs) {
      // The existing sign-in and this engine's pending removals have had their turn. Only
      // sending a new code needs room for a device whose yes might cross Cancel.
      if (cancelled.full && !signal.aborted) {
        signal.addEventListener("abort", stop, { once: true });
        const timer = setTimeout(stop, revokeWaitMs);
        try {
          await Promise.race([cancelled.flush(), stopped.promise]);
        } finally {
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
        }
      }
      if (signal.aborted || closed) {
        await held.close();
        return CONNECT_FAILED;
      }
      const room = cancelled.reserve(shownName(machine), "ssh");
      if ("waiting" in room) {
        await held.close();
        const full = { state: "removals-full", waiting: room.waiting };
        return full;
      }
      attempt.pending = { slot: room, held };
      let keyed = given && held.dial(given.link);
      if (keyed === null) return CONNECT_FAILED;
      let paired: PairedDevice | null = null;
      let socket: EngineSocket | null = null;
      /** Whether the code went out on the connection it has now. */
      let sent = false;
      /** This try is over: no other connection is made for the code. */
      let over = false;
      const pairing: EngineClient = createEngineClient({
        pair: { code: given?.link.code ?? code, name: deviceName },
        onPaired: (session) => (paired = session),
        open: (address) => {
          const later = dials.get(pairing);
          if (later) return later(address);
          // The first dial is the one made above. A connection that ended is never used again.
          const opened = given ? (keyed ?? held.dial(given.link)!) : dial(address);
          socket = opened;
          keyed = undefined;
          // Once paired it signs in instead, which ends the session a yes made meanwhile.
          if (over && paired === null) opened.close();
          const send = opened.send.bind(opened);
          sent = false;
          opened.send = (data) => {
            // Its first words are the code, on each connection: an engine from before the wait is
            // told them twice. Once paired they sign in, which has no such end.
            if (!sent && paired === null && Date.now() >= sendBy) return opened.close();
            sent = true;
            if (given) given.sent = true;
            send(data);
          };
          return opened;
        },
        ...watched(() => pairing),
        here,
        waits: true,
        reconnect: false,
        fileLimits: ENGINE_SEND_LIMITS,
        showsFiles: true,
        showsMailFiles: true,
        showsT3Code: true,
        showsDrafts: true,
        showsNeedsPlan: true,
        showsWidgets: true,
        readsProgress: true,
        showsLimit: true,
        showsServiceWaits: true,
        showsWorkspaces: true,
        readsBack: true,
        readsRoutineFiles: true,
      });
      const outcome = await joined(pairing, url, engineId, signal, watching, openMs, sendBy);
      if (outcome === "in" && paired !== null) {
        dials.set(pairing, dial);
        next = pairing;
        device = paired;
      } else if (outcome === "failed" || outcome in NOT_LET_IN) {
        over = true;
        // Still on its way there, as after a Cancel while `ssh` signs in: the code never goes.
        if (!sent) pairing.pause();
        endMade(room, pairing, () => paired, held, engineId, itsKey, removeDial, socket);
        delete attempt.pending;
        refresh();
        return outcome in NOT_LET_IN ? NOT_LET_IN[outcome as keyof typeof NOT_LET_IN] : refused();
      } else {
        if (outcome === "mismatch") machine.mismatch = pairing.state.connection.error;
        pairing.stop();
      }
    }
    watching.end();
    if (next === null || device === null || signal.aborted || closed || machine.dropped) {
      if (attempt.pending && next !== null) {
        endMade(attempt.pending.slot, next, () => device, held, engineId, itsKey, removeDial);
        delete attempt.pending;
      } else if (!attempt.pending) {
        if (next !== null) leave(next);
        await held.close();
      }
      // A session that engine ended is said at once.
      refresh();
      return refused();
    }
    // A forward that drops by itself is closed, and the machine reconnects by itself, in a wait of
    // its own. The app's own close takes it out of `forward` first.
    const dropped = () => {
      if (machine.forward !== held) return;
      machine.forward = null;
      leaveEndedCheck(machine);
      void held.close();
      machine.waitSince = Date.now();
      machine.gaveUp = null;
      reconnect(machine);
    };
    held.silent = dropped;
    if (pair !== undefined) held.dropped = dropped;
    asks.set(next, (address) => {
      // Over streams each dial is an SSH connection of its own already.
      if (made.socketPath === null) return way(address, itsKey ?? machine.kept?.key);
      // With no `onCheck`: a check of Tailscale's is only ever asked for by a reconnect.
      const its = overOwnForward(
        (stop) =>
          transport.forward(name, made.enginePort, {
            timeoutMs: FORWARD_TIMEOUT_MS,
            signal: stop,
          }),
        (forward) => wayIn(forward, watching)(address, itsKey ?? machine.kept?.key),
      );
      asked = Promise.all([asked, its.ended]).then(() => {});
      return its.socket;
    });
    // The new connection would hold it, and through it every way before that one.
    ownWay = undefined;
    const before = { client: machine.client, forward: machine.forward, kept: machine.kept };
    const id = machine.id || pairingId({ kind: "machine", device: device.id });
    // A new machine, or a new session there: one write, of its own entry only, and only once it
    // landed is it so here. One that fails lets go of the session just made there, and changes
    // nothing else.
    const fresh = before.kept === null;
    const toEnd = [...(before.kept?.toEnd ?? [])];
    if (before.kept !== null && !machine.revoked && before.kept.device.id !== device.id)
      toEnd.push(before.kept.device.id);
    const its = {
      ...(itsKey === undefined ? {} : { key: itsKey }),
      ...(toEnd.length === 0 ? {} : { toEnd }),
    };
    const changed =
      fresh || before.kept!.device.id !== device.id || before.kept!.device.token !== device.token;
    if (changed) {
      const written = await (
        fresh
          ? keep((list) => [...list, { name, device, current: false, id, engineId, ...its }])
          : keepEntry(machine, (each) => ({
              ...settledEntry(each),
              ...{ device, engineId, replaced: false, ...its },
            }))
      ).then(
        () => true,
        () => false,
      );
      if (!written) {
        if (before.kept?.device.id === device.id) {
          next.stop();
          if (!attempt.pending) await held.close();
        } else if (attempt.pending) {
          // A quit can take the rest of the revoke's wait. Start saving before asking,
          // and take the removal out as soon as it is confirmed, even if close fails.
          const entry = itsKey && {
            engineId,
            key: itsKey,
            deviceId: device.id,
            token: device.token,
          };
          if (entry) attempt.pending.slot.remember(entry);
          if ((await letGo(next, device.id, null)) && entry) cancelled.forget(entry);
        } else await letGo(next, device.id, held);
        refresh();
        return CONNECT_FAILED;
      }
      machine.id = id;
      // In use as it is now, since a switch may have come while that was written. An add changes
      // nothing of which computer is, until it switches after.
      machine.kept = {
        name,
        ...(machine.kept?.called === undefined ? {} : { called: machine.kept.called }),
        device,
        current: machine.kept?.current === true,
        id,
        engineId,
        ...its,
      };
      if (!machines.includes(machine)) machines.push(machine);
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
    machine.gaveUp = null;
    machine.checkOpen = false;
    machine.keyAsked = 0;
    machine.endAsked = 0;
    // The engine this computer had, by its id and the key kept for it, says whether a message still
    // without an answer came (#5762). Any other, or one whose key wasn't known, isn't asked. A
    // session it ended takes nothing more, so there what it holds now is enough.
    const itsEngine = before.client?.state.connection.gatewayId ?? before.kept?.engineId;
    if (known !== undefined && !another && itsEngine === engineId) {
      const asks = machine.revoked ? next.holds : closedBy(next);
      before.client?.replacedBy(given ? inTime(asks) : asks);
    }
    machine.client = next;
    machine.forward = held;
    attempt.pending?.slot.release();
    delete attempt.pending;
    // Listened to only now it is the machine's: one that dropped while that was written is said here.
    void ended.then(dropped, dropped);
    machine.revoked = false;
    machine.removal = null;
    machine.uninstalled = null;
    machine.unfinished = false;
    machine.unsure = false;
    machine.failed = null;
    if (before.client !== next) before.client?.stop();
    void before.forward?.close();
    // The same session there, as it was: the list written again as the store holds it, after.
    const settled = (each: KeptMachine) => ({ ...settledEntry(each), engineId, ...its });
    if (!changed) machine.kept = settled(machine.kept!);
    const writing = changed ? Promise.resolve() : keepEntry(machine, settled);
    // How the earlier engine's update ended says nothing of this one, on the same version or not.
    // With no key kept for that one, its id tells them apart.
    const had = before.client?.state.connection.gatewayId ?? before.kept?.engineId ?? engineId;
    if (another || (known === undefined && had !== engineId)) leaveUpdate(machine);
    if (another && !fresh) newEngine = { id: `engine-${++newEngines}`, homeId: id };
    // The same machine's engine again, the one its last client or its kept view had (read now: the
    // view may have been read meanwhile).
    if (machine.kept?.current === true && before.client !== next) {
      switched(
        (another || before.kept?.device.id === device.id) &&
          (before.client?.state.connection.gatewayId ?? saved?.view.engineId ?? null) === engineId,
        machine,
      );
    } else follow(machine);
    await writing;
    return null;
  };
  /** An SSH name can lead to a new installation even while an old connection is open. */
  const checkInstallation = async (
    there: Extract<ConnectResult, { state: "connected" }>,
    watching: Watching,
    engineId: string | null,
    // A lost renewal answer needs the key now said over SSH, never the one from before.
    key?: string | null,
  ): Promise<"same" | "other" | "no-answer" | "missing"> => {
    try {
      if (there.engineId !== engineId) return "other";
      if (key === undefined) return "same";
      if (key === null) {
        const read = there.pair ? await there.pair() : there;
        if (read.state === "connect-failed") return "no-answer";
        if (read.key === undefined) return "missing";
        key = read.key;
      }
      const url = loopbackEngineUrl(there.enginePort);
      let found: KeyFound | null = null;
      const shown = await showsKey(wayIn(there, watching)(url, key, (what) => (found = what)));
      return found !== null ? "other" : shown ? "same" : "no-answer";
    } finally {
      await there.close();
    }
  };

  /**
   * Runs the update of `machine`'s engine over SSH, once the engine that answers there is the one
   * this app knows: `engineId`, which also shows the key kept for it. `stops`: the person was told
   * whom it stops; without it, nothing is run once a bot is at work. `down`: neither version ran
   * there after the last one, so it is run with no engine there, and not when one is back.
   */
  const updateCommand = async (
    machine: Machine,
    known: { engineId: string; from: string; stops: boolean; down: boolean },
    signal: AbortSignal,
    begins: () => void,
  ): Promise<CommandEnd> => {
    const failed = (reason: string, ssh: EngineUpdateSsh = "ran", said: object = {}) => ({
      state: { ...updateFailure({ ...said, reason }), asked: true as const, ssh },
    });
    const { name, kept, client } = machine;
    const hello = client?.state.connection.hello;
    const { engineId, from, stops, down } = known;
    const watching = watch(machine, Date.now(), signal);
    const { onCheck } = watching;
    /** Nothing was run there: whether signing in is what failed. */
    const notRun = async () => {
      const reached = await reach(transport, name, { signal, onCheck });
      const refused =
        ["sign-in-failed", "host-unknown", "key-not-kept"].includes(reached.state) ||
        (reached.state === "ssh-failed" && reached.hostKey === true);
      return failed("not-connected", refused ? "sign-in" : "no-answer");
    };
    const run = async (): Promise<CommandEnd> => {
      begins();
      const ran = await update(transport, name, { now: stops, signal, onCheck });
      switch (ran.state) {
        case "updated":
          return { updated: ran.to };
        case "current":
          // The newest one is there, and doesn't run.
          if (down && runningOn(machine) === null) return "down";
          return { state: { phase: "current", current: ran.version, asked: true } };
        case "no-answer":
          return "cut";
        case "not-reached":
          return await notRun();
        case "refused":
          if (ran.reason === "rolled-back")
            return { state: { phase: "rolled-back", version: from, ssh: "ran" } };
          // With the engine still here, an earlier update isn't finished; else neither version is up.
          if (ran.reason === "not-running" && runningOn(machine) === null) return "down";
          return failed(ran.reason, "ran", ran);
        default:
          return failed(ran.state);
      }
    };
    try {
      const there = await connect(transport, name, { signal, onCheck, code: false });
      if (there.state === "connect-failed") return await notRun();
      if (down && there.state === "not-running") return await run();
      if (there.state !== "connected") return failed("not-connected", "no-answer");
      const match = await checkInstallation(there, watching, engineId, kept?.key);
      if (match !== "same")
        return failed("not-connected", match === "other" ? "other" : "no-answer");
      const running = runningOn(machine);
      if (!stops && !down && running === null) return failed("not-connected", "no-answer");
      // It is back or was updated meanwhile, or a bot started since the person was asked.
      if (down || (running !== null && running !== from)) return "not-run";
      // Who is at work is known only of the connection the person was asked on, once its list is
      // read.
      const read =
        client !== null &&
        machine.client === client &&
        client.state.connection.hello === hello &&
        chatsReadNow(client.state);
      if (!stops && (!read || botsAtWork(client.state))) return "not-run";
      return await run();
    } finally {
      watching.end();
    }
  };
  /**
   * A look nobody pressed for: a sign-in it is asked for is shown to nobody, and ends it. It waits
   * for the app's own try, whose sign-in the person may be answering.
   */
  const stoppedThere = async (machine: Machine, signal: AbortSignal): Promise<boolean | "asks"> => {
    while (machine.busy) await machine.running;
    const asked = new AbortController();
    const none = await saysStopped(transport, machine.name, {
      signal: AbortSignal.any([signal, asked.signal]),
      onCheck: (page) => void (page !== null && asked.abort()),
    }).catch(() => false);
    return asked.signal.aborted ? "asks" : none;
  };
  /** The version of the machine's engine while this app is connected to it. */
  const runningOn = ({ client, revoked }: Machine): string | null =>
    !revoked && client?.state.connection.status === "connected"
      ? (client.state.connection.serverVersion ?? null)
      : null;

  /** Another machine became current: this one is kept as not in use, its client left as it is. */
  const unsetCurrent = (machine: Machine) => {
    if (machine.kept?.current) machine.kept = { ...machine.kept, current: false };
  };

  /** Its engine restarts on its update, as the app that started it says, or the engine's client. */
  function restarts(machine: Machine, on = machine.client) {
    return (machine.update?.state ?? on?.state.engineUpdate)?.phase === "restarting";
  }

  /**
   * Reconnects a machine by itself, with this device's session only, waiting longer after each
   * failed try (`now`: at once, as Try now; nothing more while a try is under way). Never once that
   * engine ended the session or after a quit. It gives up on a try that failed `giveUpMs` or more
   * into the wait, but not while its engine restarts on its update, which has its own end. Then it
   * still tries every `quietRetryMs` (`quiet`), the card staying until one gets in. It gives up for
   * good, at once, when `ssh` says why it can't get in and trying again can't change that, or after
   * Tailscale's check held a try unanswered. Try now starts a new wait.
   */
  function reconnect(machine: Machine, now = false, quiet = false) {
    if (now) machine.update?.pressed();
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
      ) {
        machine.pressed = false;
        return refresh();
      }
      const { name } = machine;
      const tried = fenced(machine, async (signal) => {
        const failed = await connectOver(machine, signal, "auto");
        const key = failed && lasting(failed);
        if (key?.why === "key") return key;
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
        const reached = await reach(transport, name, { signal });
        return lasting(reached) ?? (reached.state === "reached" ? failed : reached);
      });
      if (tried === null) {
        machine.pressed = false;
        return refresh();
      }
      machine.dialing = true;
      // A try that failed, or threw, is counted and tried again; one stopped meanwhile (a switch,
      // a removal, a quit) is neither.
      const settle = (failed: MachineResult | WaitGaveUp | null | undefined) => {
        machine.dialing = false;
        machine.tried = failed === undefined ? CONNECT_FAILED : failed;
        if (machine.pressed) {
          machine.pressed = false;
          refresh();
        }
        if (failed === null) {
          machine.attempt = 0;
          machine.gaveUp = null;
          // Its client may have gone again while the try finished (a slow save): dialled again
          // through the forward it holds, at its pace.
          machine.redial();
        } else if (stops === machine.retryStops) {
          machine.attempt += 1;
          if (failed !== undefined && "why" in failed) machine.gaveUp = failed;
          else if (
            machine.gaveUp !== null ||
            (Date.now() - machine.waitSince >= giveUpMs && !restarts(machine))
          )
            machine.gaveUp = { why: "unreachable" };
          if (machine.gaveUp === null) reconnect(machine);
          // Only a machine that didn't answer, or didn't show its key, may do so later; never a try a
          // check would hold.
          else if (
            (machine.gaveUp.why === "unreachable" || machine.gaveUp.why === "key") &&
            machine.check === null
          )
            reconnect(machine, false, true);
          else {
            // Its engine may still be waited for through the forward it holds, and a dial that fell
            // due during the try set no other.
            machine.redial();
            refresh();
          }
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
    // The setup is free before the run's end is shown: a press on seeing it is a press of its own.
    release?.();
    if (run !== null) run = { ...run, status };
    refresh();
  };
  /**
   * Starts a run in the machine's fence, shown at once; one run at a time across the machines. It
   * waits for what holds the fence, such as a phone's code, and is stopped by a removal, a switch
   * or a quit that comes meanwhile. Says how it ended once it has: done or not, or null when it
   * never started. `release` lets go of the setup as it ends; `again`: a Connect again.
   */
  const start = async (
    machine: Machine,
    step: StepId,
    body: (signal: AbortSignal) => Promise<boolean>,
    release?: () => void,
    again = false,
    by?: string,
  ): Promise<boolean | null> => {
    if (closed || machine.removing !== null || run?.status === "running") return null;
    stopRetry(machine);
    newKey = null;
    run = {
      name: machine.name,
      step,
      status: "running",
      results: {},
      ...(again ? { again: true as const } : {}),
      ...(by === undefined ? {} : { by }),
    };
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

  /**
   * An add's own switch, as the Switch button does it. A computer still shown as it was last read
   * can't be switched to until its bots are read: this waits for that first, within the join's wait.
   * `signal`: ends the wait, with no switch. Nor is there one for an add that waited for a yes.
   */
  const openAdded = async (homeId: string, signal?: AbortSignal) => {
    if (computers.setup.waited) return false;
    if (sidebars.has(homeId))
      await new Promise<void>((resolve) => {
        let stop = () => {};
        const end = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", end);
          stop();
          resolve();
        };
        const timer = setTimeout(end, joinWaitMs);
        stop = store.subscribe(() => {
          if (!sidebars.has(homeId)) end();
        });
        signal?.addEventListener("abort", end, { once: true });
        if (signal?.aborted) end();
      });
    return !signal?.aborted && switchTo(homeId);
  };

  /**
   * Adds `name`, in the setup it holds. Once its one write landed, the machine is switched to as the
   * Switch button does; one that couldn't be, or waited for a yes, is still kept, its run saying so.
   * `staying`, which ends it: `addStaying`'s, with no switch. Says its run once that ended; null
   * when it started none. `by` and `trust`: as for the runtime's `add`.
   */
  const add = async (
    name: string,
    release?: () => void,
    staying?: AbortSignal,
    { by, trust }: { by?: string | undefined; trust?: string | undefined } = {},
  ): Promise<MachineRun | null> => {
    // The kept list first: this machine may be in it.
    if (!atLaunch.here) await atLaunch.ready.catch(() => {});
    if (!atLaunch.here) return null;
    if (closed || staying?.aborted || run?.status === "running") return null;
    if (staying !== undefined && machines.some((each) => each.name === name)) return null;
    // The machine kept by this name is set up again; any other name is a machine of its own.
    let machine = machines.find((each) => each.name === name) ?? null;
    if (machine === null) {
      machine = adding?.name === name && !adding.dropped ? adding : machineOf(name, null);
      adding = machine;
    }
    const added = machine;
    const held = newKey;
    const first = added.kept === null;
    const end = () => void endRun(added);
    staying?.addEventListener("abort", end, { once: true });
    await setUp(added, () =>
      start(
        added,
        "connected",
        async (signal) => {
          // Reaching a new machine is its first SSH call, the one Tailscale SSH holds for its check:
          // the steps before connecting watch for it too, under the attempt's one key.
          const key = Date.now();
          const watching = watch(added, key, signal, true);
          const { onCheck } = watching;
          try {
            const refused = await trusted(name, held, trust, signal);
            const asks = { signal, onCheck, forAdd: staying === undefined, ...asksFor(name, by) };
            const reached = refused ?? (await reach(transport, name, asks));
            note("reach", reached);
            if (reached.state !== "reached") return false;
            const seen = await look(transport, name, { signal, onCheck });
            note("look", seen);
            if (seen.state !== "ready-to-install" && seen.state !== "installed") return false;
            moveTo("installing");
            // Clawtrate may be there again from here: a removal takes it off there first.
            added.uninstalled = null;
            added.failed = null;
            const installed = await install(transport, name, seen, pkg, { signal, onCheck });
            note("install", installed);
            if (installed.state !== "installed") return false;
            // There again: Connect again is offered for it once more.
            if (added.unfinished || added.unsure) {
              added.unfinished = false;
              added.unsure = false;
              await keepEntry(added, settledEntry).catch(() => {});
            }
            moveTo("keep-running");
            const onBox = await keepRunning(transport, name, seen, { signal, onCheck });
            note("keepRunning", onBox);
            // A Mac with nobody signed in starts it at the next sign-in: connecting says whether it runs.
            if (onBox.state !== "running" && onBox.state !== "no-session") return false;
          } finally {
            watching.end();
          }
          moveTo("connect");
          const failed = await connectOver(added, signal, "add", key);
          if (failed !== null) {
            note("connect", failed);
            return false;
          }
          if (first && added.client) already.look(added.id, added.client);
          if (staying === undefined && !(await openAdded(added.id, signal)) && run !== null)
            run = { ...run, opened: false };
          // Done once the switch's own write has landed too.
          await written();
          return true;
        },
        release,
        false,
        by,
      ),
    ).finally(() => staying?.removeEventListener("abort", end));
    return run;
  };

  /**
   * One Connect again: null when it is in, else why not, as its page says it. `first`: its engine
   * wasn't running the last time, so it is kept running first, as an Add does. `makesKey`: its engine
   * is asked for a new key first. An answer that got lost doesn't end it: an engine that made one
   * shows it, and one that didn't has none to show.
   */
  const linkAgain = async (
    machine: Machine,
    signal: AbortSignal,
    first: boolean,
    yes: () => Promise<MachineResult | null>,
    by: string | undefined,
    makesKey: boolean,
  ): Promise<MachineResult | null> => {
    const { name } = machine;
    const refused = await yes();
    if (refused !== null) return refused;
    const key = Date.now();
    machine.mismatch = null;
    let signedOut = false;
    if (first) {
      const watching = watch(machine, key, signal);
      const { onCheck } = watching;
      let stopped: MachineResult | null = null;
      try {
        const reached = await reach(transport, name, { signal, onCheck, ...asksFor(name, by) });
        const seen =
          reached.state === "reached" ? await look(transport, name, { signal, onCheck }) : reached;
        if (seen.state === "ready-to-install" || seen.state === "installed") {
          const onBox = await keepRunning(transport, name, seen, { signal, onCheck });
          signedOut = onBox.state === "no-session";
          if (onBox.state !== "running" && !signedOut) stopped = onBox;
        } else stopped = seen;
      } finally {
        watching.end();
      }
      if (stopped !== null) return machine.check === null ? stopped : CHECK_ENDED;
    }
    let made = true;
    const expected = makesKey ? (machine.kept?.engineId ?? engineOf(machine)) : undefined;
    if (expected === null) return KEY_UNCONFIRMED;
    if (expected !== undefined) {
      const watching = watch(machine, key, signal);
      const ssh = { signal, onCheck: watching.onCheck };
      try {
        made = await makeEngineKey(transport, name, expected, ssh);
        if (machine.check !== null) return CHECK_ENDED;
        // Keep the live connection. If the reply was lost, verify the key on a temporary
        // forward without redeeming its code or touching this device's sign-in.
        if (machine.forward !== null && machine.client?.state.connection.status === "connected") {
          if (made) return null;
          const there = await connect(transport, name, { ...ssh, expectedEngineId: expected });
          if (there.state === "other-installation") return there;
          if (there.state !== "connected") return KEY_UNCONFIRMED;
          const match = await checkInstallation(there, watching, expected, null);
          if (match === "missing") return NO_NEW_KEY;
          return match === "same" ? null : KEY_UNCONFIRMED;
        }
      } finally {
        watching.end();
      }
    }
    const failed = await connectOver(machine, signal, "again", key, undefined, expected);
    const keyless =
      failed === null
        ? machine.kept?.key === undefined
        : failed.state === "key" && (failed as KeyResult).found === "none";
    if (!made && keyless) return NO_NEW_KEY;
    if (failed === null) return null;
    if (machine.check !== null) return CHECK_ENDED;
    if (machine.mismatch !== null) return OTHER_VERSION;
    if (failed.state === "not-running" && signedOut) return NO_SESSION;
    // `ssh` itself failed: why, as a try by itself asks it.
    if (failed.state !== "connect-failed" || (failed as { at?: unknown }).at !== "status")
      return failed;
    const reached = await reach(transport, name, { signal, ...asksFor(name, by) });
    return reached.state === "reached" ? failed : reached;
  };

  /**
   * Connect again, over SSH, with no code typed, for `machine`, in the setup it holds. It never
   * switches: one in use stays so, and one that isn't stays as it is, whatever is chosen meanwhile.
   * `makesKey`: as for `linkAgain`. Answers how it ended.
   */
  const connectAgain = async (
    machine: Machine,
    release?: () => void,
    by?: string,
    trust?: string,
    makesKey = false,
  ): Promise<MachineResult> => {
    let end = STOPPED;
    const before = machine.failed?.state;
    const held = newKey;
    machine.failed = null;
    machine.update?.pressed();
    const done = await setUp(machine, () =>
      start(
        machine,
        "connect",
        async (signal) => {
          // Taken off the list while it waited for the fence: nothing of it is made again.
          if (machine.kept === null || machine.dropped) return false;
          const failed = await linkAgain(
            machine,
            signal,
            before !== undefined && STARTS_NEXT.has(before),
            () => trusted(machine.name, held, trust, signal),
            by,
            makesKey,
          ).catch(() => CONNECT_FAILED);
          machine.attempt = 0;
          if (failed === null) {
            end = DONE;
            return true;
          }
          if (!signal.aborted) end = failed;
          // The question that asked for the key says it.
          if (
            failed === NO_NEW_KEY ||
            failed === KEY_UNCONFIRMED ||
            failed.state === "other-installation"
          )
            return false;
          // One that was stopped, by a press, a switch or a quit, has nothing to say.
          if (!signal.aborted && failed.state !== NOT_LET_IN.cancelled.state) {
            machine.failed = failed;
            const why = machine.forward === null ? lasting(failed) : null;
            if (why && [why.why, machine.gaveUp?.why].includes("other-key")) machine.gaveUp = why;
            note("connect", failed);
          }
          return false;
        },
        release,
        true,
        by,
      ),
    );
    // It ended the tries it makes by itself. One that failed, or was cancelled, leaves the session
    // there as it was, so they go on: through the forward it holds, else over SSH, unless something
    // else has taken them up, or a check would hold them.
    if (done !== false) return end;
    if (machine.forward !== null) machine.redial();
    // Only a press tries a computer again that shows another key than the one known.
    else if (machine.gaveUp?.why === "other-key") refresh();
    else if (!machine.checkOpen && machine.retry === undefined && !machine.dialing)
      reconnect(machine, false, machine.gaveUp !== null);
    return end;
  };

  /**
   * Connects by `link`, which a computer made for itself (`isOnItself`), through the engine that
   * shows its key: this computer's own background engine, as `here` adds it, else one over SSH, of
   * the page it was pasted on (`homeId`), or connected, which needs no code, or the one an Add was
   * for. Shown by none of them, the code goes nowhere.
   */
  const addByKey = async (
    link: EngineLink,
    homeId: string | undefined,
    here: () => Promise<OtherComputerAnswer>,
    release: () => void,
  ): Promise<OtherComputerAnswer> => {
    const page = homeId === undefined ? null : byId(homeId);
    if (page === null && (await computers.madeHere(link))) return here();
    if (page === null && homeId !== undefined) return NOT_REACHED;
    for (const each of page ? [page] : [...machines]) {
      if (each.client?.state.connection.status !== "connected") continue;
      // Over streams the key kept says it: what is connected opened only at the engine that shows
      // it. A stream for this would sign in anew, and go where the name leads by now.
      if (each.forward?.dropped) {
        if (each.kept?.key !== link.key) continue;
      } else {
        const socket = each.forward?.dial(link);
        if (!socket || !(await showsKey(socket))) continue;
      }
      return (await openAdded(each.id))
        ? { kind: "connected" }
        : { kind: "added", name: shownName(each), homeId: each.id };
    }
    const machine = page ?? (adding?.kept === null && !adding.dropped ? adding : null);
    if (machine === null) return NOT_REACHED;
    const given: GivenLink = { link };
    let failed: MachineResult | null = CONNECT_FAILED;
    let opened = true;
    let waited = false as boolean;
    // Its card says only how this link's own try ends.
    if (page !== null) page.failed = null;
    const connects = async (signal: AbortSignal) => {
      machine.mismatch = null;
      const first = machine.kept === null;
      failed = await connectOver(machine, signal, "add", Date.now(), given);
      if (failed === null && first && machine.client) already.look(machine.id, machine.client);
      if (failed !== null) note("connect", failed);
      else if (page === null) opened = await openAdded(machine.id, signal);
      waited = computers.setup.waited;
      if (!opened && run !== null) run = { ...run, opened };
      await written();
      return failed === null;
    };
    await setUp(machine, () => start(machine, "connect", connects, release, page !== null));
    if (failed === null)
      return opened
        ? { kind: "connected" }
        : {
            kind: "added",
            name: shownName(machine),
            homeId: machine.id,
            ...(waited && { waited: true }),
          };
    const { state } = failed as MachineResult;
    if (state === "join-cancelled") return { kind: "cancelled" };
    for (const ended of ["declined", "expired", "closed", "nobody"] as const) {
      if (NOT_LET_IN[ended].state !== state) continue;
      // Its page says so too: the sheet may be closed by now.
      if (page !== null) {
        page.failed = NOT_LET_IN[ended];
        refresh();
      }
      return { kind: "not-let-in", ended };
    }
    const full = removalLimitWords(failed);
    if (full)
      return { kind: "failed", name: shownName(machine), reason: `${full.title} ${full.line}` };
    if (!given.sent) return NOT_REACHED;
    const reason = machine.mismatch?.message;
    if (reason !== undefined) return { kind: "failed", name: shownName(machine), reason };
    return { kind: computers.isPast(link) ? "expired" : "used" };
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
    if (
      before.aborted ||
      machine.leaving ||
      machine.removing !== null ||
      machine.kept === null ||
      inUse() !== machine
    )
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
        link: phoneLink(made.phone, made.code, made.key),
        expiresAtMs: Date.parse(made.expiresAt),
        host: made.phone.host,
        ...(codeId === undefined ? {} : { codeId }),
        ...(made.waitsForMark && { waitsForMark: true }),
      };
    }
    if (made.state === "no-key") return { kind: "no-key", why: made.why };
    if (made.state === "no-mark") return { kind: "no-mark", why: made.why };
    return made.state === "phone-code-failed"
      ? { kind: "refused", state: made.state, at: made.at }
      : { kind: "refused", state: made.state };
  };

  /** Makes `machine` current, in place of any other, or not current. */
  const setFocus = (machine: Machine, current: boolean) => {
    if (machine.kept === null || machine.kept.current === current) return Promise.resolve();
    if (current) for (const other of machines) if (other !== machine) unsetCurrent(other);
    machine.kept = { ...machine.kept, current };
    const writing = keep((list) =>
      list.map((each) =>
        idOf(each) === machine.id
          ? { ...each, current }
          : current && each.current
            ? { ...each, current: false }
            : each,
      ),
    );
    switched(false, machine);
    return writing;
  };

  /** With no machine in use, the list says so too: one that came late may still name one. */
  const noneCurrent = async () => {
    if (listed.some((each) => each.current))
      await keep((list) => list.map((each) => ({ ...each, current: false })));
  };

  /** Back to this computer, or the computer paired by code in use, from the machine in use. */
  const leave = async () => {
    const machine = current();
    if (closed) return;
    if (machine === null) return noneCurrent();
    if (machine.removing !== null) return;
    await endRun(machine);
    machine.check = null;
    await setFocus(machine, false);
    if (machine.client?.state.connection.status !== "connected") reconnect(machine);
  };

  /**
   * Takes `machine` off the list here, in the one change at a time: `homeId` names it, as `named`
   * does. Busy while another change runs, and not found once it isn't listed.
   */
  const removal = (
    homeId: string | undefined,
    body: (machine: Machine, free: () => void) => Promise<MachineResult>,
  ) =>
    computers.setup.run(
      undefined,
      async (free) => {
        const machine = named(homeId);
        return machine === null ? NOT_FOUND : body(machine, free);
      },
      true,
    ) ?? Promise.resolve(BUSY);

  /**
   * Forgets the machine here, revoking this device there when `revoke` and it can. Its entry's
   * write comes first, and until it landed nothing of the machine changes: then what it was doing
   * stops, it leaves the list, and the windows leave it if it was in use. Letting go there, last,
   * holds no other change back (`free`).
   */
  const forgetMachine = async (
    machine: Machine,
    revoke: boolean,
    free: () => void,
  ): Promise<MachineResult> => {
    machine.leaving = true;
    if (!(await keepWithout(machine))) {
      machine.leaving = false;
      return SAVE_FAILED;
    }
    await endRun(machine);
    await fenced(machine, async () => {
      const wasUsed = inUse() === machine;
      const [was, held, device] = [machine.client, machine.forward, machine.kept?.device];
      machine.client = null;
      machine.forward = null;
      machine.carried = null;
      machine.check = null;
      machine.revoked = false;
      machine.removal = null;
      if (run?.name === machine.name) run = null;
      drop(machine);
      if (wasUsed) switched();
      free();
      refresh();
      if (revoke && was !== null && device !== undefined) await letGo(was, device.id, held);
      else {
        was?.stop();
        await held?.close();
      }
    });
    return REMOVED;
  };

  /**
   * Once Clawtrate was removed there: the entry's write, and only once it landed, the machine off
   * the list here. One that fails keeps it, not connected, for a press again to write it.
   */
  const removedThere = async (machine: Machine, result: MachineResult) => {
    machine.uninstalled = result;
    if (!(await keepWithout(machine))) {
      // Its session there is gone: it reads as not connected, and never reconnects by itself.
      machine.revoked = true;
      machine.carried = null;
      stopRetry(machine);
      machine.removal = SAVE_FAILED;
      unsetCurrent(machine);
      refresh();
      return SAVE_FAILED;
    }
    machine.revoked = false;
    machine.removal = null;
    if (run?.name === machine.name) run = null;
    drop(machine);
    refresh();
    return result;
  };

  /** The removal, in the machine's fence from its start. */
  const removeMachine = async (machine: Machine): Promise<MachineResult> => {
    leaveUpdate(machine);
    await endRun(machine);
    // An Add's that ended is over: its Try again would install what is being removed.
    machine.check = null;
    const removed = fenced(machine, async (signal) => {
      const { name } = machine;
      // Removed there already: what is left is the entry's write.
      if (machine.uninstalled !== null) return removedThere(machine, machine.uninstalled);
      // Keep the identity from before any reconnect, including after a previous removal attempt.
      const expected = machine.kept!;
      const engineId = expected.engineId ?? engineOf(machine);
      // Revoking needs this device let in there, with no pairing: skipped once it was let go.
      if (!machine.revoked && machine.client?.state.connection.status !== "connected") {
        const attempt = await connectOver(machine, signal, "remove");
        if (attempt?.state === "installation-unverified") {
          machine.removal = attempt;
          refresh();
          return attempt;
        }
      }
      // This check also covers a session that ended and a stale, still connected client.
      let running = false;
      const watching = watch(machine, Date.now(), signal);
      try {
        const there = await connect(transport, name, {
          signal,
          code: false,
          removing: engineId,
          onCheck: watching.onCheck,
        });
        running = there.state === "connected";
        const canRemove =
          (there.state === "not-running" && there.engineId === engineId) ||
          (there.state === "connected" &&
            (await checkInstallation(there, watching, engineId, expected.key)) === "same");
        if (engineId === null || !canRemove || signal.aborted) {
          machine.removal =
            there.state === "connect-failed"
              ? machine.unsure
                ? { ...UNREACHED, ...UNSURE }
                : UNREACHED
              : there.state === "installation-unverified"
                ? there
                : { state: "installation-unverified" };
          refresh();
          return machine.removal;
        }
      } finally {
        watching.end();
      }
      // Said in its entry before anything is taken off: if its last write fails, or the app quits
      // before it, the next launch knows that Clawtrate may be gone there. A write that fails here
      // stops nothing.
      const removing = { current: false, removing: true };
      await keepEntry(machine, (each) => ({ ...each, ...removing })).catch(() => {});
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
      const result = await remove(transport, name, { engineId, running, signal });
      if (result.state === "removed") return removedThere(machine, { ...result });
      // The reconnect may have failed before SSH got through. Only the removal says how far it got.
      const ended = { ...result };
      const stop = removalStop(ended);
      // Said with a try that couldn't reach it too; one that did shows that Clawtrate is there.
      machine.unsure = stop === "unknown" || (stop === "reach" && machine.unsure);
      machine.removal = machine.unsure && stop === "reach" ? { ...ended, ...UNSURE } : ended;
      // One an earlier launch may have removed it from is still that while it can't be reached.
      machine.unfinished &&= machine.unsure;
      const { unfinished, unsure } = machine;
      const stays = (each: KeptMachine) => ({
        ...settledEntry(each),
        current: false,
        ...(unfinished ? { removing: true } : {}),
        ...(unsure ? { unsure: true } : {}),
      });
      machine.kept = stays(machine.kept!);
      await keepEntry(machine, stays).catch(() => {});
      refresh();
      return machine.removal;
    });
    // A quit took the fence first: nothing was removed.
    return (await removed) ?? NO_ANSWER;
  };

  /** Switches to the computer `homeId` names, as the Switch button does: says whether it did. */
  const switchTo = (homeId: string) => {
    if (closed || sidebars.has(homeId)) return false;
    const machine = byId(homeId);
    if (
      machine !== null &&
      (machine.revoked ||
        machine.removing ||
        machine.client?.state.connection.status !== "connected" ||
        !machine.client.state.connection.gatewayId)
    )
      return false;
    if (machine === null && !computers.useBotHome(homeId)) return false;
    const focus = machine ?? current();
    void (focus === null ? noneCurrent() : setFocus(focus, machine !== null)).catch(() => {});
    return focusedId() === homeId && store.get().connection.status === "connected";
  };

  /**
   * The kept list, each machine reconnecting on its own. One that comes once the app has started
   * shows its machines and moves nobody: the app stays on the computer it opened on. The list still
   * says which one was in use, for the next launch, until the person switches.
   */
  const atLaunch = listAtLaunch(
    async () => {
      const saved = await kept$.load();
      return saved === null ? [] : [saved, ...(saved.others ?? [])];
    },
    (list, late) => {
      for (const kept of list) {
        if (machines.some((each) => each.id === idOf(kept))) continue;
        const current = kept.current && !listed.some((each) => each.current);
        const machine = machineOf(kept.name, { ...kept, current: current && !late });
        machines.push(machine);
        listed.push({ ...machine.kept!, current });
      }
      inFile = idsOf(listed);
      pairedMachines = new Set(
        machines.filter((each) => !each.revoked).map((each) => each.kept!.device.id),
      );
      for (const machine of machines) {
        machine.client = deviceClient(machine.kept!.device);
        reconnect(machine, true);
        follow(machine);
      }
    },
  );
  // Both lists are opened by the same secure storage: one wait for the two.
  await atLaunch.within(computers.atLaunch.here ? listWaitMs : 0);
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
        ...(view.cantMakeBots && { cantMakeBots: true }),
        tasksByBot: view.tasksByBot,
      });
      selected = view.selected;
      if (view.selected !== null) places.set(view.selected, view.place);
    }
  }
  opening = false;
  refresh();

  if (views) {
    // Inactive homes need only their sealed sidebar. A slow read must not delay the open chat.
    const loadSidebars = (others: { id: string; pairing: Pairing }[]) => {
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
    };
    // Each list's once it is here: a quit before that leaves nothing to read.
    computers.atLaunch.ready.then(
      () =>
        loadSidebars(
          [...computers.pairings()].map(([id, device]) => ({
            id,
            pairing: { kind: "computer", device },
          })),
        ),
      () => {},
    );
    atLaunch.ready.then(
      () =>
        loadSidebars(
          machines
            .filter(({ revoked }) => !revoked)
            .map(({ id, kept }) => ({
              id,
              pairing: { kind: "machine", device: kept!.device.id },
            })),
        ),
      () => {},
    );
  }

  const refuseClosed = () => {
    if (closed) throw new Error("Closed.");
  };

  const runtime: MachinesRuntime = {
    afterWake() {
      for (const machine of machines) machine.client?.afterWake();
    },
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
        away: false,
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
          if (command.type === "dismissDeviceMarked") {
            marks.said(command.id);
            already.said(command.id);
            return Promise.resolve(undefined as never);
          }
          if (command.type === "dismissNewEngine") {
            if (newEngine?.id === command.id) newEngine = null;
            refresh();
            return Promise.resolve(undefined as never);
          }
          if (command.type === "dismissDeviceJoined") {
            joins.said(command.id);
            return Promise.resolve(undefined as never);
          }
          // An update over SSH that ended is put away, or gives way to what the engine is asked.
          if (/^(dismiss|check)EngineUpdate$|^updateEngine$/.test(command.type)) {
            const used = inUse();
            if (used?.update?.over) leaveUpdate(used);
            refresh();
          }
          // Each window shows one task. The last one opened across the windows is
          // the one to restore. Search can cover it without changing the selection.
          if (command.type === "openSession" && command.preview) {
            if (held.reading === command.key) held.reading = null;
          } else if (command.type === "openSession") {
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
        away(on) {
          held.away = on;
          held.inner.away?.(on);
        },
        present: (key) => held.inner.present?.(key),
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
    workFile: (stamp, file) => {
      const used = inUse();
      return used ? workFileForSave(used.client!, stamp, file) : computers.workFile(stamp, file);
    },
    reattach: (engine) => computers.reattach(engine),
    detach: (diskFull) => computers.detach(diskFull),
    async stop() {
      await runtime.close();
      for (const machine of machines) machine.unfollow();
      await computers.stop();
    },

    // The other computers' commands. While a machine is in use they are about it: its cards' way
    // back, Forget and Try now work for it, and a phone's code comes from its engine.
    read: (text) => computers.read(text),
    async connect(text, by, homeId, waits) {
      const link = parseEngineLink(text);
      if (link === null) return { kind: "invalid" };
      // One setup at a time across the app, of either kind: a press while one runs changes nothing.
      return (
        computers.setup.run(by, async (release) => {
          // The page of a computer over SSH: a code for an address adds that one beside it, unless
          // it is the same computer.
          const page = homeId === undefined ? null : byId(homeId);
          const add = () =>
            computers.addCode(
              text,
              openAdded,
              (id) => focusedId() === id,
              page === null ? homeId : undefined,
              waits,
              page === null ? null : engineOf(page),
              already.look,
            );
          const answer = isOnItself(link)
            ? await addByKey(link, homeId, add, release)
            : await add();
          // The machines' part of the switch, written before it answers.
          await written();
          return answer.kind === "added" ||
            answer.kind === "another" ||
            answer.kind === "connecting"
            ? { ...answer, name: codeName(answer.name) }
            : answer;
        }) ?? codeBusy(computerOf(link.host), homeId)
      );
    },
    async use(computer) {
      await computers.use(computer);
      await leave();
    },
    savePairing: (homeId) => computers.savePairing(homeId),
    async forget(homeId) {
      const used = inUse();
      if (homeId !== undefined || used === null) return computers.forget(homeId);
      return removal(used.id, (machine, free) => forgetMachine(machine, true, free));
    },
    async rename(homeId, name, was, replaced) {
      refuseClosed();
      const machine = byId(homeId);
      if (machine === null) return computers.rename(homeId, name, was, replaced);
      const change = (kept: KeptMachine) => calledBy(kept, name, machine.name);
      let stands = true;
      try {
        await keepEntry(machine, (kept) => {
          stands = nameStands(kept, name, was);
          if (stands) replaced?.(kept.called ?? null);
          return stands ? change(kept) : kept;
        });
      } catch {
        return SAVE_FAILED;
      }
      if (machine.kept === null) return NOT_FOUND;
      if (!stands) return NAME_CHANGED;
      machine.kept = change(machine.kept);
      refresh();
      return RENAMED;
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
    async addressOf({ name, names }) {
      refuseClosed();
      const place = await placeOf(transport, name);
      if (place === null) return null;
      const { user, hostName, port } = place;
      // Settings that give no host of its own say the name again: Tailscale's full one says more.
      const full = names.find((each) => each.toLowerCase().startsWith(`${name.toLowerCase()}.`));
      const host = hostName.toLowerCase() === name.toLowerCase() ? (full ?? hostName) : hostName;
      const as = user === transport.localUser ? "" : `${user}@`;
      const at = host.includes(":") && port !== 22 ? `[${host}]` : host;
      return `${as}${at}${port === 22 ? "" : `:${port}`}`;
    },
    add(name, by, trust) {
      refuseClosed();
      // One change at a time: a press while one runs starts nothing, and the run shown stays.
      if (run?.status === "running") return BUSY;
      const added = (release: () => void) => add(name, release, undefined, { by, trust });
      return computers.setup.run(by, added) === null ? BUSY : STARTED;
    },
    addStaying(name, stop) {
      refuseClosed();
      if (run?.status === "running") return null;
      return computers.setup.run(undefined, (release) => add(name, release, stop));
    },
    connectAgain(homeId, by, trust) {
      refuseClosed();
      // Read in the change's own turn: the operation runs at once, up to its first wait.
      let answer: MachineResult = STARTED;
      const ran = computers.setup.run(by, async (release) => {
        const machine = homeId === undefined ? current() : byId(homeId);
        if (machine === null || machine.kept === null) {
          answer = NOT_FOUND;
          return;
        }
        await connectAgain(machine, release, by, trust);
      });
      return ran === null ? BUSY : answer;
    },
    async makeKey(homeId, by) {
      refuseClosed();
      const ran = computers.setup.run(by, async (release) => {
        const machine = homeId === undefined ? current() : byId(homeId);
        if (machine === null || machine.kept === null) return NOT_FOUND;
        return connectAgain(machine, release, by, undefined, true);
      });
      return ran ?? BUSY;
    },
    cancelConnectAgain(homeId) {
      refuseClosed();
      const machine = homeId === undefined ? current() : byId(homeId);
      if (machine === null) return NOT_FOUND;
      if (machine === settingUp && run?.again && run.status === "running") void endRun(machine);
      return STOPPED;
    },
    updateEngine(homeId, stops) {
      refuseClosed();
      const machine = byId(homeId);
      const connection = machine?.client?.state.connection;
      if (!machine || !connection || machine.revoked || machine.removing || machine.leaving) return;
      // One at a time: a second press, in this window or another, starts nothing.
      const own = machine.client!.state.engineUpdate?.phase;
      const last = machine.update;
      const down = last !== null && last.down !== null;
      if (!down && (last?.over === false || own === "updating" || own === "restarting")) return;
      last?.stop();
      const engineId = connection.gatewayId ?? machine.kept?.engineId ?? null;
      const from = down ? last.down : runningOn(machine);
      // With no engine there, no bot is at work.
      const stopsBots =
        !down && (stops || from === null || compareVersions(from, WAITS_FOR_BOTS) < 0);
      const limit = stopsBots ? UPDATE_TIMEOUT_MS : UPDATE_WAITING_TIMEOUT_MS;
      machine.update = updateOverSsh({
        from: from ?? "",
        ...{ stopsBots, down },
        running: () => runningOn(machine),
        stopped: (signal) => stoppedThere(machine, signal),
        command: async (signal, begins) =>
          from === null || engineId === null
            ? { state: { ...NOT_CONNECTED, ssh: "ran" } }
            : updateCommand(machine, { engineId, from, stops: stops && !down, down }, signal, () =>
                begins(limit),
              ),
        changed: refresh,
        left: () => {
          machine.update = null;
          refresh();
        },
      });
      refresh();
    },
    remove(homeId) {
      refuseClosed();
      return removal(homeId, (machine) => {
        machine.removing = removeMachine(machine).finally(() => (machine.removing = null));
        return machine.removing;
      });
    },
    async forgetHere(homeId) {
      refuseClosed();
      return removal(homeId, (machine, free) => forgetMachine(machine, false, free));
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
        machine.client ??= deviceClient(machine.kept.device);
        machine.attempt = 0;
        machine.waitSince = Date.now();
        machine.gaveUp = null;
        machine.mismatch = null;
        machine.check = null;
      }
      await setFocus(machine, true);
      if (disconnected) reconnect(machine, true);
    },
    useBotHome: switchTo,
    async retryBotHome(homeId) {
      if (closed) return;
      const machine = byId(homeId);
      if (machine === null) return computers.retryBotHome(homeId);
      if (machine.client?.state.connection.status === "connected") return;
      machine.pressed = machine.kept !== null && !machine.revoked && machine.removing === null;
      machine.tried = null;
      reconnect(machine, true);
    },
    tries(homeId) {
      const machine = byId(homeId);
      if (machine === null) return null;
      const { pressed, dialing, retry, tried } = machine;
      return { pressed, goOn: pressed || dialing || retry !== undefined, failed: tried };
    },
    local: computers.local,
    homeClients,
    showComputerAsks(asks) {
      computerAsks = asks;
      store.set(snapshot());
    },
    get closed() {
      return closed;
    },
    pairings: computers.pairings,
    removalHome: computers.removalHome,
    atLaunch: computers.atLaunch,
    written: async () => {
      await Promise.all([computers.written(), written()]);
    },
    setup: computers.setup,
    madeHere: computers.madeHere,
    isPast: computers.isPast,
    addCode: computers.addCode,
    addKept: computers.addKept,
    checkLink: (homeId, expected) => {
      const machine = homeId === undefined ? checked() : byId(homeId);
      if (machine === null || !checkShown(machine)) return null;
      if (expected) {
        if (machine.check!.key !== expected.key) return null;
        // An unlisted Add can have ended while Verify crossed from the window.
        if (homeId === undefined && (machine.id !== "" || machine.name !== expected.target))
          return null;
      }
      return machine.check!.link;
    },
    joinedDevice: (id) => joins.find(id),
    devicesOn: () => {
      const used = inUse();
      if (used === null) return computers.devicesOn();
      if (used.revoked) return null;
      const ssh = { homeId: used.id, name: used.name };
      return { client: used.client!, self: used.kept!.device.id, ssh };
    },
    async close() {
      closed = true;
      const limit = setTimeout(quitWaited.resolve, quitWaitMs);
      atLaunch.giveUp();
      unfollowComputers();
      unfollowRemovals();
      marks.stop();
      joins.stop();
      already.stop();
      for (const machine of machines) {
        machine.unfollow();
        machine.update?.stop();
      }
      computers.client.stop();
      // The last view is written beside the machines' own ending, never before it: a slow disk
      // keeps neither a forward open nor the quit waiting for it.
      const flushed = views?.flush().catch(() => {});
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
      // Every write either list was asked for, including any those endings asked: each lands whole
      // or not at all, so a quit cut short leaves each file as it was or as written.
      await Promise.all([flushed, computers.written(), written(), ...endings.values()]);
      await Promise.race([cancelled.flush(), quitWaited.promise]);
      clearTimeout(limit);
    },
  };
  return runtime;
}
