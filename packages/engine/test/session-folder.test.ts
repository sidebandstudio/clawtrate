// A task's agent session and its saved conversation belong to the folder its named subscription
// was confirmed on when that session was opened (#2659). Another folder confirmed in its place,
// found by the engine's check or confirmed directly, opens a fresh conversation there: the old
// folder's session is never given a turn and its id is never sent, after a failed open, a restart
// or the pruning of old events too. A default subscription resumes as it always has. Through the
// real resolver and runner, on a scripted agent.
import { randomUUID } from "node:crypto";
import type * as nodeFs from "node:fs";
import {
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  createBotResolver,
  createTurnRunner,
  EVENT_RETENTION_MS,
  carriedOnLine,
  FRESH_CONVERSATION_LINE,
  Live,
  type EngineRecord,
  type Payload,
} from "../src/index.ts";
import { SCHEMA_VERSION } from "../src/schema.ts";
import { birthTimesOwn, identityOf } from "../src/subscriptions/home.ts";
import { readMadeOn } from "../src/turns/made-on.ts";
import { retryEffectHandlers } from "../src/turns/retry.ts";
import { conversationGoesOn } from "../src/turns/runner.ts";
import { BEFORE_AGENT_HOME, recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

/**
 * The birth time each folder's stat gives, as a file system does: `kept`, its own, never its change
 * time; `coarse`, the change time when the folder is first read (made and read within one tick of
 * a coarse clock), its own after; `absent`, none (0). Its other fields are the folder's own.
 */
const births = vi.hoisted(() => ({
  as: "kept" as "kept" | "coarse" | "absent",
  first: new Map<bigint, bigint>(),
}));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof nodeFs>();
  const statSync = ((path: string, options?: { bigint?: boolean }) => {
    const found = fs.statSync(path, options as never) as unknown;
    if (options?.bigint !== true) return found;
    const stats = found as BigIntStats;
    if (!births.first.has(stats.ino)) births.first.set(stats.ino, stats.ctimeNs);
    const first = births.first.get(stats.ino)!;
    const birthtimeNs = births.as === "absent" ? 0n : births.as === "coarse" ? first : first - 1n;
    return Object.assign(Object.create(Object.getPrototypeOf(stats) as object), stats, {
      birthtimeNs,
    });
  }) as typeof fs.statSync;
  return { ...fs, default: { ...fs, statSync }, statSync };
});
afterEach(() => {
  births.as = "kept";
  births.first.clear();
});

const SAY: ScriptStep = { type: "say", pieces: ["Hi."] };
/** A usage limit, its reset at 100 s on the test's clock. */
const RESET = 100_000;
const LIMIT: ScriptStep = {
  type: "end",
  outcome: "failed",
  failure: { kind: "usage_limit", resetsAt: new Date(RESET).toISOString() },
};

/** A rule the engine holds itself: a session opened anew for it goes on with its conversation. */
const HELD_RULE = "mcp__clawtrate__send_gmail";

/**
 * A stand-in for the agent: each session plays `SAY` turns and reports an id of its own (or the
 * one it resumed), or, once `limit` is called, each turn of a session opened after it ends at a
 * usage limit. An open can be made to fail, or to wait, by its home; every open and every turn a
 * session is given is noted, by that session's id.
 */
function agent() {
  let limited = false;
  const opened: OpenSessionInput[] = [];
  const prompted: string[] = [];
  const failing = new Set<string>();
  const waiting = new Map<string, Promise<void>>();
  /** While set, the next session close waits on it; `closing` counts the closes begun. */
  let closeWait: Promise<void> | null = null;
  let closing = 0;
  let sessions = 0;
  const adapter: AgentAdapter = {
    kind: "codex",
    capabilities: () => ({
      canSteer: false,
      canResumeAfterRestart: true,
      permissionModes: [],
      hasSpeedOption: false,
    }),
    async openSession(input) {
      opened.push(input);
      const home = input.home ?? "default";
      const wait = waiting.get(home);
      if (wait !== undefined) {
        waiting.delete(home);
        await wait;
      }
      if (failing.delete(home)) throw new Error("The program did not start.");
      const id = input.resumeSessionId ?? `session-${++sessions}`;
      const session = await new ScriptedAgent({
        turns: Array.from({ length: 8 }, () => [limited ? LIMIT : SAY]),
        sessionId: id,
      }).openSession(input);
      const close = session.close.bind(session);
      session.close = async () => {
        closing++;
        const wait = closeWait;
        closeWait = null;
        if (wait !== null) await wait;
        return close();
      };
      const start = session.startTurn.bind(session);
      session.startTurn = (turn) => {
        prompted.push(id);
        return start(turn);
      };
      return session;
    },
  };
  /** The next open in `home` waits until what this returns is called. */
  const hold = (home: string) => {
    let release = () => {};
    waiting.set(home, new Promise<void>((resolve) => (release = resolve)));
    return () => release();
  };
  /** The next session close waits until what this returns is called. */
  const holdClose = () => {
    let release = () => {};
    closeWait = new Promise<void>((resolve) => (release = resolve));
    return () => release();
  };
  return {
    adapter,
    opened,
    prompted,
    fail: (home: string) => failing.add(home),
    limit: () => {
      limited = true;
    },
    hold,
    holdClose,
    closes: () => closing,
  };
}

/** A record with a turn runner and its worker on `stand`, which a test can close and open again. */
function engine(stand = agent()) {
  const path = recordPath();
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  let runner: ReturnType<typeof createTurnRunner>;
  let worker: ReturnType<EngineRecord["startWorker"]>;
  const start = () => {
    const resolveBot = createBotResolver({ record, botsRoot: root, rules: "" });
    runner = createTurnRunner({
      record,
      agents: new Map([["codex", stand.adapter]]),
      resolveBot,
      live: new Live(),
      clock,
      env: { ENGINE_TEST: "yes" },
    });
    worker = record.startWorker({
      handlers: {
        ...retryEffectHandlers(record),
        ...runner.handlers,
        ...botEffectHandlers(record, root),
      },
      now: clock.now,
    });
  };
  start();
  onTestFinished(() => runner.close());
  let ids = 0;
  const commit = (kind: string, payload: Payload) =>
    record.commit({ id: `c-${++ids}`, kind, payload, at: clock.now() });
  const ok = (kind: string, payload: Payload) => {
    const result = commit(kind, payload);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const made = (result: ReturnType<typeof commit>) => String(result.receipt.made[0]);
  /** A named subscription on a folder of its own. */
  const subscription = (name: string) => {
    const home = realpathSync.native(tempDir(`codex-${name.toLowerCase()}-`));
    return { id: made(ok("subscription.add", { agent: "codex", name, home })), home };
  };
  /** A bot on `subscription` (its agent's default when none), and a task of it. */
  const task = async (name: string, subscriptionId?: string) => {
    const bot = ok("bot.create", {
      name,
      job: "Helps.",
      agent: "codex",
      ...(subscriptionId === undefined ? {} : { subscription: subscriptionId }),
    });
    await worker.drain();
    const botId = made(bot);
    return { botId, taskId: made(ok("task.create", { botId, title: name })) };
  };
  /** One message, run to its end. */
  const turn = async (taskId: string) => {
    ok("message.send", { taskId, text: "Hello" });
    await worker.drain();
    return record.snapshot(taskId).turns.at(-1)!;
  };
  /** Another folder at the same path, confirmed: directly, or after the engine's check found it. */
  const replace = (subscription: { id: string; home: string }, found = false) => {
    const old = `${subscription.home}-before`;
    renameSync(subscription.home, old);
    onTestFinished(() => rmSync(old, { recursive: true, force: true }));
    mkdirSync(subscription.home);
    if (found) ok("subscription.home", { subscriptionId: subscription.id, changed: true });
    ok("subscription.home.confirm", { subscriptionId: subscription.id });
  };
  const identity = (subscriptionId: string) =>
    record.view((state) => state.subscription(subscriptionId)?.homeIdentity ?? null);
  /** The task's saved conversation as the record keeps it. */
  const saved = (taskId: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      // A record from before the folder was kept has no column for it.
      const hasHome = db
        .prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name = 'agent_home'")
        .get();
      const row = db
        .prepare(
          `SELECT agent_session_id, agent_subscription, ${hasHome ? "agent_home" : "NULL AS agent_home"}
           FROM tasks WHERE id = ?`,
        )
        .get(taskId) as Record<string, string | null>;
      return {
        id: row.agent_session_id,
        subscription: row.agent_subscription && readMadeOn(row.agent_subscription).subscription,
        home: row.agent_home,
      };
    } finally {
      db.close();
    }
  };
  /** Closes the engine, runs `between` on its record file, and opens it again. */
  const reopen = async (between?: (db: DatabaseSync) => void) => {
    await worker.drain();
    await runner.close();
    record.close();
    if (between) {
      const db = new DatabaseSync(path);
      try {
        between(db);
      } finally {
        db.close();
      }
    }
    record = testRecord(path, { newId: randomUUID });
    start();
  };
  /** The lines that say a new conversation began: with what was said before, or, with none, fresh. */
  const lines = (taskId: string) =>
    record
      .snapshot(taskId)
      .messages.filter(
        (message) =>
          message.role === "system" &&
          (message.text === FRESH_CONVERSATION_LINE || message.text === carriedOnLine("codex")),
      );
  return {
    stand,
    clock,
    path,
    record: () => record,
    commit,
    ok,
    subscription,
    task,
    turn,
    replace,
    identity,
    saved,
    reopen,
    lines,
    drain: () => worker.drain(),
  };
}

/** The resume ids each open was given, in order. */
const resumes = (e: ReturnType<typeof engine>) =>
  e.stand.opened.map((each) => each.resumeSessionId);

describe("whether a saved conversation goes on in the folder confirmed now", () => {
  it("on a default subscription always, as before; on a named one only in the folder it was made in", () => {
    expect(conversationGoesOn(false, null, null)).toBe(true);
    expect(conversationGoesOn(false, "a", null)).toBe(true);
    expect(conversationGoesOn(true, "a", "a")).toBe(true);
    expect(conversationGoesOn(true, "a", "b")).toBe(false);
    // Kept before folders were kept with it: proves nothing on a named subscription.
    expect(conversationGoesOn(true, null, "a")).toBe(false);
    expect(conversationGoesOn(true, null, null)).toBe(false);
  });
});

describe("a named subscription's folder replaced at the same path", () => {
  for (const reopened of [false, true])
    it(`the open in the new folder fails before it says anything: the next turn opens fresh there, never with the old id${reopened ? ", across a restart" : ""}`, async () => {
      const e = engine();
      const work = e.subscription("Work");
      const { taskId } = await e.task("Ada", work.id);
      await e.turn(taskId);
      const old = e.saved(taskId);
      expect(old).toMatchObject({
        id: "session-1",
        subscription: work.id,
        home: e.identity(work.id),
      });
      e.replace(work);
      e.stand.fail(work.home);
      const failed = await e.turn(taskId);
      expect(failed.status).toBe("failed");
      // Nothing came of the failed open: the id kept is still the old folder's, with its folder.
      expect(e.saved(taskId)).toEqual(old);
      if (reopened) await e.reopen();
      const next = await e.turn(taskId);
      expect(next.status).toBe("finished");
      expect(resumes(e)).toEqual([undefined, undefined, undefined]);
      // The old folder's session had the first turn only; the new folder's has the last.
      expect(e.stand.prompted).toEqual(["session-1", "session-2"]);
      expect(e.saved(taskId)).toEqual({
        id: "session-2",
        subscription: work.id,
        home: e.identity(work.id),
      });
      // A fresh conversation, said once it began, and the history kept.
      expect(e.lines(taskId)).toHaveLength(1);
      expect(
        e
          .record()
          .snapshot(taskId)
          .messages.filter((m) => m.role === "person"),
      ).toHaveLength(3);
    });

  for (const found of [false, true])
    it(`${found ? "found by the engine's check and then confirmed" : "confirmed directly"}: the cached session and the saved conversation both end there`, async () => {
      const e = engine();
      const work = e.subscription("Work");
      const { taskId } = await e.task("Ada", work.id);
      await e.turn(taskId);
      const a = e.identity(work.id);
      e.replace(work, found);
      expect(e.identity(work.id)).not.toBe(a);
      await e.turn(taskId);
      // A new session in the new folder; the one open on the old folder is never given the turn.
      expect(resumes(e)).toEqual([undefined, undefined]);
      expect(e.stand.prompted).toEqual(["session-1", "session-2"]);
      expect(e.saved(taskId).home).toBe(e.identity(work.id));
      expect(e.lines(taskId)).toHaveLength(1);
    });

  it("a session still opening in the old folder when the new one is confirmed: closed unused, and the turn runs in the new one", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { taskId } = await e.task("Ada", work.id);
    const release = e.stand.hold(work.home);
    e.ok("message.send", { taskId, text: "Hello" });
    const running = e.drain();
    while (e.stand.opened.length === 0) await new Promise((resolve) => setImmediate(resolve));
    e.replace(work);
    release();
    await running;
    const turn = e.record().snapshot(taskId).turns.at(-1)!;
    expect(turn.status).toBe("finished");
    // The open that waited was given nothing; it was opened once more, in the new folder.
    expect(e.stand.opened).toHaveLength(2);
    expect(e.stand.prompted).toEqual(["session-2"]);
    expect(e.saved(taskId)).toEqual({
      id: "session-2",
      subscription: work.id,
      home: e.identity(work.id),
    });
  });

  for (const replaced of [true, false])
    it(`a session closed to open anew, ${replaced ? "with another folder confirmed while it closed: the new open is given no old id" : "with its folder unchanged: the new open goes on with its id"}`, async () => {
      const e = engine();
      const work = e.subscription("Work");
      const { botId, taskId } = await e.task("Ada", work.id);
      await e.turn(taskId);
      expect(e.saved(taskId)).toMatchObject({ id: "session-1", home: e.identity(work.id) });
      // A new rule opens the session anew: the open one is closed first, and that waits.
      e.ok("bot.update", { botId, rules: { deny: [HELD_RULE] } });
      const release = e.stand.holdClose();
      e.ok("message.send", { taskId, text: "Hello" });
      const running = e.drain();
      while (e.stand.closes() === 0) await new Promise((resolve) => setImmediate(resolve));
      if (replaced) e.replace(work);
      release();
      await running;
      // Every open after the first, by what it was given: its home, and the id it was to go on with.
      expect(
        e.stand.opened.slice(1).map(({ home, resumeSessionId }) => ({ home, resumeSessionId })),
      ).toEqual([{ home: work.home, resumeSessionId: replaced ? undefined : "session-1" }]);
      expect(e.saved(taskId)).toMatchObject({
        id: replaced ? "session-2" : "session-1",
        home: e.identity(work.id),
      });
    });

  it("a session closed to open anew, with another folder put in its place but not confirmed while it closed: nothing more is opened", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { botId, taskId } = await e.task("Ada", work.id);
    await e.turn(taskId);
    e.ok("bot.update", { botId, rules: { deny: [HELD_RULE] } });
    const release = e.stand.holdClose();
    e.ok("message.send", { taskId, text: "Hello" });
    const running = e.drain();
    while (e.stand.closes() === 0) await new Promise((resolve) => setImmediate(resolve));
    // Another folder at the path, not confirmed: the check after the close finds it.
    const old = `${work.home}-before`;
    renameSync(work.home, old);
    onTestFinished(() => rmSync(old, { recursive: true, force: true }));
    mkdirSync(work.home);
    release();
    await running;
    expect(e.stand.opened.map(({ resumeSessionId }) => resumeSessionId)).toEqual([undefined]);
    const turn = e.record().snapshot(taskId).turns.at(-1)!;
    expect(turn).toMatchObject({ status: "failed", failureKind: "home-changed" });
    expect(e.saved(taskId)).toMatchObject({ id: "session-1" });
  });

  it("a session closed to open anew, with its conversation reported anew while it closed: the open goes on with the id and folder read together after the close", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { botId, taskId } = await e.task("Ada", work.id);
    // The report below doesn't say who gave the instructions: its program loaded them, then.
    e.ok("bot.update", { botId, permissions: "full" });
    await e.turn(taskId);
    e.ok("bot.update", { botId, rules: { deny: [HELD_RULE] } });
    const release = e.stand.holdClose();
    e.ok("message.send", { taskId, text: "Hello" });
    const running = e.drain();
    while (e.stand.closes() === 0) await new Promise((resolve) => setImmediate(resolve));
    // A report of the same folder lands while the close waits: the saved pair changes.
    const a = e.identity(work.id)!;
    e.ok("turn.session", {
      taskId,
      agentSessionId: "reported-later",
      subscriptionId: work.id,
      home: a,
    });
    release();
    await running;
    expect(
      e.stand.opened.slice(1).map(({ home, resumeSessionId }) => ({ home, resumeSessionId })),
    ).toEqual([{ home: work.home, resumeSessionId: "reported-later" }]);
  });

  it("another subscription's conversation is left as it was", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const side = e.subscription("Side");
    const one = await e.task("Ada", work.id);
    const two = await e.task("Bea", side.id);
    await e.turn(one.taskId);
    await e.turn(two.taskId);
    const kept = e.saved(two.taskId);
    e.replace(work);
    await e.turn(two.taskId);
    expect(e.saved(two.taskId)).toEqual(kept);
    expect(e.stand.opened.at(-1)?.resumeSessionId).toBeUndefined();
    // Its own session was still open and kept: given the turn, with nothing opened anew.
    expect(e.stand.opened).toHaveLength(2);
    expect(e.stand.prompted.filter((id) => id === kept.id)).toHaveLength(2);
    expect(e.lines(two.taskId)).toHaveLength(0);
  });
});

describe("the folder kept with a conversation", () => {
  it("is the one its session was opened in: a report from a session of the old folder keeps nothing", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { taskId } = await e.task("Ada", work.id);
    await e.turn(taskId);
    const a = e.identity(work.id)!;
    const before = e.saved(taskId);
    e.replace(work);
    // As the runner reports a session: its id, and the folder it was opened in.
    const late = e.ok("turn.session", {
      taskId,
      agentSessionId: "late-from-a",
      subscriptionId: work.id,
      home: a,
    });
    expect(late.events).toEqual([]);
    expect(e.saved(taskId)).toEqual(before);
  });

  it("a report from a session of the new folder keeps its id with that folder", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { taskId } = await e.task("Ada", work.id);
    e.replace(work);
    const b = e.identity(work.id)!;
    e.ok("turn.session", { taskId, agentSessionId: "from-b", subscriptionId: work.id, home: b });
    expect(e.saved(taskId)).toEqual({ id: "from-b", subscription: work.id, home: b });
  });

  it("is the one captured at its open, even with the same folder confirmed again in between", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { taskId } = await e.task("Ada", work.id);
    const release = e.stand.hold(work.home);
    e.ok("message.send", { taskId, text: "Hello" });
    const running = e.drain();
    while (e.stand.opened.length === 0) await new Promise((resolve) => setImmediate(resolve));
    const captured = e.identity(work.id);
    // The unchanged folder confirmed again while the session opens.
    e.ok("subscription.home.confirm", { subscriptionId: work.id });
    release();
    await running;
    expect(e.saved(taskId)).toEqual({ id: "session-1", subscription: work.id, home: captured });
    expect(e.stand.opened).toHaveLength(1);
  });

  it("goes on in the same folder, also after that folder is confirmed again unchanged", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { taskId } = await e.task("Ada", work.id);
    await e.turn(taskId);
    await e.reopen();
    await e.turn(taskId);
    e.ok("subscription.home.confirm", { subscriptionId: work.id });
    await e.reopen();
    await e.turn(taskId);
    expect(resumes(e)).toEqual([undefined, "session-1", "session-1"]);
    expect(e.lines(taskId)).toHaveLength(0);
  });

  it("outlasts the events that made it: pruned, it still goes on there, and still ends with another folder", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { taskId } = await e.task("Ada", work.id);
    await e.turn(taskId);
    const kept = e.saved(taskId);
    e.clock.advance(EVENT_RETENTION_MS + 60_000);
    // Something newer in another task, so what led to the conversation is older than all kept.
    const other = await e.task("Bea");
    await e.turn(other.taskId);
    expect(e.record().prune(e.clock.now())).toBeGreaterThan(0);
    expect(e.saved(taskId)).toEqual(kept);
    await e.reopen();
    await e.turn(taskId);
    expect(e.stand.opened.at(-1)?.resumeSessionId).toBe("session-1");
    e.replace(work);
    await e.turn(taskId);
    expect(e.stand.opened.at(-1)?.resumeSessionId).toBeUndefined();
  });
});

describe("conversations kept before folders were kept with them", () => {
  it("on a named subscription: a fresh one, the history kept, said once it began and not on a failed open", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { taskId } = await e.task("Ada", work.id);
    await e.turn(taskId);
    await e.reopen((db) => db.prepare("UPDATE tasks SET agent_home = NULL").run());
    e.stand.fail(work.home);
    await e.turn(taskId);
    expect(e.lines(taskId)).toHaveLength(0);
    await e.turn(taskId);
    expect(resumes(e)).toEqual([undefined, undefined, undefined]);
    expect(e.stand.prompted).toEqual(["session-1", "session-2"]);
    expect(e.lines(taskId)).toHaveLength(1);
    expect(
      e
        .record()
        .snapshot(taskId)
        .messages.filter((m) => m.role === "person"),
    ).toHaveLength(3);
  });

  it("on a default subscription: goes on as it always has", async () => {
    const e = engine();
    const { taskId } = await e.task("Ada");
    await e.turn(taskId);
    expect(e.saved(taskId).home).toBeNull();
    await e.reopen((db) => db.prepare("UPDATE tasks SET agent_home = NULL").run());
    await e.turn(taskId);
    expect(resumes(e)).toEqual([undefined, "session-1"]);
    expect(e.lines(taskId)).toHaveLength(0);
  });

  it("a task moved from the default to a named subscription and back starts fresh each time", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { botId, taskId } = await e.task("Ada");
    await e.turn(taskId);
    e.ok("bot.update", { botId, subscription: work.id });
    await e.reopen();
    await e.turn(taskId);
    e.ok("bot.update", { botId, subscription: "codex" });
    await e.reopen();
    await e.turn(taskId);
    expect(resumes(e)).toEqual([undefined, undefined, undefined]);
    expect(e.saved(taskId)).toMatchObject({ id: "session-3", subscription: "codex", home: null });
  });
});

describe("the migration that keeps a conversation's folder", () => {
  it("from the record before it: every task's is empty, and nothing else changes", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const { taskId } = await e.task("Ada", work.id);
    await e.turn(taskId);
    const kept = e.saved(taskId);
    let turnHomes = 0;
    // The record as the migration before this one left it, with the later one undone too.
    await e.reopen((db) => {
      turnHomes = Number(
        (db.prepare("SELECT count(*) AS n FROM turn_homes").get() as { n: number }).n,
      );
      db.exec(BEFORE_AGENT_HOME);
      db.prepare("UPDATE meta SET value = '43' WHERE key = 'schema_version'").run();
    });
    const db = new DatabaseSync(e.path, { readOnly: true });
    try {
      const version = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as {
        value: string;
      };
      expect(version.value).toBe(String(SCHEMA_VERSION));
      const rows = db.prepare("SELECT agent_home FROM tasks").all();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.agent_home === null)).toBe(true);
      expect(
        Number((db.prepare("SELECT count(*) AS n FROM turn_homes").get() as { n: number }).n),
      ).toBe(turnHomes);
      expect(
        Number((db.prepare("SELECT count(*) AS n FROM retries").get() as { n: number }).n),
      ).toBe(0);
    } finally {
      db.close();
    }
    expect(e.saved(taskId)).toEqual({ ...kept, home: null });
  });
});

for (const as of ["kept", "coarse", "absent"] as const)
  describe(`a turn's retry folder: the folder its input was given in (birth times ${as})`, () => {
    beforeEach(() => {
      births.as = as;
    });
    type Engine = ReturnType<typeof engine>;
    const home = (e: Engine, turnId: string) => e.record().view((state) => state.turnHome(turnId));
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    /**
     * A turn of Ada's on Work that ends at a usage limit, its session opened while the turn waited
     * on `boundary` (its own open, or the close of the session before it), with another folder
     * confirmed in Work's place meanwhile when `replaced`; then a restart.
     */
    const limited = async (boundary: "open" | "close", replaced: boolean) => {
      const e = engine();
      const work = e.subscription("Work");
      const { botId, taskId } = await e.task("Ada", work.id);
      const a = e.identity(work.id)!;
      const inoA = statSync(work.home, { bigint: true }).ino;
      if (boundary === "close") {
        await e.turn(taskId);
        // A new rule opens the session anew: the open one is closed first.
        e.ok("bot.update", { botId, rules: { deny: [HELD_RULE] } });
      }
      e.stand.limit();
      const release = boundary === "open" ? e.stand.hold(work.home) : e.stand.holdClose();
      e.ok("message.send", { taskId, text: "Hello" });
      const running = e.drain();
      while ((boundary === "open" ? e.stand.opened.length : e.stand.closes()) === 0) await settle();
      const turnId = e.record().snapshot(taskId).turns.at(-1)!.id;
      // Begun in A.
      expect(home(e, turnId)).toBe(a);
      if (replaced) e.replace(work);
      const b = e.identity(work.id)!;
      release();
      await running;
      expect(e.record().snapshot(taskId).turns.at(-1)).toMatchObject({
        id: turnId,
        status: "failed",
        failureKind: "usage-limit",
        resetsAt: RESET,
        handed: true,
      });
      await e.reopen();
      return { e, work, taskId, turnId, a, b, inoA };
    };

    for (const boundary of ["open", "close"] as const) {
      const waited = boundary === "open" ? "its session opened" : "the session before it closed";

      it(`B confirmed while ${waited}: kept with B, which got its input; after a restart a retry on unchanged B is accepted and runs there`, async () => {
        const { e, taskId, turnId, a, b } = await limited(boundary, true);
        expect(b).not.toBe(a);
        expect(e.stand.prompted.at(-1)).toBe("session-2");
        expect(home(e, turnId)).toBe(b);
        const prompts = e.stand.prompted.length;
        e.ok("turn.retry.schedule", { turnId });
        e.clock.advance(RESET);
        await e.drain();
        expect(e.stand.prompted.slice(prompts)).toEqual(["session-2"]);
        expect(e.record().snapshot(taskId).turns.at(-1)).toMatchObject({
          retryOf: turnId,
          handed: true,
        });
      });

      it(`B confirmed while ${waited}: with A put back and confirmed after a restart, a retry is refused and nothing is prompted at the reset`, async () => {
        const { e, work, taskId, turnId, a, inoA } = await limited(boundary, true);
        rmSync(work.home, { recursive: true, force: true });
        renameSync(`${work.home}-before`, work.home);
        e.ok("subscription.home.confirm", { subscriptionId: work.id });
        // A is back: the same inode, and the identity the engine keeps is the one it reads from
        // that folder now (its birth time may read as itself now where it was kept as 0 at first).
        const back = statSync(work.home, { bigint: true });
        expect(back.ino).toBe(inoA);
        expect(e.identity(work.id)).toBe(identityOf(back));
        // Kept as 0 when added only where the birth time was the change time then on a system
        // that may give the change time for none (`birthTimesOwn`), or is none; read as itself
        // now unless there is none.
        const tiedAsNone = as === "coarse" && !birthTimesOwn();
        expect(a.endsWith(":0")).toBe(as === "absent" || tiedAsNone);
        expect(identityOf(back).endsWith(":0")).toBe(as === "absent");
        const prompts = e.stand.prompted.length;
        const result = e.commit("turn.retry.schedule", { turnId });
        expect(result.receipt).toMatchObject({
          status: "refused",
          error: "That subscription's folder has changed since this turn ran.",
        });
        expect(result.events).toHaveLength(0);
        e.clock.advance(RESET);
        await e.drain();
        expect(e.stand.prompted).toHaveLength(prompts);
        expect(e.record().snapshot(taskId).turns.at(-1)!.id).toBe(turnId);
      });

      it(`the folder unchanged while ${waited}: kept with A, and a retry is accepted and runs there`, async () => {
        const { e, turnId, a, b } = await limited(boundary, false);
        expect(b).toBe(a);
        expect(home(e, turnId)).toBe(a);
        const prompts = e.stand.prompted.length;
        e.ok("turn.retry.schedule", { turnId });
        e.clock.advance(RESET);
        await e.drain();
        expect(e.stand.prompted.slice(prompts)).toEqual(["session-1"]);
      });
    }

    it("a turn that ends before its input is given keeps the folder it began in", async () => {
      const e = engine();
      const work = e.subscription("Work");
      const { taskId } = await e.task("Ada", work.id);
      const a = e.identity(work.id)!;
      const release = e.stand.hold(work.home);
      e.ok("message.send", { taskId, text: "Hello" });
      const running = e.drain();
      while (e.stand.opened.length === 0) await settle();
      e.replace(work);
      // The open that waited fails: nothing is given to any session.
      e.stand.fail(work.home);
      release();
      await running;
      const turn = e.record().snapshot(taskId).turns.at(-1)!;
      expect(turn).toMatchObject({ status: "failed", handed: false });
      expect(e.stand.prompted).toEqual([]);
      expect(e.identity(work.id)).not.toBe(a);
      expect(home(e, turn.id)).toBe(a);
    });

    it("a retry already begun keeps the folder it was allowed: B confirmed while it opens, it is given nothing", async () => {
      const e = engine();
      const work = e.subscription("Work");
      const { taskId } = await e.task("Ada", work.id);
      const a = e.identity(work.id)!;
      e.stand.limit();
      const failed = await e.turn(taskId);
      await e.reopen();
      e.ok("turn.retry.schedule", { turnId: failed.id });
      const release = e.stand.hold(work.home);
      e.clock.advance(RESET);
      const running = e.drain();
      while (e.stand.opened.length === 1) await settle();
      e.replace(work);
      release();
      await running;
      // Only the failed turn was ever given anything.
      expect(e.stand.prompted).toEqual(["session-1"]);
      const retry = e.record().snapshot(taskId).turns.at(-1)!;
      expect(retry).toMatchObject({
        retryOf: failed.id,
        status: "failed",
        failureKind: "home-changed",
      });
      expect(home(e, retry.id)).toBe(a);
      expect(home(e, failed.id)).toBe(a);
    });
  });

describe("#4320: the instructions of a bot on Codex whose rules change during a conversation", () => {
  const OWN = "Sign every reply as Pip.";

  it.each(["its agent's default", "a named one"])(
    "#4320: its AGENTS.md is given once with a first rule and once after the last, on %s",
    async (kind) => {
      const e = engine();
      const { botId, taskId } = await e.task(
        "Ada",
        kind === "a named one" ? e.subscription("Work").id : undefined,
      );
      const rules = (deny: string[] | null) =>
        e.ok("bot.update", { botId, rules: deny && { deny } });
      // One that asks first is given it by the engine too.
      e.ok("bot.update", { botId, permissions: "full" });
      /** The session the next message opens: what it goes on with, and how often it is told `OWN`. */
      const next = async () => {
        const before = e.stand.opened.length;
        expect((await e.turn(taskId)).status).toBe("finished");
        expect(e.stand.opened).toHaveLength(before + 1);
        const { instructions, resumeSessionId } = e.stand.opened.at(-1)!;
        return { given: instructions.split(OWN).length - 1, on: resumeSessionId };
      };
      await e.turn(taskId);
      writeFileSync(join(e.stand.opened[0]!.cwd, "AGENTS.md"), OWN);
      await e.reopen();
      // Its program loads the file itself.
      expect(await next()).toEqual({ given: 0, on: "session-1" });

      // With a rule the engine gives it, to a new conversation handed what was said.
      rules(["shell"]);
      expect(await next()).toEqual({ given: 1, on: undefined });
      expect(e.lines(taskId)).toHaveLength(1);
      // That one goes on, after a restart and with another rule.
      await e.reopen();
      expect(await next()).toEqual({ given: 1, on: "session-2" });
      rules(["shell", "web"]);
      expect(await next()).toEqual({ given: 1, on: "session-2" });

      // With the last rule gone its program loads the file again, in a new conversation.
      rules(null);
      expect(await next()).toEqual({ given: 0, on: undefined });
      expect(e.lines(taskId)).toHaveLength(2);
      // A rule the engine holds itself changes nothing of it.
      rules([HELD_RULE]);
      expect(await next()).toEqual({ given: 0, on: "session-3" });
    },
  );
});
