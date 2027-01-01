// More answers from other bots waiting in a chat than one run can be given (#8946): each run gives
// the oldest that fit, and only those count as given. Through a whole engine with scripted agents:
// Pip asks June many times, and June answers when the test says, in time for none to start a run.
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { MAX_TASKS_PER_TURN } from "../src/tools/tool.ts";
import {
  fitHandoff,
  fitLateReplies,
  HANDED_INTRO,
  HANDOFF_MESSAGE_CHARS,
} from "../src/turns/handoff.ts";
import { asksForWords, carriedFrom, ownersTurn, wordsMayManage } from "../src/turns/speaker.ts";
import { MAX_REPLY_CHARS } from "../src/tools/message-bot.ts";
import type * as Schema from "../src/schema.ts";
import type { Message } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { testRecord } from "./helpers.ts";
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

// The record's own connection, as the engine lets no other one in.
const opened = vi.hoisted(() => ({ db: undefined as DatabaseSync | undefined }));
vi.mock("../src/schema.ts", async (actual) => {
  const real = await actual<typeof Schema>();
  const openDatabase: typeof Schema.openDatabase = (...given) =>
    (opened.db = real.openDatabase(...given));
  return { ...real, openDatabase };
});

const MINUTE = 60_000;
/** June's answer `n`, as long as one may be. */
const answer = (n: number): string =>
  `Answer ${n}: ${"word ".repeat(2000)}`.slice(0, MAX_REPLY_CHARS);
const upTo = (last: number, first = 1) =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

/** An engine with the bots Pip and June, their team, and what each of Pip's runs was given. */
async function engine() {
  const home = join(tempDir("engine-late-answers-"), "home");
  const clock = manualClock();
  clock.advance(60 * MINUTE);
  const given: { context: string; history: string }[] = [];
  const scripts: ScriptStep[][] = [];
  /** June's runs, each held until it is told what to answer. */
  const runs: ((words: string) => void)[] = [];
  /** Whether each of Pip's sessions asks before changes. */
  const modes: unknown[] = [];
  /** Holds Pip's next session back while it opens. */
  let gate: Promise<void> | undefined;
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => ({
      ...new ScriptedAgent({ turns: [] }).capabilities(),
      canSteer: false,
      asksEveryTime: true,
    }),
    async openSession(input) {
      const isJune = basename(input.cwd) === "june";
      if (!isJune) {
        modes.push(input.permissionMode);
        await gate;
      }
      const turns: ScriptStep[][] = [];
      let words: string[] = [];
      const sleep = () =>
        new Promise<void>((resolve) => {
          const said = words;
          if (isJune) runs.push((text) => (said.push(text), resolve()));
        });
      const session = await new ScriptedAgent({ turns, clock: { sleep } }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          words = [];
          if (isJune)
            turns.push([
              { type: "pause", ms: 1 },
              { type: "say", pieces: words },
            ]);
          else {
            given.push({ context: turn.context ?? "", history: turn.history ?? "" });
            turns.push(scripts.shift() ?? []);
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
  let close = async (): Promise<void> => {};
  const start = async () => {
    const running = await startEngine({
      ...{ home, ownerSecret: SECRET, env: {}, clock, people: true },
      agents: new Map([["codex", adapter]]),
    });
    close = () => running.close();
    peer = await owner(running.port);
  };
  onTestFinished(() => close());
  await start();
  const until = async (match: (frame: Frame) => boolean): Promise<Frame> => {
    for (;;) {
      const frame = await peer.next();
      if (match(frame)) return frame;
    }
  };

  let ids = 0;
  const command = async (kind: string, payload: Frame): Promise<string> => {
    const id = `command-${++ids}`;
    peer.send({ t: "command", id, kind, payload });
    const frame = await until((each) => each.id === id);
    expect(frame.ok, `${kind}: ${String(frame.reason)}`).toBe(true);
    return (frame.made as string[])[0]!;
  };
  peer.send({ t: "follow", stream: "shell" });
  for (const name of ["Pip", "June"]) {
    const botId = await command("bot.create", {
      ...{ name, job: "", agent: "codex", permissions: "full" },
    });
    await until(
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
    );
  }
  peer.send({ t: "unfollow", stream: "shell" });
  const teamId = await command("botTeam.create", {
    ...{ name: "Homes", goal: "Find a flat.", leadBotId: "pip" },
    members: [
      { botId: "pip", role: "" },
      { botId: "june", role: "Reads the listings" },
    ],
  });

  /** The task as an app is shown it now. */
  const shown = async (taskId: string) => {
    peer.send({ t: "follow", stream: "task", taskId });
    const { turns, messages, requests } = await until((each) => each.t === "task.snapshot");
    peer.send({ t: "unfollow", stream: "task", taskId });
    const cameBack = (messages as Frame[]).filter((each) => each.fromBot === "june");
    return {
      turns: turns as { id: string; status: string }[],
      requests: requests as Frame[],
      cameBack,
    };
  };
  const became = (taskId: string, turnId: string, status: string) =>
    vi.waitFor(async () =>
      expect((await shown(taskId)).turns.find(({ id }) => id === turnId)?.status).toBe(status),
    );
  /** The person writes, and that run plays `steps`. */
  const send = async (taskId: string, steps: ScriptStep[] = []) => {
    scripts.push(steps);
    // What a run is given is told apart by when it was.
    clock.advance(1000);
    await command("message.send", { taskId, text: "What do you have?" });
    return (await shown(taskId)).turns.at(-1)!.id;
  };
  return {
    ...{ command, shown, became, send, clock, home, modes, given },
    chat: () => command("botTeam.chat", { teamId }),
    task: () => command("task.create", { botId: "pip" }),
    /** Pip asks June `count` times, in as many runs as that takes, and plays `last` in the last. */
    async asks(taskId: string, count: number, last: ScriptStep) {
      const asked = upTo(count).map((n): ScriptStep => ({
        ...{ type: "tool", id: `ask-${n}`, tool: "message_bot" },
        input: { bot: "June", message: `Question ${n}` },
      }));
      while (asked.length > MAX_TASKS_PER_TURN) {
        const turnId = await send(taskId, asked.splice(0, MAX_TASKS_PER_TURN));
        await became(taskId, turnId, "finished");
      }
      return send(taskId, [...asked, last]);
    },
    /** June answers the `count` questions, oldest first. */
    async answers(taskId: string, count: number) {
      for (const n of upTo(count)) {
        await vi.waitFor(() => expect(runs.length).toBeGreaterThanOrEqual(n));
        runs[n - 1]!(answer(n));
        await vi.waitFor(async () => expect((await shown(taskId)).cameBack).toHaveLength(n));
      }
    },
    /** The person writes, and the answers that run's bot was given, each as often as it was. */
    async gives(taskId: string, steps?: ScriptStep[], status = "finished") {
      const turnId = await send(taskId, steps);
      await became(taskId, turnId, status);
      return { turnId, ...this.last() };
    },
    /** Pip's next run that no message of the person's starts plays `steps`. */
    plays: (steps: ScriptStep[]) => void scripts.push(steps),
    /** What Pip's last run was given: which answers, and how many it was told wait. */
    last() {
      const { context, history } = given.at(-1)!;
      const found = `${context}\n${history}`.matchAll(/Answer (\d+):/gu);
      return {
        answers: [...found].map(([, n]) => Number(n)),
        wait: Number(/(\d+) more came after these/u.exec(context)?.[1] ?? 0),
      };
    },
    async restart(change?: (open: DatabaseSync) => void) {
      await close();
      if (change) {
        const open = new DatabaseSync(join(home, "record.sqlite"));
        change(open);
        open.close();
      }
      await start();
    },
    async stop() {
      await close();
    },
    /** Pip's sessions wait to open until the function this gives is called. */
    held() {
      const { promise, resolve } = Promise.withResolvers<void>();
      gate = promise;
      return resolve;
    },
  };
}

const HOLD: ScriptStep = { type: "pause", ms: 1 };
/** A command to allow, with a yes the agent's program goes on using for its session. */
const LISTS = {
  ...{ type: "ask", id: "lists", kind: "approval", prompt: "git status" },
  options: [
    { id: "accept", label: "Allow" },
    { id: "acceptForSession", label: "Allow for this session" },
    { id: "decline", label: "Decline" },
  ],
  action: { kind: "command", command: "git status", exact: true },
} satisfies ScriptStep;

/** A team's chat in which `count` answers wait: they came while Pip was at work, then a Stop. */
async function stoppedChat(count: number) {
  const e = await engine();
  const chat = await e.chat();
  const turnId = await e.asks(chat, count, HOLD);
  await e.answers(chat, count);
  await e.command("botTeam.stop", { taskId: chat });
  await e.became(chat, turnId, "stopped");
  const { turns } = await e.shown(chat);
  expect(turns.at(-1)!.id).toBe(turnId);
  return { e, chat };
}

it.each(["", ", with a restart before each"])(
  "#8946: twelve long answers that wait in a bot team's chat are all given, oldest first, over three runs%s",
  async (how) => {
    const { e, chat } = await stoppedChat(12);
    const next = async () => {
      if (how) await e.restart();
      return e.gives(chat);
    };
    expect(await next()).toMatchObject({ answers: upTo(5), wait: 7 });
    const second = await next();
    expect(second.wait).toBe(2);
    expect(second.answers.filter((n) => n > 5)).toEqual(upTo(10, 6));
    const third = await next();
    expect(third.wait).toBe(0);
    expect(third.answers.filter((n) => n > 10)).toEqual([11, 12]);
  },
);

it("#8946: answers that wait don't count as given to a run stopped before its bot had them", async () => {
  const { e, chat } = await stoppedChat(7);
  const open = e.held();
  await e.restart();
  const turnId = await e.send(chat);
  await e.became(chat, turnId, "running");
  await e.command("turn.stop", { turnId });
  open();
  await e.became(chat, turnId, "stopped");
  expect(await e.gives(chat)).toMatchObject({ answers: upTo(5), wait: 2 });
  expect(await e.gives(chat)).toMatchObject({ answers: [6, 7], wait: 0 });
  expect(await e.gives(chat)).toMatchObject({ answers: [], wait: 0 });
});

it("#8946: a run tried again after a usage limit is given the same answers again, and the run after it the rest", async () => {
  const e = await engine();
  const task = await e.task();
  const limited = (): ScriptStep => {
    const resetsAt = new Date(e.clock.now() + MINUTE).toISOString();
    return { type: "end", outcome: "failed", failure: { kind: "usage_limit", resetsAt } };
  };
  const again = async (turnId: string) => {
    e.clock.advance(MINUTE);
    const newest = async () => (await e.shown(task)).turns.at(-1)!.id;
    await vi.waitFor(async () => expect(await newest()).not.toBe(turnId));
    return newest();
  };
  const first = await e.asks(task, 7, limited());
  await e.became(task, first, "failed");
  await e.command("turn.retry.schedule", { turnId: first });
  await e.answers(task, 7);
  expect((await e.shown(task)).turns.at(-1)!.id).toBe(first);
  const retry = await again(first);
  await e.became(task, retry, "finished");
  expect(e.last()).toEqual({ answers: upTo(5), wait: 2 });

  const cut = await e.gives(task, [limited()], "failed");
  expect(cut).toMatchObject({ answers: [6, 7], wait: 0 });
  await e.command("turn.retry.schedule", { turnId: cut.turnId });
  await e.became(task, await again(cut.turnId), "finished");
  expect(e.last()).toEqual({ answers: [6, 7], wait: 0 });
  expect(await e.gives(task)).toMatchObject({ answers: [], wait: 0 });
});

/** Answer 7 holds the words of Kit, a Member of the team. */
const sevenFromKit = (open: DatabaseSync) => {
  open.exec(`INSERT INTO people (id, name, role, added_at) VALUES ('kit', 'Kit', 'member', 1)`);
  open.exec(`UPDATE messages SET person_id = 'kit', allowed = 'operate'
    WHERE from_task IS NOT NULL AND text LIKE 'Answer 7:%'`);
};

/** What the words of each of these runs let it do, once the engine is closed. */
async function limits(e: Awaited<ReturnType<typeof engine>>, turnIds: string[]) {
  await e.stop();
  const record = testRecord(join(e.home, "record.sqlite"));
  onTestFinished(() => record.close());
  return turnIds.map((turnId) =>
    record.view((state) => ({
      manages: wordsMayManage(state, turnId),
      asks: asksForWords(state, turnId),
      owners: ownersTurn(state, turnId),
      carries: carriedFrom(state, turnId)?.allowed,
    })),
  );
}
const HELD = { manages: false, asks: true, owners: false, carries: "operate" };
const FREE = { manages: true, asks: false, owners: true, carries: "manage" };

const BACK = ", with the clock set back before the first";
it.each(["", ", with a restart between them", BACK])(
  "#8946: a Member's words in an answer that waits hold the run that leaves it out as they hold the next, which is given it, with no yes that lasts%s",
  async (how) => {
    const { e, chat } = await stoppedChat(7);
    await e.restart(sevenFromKit);
    /** A run that asks to run a command, and what the person may answer there. */
    const asks = async () => {
      const turnId = await e.send(chat, [LISTS]);
      const offered = await vi.waitFor(async () => {
        const card = (await e.shown(chat)).requests.find((each) => each.turnId === turnId);
        expect(card).toMatchObject({ status: "open" });
        return (card!.options as Frame[]).map((each) => each.id);
      });
      const answer = { optionId: "accept" };
      await e.command("request.answer", { turnId, requestId: LISTS.id, answer });
      await e.became(chat, turnId, "finished");
      return { turnId, offered, ...e.last() };
    };
    if (how === BACK) e.clock.jump(-10 * MINUTE);
    const before = await asks();
    if (how && how !== BACK) await e.restart();
    const [given, after] = [await asks(), await asks()];
    expect(before.answers).toEqual(upTo(5));
    expect(given.answers.filter((n) => n > 5)).toEqual([6, 7]);
    const once = ["accept", "decline"];
    const lasting = ["accept", "acceptForSession", "decline"];
    expect([before.offered, given.offered, after.offered]).toEqual([once, once, lasting]);
    const turnIds = [before, given, after].map((each) => each.turnId);
    expect(await limits(e, turnIds)).toEqual([HELD, HELD, FREE]);
  },
);

/** An ordinary chat whose first run a usage limit ended, to be tried again once it has reset. */
async function limitedTask(count: number) {
  const e = await engine();
  const task = await e.task();
  const resetsAt = new Date(e.clock.now() + 2 * MINUTE).toISOString();
  const failure = { kind: "usage_limit", resetsAt } as const;
  const first = await e.asks(task, count, { type: "end", outcome: "failed", failure });
  await e.became(task, first, "failed");
  await e.command("turn.retry.schedule", { turnId: first });
  await e.answers(task, count);
  const again = async (turnId = first) => {
    e.clock.advance(3 * MINUTE);
    return vi.waitFor(async () => {
      const last = (await e.shown(task)).turns.at(-1)!.id;
      expect(last).not.toBe(turnId);
      return last;
    });
  };
  return { e, task, again };
}

it("#8946: a Member's words in an answer that waits hold a run tried again after a usage limit that leaves it out", async () => {
  const { e, task, again } = await limitedTask(7);
  await e.restart(sevenFromKit);
  const retry = await again();
  await e.became(task, retry, "finished");
  expect(e.last()).toMatchObject({ answers: upTo(5), wait: 2 });
  expect(await limits(e, [retry])).toEqual([HELD]);
});

it("#8946: a Member's words in an answer that one try left out hold the next, also when that answer went elsewhere meanwhile", async () => {
  const { e, task, again } = await limitedTask(7);
  await e.restart(sevenFromKit);
  const resetsAt = new Date(e.clock.now() + 5 * MINUTE).toISOString();
  e.plays([{ type: "end", outcome: "failed", failure: { kind: "usage_limit", resetsAt } }]);
  const cut = await again();
  await e.became(task, cut, "failed");
  expect(e.last()).toMatchObject({ answers: upTo(5), wait: 2 });
  await e.command("turn.retry.schedule", { turnId: cut });
  // As if another run had asked for it: what this one asked itself counts here in any case.
  opened.db!.exec("UPDATE handoffs SET source_turn_id = turn_id");
  opened.db!.exec("UPDATE messages SET handed_at = 1 WHERE text LIKE 'Answer 7:%'");
  const retry = await again(cut);
  await e.became(task, retry, "finished");
  expect(e.last()).toMatchObject({ wait: 1 });
  expect(await limits(e, [cut, retry])).toEqual([HELD, HELD]);
});

it("#8946: a run opened without asking, as a Member's answer came after that, ends when the person who began it is made a Member", async () => {
  const { e, task, again } = await limitedTask(1);
  await e.restart((open) => {
    open.exec(`INSERT INTO people (id, name, role, added_at)
      VALUES ('kit', 'Kit', 'member', 1), ('ana', 'Ana', 'manager', 1)`);
    open.exec("UPDATE messages SET person_id = 'ana', allowed = 'manage'");
  });
  const open = e.held();
  e.plays([HOLD]);
  const retry = await again();
  await vi.waitFor(() => expect(e.modes.at(-1)).toBe("full-access"));
  const row = opened.db!.prepare("SELECT * FROM messages WHERE from_task IS NOT NULL").get()!;
  const late = {
    ...{ ...row, id: "late", command_id: "late", ordinal: Number(row.ordinal) + 100 },
    ...{ text: answer(2), person_id: "kit", allowed: "operate", created_at: e.clock.now() - 1 },
  };
  const names = Object.keys(late);
  opened
    .db!.prepare(`INSERT INTO messages (${names.join()}) VALUES (${names.map(() => "?").join()})`)
    .run(...Object.values(late));
  const runs = e.given.length;
  open();
  await vi.waitFor(() => expect(e.given).toHaveLength(runs + 1));
  expect(e.last()).toMatchObject({ answers: [1], wait: 0 });
  await e.command("person.role.set", { personId: "ana", role: "member" });
  await e.became(task, retry, "stopped");
});

it("#8946: which answers a run left out is forgotten with its chat", async () => {
  const { e, chat: task } = await stoppedChat(7);
  await e.gives(task);
  const kept = () =>
    opened.db!.prepare("SELECT value FROM meta WHERE key LIKE 'left-out:%'").all().length;
  expect(kept()).toBe(1);
  await e.command("task.delete", { taskId: task });
  expect(kept()).toBe(0);
});

it("#8946: an answer of the person's that is the first of those that wait counts among those that are given", () => {
  const entries = upTo(7).map((n) => ({
    ...{ id: `${n}`, who: n === 1 ? "The person" : "The bot June", text: answer(n) },
    ...{ at: n, files: [] },
  }));
  const parts = { intro: "", files: [], earlier: false, moreFiles: false, readTask: false };
  const fit = fitHandoff({ ...parts, entries, timeZone: "UTC", oldest: true })!;
  const given = [...fit.text.matchAll(/Answer (\d+):/gu)].map(([, n]) => Number(n));
  expect([given, fit.kept]).toEqual([upTo(5), 5]);
});

it("#8946: a run is told of the kinds among the answers it is given, not of those left out", async () => {
  const { e, chat } = await stoppedChat(7);
  const all = async () => {
    await e.gives(chat);
    return e.given.at(-1)!.context;
  };
  await e.restart((open) =>
    open.exec(`UPDATE messages SET handed_to_json = '{"botId":"june","taskId":"away","name":"June"}'
      WHERE text LIKE 'Answer 7:%'`),
  );
  expect(await all()).not.toContain(HANDED_INTRO);
  expect(await all()).toContain(HANDED_INTRO);
});

it("#9022: a run is told of exactly the answers it is given, also where fewer words first would leave room for one more", () => {
  const record = testRecord();
  onTestFinished(() => record.close());
  /** Five of the longest, a sixth of `length`, and one the person handed to another bot. */
  const give = (length: number) => {
    const replies = [...Array<number>(5).fill(HANDOFF_MESSAGE_CHARS), length, 10].map(
      (size, index) => ({
        ...{ id: `${index + 1}`, role: "person", fromBot: "june", fromTask: "away", file: null },
        ...{ text: `Answer ${index + 1}: `.padEnd(size, "x"), createdAt: index },
        ...(index === 6 && { handedTo: { botId: "june", taskId: "away", name: "June" } }),
      }),
    ) as unknown as Message[];
    const { text, kept } = fitLateReplies(record, {
      ...{ replies, timeZone: "UTC", readRepliesFrom: undefined },
    })!;
    const answers = [...text.matchAll(/^Answer (\d+):/gmu)].map(([, n]) => Number(n));
    return {
      answers,
      kept,
      handed: text.includes(HANDED_INTRO),
      wait: /^\d+ more/mu.exec(text)?.[0],
    };
  };
  // The longest sixth answer that is given: one character more, and it waits.
  let [fits, waits] = [10, HANDOFF_MESSAGE_CHARS];
  while (waits - fits > 1) {
    const middle = Math.floor((fits + waits) / 2);
    if (give(middle).kept > 5) fits = middle;
    else waits = middle;
  }
  expect(give(fits)).toEqual({ answers: upTo(6), kept: 6, handed: false, wait: "1 more" });
  expect(give(waits)).toEqual({ answers: upTo(5), kept: 5, handed: false, wait: "2 more" });
  // Where all of them fit, it is told of each kind.
  expect(give(10)).toEqual({ answers: upTo(7), kept: 7, handed: true, wait: undefined });
});

it("#8946: an answer longer than a run is given of one is given cut, and counts as given", async () => {
  const { e, chat } = await stoppedChat(1);
  expect(answer(1).length).toBeGreaterThan(HANDOFF_MESSAGE_CHARS);
  expect(await e.gives(chat)).toMatchObject({ answers: [1], wait: 0 });
  expect(await e.gives(chat)).toMatchObject({ answers: [], wait: 0 });
});
