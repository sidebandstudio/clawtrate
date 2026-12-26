import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type OpenSessionInput,
  type TurnInput,
} from "@clawtrate/agents";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngine, type EngineRecord } from "../src/index.ts";
import {
  isReaction,
  MAX_MESSAGE_REACTIONS,
  MAX_REACTION_BYTES,
  REACTION_NOT_ONE,
  REACTION_TOO_MANY,
} from "../src/wire/frames.ts";
import { COMMAND_SCOPES } from "../src/wire/scopes.ts";
import {
  addDevice,
  addPerson,
  BEFORE_KEPT_COMMANDS,
  createTask,
  recordPath,
  sendMessage,
  taskIdOf,
  testRecord,
} from "./helpers.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

let n = 0;
const react = (record: EngineRecord, messageId: string, emoji: unknown, remove?: unknown) =>
  record.commit({
    id: `react-${++n}`,
    kind: "message.react",
    payload: { messageId, emoji, ...(remove === undefined ? {} : { remove }) },
    at: 3000,
  });

const refusal = (result: ReturnType<typeof react>) => result.receipt.error;

/** A task with one message of the person's, and that message's id. */
function withMessage(record: EngineRecord) {
  const taskId = taskIdOf(createTask(record));
  const messageId = String(sendMessage(record, taskId, "send-1").events[0]?.payload.messageId);
  return { taskId, messageId };
}

describe("a reaction", () => {
  it("is one emoji, made only of what an emoji is made of", () => {
    const TAGS = "\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}";
    const accepted: [string, string][] = [
      ["thumbs-up", "\u{1f44d}"],
      ["a red heart", "❤️"],
      ["a family", "\u{1f469}‍\u{1f469}‍\u{1f467}"],
      ["the England flag", `\u{1f3f4}${TAGS}\u{e007f}`],
      ["a keycap", "1️⃣"],
      ["a skin tone", "\u{1f44d}\u{1f3fd}"],
      ["a rainbow flag", "\u{1f3f3}️‍\u{1f308}"],
      ["a country's flag", "\u{1f1eb}\u{1f1f7}"],
    ];
    const refused: [string, unknown][] = [
      ["a letter", "a"],
      ["a digit", "1"],
      ["!", "!"],
      ["a letter with tags", `a${TAGS}\u{e007f}`],
      ["a thumbs-up with tags", `\u{1f44d}${TAGS}`],
      ["a thumbs-up with tags and the cancel tag", `\u{1f44d}${TAGS}\u{e007f}`],
      ["a trailing joiner", "\u{1f44d}‍"],
      ["two emoji", "\u{1f44d}\u{1f44d}"],
      ["nothing", ""],
      ["a space", " "],
      ["two letters", "ab"],
      ["a zero-width space", "​"],
      ["a thumbs-up and a zero-width space", "\u{1f44d}​"],
      ["a bell", "\u0007"],
      ["a line separator", " "],
      ["a lone mark", "́"],
      ["a lone regional indicator", "\u{1f1eb}"],
      ["a number", 5],
    ];
    for (const [what, each] of accepted) expect(isReaction(each), what).toBe(true);
    for (const [what, each] of refused) expect(isReaction(each), what).toBe(false);
    // One character as a person sees it, of more bytes than a reaction takes.
    const long = `👩${"‍👩".repeat(10)}`;
    expect(new TextEncoder().encode(long).length).toBeGreaterThan(MAX_REACTION_BYTES);
    expect(isReaction(long)).toBe(false);
    expect(COMMAND_SCOPES["message.react"]).toBe("operate");
  });

  it("is kept on the message in the order added, on or off, and shown in the snapshot and history", () => {
    const record = testRecord();
    const { taskId, messageId } = withMessage(record);
    const added = react(record, messageId, "👍");
    expect(added.events).toMatchObject([
      { kind: "message.reacted", taskId, payload: { messageId, reactions: ["👍"] } },
    ]);
    react(record, messageId, "🎉");
    // On already: nothing is written.
    expect(react(record, messageId, "👍").events).toEqual([]);
    const reactions = () => record.snapshot(taskId).messages[0]?.reactions;
    expect(reactions()).toEqual(["👍", "🎉"]);
    expect(react(record, messageId, "👍", true).events).toHaveLength(1);
    expect(reactions()).toEqual(["🎉"]);
    // Off already: nothing is written.
    expect(react(record, messageId, "👍", true).events).toEqual([]);
    react(record, messageId, "👍");
    expect(reactions()).toEqual(["🎉", "👍"]);
    // The page before a later message carries them too.
    sendMessage(record, taskId, "send-2");
    const later = record.snapshot(taskId).messages[1]?.id;
    const history = record.readers()["task.history"]?.({ taskId, before: later });
    expect(history).toMatchObject({
      value: { messages: [{ id: messageId, reactions: ["🎉", "👍"] }] },
    });
    expect(record.snapshot(taskId).messages[1]?.reactions).toEqual([]);
  });

  it("refuses a message that does not exist, one that is not an emoji, and one past the limit", () => {
    const record = testRecord();
    const { messageId } = withMessage(record);
    expect(refusal(react(record, "nope", "👍"))).toBe("That message does not exist.");
    expect(refusal(react(record, messageId, "👍👎"))).toBe(REACTION_NOT_ONE);
    expect(refusal(react(record, messageId, "👍", "yes"))).toBe(REACTION_NOT_ONE);
    const emoji = ["😀", "😁", "😂", "🤣", "😃", "😄", "😅", "😆", "😉"];
    for (const each of emoji.slice(0, MAX_MESSAGE_REACTIONS)) react(record, messageId, each);
    expect(refusal(react(record, messageId, emoji[MAX_MESSAGE_REACTIONS]))).toBe(REACTION_TOO_MANY);
    // Taking one off makes room again.
    react(record, messageId, "😀", true);
    expect(refusal(react(record, messageId, "😉"))).toBeNull();
  });

  it("goes with its message when the message is removed, from the row and the events", () => {
    const path = recordPath();
    const record = testRecord(path);
    const { taskId, messageId } = withMessage(record);
    react(record, messageId, "🦊");
    const turnId = record.snapshot(taskId).turns[0]?.id;
    record.commit({ id: "cancel-1", kind: "queued.cancel", payload: { messageId }, at: 4000 });
    expect(record.snapshot(taskId).messages).toEqual([]);
    expect(turnId).toBeDefined();
    const events = record.eventsAfter(0, { taskId });
    expect(JSON.stringify(events)).not.toContain("🦊");
    expect(events.filter((event) => event.kind === "message.reacted")).toMatchObject([
      { payload: { messageId, reactions: [] } },
    ]);
  });

  it("opens a record from before reactions with none", () => {
    const path = recordPath();
    const before = testRecord(path);
    const { taskId } = withMessage(before);
    before.close();
    const db = new DatabaseSync(path);
    db.exec(`${BEFORE_KEPT_COMMANDS} UPDATE meta SET value = '23' WHERE key = 'schema_version';`);
    db.close();
    expect(testRecord(path).snapshot(taskId).messages[0]?.reactions).toEqual([]);
  });
});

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

/** A record in `home` with a Member called wren, and the token of their device. */
function withWren(home: string): string {
  mkdirSync(home, { mode: 0o700 });
  const path = join(home, "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  addPerson(db, "wren");
  const token = addDevice(record, db, "wren", ["read", "operate"]);
  db.close();
  record.close();
  return token;
}

describe("the bot and a reaction", () => {
  it.each([
    ["is never told of one: not in its session, its turn, its note or read_task", false],
    ["#3617: is told of none with a team either, nor of who gave one", true],
  ])("%s", async (_, team) => {
    const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Got it"] }], []] });
    const opened: OpenSessionInput[] = [];
    const given: TurnInput[] = [];
    const adapter: AgentAdapter = {
      kind: agent.kind,
      capabilities: () => agent.capabilities(),
      async openSession(input) {
        opened.push(input);
        const session = await agent.openSession(input);
        return {
          subscribe: (listener) => session.subscribe(listener),
          startTurn: (turn) => (given.push(turn), session.startTurn(turn)),
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
    };
    const home = join(tempDir("engine-told-"), "home");
    const credential = team ? withWren(home) : undefined;
    const started = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", adapter]]),
      env: {},
      clock: manualClock(),
    });
    onTestFinished(() => started.close());
    const peer = await owner(started.port);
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
    const taskId = (
      (await command(peer, "task.create", { botId, title: "Plan" })).made as string[]
    )[0];
    peer.send({ t: "follow", stream: "task", taskId });
    await until(peer, (frame) => frame.t === "task.snapshot");
    await command(peer, "message.send", { taskId, text: "Hello" });
    const reply = await until(
      peer,
      (frame) =>
        frame.t === "task.events" &&
        (frame.events as Frame[]).some((event) => event.kind === "turn.ended"),
    );
    expect(reply).toBeDefined();
    peer.send({ t: "unfollow", stream: "task", taskId });
    peer.send({ t: "follow", stream: "task", taskId });
    const snapshot = await until(peer, (frame) => frame.t === "task.snapshot");
    const messages = snapshot.messages as { id: string; role: string }[];
    for (const [message, emoji] of messages.map(
      (each, at) => [each, at === 0 ? "🦊" : "🎉"] as const,
    )) {
      expect(await command(peer, "message.react", { messageId: message.id, emoji })).toMatchObject({
        ok: true,
      });
    }
    if (credential !== undefined) {
      const wren = await connect(started.port);
      wren.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      await until(wren, (frame) => frame.t === "welcome");
      const messageId = messages[1]!.id;
      expect(await command(wren, "message.react", { messageId, emoji: "🦊" })).toMatchObject({
        ok: true,
      });
    }
    await command(peer, "message.send", { taskId, text: "Again" });
    await vi.waitFor(() => expect(given).toHaveLength(2));
    const server = opened[0]?.toolServer;
    if (server === undefined) throw new Error("no tool server was given");
    const mcp = new Client({ name: "test", version: "1" });
    const headers = { Authorization: `Bearer ${server.bearerToken}` };
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } }),
    );
    onTestFinished(() => mcp.close());
    const read = await mcp.callTool({ name: "read_task", arguments: { task_id: taskId } });
    const told = JSON.stringify({ opened, given, read });
    expect(told).toContain("Hello");
    expect(told).toContain("Got it");
    for (const word of ["🦊", "🎉", "reaction", "wren"]) expect(told).not.toContain(word);
  });
});
