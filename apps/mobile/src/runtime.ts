// The app's client runs in its own JavaScript runtime: the engine's client when the app runs on an
// engine (`engine.ts`), else an idle one until a code joins it to one, and one bridge session, the
// app being its one viewer. Screens read the client's state, coalesced to one snapshot per 16 ms
// as the desktop's hosts do, and act only through the session's validated commands.

import {
  AttachmentStore,
  batchSnapshots,
  createStore,
  type BridgeCommand,
  type BridgeResultFor,
  type BridgeSession,
  type ClawtrateState,
  type KeyValueStore,
  type Store,
  type TranscriptItem,
} from "@clawtrate/core";
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { Settings } from "react-native";
import type { ShownStamp } from "../../../packages/ui/src/stamp.ts";
import { createArrangements, type Arrangements } from "./arrangements.ts";
import { createAttached, type Attached } from "./attached.ts";
import { historyStamps } from "./bot-files.ts";
import { createDrafts, type Drafts } from "./drafts.ts";
import { engineClient, noEngine, type PhoneClient } from "./engine.ts";
import { engineCodes, forgetEngine, type EngineJoin, type SetupCodes } from "./engine-join.ts";
import {
  DEVICE_SESSION_ENDED,
  ENGINE_ATTACHMENTS,
  type EngineClient,
} from "@clawtrate/engine-client";
import { ENGINE_CODE } from "./host/secrets.ts";
import { engineUrl, machineOf, savedEngineUrl } from "./engine-link.ts";
import type { EngineSession } from "./host/engine-session.ts";
import { createInlinePictures } from "./inline-pictures.ts";
import { countedHolds } from "./holds.ts";
import { createQuestionDrafts, type QuestionDrafts } from "./question-drafts.ts";
import { createPush, type Push } from "./push.ts";
import { createIosHost, type IosHost } from "./host/index.ts";
import type { Pickers } from "./host/pickers.ts";
import type { DocumentPreviews } from "./host/preview.ts";
import type { ShareFile } from "./host/share.ts";
import { READS_STORE, removeLegacyConversationSettings } from "./reads-store.ts";
import { keepMachine, keptMachine } from "./kept-machine.ts";
import { createReadsForget, type ReadsForget, type ReadsStore } from "./reads.ts";
import { createSampleBots, SAMPLE_READ_ONLY } from "./sample-bots.ts";
import { SAMPLE_ROW_PROOF_ARG } from "./sample-bot-data.ts";
import { createSwitchSaves, type SwitchSaves } from "./switch-saves.ts";

export type ProfilePictureSave = {
  gatewayId: string;
  botId: string;
  before: string | null;
  avatar: string;
  sending: boolean;
};

export type Runtime = {
  sample?: { leave: () => void; readsStore: ReadsStore };
  /** Gateway and task keys with a Show all read still in flight, even after its sheet closes. */
  threadReads: Store<readonly string[]>;
  profilePictures: Store<readonly ProfilePictureSave[]>;
  client: PhoneClient;
  session: BridgeSession;
  /** The app runs in the iOS Simulator (`IosHost`), never on a person's iPhone. */
  simulator?: true;
  /** Which runtime this is since the app started: the screens start over on another. */
  generation: number;
  /** The app runs on an engine (`engine.ts`); without one, only the welcome screens show. */
  engine?: true;
  work?: Pick<EngineClient, "follow" | "unfollow" | "record" | "bot">;
  /**
   * The session this phone joined the engine by, with a code (`engine-join.ts`), and what the
   * computer is called until the engine says its name: its host.
   */
  engineSession?: { computer: string; host: string; name: string; forget(): Promise<void> };
  send: <C extends BridgeCommand>(
    command: C,
    current?: () => boolean,
  ) => Promise<BridgeResultFor<C>>;
  /** Give a screen's hold on a task to the next screen that opens it (`holds.ts`). */
  handOver: (key: string) => () => void;
  /** Any credential this host holds, scrubbed from a string about to be shown. */
  redact: (text: string) => string;
  /** The same for an excerpt another text was cut to, and a credential's piece at its edges. */
  redactExcerpt: (text: string) => string;
  /** Where a task's history shown now was read (`historyStamps`): its rows' writes carry it. */
  readOn: (items: readonly TranscriptItem[]) => ShownStamp;
  /** Offer a file in the system's share sheet (`host/share.ts`). */
  shareFile: ShareFile;
  previews: DocumentPreviews;
  inlinePictures: ReturnType<typeof createInlinePictures>;
  /** The device switches' saves, kept while the app runs (`switch-saves.ts`). */
  saves: SwitchSaves;
  /** Unsent drafts, per task on each gateway, kept across launches (`drafts.ts`). */
  drafts: Drafts;
  /** The system's pickers for "+" (`host/pickers.ts`). */
  pickers: Pickers;
  prepareScan: IosHost["prepareScan"];
  /** Notifications tapped; absent where nothing can be tapped, such as a check's stand-in host. */
  taps?: IosHost["taps"];
  /** Joining an engine by its code (`engine-join.ts`). */
  setupCodes?: SetupCodes;
  /** Files chosen for each draft and not sent yet, kept while the app runs (`attached.ts`). */
  attached: Attached;
  /** Core's store of files a command takes by id, such as Add Bot's bot file. */
  attachments: AttachmentStore;
  /** Question cards' answers so far, kept while the app runs (`question-drafts.ts`). */
  questions: QuestionDrafts;
  /** This phone's own arrangement of Home, per gateway, where the gateway keeps none (`arrangements.ts`). */
  arrangements: Arrangements;
  /** Forgetting a gateway lets go of what this phone read on it, and its folded bots (`reads.ts`). */
  reads: ReadsForget;
  /**
   * The app went to the background, or came back. On an engine its socket closes meanwhile, or the
   * engine counts the phone as connected and notifies no one (docs/design/push.md, 2.4).
   */
  away?: (background: boolean) => void;
  /** Notifications while the app is closed, on an engine in a build that names their sender. */
  push?: Push;
};

/**
 * How long the app waits for the engine's answers before it lets go of its socket in the
 * background: the five seconds Apple's `applicationDidEnterBackground(_:)` has, at most.
 */
export const AWAY_MS = 5_000;

let runtime: Runtime | null = null;
let generation = 0;
const shownListeners = new Set<() => void>();

/** The runtime the app shows: the one it started with, until joining or forgetting an engine. */
export const shownRuntime = {
  get: (): Runtime => startRuntime(),
  subscribe(listener: () => void) {
    shownListeners.add(listener);
    return () => void shownListeners.delete(listener);
  },
};

function show(next: Runtime) {
  runtime = next;
  for (const listener of [...shownListeners]) listener();
}

const NOTHING_KEPT: KeyValueStore = {
  get: async () => null,
  set: async () => {},
  delete: async () => {},
};

/**
 * The app's one client: on the engine the Simulator's environment names, else on the engine
 * session this phone joined, else an idle one until a code joins it to an engine.
 */
export function startRuntime(): Runtime {
  if (runtime) return runtime;
  removeLegacyConversationSettings();
  const ios = createIosHost();
  const saved = ios.devEngine ? null : ios.engineSessions.read();
  // A saved engine is dialled only at a host a link could give it now.
  const joined = saved && savedEngineUrl(saved.host, ios.simulator) !== null ? saved : null;
  runtime = createRuntime(ios, ios.devEngine ?? (joined && { joined }));
  return runtime;
}

function createRuntime(
  ios: IosHost,
  on: { url: string; credential: string } | { joined: EngineSession } | null,
): Runtime {
  const devEngine = on && "credential" in on ? on : null;
  const joined = on && "joined" in on ? on.joined : null;
  const engineAt = devEngine?.url ?? (joined && engineUrl(joined.host));
  const { simulator, secrets, shareFile, previews, pickers, prepareScan, taps } = ios;
  // Files a message is about to take, read into core's store as it is sent (`attached.ts`), to the
  // engine's limits and in its words.
  const attachments = new AttachmentStore({ newId: ios.randomId, ...ENGINE_ATTACHMENTS });
  const { client, session, engine, dials } = engineAt
    ? engineClient(
        ios.createWebSocket,
        engineAt,
        devEngine
          ? { credential: devEngine.credential }
          : { device: { id: joined!.id, token: joined!.token } },
        attachments,
      )
    : { ...noEngine(), engine: null, dials: null };
  // Unsent drafts are kept in the Keychain only for an engine session this phone joined, each under
  // its own item; the Simulator's engine and the app before any engine keep them while it runs.
  const drafts = createDrafts(joined ? ios.keychain : NOTHING_KEPT, client.store, joined?.id);
  // Once the session ended, or is being let go of here, nothing more of it is dialled or kept.
  let ended = false;
  const phoneReads = createReadsForget(READS_STORE);
  // What the phone read, and the bots it folded or unfolded, are kept by the engine's id. They go
  // only after the session itself, and a saved value too damaged to read never holds that up.
  const forgetReads = (engineId: string | null) => {
    try {
      if (engineId !== null) phoneReads.forget(engineId);
    } catch {
      // Left as it is, rather than written over.
    }
  };
  /** This runtime's client goes, after `drop`; a session it joined is revoked where it can be. */
  const letGo = async (drop: () => Promise<void>) => {
    ended = true;
    if (engine && dials && joined)
      return forgetEngine(engine, joined.id, drop, dials)
        .catch(async (error: unknown) => {
          // One that failed let go of nothing: the session's own end still clears it then.
          if (client.state.connection.error?.code !== DEVICE_SESSION_ENDED) {
            ended = false;
            throw error;
          }
          // The engine ended it while `drop` was pending, a change the store's listener skipped: no
          // revoke is owed and nothing more is dialled, and `drop` once more says what was let go
          // of (#2242).
          dials(0);
          await drop();
          engine.stop();
        })
        .then(() => {
          void drafts.forget().catch(() => {});
        });
    await drop();
    client.stop();
  };
  // A session the engine ended goes from the Keychain at once: no launch dials with it again.
  if (engine && dials && joined)
    client.store.subscribe(() => {
      if (ended || client.state.connection.error?.code !== DEVICE_SESSION_ENDED) return;
      ended = true;
      dials(0);
      keepMachine(READS_STORE, joined.id, null);
      void ios.engineSessions.forget().catch(() => {});
      void drafts.forget().catch(() => {});
      forgetReads(client.state.connection.gatewayId);
    });
  // The name the machine gives in each hello is kept for the next launch (`kept-machine.ts`).
  let keptName = joined && keptMachine(READS_STORE, joined.id);
  if (engine && joined)
    client.store.subscribe(() => {
      const { status, computer } = client.state.connection;
      if (ended || status !== "connected" || !computer || computer === "this computer") return;
      if (computer === keptName) return;
      keptName = computer;
      keepMachine(READS_STORE, joined.id, computer);
    });
  // A code read on either moves the app onto the engine session it is redeemed for.
  const join: EngineJoin = {
    open: ios.createWebSocket,
    deviceModel: ios.deviceModel,
    loopback: ios.simulator,
    learn: (code) => secrets.learn(ENGINE_CODE, code),
    joined: async (at, device, name) => {
      const next = { host: at, ...device, name };
      // The session this one replaces is revoked as Forget revokes it; the new one is kept.
      await letGo(() => ios.engineSessions.save(next));
      show(createRuntime(ios, { joined: next }));
    },
  };
  // From before the first connect, so every read of a task's history is stamped.
  const reads = historyStamps({ getState: client.store.get, subscribe: client.store.subscribe });
  const push = engine && ios.push ? createPush(ios.push, engine, READS_STORE) : null;
  if (push) {
    let connectedAt = client.state.connection.connectedAt;
    client.store.subscribe(() => {
      const { status, connectedAt: at } = client.state.connection;
      if (status !== "connected" || at === connectedAt) return;
      connectedAt = at;
      push.connected();
    });
  }
  // A chat and Search can hold one task at once (`holds.ts`).
  const holds = countedHolds((command) => session.apply(command));
  const send: Runtime["send"] = async <C extends BridgeCommand>(
    command: C,
    current?: () => boolean,
  ): Promise<BridgeResultFor<C>> => {
    if (command.type === "readUsage" && current)
      return (await client.readUsage(command, command.stamp, current)) as BridgeResultFor<C>;
    const engineId = engine?.state.connection.gatewayId;
    const result = await holds.apply(command);
    if (command.type === "createTask" && engineId && !ended)
      drafts.started(engineId, command.botId);
    if (command.type === "sendMessage" || command.type === "createTask") push?.sent();
    return result;
  };
  const attached = createAttached(attachments, pickers);
  const questions = createQuestionDrafts(client.store);
  const arrangements = createArrangements(READS_STORE);
  const profilePictures = createStore<readonly ProfilePictureSave[]>([]);
  const inlinePictures = createInlinePictures();
  let previous = client.store.get().connection;
  client.store.subscribe(() => {
    const connection = client.store.get().connection;
    if (
      previous.target !== connection.target ||
      previous.gatewayId !== connection.gatewayId ||
      previous.connectedAt !== connection.connectedAt ||
      previous.status !== connection.status
    )
      inlinePictures.clear();
    previous = connection;
  });
  // Only a socket this let go of is opened again: an engine that refused or ended the session stays.
  let suspended = false;
  /** Stops a close still waiting for what was sent to be answered. */
  let leaving: (() => void) | null = null;
  const away = (background: boolean) => {
    if (!background) {
      leaving?.();
      // A socket opened again tells the engine on its own (`push.connected`).
      push?.foreground(!suspended);
      if (suspended) engine!.retry();
      suspended = false;
      return;
    }
    if (leaving || suspended) return;
    let waits = true;
    const stop = () => {
      waits = false;
      clearTimeout(timer);
      leaving = null;
    };
    const close = () => {
      if (!waits) return;
      stop();
      const { status } = client.state.connection;
      if (ended || status === "error" || status === "disconnected") return;
      engine!.pause();
      suspended = true;
    };
    // A message sent just before leaving is answered first. iOS suspends the app shortly after
    // it goes to the background; what still waits then goes again once when it comes back.
    const timer = setTimeout(close, AWAY_MS);
    leaving = stop;
    void engine!.idle().then(close);
  };
  const shown: Runtime = {
    generation: ++generation,
    threadReads: createStore<readonly string[]>([]),
    inlinePictures,
    profilePictures,
    client,
    session,
    ...(simulator && { simulator: true as const }),
    ...(engine && { engine: true as const, work: engine, away }),
    ...(push && { push }),
    ...(engine &&
      joined && {
        engineSession: {
          computer: keptName ?? machineOf(joined.host),
          host: joined.host,
          name: joined.name,
          // The next runtime is shown once let go of, so a throw in showing it can't undo that.
          forget: async () => {
            const engineId = client.state.connection.gatewayId;
            await letGo(async () => {
              await ios.engineSessions.forget();
              keepMachine(READS_STORE, joined.id, null);
            });
            forgetReads(engineId);
            show(createRuntime(ios, null));
          },
        },
      }),
    send,
    handOver: holds.handOver,
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    readOn: reads.of,
    shareFile,
    previews,
    saves: createSwitchSaves(send, secrets.redact),
    drafts,
    pickers,
    prepareScan,
    taps,
    // Codes join from the welcome screens and from Use another machine; the Simulator's own engine
    // takes none.
    ...(!devEngine && { setupCodes: engineCodes(join) }),
    attached,
    attachments,
    questions,
    arrangements,
    reads: phoneReads,
  };
  if (engineAt) void client.connect({ url: engineAt });
  return shown;
}

/** Give the same screens a runtime on the engine's shape that dials nothing and keeps no draft. */
export function sampleRuntime(base: Runtime, close: () => void): Runtime {
  // A check's launch argument, taken in the Simulator: a person's iPhone ignores it.
  const rowProof = base.simulator === true && Settings.get(SAMPLE_ROW_PROOF_ARG) === "1";
  const { client, session, send, drafts, leave } = createSampleBots(Date.now, rowProof);
  const kept = new Map<string, string>();
  const readsStore: ReadsStore = {
    get: (key) => kept.get(key) ?? null,
    set: (key, value) => {
      kept.set(key, value);
    },
  };
  const unavailable = async (): Promise<never> => {
    throw new Error(SAMPLE_READ_ONLY);
  };
  const pickers: Pickers = {
    camera: unavailable,
    files: unavailable,
    photos: unavailable,
    pasted: () => () => {},
    read: unavailable,
    write: unavailable,
    remove: () => {},
    sweep: () => {},
  };
  const attachments = new AttachmentStore({
    newId: () => {
      throw new Error(SAMPLE_READ_ONLY);
    },
  });
  const { setupCodes: _setupCodes, engineSession: _engineSession, ...shell } = base;
  return {
    ...shell,
    sample: {
      readsStore,
      leave: () => {
        close();
        leave();
        kept.clear();
      },
    },
    client,
    session,
    send,
    engine: true,
    handOver: () => () => {},
    readOn: historyStamps({ getState: client.store.get, subscribe: client.store.subscribe }).of,
    drafts,
    attached: createAttached(attachments, pickers),
    attachments,
    pickers,
    prepareScan: unavailable,
    inlinePictures: createInlinePictures(),
    threadReads: createStore<readonly string[]>([]),
    profilePictures: createStore<readonly ProfilePictureSave[]>([]),
    saves: createSwitchSaves(send, base.redact),
    questions: createQuestionDrafts(client.store),
    arrangements: createArrangements(readsStore),
    reads: createReadsForget(readsStore),
  };
}

export const RuntimeContext = createContext<Runtime | null>(null);

export function useRuntime(): Runtime {
  const value = useContext(RuntimeContext);
  if (!value) throw new Error("the app's runtime is not started");
  return value;
}

/** The client's state, one snapshot per 16 ms at most. */
export function useClawtrateState(): ClawtrateState {
  const { client } = useRuntime();
  const subscribe = useCallback(
    (changed: () => void) => batchSnapshots(client.store.subscribe, changed),
    [client],
  );
  return useSyncExternalStore(subscribe, client.store.get);
}
