// The SwiftUI app's core, run in JavaScriptCore by `BridgeCore.swift`: the engine's client, and the
// rows and words the React Native app shows, cut down here to the models in `Models.swift`. Swift
// supplies the socket, timers, random numbers, storage and the log, and receives `connection`,
// `bots` and `chat` as JSON, each only when it changed.
import "./globals.ts";
import {
  activeRun,
  batchSnapshots,
  taskWithoutQuietLines,
  updateNoticeScope,
  type BridgeSession,
  type ClawtrateState,
  type Transcript,
} from "@clawtrate/core";
import {
  computerOf,
  createEngineClient,
  createEngineSession,
  DEVICE_SESSION_ENDED,
  engineUrl,
  NOT_CONNECTED,
  savedEngineUrl,
  type EngineClient,
  type EngineSocket,
} from "@clawtrate/engine-client";
import { loadingTranscript } from "../../../../packages/engine-client/src/fold/transcript.ts";
import { engineCodes, inspectSetupCode } from "../../../mobile/src/engine-join.ts";
import { ENGINE_SESSION_KEY, type EngineSession } from "../../../mobile/src/host/engine-session.ts";
import { keepMachine, keptMachine } from "../../../mobile/src/kept-machine.ts";
import { homeModel, taskRows, tasksForBotList } from "../../../mobile/src/lists.ts";
import {
  codeProblemWords,
  ENGINE_CODE_WORDS,
} from "../../../mobile/src/presentation/connect-words.ts";
import { gatewayProblem, phoneMachine } from "../../../mobile/src/presentation/gateway-state.ts";
import { chatRows, type ChatRow } from "../../../mobile/src/transcript.ts";

/** What Swift hands `start`: the Keychain, a file in Application Support, and where models go. */
export type Host = {
  push(name: "connection" | "bots" | "chat", json: string): void;
  secret(key: string): string | null;
  keepSecret(key: string, value: string | null): void;
  read(key: string): string | null;
  write(key: string, value: string): void;
  /** The model's machine identifier, such as "iPhone18,3". */
  deviceModel: string | null;
  /** The phone's own loopback reaches the engine: only in the Simulator and on a Mac. */
  loopback: boolean;
};

type ChatItem = {
  id: string;
  kind: "sent" | "reply" | "actions" | "notice";
  text: string;
  time?: string;
  streaming: boolean;
};

/** How often times in words ("2m") are worked out again with nothing else changing. */
const TICK_MS = 30_000;

let host: Host;
let session: EngineSession | null = null;
let client: EngineClient | null = null;
let viewer: BridgeSession | null = null;
let stopFollowing = () => {};
let opened: string | null = null;
/** The open task's activity time last marked read, so each change is marked once. */
let markedAt: number | null = null;
const sent = { connection: "", bots: "", chat: "" };

const files = {
  get: (key: string) => host.read(key),
  set: (key: string, value: string) => host.write(key, value),
};
const openSocket = (url: string) => new WebSocket(url) as unknown as EngineSocket;

function sessionOf(raw: string | null): EngineSession | null {
  if (raw === null) return null;
  try {
    const { host, id, token, name } = JSON.parse(raw) as Partial<EngineSession>;
    if ([host, id, token, name].every((part) => typeof part === "string" && part !== ""))
      return { host: host!, id: id!, token: token!, name: name! };
  } catch {
    // A record that doesn't read is no session: the phone pairs again.
  }
  return null;
}

function connectionModel() {
  if (client === null || session === null) return { unpaired: {} };
  const { connection } = client.state;
  const machine = phoneMachine(connection, {
    computer: keptMachine(files, session.id) ?? computerOf(session.host),
  });
  switch (connection.status) {
    case "connected":
      return { connected: { machine } };
    case "reconnecting":
      return { reconnecting: {} };
    case "error": {
      if (connection.error?.code === DEVICE_SESSION_ENDED)
        return {
          failed: { _0: `${ENGINE_CODE_WORDS.ended(machine)} ${ENGINE_CODE_WORDS.endedWhy}` },
        };
      const problem = gatewayProblem(connection, machine);
      const words = problem?.message ? `${problem.title}. ${problem.message}` : problem?.title;
      return { failed: { _0: words ?? connection.error?.message ?? "" } };
    }
    default:
      return { connecting: {} };
  }
}

function botsModel(state: ClawtrateState) {
  const now = Date.now();
  const home = homeModel(state, {}, now);
  const current = state.connection.status === "connected" && state.discovery.status === "ready";
  const scope = updateNoticeScope(state);
  const rows = [
    ...home.pinned,
    ...home.rows,
    ...home.sections.flatMap((each) => each.rows),
    ...home.hidden,
  ];
  return rows.map((row) => ({
    id: row.bot.id,
    name: row.name,
    job: row.label,
    time: row.time || null,
    working: row.state === "working",
    unread: row.unread,
    tasks: taskRows(
      tasksForBotList(row.bot, state.tasksByBot[row.bot.id] ?? [], true),
      {},
      now,
      current,
      {},
      state.connection.engine,
    ).map(({ task, title, time, state: run, unread }) => ({
      id: task.key,
      botId: row.bot.id,
      title,
      preview:
        taskWithoutQuietLines(
          task,
          state.transcripts[task.key],
          scope,
          state.quietTails?.[task.key],
        ).preview || null,
      time: time || null,
      working: run === "working",
      unread,
      isMain: task.isMain === true,
    })),
  }));
}

function itemOf(row: ChatRow): Omit<ChatItem, "time"> | null {
  const notice = (text: string) => ({
    id: row.id,
    kind: "notice" as const,
    text,
    streaming: false,
  });
  switch (row.kind) {
    case "user":
      return { id: row.id, kind: "sent", text: row.text, streaming: false };
    case "bot":
      return { id: row.id, kind: "reply", text: row.text, streaming: row.streaming === true };
    case "run-line":
      return { id: row.id, kind: "actions", text: row.text, streaming: false };
    case "event":
    case "note":
    case "no-reply":
    case "ending":
      return notice(row.text);
    case "turn-error":
      return notice(`${row.title}\n${row.reason}`);
    case "engine-line":
      return notice(`${row.before}${row.path ?? ""}${row.after}`);
    default:
      // Cards that have no row in `Models.swift` yet: thoughts, files, messages between bots,
      // the status line and single actions.
      return null;
  }
}

/** The chat's items, each stamp's time on the item after it. */
function chatItems(rows: readonly ChatRow[]): ChatItem[] {
  const items: ChatItem[] = [];
  let time: string | null = null;
  for (const row of rows) {
    if (row.kind === "stamp") {
      time = row.text;
      continue;
    }
    const item = itemOf(row);
    if (item === null) continue;
    items.push(time === null ? item : { ...item, time });
    time = null;
  }
  return items;
}

function chatModel(state: ClawtrateState, key: string, transcript = state.transcripts[key]) {
  for (const [botId, tasks] of Object.entries(state.tasksByBot)) {
    const task = tasks.find((each) => each.key === key);
    const bot = state.bots.find((each) => each.id === botId);
    if (task === undefined || bot === undefined) continue;
    const head = { taskKey: key, botName: bot.name, title: task.isMain ? bot.name : task.title };
    if (transcript === undefined || transcript.status === "loading")
      return { ...head, items: [], running: task.status === "running", loading: true };
    const { status, computer } = state.connection;
    const link = {
      connected: status === "connected",
      closed: status === "disconnected",
      current: transcript.behind !== true,
    };
    const rows = chatRows(task, transcript, bot.name, Date.now(), link, undefined, {
      bots: state.bots,
      on: computer ?? undefined,
    });
    return {
      ...head,
      items: chatItems(rows),
      running: activeRun(transcript) !== undefined,
      loading: false,
    };
  }
  return null;
}

function publish(name: keyof typeof sent, value: unknown) {
  const json = JSON.stringify(value);
  if (json === sent[name]) return;
  sent[name] = json;
  host.push(name, json);
}

function publishAll() {
  const state = client?.state;
  publish("connection", connectionModel());
  publish("bots", state ? botsModel(state) : []);
  publish("chat", state && opened !== null ? chatModel(state, opened) : null);
}

/** What a change of the client's state means beyond the models: reads, and the session's end. */
function changed(engine: EngineClient, joined: EngineSession) {
  const { connection, tasksByBot } = engine.state;
  if (connection.error?.code === DEVICE_SESSION_ENDED && host.secret(ENGINE_SESSION_KEY) !== null) {
    host.keepSecret(ENGINE_SESSION_KEY, null);
    keepMachine(files, joined.id, null);
  }
  const { computer } = connection;
  if (connection.status === "connected" && computer && computer !== "this computer")
    if (keptMachine(files, joined.id) !== computer) keepMachine(files, joined.id, computer);
  // The engine keeps what was read; an open chat reads its task as it changes, as the app's does.
  const task = Object.values(tasksByBot)
    .flat()
    .find((each) => each.key === opened);
  if (connection.status === "connected" && task?.unread && task.updatedAt !== markedAt) {
    markedAt = task.updatedAt;
    void viewer
      ?.apply({ type: "markTask", key: task.key, unread: false, opened: true })
      .catch(() => {});
  }
  publishAll();
}

function run(next: EngineSession) {
  stopFollowing();
  viewer?.dispose();
  client?.stop();
  session = next;
  opened = null;
  const engine = createEngineClient({
    open: openSocket,
    device: { id: next.id, token: next.token },
  });
  client = engine;
  viewer = createEngineSession(engine);
  // As the app's runtime does: one look at the state each 16 ms at most.
  stopFollowing = batchSnapshots(engine.store.subscribe, () => changed(engine, next));
  void engine.connect({ url: engineUrl(next.host) });
  publishAll();
}

function need(): BridgeSession {
  if (viewer === null) throw new Error(NOT_CONNECTED);
  return viewer;
}

export function start(given: Host): void {
  host = given;
  const saved = sessionOf(host.secret(ENGINE_SESSION_KEY));
  // A saved engine is dialled only at a host a link could give it now.
  if (saved && savedEngineUrl(saved.host, host.loopback) !== null) run(saved);
  else publishAll();
  setInterval(publishAll, TICK_MS);
}

/** Joins the engine whose link (`clawtrate://pair?...`) was scanned or pasted. */
export async function pair(link: string): Promise<void> {
  const codes = engineCodes({
    open: openSocket,
    deviceModel: () => host.deviceModel,
    loopback: host.loopback,
    learn: () => {},
    joined: async (at, device, name) => {
      const next = { host: at, ...device, name };
      host.keepSecret(ENGINE_SESSION_KEY, JSON.stringify(next));
      run(next);
    },
  });
  const inspected = inspectSetupCode(codes, link);
  if ("problem" in inspected) throw new Error(codeProblemWords(inspected.problem));
  const outcome = await inspected.review.redeem();
  if (outcome !== "paired")
    throw new Error(codeProblemWords(outcome ?? "failed", inspected.review.engine.host));
}

export function open(key: string): void {
  const view = need();
  if (opened !== null && opened !== key)
    void view.apply({ type: "closeSession", key: opened }).catch(() => {});
  opened = key;
  markedAt = null;
  view.apply({ type: "openSession", key }).catch((error: unknown) => console.error(error));
  publishAll();
}

export async function send(text: string, key: string): Promise<void> {
  await need().apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
}

export async function stop(key: string): Promise<void> {
  const view = need();
  const transcript = client?.state.transcripts[key];
  const running = transcript && activeRun(transcript);
  if (running) await view.apply({ type: "stopRun", key, runId: running.id });
}

export async function newTask(botId: string): Promise<string> {
  return (await need().apply({ type: "createTask", botId, text: "", label: null })).key;
}

/**
 * The open chat's model, as `chat` would carry it, for a task of `count` messages made up here:
 * what the Swift tests time for a long task, with no engine holding one.
 */
export function benchChat(count: number): string {
  const state = client?.state;
  if (!state || opened === null) throw new Error("Open a task first.");
  const at = Date.now() - count * 60_000;
  const transcript: Transcript = {
    ...loadingTranscript(opened),
    status: "ready",
    items: Array.from({ length: count }, (_, index) => ({
      id: `bench-${index}`,
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      timestamp: at + index * 60_000,
      model: null,
      blocks: [
        {
          kind: "text" as const,
          text:
            index % 2 === 0
              ? `Question ${index}: which beds need water today?`
              : `Answer ${index}: the beans and the roses. `.repeat(6),
        },
      ],
    })),
  };
  return JSON.stringify(chatModel(state, opened, transcript));
}
