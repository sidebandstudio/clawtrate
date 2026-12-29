// "Always allow" against a whole engine, on the scripted agent: the answer adds the approval's exact
// action to its bot's list, the engine answers that action itself from then on with no card, any
// other action still asks, a rule still wins, and taking it off the list brings the card back.

import { listBotRows } from "../src/bots/record.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import {
  ALLOWED_LIST_CHARS,
  type AgentCapabilities,
  ScriptedAgent,
  type RequestAction,
  type ScriptStep,
} from "@clawtrate/agents";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { BEFORE_ALLOWED_AT } from "./helpers.ts";
import { connect, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// A second credential that may read and operate but not manage.
const MANAGER = "test-manager-without-owner";
const OPERATOR = "operator-secret-2b8e-4c1d-9f70-3e5a";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === MANAGER
        ? ["read", "operate", "manage"]
        : credential === OPERATOR
          ? ["read", "operate"]
          : real.credentialScopes(credential, ownerSecret),
  };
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

/** The task as the engine holds it once `done` holds of it. */
async function snapshotWhen(peer: Peer, taskId: string, done: (shown: Frame) => boolean) {
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    if (done(shown)) return shown;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const turnsEnded = (count: number) => (shown: Frame) =>
  (shown.turns as Frame[]).filter((turn) => turn.status === "finished").length >= count;
const asking = (shown: Frame) =>
  (shown.requests as Frame[]).some((request) => request.status === "open");

const made = (result: Frame) => (result.made as string[])[0] as string;

const GIT_STATUS: RequestAction = { kind: "command", command: "git status", exact: true };

const ask = (id: string, action: RequestAction, ruleAsked?: true): ScriptStep => ({
  type: "ask",
  id,
  kind: "approval",
  prompt: action.command ?? "Allow this",
  options: [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  action,
  ...(ruleAsked && { ruleAsked }),
});

async function understandsReads(peer: Peer) {
  peer.send({
    t: "call",
    id: "reads",
    kind: "connection.understands",
    payload: { allowedReads: true },
  });
  expect(await peer.next()).toMatchObject({ t: "answer", id: "reads", ok: true });
}

async function engineWith(turns: ScriptStep[][], capabilities: Partial<AgentCapabilities> = {}) {
  const home = join(tempDir("engine-always-allow-"), "home");
  const agent = new ScriptedAgent({ turns, capabilities });
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["claude", agent]]),
    env: {},
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  await understandsReads(peer);
  const botId = made(
    await command(peer, "bot.create", { name: "Ada", job: "Plans.", agent: "claude" }),
  );
  const taskId = made(await command(peer, "task.create", { botId, title: "Chores" }));
  const send = (text: string) => command(peer, "message.send", { taskId, text });
  const bot = async () => {
    peer.send({ t: "follow", stream: "shell" });
    const shell = await until(peer, (each) => each.t === "shell");
    peer.send({ t: "unfollow", stream: "shell" });
    return (shell.bots as Frame[]).find((each) => each.id === botId)!;
  };
  return { engine, home, peer, botId, taskId, send, bot };
}

/** Answers the task's open approval with `answer`, from `peer`. */
async function answerOpen(peer: Peer, taskId: string, answer: Frame) {
  const shown = await snapshotWhen(peer, taskId, asking);
  const open = (shown.requests as Frame[]).find((request) => request.status === "open")!;
  return command(peer, "request.answer", {
    turnId: open.turnId,
    requestId: open.id,
    answer,
  });
}

describe("#5718: file reads", () => {
  const folder = { kind: "read_folder", path: "/work/May" } as const;
  const file = { kind: "read_file", path: "/work/notes.txt" } as const;
  const wide = { kind: "tool", tool: "Read" } as const;
  const once = { optionId: "allow_once" };
  const read = (id: string, readScope: NonNullable<RequestAction["readScope"]>) =>
    ask(id, {
      ...wide,
      readScope,
      ...(readScope !== "once" &&
        readScope.kind === "read_folder" && {
          readFolders: readScope.path.endsWith("/drafts") ? ["1:3", "1:2"] : ["1:2"],
        }),
    });
  const ok: ScriptStep = { type: "say", pieces: ["Done."] };

  it("#5718: a replaced folder asks again and the new yes replaces only that folder", async () => {
    const changed = (id: string) => ask(id, { ...wide, readScope: folder, readFolders: ["1:5"] });
    const { peer, taskId, send, bot } = await engineWith([
      [read("first", folder), ok],
      [changed("replacement"), ok],
      [changed("again"), ok],
      [read("original", folder), ok],
    ]);
    for (const [n, id] of ["first", "replacement", "again", "original"].entries()) {
      await send(id);
      if (id !== "again")
        expect(await answerOpen(peer, taskId, { ...once, readScope: folder })).toMatchObject({
          ok: true,
        });
      await snapshotWhen(peer, taskId, turnsEnded(n + 1));
      expect((await bot()).allowedReads).toHaveLength(1);
    }
  });

  it("#5718: a nested disk or missing lookup has no standing answer from the folder above it", async () => {
    const below = { ...folder, path: folder.path + "/disk/May" };
    const { peer, taskId, send } = await engineWith([
      [read("first", folder), ok],
      [ask("mount", { ...wide, readScope: below, readFolders: ["2:4", "2:3"] }), ok],
      [ask("unknown", { ...wide, readScope: below }), ok],
    ]);
    await send("First");
    expect(await answerOpen(peer, taskId, { ...once, readScope: folder })).toMatchObject({
      ok: true,
    });
    await snapshotWhen(peer, taskId, turnsEnded(1));
    for (const [n, id] of ["mount", "unknown"].entries()) {
      await send(id);
      const pending = (await snapshotWhen(peer, taskId, asking)).requests as Frame[];
      expect(pending.find((r) => r.status === "open")?.id).toBe(id);
      if (id === "unknown")
        expect(await answerOpen(peer, taskId, { ...once, readScope: below })).toMatchObject({
          ok: false,
        });
      expect(await answerOpen(peer, taskId, once)).toMatchObject({ ok: true });
      await snapshotWhen(peer, taskId, turnsEnded(n + 2));
    }
  });

  it("#5718: only the shown read may be kept, by a manager, with no answer for a sibling folder", async () => {
    const { engine, home, peer, taskId, send, bot, botId } = await engineWith([
      [read("first", folder), ok],
      [
        read("same", folder),
        read("below", { ...folder, path: "/work/May/drafts" }),
        read("next", { ...folder, path: "/work/Maybe" }),
        ok,
      ],
      [read("one", file), ok],
      [read("again", file), read("other", { ...file, path: "/work/new.txt" }), ok],
      [read("unknown", "once"), ok],
      [ask("old", { ...wide, exact: true }), ok],
    ]);
    await send("Read");
    const open = (await snapshotWhen(peer, taskId, asking)).requests as Frame[];
    const operator = await connect(engine.port);
    operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
    expect(await operator.next()).toMatchObject({ t: "welcome" });
    const answer = { ...once, readScope: folder };
    expect(
      await command(operator, "request.answer", {
        turnId: open[0]!.turnId,
        requestId: open[0]!.id,
        answer,
      }),
    ).toMatchObject({ ok: false, reason: "not allowed" });
    for (const stale of [
      { ...once, always: true },
      { ...once, readScope: file },
      { ...answer, optionId: "decline" },
    ])
      expect(await answerOpen(peer, taskId, stale)).toMatchObject({ ok: false });
    const manager = await connect(engine.port);
    manager.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: MANAGER });
    expect(await manager.next()).toMatchObject({
      t: "welcome",
      scopes: ["read", "operate", "manage"],
    });
    expect(
      await command(manager, "request.answer", {
        turnId: open[0]!.turnId,
        requestId: open[0]!.id,
        answer,
      }),
    ).toMatchObject({ ok: true });
    await snapshotWhen(peer, taskId, turnsEnded(1));
    expect(await bot()).not.toHaveProperty("allowed");
    expect((await bot()).allowedReads).toMatchObject([folder]);
    await understandsReads(operator);
    operator.send({ t: "follow", stream: "shell" });
    const limited = await until(operator, (each) => each.t === "shell");
    expect((limited.bots as Frame[])[0]).not.toHaveProperty("allowedReads");
    operator.send({ t: "unfollow", stream: "shell" });
    for (const [n, id] of ["next", "one", "other", "unknown", "old"].entries()) {
      await send(id);
      const now = await snapshotWhen(peer, taskId, asking);
      const pending = (now.requests as Frame[]).find((r) => r.status === "open")!;
      expect(pending.id).toBe(id);
      if (id === "unknown" || id === "old") {
        expect(pending.action).not.toHaveProperty("exact");
        expect(await answerOpen(peer, taskId, answer)).toMatchObject({ ok: false });
        expect(await answerOpen(peer, taskId, { ...once, always: true })).toMatchObject({
          ok: false,
        });
      }
      expect(
        await answerOpen(peer, taskId, id === "one" ? { ...once, readScope: file } : once),
      ).toMatchObject({ ok: true });
      await snapshotWhen(peer, taskId, turnsEnded(n + 2));
    }
    const previous = await owner(engine.port);
    previous.send({ t: "follow", stream: "shell" });
    const older = await until(previous, (each) => each.t === "shell");
    expect((older.bots as Frame[])[0]).not.toHaveProperty("allowedReads");
    expect((older.bots as Frame[])[0]).not.toHaveProperty("allowed");
    // A previous app replacing the actions it knows cannot remove invisible reads.
    expect(await command(previous, "bot.update", { botId, allowed: [] })).toMatchObject({
      ok: true,
    });
    await engine.close();
    // A previous engine on the same schema sees only kinds it can list and remove.
    const db = new DatabaseSync(join(home, "record.sqlite"));
    try {
      expect(
        db.prepare("SELECT allowed_json FROM bots WHERE id = ?").get(botId)?.allowed_json,
      ).toBeNull();
      expect(listBotRows(db).find((row) => row.id === botId)?.allowed).toEqual([
        { ...folder, folderId: "1:2" },
        file,
      ]);
    } finally {
      db.close();
    }
  });

  it("#5718: taking back one of two folder answers keeps the other after an older app edits the list", async () => {
    const other = { ...folder, path: "/work/June" };
    const { peer, engine, botId, taskId, send, bot } = await engineWith([
      [read("may", folder), ok],
      [read("june", other), ok],
    ]);
    for (const [n, readScope] of [folder, other].entries()) {
      await send(readScope.path);
      expect(await answerOpen(peer, taskId, { ...once, readScope })).toMatchObject({ ok: true });
      await snapshotWhen(peer, taskId, turnsEnded(n + 1));
    }
    const previous = await owner(engine.port);
    expect(await command(previous, "bot.update", { botId, allowed: [] })).toMatchObject({
      ok: true,
    });
    expect((await bot()).allowedReads).toMatchObject([folder, other]);
    expect(
      await command(peer, "bot.update", {
        botId,
        edit: { allowed: { remove: [{ ...folder, on: null }] } },
      }),
    ).toMatchObject({ ok: true });
    expect((await bot()).allowedReads).toMatchObject([other]);
  });

  it("#5718: Ask again removes only the old Read grant, leaving narrow reads and other actions", async () => {
    const { engine, home, botId, taskId } = await engineWith([]);
    await engine.close();
    const db = new DatabaseSync(join(home, "record.sqlite"));
    const other = { kind: "tool", tool: "WebSearch" };
    try {
      db.prepare("UPDATE bots SET allowed_json = ? WHERE id = ?").run(
        JSON.stringify([wide, other]),
        botId,
      );
      db.prepare(`INSERT INTO meta(key,value) SELECT 'allowed-reads:' || bot_sequence || ':' || created_at || ':' || id, ?
         FROM bots WHERE id = ?`).run(
        JSON.stringify([
          { action: { ...folder, folderId: "1:2" }, at: 1 },
          { action: file, at: 2 },
        ]),
        botId,
      );
    } finally {
      db.close();
    }
    const restarted = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([
        [
          "claude",
          new ScriptedAgent({
            turns: [
              [read("outside", { ...folder, path: "/work/June" }), ok],
              [read("inside", folder), read("ask", { ...folder, path: "/work/June" }), ok],
            ],
          }),
        ],
      ]),
      env: {},
    });
    onTestFinished(() => restarted.close());
    const peer = await owner(restarted.port);
    await understandsReads(peer);
    await command(peer, "message.send", { taskId, text: "Before" });
    const before = await snapshotWhen(peer, taskId, turnsEnded(1));
    expect((before.requests as Frame[])[0]?.answer).toMatchObject({ standing: true });
    expect(
      await command(peer, "bot.update", {
        botId,
        edit: { allowed: { remove: [{ ...wide, on: null }] } },
      }),
    ).toMatchObject({ ok: true });
    peer.send({ t: "follow", stream: "shell" });
    const shell = await until(peer, (each) => each.t === "shell");
    expect(shell.bots).toMatchObject([{ allowed: [other], allowedReads: [folder, file] }]);
    await command(peer, "message.send", { taskId, text: "After" });
    const after = await snapshotWhen(peer, taskId, asking);
    expect((after.requests as Frame[]).find((r) => r.status === "open")?.id).toBe("ask");
  });
});

describe("#3705: Always allow on the engine", () => {
  it("#4320: an action allowed for good is asked about again on a card of a tool the bot asks about before each use", async () => {
    const said: ScriptStep = { type: "say", pieces: ["Done."] };
    const { peer, taskId, send } = await engineWith([
      [ask("first", GIT_STATUS), said],
      [ask("again", GIT_STATUS, true), said],
    ]);
    await send("Check the repo");
    await answerOpen(peer, taskId, { optionId: "allow_once", always: true });
    await snapshotWhen(peer, taskId, turnsEnded(1));
    await send("Check it again");
    expect(await answerOpen(peer, taskId, { optionId: "decline" })).toMatchObject({ ok: true });
    const shown = await snapshotWhen(peer, taskId, turnsEnded(2));
    expect((shown.requests as Frame[]).at(-1)).toMatchObject({ answer: { optionId: "decline" } });
  });

  it("#5080: a command the bot asks about before each use can't be allowed for good, and a yes is for that one call", async () => {
    const said: ScriptStep = { type: "say", pieces: ["Done."] };
    const { peer, taskId, send, bot } = await engineWith([[ask("asked", GIT_STATUS, true), said]]);
    await send("Check the repo");
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: false,
      reason: "That approval can't be allowed for good.",
    });
    expect(await answerOpen(peer, taskId, { optionId: "allow_once" })).toMatchObject({ ok: true });
    const shown = await snapshotWhen(peer, taskId, turnsEnded(1));
    expect((shown.requests as Frame[]).at(-1)).toMatchObject({
      ruleAsked: true,
      answer: { optionId: "allow_once" },
    });
    expect((await bot()).allowed).toBeUndefined();
  });

  it('#5080: with "git status" on the bot\'s Always allow list and commands on Ask first, a card still opens', async () => {
    const said: ScriptStep = { type: "say", pieces: ["Done."] };
    const { peer, botId, taskId, send, bot } = await engineWith(
      [
        [ask("first", GIT_STATUS), said],
        [ask("again", GIT_STATUS, true), said],
      ],
      { askFirst: true, asksShellAndWeb: true },
    );
    // Set first, as a change to the list opens a new session, which the script would start over.
    const edit = { askFirst: { add: ["shell"] } };
    expect(await command(peer, "bot.update", { botId, edit })).toMatchObject({ ok: true });
    await send("Check the repo");
    await answerOpen(peer, taskId, { optionId: "allow_once", always: true });
    await snapshotWhen(peer, taskId, turnsEnded(1));
    expect((await bot()).allowed).toEqual([{ kind: "command", command: "git status" }]);
    await send("Check it again");
    const shown = await snapshotWhen(peer, taskId, (each) => asking(each) || turnsEnded(2)(each));
    expect((shown.requests as Frame[]).at(-1)).toMatchObject({
      id: "again",
      status: "open",
      ruleAsked: true,
    });
  });

  it("#3705: Always allow lets only that exact action through next time, and Remove brings the card back", async () => {
    const said = (words: string): ScriptStep => ({ type: "say", pieces: [words] });
    const { peer, botId, taskId, send, bot } = await engineWith([
      [ask("first", GIT_STATUS), said("Clean.")],
      [ask("again", GIT_STATUS), said("Still clean.")],
      [ask("other", { kind: "command", command: "git status --short", exact: true }), said("Ok.")],
      [ask("removed", GIT_STATUS), said("Asked again.")],
    ]);

    await send("Check the repo");
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: true,
    });
    let shown = await snapshotWhen(peer, taskId, turnsEnded(1));
    expect((shown.requests as Frame[])[0]).toMatchObject({
      status: "answered",
      answer: { optionId: "allow_once", always: true },
    });
    expect((await bot()).allowed).toEqual([{ kind: "command", command: "git status" }]);

    // The same command runs without a card: the engine answered it from the list.
    await send("Check it again");
    shown = await snapshotWhen(peer, taskId, turnsEnded(2));
    const again = (shown.requests as Frame[]).find((request) => request.id === "again");
    expect(again).toMatchObject({
      status: "answered",
      answer: { optionId: "allow_once", standing: true },
    });

    // Another command, however close, still asks.
    await send("Short form");
    shown = await snapshotWhen(peer, taskId, asking);
    expect((shown.requests as Frame[]).find((request) => request.status === "open")).toMatchObject({
      id: "other",
    });
    await answerOpen(peer, taskId, { optionId: "allow_once" });
    await snapshotWhen(peer, taskId, turnsEnded(3));
    expect((await bot()).allowed).toEqual([{ kind: "command", command: "git status" }]);

    // Taken off the list, the action asks again.
    expect(await command(peer, "bot.update", { botId, allowed: [] })).toMatchObject({ ok: true });
    expect((await bot()).allowed).toBeUndefined();
    await send("Once more");
    shown = await snapshotWhen(peer, taskId, asking);
    expect((shown.requests as Frame[]).find((request) => request.status === "open")).toMatchObject({
      id: "removed",
    });
  });

  it("#3705: mail cannot be allowed for good and a one-time answer leaves the next send waiting", async () => {
    const mail: RequestAction = { kind: "tool", tool: "mcp__mail__send", exact: true };
    const { peer, taskId, send, bot } = await engineWith([
      [ask("first", mail), { type: "say", pieces: ["Done."] }],
      [ask("next", mail)],
    ]);
    await send("Send the first message");
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: false,
      reason: "That approval can't be allowed for good.",
    });
    expect(await answerOpen(peer, taskId, { optionId: "allow_once" })).toMatchObject({ ok: true });
    await snapshotWhen(peer, taskId, turnsEnded(1));
    expect((await bot()).allowed).toBeUndefined();
    await send("Send the next message");
    expect(await answerOpen(peer, taskId, { optionId: "decline" })).toMatchObject({ ok: true });
  });

  it("#3705: a connector rule saved by an older engine cannot answer a new request", async () => {
    const saved = { kind: "tool", tool: "mcp__mail__send" } as const;
    const { engine, home, botId, taskId } = await engineWith([]);
    await engine.close();
    const db = new DatabaseSync(join(home, "record.sqlite"));
    try {
      const update = db.prepare("UPDATE bots SET allowed_json = ? WHERE id = ?");
      expect(update.run(JSON.stringify([saved]), botId).changes).toBe(1);
    } finally {
      db.close();
    }
    const agent = new ScriptedAgent({
      turns: [[ask("send", { ...saved, exact: true }), { type: "say", pieces: ["Done."] }]],
    });
    const restarted = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["claude", agent]]),
      env: {},
    });
    onTestFinished(() => restarted.close());
    const peer = await owner(restarted.port);
    await command(peer, "message.send", { taskId, text: "Send a new message" });
    const shown = await snapshotWhen(peer, taskId, (s) => asking(s) || turnsEnded(1)(s));
    expect(shown.requests).toMatchObject([{ id: "send", status: "open" }]);
    expect(await answerOpen(peer, taskId, { optionId: "decline" })).toMatchObject({ ok: true });
  });

  it("#5080: reading what tool servers offer is never on the list of what a bot does without asking, and its card comes", async () => {
    const { engine, home, botId, taskId } = await engineWith([]);
    await engine.close();
    const tools = [
      "ListMcpResourcesTool",
      "McpEvents",
      "ReadMcpResourceDirTool",
      "ReadMcpResourceTool",
    ];
    const search = { kind: "tool", tool: "WebSearch" };
    const status = { kind: "command", command: "git status" };
    const kept = [search, ...tools.map((tool) => ({ kind: "tool", tool })), status];
    const db = new DatabaseSync(join(home, "record.sqlite"));
    try {
      db.prepare("UPDATE bots SET allowed_json = ?, allowed_at_json = ? WHERE id = ?").run(
        JSON.stringify(kept),
        JSON.stringify([1, 2, 3, 4, 5, 6]),
        botId,
      );
    } finally {
      db.close();
    }
    // Asked by the server's name, and by the tool's own.
    const asks = [
      ask("now", { kind: "tool", tool: "mcp__mail" }),
      ...tools.map((tool) => ask(tool, { kind: "tool", tool, exact: true })),
    ];
    const agent = new ScriptedAgent({
      turns: asks.map((each) => [each, { type: "say", pieces: ["Done."] }]),
    });
    const restarted = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["claude", agent]]),
      env: {},
    });
    onTestFinished(() => restarted.close());
    const peer = await owner(restarted.port);
    const bot = async () => {
      peer.send({ t: "follow", stream: "shell" });
      const shell = await until(peer, (each) => each.t === "shell");
      peer.send({ t: "unfollow", stream: "shell" });
      return (shell.bots as Frame[]).find((each) => each.id === botId)!;
    };
    expect(await bot()).toMatchObject({ allowed: [search, status], allowedAt: [1, 6] });
    for (const [n] of asks.entries()) {
      await command(peer, "message.send", { taskId, text: "Read it" });
      expect(await answerOpen(peer, taskId, { optionId: "decline" })).toMatchObject({ ok: true });
      await snapshotWhen(peer, taskId, turnsEnded(n + 1));
    }
    // What a person takes off keeps the times of the rest.
    expect(await command(peer, "bot.update", { botId, allowed: [status] })).toMatchObject({
      ok: true,
    });
    expect(await bot()).toMatchObject({ allowed: [status], allowedAt: [6] });
  });

  it("#5080: a server's name on that list answers no card for what the server offers to read", async () => {
    const { engine, home, botId, taskId } = await engineWith([]);
    await engine.close();
    const kept = ["mcp__shelf__say", "mcp__shelf"].map((tool) => ({ kind: "tool", tool }));
    const db = new DatabaseSync(join(home, "record.sqlite"));
    try {
      const update = db.prepare("UPDATE bots SET allowed_json = ? WHERE id = ?");
      expect(update.run(JSON.stringify(kept), botId).changes).toBe(1);
    } finally {
      db.close();
    }
    const note: RequestAction = { kind: "tool", tool: "mcp__shelf" };
    const agent = new ScriptedAgent({
      turns: [note, { ...note, exact: true } as const].map((action, n) => [
        ask(`note-${n}`, action),
        { type: "say", pieces: ["Done."] },
      ]),
    });
    const restarted = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["claude", agent]]),
      env: {},
    });
    onTestFinished(() => restarted.close());
    const peer = await owner(restarted.port);
    for (const n of [1, 2]) {
      await command(peer, "message.send", { taskId, text: "Read the note" });
      const always = { optionId: "allow_once", always: true };
      expect(await answerOpen(peer, taskId, always)).toMatchObject({ ok: false });
      expect(await answerOpen(peer, taskId, { optionId: "decline" })).toMatchObject({ ok: true });
      await snapshotWhen(peer, taskId, turnsEnded(n));
    }
  });

  it("#7288: Only these files keeps a listed change to one use even if an older card offers Always", async () => {
    const change: RequestAction = { kind: "file_change", paths: ["/work/notes.md"], exact: true };
    const { peer, botId, taskId, send, bot } = await engineWith([[ask("edit", change)]]);
    const rules = { deny: [], writeOnly: ["notes.md"] };
    expect(await command(peer, "bot.update", { botId, rules })).toMatchObject({ ok: true });
    await send("Update the notes");
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: false,
      reason: "That approval can't be allowed for good.",
    });
    expect(await answerOpen(peer, taskId, { optionId: "allow_once" })).toMatchObject({ ok: true });
    await snapshotWhen(peer, taskId, turnsEnded(1));
    const saved = await bot();
    expect(saved.allowed).toBeUndefined();
    expect(saved.rules).toMatchObject(rules);
  });

  it("#3705: a rule still wins over an allowed action, and the list is never added to by bot.update", async () => {
    const { peer, botId, taskId, send, bot } = await engineWith([
      [ask("first", GIT_STATUS), { type: "say", pieces: ["Done."] }],
    ]);
    await send("Check the repo");
    await answerOpen(peer, taskId, { optionId: "allow_once", always: true });
    await snapshotWhen(peer, taskId, turnsEnded(1));

    // The bot.update list only takes what is on it already.
    const wider = [{ kind: "command", command: "rm -rf /" }];
    expect(await command(peer, "bot.update", { botId, allowed: wider })).toMatchObject({
      ok: false,
    });
    expect((await bot()).allowed).toEqual([{ kind: "command", command: "git status" }]);

    // With the shell denied, the allowed command is not answered by the engine. New rules open a
    // new session, whose script starts again from its first ask.
    expect(await command(peer, "bot.update", { botId, rules: { deny: ["shell"] } })).toMatchObject({
      ok: true,
    });
    await send("Check it again");
    const shown = await snapshotWhen(peer, taskId, asking);
    expect((shown.requests as Frame[]).find((request) => request.status === "open")).toMatchObject({
      action: GIT_STATUS,
    });
  });

  it("#3705: a list as long as an app keeps refuses one more Always allow until a person removes one", async () => {
    const long = (n: number): RequestAction => ({
      kind: "command",
      command: `echo ${String(n).repeat(4_085)}`,
      exact: true,
    });
    const { peer, botId, taskId, send, bot } = await engineWith(
      [1, 2, 3, 4].map((n) => [ask(`long-${n}`, long(n)), { type: "say", pieces: ["Ok."] }]),
    );
    for (const n of [1, 2, 3]) {
      await send(`Run ${n}`);
      expect(
        await answerOpen(peer, taskId, { optionId: "allow_once", always: true }),
      ).toMatchObject({ ok: true });
      await snapshotWhen(peer, taskId, turnsEnded(n));
    }
    await send("Run 4");
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: false,
      reason: "Ada's list of what it does without asking is full. Remove one in Rules first.",
    });
    const kept = (await bot()).allowed as Frame[];
    expect(kept).toHaveLength(3);
    expect(JSON.stringify(kept).length).toBeLessThanOrEqual(ALLOWED_LIST_CHARS);
    expect(await command(peer, "bot.update", { botId, allowed: kept.slice(1) })).toMatchObject({
      ok: true,
    });
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: true,
    });
  });

  it("#3705: Always allow is refused for an action that isn't exact, an answer that declines, and a caller without manage", async () => {
    const { engine, peer, taskId, send, bot } = await engineWith([
      [ask("loose", { kind: "command", command: "ls -la" }), { type: "say", pieces: ["Ok."] }],
      [ask("exact", GIT_STATUS), { type: "say", pieces: ["Ok."] }],
    ]);
    await send("List it");
    expect(await answerOpen(peer, taskId, { optionId: "allow_once", always: true })).toMatchObject({
      ok: false,
      reason: "That approval can't be allowed for good.",
    });
    await answerOpen(peer, taskId, { optionId: "allow_once" });
    await snapshotWhen(peer, taskId, turnsEnded(1));

    await send("Check the repo");
    expect(await answerOpen(peer, taskId, { optionId: "decline", always: true })).toMatchObject({
      ok: false,
    });
    const operator = await connect(engine.port);
    operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
    expect(await operator.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    const shown = await snapshotWhen(peer, taskId, asking);
    const open = (shown.requests as Frame[]).find((request) => request.status === "open")!;
    expect(
      await command(operator, "request.answer", {
        turnId: open.turnId,
        requestId: open.id,
        answer: { optionId: "allow_once", always: true },
      }),
    ).toMatchObject({ ok: false, reason: "not allowed" });
    expect((await bot()).allowed).toBeUndefined();
  });
});

describe("#4315: when a bot was allowed an action", () => {
  const WEB: RequestAction = { kind: "tool", tool: "WebSearch", exact: true };
  const ok: ScriptStep = { type: "say", pieces: ["Ok."] };
  const allow = { optionId: "allow_once", always: true };
  const answeredAt = (shown: Frame, id: string) =>
    (shown.requests as Frame[]).find((request) => request.id === id)!.answeredAt as number;

  it("#4315: keeps the time of each Always allow, and Remove leaves the others' times", async () => {
    const { peer, botId, taskId, send, bot } = await engineWith([
      [ask("repo", GIT_STATUS), ok],
      [ask("web", WEB), ok],
    ]);
    await send("Check the repo");
    await answerOpen(peer, taskId, allow);
    await snapshotWhen(peer, taskId, turnsEnded(1));
    await send("Look it up");
    await answerOpen(peer, taskId, allow);
    const shown = await snapshotWhen(peer, taskId, turnsEnded(2));
    const [repo, web] = [answeredAt(shown, "repo"), answeredAt(shown, "web")];
    expect(repo).toEqual(expect.any(Number));
    // The times are beside the actions: an app sends an action back whole to take it away.
    expect(await bot()).toMatchObject({
      allowed: [
        { kind: "command", command: "git status" },
        { kind: "tool", tool: "WebSearch" },
      ],
      allowedAt: [repo, web],
    });

    const left = [{ kind: "tool", tool: "WebSearch" }];
    expect(await command(peer, "bot.update", { botId, allowed: left })).toMatchObject({ ok: true });
    expect(await bot()).toMatchObject({ allowed: left, allowedAt: [web] });
    expect(await command(peer, "bot.update", { botId, allowed: [] })).toMatchObject({ ok: true });
    expect(await bot()).not.toHaveProperty("allowedAt");
  });

  it("#4486: two devices each remove one action from the same list, and the one left keeps its time", async () => {
    const LOG: RequestAction = { kind: "command", command: "git log", exact: true };
    const { peer, botId, taskId, send, bot } = await engineWith([
      [ask("repo", GIT_STATUS), ok],
      [ask("web", WEB), ok],
      [ask("log", LOG), ok],
    ]);
    for (const [at, text] of ["Check the repo", "Look it up", "Read the log"].entries()) {
      await send(text);
      await answerOpen(peer, taskId, allow);
      await snapshotWhen(peer, taskId, turnsEnded(at + 1));
    }
    const { allowed, allowedAt } = (await bot()) as { allowed: Frame[]; allowedAt: number[] };
    expect(allowed).toHaveLength(3);
    // The second names one the first has taken off too: gone already, it is no error.
    for (const remove of [[allowed[0]], [allowed[2], allowed[0]]])
      expect(
        await command(peer, "bot.update", { botId, edit: { allowed: { remove } } }),
      ).toMatchObject({ ok: true });
    expect(await bot()).toMatchObject({ allowed: [allowed[1]], allowedAt: [allowedAt[1]] });
  });

  it("#4315: an action allowed before the update has no time, one allowed after it has its own, and connector tools go", async () => {
    const { engine, home, botId, peer, taskId, send } = await engineWith([
      [ask("first", GIT_STATUS), ok],
      [ask("again", GIT_STATUS), ok],
    ]);
    await send("Check the repo");
    await answerOpen(peer, taskId, allow);
    await snapshotWhen(peer, taskId, turnsEnded(1));
    // Taken back, and allowed again in a task since deleted: the first answer isn't when.
    await command(peer, "bot.update", { botId, allowed: [] });
    const gone = made(await command(peer, "task.create", { botId, title: "More chores" }));
    await command(peer, "message.send", { taskId: gone, text: "Check it again" });
    await answerOpen(peer, gone, allow);
    await snapshotWhen(peer, gone, turnsEnded(1));
    expect(await command(peer, "task.delete", { taskId: gone })).toMatchObject({ ok: true });
    await engine.close();
    const before = [
      { kind: "file_change", path: "/bots/ada/notes.md" },
      { kind: "command", command: "git status" },
      { kind: "tool", tool: "WebFetch" },
    ];
    const db = new DatabaseSync(join(home, "record.sqlite"));
    try {
      db.exec(`${BEFORE_ALLOWED_AT} UPDATE meta SET value = '88' WHERE key = 'schema_version';`);
      db.prepare("UPDATE bots SET allowed_json = ? WHERE id = ?").run(
        JSON.stringify([{ kind: "tool", tool: "mcp__mail__send" }, ...before]),
        botId,
      );
    } finally {
      db.close();
    }
    const restarted = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["claude", new ScriptedAgent({ turns: [[ask("web", WEB), ok]] })]]),
      env: {},
    });
    onTestFinished(() => restarted.close());
    const again = await owner(restarted.port);
    const bot = async () => {
      again.send({ t: "follow", stream: "shell" });
      const shell = await until(again, (each) => each.t === "shell");
      again.send({ t: "unfollow", stream: "shell" });
      return (shell.bots as Frame[]).find((each) => each.id === botId)!;
    };
    expect(await bot()).toMatchObject({ allowed: before, allowedAt: [null, null, null] });
    await command(again, "message.send", { taskId, text: "Look it up" });
    await answerOpen(again, taskId, allow);
    const web = answeredAt(await snapshotWhen(again, taskId, turnsEnded(2)), "web");
    expect(web).toEqual(expect.any(Number));
    expect(await bot()).toMatchObject({
      allowed: [...before, { kind: "tool", tool: "WebSearch" }],
      allowedAt: [null, null, null, web],
    });
  });
});

describe("#4315: an agent program keeps no always of its own", () => {
  const ok: ScriptStep = { type: "say", pieces: ["Ok."] };
  const LOOSE: RequestAction = { kind: "command", command: "ls -la" };
  /** The options each program's adapter gives, its lasting one among them. */
  const CLAUDE = ["allow_once", "always_allow", "decline"];
  const CODEX = ["accept", "acceptForSession", "decline", "cancel"];
  const OLDER_CODEX = ["approved", "approved_for_session", "denied", "abort"];
  const offered = (id: string, action: RequestAction, options: string[]): ScriptStep => ({
    ...(ask(id, action) as Extract<ScriptStep, { type: "ask" }>),
    options: options.map((each) => ({ id: each, label: each })),
  });
  /** Every answer the program is given from now on. */
  const answersGiven = () => {
    const given: unknown[] = [];
    const open = ScriptedAgent.prototype.openSession;
    const spy = vi.spyOn(ScriptedAgent.prototype, "openSession");
    onTestFinished(() => spy.mockRestore());
    spy.mockImplementation(async function (this: ScriptedAgent, ...args) {
      const session = await open.apply(this, args);
      const respond = session.respond.bind(session);
      session.respond = (input) => {
        given.push(input);
        return respond(input);
      };
      return session;
    });
    return given;
  };
  const requestIn = (shown: Frame, id: string) =>
    (shown.requests as Frame[]).find((request) => request.id === id);

  it("#4315: an older app's Always allow goes on the bot's list, and the program is told once", async () => {
    const [once, lasting] = CLAUDE as [string, string];
    const options = CLAUDE;
    const given = answersGiven();
    const { peer, taskId, send, bot } = await engineWith([
      [offered("exact", GIT_STATUS, options), ok],
      [offered("again", GIT_STATUS, options), ok],
      [offered("loose", LOOSE, options), ok],
    ]);

    await send("Check the repo");
    expect(await answerOpen(peer, taskId, { optionId: lasting })).toMatchObject({ ok: true });
    let shown = await snapshotWhen(peer, taskId, turnsEnded(1));
    const answered = requestIn(shown, "exact")!;
    expect(answered.answer).toEqual({ optionId: once, always: true });
    expect(await bot()).toMatchObject({
      allowed: [{ kind: "command", command: "git status" }],
      allowedAt: [answered.answeredAt],
    });

    // From then on the engine answers it, as for today's app.
    await send("Check it again");
    shown = await snapshotWhen(peer, taskId, turnsEnded(2));
    expect(requestIn(shown, "again")!.answer).toEqual({ optionId: once, standing: true });

    // Not one exact thing: it counts as once, and the list stays as it was.
    await send("List it");
    expect(await answerOpen(peer, taskId, { optionId: lasting })).toMatchObject({ ok: true });
    shown = await snapshotWhen(peer, taskId, turnsEnded(3));
    expect(requestIn(shown, "loose")!.answer).toEqual({ optionId: once });
    expect((await bot()).allowed).toHaveLength(1);
    expect(given).toEqual(
      ["exact", "again", "loose"].map((requestId) => ({
        requestId,
        answer: { optionId: once },
      })),
    );
  });

  it.each([
    ["Codex", CODEX],
    ["an older Codex", OLDER_CODEX],
  ])("#4315: an older app's Allow for this session on %s counts as once", async (_, options) => {
    const [once, session] = options as [string, string];
    const given = answersGiven();
    const { peer, taskId, send, bot } = await engineWith([
      [offered("exact", GIT_STATUS, options), ok],
    ]);
    await send("Check the repo");
    expect(await answerOpen(peer, taskId, { optionId: session })).toMatchObject({ ok: true });
    const shown = await snapshotWhen(peer, taskId, turnsEnded(1));
    expect(requestIn(shown, "exact")!.answer).toEqual({ optionId: once });
    expect(await bot()).not.toHaveProperty("allowed");
    expect(given).toEqual([{ requestId: "exact", answer: { optionId: once } }]);
  });

  it.each([
    ["Claude Code", CLAUDE],
    ["Codex", CODEX],
  ])(
    "#4315: from a device without manage, an older app's always on %s counts as once",
    async (_, options) => {
      const [once, lasting] = options as [string, string];
      const given = answersGiven();
      const { engine, peer, taskId, send, bot } = await engineWith([
        [offered("exact", GIT_STATUS, options), ok],
      ]);
      const operator = await connect(engine.port);
      operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
      await operator.next();

      await send("Check the repo");
      const open = requestIn(await snapshotWhen(peer, taskId, asking), "exact")!;
      // Whatever the device says of itself.
      expect(
        await command(operator, "request.answer", {
          turnId: open.turnId,
          requestId: open.id,
          answer: { optionId: lasting },
          from: { allowed: "owner", owner: true },
        }),
      ).toMatchObject({ ok: true });
      const shown = await snapshotWhen(peer, taskId, turnsEnded(1));
      expect(requestIn(shown, "exact")!.answer).toEqual({ optionId: once });
      expect(await bot()).not.toHaveProperty("allowed");
      expect(given).toEqual([{ requestId: "exact", answer: { optionId: once } }]);
    },
  );

  it("#4315: an always on a request that doesn't say what it does, as an older engine's, counts as once", async () => {
    const given = answersGiven();
    const { action: _, ...bare } = offered("bare", GIT_STATUS, CLAUDE) as Extract<
      ScriptStep,
      { type: "ask" }
    >;
    const { peer, taskId, send, bot } = await engineWith([[bare, ok]]);
    await send("Check the repo");
    expect(await answerOpen(peer, taskId, { optionId: "always_allow" })).toMatchObject({
      ok: true,
    });
    const shown = await snapshotWhen(peer, taskId, turnsEnded(1));
    expect(requestIn(shown, "bare")!.answer).toEqual({ optionId: "allow_once" });
    expect(await bot()).not.toHaveProperty("allowed");
    expect(given).toEqual([{ requestId: "bare", answer: { optionId: "allow_once" } }]);
  });

  it("#4315: a request open when the engine was updated takes no always afterwards", async () => {
    const { engine, home, botId, taskId, peer, send } = await engineWith([
      [offered("open", GIT_STATUS, CLAUDE), ok],
    ]);
    await send("Check the repo");
    const open = requestIn(await snapshotWhen(peer, taskId, asking), "open")!;
    await engine.close();
    const given = answersGiven();
    const restarted = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["claude", new ScriptedAgent({ turns: [] })]]),
      env: {},
    });
    onTestFinished(() => restarted.close());
    const again = await owner(restarted.port);
    // Its run ended with the old engine, and an approval closes with its run.
    await snapshotWhen(again, taskId, (shown) => !asking(shown));
    expect(
      await command(again, "request.answer", {
        turnId: open.turnId,
        requestId: open.id,
        answer: { optionId: "always_allow" },
      }),
    ).toMatchObject({ ok: false, reason: "That question is no longer open." });
    again.send({ t: "follow", stream: "shell" });
    const shell = await until(again, (each) => each.t === "shell");
    expect((shell.bots as Frame[]).find((each) => each.id === botId)).not.toHaveProperty("allowed");
    expect(given).toEqual([]);
  });

  it("#4315: a record from before says for which bot Claude Code was told always itself", async () => {
    const { engine, home, botId, peer, taskId, send, bot } = await engineWith([
      [ask("first", GIT_STATUS), ok],
      [ask("opencode", LOOSE), ok],
      [ask("codex", LOOSE), ok],
    ]);
    const other = made(
      await command(peer, "bot.create", { name: "Bea", job: "Plans.", agent: "claude" }),
    );
    const others = made(await command(peer, "task.create", { botId: other, title: "Mac" }));
    await send("Go on");
    await answerOpen(peer, taskId, { optionId: "allow_once" });
    await snapshotWhen(peer, taskId, turnsEnded(1));
    for (const count of [1, 2, 3]) {
      await command(peer, "message.send", { taskId: others, text: "Go on" });
      await answerOpen(peer, others, { optionId: "allow_once" });
      await snapshotWhen(peer, others, turnsEnded(count));
    }
    expect(await bot()).not.toHaveProperty("keptAlways");
    await engine.close();

    // The answers an app gave before, as that engine recorded them.
    const db = new DatabaseSync(join(home, "record.sqlite"));
    try {
      const answer = db.prepare(
        "UPDATE requests SET answer_json = ?, action_json = ? WHERE id = ? AND task_id = ?",
      );
      const given = (optionId: string) => JSON.stringify({ optionId });
      answer.run(given("always_allow"), null, "first", taskId);
      // These two ended with their session.
      answer.run(given("always"), JSON.stringify(LOOSE), "opencode", others);
      answer.run(given("acceptForSession"), JSON.stringify(LOOSE), "codex", others);
      // This Mac's own card is the engine's: no program was told.
      const consent = JSON.stringify({ kind: "tool", computer: "consent" });
      answer.run(given("always_allow"), consent, "first", others);
      db.exec(`${BEFORE_ALLOWED_AT} UPDATE meta SET value = '88' WHERE key = 'schema_version';`);
    } finally {
      db.close();
    }
    const restarted = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["claude", new ScriptedAgent({ turns: [] })]]),
      env: {},
    });
    onTestFinished(() => restarted.close());
    const again = await owner(restarted.port);
    again.send({ t: "follow", stream: "shell" });
    const shell = await until(again, (each) => each.t === "shell");
    const shown = (id: string) => (shell.bots as Frame[]).find((each) => each.id === id)!;
    expect(shown(botId).keptAlways).toEqual(["claude"]);
    expect(shown(other)).not.toHaveProperty("keptAlways");
  });
});
