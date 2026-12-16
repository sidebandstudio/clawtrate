import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentCapabilities,
  type ScriptStep,
  type TurnLink,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import {
  FIRST_MESSAGE_FILES,
  LINK_ARCHIVED,
  LINK_GONE,
  LINK_NOT_YOURS,
} from "../src/turns/commands.ts";
import { MAX_MESSAGE_LINKS } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import {
  BEFORE_MESSAGE_LINKS,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// A second credential that may send but not read.
const SENDER = "sender-secret-5c1f-4a2e-8d73-9b0e";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === SENDER ? ["operate"] : real.credentialScopes(credential, ownerSecret),
  };
});

const SAY: ScriptStep[] = [{ type: "say", pieces: ["Got it"] }];
/** A turn that waits until the test lets it go. */
const HOLD: ScriptStep[] = [{ type: "pause", ms: 1 }, ...SAY];

/** What a turn or a steer of the scripted agent was given. */
interface Given {
  text: string;
  links?: readonly TurnLink[] | undefined;
}

/** An engine in a new home with the scripted agent as `codex`, and what its agent was given. */
async function engine(
  options: { turns?: ScriptStep[][]; capabilities?: Partial<AgentCapabilities> } = {},
) {
  let released = false;
  const held: (() => void)[] = [];
  const agent = new ScriptedAgent({
    turns: options.turns ?? Array.from({ length: 10 }, () => SAY),
    capabilities: options.capabilities ?? {},
    clock: {
      sleep: () =>
        released ? Promise.resolve() : new Promise<void>((resolve) => held.push(resolve)),
    },
  });
  const given: Given[] = [];
  const steered: Given[] = [];
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => (
          given.push({ text: turn.text, links: turn.links }),
          session.startTurn(turn)
        ),
        steerTurn: (steer) => (
          steered.push({ text: steer.text, links: steer.links }),
          session.steerTurn(steer)
        ),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const started = await startEngine({
    home: join(tempDir("engine-links-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    clock: manualClock(),
  });
  onTestFinished(() => started.close());
  const release = () => {
    released = true;
    for (const resolve of held.splice(0)) resolve();
  };
  return { port: started.port, given, steered, release };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

/** A bot made over the socket and ready, and a task of it named "Plan". */
async function botAndTask(peer: Peer) {
  peer.send({ t: "follow", stream: "shell" });
  const bot = await command(peer, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
  const botId = (bot.made as string[])[0] as string;
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  return { botId, taskId: await newTask(peer, botId, "Plan") };
}

async function newTask(peer: Peer, botId: string, title: string): Promise<string> {
  const task = await command(peer, "task.create", { botId, title });
  return (task.made as string[])[0] as string;
}

async function snapshot(peer: Peer, taskId: string): Promise<Frame> {
  peer.send({ t: "follow", stream: "task", taskId });
  const frame = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
  peer.send({ t: "unfollow", stream: "task", taskId });
  return frame;
}

const people = (frame: Frame) =>
  (frame.messages as Frame[]).filter((each) => each.role === "person");

it("F-778 gives the agent each passage and comment once, in selection order before the person's words", async () => {
  const { port, given } = await engine({ turns: [[{ type: "say", pieces: ["Got\n\nit"] }], SAY] });
  const peer = await owner(port);
  const { taskId } = await botAndTask(peer);
  await command(peer, "message.send", { taskId, text: "Start" });
  await vi.waitFor(async () =>
    expect(((await snapshot(peer, taskId)).messages as Frame[])[1]?.role).toBe("bot"),
  );
  const messageId = ((await snapshot(peer, taskId)).messages as Frame[])[1]!.id;
  const quotes = [
    { messageId, at: 4, text: "it", comment: "Slow down" },
    { messageId, at: 0, text: "Got\nit", comment: "Keep both" },
  ];
  await command(peer, "message.send", { taskId, text: "Thanks", quotes });
  await vi.waitFor(() =>
    expect(given[1]?.text).toBe(
      "> Quoting Ada:\n> it\n\nSlow down\n\n> Quoting Ada:\n> Got\n> it\n\nKeep both\n\nThanks",
    ),
  );
});

describe("a message that links tasks", () => {
  it("links one task or several, in the snapshot and a follower's events, and tells the agent", async () => {
    const { port, given } = await engine();
    const peer = await owner(port);
    const { botId, taskId } = await botAndTask(peer);
    const budget = await newTask(peer, botId, "Budget");
    // A name is cleaned and cut as a name is: one line, at most 60 characters.
    const trip = await newTask(peer, botId, `Trip\nto\u2028Rome ${"x".repeat(100)}`);
    const follower = await owner(port);
    follower.send({ t: "follow", stream: "task", taskId });
    await until(follower, (frame) => frame.t === "task.snapshot");

    const one = await command(peer, "message.send", { taskId, text: "Read this", links: [budget] });
    expect(one).toMatchObject({ ok: true });
    const sent = await until(
      follower,
      (frame) =>
        frame.t === "task.events" &&
        (frame.events as Frame[]).some((event) => event.kind === "message.sent"),
    );
    expect(
      (sent.events as Frame[]).find((event) => event.kind === "message.sent")?.payload,
    ).toMatchObject({
      role: "person",
      text: "Read this",
      links: [{ taskId: budget, name: "Budget", state: "open" }],
    });
    await vi.waitFor(() => expect(given).toHaveLength(1));
    expect(
      await command(peer, "message.send", { taskId, text: "And these", links: [trip, budget] }),
    ).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(given).toHaveLength(2));

    const shown = people(await snapshot(peer, taskId));
    const tripName = (shown[1]?.links as Frame[])[0]?.name as string;
    expect(tripName).toMatch(/^Trip to Rome x+$/);
    expect([...tripName]).toHaveLength(60);
    expect(shown.map((each) => [each.text, each.links])).toEqual([
      ["Read this", [{ taskId: budget, name: "Budget", state: "open" }]],
      [
        "And these",
        [
          { taskId: trip, name: tripName, state: "open" },
          { taskId: budget, name: "Budget", state: "open" },
        ],
      ],
    ]);
    // The agent is told in one marked line ahead of the words; the record keeps the words alone.
    expect(given[0]).toEqual({
      text: "Read this",
      links: [{ taskId: budget, name: "Budget" }],
    });
    expect(JSON.stringify(await snapshot(peer, taskId))).not.toContain("<linked-tasks>");
  });

  it("refuses each link it can't make, and the whole message with it", async () => {
    const { port } = await engine();
    const peer = await owner(port);
    const { botId, taskId } = await botAndTask(peer);
    const archived = await newTask(peer, botId, "Old");
    await command(peer, "task.archive", { taskId: archived });
    const deleted = await newTask(peer, botId, "Gone");
    await command(peer, "task.delete", { taskId: deleted });
    const other = await newTask(peer, botId, "Other");
    const many = Array.from({ length: MAX_MESSAGE_LINKS + 1 }, (_, n) => `task-${n}`);
    // A refusal for one link names it beside the sentence; one about the whole list names none.
    for (const [links, reason, refusedFor] of [
      [other, "A message links threads by their ids.", undefined],
      [[other, 7], "A message links threads by their ids.", undefined],
      [many, `A message links at most ${MAX_MESSAGE_LINKS} threads.`, undefined],
      [[other, other], "A thread is linked twice.", other],
      [[other, taskId], "A message can't link its own thread.", taskId],
      [[other, "no-such-task"], LINK_GONE, "no-such-task"],
      [[deleted], LINK_GONE, deleted],
      [[other, archived], LINK_ARCHIVED, archived],
    ] as const) {
      expect(
        await command(peer, "message.send", { taskId, text: "See", links }),
        JSON.stringify(links),
      ).toEqual({
        t: "result",
        id: expect.any(String),
        ok: false,
        reason,
        ...(refusedFor === undefined ? {} : { taskId: refusedFor }),
      });
    }
    // The same command again is answered as it was, its link named too.
    for (let n = 0; n < 2; n++) {
      peer.send({
        t: "command",
        id: "again",
        kind: "message.send",
        payload: {
          taskId,
          text: "See",
          links: [archived],
        },
      });
      expect(await until(peer, (frame) => frame.t === "result")).toEqual({
        t: "result",
        id: "again",
        ok: false,
        reason: LINK_ARCHIVED,
        taskId: archived,
      });
    }
    expect(people(await snapshot(peer, taskId))).toEqual([]);
    expect(await command(peer, "message.send", { taskId, text: "See", links: [] })).toMatchObject({
      ok: true,
    });
  });

  it("refuses a link from a caller that may send but not read, and takes its message without", async () => {
    const { port } = await engine();
    const { botId, taskId } = await botAndTask(await owner(port));
    const other = await newTask(await owner(port), botId, "Other");
    const sender = await connect(port);
    sender.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SENDER });
    expect(await sender.next()).toMatchObject({ t: "welcome", scopes: ["operate"] });
    const refused = await command(sender, "message.send", { taskId, text: "See", links: [other] });
    expect(refused).toMatchObject({ ok: false, reason: LINK_NOT_YOURS });
    // It is about every link the caller sent, so it names none.
    expect(refused).not.toHaveProperty("taskId");
    expect(await command(sender, "message.send", { taskId, text: "See" })).toMatchObject({
      ok: true,
    });
  });

  it("keeps a queued message's links until it runs; a cancelled one's go with it", async () => {
    const { port, given, release } = await engine({ turns: [HOLD, SAY, SAY] });
    const peer = await owner(port);
    const { botId, taskId } = await botAndTask(peer);
    const budget = await newTask(peer, botId, "Budget");
    const trip = await newTask(peer, botId, "Trip");
    await command(peer, "message.send", { taskId, text: "First" });
    await vi.waitFor(() => expect(given).toHaveLength(1));
    await command(peer, "message.send", { taskId, text: "Second", links: [budget] });
    const third = await command(peer, "message.send", { taskId, text: "Third", links: [trip] });
    const messageId = (third.made as string[])[0];
    expect(await command(peer, "queued.cancel", { messageId })).toMatchObject({ ok: true });
    expect(people(await snapshot(peer, taskId)).map((each) => [each.text, each.links])).toEqual([
      ["First", []],
      ["Second", [{ taskId: budget, name: "Budget", state: "open" }]],
    ]);
    release();
    await vi.waitFor(() => expect(given).toHaveLength(2));
    expect(given[1]).toEqual({ text: "Second", links: [{ taskId: budget, name: "Budget" }] });
  });

  it("carries a steered message's links into the running turn", async () => {
    const { port, given, steered, release } = await engine({
      turns: [HOLD],
      capabilities: { canSteer: true },
    });
    const peer = await owner(port);
    const { botId, taskId } = await botAndTask(peer);
    const budget = await newTask(peer, botId, "Budget");
    await command(peer, "message.send", { taskId, text: "First" });
    await vi.waitFor(() => expect(given).toHaveLength(1));
    await command(peer, "message.send", { taskId, text: "Also this", links: [budget] });
    await vi.waitFor(() => expect(steered).toHaveLength(1));
    expect(steered[0]).toEqual({ text: "Also this", links: [{ taskId: budget, name: "Budget" }] });
    expect(people(await snapshot(peer, taskId)).at(-1)).toMatchObject({
      status: "steered",
      links: [{ taskId: budget, name: "Budget" }],
    });
    release();
  });

  it(`opens a record from before links with none`, () => {
    const path = recordPath();
    const before = testRecord(path);
    const taskId = taskIdOf(createTask(before));
    sendMessage(before, taskId, "send-1");
    before.close();
    const db = new DatabaseSync(path);
    db.exec(BEFORE_MESSAGE_LINKS);
    db.prepare("UPDATE meta SET value = '18' WHERE key = 'schema_version'").run();
    db.close();

    const after = testRecord(path);
    expect(after.snapshot(taskId).messages.map((each) => [each.text, each.links])).toEqual([
      ["Hello", []],
    ]);
  });
});

/** The shell's sequence and its tasks' ids, as they are now. */
async function shellNow(peer: Peer): Promise<{ sequence: number; tasks: string[] }> {
  peer.send({ t: "follow", stream: "shell" });
  const frame = await until(peer, (each) => each.t === "shell");
  peer.send({ t: "unfollow", stream: "shell" });
  const tasks = (frame.tasks as Frame[]).map((each) => String(each.id));
  return { sequence: Number(frame.sequence), tasks };
}

describe("a task made with its first message", () => {
  it("is made with it in one write, named from it, and its turn is told the links", async () => {
    const { port, given } = await engine();
    const peer = await owner(port);
    const { botId } = await botAndTask(peer);
    const budget = await newTask(peer, botId, "Budget");

    const words = await command(peer, "task.create", { botId, text: "Plan the trip" });
    const plain = (words.made as string[])[0] as string;
    const linked = await command(peer, "task.create", {
      botId,
      title: "Costs",
      text: "Read this",
      links: [budget],
    });
    const withLinks = (linked.made as string[])[0] as string;
    await vi.waitFor(() => expect(given).toHaveLength(2));
    expect(given).toEqual([
      { text: "Plan the trip" },
      { text: "Read this", links: [{ taskId: budget, name: "Budget" }] },
    ]);
    const first = await snapshot(peer, plain);
    expect(first.task).toMatchObject({ title: "Plan the trip" });
    expect(people(first).map((each) => each.text)).toEqual(["Plan the trip"]);
    const second = await snapshot(peer, withLinks);
    expect(second.task).toMatchObject({ title: "Costs" });
    expect(people(second)).toMatchObject([
      { text: "Read this", links: [{ taskId: budget, name: "Budget", state: "open" }] },
    ]);
    await vi.waitFor(async () =>
      expect(((await snapshot(peer, withLinks)).turns as Frame[])[0]?.status).toBe("finished"),
    );

    // Without words or links, as before: a task and nothing in it.
    const bare = await command(peer, "task.create", { botId, title: "Empty" });
    const empty = await snapshot(peer, (bare.made as string[])[0] as string);
    expect([empty.messages, empty.turns]).toEqual([[], []]);
  });

  it("makes nothing when its first message is refused, and names the link refused", async () => {
    const { port } = await engine();
    const peer = await owner(port);
    const { botId } = await botAndTask(peer);
    const archived = await newTask(peer, botId, "Old");
    await command(peer, "task.archive", { taskId: archived });
    const other = await newTask(peer, botId, "Other");
    const before = await shellNow(peer);
    for (const [payload, reason, refusedFor] of [
      [{ text: "See", links: [archived] }, LINK_ARCHIVED, archived],
      [{ text: "See", links: [other, "no-such-task"] }, LINK_GONE, "no-such-task"],
      [{ text: "See", links: [other, other] }, "A thread is linked twice.", other],
      [{ text: "See", links: other }, "A message links threads by their ids.", undefined],
      [{ links: [other] }, "A message needs text or a file.", undefined],
      [{ text: "See", files: ["f1"] }, FIRST_MESSAGE_FILES, undefined],
    ] as const) {
      expect(
        await command(peer, "task.create", { botId, ...payload }),
        JSON.stringify(payload),
      ).toEqual({
        t: "result",
        id: expect.any(String),
        ok: false,
        reason,
        ...(refusedFor === undefined ? {} : { taskId: refusedFor }),
      });
    }
    expect(await shellNow(peer)).toEqual(before);

    // A caller that may send but not read links nothing, and makes no task trying.
    const sender = await connect(port);
    sender.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SENDER });
    await until(sender, (frame) => frame.t === "welcome");
    const refused = await command(sender, "task.create", { botId, text: "See", links: [other] });
    expect(refused).toMatchObject({ ok: false, reason: LINK_NOT_YOURS });
    expect(refused).not.toHaveProperty("taskId");
    expect(await shellNow(peer)).toEqual(before);
  });

  it("makes one task and one message for the same command sent twice", async () => {
    const { port, given } = await engine();
    const peer = await owner(port);
    const { botId } = await botAndTask(peer);
    const before = await shellNow(peer);
    const answers: Frame[] = [];
    for (let n = 0; n < 2; n++) {
      const payload = { botId, text: "Once" };
      peer.send({ t: "command", id: "make-once", kind: "task.create", payload });
      answers.push(await until(peer, (frame) => frame.t === "result"));
    }
    expect(answers[1]).toMatchObject({ ok: true, made: answers[0]?.made });
    const taskId = (answers[0]?.made as string[])[0] as string;
    expect((await shellNow(peer)).tasks).toEqual(expect.arrayContaining([taskId]));
    expect((await shellNow(peer)).tasks).toHaveLength(before.tasks.length + 1);
    expect(people(await snapshot(peer, taskId)).map((each) => each.text)).toEqual(["Once"]);
    await vi.waitFor(() => expect(given).toHaveLength(1));
  });
});
