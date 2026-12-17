// A screen drawn over a real engine in this process, for the phone's tests that render the app: a
// bot and a task on an engine whose agent plays the test's script (packages/engine-client's test
// engine, as engine-not-run.test.ts starts it), the engine's own client and session, and the
// runtime the screens read, where these tests once had a gateway's client. The engine and the
// client stop when the test ends, passed or failed. React Native's modules are the test file's to
// stand in for: `vi.mock` holds only in the file that calls it.

import { randomUUID } from "node:crypto";
import {
  AttachmentStore,
  createStore,
  validateAttachmentMeta,
  type Bot,
  type BridgeCommand,
  type ClawtrateState,
  type SendLimits,
  type Task,
} from "@clawtrate/core";
import {
  createEngineClient,
  createEngineSession,
  type EngineSocket,
} from "@clawtrate/engine-client";
import { createElement, useSyncExternalStore, type ReactElement } from "react";
import { act, create, type ReactTestRenderer, type TestRendererOptions } from "react-test-renderer";
import { onTestFinished } from "vitest";
import { WebSocket } from "ws";
import {
  bot as makeBot,
  engine,
  manualClock,
  SECRET,
  until as reached,
  type Hold,
  type Peer,
} from "../../../../packages/engine-client/test/engine.ts";
import { createAttached } from "../../src/attached.ts";
import { historyStamps } from "../../src/bot-files.ts";
import { createDrafts } from "../../src/drafts.ts";
import { createQuestionDrafts } from "../../src/question-drafts.ts";
import { RuntimeContext, type Runtime } from "../../src/runtime.ts";
import { Chat } from "../../src/screens/Chat.tsx";
import { ThemeContext, themeFor } from "../../src/theme/index.ts";
import { memoryStorage, until } from "./waits.ts";

export type ScriptStep = Parameters<typeof engine>[0][number][number];
type AgentOptions = NonNullable<NonNullable<Parameters<typeof engine>[1]>["agent"]>;

/**
 * A clock for the scripted agent whose every pause waits until the test lets it go, so a test
 * sees the turn between its steps: `{ type: "pause", ms: 1 }` in the script is where it stops.
 */
export function paced() {
  const waiting: Array<() => void> = [];
  return {
    clock: { sleep: () => new Promise<void>((go) => waiting.push(go)) },
    /** Let the turn go on from the pause it waits at, once it has reached one. */
    async next() {
      await until(() => waiting.length > 0).catch(() => {
        throw new Error("the turn reached no pause to go on from");
      });
      waiting.shift()!();
    },
  };
}
/** Where a paced turn stops until the test calls `next`. */
export const PAUSE: ScriptStep = { type: "pause", ms: 1 };

/** The phone's store of a person's files, as its attach button keeps them. */
class PhoneFiles extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 16 * 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

type Frame = Record<string, unknown>;

/**
 * What reaches the client from the engine, in the test's hands: while held, every frame waits, or
 * each `which` picks, in order, until it is let go. `rewrite` changes what the client sends before
 * it goes.
 */
export interface Held {
  /** Every frame waits, closes too, or only each message `which` picks. */
  hold(which?: (frame: Frame) => boolean): void;
  /** Lets every waiting frame go, in order, each on a turn of its own, and stops holding. */
  release(): Promise<void>;
  /**
   * Lets waiting frames go one at a time, until `check` passes; the rest wait. A frame not yet
   * come is waited for, a little while, before it fails.
   */
  releaseUntil(check: () => boolean): Promise<void>;
  /** Lets go the waiting frames `which` picks, in order; the rest wait. */
  let(which: (frame: Frame) => boolean): Promise<void>;
  /** The frames waiting now. */
  waiting(): Frame[];
  /** Throws every waiting frame away, as a dropped connection loses them. */
  drop(): void;
  rewrite: ((frame: Frame) => void) | null;
}

export interface EngineChat {
  me: Peer;
  held: Held;
  /** The engine's address, for another device on it. */
  address: string;
  /** The engine's home: each bot's folder is `bots/<id>` in it, as its agent writes there. */
  home: string;
  /** The engine's clock: `step` moves the time it stamps what it records with. */
  clock: { step(ms: number): void };
  session: ReturnType<typeof createEngineSession>;
  files: AttachmentStore;
  botId: string;
  key: string;
  /** The task and its bot as the engine lists them now. */
  task(): Task;
  bot(): Bot;
  /** Every command the screens sent, in order. */
  commands: BridgeCommand[];
  /** The runtime the screens read, with `extra` in it. */
  runtime(extra?: Partial<Runtime>): Runtime;
  /** The frames of `kind` this client sent the engine. */
  sent(kind: string): unknown[];
}

/**
 * A client of the engine at `address`, connected as its owner, as the engine harness's `peer` makes
 * one, whose frames from the engine can be held (`Held`). Each frame is handed over on a turn of
 * the event loop of its own, as `peer` hands them.
 */
async function heldPeer(
  address: string,
  fileLimits?: SendLimits,
): Promise<{ me: Peer; held: Held }> {
  const sockets: Peer["sockets"] = [];
  const cut: Peer["cut"] = { after: null };
  // The harness's own hold, as `peer` keeps it: a frame `when` takes waits in `frames`.
  const hold: Hold = { when: null, frames: [] };
  let waiting: Array<{ frame: Frame | null; go: () => void }> = [];
  /** What is held: everything, or the messages `which` picks; nothing when null. */
  let holding: { which: ((frame: Frame) => boolean) | null } | null = null;
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  const held: Held = {
    hold: (which) => void (holding = { which: which ?? null }),
    async release() {
      // Frames that come while the waiting ones go wait behind them, so the order holds.
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
        next.go();
        await turn();
      }
      holding = null;
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
    async releaseUntil(check) {
      while (!check()) {
        await until(() => waiting.length > 0, 2_000).catch(() => {
          throw new Error("no frame came to let go");
        });
        waiting.shift()!.go();
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    async let(which) {
      const these = waiting.filter(({ frame }) => frame !== null && which(frame));
      waiting = waiting.filter((each) => !these.includes(each));
      for (const { go } of these) go();
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
    waiting: () => waiting.flatMap(({ frame }) => (frame ? [frame] : [])),
    drop: () => void (waiting = []),
    rewrite: null,
  };
  const clock = manualClock();
  const client = createEngineClient({
    credential: SECRET,
    clock,
    ...(fileLimits === undefined ? {} : { fileLimits }),
    open(url) {
      const socket = new WebSocket(url);
      const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
      const opened = { socket, sent: [] as Record<string, unknown>[], closed };
      sockets.push(opened);
      const send = socket.send.bind(socket);
      socket.send = ((data: string) => {
        const frame = JSON.parse(data) as Frame;
        held.rewrite?.(frame);
        opened.sent.push(frame);
        send(JSON.stringify(frame));
        if (cut.after?.(frame)) {
          cut.after = null;
          socket.terminate();
        }
      }) as typeof socket.send;
      // While everything is held, a close waits behind the messages before it, as they came.
      return handedOver(socket, (deliver, event, raw) => {
        const frame =
          event === "onmessage"
            ? (JSON.parse(String((raw as { data: unknown }).data)) as Frame)
            : null;
        if (frame !== null && hold.when?.(frame)) {
          return void hold.frames.push({ frame, deliver });
        }
        const waits =
          holding !== null &&
          (holding.which === null
            ? event === "onmessage" || event === "onclose"
            : frame !== null && holding.which(frame));
        if (waits) waiting.push({ frame, go: deliver });
        else setImmediate(deliver);
      });
    },
  });
  onTestFinished(() => client.stop());
  const session = createEngineSession(client);
  await client.connect({ url: address });
  const me: Peer = {
    client,
    session,
    clock,
    sockets,
    cut,
    hold,
    apply: (command) => session.apply(command),
  };
  return { me, held };
}

type Handler = ((event: unknown) => void) | null;
const EVENTS = ["onopen", "onmessage", "onclose", "onerror"] as const;

/** The socket as the client sees it, each event handed over when `schedule` says. */
function handedOver(
  socket: WebSocket,
  schedule: (deliver: () => void, event: (typeof EVENTS)[number], raw: unknown) => void,
): EngineSocket {
  const handlers: Record<(typeof EVENTS)[number], Handler> = {
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
  };
  for (const name of EVENTS) {
    socket[name] = ((event: unknown) =>
      schedule(() => handlers[name]?.(event), name, event)) as never;
  }
  const shown = {
    get readyState() {
      return socket.readyState;
    },
    send: (data: string) => socket.send(data),
    close: (code?: number) => socket.close(code),
  };
  for (const name of EVENTS) {
    Object.defineProperty(shown, name, {
      get: () => handlers[name],
      set: (handler: Handler) => (handlers[name] = handler),
    });
  }
  return shown as unknown as EngineSocket;
}

/**
 * A task, made empty, of a bot named `name` on an engine whose agent plays one script of `turns`
 * for each message, its chat open. `agent` gives the scripted agent more of its options; a
 * `paced()` clock goes in as `agent.clock`. `files` and `fileLimits` stand for the phone's store
 * and the limits its client checks a message against, where a test needs the app's own.
 */
export async function engineChat(
  turns: (readonly ScriptStep[])[],
  options: {
    name?: string;
    agent?: AgentOptions;
    label?: string;
    files?: AttachmentStore;
    fileLimits?: SendLimits;
  } = {},
): Promise<EngineChat> {
  const { address, home, clock } = await engine(
    turns,
    options.agent ? { agent: options.agent } : {},
  );
  const { me, held } = await heldPeer(address, options.fileLimits);
  const botId = await makeBot(me, options.name ?? "Otto");
  const files = options.files ?? new PhoneFiles();
  const session = createEngineSession(me.client, { attachments: files });
  const { key } = await session.apply({
    type: "newTask",
    botId,
    label: options.label ?? "Disk space",
  });
  await session.apply({ type: "openSession", key });
  await reached(me.client, (state) => state.transcripts[key]?.status === "ready");
  const commands: BridgeCommand[] = [];
  const readOn = historyStamps({
    getState: me.client.store.get,
    subscribe: me.client.store.subscribe,
  });
  onTestFinished(() => readOn.stop());
  return {
    me,
    held,
    address,
    home,
    clock,
    session,
    files,
    botId,
    key,
    task: () => me.client.state.tasksByBot[botId]!.find((each) => each.key === key)!,
    bot: () => me.client.state.bots.find((each) => each.id === botId)!,
    commands,
    runtime: (extra = {}) =>
      ({
        client: me.client,
        engine: true,
        work: me.client,
        send: (command: BridgeCommand) => {
          commands.push(command);
          return session.apply(command);
        },
        redact: (text: string) => text,
        readOn: readOn.of,
        drafts: createDrafts(memoryStorage(), me.client.store),
        questions: createQuestionDrafts(me.client.store),
        attached: createAttached(files, { read: async () => "", remove: () => {} }),
        attachments: files,
        pickers: { pasted: () => () => {} },
        threadReads: createStore<readonly string[]>([]),
        ...extra,
      }) as unknown as Runtime,
    sent: (kind) =>
      me.sockets
        .flatMap((socket) => socket.sent)
        .filter((frame) => frame.kind === kind)
        .map((frame) => frame.payload),
  };
}

type DrawOptions = {
  runtime?: Runtime;
  dark?: boolean;
  createNodeMock?: TestRendererOptions["createNodeMock"];
};

/**
 * `screen` drawn with the engine's state as it is at each update, in `runtime` and the light
 * theme, or the dark one. The drawing is unmounted when the test ends.
 */
export async function drawOver(
  chat: EngineChat,
  screen: (state: ClawtrateState) => ReactElement,
  options: DrawOptions = {},
): Promise<ReactTestRenderer> {
  return (await drawAppearing(chat, screen, options)).renderer;
}

/** `screen` as `drawOver` draws it, and the system's appearance changed while it is drawn. */
export async function drawAppearing(
  chat: EngineChat,
  screen: (state: ClawtrateState) => ReactElement,
  options: DrawOptions = {},
): Promise<{ renderer: ReactTestRenderer; appearance(scheme: "light" | "dark"): Promise<void> }> {
  const runtime = options.runtime ?? chat.runtime();
  function Live() {
    return screen(useSyncExternalStore(chat.me.client.store.subscribe, chat.me.client.store.get));
  }
  const tree = (scheme: "light" | "dark") =>
    createElement(
      RuntimeContext.Provider,
      { value: runtime },
      createElement(ThemeContext.Provider, { value: themeFor(scheme) }, createElement(Live)),
    );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      tree(options.dark ? "dark" : "light"),
      options.createNodeMock ? { createNodeMock: options.createNodeMock } : undefined,
    );
  });
  onTestFinished(async () => {
    await act(async () => renderer.unmount());
  });
  return {
    renderer,
    appearance: (scheme) => act(async () => renderer.update(tree(scheme))),
  };
}

/** The task's chat, as the app opens it, with the bot and task as the engine lists them. */
export const chatScreen =
  (chat: EngineChat, props: { now?: number; bot?: Bot } = {}) =>
  (state: ClawtrateState) =>
    createElement(Chat, {
      state,
      bot: props.bot ?? chat.bot(),
      task: state.tasksByBot[chat.botId]!.find((each) => each.key === chat.key)!,
      now: props.now ?? 0,
      onBack: () => {},
      onRead: () => {},
    });
