// The app on an engine: the engine's client and its session, chosen once at start (`runtime.ts`),
// or before any engine an idle client that dials nothing. What the screens call on core's client directly is sent here as its bridge
// command, which the session answers or refuses, answered from the engine's client
// (`engine-profile.ts`), or refused at once when it has none.

import {
  createStore,
  initialState,
  threadLinkMarkdown,
  type AttachmentStore,
  type BridgeCommand,
  type BridgeResultFor,
  type BridgeSession,
  type ClawtrateState,
  type GatewayStamp,
  type LinkedThread,
  type OutgoingAttachment,
  type UsageBusy,
  type UsageReport,
} from "@clawtrate/core";
import {
  createEngineClient,
  createEngineSession,
  DEVICE_SESSION_ENDED,
  ENGINE_SEND_LIMITS,
  NotAvailable,
  type EngineClient,
  type EngineSocket,
  type HostClient,
  type PairedDevice,
} from "@clawtrate/engine-client";
import { shownComputer } from "../../../packages/engine/src/computer-name.ts";
import { engineProfile, type ProfileReads, type Shown } from "./engine-profile.ts";

/** What the app calls on its client, apart from the session's commands. */
export type PhoneClient = HostClient &
  ProfileReads & {
    readProfileSkillFile(botId: string, stamp: GatewayStamp, path: string): Promise<Shown>;
    readComposerMenu(
      key: string | null,
      trigger: "/" | "@",
      query?: string,
    ): Promise<BridgeResultFor<Extract<BridgeCommand, { type: "readComposerMenu" }>>>;
    linkTasks(keys: readonly string[]): LinkedThread[];
    peekTakeBack(
      key: string,
      messageId: string,
    ): { text: string; attachments: OutgoingAttachment[] };
    readUsage(
      request: Omit<Extract<BridgeCommand, { type: "readUsage" }>, "type" | "stamp">,
      stamp?: GatewayStamp,
      current?: () => boolean,
    ): Promise<UsageReport | UsageBusy>;
  };

// A transcript can show many cards, files and failed runs at once. They share one
// client listener, but each still reads just the snapshot it needs.
type MachineStore = PhoneClient["store"];
const watchers = new WeakMap<MachineStore, MachineStore["subscribe"]>();

export function watchMachine(store: MachineStore) {
  const existing = watchers.get(store);
  if (existing) return existing;
  const listeners = new Set<(state: ClawtrateState) => void>();
  let stop: (() => void) | undefined;
  const subscribe: MachineStore["subscribe"] = (changed) => {
    stop ??= store.subscribe((state) => {
      for (const listener of [...listeners]) listener(state);
    });
    listeners.add(changed);
    return () => {
      listeners.delete(changed);
      if (!listeners.size) {
        stop?.();
        stop = undefined;
      }
    };
  };
  watchers.set(store, subscribe);
  return subscribe;
}

/** Calls aren't on the phone yet: it sends the engine none of a call's commands. */
const PHONE_NO_CALLS: ReadonlySet<BridgeCommand["type"]> = new Set([
  "startCall",
  "endCall",
  "sendSpoken",
  "heard",
  "callFeedback",
]);

const refuse = (): never => {
  throw new NotAvailable();
};
const refuseRead = async (): Promise<never> => refuse();

/**
 * The links of these tasks, for a chip, from the client's own list: the rule of the engine
 * client's `linkTasks` handler (`LINK_COMMANDS` in its links.ts), whose send checks them again.
 */
export function linkedOn(
  engine: Pick<EngineClient, "state">,
  keys: readonly string[],
): LinkedThread[] {
  const { connection, tasksByBot } = engine.state;
  const engineId = connection.gatewayId;
  if (connection.status !== "connected" || engineId === null) return [];
  const tasks = Object.values(tasksByBot).flat();
  return keys.flatMap((key) => {
    const task = tasks.find((each) => each.key === key);
    if (task === undefined) return [];
    const thread = { link: { gateway: engineId, key }, title: task.title };
    return threadLinkMarkdown(thread.link, thread.title) === null ? [] : [thread];
  });
}

/** A socket that never reaches the network: it closes as soon as it is made. */
function closedSocket(): EngineSocket {
  const socket: EngineSocket = {
    readyState: 3,
    send: () => {},
    close: () => {},
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  setTimeout(() => socket.onclose?.({ code: 1006, reason: "" } as never), 0);
  return socket;
}

/** How long a save waits for the engine's list to show it; then the read after it says what it has. */
export const SETTLE_MS = 10_000;

/** Resolves once `done` holds in the engine's state, or after `SETTLE_MS` with no change. */
export function settled(engine: Pick<PhoneClient, "store">, done: () => boolean): Promise<void> {
  if (done()) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe = () => {};
    const stop = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const timer = setTimeout(stop, SETTLE_MS);
    unsubscribe = engine.store.subscribe(() => {
      if (done()) stop();
    });
  });
}

/** The engine refused this client (its version, or its key), and not because its session ended. */
function refused(engine: EngineClient): boolean {
  const { status, error } = engine.state.connection;
  return status === "error" && error?.code !== DEVICE_SESSION_ENDED;
}

/**
 * The engine at `url` alone hears the credential, the owner's or a device session's: a connect to
 * any other address, typed or saved, is refused before the engine's client sees it. `dials` limits
 * how many more times the client may dial, from when a session is let go (`forgetEngine`). A
 * message's files are held in `attachments`, made with the engine's limits (`ENGINE_ATTACHMENTS`).
 */
export function engineClient(
  open: (url: string) => EngineSocket,
  url: string,
  as: { credential: string } | { device: PairedDevice; engineId?: string | undefined },
  attachments: AttachmentStore,
  showsWidgets = false,
): {
  client: PhoneClient;
  session: BridgeSession;
  engine: EngineClient;
  dials: (left: number | null) => number | null;
} {
  let left: number | null = null;
  const gated = (address: string) => {
    if (left === null) return open(address);
    if (left <= 0) return closedSocket();
    left -= 1;
    return open(address);
  };
  const engine = createEngineClient({
    open: gated,
    ...as,
    // The composer checks a message against the limits `attachments` holds files to.
    fileLimits: ENGINE_SEND_LIMITS,
    shownComputer,
    // The approval card lists the files a bot asks to send another bot.
    showsFiles: true,
    // The approval card shows the whole draft a bot asks to save in Gmail.
    showsDrafts: true,
    showsWidgets,
    // A computer's page shows the code that marks this iPhone as the owner's own (`own-mark.ts`).
    showsMarkCode: true,
    // A message pressed behind one still sending shows at once as waiting (#4719).
    holdsQueued: true,
    // Said after each welcome: only a device on another computer may let a new one in.
    here: false,
    showsServiceWaits: true,
    showsWorkspaces: true,
    // On a slow connection the newest chats open before the rest of a long list came.
    showsPartList: true,
    // Keep recently visited chats ready for instant reopening via incremental `after` follow.
    cacheClosedTasks: 16,
    // A connection that dies but looks open, after a network change, is let go and dialled again
    // instead of waiting for its close; a message cut off by it goes again then (#5864).
    liveness: true,
  });
  // A saved address can come to point at another machine. Never publish its welcome
  // to the session, even if it accepts the same device credential.
  if ("device" in as) {
    let expected = as.engineId;
    engine.store.subscribe(({ connection }) => {
      if (connection.status !== "connected" || !connection.gatewayId) return;
      expected ??= connection.gatewayId;
      if (connection.gatewayId === expected) return;
      engine.disconnect();
      engine.store.update((state) => ({
        ...state,
        connection: {
          ...state.connection,
          status: "error",
          error: {
            code: "WRONG_ENGINE",
            message: "A different machine answered at this address.",
            hint: null,
          },
        },
      }));
    });
  }
  const engineSession = createEngineSession(engine, { attachments, retryRoutineStarts: true });
  const elsewhere = (command: BridgeCommand) =>
    (command.type === "connect" && command.url !== url) || PHONE_NO_CALLS.has(command.type);
  const session: BridgeSession = {
    ...engineSession,
    apply: async (command) => {
      if (elsewhere(command)) throw new NotAvailable();
      // A refused client keeps no address, so its `retry` dials nothing: Try again dials this engine
      // afresh, with what it was let in with, and the retry after it finds that dial under way. A
      // session the engine ended is never dialled again.
      if (command.type === "retry" && refused(engine)) await engine.connect({ url });
      const answer = await engineSession.apply(command);
      // The engine answers a change before its list of bots shows it: the read after a fast
      // switch's save is taken once the list does, so it reads what was saved.
      if (command.type === "setBotFastMode")
        await settled(engine, () => engine.bot(command.botId)?.fast === command.on);
      return answer;
    },
  };
  const client: PhoneClient = {
    store: engine.store,
    get state() {
      return engine.state;
    },
    start: (options) => engine.start(options),
    stop: () => engine.stop(),
    connect: async (options) => {
      if (options.url !== url) refuse();
      return engine.connect(options);
    },
    savedSettings: () => engine.savedSettings(),
    readComposerMenu: (key, trigger, query) =>
      session.apply({ type: "readComposerMenu", key, trigger, ...(query ? { query } : {}) }),
    readUsage: ({ botId, period, timeZone, detail }, stamp) =>
      session.apply({
        type: "readUsage",
        botId,
        period,
        timeZone,
        detail,
        ...(stamp && { stamp }),
      }),
    ...engineProfile(engine),
    // A skill's text is its card on the engine (`bot.skill`): no file of it is read by path.
    readProfileSkillFile: refuseRead,
    linkTasks: (keys) => linkedOn(engine, keys),
    // The engine has no command for it.
    peekTakeBack: refuse,
  };
  return {
    client,
    session,
    engine,
    dials: (dials) => {
      const before = left;
      left = dials;
      return before;
    },
  };
}

/**
 * The app before it joined an engine: its state stays idle, nothing is dialled, and every command
 * is refused. Only the welcome screens show on it.
 */
export function noEngine(): { client: PhoneClient; session: BridgeSession } {
  const store = createStore<ClawtrateState>(initialState);
  const client: PhoneClient = {
    store,
    get state() {
      return store.get();
    },
    start: async () => {},
    stop: () => {},
    connect: refuseRead,
    savedSettings: async () => null,
    refreshProfileBot: refuseRead,
    readProfileSettings: refuseRead,
    readProfileInstruction: refuseRead,
    readProfileSkills: refuseRead,
    readProfileSkillCard: refuseRead,
    readProfileSkillFile: refuseRead,
    readProfileModel: refuseRead,
    readComposerMenu: refuseRead,
    readUsage: refuseRead,
    linkTasks: () => [],
    peekTakeBack: refuse,
  };
  const session: BridgeSession = {
    apply: refuseRead,
    openTasks: () => new Set(),
    dispose: () => {},
  };
  return { client, session };
}
