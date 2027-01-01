// Every paired machine has its own client, bridge session and unsent work. A screen only
// ever acts through the session that supplied its state.

import {
  AttachmentStore,
  createStore,
  sha256Hex,
  utf8Bytes,
  type BotDeleteOutcome,
  type BridgeCommand,
  type BridgeResultFor,
  type BridgeSession,
  type ClawtrateState,
  type GatewayStamp,
  type WorkFilePlace,
  type KeyValueStore,
  type Store,
  type TranscriptItem,
} from "@clawtrate/core";
import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { Settings } from "react-native";
import type { ShownStamp } from "../../../packages/ui/src/stamp.ts";
import { leavesHere } from "../../../packages/ui/src/gone-chat.ts";
import { createArrangements, type Arrangements } from "./arrangements.ts";
import { createAttached, type Attached } from "./attached.ts";
import { historyStamps, type HandedFileRead } from "./bot-files.ts";
import { createDrafts, type Drafts } from "./drafts.ts";
import { createOpenApps, type OpenApps } from "./open-apps.ts";
import { engineClient, noEngine, watchMachine, type PhoneClient } from "./engine.ts";
import { engineCodes, forgetEngine, type EngineJoin, type SetupCodes } from "./engine-join.ts";
import {
  DEVICE_SESSION_ENDED,
  ENGINE_ATTACHMENTS,
  handedForSave,
  workFileForSave,
  pairedDevicesHost,
  type PairedDevicesHost,
  type EngineClient,
} from "@clawtrate/engine-client";
import { shownComputer } from "../../../packages/engine/src/computer-name.ts";
import { ENGINE_CODE } from "./host/secrets.ts";
import { computerOf, engineUrl, machineOf, savedEngineUrl } from "./engine-link.ts";
import { LAN_NAME, sessionScope, type EngineSession } from "./host/engine-session.ts";
import { createInlinePictures } from "./inline-pictures.ts";
import { documentThumbnails } from "./presentation/document-previews.ts";
import { countedHolds } from "./holds.ts";
import { followWidgets } from "./widgets.ts";
import { canStartActivity, createPush, type Push } from "./push.ts";
import type { MarkEngine } from "./own-mark.ts";
import { answerApproval } from "./approval-answers.ts";
import { createIosHost, type IosHost } from "./host/index.ts";
import type { Pickers } from "./host/pickers.ts";
import type { NoticeAnswer } from "./host/push.ts";
import type { DocumentPreviews } from "./host/preview.ts";
import type { ShareFile } from "./host/share.ts";
import { READS_STORE, removeLegacyConversationSettings } from "./reads-store.ts";
import { keepMachine, keptMachine, keptWithApp } from "./kept-machine.ts";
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
  work?: Pick<EngineClient, "follow" | "unfollow" | "loadEarlier" | "record" | "bot" | "onShell">;
  /**
   * The session this phone joined the engine by, with a code (`engine-join.ts`), and what the
   * computer is called until the engine says its name: its host.
   */
  engineSession?: {
    computer: string;
    named: boolean;
    /** Its engine runs only while Clawtrate is open on the computer, as it last said. */
    withApp?: boolean;
    host: string;
    name: string;
    engineId?: string;
    forget(replacement?: EngineSession, saved?: (session: EngineSession) => void): Promise<void>;
  };
  machines?: Store<readonly Runtime[]>;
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
  /** On an engine, a bot's file read a piece at a time, for Save alone: one of any size it sends. */
  handedFile?: HandedFileRead;
  workFile?: (stamp: GatewayStamp, file: WorkFilePlace) => ReturnType<typeof workFileForSave>;
  /** iOS has adding to Photos off for the app. Asks nothing. */
  photosOff: () => boolean;
  previews: DocumentPreviews;
  inlinePictures: ReturnType<typeof createInlinePictures>;
  /** The device switches' saves, kept while the app runs (`switch-saves.ts`). */
  saves: SwitchSaves;
  /** Unsent drafts, per task on each gateway, kept across launches (`drafts.ts`). */
  drafts: Drafts;
  /** The apps open here, and what waits in them (`open-apps.ts`). */
  openApps: OpenApps;
  /** The system's pickers for "+" (`host/pickers.ts`). */
  pickers: Pickers;
  prepareScan: IosHost["prepareScan"];
  /** Notifications tapped; absent where nothing can be tapped, such as a check's stand-in host. */
  taps?: IosHost["taps"];
  shortcuts?: IosHost["shortcuts"];
  /** Files opened in Clawtrate from another app; absent where none can be, as for `taps`. */
  opened?: IosHost["opened"];
  /** Approvals answered from their notifications, where they can be (`host/push.ts`). */
  answers?: IosHost["answers"];
  /**
   * Answers an approval on this engine from its notification (`approval-answers.ts`), with a socket
   * let go of in the background opened again for it: the words of a note when it couldn't.
   */
  answer?: (notice: NoticeAnswer) => Promise<string | null>;
  /** Joining an engine by its code (`engine-join.ts`). */
  setupCodes?: SetupCodes;
  /** Files chosen for each draft and not sent yet, kept while the app runs (`attached.ts`). */
  attached: Attached;
  /** Core's store of files a command takes by id, such as Add Bot's bot file. */
  attachments: AttachmentStore;
  questions: Drafts["questions"];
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
  /** This iPhone marked as the owner's own there, on an engine it joined (`own-mark.ts`). */
  ownMark?: MarkEngine;
  pairedDevices?: Pick<PairedDevicesHost, "list" | "rename" | "remove">;
};

/**
 * How long the app waits for the engine's answers before it lets go of its socket in the
 * background: the five seconds Apple's `applicationDidEnterBackground(_:)` has, at most.
 */
export const AWAY_MS = 5_000;
/**
 * How long a Wi-Fi session's first dial after a start or a drop may go unanswered while there is
 * another way to its computer (#5351): then the other way is tried, not only after the system
 * gives the dial up.
 */
export const OTHER_WAY_MS = 5_000;

let runtime: Runtime | null = null;
let generation = 0;
const machines = createStore<readonly Runtime[]>([]);
/** The computer whose ended session just left the list, until the app has said so. */
export const lostMachine = createStore<Runtime | null>(null);
let arrangements: Arrangements;
const phoneReads = createReadsForget(READS_STORE);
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

export function startRuntime(): Runtime {
  if (runtime) return runtime;
  removeLegacyConversationSettings();
  const ios = createIosHost();
  arrangements = createArrangements(READS_STORE);
  if (ios.devEngine) return (runtime = createRuntime(ios, ios.devEngine));
  const sessions = ios.engineSessions
    .read()
    .filter(({ host }) => savedEngineUrl(host, ios.simulator) !== null);
  // Kept files of sessions this phone no longer has, as after a restore from a backup, go.
  ios.pickers.keptFolders(sessions.map(keptFolder));
  if (ios.widgets) {
    const paired = new Set(sessions.map(({ engineId }) => engineId));
    for (const id of ios.widgets.storedEngines())
      if (!paired.has(id)) void ios.widgets.forget(id).catch(() => {});
  }
  const saved = sessions.map((joined) => createRuntime(ios, { joined }));
  machines.set(saved);
  return (runtime = saved[0] ?? createRuntime(ios, null));
}

/** The folder a session's drafts keep their files' copies in (`Pickers.keep`). */
const keptFolder = (joined: EngineSession) => sha256Hex(utf8Bytes(sessionScope(joined)));

function addMachine(ios: IosHost, joined: EngineSession, replaced?: Runtime) {
  const next = createRuntime(ios, { joined });
  const saved = machines.get();
  machines.set(
    replaced && saved.includes(replaced)
      ? saved.map((each) => (each === replaced ? next : each))
      : [...saved, next],
  );
  show(next);
}

function removeMachine(ios: IosHost, removed: Runtime) {
  const left = machines.get().filter((each) => each !== removed);
  machines.set(left);
  if (runtime === removed) show(left[0] ?? createRuntime(ios, null));
}

function createRuntime(
  ios: IosHost,
  on: { url: string; credential: string } | { joined: EngineSession } | null,
): Runtime {
  const devEngine = on && "credential" in on ? on : null;
  const joined = on && "joined" in on ? on.joined : null;
  const engineAt = devEngine?.url ?? (joined && engineUrl(joined.host));
  const { simulator, secrets, shareFile, previews, pickers, prepareScan, taps, opened, answers } =
    ios;
  // Files a message is about to take, read into core's store as it is sent (`attached.ts`), to the
  // engine's limits and in its words.
  const attachments = new AttachmentStore({ newId: ios.randomId, ...ENGINE_ATTACHMENTS });
  // A Wi-Fi session dials the way that last answered and, after a dial there went unanswered, the
  // other: its computer's own name on the local network with the same port, or the address kept
  // beside that name (#5351). Either goes through the pinned socket, which checks the key before
  // the hello: neither lets in another key.
  const wifi =
    joined?.pin === undefined ? null : { kept: joined, dialled: joined.host, unanswered: 0 };
  const dial = (url: string) => {
    if (!wifi) return ios.createWebSocket(url);
    const { host, address, lanName, pin } = wifi.kept;
    const other = address ?? (lanName && lanName + host.slice(computerOf(host).length));
    const ways = other && other !== host ? [host, other] : [host];
    const tried = wifi.unanswered++;
    wifi.dialled = ways[tried % ways.length]!;
    const socket = ios.createWebSocket(engineUrl(wifi.dialled), pin);
    // Only the first is cut short: a computer slower than that by either way still answers later.
    if (tried === 0 && ways.length > 1)
      setTimeout(() => {
        if (socket.readyState === 0) socket.close();
      }, OTHER_WAY_MS);
    return socket;
  };
  /**
   * A welcome keeps the way it came by, and the name as its `lan` says it: a welcome without
   * `lan` says nothing of it, and one from an engine before the name says there is none. The
   * address stays beside a name that answered, the way back once the name changes.
   */
  const keepWay = (lan: EngineClient["lan"]) => {
    if (!wifi) return;
    wifi.unanswered = 0;
    const { lanName: was, address = wifi.kept.host, ...rest } = wifi.kept;
    const lanName = lan ? lan.name : was;
    const named = lanName !== undefined && LAN_NAME.test(lanName) && { lanName };
    const beside = address !== wifi.dialled && { address };
    const next = { ...rest, host: wifi.dialled, ...named, ...beside };
    if (next.host === wifi.kept.host && next.lanName === was && next.address === wifi.kept.address)
      return;
    void ios.engineSessions.save(next, wifi.kept).catch(() => {});
    wifi.kept = next;
  };
  const { client, session, engine, dials } = engineAt
    ? engineClient(
        dial,
        engineAt,
        devEngine
          ? { credential: devEngine.credential }
          : { device: { id: joined!.id, token: joined!.token }, engineId: joined!.engineId },
        attachments,
        ios.widgets !== undefined,
      )
    : { ...noEngine(), engine: null, dials: null };
  // Unsent drafts are kept in the Keychain only for an engine session this phone joined, each under
  // its own item; the Simulator's engine and the app before any engine keep them while it runs.
  const scope = joined ? sessionScope(joined) : undefined;
  // A session can end during a failed replacement while its drafts still belong to this scope.
  let kept = joined?.kept ?? (joined && { id: joined.id, legacy: !joined.engineId });
  const drafts = createDrafts(
    joined ? ios.keychain : NOTHING_KEPT,
    client.store,
    scope,
    secrets.redact,
  );
  // Files chosen for a draft go with it: kept with it across launches where it is, their copies in
  // a folder of this session's own.
  const attached = createAttached(
    attachments,
    pickers,
    joined
      ? {
          drafts,
          pickers,
          folder: keptFolder(joined),
          device: ios.deviceModel()?.startsWith("iPad") ? "iPad" : "iPhone",
        }
      : { drafts },
  );
  // Once the session ended, or is being let go of here, nothing more of it is dialled or kept.
  let ended = false;
  // What the phone read, the bots it folded or unfolded, and the bots' names its notifications show
  // are kept by the engine's id. They go only after the session itself, and a saved value too
  // damaged to read never holds that up.
  const forgetKept = (engineId: string | null) => {
    if (engineId === null) return push?.stop();
    push?.forget(engineId);
    void clearWidgets(engineId).catch(() => {});
    try {
      phoneReads.forget(engineId);
    } catch {
      // Left as it is, rather than written over.
    }
  };
  /** This runtime's client goes, after `drop`; a session it joined is revoked where it can be. */
  const letGo = async (drop: () => Promise<void>) => {
    ended = true;
    if (engine && dials && joined)
      // A computer that wasn't told would keep sending this phone's alerts.
      return forgetEngine(engine, joined.id, drop, dials, () => push?.renew()).catch(
        async (error: unknown) => {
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
        },
      );
    await drop();
    client.stop();
  };
  // A session the engine ended goes from the Keychain at once: no launch dials with it again.
  if (engine && dials && joined)
    client.store.subscribe(() => {
      if (ended || client.state.connection.error?.code !== DEVICE_SESSION_ENDED) return;
      ended = true;
      dials(0);
      // A session the Keychain kept stays listed: its ended screen's Forget deletes it again, and
      // says so if that fails too. Its name stays until then, for a relaunch to call it by.
      void ios.engineSessions
        .forget(joined)
        .then(() => {
          keepMachine(READS_STORE, scope!, null);
          if (machines.get().length > 1) {
            removeMachine(ios, shown);
            lostMachine.set(shown);
          }
        })
        .catch(() => {
          // The list's own subscription below skips an ended machine.
          if (machines.get().includes(shown)) machines.set([...machines.get()]);
        });
      kept = null;
      void drafts.forget().catch(() => {});
      void openApps.forget().catch(() => {});
      attached.forget();
      forgetKept(client.state.connection.gatewayId ?? joined.engineId ?? null);
    });
  // The name the machine gives in each hello is kept for the next launch (`kept-machine.ts`), and
  // a Wi-Fi session's way there with each welcome (`keepWay`).
  let keptName = joined && keptMachine(READS_STORE, scope!);
  let withApp = joined !== null && keptWithApp(READS_STORE, scope!);
  let welcomes = client.state.connection.hello;
  if (engine && joined)
    client.store.subscribe(() => {
      const { status, gatewayName, hello } = client.state.connection;
      if (ended || status !== "connected") return;
      const was = withApp;
      if (hello !== welcomes) {
        welcomes = hello;
        keepWay(engine.lan);
        withApp = engine.withApp;
      }
      // A welcome may leave the computer out: what it says is then kept with the last name.
      const name = gatewayName ?? keptName;
      if (!name || (name === keptName && withApp === was)) return;
      keptName = name;
      keepMachine(READS_STORE, scope!, name, withApp);
    });
  // A fresh code for the same engine replaces just its old session.
  const join: EngineJoin = {
    open: ios.createWebSocket,
    deviceModel: ios.deviceModel,
    loopback: ios.simulator,
    learn: (code) => secrets.learn(ENGINE_CODE, code),
    joined: async (at, device, name, engineId, pin, saved, said) => {
      const next = {
        host: at,
        id: device.id,
        token: device.token,
        name,
        engineId,
        ...(pin !== undefined && { pin }),
      };
      const previous = machines
        .get()
        .find(
          (each) =>
            (each.engineSession?.engineId ?? each.client.state.connection.gatewayId) === engineId,
        );
      // The app's own engine can close before the session's first welcome: its name is kept now.
      const keep = (session: EngineSession) => {
        saved();
        const under = sessionScope(session);
        const computer = said.computer ?? keptMachine(READS_STORE, under);
        if (computer) keepMachine(READS_STORE, under, computer, said.withApp);
      };
      if (previous) return previous.engineSession!.forget(next, keep);
      await ios.engineSessions.save(next);
      keep(next);
      addMachine(ios, next, ended ? shown : undefined);
    },
  };
  // From before the first connect, so every read of a task's history is stamped.
  const reads = historyStamps({ getState: client.store.get, subscribe: client.store.subscribe });
  const push =
    engine && ios.push ? createPush(ios.push, engine, READS_STORE, joined?.engineId) : null;
  const widgetWrites =
    engine &&
    ios.widgets &&
    followWidgets(
      engine,
      ios.widgets,
      () => ended,
      (botId) =>
        !push || canStartActivity(push.device.get(), push.choices.get(), botId, Date.now()),
      ios.widgetSample,
    );
  async function clearWidgets(engineId: string) {
    await widgetWrites?.();
    await ios.widgets?.forget(engineId);
  }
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
    const leaves =
      command.type === "archiveTask" || command.type === "deleteTask"
        ? command.key
        : command.type === "deleteBot"
          ? command.botId
          : null;
    const stays = leaves !== null && engineId ? leavesHere(engineId, [leaves]) : null;
    const result = await holds.apply(command).catch((error: unknown) => {
      stays?.();
      throw error;
    });
    if (command.type === "deleteBot") {
      const outcome = result as BotDeleteOutcome;
      const listed = outcome.kind === "unconfirmed" && outcome.listed === true;
      if (listed || ["not-sent", "unread", "changed"].includes(outcome.kind)) stays?.();
    }
    if (command.type === "createTask" && engineId && !ended)
      drafts.started(engineId, command.botId);
    if (command.type === "sendMessage" || command.type === "createTask") push?.sent();
    return result;
  };
  const openApps = createOpenApps(joined ? ios.keychain : NOTHING_KEPT, client, send, scope);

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
      // iOS stops the timers with the app: a close that is due comes first, so what it cuts off
      // goes again as any.
      leaving?.();
      // The Keychain refuses writes while the phone is locked; what it refused then goes again.
      void drafts.reload().catch(() => {});
      void openApps.reload().catch(() => {});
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
    const since = Date.now();
    leaving = () => (Date.now() - since < AWAY_MS ? stop() : close());
    // The files of one just sent are read before anything of it goes.
    void attached
      .handedOver()
      .then(() => engine!.idle())
      .then(close);
  };
  const shown: Runtime = {
    generation: ++generation,
    threadReads: createStore<readonly string[]>([]),
    inlinePictures,
    profilePictures,
    client,
    session,
    ...(simulator && { simulator: true as const }),
    ...(engine && {
      engine: true as const,
      work: engine,
      workFile: (stamp, file) => workFileForSave(engine, stamp, file),
      handedFile: (stamp, taskId, fileId) => handedForSave(engine, stamp, taskId, fileId),
      away,
      answer: (notice: NoticeAnswer) => {
        if (suspended) {
          suspended = false;
          engine.retry();
        }
        return answerApproval({ client, work: engine, send }, notice);
      },
    }),
    ...(push && { push }),
    ...(engine &&
      joined && {
        ownMark: engine,
        pairedDevices: pairedDevicesHost(() =>
          ended ? null : { client: engine, self: joined.id },
        ),
        machines,
        engineSession: {
          ...(joined.engineId && { engineId: joined.engineId }),
          get computer() {
            return keptName ? shownComputer(keptName) : machineOf(this.host);
          },
          get named() {
            return keptName !== null;
          },
          get withApp() {
            return withApp;
          },
          get host() {
            return wifi?.kept.host ?? joined.host;
          },
          name: joined.name,
          // The next runtime is shown once let go of, so a throw in showing it can't undo that.
          forget: async (replacement, saved) => {
            const engineId = joined.engineId ?? client.state.connection.gatewayId;
            if (replacement) {
              if (!engineId || replacement.engineId !== engineId)
                throw new Error("This is another computer.");
              const next = kept ? { ...replacement, kept } : replacement;
              await letGo(async () => {
                if (next.kept)
                  await Promise.all([drafts.saveBeforePairing(), openApps.saveBeforePairing()]);
                await ios.engineSessions.save(next, joined);
                saved?.(next);
              });
              // A late answer on the old connection must not overwrite the new session's work.
              await Promise.all([drafts.handOver(), openApps.handOver()]);
              // A fresh pairing code can belong to another person on the same engine.
              push?.forget(engineId);
              await clearWidgets(engineId);
              return addMachine(ios, next, shown);
            }
            await letGo(() => ios.engineSessions.forget(joined));
            void drafts.forget().catch(() => {});
            void openApps.forget().catch(() => {});
            attached.forget();
            keepMachine(READS_STORE, scope!, null);
            forgetKept(engineId);
            documentThumbnails.clear();
            if (machines.get().length === 1) await ios.forgetOpened();
            removeMachine(ios, shown);
          },
        },
      }),
    send,
    handOver: holds.handOver,
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
    readOn: reads.of,
    shareFile,
    photosOff: ios.photosOff,
    previews,
    saves: createSwitchSaves(send, secrets.redact),
    drafts,
    openApps,
    pickers,
    prepareScan,
    taps,
    shortcuts: ios.shortcuts,
    opened,
    answers,
    // Codes join from the welcome screens and from Use another machine; the Simulator's own engine
    // takes none.
    ...(!devEngine && { setupCodes: engineCodes(join) }),
    attached,
    attachments,
    questions: drafts.questions,
    arrangements,
    reads: phoneReads,
  };
  if (joined) {
    const refresh = () => {
      if (machines.get().includes(shown)) machines.set([...machines.get()]);
    };
    push?.waiting.subscribe(refresh);
    let before = client.state.connection;
    client.store.subscribe(() => {
      const after = client.state.connection;
      if (after === before || ended) return;
      before = after;
      refresh();
    });
  }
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
    keep: () => {
      throw new Error(SAMPLE_READ_ONLY);
    },
    kept: () => [],
    keptFolders: () => {},
    remove: () => {},
    sweep: () => {},
  };
  const attachments = new AttachmentStore({
    newId: () => {
      throw new Error(SAMPLE_READ_ONLY);
    },
  });
  const {
    setupCodes: _setupCodes,
    engineSession: _engineSession,
    ownMark: _ownMark,
    pairedDevices: _pairedDevices,
    ...shell
  } = base;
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
    questions: drafts.questions,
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

/**
 * Leading+trailing coalescing of store updates: an idle transition delivers at once (0 ms) so
 * chat opens and snapshots never wait a frame, while high-frequency bursts stay capped at 16 ms.
 */
export function throttleSnapshots(
  subscribe: (listener: () => void) => () => void,
  onChange: () => void,
  intervalMs = 16,
): () => void {
  let last = -Infinity;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (!pending) return;
    pending = false;
    last = Date.now();
    onChange();
  };
  const stop = subscribe(() => {
    const now = Date.now();
    if (timer === null && now - last >= intervalMs) {
      last = now;
      onChange();
      return;
    }
    pending = true;
    if (timer === null) timer = setTimeout(flush, Math.max(0, intervalMs - (now - last)));
  });
  return () => {
    stop();
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pending = false;
  };
}

/** The client's state, immediate when idle and one snapshot per 16 ms at most during bursts. */
export function useClawtrateState(): ClawtrateState {
  const { client } = useRuntime();
  const subscribe = useCallback(
    (changed: () => void) => throttleSnapshots(watchMachine(client.store), changed),
    [client],
  );
  return useSyncExternalStore(subscribe, client.store.get);
}
