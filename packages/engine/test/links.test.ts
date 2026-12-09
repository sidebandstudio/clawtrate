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
import { LINK_ARCHIVED, LINK_NOT_YOURS } from "../src/turns/commands.ts";
import { MAX_MESSAGE_LINKS } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "./helpers.ts";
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
  links?: readonly TurnLink[];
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

const LINE = "<linked-tasks>The person linked tasks you may read with read_task: ";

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
      links: [{ taskId: budget, name: "Budget" }],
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
      ["Read this", [{ taskId: budget, name: "Budget" }]],
      [
        "And these",
        [
          { taskId: trip, name: tripName },
          { taskId: budget, name: "Budget" },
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
    for (const [links, reason] of [
      [other, "A message links threads by their ids."],
      [[other, 7], "A message links threads by their ids."],
      [many, `A message links at most ${MAX_MESSAGE_LINKS} threads.`],
      [[other, other], "A thread is linked twice."],
      [[other, taskId], "A message can't link its own thread."],
      [[other, "no-such-task"], "That thread does not exist."],
      [[deleted], "That thread does not exist."],
      [[other, archived], LINK_ARCHIVED],
    ] as const) {
      expect(
        await command(peer, "message.send", { taskId, text: "See", links: links as Frame[] }),
        JSON.stringify(links),
      ).toMatchObject({ ok: false, reason });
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
    expect(
      await command(sender, "message.send", { taskId, text: "See", links: [other] }),
    ).toMatchObject({ ok: false, reason: LINK_NOT_YOURS });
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
      ["Second", [{ taskId: budget, name: "Budget" }]],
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
    db.exec("ALTER TABLE messages DROP COLUMN links_json");
    db.prepare("UPDATE meta SET value = '18' WHERE key = 'schema_version'").run();
    db.close();

    const after = testRecord(path);
    expect(after.snapshot(taskId).messages.map((each) => [each.text, each.links])).toEqual([
      ["Hello", []],
    ]);
  });
});
