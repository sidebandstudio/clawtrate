// What a connection is sent of the agent kinds: only those its app reads. An app that names none,
// as every one released before it, reads Codex and Claude Code; one that names fewer than the engine
// offers is sent nothing of the rest: no subscription, row or offer of them, no bot on one, nor
// that bot's tasks, search hits or check-ins. Naming them again sends the shell again at once.
import { tempDir } from "../../../test/temp-dir.ts";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ScriptedAgent } from "@clawtrate/agents";
import { answerForKinds, listsByKind, shellForKinds } from "../src/kinds-view.ts";
import { createAsker } from "../src/tasks/asking.ts";
import { KINDS_READ_UNNAMED, offerUnreleased, type ShellConnection } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";

beforeEach(() => offerUnreleased(true));
afterEach(() => offerUnreleased(false));

/** A record with Codex's `bot-1`, Otto on OpenCode and Kira on Kiro, each with a task saying hello. */
function record() {
  const path = recordPath();
  const held = testRecord(path);
  const db = new DatabaseSync(path);
  for (const [id, agent] of [
    ["otto", "opencode"],
    ["kira", "kiro"],
  ] as const)
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, model, model_subscription, permissions,
         created_at, status, subscription)
       VALUES (?, ?, 'null', ?, 'bravo/small', ?, 'full', 0, 'ready', ?)`,
    ).run(id, id, agent, agent, agent);
  db.close();
  let n = 0;
  const tasks: Record<string, string> = {};
  for (const botId of ["bot-1", "otto", "kira"]) {
    const made = held.commit({ id: `make-${++n}`, kind: "task.create", payload: { botId }, at: n });
    const taskId = String(made.events[0]?.taskId);
    tasks[botId] = taskId;
    const said = held.commit({
      id: `say-${++n}`,
      kind: "message.send",
      payload: { taskId, text: "hello from here" },
      at: n,
    });
    expect(said.receipt.status, String(said.receipt.error)).toBe("accepted");
  }
  return { held, tasks };
}

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

const shellOf = async (peer: Peer) => {
  peer.send({ t: "follow", stream: "shell" });
  return until(peer, (frame) => frame.t === "shell");
};

const agentsOf = (shell: Frame) => ({
  bots: (shell.bots as { agent: string }[]).map((bot) => bot.agent).sort(),
  tasks: (shell.tasks as { botId: string }[]).map((task) => task.botId).sort(),
  subscriptions: (shell.subscriptions as { agent: string }[]).map((each) => each.agent),
  offered: shell.offered,
});

describe("the agent kinds a connection is sent", () => {
  it("#8823: an app isn't told that access is paused for a bot whose kind it can't read", () => {
    const { held } = record();
    const desk: ShellConnection = {
      id: "desk",
      provider: "google",
      address: "desk@example.com",
      state: "connected",
      scopes: [],
      connectedAt: 1,
      grants: [],
      heldBots: ["bot-1", "otto"],
    };
    const shell = { ...held.shell(), connections: [desk] };
    const heldFor = (...kinds: string[]) =>
      shellForKinds(shell, new Set(kinds)).connections![0]!.heldBots;
    expect(heldFor("codex", "claude")).toEqual(["bot-1"]);
    expect(heldFor("codex", "claude", "opencode")).toEqual(["bot-1", "otto"]);
  });

  it("an app that names none is sent Codex and Claude Code alone", async () => {
    const { held } = record();
    const { port } = await serve(held);
    const shell = await shellOf(await owner(port, null));
    expect(KINDS_READ_UNNAMED).toEqual(["codex", "claude"]);
    expect(agentsOf(shell)).toEqual({
      bots: ["codex"],
      tasks: ["bot-1"],
      subscriptions: ["codex", "claude"],
      offered: ["codex", "claude"],
    });
  });

  it("a paired phone that names none, as every phone app released before it, is sent Codex and Claude Code alone", async () => {
    const { held } = record();
    const { port } = await serve(held);
    const me = await owner(port);
    me.send({ t: "call", id: "code", kind: "device.code.create", payload: {} });
    const code = String(
      ((await until(me, (frame) => frame.id === "code")).value as { code: string }).code,
    );
    // It pairs, then comes back with its own session, as a phone does, naming no kinds.
    const pairing = await connect(port);
    pairing.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "A phone" } });
    const welcome = await pairing.next();
    const token = (welcome as { device: { token: string } }).device.token;
    const phone = await connect(port);
    phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await phone.next()).toMatchObject({ t: "welcome" });
    for (const peer of [pairing, phone]) {
      expect(agentsOf(await shellOf(peer))).toEqual({
        bots: ["codex"],
        tasks: ["bot-1"],
        subscriptions: ["codex", "claude"],
        offered: ["codex", "claude"],
      });
    }
  });

  it("an app that names fewer kinds than the engine offers is sent those alone, in its shell and its search", async () => {
    const { held, tasks } = record();
    const { port } = await serve(held);
    const peer = await owner(port, ["codex", "claude", "opencode"]);
    const shell = await shellOf(peer);
    expect(agentsOf(shell)).toEqual({
      bots: ["codex", "opencode"],
      tasks: ["bot-1", "otto"],
      subscriptions: ["codex", "claude", "opencode"],
      offered: ["codex", "claude", "opencode"],
    });
    // Search across every bot finds nothing of Kira's.
    peer.send({ t: "read", id: "search", kind: "messages.search", payload: { text: "hello" } });
    const found = await until(peer, (frame) => frame.t === "answer" && frame.id === "search");
    const hits = (found.value as { hits: { taskId: string }[] }).hits.map((hit) => hit.taskId);
    expect(hits.sort()).toEqual([tasks["bot-1"], tasks.otto].sort());
    // Named again with Kiro, the shell goes again at once with it.
    peer.send({
      t: "call",
      id: "more",
      kind: "connection.understands",
      payload: { agents: ["codex", "claude", "opencode", "kiro"] },
    });
    const again = await until(peer, (frame) => frame.t === "shell");
    expect(agentsOf(again).bots).toContain("kiro");
    expect(await until(peer, (frame) => frame.t === "answer" && frame.id === "more")).toMatchObject(
      { ok: true, value: { agents: ["codex", "claude", "opencode", "kiro"] } },
    );
  });

  it("F-777: an app that names fewer kinds is told only the subscriptions of those that can answer a question", async () => {
    const { held } = record();
    const answering = () =>
      new ScriptedAgent({ turns: [], askOnce: async () => ({ answer: "Amber." }) });
    const agents = new Map(["codex", "opencode", "kiro"].map((kind) => [kind, answering()]));
    const asker = createAsker({ home: tempDir("question-home-"), record: held, agents });
    const { port } = await serve(held, { callers: asker.callers });
    const ask = async (peer: Peer, id: string) => {
      peer.send({ t: "call", id, kind: "agent.ask.subscriptions", payload: {} });
      const answer = await until(peer, (frame) => frame.t === "answer" && frame.id === id);
      return (answer.value as { subscriptions: string[] }).subscriptions;
    };
    const fewer = await owner(port, ["codex", "claude", "opencode"]);
    expect(await ask(fewer, "fewer")).toEqual(["codex", "opencode"]);
    const older = await owner(port, null);
    expect(await ask(older, "older")).toEqual(["codex"]);
    const every = await owner(port, ["codex", "claude", "opencode", "kiro", "copilot"]);
    expect(await ask(every, "every")).toEqual(["codex", "opencode", "kiro"]);
    asker.close();
  });

  it("refuses a list of kinds that isn't one, and keeps only the kinds this engine knows", async () => {
    const { held } = record();
    const { port } = await serve(held);
    const peer = await owner(port, null);
    for (const agents of ["codex", [1], Array.from({ length: 65 }, () => "codex")]) {
      peer.send({ t: "call", id: "bad", kind: "connection.understands", payload: { agents } });
      expect(await until(peer, (frame) => frame.id === "bad")).toMatchObject({
        ok: false,
        reason: "Bad call.",
      });
    }
    peer.send({
      t: "call",
      id: "newer",
      kind: "connection.understands",
      payload: { agents: ["codex", "gemini"] },
    });
    expect(await until(peer, (frame) => frame.id === "newer")).toMatchObject({
      ok: true,
      value: { agents: ["codex"] },
    });
  });
});

describe("an answer as an app that reads some kinds is sent it", () => {
  const kinds = new Set(["codex", "claude"]);
  const left = () => new Set(["kira"]);

  it("keeps the agents' rows of those kinds, and nothing of a bot of another", () => {
    const rows = { agents: [{ agent: "codex" }, { agent: "kiro" }, { agent: "claude" }] };
    expect(answerForKinds("agents.look", rows, kinds, left)).toEqual({
      agents: [{ agent: "codex" }, { agent: "claude" }],
    });
    const listed = {
      checkIns: [
        { id: "a", botId: "bot-1" },
        { id: "b", botId: "kira" },
      ],
      next: { at: 1, id: "b" },
    };
    expect(answerForKinds("checkins.list", listed, kinds, left)).toEqual({
      checkIns: [{ id: "a", botId: "bot-1" }],
      next: { at: 1, id: "b" },
    });
    // Every routine's runs: none of a bot it is not sent, on a page that may be shorter, its
    // cursor as it was.
    const runs = {
      runs: [
        { id: "r3", checkInId: "a", botId: "bot-1" },
        { id: "r2", checkInId: "b", botId: "kira" },
        { id: "r1", checkInId: "b", botId: "kira" },
      ],
      next: { at: 1, id: "r1" },
    };
    expect(listsByKind("checkins.runs")).toBe(true);
    expect(answerForKinds("checkins.runs", runs, kinds, left)).toEqual({
      runs: [{ id: "r3", checkInId: "a", botId: "bot-1" }],
      next: { at: 1, id: "r1" },
    });
    // A page of a bot it is sent alone, as it is.
    const own = { runs: [{ id: "r3", checkInId: "a", botId: "bot-1" }], next: null };
    expect(answerForKinds("checkins.runs", own, kinds, left)).toBe(own);
    // #6680: nor who waits for a bot, where that is one it is not sent. The teams stay as they are.
    const waited = {
      teams: [{ id: "t" }],
      waiting: [
        { botId: "bot-1", by: "bot" },
        { botId: "kira", by: "bot" },
      ],
    };
    expect(answerForKinds("bot.teams", waited, kinds, left)).toEqual({
      teams: [{ id: "t" }],
      waiting: [{ botId: "bot-1", by: "bot" }],
    });
    // An answer it lists nothing of, or of another kind, as it is.
    const whole = { agents: [{ agent: "codex" }] };
    expect(answerForKinds("agents.look", whole, kinds, left)).toBe(whole);
    expect(answerForKinds("task.history", listed, kinds, left)).toBe(listed);
  });

  it("F-777: keeps the subscriptions of those kinds that can answer a question, and none it can't place", () => {
    const agentOf = () =>
      new Map([
        ["codex", "codex"],
        ["kiro", "kiro"],
        ["sub-work", "claude"],
      ]);
    const asked = {
      subscriptions: ["codex", "kiro", "sub-work", "sub-gone"],
      asks: { codex: { effort: true }, kiro: { effort: true } },
    };
    expect(answerForKinds("agent.ask.subscriptions", asked, kinds, left, agentOf)).toEqual({
      subscriptions: ["codex", "sub-work"],
      asks: { codex: { effort: true } },
    });
    const whole = { subscriptions: ["codex", "sub-work"] };
    expect(answerForKinds("agent.ask.subscriptions", whole, kinds, left, agentOf)).toBe(whole);
  });

  it("leaves a shell it reads every kind of as it is", () => {
    const shell = {
      bots: [{ id: "bot-1", agent: "codex" }],
      tasks: [],
      subscriptions: [{ agent: "codex" }],
      offered: ["codex"],
    } as unknown as Parameters<typeof shellForKinds>[0];
    expect(shellForKinds(shell, kinds)).toBe(shell);
  });
});
