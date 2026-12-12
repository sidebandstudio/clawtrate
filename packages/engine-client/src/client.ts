// The one owner of the connection to an engine: it says hello, follows the shell and the open
// tasks, folds what comes into the state, and after a drop reconnects and follows again from the
// sequences it holds. Every command carries an id, so one whose answer was lost is sent again once.
import {
  createStore,
  initialState,
  MAX_HISTORY_ITEMS,
  randomId,
  type ClawtrateState,
  type ConnectionSettings,
  type ConnectOptions,
  type SendLimits,
  type Store,
  type Transcript,
} from "@clawtrate/core";
import {
  ENGINE_PROTOCOL,
  isDeviceName,
  type BotPurged,
  type ClientFrame,
  type DevicePaired,
  type Payload,
  type ShellBot,
  type ShellSubscription,
} from "@clawtrate/engine/wire";
import { retryWait, SYSTEM_CLOCK, type EngineClock } from "./clock.ts";
import { DEVICE_NAME_ERROR, refusal, welcomed } from "./fold/connection.ts";
import {
  applyEvents,
  applyLive,
  fromSnapshot,
  withEarlier,
  type EarlierPage,
  type TaskRecord,
} from "./fold/record.ts";
import { foldAccounts } from "./fold/accounts.ts";
import { foldShell } from "./fold/shell.ts";
import { foldUsage } from "./fold/usage.ts";
import { loadingTranscript, transcriptOf } from "./fold/transcript.ts";
import type { HostClient } from "./host.ts";
import { OutcomeUnknownError } from "./errors.ts";
import { createBotPictures, type PictureRead } from "./pictures.ts";
import { keepRoutines } from "./commands/routines.ts";
import { createRequests, type Committed } from "./requests.ts";
import { decodeServerFrame, OPEN, type EngineSocket } from "./socket.ts";

/** A device session's id and the token it says hello with: the app keeps them in its own safe store. */
export interface PairedDevice {
  id: string;
  token: string;
}

export type EngineClientOptions = {
  /** A socket with the browser's shape, open on `url`. */
  open(url: string): EngineSocket;
  clock?: EngineClock;
  /**
   * False when the host reconnects it: after a drop nothing is dialled until the host calls
   * `connect` or `retry`, and `connect` keeps what waits for an answer and sends it again once on
   * the next welcome, as a reconnect of the client's own does.
   */
  reconnect?: boolean;
  /**
   * What one message may carry, which the screens check before sending (`ENGINE_SEND_LIMITS`): a
   * host whose attachment store holds files to the engine's limits says so. Without it the
   * connection's `sendLimits` stays null, and the screens check the app's own ceilings.
   */
  fileLimits?: SendLimits;
} & (
  | { credential: string }
  /**
   * A one-time code the owner made and this device's name, exchanged for a device session at the
   * first hello; `onPaired` is handed its id and token once, and later hellos say the token.
   */
  | { pair: { code: string; name: string }; onPaired(device: PairedDevice): void }
  /** A device session paired before, as `onPaired` handed it over. */
  | { device: PairedDevice }
);

export interface EngineClient extends HostClient {
  readonly store: Store<ClawtrateState>;
  /**
   * Whether the state published now is news as it happens, which may notify, rather than what a
   * read on connecting, on connecting again or to catch up brought.
   */
  handlingEvent(): boolean;
  suspend(): void;
  /**
   * Lets go of the socket as a drop does, but dials nothing until `retry`: a command that went
   * once is sent again once on the next welcome, under its own id, and one that never went goes
   * then.
   */
  pause(): void;
  /**
   * Resolves once no command, read or call waits for its answer, nor a command for the shell to
   * reach it, and none started after the last one ended.
   */
  idle(): Promise<void>;
  retry(): void;
  disconnect(): void;
  command(kind: string, payload: Payload): Promise<Committed>;
  read(kind: string, payload: Payload): Promise<unknown>;
  call(kind: string, payload: Payload): Promise<unknown>;
  /** Follows a task for one more opener; the first one asks the engine for it. */
  follow(taskId: string): void;
  /** One opener less; the last one stops following it and drops its transcript. */
  unfollow(taskId: string): void;
  /** Reads a followed task again, whole. */
  reload(taskId: string): void;
  /** Joins the page before a followed task's oldest message to what it holds, when there is one. */
  loadEarlier(taskId: string): Promise<void>;
  /** What the client holds of a followed task. */
  record(taskId: string): TaskRecord | undefined;
  /** A bot as the engine's latest shell has it, whatever its status. */
  bot(botId: string): ShellBot | undefined;
  /** The subscriptions as the engine's latest shell has them; null before its first. */
  subscriptions(): readonly ShellSubscription[] | null;
  /** Called after each shell is folded in; what it returns stops that. */
  onShell(listener: () => void): () => void;
  /**
   * Called with each `device.paired` the engine sends: a code was redeemed, named by the `codeId`
   * its `device.code.create` answer carried. Sent only to a client that holds `manage`, while it is
   * connected; what it returns stops that.
   */
  onDevicePaired(listener: (paired: DevicePaired) => void): () => void;
  /**
   * Called with each `bot.purged` the engine sends: a bot deleted for good has gone, with where
   * its folder went. It comes before the shell that no longer lists the bot, and only to a client
   * that holds `manage`, while it is connected; what it returns stops that.
   */
  onBotPurged(listener: (purged: BotPurged) => void): () => void;
}

export function createEngineClient(options: EngineClientOptions): EngineClient {
  const { open, clock = SYSTEM_CLOCK, reconnect = true, fileLimits = null } = options;
  let credential =
    "credential" in options
      ? options.credential
      : "device" in options
        ? options.device.token
        : null;
  let pair = "pair" in options ? options.pair : null;
  /** Whether this client speaks for a device session, not the owner. */
  const device = !("credential" in options);
  const store = createStore<ClawtrateState>(initialState);
  const requests = createRequests(randomId());
  const follows = new Map<string, number>();
  const records = new Map<string, TaskRecord>();
  let bots: readonly ShellBot[] = [];
  let subscriptions: readonly ShellSubscription[] | null = null;
  /** The sequence of the latest shell, and commands waiting for the shell to reach theirs. */
  let shellSequence = 0;
  const shellListeners = new Set<() => void>();
  const pairedListeners = new Set<(paired: DevicePaired) => void>();
  const purgedListeners = new Set<(purged: BotPurged) => void>();
  const reaching = new Set<{ sequence: number; done(): void; fail(error: Error): void }>();
  let address: string | null = null;
  /** The engine this client last spoke to: what it holds is that engine's. */
  let engineId: string | null = null;
  let socket: EngineSocket | null = null;
  let ready = false;
  let attempt = 0;
  let cancelRetry: (() => void) | null = null;
  /** Whether a frame that reports something as it happens is being folded (`handlingEvent`). */
  let live = false;
  /** The shell the engine sends for the follow after a welcome: what it holds, not news. */
  let shellRead = false;
  /** Each task's follows still to be answered: an answer holds what was, not news. */
  const unanswered = new Map<string, number>();

  /** Requests still waiting for their answer, and what waits for none of them (`idle`). */
  let waiting = 0;
  const idleWaiters = new Set<() => void>();
  // A step that follows an answer starts its next request in that answer's continuation: the
  // client is idle only once a turn of the event loop has passed with none started.
  const wake = () => {
    if (waiting > 0) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  };
  const tracked = <T>(work: Promise<T>): Promise<T> => {
    waiting += 1;
    return work.finally(() => {
      waiting -= 1;
      if (waiting === 0) clock.after(0, wake);
    });
  };

  const update = (change: (state: ClawtrateState) => ClawtrateState) => store.update(change);
  const connection = (change: Partial<ClawtrateState["connection"]>) =>
    update((state) => ({ ...state, connection: { ...state.connection, ...change } }));
  const send = (frame: ClientFrame) => socket?.send(JSON.stringify(frame));
  // A picture read changes only its bot.
  const pictures = createBotPictures(
    (botId) => client.read("bot.picture", { botId }) as Promise<PictureRead | null>,
    (botId, avatarUrl) =>
      update((state) => {
        const at = state.bots.findIndex((bot) => bot.id === botId);
        if (at < 0 || state.bots[at]!.avatarUrl === avatarUrl) return state;
        const bots = [...state.bots];
        bots[at] = { ...bots[at]!, avatarUrl };
        return { ...state, bots };
      }),
  );

  const setTranscript = (taskId: string, transcript: Transcript | undefined) =>
    update((state) => {
      const transcripts = { ...state.transcripts };
      if (transcript === undefined) delete transcripts[taskId];
      else transcripts[taskId] = transcript;
      return { ...state, transcripts };
    });
  const setRecord = (taskId: string, record: TaskRecord) => {
    if (records.get(taskId) === record) return;
    records.set(taskId, record);
    const { turnLimitMinutes: limit, connection } = store.get();
    const transcript = transcriptOf(taskId, record, clock.now(), limit);
    // A command an agent's program ran names no host: it ran on the engine's computer.
    setTranscript(
      taskId,
      connection.computer ? { ...transcript, runsOn: connection.computer } : transcript,
    );
  };

  /** A frame's change, folded as news. */
  const asNews = (fold: () => void) => {
    live = true;
    try {
      fold();
    } finally {
      live = false;
    }
  };

  const followFrame = (taskId: string): ClientFrame => {
    unanswered.set(taskId, (unanswered.get(taskId) ?? 0) + 1);
    const held = records.get(taskId);
    return held === undefined
      ? { t: "follow", stream: "task", taskId }
      : { t: "follow", stream: "task", taskId, after: held.sequence };
  };

  const receive = (data: unknown) => {
    const frame = decodeServerFrame(data);
    if (frame === undefined) return;
    switch (frame.t) {
      case "welcome": {
        if (pair !== null && frame.device !== undefined && "pair" in options) {
          pair = null;
          credential = frame.device.token;
          options.onPaired({ ...frame.device });
        }
        ready = true;
        attempt = 0;
        if (engineId !== null && frame.engineId !== engineId) forgetEngine();
        engineId = frame.engineId;
        update((state) => ({
          ...state,
          connection: welcomed(state.connection, frame, clock.now(), fileLimits),
        }));
        shellRead = true;
        pictures.restart();
        unanswered.clear();
        send({ t: "follow", stream: "shell" });
        for (const taskId of follows.keys()) send(followFrame(taskId));
        return requests.resend(send);
      }
      case "refused": {
        address = null;
        const as = pair !== null ? "pairing" : device ? "device" : "owner";
        connection({ status: "error", error: refusal(frame.reason, as), retryAt: null });
        return failAll();
      }
      case "result":
      case "answer":
        return requests.settle(frame);
      case "shell": {
        bots = frame.bots;
        subscriptions = frame.subscriptions;
        shellSequence = frame.sequence;
        for (const wait of reaching) {
          if (wait.sequence > frame.sequence) continue;
          reaching.delete(wait);
          wait.done();
        }
        const { gatewayId, target, connectedAt } = store.get().connection;
        const read = { gatewayId, target, connectedAt };
        const fold = () =>
          update((state) =>
            foldUsage(
              foldAccounts(foldShell(state, frame, read, pictures.urlOf), frame, read, clock.now()),
              frame.subscriptions,
            ),
          );
        if (shellRead) {
          shellRead = false;
          fold();
        } else asNews(fold);
        pictures.follow(frame.bots);
        for (const listener of [...shellListeners]) listener();
        return;
      }
      case "task.snapshot":
        answered(frame.taskId);
        if (follows.has(frame.taskId))
          setRecord(frame.taskId, fromSnapshot(frame, records.get(frame.taskId)));
        return;
      case "task.events":
      case "task.live": {
        // A follow's answer is the catch-up; every other is news.
        const catchUp = frame.t === "task.events" && answered(frame.taskId);
        const held = records.get(frame.taskId);
        if (held === undefined || !follows.has(frame.taskId)) return;
        const fold = () =>
          setRecord(
            frame.taskId,
            frame.t === "task.live" ? applyLive(held, frame) : applyEvents(held, frame.events),
          );
        if (catchUp) fold();
        else asNews(fold);
        return;
      }
      case "device.paired": {
        const { codeId, deviceId, name, pairedAt } = frame;
        for (const listener of [...pairedListeners]) listener({ codeId, deviceId, name, pairedAt });
        return;
      }
      case "bot.purged": {
        const { botId, folder } = frame;
        const purged = { botId, ...(folder !== undefined && { folder }) };
        for (const listener of [...purgedListeners]) listener(purged);
        return;
      }
    }
  };

  /** One follow of the task answered; false when none was waiting. */
  function answered(taskId: string): boolean {
    const waiting = unanswered.get(taskId) ?? 0;
    if (waiting === 0) return false;
    if (waiting === 1) unanswered.delete(taskId);
    else unanswered.set(taskId, waiting - 1);
    return true;
  }

  const dropped = (from: EngineSocket) => {
    if (from !== socket) return;
    socket = null;
    ready = false;
    if (address === null) return;
    requests.dropped();
    if (!reconnect) return connection({ status: "reconnecting", retryAt: null });
    const wait = retryWait(attempt);
    attempt += 1;
    connection({ status: "reconnecting", retryAt: clock.now() + wait });
    cancelRetry = clock.after(wait, () => {
      cancelRetry = null;
      openSocket();
    });
  };

  const openSocket = () => {
    if (address === null) return;
    const opened = open(address);
    socket = opened;
    opened.onopen = () => {
      if (opened !== socket) return;
      const protocol = ENGINE_PROTOCOL;
      send(
        pair === null
          ? { t: "hello", protocol, credential: credential ?? "" }
          : { t: "hello", protocol, pair },
      );
    };
    opened.onmessage = (event: { data: unknown }) => {
      if (opened === socket) receive(event.data);
    };
    opened.onclose = () => dropped(opened);
    opened.onerror = () => {};
  };

  /** Closes the socket this client chose to close: nothing reconnects by itself. */
  const close = () => {
    cancelRetry?.();
    cancelRetry = null;
    const closing = socket;
    socket = null;
    ready = false;
    closing?.close();
    failAll();
  };

  /** The socket goes, as in a drop: what waits is sent again once on the next welcome. */
  const drop = () => {
    cancelRetry?.();
    cancelRetry = null;
    const closing = socket;
    socket = null;
    ready = false;
    closing?.close();
    requests.dropped();
  };

  /** The connection ended for good: what waits on an answer, or on the shell, will never know. */
  const failAll = () => {
    requests.fail();
    for (const wait of reaching) wait.fail(new OutcomeUnknownError());
    reaching.clear();
  };

  /** Another engine at the same address: nothing held of the old one stays, or is sent to it. */
  const forgetEngine = () => {
    requests.forget();
    for (const wait of reaching) wait.fail(new OutcomeUnknownError());
    reaching.clear();
    records.clear();
    bots = [];
    pictures.forget();
    subscriptions = null;
    shellSequence = 0;
    update((state) => ({
      ...initialState,
      transcripts: openTranscripts(),
      connection: state.connection,
    }));
  };

  /** A command's answer once the shell shows what it did: a stream's frame comes on its own. */
  const reached = (committed: Committed): Promise<Committed> =>
    committed.sequence <= shellSequence
      ? Promise.resolve(committed)
      : new Promise((resolve, reject) => {
          const done = () => resolve(committed);
          reaching.add({ sequence: committed.sequence, done, fail: reject });
        });

  /** The socket a request goes out on now, or null when there is no engine to send it to. */
  const sender = () =>
    address === null
      ? null
      : (frame: ClientFrame) => {
          if (!ready || socket?.readyState !== OPEN) return false;
          send(frame);
          return true;
        };

  const client: EngineClient = {
    store,
    get state() {
      return store.get();
    },
    handlingEvent: () => live,
    async start() {},
    async savedSettings(): Promise<ConnectionSettings | null> {
      return address === null ? null : { url: address, token: null };
    },
    async connect({ url, token }: ConnectOptions) {
      if (reconnect) close();
      else drop();
      if (token) credential = token;
      const target = store.get().connection.target + 1;
      const fresh = url !== store.get().connection.gatewayUrl;
      if (fresh) {
        records.clear();
        bots = [];
        pictures.forget();
        subscriptions = null;
        shellSequence = 0;
        // What waits is sent only to the engine it was meant for: another one forgets it.
        if (reconnect) engineId = null;
      }
      address = url;
      attempt = 0;
      update((state) => ({
        ...(fresh ? { ...initialState, transcripts: openTranscripts() } : state),
        connection: {
          ...(fresh ? initialState : state).connection,
          status: "connecting",
          gatewayUrl: url,
          target,
          error: null,
          retryAt: null,
        },
      }));
      // A name the engine would refuse is never dialled with: the person changes it.
      if (pair !== null && !isDeviceName(pair.name)) {
        address = null;
        return connection({ status: "error", error: DEVICE_NAME_ERROR, retryAt: null });
      }
      openSocket();
    },
    suspend() {
      close();
      connection({ status: "disconnected", retryAt: null });
    },
    pause() {
      drop();
      connection({ status: "disconnected", retryAt: null });
    },
    idle: () =>
      waiting === 0 ? Promise.resolve() : new Promise((resolve) => idleWaiters.add(resolve)),
    retry() {
      if (address === null || socket !== null) return;
      cancelRetry?.();
      cancelRetry = null;
      // A try the person asked for starts the waits again from the first.
      attempt = 0;
      connection({ status: "connecting", retryAt: null });
      openSocket();
    },
    disconnect() {
      close();
      address = null;
      records.clear();
      bots = [];
      pictures.forget();
      subscriptions = null;
      shellSequence = 0;
      engineId = null;
      const { target } = store.get().connection;
      update(() => ({
        ...initialState,
        transcripts: openTranscripts(),
        connection: { ...initialState.connection, status: "disconnected", target: target + 1 },
      }));
    },
    stop() {
      close();
      address = null;
    },
    command: (kind, payload) =>
      tracked(
        (requests.add("command", kind, payload, sender()) as Promise<Committed>).then(reached),
      ),
    read: (kind, payload) => tracked(requests.add("read", kind, payload, sender())),
    call: (kind, payload) => tracked(requests.add("call", kind, payload, sender())),
    follow(taskId) {
      const openers = follows.get(taskId) ?? 0;
      follows.set(taskId, openers + 1);
      if (openers > 0) return;
      setTranscript(taskId, loadingTranscript(taskId));
      if (ready) send(followFrame(taskId));
    },
    unfollow(taskId) {
      const openers = follows.get(taskId) ?? 0;
      if (openers > 1) return void follows.set(taskId, openers - 1);
      if (openers === 0) return;
      follows.delete(taskId);
      records.delete(taskId);
      if (ready) send({ t: "unfollow", stream: "task", taskId });
      setTranscript(taskId, undefined);
    },
    reload(taskId) {
      if (!follows.has(taskId)) return;
      records.delete(taskId);
      setTranscript(taskId, loadingTranscript(taskId));
      if (ready) send(followFrame(taskId));
    },
    async loadEarlier(taskId) {
      const shown = records.get(taskId);
      const oldest = shown?.messages[0];
      // A transcript keeps at most `MAX_HISTORY_ITEMS` messages: past them nothing is read.
      const room = MAX_HISTORY_ITEMS - (shown?.messages.length ?? 0);
      if (!ready || shown?.earlier !== true || oldest === undefined || room <= 0) return;
      const before = oldest.id;
      const page = (await client.read("task.history", {
        taskId,
        before,
        limit: room,
      })) as EarlierPage;
      // Joined once, and only to the record it was read before.
      const held = records.get(taskId);
      if (held?.messages[0]?.id === before) setRecord(taskId, withEarlier(held, page));
    },
    record: (taskId) => records.get(taskId),
    bot: (botId) => bots.find((bot) => bot.id === botId),
    subscriptions: () => subscriptions,
    onShell(listener) {
      shellListeners.add(listener);
      return () => shellListeners.delete(listener);
    },
    onDevicePaired(listener) {
      pairedListeners.add(listener);
      return () => pairedListeners.delete(listener);
    },
    onBotPurged(listener) {
      purgedListeners.add(listener);
      return () => purgedListeners.delete(listener);
    },
  };

  /** Each followed task starts again as loading, as on another engine. */
  function openTranscripts(): Record<string, Transcript> {
    return Object.fromEntries([...follows.keys()].map((key) => [key, loadingTranscript(key)]));
  }

  keepRoutines(client);
  return client;
}
