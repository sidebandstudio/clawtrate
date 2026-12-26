// Messages to another bot and a turn retried after a usage limit (#4233): the reply arrives once,
// the request shows once, and a reply doesn't stop the retry. Against a whole engine on a manual
// clock: Ada's scripted agent messages Bo and stops on a usage limit, also while its call waits,
// and the person has the run tried again. Bo answers when the test says.
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { LATE_REPLIES_INTRO } from "../src/turns/handoff.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// No app may schedule a retry yet; this test's owner may.
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    commandScope: (kind: string) =>
      kind === "turn.retry.schedule" ? "operate" : real.commandScope(kind),
  };
});

const MINUTE = 60_000;
const MESSAGE = "Find out what broke the logs";
const ASK = "Which build broke the logs?";
const REPLY = "Build 41.";
const HOLD: ScriptStep = { type: "pause", ms: 1 };

/** Ada messages Bo, waiting for the reply or not, and says what the call told it. */
const ask = (id: string, wait: boolean, message = ASK): ScriptStep => ({
  type: "tool",
  id,
  tool: "message_bot",
  input: { bot: "Bo", message, ...(wait && { wait }) },
  tell: true,
});

type Attempt = { taskId: string; turnId: string };

/** A list a test waits on: `find` gives the first item that matches, once it is there. */
function arrivals<T>() {
  const items: T[] = [];
  const waiting: (() => void)[] = [];
  return {
    items,
    push(item: T) {
      items.push(item);
      for (const wake of waiting.splice(0)) wake();
    },
    async find(match: (item: T, index: number) => boolean): Promise<T> {
      for (;;) {
        const found = items.find(match);
        if (found !== undefined) return found;
        await new Promise<void>((resolve) => waiting.push(resolve));
      }
    },
  };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/** An engine with two ready bots, Ada and Bo, and Ada's task followed as an app follows it. */
async function engine() {
  const home = join(tempDir("engine-retry-reply-"), "home");
  const clock = manualClock();
  clock.advance(60 * MINUTE);
  /** What each of Ada's runs of the person's message does, next first. */
  const scripts: ScriptStep[][] = [];
  /** What the engine gave Ada's agent, a turn each. */
  const given: { text: string; context: string }[] = [];
  /** Bo's runs, each held until it is told what to answer. */
  const runs = arrivals<(reply: string) => void>();
  /** Ada's pauses, each held until it is let go. */
  const pauses = arrivals<() => void>();
  let limit: string | undefined;
  let interrupt = async (): Promise<void> => {};

  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const isBo = basename(input.cwd) === "bo";
      const turns: ScriptStep[][] = [];
      let answer: string[] = [];
      const sleep = () =>
        new Promise<void>((resolve) => {
          const pieces = answer;
          if (!isBo) return pauses.push(resolve);
          runs.push((reply) => {
            pieces.push(reply);
            resolve();
          });
        });
      const session = await new ScriptedAgent({ turns, clock: { sleep } }).openSession(input);
      if (!isBo) interrupt = () => session.interruptTurn();
      return {
        // An interrupt under a limit ends the turn as the limit does, a call it waits on with it.
        subscribe: (listener) =>
          session.subscribe((event) =>
            listener(
              limit !== undefined && event.type === "turn_ended"
                ? {
                    type: "turn_ended",
                    turnId: event.turnId,
                    outcome: "failed",
                    failure: { kind: "usage_limit", resetsAt: limit },
                  }
                : event,
            ),
          ),
        startTurn: (turn) => {
          answer = [];
          if (isBo) turns.push([HOLD, { type: "say", pieces: answer }]);
          else {
            given.push({ text: turn.text, context: turn.context ?? "" });
            turns.push(turn.text.includes(MESSAGE) ? (scripts.shift() ?? []) : []);
          }
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (request) => session.respond(request),
        close: () => session.close(),
      };
    },
  };

  let peer!: Peer;
  let events = arrivals<Frame>();
  let snapshots = arrivals<Frame>();
  let watch!: Peer;
  let close = async (): Promise<void> => {};
  const start = async () => {
    const running = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", adapter]]),
      env: {},
      clock,
    });
    close = () => running.close();
    peer = await owner(running.port);
    const watching = await owner(running.port);
    const seen = arrivals<Frame>();
    const shown = arrivals<Frame>();
    [watch, events, snapshots] = [watching, seen, shown];
    void (async () => {
      for (;;) {
        const frame = await watching.next();
        if (frame.t === "task.snapshot") shown.push(frame);
        if (frame.t !== "task.events") continue;
        for (const event of frame.events as Frame[]) seen.push(event);
      }
      // It reads until the connection closes.
    })().catch(() => {});
  };
  onTestFinished(() => close());
  await start();

  let ids = 0;
  const command = async (kind: string, payload: Frame): Promise<string[]> => {
    const id = `command-${++ids}`;
    peer.send({ t: "command", id, kind, payload });
    const answer = await until(peer, (frame) => frame.id === id);
    expect(answer.ok, `${kind}: ${String(answer.reason)}`).toBe(true);
    return answer.made as string[];
  };
  /** The next event of Ada's task that matches, one already seen included. */
  const happened = (kind: string, match: (payload: Frame) => boolean = () => true) =>
    events.find((event) => event.kind === kind && match(event.payload as Frame));

  peer.send({ t: "follow", stream: "shell" });
  for (const name of ["Ada", "Bo"]) {
    const [botId] = await command("bot.create", {
      name,
      job: "",
      agent: "codex",
      permissions: "full",
    });
    await until(
      peer,
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
    );
  }
  peer.send({ t: "unfollow", stream: "shell" });
  const [taskId] = (await command("task.create", { botId: "ada" })) as [string];

  const follow = async () => {
    watch.send({ t: "follow", stream: "task", taskId });
    await snapshots.find(() => true);
  };
  const task = async () => {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (frame) => frame.t === "task.snapshot");
    peer.send({ t: "unfollow", stream: "task", taskId });
    return {
      messages: shown.messages as Frame[],
      turns: shown.turns as Frame[],
      items: shown.items as Frame[],
    };
  };
  await follow();

  const ended = ({ turnId }: Attempt) => happened("turn.ended", (each) => each.turnId === turnId);
  const resetIn = (ms: number) => new Date(clock.now() + ms).toISOString();

  return {
    command,
    given,
    task,
    ended,
    /** Sends the person's message, whose run plays `steps`. */
    async send(steps: ScriptStep[], text = MESSAGE): Promise<Attempt> {
      if (text === MESSAGE) scripts.push(steps);
      const [messageId] = await command("message.send", { taskId, text });
      const { payload } = await happened("message.sent", (each) => each.messageId === messageId);
      return { taskId, turnId: String((payload as Frame).startsTurn) };
    },
    /** The turn's call, taken by the engine and now waiting for Bo. */
    waiting: ({ turnId }: Attempt) =>
      happened(
        "item.changed",
        (each) =>
          each.turnId === turnId && each.engineTool === "message_bot" && each.status === "running",
      ),
    /** The usage limit, now: the turn ends, and a call it waits on is cut off with it. */
    async cut(attempt: Attempt) {
      limit = resetIn(MINUTE);
      await interrupt();
      limit = undefined;
      await ended(attempt);
    },
    /** A step that stops the run on the limit, with its reset a minute after `ms` more. */
    limited: (ms = 0): ScriptStep => ({
      type: "end",
      outcome: "failed",
      failure: { kind: "usage_limit", resetsAt: resetIn(ms + MINUTE) },
    }),
    /** The engine noted that a wait gave up, `times` over: the reply comes back by itself. */
    async gaveUp(times = 1) {
      const late = (event: Frame) =>
        event.kind === "handoff.late" && (event.payload as Frame).late !== false;
      await events.find(() => events.items.filter(late).length >= times);
    },
    schedule: ({ turnId }: Attempt) => command("turn.retry.schedule", { turnId }),
    /** The reset comes: the scheduled retry of `attempt` runs and plays `steps`. */
    async reset({ turnId }: Attempt, steps: ScriptStep[]): Promise<Attempt> {
      scripts.push(steps);
      clock.advance(MINUTE);
      const { payload } = await happened("turn.queued", (each) => each.retryOf === turnId);
      return { taskId, turnId: String((payload as Frame).turnId) };
    },
    /** Bo's run `n` (from 1), held at work, answers. */
    async answer(n = 1, reply = REPLY) {
      await runs.find((_, index) => index === n - 1);
      runs.items[n - 1]!(reply);
    },
    atWork: (n = 1) => runs.find((_, index) => index === n - 1),
    /** Ada's run, held at its pause, and let go on from there. */
    paused: () => pauses.find(() => true),
    letGo: () => pauses.items[0]!(),
    /** The engine starts again; `change` changes its record while it is closed. */
    async restart(change?: (db: DatabaseSync) => void) {
      await close();
      if (change) {
        const db = new DatabaseSync(join(home, "record.sqlite"));
        change(db);
        db.close();
      }
      await start();
      await follow();
    },
    /** Bo's replies that are messages in Ada's chat. */
    replies: async () =>
      (await task()).messages.filter((each) => each.fromBot === "bo").map((each) => each.text),
    /** A reply came back to Ada's chat as a message. */
    cameBack: (reply = REPLY) =>
      happened("message.sent", (each) => each.fromBot === "bo" && each.text === reply),
    /** What Ada said: what each of its calls told it, in order. */
    told: async () =>
      (await task()).messages.filter((each) => each.role === "bot").map((each) => each.text),
    /** The requests to Bo that Ada's chat shows as sent, each by the turn its row is in. */
    shown: async () =>
      (await task()).items
        .filter((each) => each.messagedBotId === "bo")
        .map(({ turnId, status, asked }) => ({ turnId, status, asked })),
  };
}

type Engine = Awaited<ReturnType<typeof engine>>;

/** The person writes again, and Ada's agent is given no reply with it. */
async function nothingLeftToGive(e: Engine) {
  await e.ended(await e.send([], "Thanks."));
  expect(e.given.at(-1)!.text).toContain("Thanks.");
  expect(e.given.at(-1)!.context).not.toContain(LATE_REPLIES_INTRO);
}

/** Ada asks Bo and waits, and the usage limit cuts the wait off. */
async function cutOff(e: Engine): Promise<Attempt> {
  const first = await e.send([ask("one", true)]);
  await e.atWork();
  await e.cut(first);
  await e.gaveUp();
  return first;
}

describe("a reply a retried run asked for arrives once (#4233)", () => {
  it("#4233: the retry waits again: the reply is its answer, and no message in the chat too", async () => {
    const e = await engine();
    const first = await cutOff(e);
    await e.schedule(first);
    const retry = await e.reset(first, [ask("one", true)]);
    await e.waiting(retry);
    await e.answer();
    await e.ended(retry);
    expect(await e.told()).toEqual([REPLY]);
    expect(await e.replies()).toEqual([]);
    await nothingLeftToGive(e);
  });

  it("#4233: two retries in a row that both wait: the reply is the last one's answer alone", async () => {
    const e = await engine();
    const first = await cutOff(e);
    await e.schedule(first);
    const second = await e.reset(first, [ask("one", true)]);
    await e.waiting(second);
    await e.cut(second);
    await e.gaveUp(2);
    await e.schedule(second);
    const third = await e.reset(second, [ask("one", true)]);
    await e.waiting(third);
    await e.answer();
    await e.ended(third);
    expect(await e.told()).toEqual([REPLY]);
    expect(await e.replies()).toEqual([]);
  });

  it("#4233: a retry cut off while it waits still has the reply come back to the chat, once", async () => {
    const e = await engine();
    const first = await cutOff(e);
    await e.schedule(first);
    const retry = await e.reset(first, [ask("one", true)]);
    await e.waiting(retry);
    await e.cut(retry);
    await e.gaveUp(2);
    await e.answer();
    await e.cameBack();
    expect(await e.replies()).toEqual([REPLY]);
    expect(await e.told()).toEqual([]);
  });

  it("#4233: the person writes while the retry waits: the reply still comes back to the chat, once", async () => {
    const e = await engine();
    const first = await cutOff(e);
    await e.schedule(first);
    const retry = await e.reset(first, [ask("one", true)]);
    await e.waiting(retry);
    const written = await e.send([], "Look at the older logs too.");
    await e.gaveUp(2);
    await e.ended(retry);
    await e.ended(written);
    expect(await e.told()).toEqual([expect.stringMatching(/Its reply did not come in time\./)]);
    await e.answer();
    await e.cameBack();
    expect(await e.replies()).toEqual([REPLY]);
    expect((await e.task()).turns).toHaveLength(3);
  });

  it.each([
    ["", false],
    [", the engine restarting in between", true],
  ])(
    "#4233: a reply that came before the retry%s is one message, given to the retry and to no turn after it",
    async (_, restarts) => {
      const e = await engine();
      const first = await cutOff(e);
      await e.answer();
      await e.cameBack();
      if (restarts) await e.restart();
      await e.schedule(first);
      const retry = await e.reset(first, [ask("one", true)]);
      await e.ended(retry);
      expect(e.given.at(-1)!.context).toContain(LATE_REPLIES_INTRO);
      expect(e.given.at(-1)!.context).toContain(REPLY);
      expect(await e.told()).toEqual([REPLY]);
      expect(await e.replies()).toEqual([REPLY]);
      await nothingLeftToGive(e);
    },
  );

  it("#4233: a reply that comes while the retry runs, before it asks, is not given again on the next turn", async () => {
    const e = await engine();
    const first = await cutOff(e);
    await e.schedule(first);
    const retry = await e.reset(first, [HOLD, ask("one", true)]);
    await e.paused();
    await e.answer();
    await e.cameBack();
    e.letGo();
    await e.ended(retry);
    expect(await e.told()).toEqual([REPLY]);
    expect(await e.replies()).toEqual([REPLY]);
    await nothingLeftToGive(e);
  });

  it("#4233: a reply that started its own run, waiting behind the retry, is left to that run", async () => {
    const e = await engine();
    const first = await e.send([ask("one", false), e.limited()]);
    await e.atWork();
    await e.ended(first);
    await e.schedule(first);
    const retry = await e.reset(first, [HOLD, ask("one", true)]);
    await e.paused();
    await e.answer();
    await e.cameBack();
    e.letGo();
    await e.ended(retry);
    const { turns } = await e.task();
    expect(turns).toHaveLength(3);
    await e.ended({ taskId: retry.taskId, turnId: String(turns.at(-1)!.id) });
    const [one, two, ...more] = await e.told();
    expect(one).toMatch(/^Started task \S+ of Bo\.$/);
    expect(two).toBe(one);
    expect(more).toEqual([]);
    expect(await e.replies()).toEqual([REPLY]);
    expect(e.given.at(-1)!.context).toContain(REPLY);
  });
});

describe("a request a run cut off by the limit made shows in the chat once (#4233)", () => {
  it.each([
    ["", false],
    [", the engine restarting in between", true],
  ])(
    "#4233: cut off while it waited, it shows in the run that made it, before and after the retry%s",
    async (_, restarts) => {
      const e = await engine();
      const first = await cutOff(e);
      const card = [{ turnId: first.turnId, status: "interrupted", asked: ASK }];
      expect(await e.shown()).toEqual(card);
      if (restarts) await e.restart();
      expect(await e.shown()).toEqual(card);
      await e.schedule(first);
      const retry = await e.reset(first, [ask("one", true)]);
      if (restarts) await e.ended(retry);
      else {
        await e.waiting(retry);
        await e.answer();
        await e.ended(retry);
      }
      expect(await e.shown()).toEqual(card);
    },
  );

  it("#4233: two retries in a row show no more than the first run's", async () => {
    const e = await engine();
    const first = await cutOff(e);
    await e.schedule(first);
    const second = await e.reset(first, [ask("one", true)]);
    await e.waiting(second);
    await e.cut(second);
    await e.gaveUp(2);
    await e.schedule(second);
    const third = await e.reset(second, [ask("one", true)]);
    await e.waiting(third);
    await e.answer();
    await e.ended(third);
    expect(await e.shown()).toEqual([{ turnId: first.turnId, status: "interrupted", asked: ASK }]);
  });

  it("#4233: the same request made twice on purpose shows twice, the one cut off included", async () => {
    const e = await engine();
    const first = await e.send([ask("one", false), ask("two", true)]);
    await e.atWork(2);
    await e.cut(first);
    const card = { turnId: first.turnId, status: "completed", asked: ASK };
    expect(await e.shown()).toEqual([card, { ...card, status: "interrupted" }]);
  });
});

describe("a reply doesn't stop a retry that waits for the reset (#4233)", () => {
  /** Ada asks Bo without waiting, stops on the limit, and the person has the run tried again. */
  async function scheduled(e: Engine, asks = [ask("one", false)]): Promise<Attempt> {
    const first = await e.send([...asks, e.limited()]);
    await e.ended(first);
    await e.schedule(first);
    return first;
  }

  it.each([
    ["", false],
    [", the engine restarting in between", true],
  ])(
    "#4233: the reply shows in the chat, and the retry runs at the reset and is given it%s",
    async (_, restarts) => {
      const e = await engine();
      const first = await scheduled(e);
      await e.answer();
      await e.cameBack();
      const before = await e.task();
      expect(before.turns).toHaveLength(1);
      expect(before.turns[0]).toMatchObject({ retry: { state: "scheduled" } });
      if (restarts) await e.restart();
      const retry = await e.reset(first, [{ type: "say", pieces: ["All done."] }]);
      await e.ended(retry);
      expect(e.given).toHaveLength(2);
      expect(e.given[1]!.text).toContain(MESSAGE);
      expect(e.given[1]!.context).toContain(REPLY);
      expect((await e.told()).at(-1)).toBe("All done.");
      expect((await e.task()).turns).toHaveLength(2);
      expect(await e.replies()).toEqual([REPLY]);
      await nothingLeftToGive(e);
    },
  );

  it("#4233: a second retry is given the reply the first retry was given", async () => {
    const e = await engine();
    const first = await scheduled(e);
    await e.answer();
    await e.cameBack();
    const second = await e.reset(first, [e.limited(MINUTE)]);
    await e.ended(second);
    await e.schedule(second);
    const third = await e.reset(second, []);
    await e.ended(third);
    expect(e.given).toHaveLength(3);
    for (const { context } of e.given.slice(1)) expect(context).toContain(REPLY);
    expect(await e.replies()).toEqual([REPLY]);
    await nothingLeftToGive(e);
  });

  it("#4233: two requests made on purpose: the retry is given both replies", async () => {
    const e = await engine();
    const first = await scheduled(e, [ask("one", false), ask("two", false)]);
    await e.answer(1, "Build 41.");
    await e.answer(2, "Build 42.");
    await e.cameBack("Build 41.");
    await e.cameBack("Build 42.");
    const retry = await e.reset(first, []);
    await e.ended(retry);
    expect((await e.task()).turns).toHaveLength(2);
    expect([...(await e.replies())].sort()).toEqual(["Build 41.", "Build 42."]);
    expect(e.given.at(-1)!.context).toContain("Build 41.");
    expect(e.given.at(-1)!.context).toContain("Build 42.");
  });

  it("#4233: when the person cancels the retry, the next message is given the reply", async () => {
    const e = await engine();
    const first = await scheduled(e);
    await e.answer();
    await e.cameBack();
    await e.command("turn.retry.cancel", { turnId: first.turnId });
    await e.ended(await e.send([], "What did Bo say?"));
    expect(e.given.at(-1)!.context).toContain(REPLY);
    expect(await e.replies()).toEqual([REPLY]);
  });
});

describe("a reply kept for a retry the archive cancels (#4311)", () => {
  it.each([
    ["", false],
    [", the engine restarting in between", true],
  ])(
    "#4311: the retry never runs after a restore, and the next message is given the reply, as after a cancel%s",
    async (_, restarts) => {
      const e = await engine();
      const first = await e.send([ask("one", false), e.limited()]);
      await e.ended(first);
      await e.schedule(first);
      await e.answer();
      await e.cameBack();
      await e.command("task.archive", { taskId: first.taskId });
      expect((await e.task()).turns[0]).toMatchObject({
        retry: { state: "cancelled", why: "stop" },
      });
      if (restarts) await e.restart();
      await e.command("task.restore", { taskId: first.taskId });
      await e.ended(await e.send([], "What did Bo say?"));
      expect(e.given).toHaveLength(2);
      expect(e.given[1]!.text).toContain("What did Bo say?");
      expect(e.given[1]!.context).toContain(REPLY);
      expect((await e.task()).turns).toHaveLength(2);
      expect(await e.replies()).toEqual([REPLY]);
    },
  );
});

describe("a retry and the most tasks one message leads to (#4407)", () => {
  it("#4407: at the limit a retry still finds the task its first attempt started, which counts once, and starts no other", async () => {
    const e = await engine();
    const first = await e.send([ask("one", false), e.limited()]);
    await e.ended(first);
    await e.schedule(first);
    // The message has started one task: as if it had started 29 more.
    await e.restart((db) => {
      const { changes } = db.prepare("UPDATE message_starts SET tasks = 30 WHERE tasks = 1").run();
      expect(changes).toBe(1);
    });
    const retry = await e.reset(first, [
      ask("one", false),
      ask("two", false, "Which build fixed them?"),
    ]);
    await e.ended(retry);
    const [before, found, other] = (await e.told()) as string[];
    expect(found).toContain(before!.match(/task (\S+)/)![1]);
    expect(other).toContain("This message has already started 30 tasks. Ask again to start more.");
  });
});
