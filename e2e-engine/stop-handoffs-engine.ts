// An engine of its own for the checks of a person's Stop and the runs a turn's `message_bot` calls
// started (#2619): started in this process as the desktop app starts its engine, with the app's
// host on it as the owner, so the page under test is the real app. Its agents are scripted, and
// the words of each turn's text pick the script:
//
// - `Steps: …; …` is a source turn: `message <Bot> about <words>` (and `message <Bot> and wait
//   about <words>`, and either with `with <path>, <path>` before `about`) calls `message_bot`,
//   `start a task about <words>` calls `start_task`,
//   `keep working` pauses until Stop ends the turn, `keep working past a Stop` pauses until the
//   check lets it go and its program does not stop when asked, `reply <words>` says them, and
//   `fail` ends the turn failed; passages quoted before it are left out;
// - `hold` runs until the check lets it go or Stop ends it;
// - `stubborn` runs until the check lets it go, and its program does not stop when asked: a run
//   that ends finished after its Stop;
// - anything else says one line and finishes.
//
// Every pause waits on a hold the check lets go by name, so nothing waits on a clock. A program
// asked to stop first lets its own tool call in flight be answered, as a program finishes a call
// it made; that call's answer is kept, so a check reads what `message_bot` returned.
//
// Beside the app, the check holds a socket of its own on the engine as its owner: it follows the
// shell and every task in it and keeps every event the engine sends, reads a task fresh, and sends
// a command as any client does. Once `close` has stopped the engine, `record` reads its rows.

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, type Page } from "@playwright/test";
import { startHostRuntime, type EngineHostRuntime } from "../apps/desktop/src/host/runtime.ts";
import { createAccessToken, startWebHost } from "../apps/desktop/src/web-host/server.ts";
import { FORBIDDEN_PORTS } from "../e2e/ports.ts";
import { briefWords } from "./brief-words.ts";
import {
  ScriptedAgent,
  type AgentAdapter,
  type ScriptStep,
  type TurnInput,
} from "../packages/agents/src/index.ts";
import { startEngine } from "../packages/engine/src/index.ts";
import {
  AGENTS,
  ENGINE_PROTOCOL,
  type ClientFrame,
  type Message,
  type ServerFrame,
  type Shell,
  type StoredEvent,
  type Task,
  type Turn,
  type WorkItem,
} from "../packages/engine/src/wire/frames.ts";
import { seedBot } from "./seed.ts";

const SECRET = "owner-secret-e2e-stop-handoffs-made-up-3c7e";

/** What a script waits on: each a hold of its own, let go by name. */
export type HoldName = "run" | "stubborn" | "source" | "past";
/** The pause step of each hold, told apart by its length, which nothing waits out. */
const PAUSE_MS: Record<HoldName, number> = { run: 1, stubborn: 2, source: 3, past: 4 };

const say = (words: string): ScriptStep => ({ type: "say", pieces: [words] });
const pause = (hold: HoldName): ScriptStep => ({ type: "pause", ms: PAUSE_MS[hold] });
let made = 0;
/** A call with an id of its own, as a program gives each of a task's calls. */
const tool = (id: string, name: string, input: Record<string, unknown>): ScriptStep => ({
  type: "tool",
  id: `${id}-${++made}`,
  tool: name,
  input,
});

/** The line a run that was let go ends with. */
export const LET_GO = "Finished the long job.";
/** What a run that only answers says. */
export const ANSWER = "Here is my answer.";
/** Why a source turn that ends with `fail` failed. */
export const FAILED = "The checks could not start.";

/** A run whose program does not stop when asked: a stubborn recipient, or a source told so. */
const stubborn = (text: string) =>
  text.startsWith("Steps: ")
    ? /; keep working past a Stop\b/.test(text)
    : /\bstubborn\b/.test(text);

/** The script a turn plays, by the words of its text. */
export function handoffScript(text: string): ScriptStep[] {
  const steps = /^(?:(?:>[^\n]*\n)+\n)?Steps: (.+)$/s.exec(text);
  if (steps !== null) {
    return steps[1]!.split(";").map((step, index): ScriptStep => {
      const words = step.trim();
      const message = /^message (\S+)( and wait)?(?: with (.+?))? about (.+)$/s.exec(words);
      if (message !== null) {
        const wait = message[2] === undefined ? {} : { wait: true };
        const files = message[3] === undefined ? {} : { files: message[3].split(", ") };
        return tool(`message-${index}`, "message_bot", {
          bot: message[1]!,
          message: message[4]!,
          ...wait,
          ...files,
        });
      }
      const task = /^start a task about (.+)$/.exec(words);
      if (task !== null)
        return tool(`start-${index}`, "start_task", { handoff: "background", message: task[1]! });
      if (words === "keep working") return pause("source");
      if (words === "keep working past a Stop") return pause("past");
      const reply = /^reply (.+)$/s.exec(words);
      if (reply !== null) return say(reply[1]!);
      if (words === "fail") {
        return { type: "end", outcome: "failed", failure: { kind: "other", message: FAILED } };
      }
      throw new Error(`No step reads "${words}".`);
    });
  }
  if (stubborn(text)) return [say("Working on it."), pause("stubborn"), say(LET_GO)];
  if (/\bhold\b/.test(text)) return [say("On it."), pause("run"), say(LET_GO)];
  return [say(ANSWER)];
}

/** One call of an engine tool an agent's program made, and its answer once it came. */
export type ToolCall = {
  tool: string;
  input: Record<string, unknown>;
  calledAt: number;
  /** The answer's text and whether it was an error; absent until it came. */
  answer?: { text: string; isError: boolean; at: number };
  /** The call was ended before its answer came. */
  aborted?: boolean;
};

/** A turn as one task's snapshot has it, on the wire. */
export type TaskRead = {
  task: Task | null;
  messages: Message[];
  turns: Turn[];
  items: WorkItem[];
};

export type StopEngine = Awaited<ReturnType<typeof startStopEngine>>;

export async function startStopEngine() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "stop-handoffs-engine-")));
  const home = join(dir, "engine");

  // The holds: how many pauses wait on each now, and what lets them go.
  const holds = new Map<number, { waiting: number; release: () => void; held: Promise<void> }>();
  const holdOf = (ms: number) => {
    let hold = holds.get(ms);
    if (hold === undefined) {
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      hold = { waiting: 0, release, held };
      holds.set(ms, hold);
    }
    return hold;
  };
  const clock = {
    sleep(ms: number) {
      const hold = holdOf(ms);
      hold.waiting += 1;
      return hold.held.then(() => {
        hold.waiting -= 1;
      });
    },
  };
  const letGo = (name: HoldName) => {
    const hold = holds.get(PAUSE_MS[name]);
    holds.delete(PAUSE_MS[name]);
    hold?.release();
  };

  // Each turn as the agents were given it, and every engine tool call, by the session's token.
  const turns: TurnInput[] = [];
  const calls: (ToolCall & { token: string })[] = [];
  const inFlight = new Map<string, Set<Promise<unknown>>>();
  const tokens = new Set<string>();
  /** The interrupts the programs were sent, with the text of the turn each reached. */
  const interrupts: { text: string | null; ignored: boolean }[] = [];

  // The scripted agent calls the engine's tool server with fetch: each call to it is kept.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const token = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    const body = typeof init?.body === "string" ? init.body : "";
    if (!tokens.has(token) || !body.includes('"tools/call"')) return realFetch(input, init);
    const { params } = JSON.parse(body) as {
      params: { name: string; arguments?: Record<string, unknown> };
    };
    const call: ToolCall & { token: string } = {
      token,
      tool: params.name,
      input: params.arguments ?? {},
      calledAt: Date.now(),
    };
    calls.push(call);
    const going = realFetch(input, init).then(async (response) => {
      const answer = (await response.clone().json()) as {
        result?: { content?: { type?: string; text?: string }[]; isError?: boolean };
      };
      const text = (answer.result?.content ?? [])
        .flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : []))
        .join("\n");
      call.answer = { text, isError: answer.result?.isError === true, at: Date.now() };
      return response;
    });
    const settled = going.catch(() => void (call.aborted = true));
    const set = inFlight.get(token) ?? new Set();
    inFlight.set(token, set);
    set.add(settled);
    void settled.finally(() => set.delete(settled));
    return going;
  }) as typeof fetch;

  /** Resolves once no tool call of the session `token` waits for its answer, or after 10 s. */
  const quiet = async (token: string | undefined) => {
    const set = token === undefined ? undefined : inFlight.get(token);
    if (set === undefined || set.size === 0) return;
    await Promise.race([
      Promise.allSettled([...set]),
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
  };

  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const script: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns: script, clock }).openSession(input);
      const token = input.toolServer?.bearerToken;
      if (token !== undefined) tokens.add(token);
      let running: string | null = null;
      session.subscribe((event) => {
        if (event.type === "turn_ended") running = null;
      });
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(turn);
          running = briefWords(turn);
          script.push(handoffScript(running));
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        async interruptTurn() {
          const ignored = running !== null && stubborn(running);
          interrupts.push({ text: running, ignored });
          if (ignored) return;
          await quiet(token);
          return session.interruptTurn();
        },
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };

  const stops: (() => Promise<unknown>)[] = [];
  let closed: Promise<void> | null = null;
  /** Stops the host, the app's client and the engine, letting every hold go first. */
  const close = () =>
    (closed ??= (async () => {
      for (const name of Object.keys(PAUSE_MS) as HoldName[]) letGo(name);
      for (const each of stops) await each().catch(() => {});
      globalThis.fetch = realFetch;
    })());
  const remove = async () => {
    await close();
    rmSync(dir, { recursive: true, force: true });
  };

  try {
    const engine = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map(AGENTS.map((kind) => [kind, adapter])),
      env: {},
    });
    stops.push(() => engine.close());
    if (FORBIDDEN_PORTS.includes(engine.port)) {
      throw new Error(`the engine is on ${engine.port}, a port e2e never uses`);
    }
    const wire = await openWire(engine.port);
    stops.unshift(async () => wire.close());

    const runtime = (await startHostRuntime({
      kind: "web",
      displayName: "Clawtrate Web",
      version: "0.2.0",
      engine: { port: engine.port, ownerSecret: SECRET, engineId: engine.engineId, dropped() {} },
    })) as EngineHostRuntime;
    stops.unshift(() => runtime.stop());
    const token = createAccessToken();
    const host = startWebHost({
      runtime,
      staticDir: process.env.CLAWTRATE_E2E_STATIC!,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    stops.unshift(() => host.close());
    await new Promise((listening) => host.server.once("listening", listening));
    const { port } = host.server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/?token=${token}`;

    return {
      url,
      wire,
      turns,
      calls,
      interrupts,
      /** How many pauses wait on the hold now. */
      waiting: (name: HoldName) => holds.get(PAUSE_MS[name])?.waiting ?? 0,
      /** Lets every pause waiting on the hold go on; a later pause waits again. */
      letGo,
      /** A ready bot named `name` that works without asking, unless it `asks`; its id. */
      async bot(name: string, asks = false) {
        const id = await seedBot(url, name, asks ? undefined : "full");
        await expect
          .poll(() => wire.shell()?.bots.find((bot) => bot.id === id)?.status)
          .toBe("ready");
        return id;
      },
      /** The bot's own folder. */
      folder: (botId: string) => join(home, "bots", botId),
      /** The bot's main task, as the shell lists it. */
      mainTask(botId: string) {
        const task = wire.shell()?.tasks.find((each) => each.botId === botId && each.isMain);
        if (task === undefined) throw new Error(`no main task of ${botId}`);
        return task.id;
      },
      close,
      remove,
      /** Rows of the engine's record, read once `close` has stopped it. */
      record(sql: string, ...params: (string | number | null)[]) {
        const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
        try {
          return db
            .prepare(sql)
            .all(...params)
            .map((row) => ({ ...row }));
        } finally {
          db.close();
        }
      },
    };
  } catch (error) {
    await remove();
    throw error;
  }
}

/** One socket on the engine as its owner; resolves once it is welcomed. */
function connect(
  port: number,
  onFrame: (frame: ServerFrame, send: (f: ClientFrame) => void) => void,
) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const send = (frame: ClientFrame) => socket.send(JSON.stringify(frame));
  return new Promise<{ send: typeof send; close: () => void }>((ready, failed) => {
    socket.onerror = () => failed(new Error("the engine refused the socket"));
    socket.onopen = () => send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    socket.onmessage = ({ data }) => {
      const frame = JSON.parse(String(data)) as ServerFrame;
      if (frame.t === "refused") failed(new Error(`the engine refused: ${frame.reason}`));
      if (frame.t === "welcome") ready({ send, close: () => socket.close() });
      onFrame(frame, send);
    };
  });
}

/**
 * The check's own socket on the engine: the shell, and every event of every task the shell lists,
 * as the engine sends them; a task read fresh; a command, as any client sends one.
 */
async function openWire(port: number) {
  let shell: Shell | null = null;
  const events = new Map<string, StoredEvent[]>();
  const followed = new Set<string>();
  /** The tasks whose snapshot came: from then on every event of theirs comes here. */
  const snapshotted = new Set<string>();
  const answers = new Map<string, (frame: ServerFrame) => void>();
  let next = 0;
  const connection = await connect(port, (frame, send) => {
    if (frame.t === "welcome") send({ t: "follow", stream: "shell" });
    else if (frame.t === "shell") {
      shell = frame;
      for (const task of frame.tasks) {
        if (followed.has(task.id)) continue;
        followed.add(task.id);
        send({ t: "follow", stream: "task", taskId: task.id });
      }
    } else if (frame.t === "task.snapshot") snapshotted.add(frame.taskId);
    else if (frame.t === "task.events") {
      const kept = events.get(frame.taskId) ?? [];
      events.set(frame.taskId, kept);
      for (const event of frame.events) {
        if (!kept.some((each) => each.sequence === event.sequence)) kept.push(event);
      }
    } else if (frame.t === "result" || frame.t === "answer") {
      answers.get(frame.id)?.(frame);
      answers.delete(frame.id);
    }
  });
  return {
    shell: () => shell as Shell | null,
    /** Whether this socket follows the task: its snapshot came. */
    follows: (taskId: string) => snapshotted.has(taskId),
    /** Every event of the task the engine sent this socket since it followed it, in order. */
    events: (taskId: string, kind?: string) =>
      (events.get(taskId) ?? []).filter((event) => kind === undefined || event.kind === kind),
    /** A command as any client sends one; the engine's result. */
    command(kind: string, payload: Record<string, unknown>) {
      const id = `check-${++next}`;
      const answered = new Promise<Extract<ServerFrame, { t: "result" }>>((resolve) =>
        answers.set(id, resolve as (frame: ServerFrame) => void),
      );
      connection.send({ t: "command", id, kind, payload });
      return answered;
    },
    /** The task read fresh, on a socket of its own: its snapshot as a client that opens it gets. */
    async read(taskId: string): Promise<TaskRead> {
      let read!: (value: TaskRead) => void;
      const got = new Promise<TaskRead>((resolve) => (read = resolve));
      const fresh = await connect(port, (frame, send) => {
        if (frame.t === "welcome") send({ t: "follow", stream: "task", taskId });
        if (frame.t === "task.snapshot" && frame.taskId === taskId) read(frame);
      });
      try {
        return await got;
      } finally {
        fresh.close();
      }
    },
    close: () => connection.close(),
  };
}

// The flows the checks share. Each makes its bots, opens the source bot's main conversation in
// the app, sends the turn that hands work on, waits until each run is where the check needs it,
// and has the person press Stop before the tool's answer is used: with `wait`, while the call is
// still waiting.

const composer = (page: Page) => page.getByTestId("composer-input");

/** The bot's main conversation, opened from its row in the app. */
export async function openMain(page: Page, e: StopEngine, bot: string) {
  await page.goto(e.url);
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();
  // The bot opens where it was left; Main in its tasks is its main conversation.
  await page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("main-task")
    .click();
  await expect(composer(page)).toBeVisible();
}

export async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

/** The task `botId`'s run was started with by a tool of the task `from`, once the shell lists it and the check follows it. */
export async function startedTask(e: StopEngine, from: string, botId: string): Promise<string> {
  let found: string | undefined;
  await expect
    .poll(() => {
      found = e.wire
        .shell()
        ?.tasks.find((task) => task.botId === botId && task.startedBy?.taskId === from)?.id;
      return found !== undefined && e.wire.follows(found);
    })
    .toBe(true);
  return found!;
}

/** The task's first turn, once it is `status`; its id. */
export async function firstTurn(e: StopEngine, taskId: string, status: string): Promise<string> {
  let id = "";
  await expect
    .poll(async () => {
      const turn = (await e.wire.read(taskId)).turns[0];
      id = turn?.id ?? "";
      return turn?.status;
    })
    .toBe(status);
  return id;
}

/** The task's turn running now; its id. */
export async function runningTurn(e: StopEngine, taskId: string): Promise<string> {
  let id = "";
  await expect
    .poll(async () => {
      id = (await e.wire.read(taskId)).turns.find((turn) => turn.status === "running")?.id ?? "";
      return id;
    })
    .not.toBe("");
  return id;
}

/** A task of `botId` the person made over the wire with its first message; its id, once followed. */
export async function personTask(e: StopEngine, botId: string, text: string): Promise<string> {
  const result = await e.wire.command("task.create", { botId, text });
  if (!result.ok) throw new Error(`task.create was refused: ${result.reason}`);
  const taskId = result.made[0]!;
  await expect.poll(() => e.wire.follows(taskId)).toBe(true);
  return taskId;
}

/** The person presses Stop on the source bot's running turn. */
export async function pressStop(page: Page, bot: string) {
  await page.getByRole("button", { name: `Stop ${bot}` }).click();
}

/**
 * `message_bot` with wait, its recipient running: Peregrin messages Odile and waits; Odile's run is
 * going and the call has no answer when Stop is pressed. Odile's task was marked unread first.
 */
export async function waitingOnARunningRecipient(page: Page, e: StopEngine) {
  const peregrin = await e.bot("Peregrin");
  const odile = await e.bot("Odile");
  await openMain(page, e, "Peregrin");
  const source = e.mainTask(peregrin);
  await send(page, "Steps: message Odile and wait about the long hold; keep working");
  const recipient = await startedTask(e, source, odile);
  const recipientTurn = await firstTurn(e, recipient, "running");
  await expect.poll(() => e.waiting("run")).toBe(1);
  const sourceTurn = await runningTurn(e, source);
  const marked = await e.wire.command("task.mark", { taskId: recipient, unread: true });
  expect(marked.ok).toBe(true);
  await expect.poll(() => e.wire.shell()?.tasks.find((t) => t.id === recipient)?.unread).toBe(true);
  // The call is still waiting: Stop comes before its answer.
  const call = e.calls.find((each) => each.tool === "message_bot");
  expect(call?.answer).toBeUndefined();
  await pressStop(page, "Peregrin");
  return { source, sourceTurn, odile, recipient, recipientTurn, call: call! };
}

/**
 * `message_bot` without wait, the source turn going on after it: Peregrin messages Corvin, starts a
 * task of its own with `start_task`, then keeps working; Corvin's run and that task's run are going
 * when Stop is pressed.
 */
export async function goingOnAfterARecipient(page: Page, e: StopEngine) {
  const peregrin = await e.bot("Peregrin");
  const corvin = await e.bot("Corvin");
  await openMain(page, e, "Peregrin");
  const source = e.mainTask(peregrin);
  await send(
    page,
    "Steps: message Corvin about the long hold; start a task about the long hold; keep working",
  );
  const recipient = await startedTask(e, source, corvin);
  const recipientTurn = await firstTurn(e, recipient, "running");
  const ownTask = await startedTask(e, source, peregrin);
  const ownTurn = await firstTurn(e, ownTask, "running");
  await expect.poll(() => [e.waiting("run"), e.waiting("source")]).toEqual([2, 1]);
  const sourceTurn = await runningTurn(e, source);
  await pressStop(page, "Peregrin");
  return { source, sourceTurn, corvin, recipient, recipientTurn, ownTask, ownTurn };
}

/**
 * A queued recipient: Isolde already runs seven tasks of the person's, which with Peregrin's turn
 * hold every lane the engine runs turns in, so the first turn of the task Peregrin's `message_bot`
 * starts waits in the queue. Peregrin waits for its reply, and Stop is pressed while it waits.
 */
export async function aQueuedRecipient(page: Page, e: StopEngine) {
  const peregrin = await e.bot("Peregrin");
  const isolde = await e.bot("Isolde");
  const busy: string[] = [];
  for (let n = 0; n < 7; n += 1) busy.push(await personTask(e, isolde, "the long hold"));
  await expect.poll(() => e.waiting("run")).toBe(7);
  await openMain(page, e, "Peregrin");
  const source = e.mainTask(peregrin);
  await send(page, "Steps: message Isolde and wait about a short question; keep working");
  const recipient = await startedTask(e, source, isolde);
  const recipientTurn = await firstTurn(e, recipient, "queued");
  const sourceTurn = await runningTurn(e, source);
  const marked = await e.wire.command("task.mark", { taskId: recipient, unread: true });
  expect(marked.ok).toBe(true);
  await expect.poll(() => e.wire.shell()?.tasks.find((t) => t.id === recipient)?.unread).toBe(true);
  const call = e.calls.find((each) => each.tool === "message_bot");
  expect(call?.answer).toBeUndefined();
  const busyTurns: string[] = [];
  for (const task of busy) busyTurns.push(await runningTurn(e, task));
  const pressed = Date.now();
  await pressStop(page, "Peregrin");
  return {
    source,
    sourceTurn,
    isolde,
    recipient,
    recipientTurn,
    call: call!,
    busy,
    busyTurns,
    pressed,
  };
}

/**
 * Three recipients of one turn, and a run of another bot's: Peregrin messages Hollis, whose program
 * stops when asked, then Rook and Saffi, whose programs go on when asked, and keeps working;
 * Fennick runs a task of the person's meanwhile. Stop is pressed with all four runs going.
 */
export async function threeRecipients(page: Page, e: StopEngine) {
  const peregrin = await e.bot("Peregrin");
  const hollis = await e.bot("Hollis");
  const rook = await e.bot("Rook");
  const saffi = await e.bot("Saffi");
  const fennick = await e.bot("Fennick");
  const unrelated = await personTask(e, fennick, "the long hold");
  const unrelatedTurn = await firstTurn(e, unrelated, "running");
  await openMain(page, e, "Peregrin");
  const source = e.mainTask(peregrin);
  await send(
    page,
    "Steps: message Hollis about the long hold; message Rook about a stubborn job; " +
      "message Saffi about a stubborn job; keep working",
  );
  const runs = {
    hollis: { botId: hollis, taskId: await startedTask(e, source, hollis), turnId: "" },
    rook: { botId: rook, taskId: await startedTask(e, source, rook), turnId: "" },
    saffi: { botId: saffi, taskId: await startedTask(e, source, saffi), turnId: "" },
  };
  for (const run of Object.values(runs)) run.turnId = await firstTurn(e, run.taskId, "running");
  await expect
    .poll(() => [e.waiting("run"), e.waiting("stubborn"), e.waiting("source")])
    .toEqual([2, 2, 1]);
  const sourceTurn = await runningTurn(e, source);
  await pressStop(page, "Peregrin");
  return { source, sourceTurn, runs, unrelated, unrelatedTurn };
}

/**
 * A recipient whose run had already ended, with a later turn of its task running: Peregrin
 * messages Ambrose, whose run answers and ends, then keeps working; the person sends Ambrose's
 * task a message of their own, and that later turn is running when Stop is pressed.
 */
export async function aRecipientThatHadEnded(page: Page, e: StopEngine) {
  const peregrin = await e.bot("Peregrin");
  const ambrose = await e.bot("Ambrose");
  await openMain(page, e, "Peregrin");
  const source = e.mainTask(peregrin);
  await send(page, "Steps: message Ambrose about a short question; keep working");
  const recipient = await startedTask(e, source, ambrose);
  const recipientTurn = await firstTurn(e, recipient, "finished");
  await expect.poll(() => e.waiting("source")).toBe(1);
  const sent = await e.wire.command("message.send", { taskId: recipient, text: "the long hold" });
  expect(sent.ok).toBe(true);
  let laterTurn = "";
  await expect
    .poll(async () => {
      const turns = (await e.wire.read(recipient)).turns;
      laterTurn =
        turns.find((turn) => turn.id !== recipientTurn && turn.status === "running")?.id ?? "";
      return laterTurn;
    })
    .not.toBe("");
  await expect.poll(() => e.waiting("run")).toBe(1);
  const sourceTurn = await runningTurn(e, source);
  await pressStop(page, "Peregrin");
  return { source, sourceTurn, ambrose, recipient, recipientTurn, laterTurn };
}

/** What a Stop did to each run, as the `handoff.stop` events on the source's task said it, in order. */
export const handoffStops = (e: StopEngine, source: string) =>
  e.wire.events(source, "handoff.stop").map((event) => event.payload);

/** The source turn's `handoffs`, as a client reading its task fresh gets them. */
export async function turnHandoffs(e: StopEngine, source: string, turnId: string) {
  return (await e.wire.read(source)).turns.find((turn) => turn.id === turnId)?.handoffs;
}
