import { DatabaseSync, StatementSync } from "node:sqlite";
import { ScriptedAgent, type AgentAdapter, type AgentSession } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  carriedOnLine,
  createTurnRunner,
  ENGINE_PROTOCOL,
  EXCERPT_CHARS,
  EXCERPT_MESSAGE_CHARS,
  EXCERPT_READ_CHARS,
  FOLLOW_PAGE,
  Live,
  PREVIEW_MAX_CHARS,
  SEARCH_SCAN_ROWS,
  TITLE_MAX_CHARS,
  titleFrom,
  UNTITLED,
  type EngineRecord,
  type ShellTask,
  type StoredEvent,
} from "../src/index.ts";
import { DECIDERS } from "../src/commands.ts";
import { briefOf } from "../src/devices/brief.ts";
import { cutAtWord } from "../src/tasks/commands.ts";
import { drawnWords } from "../src/tasks/words.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, serve, type Peer } from "./socket.ts";

const READER = "reader-secret-only-reads-0c2d-4e7a-91b3";

// The engine knows one credential, the owner's; this one only reads.
vi.mock("../src/wire/scopes.ts", async (original) => {
  const real = await original<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === READER ? ["read"] : real.credentialScopes(credential, ownerSecret),
  };
});

let commands = 0;
const run = (record: EngineRecord, kind: string, payload: Record<string, unknown>, at = 1000) =>
  record.commit({ id: `cmd-${++commands}`, kind, payload, at });

const newTask = (record: EngineRecord, at = 1000, botId = "bot-1", title?: string) =>
  taskIdOf(run(record, "task.create", { botId, ...(title ? { title } : {}) }, at));

const say = (record: EngineRecord, taskId: string, text: string, at = 2000) =>
  run(record, "message.send", { taskId, text }, at);

/** Puts a second ready bot in the record, as the helper puts `bot-1`. */
function addBot(path: string, botId: string): void {
  const db = new DatabaseSync(path);
  try {
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
       VALUES (?, 'Other', 'null', 'codex', 'full', 0, 'ready')`,
    ).run(botId);
  } finally {
    db.close();
  }
}

const listed = (record: EngineRecord, taskId: string): ShellTask | undefined =>
  record.shell().tasks.find((task) => task.id === taskId);

/** Sends a command and waits for its result and the shell frame its commit sends. */
async function act(peer: Peer, kind: string, payload: Record<string, unknown>) {
  peer.send({ t: "command", id: `sock-${++commands}`, kind, payload });
  expect(await peer.next()).toMatchObject({ t: "result", ok: true, committed: true });
  const shell = await peer.next();
  expect(shell).toMatchObject({ t: "shell" });
  return shell.tasks as ShellTask[];
}

async function ask(peer: Peer, kind: string, payload: Record<string, unknown>) {
  const id = `read-${++commands}`;
  peer.send({ t: "read", id, kind, payload });
  const answer = await peer.next();
  expect(answer).toMatchObject({ t: "answer", id });
  return answer;
}

describe("a task's name", () => {
  it("is made from its first message in the commit that stores the message", () => {
    const record = testRecord();
    const taskId = newTask(record);
    expect(listed(record, taskId)).toMatchObject({ title: "", titleSource: null });
    const long = "Fix the login page when the session expires after a very long idle period";
    const sent = say(record, taskId, `\n   \n  ${long}  \nand more`);
    expect(sent.events.map((event) => event.kind)).toEqual(["message.sent", "task.titled"]);
    const { title, titleSource } = listed(record, taskId) as ShellTask;
    expect(titleSource).toBe("first-message");
    expect(title).toBe("Fix the login page when the session expires after a very…");
    expect(Array.from(title).length).toBeLessThanOrEqual(TITLE_MAX_CHARS);
    // Only the first message names it.
    expect(say(record, taskId, "Something else").events.map((event) => event.kind)).toEqual([
      "message.sent",
    ]);

    const wordless = newTask(record);
    say(record, wordless, "?!  …\n```");
    expect(listed(record, wordless)?.title).toBe(UNTITLED);
  });

  it("is kept when the person typed it, whatever messages come later", () => {
    const record = testRecord();
    const named = newTask(record);
    say(record, named, "First words");
    expect(run(record, "task.rename", { taskId: named, title: "  Mine  " }).receipt.status).toBe(
      "accepted",
    );
    say(record, named, "Later words");
    expect(listed(record, named)).toMatchObject({ title: "Mine", titleSource: "person" });

    const early = newTask(record);
    run(record, "task.rename", { taskId: early, title: "Before any message" });
    say(record, early, "First words");
    expect(listed(record, early)).toMatchObject({ title: "Before any message" });
    expect(run(record, "task.rename", { taskId: early, title: " " }).receipt.error).toBe(
      "A name needs text.",
    );
  });
});

describe("the task list", () => {
  it("shows pin, mark, archive and restore, pinned first, then newest", async () => {
    const record = testRecord();
    const older = newTask(record, 1000);
    say(record, older, "Older task\nsecond line", 1500);
    const newer = newTask(record, 3000);
    const peer = await owner((await serve(record)).port);
    peer.send({ t: "follow", stream: "shell" });
    const first = (await peer.next()).tasks as ShellTask[];
    expect(first.map((task) => task.id)).toEqual([newer, older]);
    expect(first[1]).toMatchObject({ lastMessageAt: 1500, preview: "Older task second line" });
    expect(first[0]).toMatchObject({ lastMessageAt: null, preview: "", pinned: false });

    let tasks = await act(peer, "task.pin", { taskId: older, pinned: true });
    expect(tasks.map((task) => [task.id, task.pinned])).toEqual([
      [older, true],
      [newer, false],
    ]);
    tasks = await act(peer, "task.mark", { taskId: newer, unread: true });
    expect(tasks.find((task) => task.id === newer)?.unread).toBe(true);
    tasks = await act(peer, "task.archive", { taskId: newer });
    expect(tasks.map((task) => task.id)).toEqual([older]);
    expect(record.shell().bots.find((bot) => bot.id === "bot-1")?.archivedTasks).toBe(1);
    tasks = await act(peer, "task.restore", { taskId: newer });
    expect(tasks.find((task) => task.id === newer)).toMatchObject({ archivedAt: null });
    expect(record.shell().bots.find((bot) => bot.id === "bot-1")).not.toHaveProperty(
      "archivedTasks",
    );
  });

  it("F-022: marks a task unread on a bot's message only when no socket follows it, apart from a person's mark", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    const turnId = String(say(record, taskId, "Hi").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: false });
    const peer = await owner((await serve(record)).port);
    const reply = (messageId: string) =>
      run(record, "turn.message", { turnId, messageId, text: "Done", whole: true });

    reply("reply-1");
    expect(listed(record, taskId)?.unread).toBe(true);
    // The engine's mark is not a person's: a device with the task open reads it.
    expect(listed(record, taskId)?.markedUnreadAt).toBeUndefined();
    run(record, "task.mark", { taskId, unread: false });
    run(record, "task.mark", { taskId, unread: true }, 1500);
    expect(listed(record, taskId)?.markedUnreadAt).toBe(1500);
    run(record, "task.mark", { taskId, unread: false });
    expect(listed(record, taskId)?.markedUnreadAt).toBeUndefined();

    peer.send({ t: "follow", stream: "task", taskId });
    expect(await peer.next()).toMatchObject({ t: "task.snapshot", taskId });
    reply("reply-2");
    expect(listed(record, taskId)?.unread).toBe(false);

    peer.send({ t: "unfollow", stream: "task", taskId });
    peer.send({ t: "ping" });
    expect(await peer.next()).toMatchObject({ t: "task.events" });
    expect(await peer.next()).toEqual({ t: "pong" });
    reply("reply-3");
    expect(listed(record, taskId)?.unread).toBe(true);
    // A person's command touching it reads it.
    say(record, taskId, "Thanks");
    expect(listed(record, taskId)?.unread).toBe(false);
  });

  it("#4268: a follow its connection says no one reads leaves a bot's message unread, until someone does", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    const turnId = String(say(record, taskId, "Hi").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: false });
    const peer = await owner((await serve(record)).port);
    const reply = (messageId: string) =>
      run(record, "turn.message", { turnId, messageId, text: "Done", whole: true });
    // Its answer, past the task's events on their way.
    const unseen = async (id: string, payload: Record<string, unknown>) => {
      peer.send({ t: "call", id, kind: "task.unseen", payload });
      for (;;) {
        const frame = await peer.next();
        if (frame.t === "answer") return frame;
      }
    };

    // Only a task it follows.
    expect(await unseen("early", { taskId, unseen: true })).toMatchObject({ ok: false });
    peer.send({ t: "follow", stream: "task", taskId });
    expect(await peer.next()).toMatchObject({ t: "task.snapshot", taskId });
    expect(await unseen("held", { taskId, unseen: true })).toMatchObject({ ok: true });
    reply("reply-1");
    expect(listed(record, taskId)?.unread).toBe(true);

    run(record, "task.mark", { taskId, unread: false });
    expect(await unseen("shown", { taskId, unseen: false })).toMatchObject({ ok: true });
    reply("reply-2");
    expect(listed(record, taskId)?.unread).toBe(false);
  });
});

describe("archiving and deleting", () => {
  it("refuses to archive a task with a running turn unless told to stop it", () => {
    const record = testRecord();
    const taskId = newTask(record);
    const turnId = String(say(record, taskId, "Hi").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: false });
    expect(run(record, "task.archive", { taskId }).receipt.error).toBe(
      "That task has a turn running.",
    );
    const archived = run(record, "task.archive", { taskId, stop: true });
    expect(archived.events.map((event) => event.kind)).toEqual(["turn.stopping", "task.archived"]);
    expect(listed(record, taskId)).toBeUndefined();
  });

  it("F-770: says a refused archive of a working task is one by its kind, beside the same sentence, on the wire and again on a repeat", async () => {
    const record = testRecord();
    const running = newTask(record);
    const turnId = String(say(record, running, "Hi").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: false });
    const asking = newTask(record);
    const asked = String(say(record, asking, "Ask me").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId: asked, canSteer: false });
    run(record, "turn.request", {
      turnId: asked,
      requestId: "q1",
      kind: "question",
      prompt: "Which one?",
      options: [],
      status: "open",
    });
    run(record, "turn.end", { turnId: asked, status: "finished" });
    for (const [taskId, reason] of [
      [running, "That task has a turn running."],
      [asking, "That task has a question open."],
    ] as const) {
      expect(run(record, "task.archive", { taskId }).receipt).toMatchObject({
        status: "refused",
        error: reason,
        refusedKind: "active-run",
      });
    }
    // Any other refusal says no kind.
    expect(run(record, "task.archive", { taskId: "nobody" }).receipt).toMatchObject({
      error: "That task does not exist.",
      refusedKind: null,
    });

    const peer = await owner((await serve(record)).port);
    const result = async (id: string, payload: Record<string, unknown>) => {
      peer.send({ t: "command", id, kind: "task.archive", payload });
      for (;;) {
        const frame = await peer.next();
        if (frame.id === id) return frame;
      }
    };
    // The same command again is answered as it was, with its kind.
    for (let n = 0; n < 2; n++) {
      expect(await result("archive-running", { taskId: running })).toEqual({
        t: "result",
        id: "archive-running",
        ok: false,
        reason: "That task has a turn running.",
        kind: "active-run",
      });
      expect(await result("archive-asking", { taskId: asking })).toEqual({
        t: "result",
        id: "archive-asking",
        ok: false,
        reason: "That task has a question open.",
        kind: "active-run",
      });
      expect(await result("archive-nobody", { taskId: "nobody" })).toEqual({
        t: "result",
        id: "archive-nobody",
        ok: false,
        reason: "That task does not exist.",
      });
    }
    // With `stop` it is archived, as before.
    expect(await result("archive-stop", { taskId: running, stop: true })).toMatchObject({
      t: "result",
      ok: true,
    });
    expect(listed(record, running)).toBeUndefined();
  });

  it("#5883: a late message holds off Stop and settle until taken back", () => {
    const record = testRecord();
    const taskId = newTask(record);
    const running = String(say(record, taskId, "Hi").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId: running, canSteer: false });
    const waiting = () => record.readers()["task.waiting"]!({ taskId });
    expect(waiting()).toEqual({ value: { count: 0, last: null } });
    const messageId = String(say(record, taskId, "Waiting").events[0]?.payload.messageId);
    const refused = run(record, "task.archive", { taskId, stop: true });
    expect(refused.receipt).toMatchObject({
      status: "refused",
      refusedKind: null,
      error: "You have a message waiting in this chat. Edit or cancel it first.",
    });
    expect(refused.events).toEqual([]);
    expect(waiting()).toEqual({ value: { count: 1, last: messageId } });
    expect(record.snapshot(taskId).messages.map((m) => m.text)).toEqual(["Hi", "Waiting"]);
    run(record, "queued.take-back", { messageId });
    const archived = run(record, "task.archive", { taskId, stop: true });
    expect(archived.events.map((event) => event.kind)).toEqual(["turn.stopping", "task.archived"]);
    run(record, "task.restore", { taskId });
    expect(record.snapshot(taskId).messages.map((m) => m.text)).toEqual(["Hi"]);
  });

  it("#5883: a waiting message outside the page counts, even as the only turn left", () => {
    const record = testRecord();
    const taskId = newTask(record);
    const send = (text: string) => String(say(record, taskId, text).events[0]?.payload.messageId);
    const first = send("First");
    const last = send("Last");
    expect(run(record, "task.archive", { taskId, stop: true }).receipt).toMatchObject({
      status: "refused",
      error: "You have messages waiting in this chat. Edit or cancel them first.",
    });
    expect(record.snapshot(taskId, 1).messages.map((m) => m.id)).toEqual([last]);
    const read = (messageId: string) => record.readers()["task.waiting"]!({ taskId, messageId });
    expect(read(first)).toEqual({ value: { count: 2, last } });
    run(record, "queued.take-back", { messageId: last });
    expect(read(first)).toMatchObject({
      value: { count: 1, last: first, message: { id: first, text: "First" } },
    });
    // #6649: with when it was written, for its place among those taken back.
    const { createdAt } = record.snapshot(taskId).messages.find((m) => m.id === first)!;
    expect(read(first)).toMatchObject({ value: { message: { createdAt } } });
    // #6804: and the command that sent it, as every read of the chat says.
    const { commandId } = record.snapshot(taskId).messages.find((m) => m.id === first)!;
    expect(read(first)).toMatchObject({ value: { message: { commandId } } });
    expect(run(record, "task.archive", { taskId, stop: true }).receipt.status).toBe("refused");
    // Stopped, it waits no more, and stays in the chat (#6218).
    run(record, "turn.stop", { turnId: record.snapshot(taskId).turns[0]!.id });
    expect(read(first)).toMatchObject({ value: { count: 0, last: null } });
    expect(record.snapshot(taskId).messages).toMatchObject([{ id: first, text: "First" }]);
    expect(run(record, "task.archive", { taskId, stop: true }).receipt.status).toBe("accepted");
  });

  it("takes no message or answer once archived, and is never marked unread", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    const turnId = String(say(record, taskId, "Hi").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: false });
    run(record, "turn.request", {
      turnId,
      requestId: "q1",
      kind: "question",
      prompt: "Which one?",
      options: [],
      status: "open",
    });
    run(record, "turn.end", { turnId, status: "finished" });
    // An open question holds the archive back, as a running turn does.
    expect(run(record, "task.archive", { taskId }).receipt.error).toBe(
      "That task has a question open.",
    );
    const archived = run(record, "task.archive", { taskId, stop: true });
    expect(archived.events.map((event) => event.kind)).toEqual(["request.closed", "task.archived"]);
    expect(record.snapshot(taskId).requests).toMatchObject([{ id: "q1", status: "closed" }]);

    const refused = "That task is archived. Restore it first.";
    expect(run(record, "message.send", { taskId, text: "More" }).receipt.error).toBe(refused);

    // A stopping turn's new question isn't opened after the archive; what it still says is kept.
    const other = newTask(record);
    const late = String(say(record, other, "Go").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId: late, canSteer: false });
    run(record, "task.archive", { taskId: other, stop: true });
    run(record, "turn.request", {
      turnId: late,
      requestId: "q2",
      kind: "question",
      prompt: "Still there?",
      options: [],
      status: "open",
    });
    expect(record.snapshot(other).requests).toEqual([]);
    const answer = { text: "Yes" };
    const toLate = { turnId: late, requestId: "q2", answer };
    expect(run(record, "request.answer", toLate).receipt.error).toBe(
      "That question does not exist.",
    );
    // A bot's late message, nobody following, leaves an archived task read.
    await serve(record);
    run(record, "turn.message", { turnId: late, messageId: "r1", text: "Late", whole: true });
    expect(record.snapshot(other)).toMatchObject({
      task: { unread: false },
      messages: [{ text: "Go" }, { text: "Late" }],
    });
  });

  it("#6144: a run asked to stop opens no new question, its task restored at once or only stopped, and one nobody stopped does", () => {
    const record = testRecord();
    const asks = (turnId: string, requestId: string, more: object = {}) =>
      run(record, "turn.request", {
        ...{ turnId, requestId, kind: "question", prompt: "Which one?", options: [] },
        ...{ status: "open", ...more },
      });
    const working = () => {
      const taskId = newTask(record);
      const turnId = String(say(record, taskId, "Hi").events[0]?.payload.startsTurn);
      run(record, "turn.begin", { turnId, canSteer: false });
      return { taskId, turnId };
    };
    const settled = working();
    run(record, "task.archive", { taskId: settled.taskId, stop: true });
    run(record, "task.restore", { taskId: settled.taskId });
    expect(asks(settled.turnId, "late").events).toEqual([]);
    expect(record.snapshot(settled.taskId)).toMatchObject({
      task: { archivedAt: null, status: "running" },
      requests: [],
    });

    // Stopped with an approval open: that one still closes as its agent says, and no other opens.
    const stopped = working();
    const approval = { kind: "approval", options: [{ id: "once", label: "Allow" }] };
    asks(stopped.turnId, "before", approval);
    run(record, "turn.stop", { turnId: stopped.turnId });
    asks(stopped.turnId, "after");
    asks(stopped.turnId, "after-too", approval);
    asks(stopped.turnId, "before", { ...approval, status: "dismissed" });
    const { requests } = record.snapshot(stopped.taskId);
    expect(requests).toMatchObject([{ id: "before", status: "closed" }]);

    // The restored task's next run asks as any does.
    run(record, "turn.end", { turnId: settled.turnId, status: "stopped" });
    const next = String(say(record, settled.taskId, "Again").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId: next, canSteer: false });
    asks(next, "new");
    expect(record.snapshot(settled.taskId).requests).toMatchObject([{ id: "new", status: "open" }]);
  });

  it.each([
    ["", false],
    [", the engine restarting in between", true],
  ])(
    "#4311: an answer the stopped turn never took starts nothing once its task is archived, a restore included%s",
    (_, restarts) => {
      const path = recordPath();
      let record = testRecord(path);
      const taskId = newTask(record);
      const turnId = String(say(record, taskId, "Hi").events[0]?.payload.startsTurn);
      run(record, "turn.begin", { turnId, canSteer: false });
      run(record, "turn.request", {
        turnId,
        requestId: "q1",
        kind: "question",
        prompt: "Which one?",
        options: [],
        status: "open",
      });
      run(record, "request.answer", { turnId, requestId: "q1", answer: { text: "The blue one" } });
      // Archived with Stop before the agent took the answer: the turn ends, and the answer is set
      // aside for the task's next turn (#4331).
      run(record, "task.archive", { taskId, stop: true });
      run(record, "turn.end", { turnId, status: "stopped" });
      if (restarts) {
        record.close();
        // Ids of its own: the forward writes events after the restart.
        record = testRecord(path, { newId: () => `reopened-${++commands}` });
      }
      run(record, "request.forward", { turnId, requestId: "q1" });
      run(record, "task.restore", { taskId });
      const shown = record.snapshot(taskId);
      expect(shown.turns.map((turn) => turn.status)).toEqual(["stopped"]);
      // The answer stays on its question and in the chat, once.
      expect(shown.requests).toMatchObject([{ id: "q1", status: "answered" }]);
      expect(shown.messages.map((message) => message.text)).toEqual([
        "Hi",
        'Answer to "Which one?": The blue one',
      ]);
    },
  );

  it("#4311: an answer the stopped turn never took starts nothing once its task is deleted", () => {
    const record = testRecord();
    const taskId = newTask(record);
    const turnId = String(say(record, taskId, "Hi").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: false });
    run(record, "turn.request", {
      turnId,
      requestId: "q1",
      kind: "question",
      prompt: "Which one?",
      options: [],
      status: "open",
    });
    run(record, "request.answer", { turnId, requestId: "q1", answer: { text: "The blue one" } });
    run(record, "task.delete", { taskId });
    run(record, "turn.end", { turnId, status: "stopped" });
    expect(run(record, "request.forward", { turnId, requestId: "q1" }).events).toEqual([]);
    expect(record.view((state) => state.task(taskId))).toBeUndefined();
  });

  it("deletes the task and everything of it, stopping its turn first", async () => {
    const path = recordPath();
    const record = testRecord(path, { newId: () => `id-${++commands}` });
    const clock = manualClock();
    clock.advance(10_000);
    const agent = new ScriptedAgent({
      sessionId: "agent-session-1",
      turns: [
        [
          { type: "say", pieces: ["Looking"] },
          { type: "work", id: "w1", kind: "command", title: "ls" },
          { type: "ask", id: "q1", kind: "question", prompt: "Go on?" },
        ],
      ],
    });
    const runner = createTurnRunner({
      record,
      agents: new Map([["scripted", agent]]),
      resolveBot: async () => ({ folder: "/bots/ada", agent: "scripted", instructions: "" }),
      live: new Live(),
      clock,
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
    const kept = newTask(record, 1000, "bot-1", "Keep me");
    const taskId = newTask(record);
    const asked = new Promise<void>((resolve) => {
      const stop = record.subscribe((event: StoredEvent) => {
        if (event.kind !== "request.changed" || event.taskId !== taskId) return;
        stop();
        resolve();
      });
    });
    say(record, taskId, "Do it");
    say(record, taskId, "And then this"); // queued behind the running turn
    await asked;

    const db = new DatabaseSync(path, { readOnly: true });
    onTestFinished(() => db.close());
    const count = (sql: string) => Number(db.prepare(sql).get(taskId)?.n);
    const rows = () => ({
      task: count("SELECT COUNT(*) AS n FROM tasks WHERE id = ?"),
      messages: count("SELECT COUNT(*) AS n FROM messages WHERE task_id = ?"),
      turns: count("SELECT COUNT(*) AS n FROM turns WHERE task_id = ?"),
      items: count("SELECT COUNT(*) AS n FROM items WHERE task_id = ?"),
      requests: count("SELECT COUNT(*) AS n FROM requests WHERE task_id = ?"),
      queued: count("SELECT COUNT(*) AS n FROM effects WHERE task_id = ? AND status = 'pending'"),
      events: count(
        "SELECT COUNT(*) AS n FROM events WHERE task_id = ? AND kind <> 'task.deleted'",
      ),
      session: count(
        "SELECT COUNT(*) AS n FROM tasks WHERE agent_session_id IS NOT NULL AND id = ?",
      ),
    });
    expect(rows()).toEqual({
      task: 1,
      messages: 3,
      turns: 2,
      items: 1,
      requests: 1,
      queued: 1,
      events: expect.any(Number),
      session: 1,
    });

    expect(run(record, "task.delete", { taskId }).receipt.status).toBe("accepted");
    // The turn was stopped, so its effect ends and the worker has nothing left.
    await worker.drain();
    expect(rows()).toEqual({
      task: 0,
      messages: 0,
      turns: 0,
      items: 0,
      requests: 0,
      queued: 0,
      events: 0,
      session: 0,
    });
    expect(record.shell().tasks.map((task) => task.id)).toEqual([kept]);
  });

  it("leaves no work, text, session or follower of a deleted task behind", async () => {
    const path = recordPath();
    const record = testRecord(path, { newId: () => `id-${++commands}` });
    const clock = manualClock();
    clock.advance(10_000);
    const agent = new ScriptedAgent({
      capabilities: { canSteer: true },
      turns: [[{ type: "ask", id: "q1", kind: "question", prompt: "Which one?" }]],
    });
    const sessions: AgentSession[] = [];
    const watched: AgentAdapter = {
      kind: agent.kind,
      capabilities: () => agent.capabilities(),
      async openSession(input) {
        const session = await agent.openSession(input);
        vi.spyOn(session, "respond");
        vi.spyOn(session, "close");
        sessions.push(session);
        return session;
      },
    };
    const live = new Live();
    const runner = createTurnRunner({
      record,
      agents: new Map([["scripted", watched]]),
      resolveBot: async () => ({ folder: "/bots/ada", agent: "scripted", instructions: "" }),
      live,
      clock,
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
    const taskId = newTask(record);
    const asked = new Promise<string>((resolve) => {
      const stop = record.subscribe((event: StoredEvent) => {
        if (event.kind !== "request.changed" || event.taskId !== taskId) return;
        stop();
        resolve(String(event.payload.turnId));
      });
    });
    say(record, taskId, "Do it");
    const turnId = await asked;
    const peer = await owner((await serve(record, { live })).port);
    peer.send({ t: "follow", stream: "task", taskId });
    expect(await peer.next()).toMatchObject({ t: "task.snapshot", taskId });

    // An answer and a steer wait as effects with no task column; the delete comes before they run.
    say(record, taskId, "secret steer");
    const answer = { text: "secret answer" };
    run(record, "request.answer", { turnId, requestId: "q1", answer });
    const deleted = run(record, "task.delete", { taskId });
    expect(deleted.receipt.status).toBe("accepted");
    const [session] = sessions;
    expect(session?.close).toHaveBeenCalled();
    const db = new DatabaseSync(path, { readOnly: true });
    onTestFinished(() => db.close());
    // Cancelled in the delete's own commit, what they carried cleared.
    const cancelled = db
      .prepare("SELECT kind, status, payload_json FROM effects WHERE last_error = ? ORDER BY kind")
      .all("The task was deleted.");
    expect(cancelled.map((row) => [row.kind, row.status, row.payload_json])).toEqual([
      ["request.respond", "cancelled", "{}"],
      ["turn.start", "cancelled", "{}"],
      ["turn.steer", "cancelled", "{}"],
    ]);
    await worker.drain();

    expect(session?.respond).not.toHaveBeenCalled();
    expect(agent.steered).toEqual([]);
    const left = db
      .prepare(
        `SELECT kind, status FROM effects WHERE payload_json LIKE '%secret%'
           OR (status IN ('pending', 'running') AND (task_id = ? OR payload_json LIKE ?))`,
      )
      .all(taskId, `%${taskId}%`);
    expect(left).toEqual([]);
    // What the agent reports late about the task writes nothing.
    const late = db
      .prepare(
        `SELECT kind FROM receipts WHERE rowid >
           (SELECT rowid FROM receipts WHERE command_id = ?)`,
      )
      .all(deleted.receipt.commandId);
    expect(late).toEqual([]);

    const kinds: string[] = [];
    while (!kinds.includes("task.deleted")) {
      const frame = await peer.next();
      kinds.push(...(frame.events as StoredEvent[]).map((event) => event.kind));
    }
    // The answer is the person's message too, in its turn, given with the answer.
    expect(kinds).toEqual([
      "message.sent",
      "request.answered",
      "message.sent",
      "message.handed",
      "turn.stopping",
      "task.deleted",
    ]);
    live.publish({ taskId, turnId, messageId: "m", text: "late" });
    peer.send({ t: "ping" });
    expect(await peer.next()).toEqual({ t: "pong" });
  });
});

describe("an answer given just before archiving with Stop (#4331)", () => {
  const ANSWER = "The blue one";
  const QUESTION = [{ type: "ask", id: "q1", kind: "question", prompt: "Which one?" }] as const;
  const DONE = [{ type: "say", pieces: ["Done"] }] as const;

  /** A record at `path` with a turn runner on `agent` and its worker, as an engine starts them. */
  function engine(path: string, agent: AgentAdapter) {
    const record = testRecord(path, { newId: () => `id-${++commands}` });
    const clock = manualClock();
    clock.advance(10_000);
    const runner = createTurnRunner({
      record,
      agents: new Map([["scripted", agent]]),
      resolveBot: async () => ({ folder: "/bots/ada", agent: "scripted", instructions: "" }),
      live: new Live(),
      clock,
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
    return { record, worker };
  }

  /** The task's first message sent, and the turn that asked, once it asks. */
  async function asking(record: EngineRecord, taskId: string): Promise<string> {
    const asked = new Promise<string>((resolve) => {
      const stop = record.subscribe((event: StoredEvent) => {
        if (event.kind !== "request.changed" || event.taskId !== taskId) return;
        stop();
        resolve(String(event.payload.turnId));
      });
    });
    say(record, taskId, "Do it");
    return asked;
  }

  /**
   * After the archive, the engine restarting first when `restarts`: the answer stays in the chat
   * with its question, which isn't open, and after a restore the next message's turn alone gives it.
   */
  async function keptAndGivenOnce(
    at: { path: string; taskId: string; turnId: string },
    running: ReturnType<typeof engine>,
    before: ScriptedAgent,
    restarts: boolean,
  ) {
    const { path, taskId, turnId } = at;
    let e = running;
    let after = before;
    if (restarts) {
      e.record.close();
      after = new ScriptedAgent({ turns: [DONE, DONE] });
      e = engine(path, after);
    }
    await e.worker.drain();
    const kept = () => {
      const shown = e.record.snapshot(taskId);
      expect(shown.requests).toMatchObject([
        { id: "q1", status: "answered", answer: { text: ANSWER } },
      ]);
      expect(shown.messages.filter((message) => message.answers !== undefined)).toMatchObject([
        { role: "person", answers: { turnId, requestId: "q1" } },
      ]);
    };
    kept();
    run(e.record, "task.restore", { taskId });
    say(e.record, taskId, "Next");
    await e.worker.drain();
    say(e.record, taskId, "Again");
    await e.worker.drain();
    kept();
    const given = [...new Set([before, after])]
      .flatMap((agent) => agent.started)
      .filter((input) =>
        [input.text, input.context, input.history].some((part) => part?.includes(ANSWER)),
      );
    expect(given.map((input) => input.text)).toEqual(["Next"]);
    expect(given[0]?.context).toContain('Answer to "Which one?": The blue one');
  }

  it.each([
    ["", false],
    [", the engine restarting in between", true],
  ])(
    "#4331: an answer about to start a run of its own stays, and the next message after a restore gives it once%s",
    async (_, restarts) => {
      const path = recordPath();
      const agent = new ScriptedAgent({ turns: [QUESTION, DONE, DONE] });
      const e = engine(path, agent);
      const taskId = newTask(e.record);
      const turnId = await asking(e.record, taskId);
      // The bot stopped waiting: the answer starts a run of its own, which the archive stops.
      run(e.record, "turn.stop", { turnId });
      await e.worker.drain();
      run(e.record, "request.answer", { turnId, requestId: "q1", answer: { text: ANSWER } });
      run(e.record, "task.archive", { taskId, stop: true });
      await keptAndGivenOnce({ path, taskId, turnId }, e, agent, restarts);
    },
  );

  it.each([
    ["", false],
    [", the engine restarting in between", true],
  ])(
    "#4331: an answer the stopped run never took stays, and the next message after a restore gives it once%s",
    async (_, restarts) => {
      const path = recordPath();
      const agent = new ScriptedAgent({ turns: [QUESTION, DONE, DONE] });
      // The program stopped waiting before the answer reached it.
      const deaf: AgentAdapter = {
        kind: agent.kind,
        capabilities: () => agent.capabilities(),
        async openSession(input) {
          const session = await agent.openSession(input);
          vi.spyOn(session, "respond").mockRejectedValue(new Error("Not waiting."));
          return session;
        },
      };
      const e = engine(path, deaf);
      const taskId = newTask(e.record);
      const turnId = await asking(e.record, taskId);
      run(e.record, "request.answer", { turnId, requestId: "q1", answer: { text: ANSWER } });
      run(e.record, "task.archive", { taskId, stop: true });
      await keptAndGivenOnce({ path, taskId, turnId }, e, agent, restarts);
    },
  );
});

describe("a long task", () => {
  it("#5079: takes a person's message and a reply's first piece without reading its earlier messages", () => {
    const path = recordPath();
    const record = testRecord(path);
    // Named by the person, so the message asks for no name.
    const taskId = newTask(record, 1000, "bot-1", "Stats page");
    const turnId = String(say(record, taskId, "Message 1").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: false });
    const db = new DatabaseSync(path);
    try {
      const insert = db.prepare(
        `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
         VALUES (?, ?, 'bot', 'Earlier', 'whole', 2000, ?)`,
      );
      for (let n = 2; n <= 50; n++) insert.run(`earlier-${n}`, taskId, n);
    } finally {
      db.close();
    }
    /** What `kind` decides on the record now, and how often it read the task's messages. */
    const decided = (kind: string, payload: Record<string, unknown>) =>
      record.view((state) => {
        let reads = 0;
        const decision = DECIDERS[kind]!(
          {
            ...state,
            messages(id) {
              reads += 1;
              return state.messages(id);
            },
          },
          { id: `decide-${++commands}`, kind, payload, at: 3000 },
          () => `made-${++commands}`,
        );
        const events = "events" in decision ? decision.events : [];
        return { reads, ordinals: events.map((event) => event.payload.ordinal) };
      });
    expect(decided("message.send", { taskId, text: "Message 51" })).toMatchObject({
      reads: 0,
      ordinals: expect.arrayContaining([51]),
    });
    expect(decided("turn.message", { turnId, messageId: "reply", text: "On it" })).toEqual({
      reads: 0,
      ordinals: [51],
    });
  });

  it("is followed a page at a time, whatever limit is asked", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    for (let n = 1; n <= FOLLOW_PAGE + 5; n++) say(record, taskId, `Message ${n}`);
    const peer = await owner((await serve(record)).port);
    for (const limit of [undefined, 10_000]) {
      peer.send({ t: "follow", stream: "task", taskId, ...(limit ? { limit } : {}) });
      const snapshot = await peer.next();
      expect(snapshot).toMatchObject({ t: "task.snapshot", earlier: true });
      const messages = snapshot.messages as { text: string }[];
      expect(messages).toHaveLength(FOLLOW_PAGE);
      expect(messages.at(-1)?.text).toBe(`Message ${FOLLOW_PAGE + 5}`);
    }
  });

  it("always carries the turns at work, open requests and their items, whatever the page", async () => {
    const record = testRecord();
    const request = (turnId: string, requestId: string, kind: string) =>
      run(record, "turn.request", {
        turnId,
        requestId,
        kind,
        prompt: "Go on?",
        options: [{ id: "yes", label: "Yes" }],
        status: "open",
      });
    // An approval of a running turn, and two messages queued behind it.
    const working = newTask(record);
    const turnId = String(say(record, working, "Do it").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId, canSteer: false });
    run(record, "turn.item", {
      turnId,
      itemId: "w1",
      kind: "command",
      status: "running",
      title: "ls",
    });
    request(turnId, "a1", "approval");
    say(record, working, "Then this");
    say(record, working, "And this");
    // A question left open by a turn that ended, then a later turn that finished.
    const asking = newTask(record);
    const earlier = String(say(record, asking, "Ask me").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId: earlier, canSteer: false });
    request(earlier, "q1", "question");
    run(record, "turn.end", { turnId: earlier, status: "finished" });
    const later = String(say(record, asking, "Next").events[0]?.payload.startsTurn);
    run(record, "turn.begin", { turnId: later, canSteer: false });
    run(record, "turn.message", { turnId: later, messageId: "r1", text: "Done", whole: true });
    run(record, "turn.end", { turnId: later, status: "finished" });

    const peer = await owner((await serve(record)).port);
    peer.send({ t: "follow", stream: "task", taskId: working, limit: 1 });
    const shown = await peer.next();
    expect(shown).toMatchObject({ task: { status: "waiting", waitingFor: "approval" } });
    expect((shown.messages as { text: string }[]).map((message) => message.text)).toEqual([
      "And this",
    ]);
    expect((shown.turns as { status: string }[]).map((turn) => turn.status)).toEqual([
      "running",
      "queued",
      "queued",
    ]);
    expect(shown.requests).toMatchObject([{ id: "a1", status: "open" }]);
    expect(shown.items).toMatchObject([{ id: "w1", turnId }]);

    peer.send({ t: "follow", stream: "task", taskId: asking, limit: 1 });
    const question = await peer.next();
    expect(question).toMatchObject({ task: { status: "waiting", waitingFor: "question" } });
    expect((question.messages as { text: string }[]).map((message) => message.text)).toEqual([
      "Done",
    ]);
    expect((question.turns as { id: string }[]).map((turn) => turn.id)).toEqual([earlier, later]);
    expect(question.requests).toMatchObject([{ id: "q1", turnId: earlier, status: "open" }]);
  });
});

describe("text cut short", () => {
  const graphemes = (text: string) =>
    Array.from(
      new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
      (part) => part.segment,
    );

  it("cuts a title between whole characters, and in a long word rather than before it", () => {
    const family = "👩‍👩‍👧";
    const joined = titleFrom(`Hi${family} `.repeat(TITLE_MAX_CHARS));
    expect(new Set(graphemes(joined))).toEqual(new Set(["H", "i", family, " ", "…"]));
    const accented = titleFrom("e\u0301".repeat(TITLE_MAX_CHARS + 5));
    expect(
      graphemes(accented)
        .slice(0, -1)
        .every((part) => part === "e\u0301"),
    ).toBe(true);
    const word = titleFrom(`Fix ${"Investigate".repeat(10)}`);
    expect(word.startsWith("Fix Investigate")).toBe(true);
    expect(graphemes(word)).toHaveLength(TITLE_MAX_CHARS);
    // A word boundary that keeps at least half is taken.
    const words = titleFrom(`${"word ".repeat(11)}Investigate`);
    expect(words).toBe(`${"word ".repeat(10).trim()} word…`);
  });

  it("#5843: a chat's preview is the last thing said, not the line that it goes on with another agent", () => {
    const record = testRecord();
    const other = newTask(record, 1000, "bot-1", "Other");
    const taskId = newTask(record, 1000, "bot-1", "Launch");
    const turnId = String(
      say(record, taskId, "The launch is on Friday").events[0]?.payload.startsTurn,
    );
    run(record, "turn.begin", { turnId, canSteer: false });
    run(record, "turn.message", { turnId, messageId: "reply", text: "Noted.", whole: true }, 2500);
    say(record, other, "Later words", 2700);
    const before = listed(record, taskId);
    expect(before?.preview).toBe("Noted.");
    run(record, "turn.line", { taskId, text: carriedOnLine("claude") }, 3000);
    // Only the words stay: the chat's time and its place in the list go by the line, as before.
    expect(listed(record, taskId)).toMatchObject({
      preview: "Noted.",
      lastMessageAt: 3000,
      unread: before?.unread,
    });
    expect(record.shell().tasks.map(({ id }) => id)).toEqual([taskId, other]);
    say(record, taskId, "And the party?", 4000);
    expect(listed(record, taskId)?.preview).toBe("And the party?");
  });

  it("#5843: a chat in which nobody said anything has an empty preview, also with a line in it", () => {
    const record = testRecord();
    const taskId = newTask(record, 1000, "bot-1", "Quiet");
    expect(listed(record, taskId)).toMatchObject({ preview: "", lastMessageAt: null });
    run(record, "turn.line", { taskId, text: carriedOnLine("claude") }, 3000);
    expect(listed(record, taskId)).toMatchObject({ preview: "", lastMessageAt: 3000 });
    expect(listed(record, taskId)).not.toHaveProperty("previewPlain");
  });

  it("#5843: a long message is cut for a preview as it is when every character of it is read", () => {
    const max = 12;
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const whole = (text: string) => {
      const chars = graphemes(text);
      return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
    };
    // The start read of a long text ends inside a character, at each place in it.
    for (let lead = 0; lead <= max + 1; lead++) {
      const text = "a".repeat(lead) + family.repeat(max);
      expect(cutAtWord(text, max)).toBe(whole(text));
      expect(cutAtWord("a".repeat(lead) + `e${"\u0301".repeat(max * 5)}`, max)).toBe(
        whole("a".repeat(lead) + `e${"\u0301".repeat(max * 5)}`),
      );
    }
  });

  it("#9463: a preview leaves out the marks of a list and a quote, and keeps a dash in the words", () => {
    const record = testRecord();
    const taskId = newTask(record, 1000, "bot-1", "Marks");
    say(
      record,
      taskId,
      "Left to do:\n\n- Milk\n  - 10 - 3 eggs\n> - Bread\n* Tea\n\n5 > 3 - easy.",
    );
    expect(listed(record, taskId)?.preview).toBe(
      "Left to do: Milk 10 - 3 eggs Bread Tea 5 > 3 - easy.",
    );
  });

  it("previews a message after collapsing its spaces", () => {
    const record = testRecord();
    const taskId = newTask(record, 1000, "bot-1", "Spaces");
    say(record, taskId, `${" ".repeat(500)}Hello\n\n   there`);
    expect(listed(record, taskId)?.preview).toBe("Hello there");
    say(record, taskId, "x ".repeat(PREVIEW_MAX_CHARS));
    expect(graphemes(listed(record, taskId)?.preview ?? "")).toHaveLength(PREVIEW_MAX_CHARS);
  });

  it("cuts a search excerpt around the match, between whole characters", () => {
    const record = testRecord();
    const taskId = newTask(record, 1000, "bot-1", "Search");
    const search = (text: string) => {
      const answer = record.readers()["messages.search"]?.({ text });
      const hits = (answer as { value: { hits: { excerpt: string }[] } }).value.hits;
      return hits.map((hit) => hit.excerpt);
    };
    say(record, taskId, `${"😀".repeat(100)}needle${"😀".repeat(100)}`);
    const [emoji] = search("NEEDLE");
    expect(emoji?.isWellFormed()).toBe(true);
    expect(emoji).toContain("needle");
    expect(graphemes(emoji ?? "").length).toBeLessThanOrEqual(EXCERPT_CHARS + 2);

    // A character whose lower case is longer does not move the match.
    say(record, taskId, `${"İ".repeat(200)} the Staging server`);
    expect(search("staging server")[0]).toContain("Staging server");

    // A match longer than the excerpt is shown from its start.
    const long = `Begin${"-".repeat(EXCERPT_CHARS)}End`;
    say(record, taskId, `Lead words here. ${long} and after`);
    expect(search(long.toUpperCase())[0]).toMatch(/^…Begin-/);
  });

  /** The newest message that says `term`, as Search answers it: its excerpt, and whether plain. */
  const found = (message: string, term: string) => {
    const record = testRecord();
    say(record, newTask(record, 1000, "bot-1", "Search"), message);
    const answer = record.readers()["messages.search"]?.({ text: term });
    const [hit] = (answer as { value: { hits: { excerpt: string; excerptPlain?: true }[] } }).value
      .hits;
    return hit;
  };

  it("#7024: Search finds a phrase across emphasis, code, links and line breaks", () => {
    const message =
      "The **final** *invoice* for [June](https://example.org/june)\n  is `due` ~~Monday~~ _or_ Tuesday.";
    expect(found(message, "FINAL invoice for June is due Monday or Tuesday")).toMatchObject({
      excerpt: "The final invoice for June is due Monday or Tuesday.",
      excerptPlain: true,
    });
    expect(found(message, "https://example.org/june")).toBeDefined();
    expect(found("请看**账单** 👩‍💻 今天", "请看账单 👩‍💻")).toBeDefined();
    expect(found("请看**账单** 👩‍💻 今天", "请看账单 👨‍💻")).toBeUndefined();
    expect(found("ΟΣ **κόσμος**", "οσ κόσμος")).toBeDefined();
  });

  it("#7941: Search finds a word that turns bold halfway through", () => {
    expect(found("The blue**berry** pie.", "blueberry pie")).toMatchObject({
      excerpt: "The blueberry pie.",
      excerptPlain: true,
    });
    expect(found("A blue**ber**ry pie.", "blueberry pie")).toBeDefined();
  });

  it("#7941: Search finds a phrase across code inside bold text", () => {
    expect(found("See **red `elm` wood** today.", "See red elm wood today")).toMatchObject({
      excerpt: "See red elm wood today.",
      excerptPlain: true,
    });
    const message = "Run **both `2*3*4` and `src/**/my_file.ts` now**.";
    expect(found(message, "both 2*3*4 and src/**/my_file.ts now")).toBeDefined();
    expect(found(message, "both 234")).toBeUndefined();
    expect(found("Use **`blue**berry**` here**.", "blueberry here")).toBeUndefined();
  });

  it("#7941: Search keeps stars and underscores in file names and paths literal", () => {
    for (const path of ["my_file.ts", "a*b*c.txt", "src/**/my_file.ts", "src/_draft_/a*.ts"]) {
      expect(found(`Open **the \`${path}\` file**.`, `the ${path} file`)).toBeDefined();
      expect(found(`Open ${path}.`, path)).toBeDefined();
    }
  });

  it("#8377: Search finds a phrase whose bold or italic part follows a slash", () => {
    const answer = found("Please answer yes/**no** today.", "answer yes/no today");
    expect(answer).toMatchObject({ excerpt: "Please answer yes/no today.", excerptPlain: true });
    expect(found("Write and/*or* here.", "and/or here")).toBeDefined();
    expect(found("今天 是/**否** 回答", "是/否 回答")).toBeDefined();
    const globs = "Look in src/**/a.ts and test/**/b.ts, or lib/*.ts and docs/*.md.";
    expect(found(globs, "src/**/a.ts and test/**/b.ts, or lib/*.ts and docs/*.md")).toBeDefined();
    expect(found(globs, "src//a.ts and test//b.ts")).toBeUndefined();
  });

  it("#8460: Search finds common entities outside code", () => {
    const text = "Tidal &amp; lunar &lt;&gt;&quot;&#39;&apos;&nbsp;now";
    expect(found(text, "Tidal & lunar <>\"'' now")?.excerpt).toBe("Tidal & lunar <>\"'' now");
    expect(found("Go `a &amp; b` **now**", "**a &amp; b** now")).toBeDefined();
    expect(found("Keep `a &amp; b` literal", "a & b")).toBeUndefined();
    for (const inner of ["~~~", "````"])
      expect(found(`~~~~\n${inner}\nA &amp; B\n~~~~`, "A & B")).toBeUndefined();
  });

  it("#8460: Search finds escaped punctuation outside code", () => {
    const shown = "Price 5 * 3 and *pear*";
    expect(found("Price 5 \\* 3 and \\*pear\\*", shown)?.excerpt).toBe(shown);
    expect(found("Write \\*pear\\* here", "Write pear here")).toBeUndefined();
    expect(found("Keep `5 \\* 3` literal", "5 * 3")).toBeUndefined();
  });

  it("#8460: Search never joins parts of a token across a mark", () => {
    for (const mark of ["&#45;", "\\-", "[-][id]"]) {
      const text = `Look qX7pZm${mark}test-token-0000-made-up-ABCDEFGHIJKL here.\n\n[id]: /go`;
      expect(found(text, "Zm-test")).toBeUndefined();
    }
    expect(found("_X7pZm&#45;_test_-token-0000-made-up-ABCDEFGHI_", "Zm-test")).toBeUndefined();
  });

  it("#8460: Search keeps the words after indentation and leaves reference labels alone", () => {
    expect(found("    code\nTry **pear** today", "Try pear today")).toBeDefined();
    expect(found("    ```js\n    ```ts\nTry **pear** today", "Try pear today")).toBeDefined();
    expect(found("Try **pear** today\n[g]: /go", "pear today [g]: /go")).toBeDefined();
    expect(found("See [green][g] today.\n\n`a\n[g]: /go\nb`", "See green today")).toBeUndefined();
  });

  it("#8460: Search reads emphasis beside a long id", () => {
    expect(found(`${"a".repeat(43)} Try _pear_ today.`, "Try pear today")).toBeDefined();
  });

  it("#8909: Search finds words by either kind of apostrophe, quote and hyphen", () => {
    const message = "Don’t forget Ada’s “blue” **check\u2011up**, 2024–2025.";
    for (const term of ["don't forget ada's", "DON’T", '"blue" check-up', "2024-2025"])
      expect(found(message, term), term).toMatchObject({
        excerpt: "Don’t forget Ada’s “blue” check\u2011up, 2024–2025.",
      });
    expect(found("Don't forget the check-up", "don’t forget the check\u2011up")?.excerpt).toBe(
      "Don't forget the check-up",
    );
    expect(found("Dont forget", "don’t")).toBeUndefined();
  });

  it("#7942: Search finds a Greek word in a message or a settled chat's name by either form of sigma", () => {
    const words = ["ΔΡΟΜΟΣ", "δρομος", "δρομοσ"];
    const record = testRecord();
    const settled = words.map((word, n) => {
      const taskId = newTask(record, (n + 1) * 1000, "bot-1", `${word} α`);
      run(record, "task.archive", { taskId }, 9000 + n);
      return taskId;
    });
    for (const term of words) {
      for (const word of words) {
        expect(found(`Ο ${word}, σήμερα`, term)?.excerpt, term).toBe(`Ο ${word}, σήμερα`);
        expect(found(`Ο **${word}** σήμερα`, `${term} σήμερα`), term).toBeDefined();
      }
      expect(record.readers()["tasks.archived"]!({ text: term }), term).toMatchObject({
        value: { tasks: [...settled].reverse().map((id) => ({ id })) },
      });
    }
    expect(found("ΔΡΟΜΟΣ", "δρομοξ")).toBeUndefined();
  });

  it("#7024: Search accepts formatted phrases and keeps literal marks and file names searchable", () => {
    const long = `${"Earlier. ".repeat(30)}The final invoice is due.`;
    expect(found(long, "**final**  invoice")?.excerpt).toContain("final invoice");
    const message = "Open **these** files: my_file and *.ts";
    for (const term of ["**", "my_file", "*.ts"]) {
      expect(found(message, term)).toBeDefined();
      expect(found("Open these files: myfile and notes.ts", term)).toBeUndefined();
    }
  });

  it("#7024: Search keeps inline code literal", () => {
    expect(found("Use `2*3*4` today", "234")).toBeUndefined();
    expect(found("Use `2*3*4` today", "Use 2*3*4 today")).toBeDefined();
  });

  it("#7024: Search keeps fenced code literal", () => {
    for (const fence of ["```", "~~~"]) {
      const message = `First **line** here.\n\n${fence}js\n2*3*4\n${fence}\n\n**Last** line.`;
      expect(found(message, "234")).toBeUndefined();
      expect(found(message, "2*3*4")).toBeDefined();
      expect(found(message, "last line")).toBeDefined();
    }
  });

  it("#7024: Search never removes punctuation from an attachment name", () => {
    const path = recordPath();
    const record = testRecord(path);
    say(record, newTask(record), "See this.");
    const db = new DatabaseSync(path);
    try {
      db.prepare("UPDATE messages SET files_json = ?").run(
        JSON.stringify([{ name: "_draft_.pdf" }]),
      );
    } finally {
      db.close();
    }
    const search = record.readers()["messages.search"]!;
    expect(search({ text: "draft.pdf" })).toMatchObject({ value: { hits: [] } });
    expect(search({ text: "_draft_.pdf" })).toMatchObject({
      value: { hits: [{ excerpt: "See this. _draft_.pdf" }] },
    });
  });

  it("#7024: Search crosses one line break but never joins paragraphs", () => {
    expect(found("final\n \t\ninvoice", "final invoice")).toBeUndefined();
    expect(found("final\r\ninvoice", "final invoice")).toBeDefined();
  });

  it("#7024: a late phrase in a long message appears in its excerpt", () => {
    const message = "Earlier words. ".repeat(2500) + "The **final** invoice is due.";
    expect(found(message, "final invoice")?.excerpt).toContain("invoice is due");
  });

  it("#7024: over 64 KiB only the original search runs", () => {
    const message = "x".repeat(64 * 1024) + "The **final** invoice is due.";
    expect(found(message, "final invoice")).toBeUndefined();
    expect(found(message, "**final** invoice")?.excerpt).toContain("invoice is due");
  });

  it("#7024: a search with no plain words only finds literal marks", () => {
    for (const term of ["[]()", "**"]) {
      expect(found("See the invoice", term)).toBeUndefined();
      expect(found(`See ${term} here`, term)).toBeDefined();
    }
  });

  it("#3972: a search excerpt keeps code as it is written, and drops its fences and language", () => {
    const fence = "```";
    expect(
      found(
        `Run this:\n\n${fence}${fence}py\nname = "__init__"\nmark = "${fence}"\n${fence}${fence}\n\nThen rest.`,
        "init",
      ),
    ).toMatchObject({
      excerpt: `Run this: name = "__init__" mark = "${fence}" Then rest.`,
      excerptPlain: true,
    });
    expect(found("~~~linenums\ndef __init__(*args): pass\n~~~", "args")?.excerpt).toBe(
      "def __init__(*args): pass",
    );
    expect(found("- `__init__`\n- `*args`\n", "init")?.excerpt).toBe("__init__ *args");
  });

  it("#3972: a search excerpt has no heading, emphasis, link address or table marks", () => {
    const message =
      "## The *garden* plan\n\n> **Water** the [ferns](https://example.com/ferns) and ~~moss~~.[^1]\n\n" +
      "| Bed | Turn |\n| --- | :---: |\n| North | Mon\\|Tue |\n\n1. Rake\n2. Sow\n\n[^1]: Twice.\n";
    expect(found(message, "garden")).toMatchObject({
      excerpt: "The garden plan Water the ferns and moss. Bed Turn North Mon|Tue Rake Sow Twice.",
      excerptPlain: true,
    });
    // Marks that are the message's own words stay.
    expect(found("Is 2 * 3 * 4 in snake_case_name?", "snake")?.excerpt).toBe(
      "Is 2 * 3 * 4 in snake_case_name?",
    );
  });

  it("#6971: a search excerpt of a bot's reply keeps the tags its chat shows as text", () => {
    const words = (reply: string) => drawnWords(reply)?.replace(/\s+/g, " ").trim();
    expect(words('Put <Button kind="x"> beside **Save**<br>now')).toBe(
      'Put <Button kind="x"> beside Save now',
    );
    expect(words("Press <kbd>Enter</kbd> or name a <kbd> there")).toBe(
      "Press Enter or name a <kbd> there",
    );
    expect(words("One\n\n<!-- later -->\n\nTwo")).toBe("One Two");
    expect(words("One\n\n  <!-- later -->\n\nTwo")).toBe("One Two");

    const record = testRecord();
    const taskId = newTask(record, 1000, "bot-1", "Search");
    const { events } = say(record, taskId, "Which one?");
    const turnId = events[0]?.payload.startsTurn;
    const step = (kind: string, payload: object) =>
      record.commit({ id: kind, kind, payload: { turnId, ...payload }, at: 2000 });
    step("turn.begin", {});
    step("turn.message", { messageId: "answer", text: "The <Heron> one", whole: true });
    expect(record.readers()["messages.search"]?.({ text: "heron" })).toMatchObject({
      value: { hits: [{ role: "bot", excerpt: "The <Heron> one", excerptPlain: true }] },
    });
  });

  it("#5887: a search excerpt keeps the tags a person typed, as their message shows them", () => {
    expect(found('Put <Button kind="x"> beside **Save**<br>now', "beside")).toMatchObject({
      excerpt: 'Put <Button kind="x"> beside Save<br>now',
      excerptPlain: true,
    });
    expect(found("Look for the heron\n\n<!-- by the pond -->", "heron")?.excerpt).toBe(
      "Look for the heron <!-- by the pond -->",
    );
    expect(found("<div>\n  <p>heron</p>\n</div>", "heron")?.excerpt).toBe(
      "<div> <p>heron</p> </div>",
    );
    // A bot's own line break and pair of tags do what they say (#6971).
    expect(drawnWords("One<br>two <Button>")?.replace(/\s+/g, " ").trim()).toBe("One two <Button>");
    expect(drawnWords("One<br>two <Button>", true)?.trim()).toBe("One<br>two <Button>");
  });

  it("#3972: a search excerpt cut inside a long code block is still read as code", () => {
    const lines = Array.from({ length: 60 }, (_, n) => `step_${n} = __run__(*args_${n})`);
    const hit = found(`Here:\n\n~~~python\n${lines.join("\n")}\n~~~\n`, "args_40");
    expect(hit?.excerpt).toContain("step_40 = __run__(*args_40)");
    expect(hit?.excerptPlain).toBe(true);
  });

  it("#3972: words found only in a link's address still answer, from the message's start", () => {
    expect(found("See [the notes](https://example.com/heron) today", "heron")?.excerpt).toBe(
      "See the notes today",
    );
  });

  /** Each hit's excerpt for "heron" in one read, newest first. */
  const herons = (messages: readonly string[]) => {
    const record = testRecord();
    const taskId = newTask(record, 1000, "bot-1", "Search");
    messages.forEach((message, n) => say(record, taskId, message, 1100 + n));
    const answer = record.readers()["messages.search"]?.({ text: "heron" });
    return (answer as { value: { hits: { excerpt: string; excerptPlain?: true }[] } }).value.hits;
  };

  it("#3972: a search never reads the Markdown of a message over 32 KiB, and cuts it as it is written", () => {
    const hits = herons(["The **older** heron", `The **long** heron ${"x".repeat(40 * 1024)}`]);
    expect(hits[0]?.excerpt).toMatch(/^The \*\*long\*\* heron/);
    expect(hits[0]).not.toHaveProperty("excerptPlain");
    expect(hits[1]).toMatchObject({ excerpt: "The older heron", excerptPlain: true });
  });

  it("#3972: a search answers soon when a long message is all marks that never close", () => {
    const marks = "a**b ".repeat((128 * 1024) / 5);
    const from = performance.now();
    const [hit] = herons([`The heron ${marks}`]);
    // Wide enough for a slow machine; read as Markdown, it takes more than twice this.
    expect(performance.now() - from).toBeLessThan(5000);
    expect(hit?.excerpt).toMatch(/^The heron a\*\*b/);
  });

  it("#3972: one read of a search parses a bounded length of Markdown in all, newest first", () => {
    const start = "The **long** heron ";
    const long = start + "x".repeat(EXCERPT_MESSAGE_CHARS - start.length);
    const most = EXCERPT_READ_CHARS / EXCERPT_MESSAGE_CHARS;
    const hits = herons(Array.from({ length: most + 1 }, () => long));
    expect(hits.map((hit) => hit.excerptPlain === true)).toEqual([
      ...Array.from({ length: most }, () => true),
      false,
    ]);
  });

  it("#3972: a long token's underscores are never read as emphasis in a search excerpt", () => {
    // Made up, a device token's length: 43 characters. A device hides its own only as written.
    const token = "_X7pZm-_test_-token-0000-made-up-ABCDEFGHI_";
    expect(token).toHaveLength(43);
    expect(found(`The token is ${token} for now`, "token is")?.excerpt).toBe(
      `The token is ${token} for now`,
    );
    // Whole in code, it is still read as emphasis where it is said plainly.
    const twice = `The token is ${token}, or \`${token}\`.`;
    expect(found(twice, "token is")?.excerpt).toBe(twice);
    expect(found(twice, "token is")).not.toHaveProperty("excerptPlain");
  });
});

describe("reads", () => {
  it("searches every bot's messages, archived tasks too, case-insensitive, a page at a time", async () => {
    const path = recordPath();
    const record = testRecord(path);
    addBot(path, "bot-2");
    const archived = newTask(record, 1000, "bot-1", "Old");
    const turnId = say(record, archived, "Deploy the STAGING server tonight", 1100).events[0]
      ?.payload.startsTurn;
    run(record, "turn.begin", { turnId, canSteer: false });
    run(record, "turn.end", { turnId, status: "finished" });
    run(record, "task.archive", { taskId: archived });
    const other = newTask(record, 1200, "bot-2", "Other");
    say(record, other, "staging is down", 1300);
    say(record, other, "Nothing to see", 1400);
    const peer = await owner((await serve(record)).port);

    const all = await ask(peer, "messages.search", { text: "Staging" });
    const hits = (all.value as { hits: { taskId: string; excerpt: string }[] }).hits;
    expect(hits.map((hit) => [hit.taskId, hit.excerpt])).toEqual([
      [other, "staging is down"],
      [archived, "Deploy the STAGING server tonight"],
    ]);
    const first = await ask(peer, "messages.search", { text: "staging", limit: 1 });
    const { next } = first.value as { next: unknown };
    expect(first.value).toMatchObject({ hits: [{ taskId: other }], next: { at: 1300 } });
    // A message that arrives between two pages neither repeats nor moves a row.
    say(record, other, "staging again", 1500);
    const second = await ask(peer, "messages.search", { text: "staging", limit: 1, after: next });
    expect(second.value).toMatchObject({ hits: [{ taskId: archived, title: "Old" }], next: null });
    const oneBot = await ask(peer, "messages.search", { text: "staging", botId: "bot-1" });
    expect(oneBot.value).toMatchObject({ hits: [{ taskId: archived }], next: null });

    const listedArchived = await ask(peer, "tasks.archived", { botId: "bot-1" });
    expect(listedArchived.value).toMatchObject({ tasks: [{ id: archived }], next: null });
    expect(await ask(peer, "tasks.nothing", {})).toMatchObject({
      ok: false,
      reason: "unknown read",
    });
  });

  it("#4355: search names the bot that sent a message to another bot, and the bot whose brief started its task", () => {
    const path = recordPath();
    const record = testRecord(path);
    addBot(path, "bot-2");
    const parent = newTask(record, 1000, "bot-1", "Plans");
    say(record, parent, "Count the ferns myself", 1100);
    const toOther = taskIdOf(
      run(
        record,
        "task.start",
        { botId: "bot-2", text: "Water the ferns", startedBy: { botId: "bot-1", taskId: parent } },
        1200,
      ),
    );
    const own = taskIdOf(
      run(
        record,
        "task.start",
        { botId: "bot-1", text: "Prune the ferns", startedBy: { botId: "bot-1", taskId: parent } },
        1300,
      ),
    );
    // The person's own word in the task a bot started is still theirs.
    say(record, own, "And feed the ferns", 1400);
    const answer = record.readers()["messages.search"]?.({ text: "ferns" });
    const hits = (answer as { value: { hits: Record<string, unknown>[] } }).value.hits;
    expect(
      hits.map(({ taskId, botId, role, fromBot, excerpt }) => ({
        taskId,
        botId,
        role,
        fromBot,
        excerpt,
      })),
    ).toEqual([
      {
        taskId: own,
        botId: "bot-1",
        role: "person",
        fromBot: undefined,
        excerpt: "And feed the ferns",
      },
      // A brief: its own bot's words, as an app from before names a bot's reply.
      { taskId: own, botId: "bot-1", role: "bot", fromBot: undefined, excerpt: "Prune the ferns" },
      // Under the task it is in, so it opens there; named by the bot that sent it.
      {
        taskId: toOther,
        botId: "bot-2",
        role: "person",
        fromBot: "bot-1",
        excerpt: "Water the ferns",
      },
      {
        taskId: parent,
        botId: "bot-1",
        role: "person",
        fromBot: undefined,
        excerpt: "Count the ferns myself",
      },
    ]);
  });

  it("#4355: with the brief of a task a bot started removed, the person's message there is still theirs in search", () => {
    const record = testRecord();
    const parent = newTask(record, 1000, "bot-1", "Plans");
    const startedBy = { botId: "bot-1", taskId: parent };
    const started = run(record, "task.start", { botId: "bot-1", text: "Prune", startedBy }, 1100);
    const own = taskIdOf(started);
    const search = (text: string) =>
      (
        record.readers()["messages.search"]!({ text }) as {
          value: { hits: { messageId: string; role: string }[] };
        }
      ).value.hits;
    const [brief] = search("Prune");
    expect(brief!.role).toBe("bot");
    expect(run(record, "queued.cancel", { messageId: brief!.messageId }, 1200)).toMatchObject({
      receipt: { status: "accepted" },
    });
    expect(search("Prune")).toEqual([]);
    say(record, own, "I feed the ferns myself", 1300);
    expect(search("ferns")).toMatchObject([{ role: "person" }]);
  });

  it("#7345: checking unsent messages distinguishes deleted chats from settled and open ones", () => {
    const record = testRecord();
    const open = newTask(record);
    const settled = newTask(record);
    const gone = newTask(record);
    run(record, "task.archive", { taskId: settled });
    run(record, "task.delete", { taskId: gone });
    const check = (taskIds: unknown) => record.readers()["tasks.missing"]!({ taskIds });
    expect(check([open, settled, gone])).toEqual({ value: { missing: [gone] } });
    expect(check([gone, null])).toEqual({ refused: "Bad read." });
    expect(check(Array(101).fill(gone))).toEqual({ refused: "Bad read." });
  });

  it("pages archived tasks by a cursor, so a restore between pages skips none", () => {
    const record = testRecord();
    const read = (payload: Record<string, unknown>) => {
      const answer = record.readers()["tasks.archived"]?.({ botId: "bot-1", ...payload });
      return (answer as { value: { tasks: { id: string }[]; next: unknown } }).value;
    };
    const [a, b, c] = [1, 2, 3].map((n) => {
      const taskId = newTask(record, n * 1000, "bot-1", `Task ${n}`);
      run(record, "task.archive", { taskId }, n * 1000 + 500);
      return taskId;
    });
    const first = read({ limit: 2 });
    expect(first.tasks.map((task) => task.id)).toEqual([c, b]);
    run(record, "task.restore", { taskId: c });
    const second = read({ limit: 2, after: first.next });
    expect(second).toMatchObject({ tasks: [{ id: a }], next: null });
    expect(record.readers()["tasks.archived"]?.({ botId: "bot-1", after: 3 })).toEqual({
      refused: "Bad read.",
    });
  });

  it("#5364: archived tasks are found by a part of their name, of any bot, and a found message says when its task is archived", () => {
    const record = testRecord();
    const read = (kind: string, payload: Record<string, unknown>) =>
      record.readers()[kind]!(payload) as { value: Record<string, Record<string, unknown>[]> };
    const [garden, listed, trip] = ["Garden plán", "Garden beds", "Trip"].map((title, n) => {
      const taskId = newTask(record, (n + 1) * 1000, "bot-1", title);
      const [sent] = say(record, taskId, "Water the ferns", (n + 1) * 1000 + 1).events;
      const turnId = sent!.payload.startsTurn as string;
      run(record, "turn.begin", { turnId, canSteer: false });
      run(record, "turn.end", { turnId, status: "finished" });
      return taskId;
    });
    for (const taskId of [garden, trip]) run(record, "task.archive", { taskId }, 9000);
    const named = (payload: Record<string, unknown>) =>
      read("tasks.archived", payload).value.tasks!.map(({ id }) => id);
    for (const text of ["gARDEN PLÁ", "garden pla"])
      expect(named({ text }), text).toEqual([garden]);
    expect(named({ text: "Garden", botId: "bot-1" })).toEqual([garden]);
    expect(named({ text: "Garden", botId: "bot-2" })).toEqual([]);
    expect(named({ text: "%" })).toEqual([]);
    expect(read("tasks.archived", {})).toEqual({ refused: "Bad read." });
    expect(
      read("messages.search", { text: "ferns" }).value.hits!.map(({ taskId, archived }) => [
        taskId,
        archived,
      ]),
    ).toEqual([
      [trip, true],
      [listed, undefined],
      [garden, true],
    ]);
  });

  it("#8091: a lone combining accent finds no unrelated settled titles or further pages", () => {
    const record = testRecord();
    const garden = newTask(record, 1000, "bot-1", "Garden plán");
    const trip = newTask(record, 2000, "bot-1", "Trip");
    run(record, "task.archive", { taskId: garden }, 3000);
    run(record, "task.archive", { taskId: trip }, 4000);
    const read = (text?: string) =>
      record.readers()["tasks.archived"]!({ botId: "bot-1", limit: 1, ...(text && { text }) });
    expect(read()).toMatchObject({ value: { tasks: [{ id: trip }], next: { id: trip } } });
    expect(read("plan")).toMatchObject({ value: { tasks: [{ id: garden }], next: null } });
    expect(read("\u0301")).toEqual({ value: { tasks: [], next: null } });
  });

  it("scans a bounded number of messages a search, and says when it stopped early", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = newTask(record);
    say(record, taskId, "The rare word", 1000);
    const db = new DatabaseSync(path);
    try {
      const insert = db.prepare(
        `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
         VALUES (?, ?, 'bot', 'Nothing here', 'whole', ?, ?)`,
      );
      for (let n = 1; n <= SEARCH_SCAN_ROWS; n++)
        insert.run(`filler-${n}`, taskId, 2000 + n, n + 1);
    } finally {
      db.close();
    }
    const search = (payload: Record<string, unknown>) => {
      const answer = record.readers()["messages.search"]?.({ text: "RARE", ...payload });
      return (answer as { value: { hits: { excerpt: string }[]; next: unknown } }).value;
    };
    const stopped = search({});
    expect(stopped).toMatchObject({ hits: [], stoppedEarly: true });
    expect(stopped.next).not.toBeNull();
    const rest = search({ after: stopped.next });
    expect(rest).toMatchObject({ hits: [{ excerpt: "The rare word" }], next: null });
    expect(rest).toMatchObject({ stoppedEarly: false });
  });

  it.each(["reply", "steps"])(
    "#5913: a heavy %s leaves whole older runs for the next page",
    async (what) => {
      const record = testRecord();
      const taskId = newTask(record);
      const long = "ü".repeat(150 * 1024);
      for (const n of [1, 2, 3]) {
        say(record, taskId, `Check ${n}`);
        const turnId = record.snapshot(taskId).turns.at(-1)!.id;
        run(record, "turn.begin", { turnId });
        if (what === "steps")
          run(record, "turn.item", {
            turnId,
            itemId: "step",
            kind: "command",
            title: "check",
            status: "completed",
            detail: long,
          });
        run(record, "turn.message", {
          turnId,
          messageId: `reply-${n}`,
          text: what === "reply" ? long : "Done",
          whole: true,
        });
        run(record, "turn.end", { turnId, status: "finished" });
      }
      const all = record.snapshot(taskId);
      const first = record.snapshot(taskId, FOLLOW_PAGE);
      expect(first.earlier).toBe(true);
      expect(first.messages).toEqual(all.messages.slice(-2));
      expect(first.turns).toEqual(all.turns.slice(-1));
      expect(first.items).toEqual(all.items.slice(-1));
      const peer = await owner((await serve(record)).port);
      const read = await ask(peer, "task.history", { taskId, before: first.messages[0]!.id });
      expect(read.value).toMatchObject({
        earlier: false,
        messages: all.messages.slice(0, -2).map(({ id }) => ({ id })),
        items: all.items.slice(0, -1).map(({ turnId, detail }) => ({ turnId, detail })),
      });
    },
  );

  it("#5913: a short page keeps a pin, waiting messages and a working run with its question", () => {
    const record = testRecord();
    const taskId = newTask(record);
    say(record, taskId, "Waiting");
    const { messageId, startsTurn: turnId } = say(record, taskId, "Now").events[0]!.payload;
    run(record, "queued.send-now", { messageId });
    run(record, "turn.begin", { turnId, canSteer: false });
    run(record, "turn.request", {
      turnId,
      requestId: "question",
      kind: "question",
      prompt: "Which?",
      options: [],
      status: "open",
    });
    say(record, taskId, "Next");
    const after = record.sequence;
    run(record, "task.pin", { taskId, pinned: true });
    for (const itemId of ["one", "two"])
      run(record, "turn.item", {
        turnId,
        itemId,
        kind: "command",
        title: "check",
        status: "completed",
        detail: "x".repeat(600 * 1024),
      });
    expect(record.follow({ taskId, after, limit: FOLLOW_PAGE })).toMatchObject({
      mode: "snapshot",
      keepsEarlier: true,
      snapshot: {
        task: { pinned: true },
        earlier: true,
        messages: [{ text: "Next" }],
        waits: [{ text: "Waiting" }],
        requests: [{ turnId, status: "open" }],
        items: [{ id: "one" }, { id: "two" }],
      },
    });
  });

  it("#8756: the messages that wait in it are found by their turns, not by going through it", () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = newTask(record);
    say(record, taskId, "Waiting");
    say(record, taskId, "Next");
    const all = vi.spyOn(StatementSync.prototype, "all");
    onTestFinished(() => all.mockRestore());
    expect(record.snapshot(taskId, 1).waits).toMatchObject([{ text: "Waiting" }]);
    const waits = all.mock.contexts
      .map((statement) => (statement as StatementSync).sourceSQL)
      .filter((sql) => /^SELECT \* FROM messages .* status = 'queued'/s.test(sql));
    all.mockRestore();
    expect(waits).toHaveLength(1);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${waits[0]}`).all(taskId, 2);
    expect(plan.map((step) => step.detail)).toContainEqual(
      expect.stringMatching(/^SEARCH messages USING INDEX \S+ \(id=\?\)$/),
    );
  });

  it("#8756: a notification's words are found in its run's own messages, not by reading them all", () => {
    const record = testRecord();
    const taskId = newTask(record);
    let ended;
    for (const n of [1, 2, 3]) {
      const turnId = String(say(record, taskId, `Check ${n}`).events[0]?.payload.startsTurn);
      run(record, "turn.begin", { turnId, canSteer: false });
      run(record, "turn.message", {
        ...{ turnId, messageId: `reply-${n}` },
        ...{ text: `Checked ${n}`, whole: true },
      });
      const { events } = run(record, "turn.end", { turnId, status: "finished" });
      ended ??= events.find(({ kind }) => kind === "turn.ended");
    }
    const all = vi.spyOn(StatementSync.prototype, "all");
    onTestFinished(() => all.mockRestore());
    expect(record.view((state) => briefOf(ended!, state, "finished"))).toBe("Checked 1");
    const read = all.mock.results.flatMap(({ value }) => value as { id?: unknown }[]);
    expect(read.map(({ id }) => id)).toEqual(["reply-1"]);
  });

  it("follows a task with its newest messages and reads the page before", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    for (const n of [1, 2, 3, 4, 5]) say(record, taskId, `Message ${n}`);
    const peer = await owner((await serve(record)).port);
    peer.send({ t: "follow", stream: "task", taskId, limit: 2 });
    const snapshot = await peer.next();
    const texts = (frame: { messages?: unknown }) =>
      (frame.messages as { text: string }[]).map((message) => message.text);
    expect(snapshot).toMatchObject({ t: "task.snapshot", earlier: true });
    expect(texts(snapshot)).toEqual(["Message 4", "Message 5"]);
    // Every turn is still queued, so each is in it, whatever page its message is on.
    expect(snapshot.turns).toHaveLength(5);

    const oldest = (snapshot.messages as { id: string }[])[0]?.id;
    const before = await ask(peer, "task.history", { taskId, before: oldest, limit: 2 });
    const page = before.value as { messages: { id: string; text: string }[]; earlier: boolean };
    expect(page.messages.map((message) => message.text)).toEqual(["Message 2", "Message 3"]);
    expect(page.earlier).toBe(true);
    const last = await ask(peer, "task.history", { taskId, before: page.messages[0]?.id });
    expect(last.value).toMatchObject({ messages: [{ text: "Message 1" }], earlier: false });
  });

  it("#5979: reads the page below a message by its place, also once that message is gone", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    for (const n of [1, 2, 3, 4, 5]) say(record, taskId, `Message ${n}`);
    const peer = await owner((await serve(record)).port);
    type Below = {
      messages: { id: string; text: string; ordinal: number }[];
      turns: { messageId: string }[];
      earlier: boolean;
      later: boolean;
      through: number;
    };
    const read = async (below: number, limit?: number) =>
      (await ask(peer, "task.history", { taskId, below, ...(limit && { limit }) })).value as Below;
    const texts = ({ messages }: Below) => messages.map(({ text }) => text);
    const { messages } = record.snapshot(taskId);
    const [first, second] = messages.map(({ ordinal }) => ordinal) as [number, number];

    const page = await read(first, 2);
    expect(texts(page)).toEqual(["Message 2", "Message 3"]);
    expect(page).toMatchObject({ earlier: true, later: true, through: messages[2]!.ordinal });
    // Each run comes with the message that started it, and no other.
    expect(page.turns.map(({ messageId }) => messageId)).toEqual(page.messages.map(({ id }) => id));
    const last = await read(page.through);
    expect(texts(last)).toEqual(["Message 4", "Message 5"]);
    expect(last).toMatchObject({ later: false, through: messages[4]!.ordinal });
    expect(await read(last.through)).toMatchObject({
      ...{ messages: [], calls: [], later: false, through: last.through },
    });
    expect(texts(await read(first - 1, 1))).toEqual(["Message 1"]);
    expect(await read(first - 1, 1)).toMatchObject({ earlier: false });

    const { id } = messages[1]!;
    expect(run(record, "queued.cancel", { messageId: id }).receipt.status).toBe("accepted");
    expect(texts(await read(second, 1))).toEqual(["Message 3"]);

    for (const wrong of [{ below: "1" }, { below: 1.5 }, { below: first, before: messages[2]!.id }])
      expect(await ask(peer, "task.history", { taskId, ...wrong })).toMatchObject({
        ...{ ok: false, reason: "Bad read." },
      });
  });

  it("#5979: a page below that is too large says how far it went", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    for (const n of [1, 2]) say(record, taskId, `Message ${n}`);
    const does = (kind: string, payload: Record<string, unknown>) =>
      expect(run(record, kind, payload).receipt.status).toBe("accepted");
    const turnId = record.snapshot(taskId).turns[0]!.id;
    does("turn.begin", { turnId });
    for (let i = 0; i < 5; i += 1) {
      const step = { turnId, itemId: `step-${i}`, kind: "command", title: "ls" };
      does("turn.item", { ...step, status: "completed", detail: "y".repeat(1024 * 1024) });
    }
    const peer = await owner((await serve(record)).port);
    const { id, ordinal } = record.snapshot(taskId).messages[0]!;
    const from = { taskId, below: ordinal - 1, limit: 1 };
    expect(await ask(peer, "task.history", from)).toMatchObject({
      ...{ ok: false, reason: "too large", oldest: id, through: ordinal },
    });
    expect((await ask(peer, "task.history", { ...from, steps: false })).value).toMatchObject({
      ...{ messages: [{ id }], items: [], turns: [{ stepsLeftOut: true }], through: ordinal },
    });
  });

  it.each(["x", "\n"])(
    "#5913: a history read of 100 gives a smaller page only when the answer is too large (%j)",
    async (letter) => {
      const path = recordPath();
      const record = testRecord(path);
      const taskId = newTask(record);
      for (let n = 0; n < 5; n++) say(record, taskId, "Message");
      const ids = record.snapshot(taskId).messages.map(({ id }) => id);
      const db = new DatabaseSync(path);
      onTestFinished(() => db.close());
      db.prepare("UPDATE messages SET text = ?").run(
        letter.repeat(letter === "x" ? 1100 * 1024 : 600 * 1024),
      );
      const peer = await owner((await serve(record)).port);
      const read = (limit: number) => ask(peer, "task.history", { taskId, before: ids[4], limit });
      const partial = await read(100);
      expect(partial).toMatchObject({ ok: true, value: { earlier: true } });
      const messages = (partial.value as { messages: { id: string }[] }).messages;
      expect(messages.length).toBeGreaterThan(0);
      expect(messages.map(({ id }) => id)).toEqual(ids.slice(4 - messages.length, 4));
      expect((await read(2)).value).toMatchObject({ messages: [{ id: ids[2] }, { id: ids[3] }] });
      db.prepare("UPDATE messages SET text = ?").run("x".repeat(200 * 1024));
      expect((await read(150)).value).toMatchObject({
        earlier: false,
        messages: ids.slice(0, 4).map((id) => ({ id })),
      });
    },
  );

  it("#5905: a page too large names the message to read on from, and leaves its runs' steps out when asked", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    const does = (kind: string, payload: Record<string, unknown>) =>
      expect(run(record, kind, payload).receipt.status).toBe("accepted");
    for (const n of [1, 2, 3]) {
      say(record, taskId, `Message ${n}`);
      const turnId = record.snapshot(taskId).turns.at(-1)!.id;
      does("turn.begin", { turnId });
      const step = { turnId, kind: "command", title: "ls", status: "completed" };
      for (let i = 0; n === 2 && i < 5; i += 1)
        does("turn.item", { ...step, itemId: `step-${i}`, detail: "y".repeat(1024 * 1024) });
      does("turn.message", { turnId, messageId: `reply-${n}`, text: `Reply ${n}`, whole: true });
      does("turn.end", { turnId, status: "finished" });
    }
    const peer = await owner((await serve(record)).port);
    const ids = record.snapshot(taskId).messages.map((message) => message.id);
    const from = { taskId, before: ids[4] };

    const refused = await ask(peer, "task.history", { ...from, limit: 3 });
    expect(refused).toMatchObject({ ok: false, reason: "too large", oldest: ids[3] });

    type Read = { messages: { id: string }[]; turns: Record<string, unknown>[]; items: unknown[] };
    const bare = await ask(peer, "task.history", { ...from, limit: 3, steps: false });
    const page = bare.value as Read;
    expect(page.messages.map(({ id }) => id)).toEqual(ids.slice(1, 4));
    expect(page.items).toEqual([]);
    // Only the run that took steps says that they are left out.
    expect(page.turns.map((turn) => turn.stepsLeftOut)).toEqual([undefined, true]);

    // An app that doesn't ask is sent every step, and no such word.
    const small = await ask(peer, "task.history", { taskId, before: ids[2] });
    for (const turn of (small.value as Read).turns) expect(turn).not.toHaveProperty("stepsLeftOut");
    const bad = await ask(peer, "task.history", { ...from, steps: "no" });
    expect(bad).toMatchObject({ ok: false, reason: "Bad read." });
    expect(bad).not.toHaveProperty("oldest");
  });

  it("#5980: a page too large to put together is refused by its sizes, and the connection stays", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = newTask(record);
    const does = (kind: string, payload: Record<string, unknown>) =>
      expect(run(record, kind, payload).receipt.status).toBe("accepted");
    for (const n of [1, 2, 3]) {
      say(record, taskId, `Message ${n}`);
      const turnId = record.snapshot(taskId).turns.at(-1)!.id;
      does("turn.begin", { turnId });
      const step = { turnId, kind: "command", title: "ls", status: "completed" };
      for (let i = 0; n === 2 && i < 5; i += 1)
        does("turn.item", { ...step, itemId: `step-${i}`, detail: "y" });
      does("turn.message", { turnId, messageId: `reply-${n}`, text: `Reply ${n}`, whole: true });
      does("turn.end", { turnId, status: "finished" });
    }
    const ids = record.snapshot(taskId).messages.map((message) => message.id);
    // Steps no answer can be made of, as hundreds of megabytes of them are: reading one fails.
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare("UPDATE items SET detail_json = ?").run("y".repeat(1024 * 1024));
    const peer = await owner((await serve(record)).port);
    const from = { taskId, before: ids[4] };

    const refused = await ask(peer, "task.history", { ...from, limit: 3 });
    expect(refused).toMatchObject({ ok: false, reason: "too large", oldest: ids[3] });
    // Then in smaller parts, as an app asks: on the same connection.
    const bare = await ask(peer, "task.history", { ...from, limit: 3, steps: false });
    expect(bare).toMatchObject({ ok: true, value: { items: [] } });
    const above = await ask(peer, "task.history", { taskId, before: ids[2] });
    expect(above).toMatchObject({
      ok: true,
      value: { messages: [{ id: ids[0] }, { id: ids[1] }] },
    });

    // Messages too large together fit separately, without their steps too.
    const words = db.prepare("UPDATE messages SET text = ? WHERE id IN (?, ?)");
    words.run("ü".repeat(1024 * 1024 + 1), ids[0]!, ids[1]!);
    const long = await ask(peer, "task.history", { taskId, before: ids[2], steps: false });
    expect(long).toMatchObject({ ok: true, value: { earlier: true, messages: [{ id: ids[1] }] } });
    const one = await ask(peer, "task.history", { taskId, before: ids[2], limit: 1 });
    expect(one).toMatchObject({ ok: true, value: { messages: [{ id: ids[1] }] } });
  });

  it("#5979: a page below that is too large to put together is refused by its sizes, with where it ends", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = newTask(record);
    for (const n of [1, 2, 3]) say(record, taskId, `Message ${n}`);
    const turnId = record.snapshot(taskId).turns[1]!.id;
    const { id: started } = record.snapshot(taskId).turns[0]!;
    for (const each of [started, turnId]) {
      run(record, "turn.begin", { turnId: each });
      const step = { turnId: each, itemId: "ls", kind: "command", title: "ls" };
      if (each === turnId) run(record, "turn.item", { ...step, status: "completed", detail: "y" });
      run(record, "turn.end", { turnId: each, status: "finished" });
    }
    const [first, second, third] = record.snapshot(taskId).messages;
    // Steps no answer can be made of: reading one fails.
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare("UPDATE items SET detail_json = ?").run("y".repeat(5 * 1024 * 1024));
    const peer = await owner((await serve(record)).port);
    const from = { taskId, below: first!.ordinal };
    expect(await ask(peer, "task.history", { ...from, limit: 2 })).toMatchObject({
      ...{ ok: false, reason: "too large", oldest: second!.id, through: third!.ordinal },
    });
    expect(await ask(peer, "task.history", { ...from, limit: 1 })).toMatchObject({
      ...{ ok: false, reason: "too large", oldest: second!.id, through: second!.ordinal },
    });
    // Without the steps, and past it, on the same connection.
    expect(await ask(peer, "task.history", { ...from, limit: 1, steps: false })).toMatchObject({
      ...{ ok: true, value: { messages: [{ id: second!.id }], items: [] } },
    });
    expect(await ask(peer, "task.history", { taskId, below: second!.ordinal })).toMatchObject({
      ...{ ok: true, value: { messages: [{ id: third!.id }], later: false } },
    });
    // Nothing below: nothing to measure.
    expect(await ask(peer, "task.history", { taskId, below: third!.ordinal })).toMatchObject({
      ...{ ok: true, value: { messages: [], through: third!.ordinal } },
    });
  });

  it("#5980: a page that just fits is sent whole", async () => {
    const path = recordPath();
    const record = testRecord(path);
    const taskId = newTask(record);
    for (const n of [1, 2]) say(record, taskId, `Message ${n}`);
    const [first, second] = record.snapshot(taskId).messages.map((message) => message.id);
    const peer = await owner((await serve(record)).port);
    const read = () => ask(peer, "task.history", { taskId, before: second });
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const words = (length: number) =>
      db.prepare("UPDATE messages SET text = ? WHERE id = ?").run("x".repeat(length), first!);
    words(0);
    const room = 4 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(await read()));
    // The frame's own id grows by a digit at most between the two reads.
    words(room - 2);
    expect(await read()).toMatchObject({ ok: true, value: { messages: [{ id: first }] } });
    words(room + 2);
    expect(await read()).toMatchObject({ ok: false, reason: "too large", oldest: first });
  });

  it("#6643: a page read without its runs' steps has nothing of a command in them", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    const does = (kind: string, payload: Record<string, unknown>) =>
      expect(run(record, kind, payload).receipt.status).toBe("accepted");
    say(record, taskId, "Go");
    const turnId = record.snapshot(taskId).turns.at(-1)!.id;
    does("turn.begin", { turnId });
    const title = "cat orders/week.txt";
    does("turn.item", {
      ...{ turnId, itemId: "step", kind: "command", title, status: "completed", detail: "Six" },
      input: { command: title, description: "Read the week's orders" },
    });
    does("turn.end", { turnId, status: "finished" });
    say(record, taskId, "And now?");
    const before = record.snapshot(taskId).messages.at(-1)!.id;
    const peer = await owner((await serve(record)).port);
    const read = async (more: object) =>
      (await ask(peer, "task.history", { taskId, before, ...more })).value as Record<
        string,
        unknown
      >;
    expect((await read({})).items).toMatchObject([{ title, does: { reads: title } }]);
    const bare = await read({ steps: false });
    expect(bare).toMatchObject({ items: [], turns: [{ stepsLeftOut: true }] });
    expect(JSON.stringify(bare)).not.toMatch(/orders|"does"|"kind":"command"/);
  });

  it("refuses a rename to a caller that may only read", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    const { port } = await serve(record);
    const reader = await connect(port);
    reader.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: READER });
    expect(await reader.next()).toMatchObject({ t: "welcome", scopes: ["read"] });
    reader.send({
      t: "command",
      id: "rename-1",
      kind: "task.rename",
      payload: { taskId, title: "X" },
    });
    expect(await reader.next()).toEqual({
      t: "result",
      id: "rename-1",
      ok: false,
      reason: "not allowed",
    });
    expect(listed(record, taskId)?.title).toBe("");
  });
});

describe("a task's own model, effort and speed", () => {
  it("sets each field given, puts the bot's back with null, and refuses what is not one", () => {
    const record = testRecord();
    const taskId = newTask(record);
    expect(listed(record, taskId)).toMatchObject({
      model: null,
      effort: null,
      fast: null,
      fastUnavailable: false,
    });
    run(record, "task.model.set", { taskId, model: "gpt-a", effort: "high", fast: true });
    expect(listed(record, taskId)).toMatchObject({ model: "gpt-a", effort: "high", fast: true });
    run(record, "task.model.set", { taskId, effort: null, fast: false });
    expect(listed(record, taskId)).toMatchObject({ model: "gpt-a", effort: null, fast: false });
    run(record, "task.model.set", { taskId, model: null, fast: null });
    expect(listed(record, taskId)).toMatchObject({ model: null, effort: null, fast: null });
    // The same again changes nothing and writes nothing.
    expect(run(record, "task.model.set", { taskId, model: null }).events).toEqual([]);

    const refused = (payload: Record<string, unknown>) =>
      run(record, "task.model.set", { taskId, ...payload }).receipt.error;
    expect(refused({ taskId: "nobody", model: "gpt-a" })).toBe("That task does not exist.");
    expect(refused({})).toBe("Name a model, an effort or fast.");
    expect(refused({ model: "two\nlines" })).toBe(
      "A model or an effort is one short line; fast is true or false.",
    );
    expect(refused({ model: "x".repeat(101) })).toBe(
      "A model or an effort is one short line; fast is true or false.",
    );
    expect(refused({ fast: "yes" })).toBe(
      "A model or an effort is one short line; fast is true or false.",
    );
    // Nothing checks a model against the agent's list: the agent's program judges it.
    run(record, "task.model.set", { taskId, model: "not-in-any-list" });
    expect(listed(record, taskId)?.model).toBe("not-in-any-list");
    expect(record.snapshot(taskId).task).toMatchObject({ model: "not-in-any-list" });
  });

  it("is refused to a caller without operate", async () => {
    const record = testRecord();
    const taskId = newTask(record);
    const { port } = await serve(record);
    const reader = await connect(port);
    reader.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: READER });
    expect(await reader.next()).toMatchObject({ t: "welcome", scopes: ["read"] });
    reader.send({
      t: "command",
      id: "model-1",
      kind: "task.model.set",
      payload: { taskId, model: "gpt-a" },
    });
    expect(await reader.next()).toEqual({
      t: "result",
      id: "model-1",
      ok: false,
      reason: "not allowed",
    });
    expect(listed(record, taskId)?.model).toBeNull();
  });
});
