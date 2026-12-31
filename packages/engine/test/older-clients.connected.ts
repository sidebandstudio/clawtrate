// Released apps, each connected to this engine as it is: that release's own engine
// client, from its own sources, says its own hello, follows a task and folds it with its own code.
// Earlier releases exercise retries and the agent kinds they can read. A release with the theme
// designer asks questions and gets the same sentences even when the engine sends a code too.
// The pins are checks, not a promise of which apps pair.
//
// Not part of `pnpm test`: it needs each release's sources prepared first, which needs the network.
// CI prepares them and runs this once (the `test` job's first shard). To run it here:
//   bash packages/engine/test/older-clients-prepare.sh /tmp/older-clients
//   CLAWTRATE_OLDER_CLIENTS=/tmp/older-clients pnpm test:older-clients
// The first line reads only the four packages each pinned commit needs (older-releases.json) into
// that folder, from this checkout's remote; nothing is written into the checkout.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { ScriptedAgent, type AskOnceAnswer, type AskOnceInput } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { botEffectHandlers, createAsker, type EngineRecord } from "../src/index.ts";
import { MAC_LEVEL_WORDS, macControlRequest } from "../src/bots/mac-level.ts";
import { STOP_ASKING_WORDS, stopAskingRequest } from "../src/bots/stop-asking.ts";
import { handBrief, handPayload, type BriefMaterial } from "../src/briefs/state.ts";
import { macBlockedPrompt } from "../src/tools/computer-words.ts";
import { REPORT_ID_PREFIX } from "../src/worker.ts";
import { ALLOW_RUN, CHECK_AGAIN, KNOWN_AGENTS, offerUnreleased } from "../src/wire/frames.ts";
import { askControl } from "../src/control.ts";
import { CLOSED_MS } from "../src/record-switch.ts";
import { openDatabase, SCHEMA_VERSION } from "../src/schema.ts";
import { startEngine } from "../src/start.ts";
import { createFileStore } from "../src/tools/files.ts";
import { createUploads } from "../src/tools/uploads.ts";
import {
  addPerson,
  BEFORE_LAST_MIGRATION,
  recordPath,
  testConnection,
  testRecord,
} from "./helpers.ts";
import type { ToolEndpoint } from "../src/tools/server.ts";
import { manualClock, owner, SECRET, serve } from "./socket.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const RESET = 50_000;

/**
 * Releases with the designer exercise questions. Earlier apps cover retries and agent kinds. A
 * client pinned by its commit alone is named, and stands where a release's tag would.
 */
const PINNED = (
  JSON.parse(readFileSync(new URL("./older-releases.json", import.meta.url), "utf8")) as {
    tag?: string;
    name?: string;
    commit: string;
    kindsOnly?: true;
    asks?: true;
    rowsOnly?: true;
    /** Releases that keep structured briefs. Earlier clients keep only the reply's text. */
    briefsOnly?: true;
  }[]
).map(({ name, ...each }) => ({ ...each, tag: each.tag ?? name ?? each.commit }));
const BEFORE_RETRIES = PINNED.filter((each) => !each.asks && !each.rowsOnly && !each.briefsOnly);
const RELEASES = BEFORE_RETRIES.filter((each) => !each.kindsOnly);
const DESIGNERS = PINNED.filter((each) => each.asks);
/** The clients a task's rows are checked on: releases that ask questions, and those checked for rows alone. */
const ROWS = PINNED.filter((each) => each.asks || each.rowsOnly);
/** The clients a card is checked on: those, and the releases checked for briefs. */
const CARDS = PINNED.filter((each) => each.asks || each.rowsOnly || each.briefsOnly);

// Only the released sources and their dependencies are shared. Each case
// starts its own client process and engine, with its own record.
const releasesDir = tempDir("older-clients-");
const preparedClients = new Map<string, string>();

/**
 * A release's own packages, as `older-clients-prepare.sh` read them from its commit alone, copied
 * into a folder of their own: each finds the others by name there, and the outside packages they
 * need as installed here. Nothing is fetched here: sources not prepared, or of another commit,
 * fail.
 */
function release(tag: string, commit: string): string {
  const ready = preparedClients.get(commit);
  if (ready) return ready;
  const prepared = process.env.CLAWTRATE_OLDER_CLIENTS;
  if (prepared === undefined) {
    throw new Error("Set CLAWTRATE_OLDER_CLIENTS to the folder older-clients-prepare.sh made.");
  }
  const from = join(prepared, commit);
  const head = existsSync(from)
    ? execFileSync("git", ["-C", from, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    : null;
  if (head !== commit) {
    throw new Error(
      `${tag} is not prepared as ${commit} in ${prepared} (found ${head ?? "none"}).`,
    );
  }
  const dir = join(releasesDir, commit);
  const packages = ["agents", "core", "engine", "engine-client"];
  for (const name of packages) {
    cpSync(join(from, "packages", name), join(dir, "packages", name), { recursive: true });
  }
  const link = (name: string, to: string) => {
    mkdirSync(dirname(join(dir, "node_modules", name)), { recursive: true });
    symlinkSync(to, join(dir, "node_modules", name));
  };
  for (const name of packages) {
    link(`@clawtrate/${name}`, join(dir, "packages", name));
  }
  const installed = (from: string, name: string) =>
    realpathSync(join(ROOT, "packages", from, "node_modules", name));
  link("@openclaw/gateway-client", installed("core", "@openclaw/gateway-client"));
  link("@openclaw/gateway-protocol", installed("core", "@openclaw/gateway-protocol"));
  link("ws", installed("engine", "ws"));
  copyFileSync(join(ROOT, "packages/engine/test/older-client.mjs"), join(dir, "driver.mjs"));
  preparedClients.set(commit, dir);
  return dir;
}

type Look = {
  status: string;
  history: string[];
  outbox: string[];
  runs: { id: string; state: string; anchor: string | null; restarted: boolean }[];
};

/** The release's client, connected to the engine on `port`, following `taskId`. */
async function app(
  dir: string,
  port: number,
  taskId: string,
  mode?: "manual",
  credential = SECRET,
) {
  const child = spawn(
    process.execPath,
    [
      join(dir, "driver.mjs"),
      `ws://127.0.0.1:${port}/ws`,
      credential,
      taskId,
      ...(mode ? [mode] : []),
    ],
    { cwd: dir, stdio: ["pipe", "pipe", "pipe"] },
  );
  let errors = "";
  child.stderr.on("data", (data) => (errors += String(data)));
  onTestFinished(() => void child.kill());
  const lines: Record<string, unknown>[] = [];
  const waiting: ((line: Record<string, unknown>) => void)[] = [];
  createInterface({ input: child.stdout }).on("line", (text) => {
    const line = JSON.parse(text) as Record<string, unknown>;
    const waiter = waiting.shift();
    if (waiter) waiter(line);
    else lines.push(line);
  });
  const read = () =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const line = lines.shift();
      if (line) return resolve(line);
      const timer = setTimeout(
        () => reject(new Error(`No answer from the app. ${errors}`)),
        20_000,
      );
      waiting.push((next) => {
        clearTimeout(timer);
        resolve(next);
      });
    });
  expect(await read()).toEqual({ ready: true });
  const send = (line: string) => child.stdin.write(`${line}\n`);
  const ask = async (line: string) => {
    send(line);
    return read();
  };
  /** What the conversation draws, once `ready` holds of it. */
  const look = async (ready: (seen: Look) => boolean): Promise<Look> => {
    for (let tries = 0; ; tries++) {
      const seen = (await ask("look")).look as Look | null;
      if (seen !== null && ready(seen)) return seen;
      if (tries > 200) throw new Error(`Never drawn as wanted: ${JSON.stringify(seen)}`);
      await new Promise((done) => setTimeout(done, 25));
    }
  };
  return { ask, send, read, look, errors: () => errors };
}

/** A record with Ada on Codex's own subscription, and each command as its maker commits it. */
function engine(path = recordPath()) {
  let record: EngineRecord = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  db.exec(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready', 'codex')`,
  );
  db.close();
  let now = 1000;
  const ok = (kind: string, payload: Record<string, unknown>, at = ++now) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const turns = (taskId: string) => record.snapshot(taskId).turns;
  const stopOnLimit = (turnId: string) => {
    ok("turn.begin", { turnId, subscriptionId: "codex" });
    ok("turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "The usage limit was reached.",
      resetsAt: RESET,
    });
  };
  const failed = () => {
    const taskId = String(ok("task.create", { botId: "ada" }).events[0]?.taskId);
    ok("message.send", { taskId, text: "Read the note" });
    const turn = turns(taskId)[0]!;
    stopOnLimit(turn.id);
    return { taskId, turnId: turn.id, messageId: turn.messageId };
  };
  const retry = (turnId: string, taskId: string) => {
    ok("turn.retry.schedule", { turnId });
    ok("turn.retry", { turnId }, RESET);
    return turns(taskId).find((each) => each.retryOf === turnId)!;
  };
  const written = () => {
    const read = new DatabaseSync(path, { readOnly: true });
    try {
      return Number((read.prepare("SELECT count(*) AS n FROM events").get() as { n: number }).n);
    } finally {
      read.close();
    }
  };
  const reopen = () => {
    record.close();
    record = testRecord(path, { newId: randomUUID });
    return record;
  };
  return { record: () => record, ok, turns, stopOnLimit, failed, retry, written, reopen, path };
}

const once = (ids: string[], id: string) => ids.filter((each) => each === id).length;

// Each release is read from its commit and its client started: more than a unit test's time.
describe.each(RELEASES)(
  "the app released as $tag, connected to this engine",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("keeps the original once and never waiting through a queued retry, its cancellation and a restart; ordinary queueing as ever", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const f = e.failed();
      const { port } = await serve(e.record());
      const older = await app(dir, port, f.taskId);
      const before = await older.look((seen) => seen.runs.length === 1);
      expect(once(before.history, f.messageId)).toBe(1);
      expect(before.outbox).toEqual([]);

      // The retry queued: the original stays once, in history, and is never waiting to be sent.
      const queued = e.retry(f.turnId, f.taskId);
      const waiting = await older.look((seen) => seen.runs.some((run) => run.id === queued.id));
      expect(once(waiting.history, f.messageId)).toBe(1);
      expect(waiting.outbox).toEqual([]);
      expect(waiting.runs.find((run) => run.id === f.turnId)?.anchor).toBe(f.messageId);

      // Cancelled while queued: nothing left of it, the original as it was.
      e.ok("turn.retry.cancel", { turnId: f.turnId, retryTurnId: queued.id });
      const cancelled = await older.look((seen) => !seen.runs.some((run) => run.id === queued.id));
      expect(once(cancelled.history, f.messageId)).toBe(1);
      expect(cancelled.outbox).toEqual([]);
      expect(cancelled.runs.map((run) => run.id)).toEqual([f.turnId]);

      // An ordinary message, queued as no turn runs it: waiting to be sent, as ever.
      e.ok("message.send", { taskId: f.taskId, text: "And then?" });
      const ordinary = e.record().snapshot(f.taskId).messages.at(-1)!.id;
      expect((await older.look((seen) => seen.outbox.length === 1)).outbox).toEqual([ordinary]);

      // The app said its own hello and nothing of retries.
      const { sent } = (await older.ask("sent")) as { sent: { t: string; kind?: string }[] };
      expect(sent[0]).toEqual({ t: "hello" });
      expect(sent.some((frame) => frame.kind === "connection.understands")).toBe(false);

      // The engine restarted: the app reads the task anew, the same.
      const { port: again } = await serve(e.reopen());
      const reread = await (
        await app(dir, again, f.taskId)
      ).look((seen) => seen.outbox.length === 1);
      expect(once(reread.history, f.messageId)).toBe(1);
      expect(reread.runs.map((run) => run.id)).toContain(f.turnId);
      expect(reread.runs.map((run) => run.id)).not.toContain(queued.id);
      expect(reread.outbox).toEqual([ordinary]);
    });

    it("#5276: a message sent again at its plan's reset is an ordinary one with its answer, and the first stays once", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const f = e.failed();
      const { port } = await serve(e.record());
      const older = await app(dir, port, f.taskId);
      await older.look((seen) => seen.runs.length === 1);

      // Pressed for on a newer app: nothing of it shows here, and nothing waits to be sent.
      e.ok("message.at-reset", { taskId: f.taskId, turnId: f.turnId });
      const waiting = await older.look(() => true);
      expect(waiting.outbox).toEqual([]);
      expect(waiting.runs.map((run) => run.id)).toEqual([f.turnId]);

      e.ok("message.at-reset.send", { turnId: f.turnId }, RESET);
      const turn = e.turns(f.taskId).at(-1)!;
      expect(turn.id).not.toBe(f.turnId);
      const on = { turnId: turn.id, subscriptionId: "codex", folder: "/work" };
      e.ok("turn.begin", on, RESET + 1);
      e.ok("turn.hand", { turnId: turn.id }, RESET + 2);
      const answer = randomUUID();
      e.ok(
        "turn.message",
        { turnId: turn.id, messageId: answer, text: "It says hello.", whole: true },
        RESET + 3,
      );
      e.ok("turn.end", { turnId: turn.id, status: "finished" }, RESET + 4);
      const { port: again } = await serve(e.record());
      // Followed live, and read anew.
      for (const seen of [older, await app(dir, again, f.taskId)]) {
        const drawn = await seen.look(({ runs }) =>
          runs.some((run) => run.id === turn.id && run.state === "completed"),
        );
        const order = [f.messageId, turn.messageId].map((id) => drawn.history.indexOf(id));
        expect(order[0]).toBeGreaterThanOrEqual(0);
        expect(order[1]).toBeGreaterThan(order[0]!);
        for (const id of [f.messageId, turn.messageId]) expect(once(drawn.history, id)).toBe(1);
        expect(drawn.outbox).toEqual([]);
        expect(drawn.runs.map((run) => run.id)).toEqual([f.turnId, turn.id]);
        expect(drawn.runs[1]!.anchor).toBe(turn.messageId);
        expect(seen.errors()).toBe("");
      }
    });

    it("a turn a restart puts back, its input never given: still one running run, its message once and never waiting, then finished as any", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      e.ok("message.send", { taskId, text: "Plan it" });
      const turn = e.turns(taskId)[0]!;
      const on = { turnId: turn.id, subscriptionId: "codex", folder: "/work" };
      // Begun, its session opening, when the engine stopped.
      e.ok("turn.begin", on);
      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await older.look((seen) =>
        seen.runs.some((run) => run.id === turn.id && run.state === "running"),
      );

      // The engine restarted and put the turn back: the app reads it anew, running as before.
      const record = e.reopen();
      const recovered = e.ok("turns.recover", {});
      expect(recovered.events.map((event) => event.kind)).toEqual(["turn.recovering"]);
      const { port: again } = await serve(record);
      const reread = await app(dir, again, taskId);
      const running = await reread.look((seen) =>
        seen.runs.some((run) => run.id === turn.id && run.state === "running"),
      );
      expect(once(running.history, turn.messageId)).toBe(1);
      expect(running.outbox).toEqual([]);
      expect(running.runs.map((run) => run.id)).toEqual([turn.id]);

      // It goes again and finishes: an ordinary finished run, its message still once.
      expect(e.ok("turn.resume", on).events.map((event) => event.kind)).toEqual(["turn.resumed"]);
      e.ok("turn.hand", { turnId: turn.id });
      e.ok("turn.message", {
        turnId: turn.id,
        messageId: randomUUID(),
        text: "Planned.",
        whole: true,
      });
      e.ok("turn.end", { turnId: turn.id, status: "finished" });
      const finished = await reread.look((seen) =>
        seen.runs.some((run) => run.id === turn.id && run.state !== "running"),
      );
      expect(finished.runs).toEqual([
        expect.objectContaining({
          id: turn.id,
          state: expect.not.stringMatching(/stopped|failed/),
        }),
      ]);
      expect(once(finished.history, turn.messageId)).toBe(1);
      expect(finished.outbox).toEqual([]);
      expect(reread.errors()).toBe("");
    });

    it("a begun retry's run has its Stop, on that run alone; its failure's Try again is refused by the app before anything is sent", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const f = e.failed();
      const retried = e.retry(f.turnId, f.taskId);
      e.ok("turn.begin", { turnId: retried.id, subscriptionId: "codex" });
      const { port } = await serve(e.record());
      const older = await app(dir, port, f.taskId);
      const running = await older.look((seen) =>
        seen.runs.some((run) => run.id === retried.id && run.state === "running"),
      );
      expect(once(running.history, f.messageId)).toBe(1);
      expect(running.outbox).toEqual([]);

      expect(await older.ask(`stop ${retried.id}`)).toEqual({ done: true });
      const turns = e.turns(f.taskId);
      expect(turns.find((turn) => turn.id === retried.id)?.stopRequested).toBe(true);
      expect(turns.find((turn) => turn.id === f.turnId)).toMatchObject({
        status: "failed",
        stopRequested: false,
      });

      // It stops on a usage limit again: the app's Try again of its run is refused, nothing written.
      e.ok("turn.end", {
        turnId: retried.id,
        status: "failed",
        failureKind: "usage-limit",
        failureMessage: "The usage limit was reached.",
        resetsAt: RESET,
      });
      const ended = await older.look((seen) =>
        seen.runs.some((run) => run.id === retried.id && run.state === "failed"),
      );
      const anchor = ended.runs.find((run) => run.id === retried.id)!.anchor!;
      // A known order, pinned rather than silent: the ended retry's run is the client's second,
      // anchored on its own id, which no message has. Such a release draws an ended run with an
      // unmatched anchor above the conversation's first message.
      expect(ended.runs.map((run) => run.id)).toEqual([f.turnId, retried.id]);
      expect(anchor).toBe(retried.id);
      expect(ended.history).not.toContain(anchor);
      // Its Try again: refused by the app itself, by its own refusal, before anything is sent.
      const frames = async () =>
        ((await older.ask("sent")) as { sent: { t: string }[] }).sent.filter(
          (frame) => frame.t === "command",
        ).length;
      const commands = await frames();
      const written = e.written();
      expect(await older.ask(`again ${anchor}`)).toEqual({ refused: "not-to-retry" });
      expect(await frames()).toBe(commands);
      expect(e.written()).toBe(written);
      expect(once(ended.history, f.messageId)).toBe(1);
    });
  },
);

/** What the app holds of the bots, as the driver's `state` line says it. */
interface Held {
  bots: string[];
  accounts: string[];
  tasks: Record<string, string[]>;
  agents: string[];
  thrown: string[];
}

/** What a conversation holds that names another task or bot, as the driver's `details` says it. */
interface Details {
  calls: { tool: string; card: boolean; messaged: unknown; typing?: string | null }[];
  links: { key: string; title: string; state: string }[];
  senders: { label: string | null; agent: string | null; from: string | null }[];
  listedUnder: string | null;
  files: string[];
  thrown: string[];
}

type App = Awaited<ReturnType<typeof app>>;

/** What the app holds of the bots once it holds the shell: a bot listed, or something thrown. */
async function holding(older: App): Promise<Held> {
  for (let tries = 0; ; tries++) {
    const { state } = (await older.ask("state")) as { state: Held };
    if (state.bots.length > 0 || state.thrown.length > 0 || tries > 200) return state;
    await new Promise((done) => setTimeout(done, 25));
  }
}

/** The conversation's details once `ready` holds of them, or something thrown. */
async function details(older: App, ready: (got: Details) => boolean): Promise<Details> {
  for (let tries = 0; ; tries++) {
    const got = ((await older.ask("details")) as { details: Details }).details;
    if (ready(got) || got.thrown.length > 0) return got;
    if (tries > 200) throw new Error(`Never held as wanted: ${JSON.stringify(got)}`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

/** A ready bot of `agent`, on that agent's own subscription with a model chosen, as a newer app made it. */
function addBot(path: string, id: string, agent: string) {
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, model, model_subscription, permissions,
       created_at, status, subscription)
     VALUES (?, ?, 'null', ?, 'bravo/small', ?, 'full', 0, 'ready', ?)`,
  ).run(id, id, agent, agent, agent);
  db.close();
}

// No app released before the engine named the kinds it reads knows any but Codex and Claude Code:
// on an engine offering every kind it knows, with a bot of each, such an app is sent nothing of the
// others and goes on with its own bots: it lists them, opens one and sends in it, and throws nothing.
describe.each(BEFORE_RETRIES)(
  "the app released as $tag, on an engine offering every agent it knows",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3616: lists, opens and sends on known bots and removes a granted bot from a paired device", async () => {
      offerUnreleased(true);
      onTestFinished(() => offerUnreleased(false));
      const dir = release(tag, commit);
      const e = engine();
      const db = new DatabaseSync(e.path);
      for (const [id, agent] of [
        ["otto", "opencode"],
        ["kira", "kiro"],
        ["cody", "copilot"],
      ] as const)
        db.prepare(
          `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
           VALUES (?, ?, 'null', ?, 'full', 0, 'ready', ?)`,
        ).run(id, id, agent, agent);
      db.close();
      const worker = e.record().startWorker({
        handlers: botEffectHandlers(e.record(), tempDir("released-bots-")),
      });
      e.ok("bot.create", { name: "Maple", agent: "codex", job: "Files notes" });
      await worker.drain();
      const grant = { botId: "maple", capability: "read", mode: "allow" };
      testConnection(e.record(), grant.botId);
      const own = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      for (const botId of ["otto", "kira", "cody"]) e.ok("task.create", { botId });
      const { port } = await serve(e.record());
      const older = await app(dir, port, own);

      // Once it holds the shell: its own bot listed, or something thrown.
      let state: Held | undefined;
      for (let tries = 0; tries < 200; tries++) {
        state = ((await older.ask("state")) as { state: Held }).state;
        if (state.bots.length > 0 || state.thrown.length > 0) break;
        await new Promise((done) => setTimeout(done, 25));
      }
      state = state!;
      expect(await older.ask("connections")).toEqual({ offered: true, grants: [grant] });
      expect(state.thrown).toEqual([]);
      expect(state.bots).toContain("ada");
      for (const left of ["otto", "kira", "cody"]) expect(state.bots).not.toContain(left);
      expect(state.accounts).toEqual(["codex:codex", "claude:claude"]);
      for (const left of ["otto", "kira", "cody"]) expect(state.tasks).not.toHaveProperty(left);
      expect(state.tasks.ada).toContain(own);
      expect(state.agents.every((agent) => agent === "codex" || agent === "claude")).toBe(true);

      expect(await older.ask("remove maple")).toEqual({ removed: "maple" });
      await worker.drain();
      expect(e.record().view((s) => s.bot("maple")?.status)).toBe("removed");
      expect(e.record().shell().connections?.[0]?.grants).toEqual([]);
      await worker.stop();

      // It opens its own bot's task and sends in it, as ever.
      await older.look(() => true);
      const answered = (await older.ask("send Hello there")) as { sent?: { messageId: string } };
      expect(answered.sent?.messageId).toEqual(expect.any(String));
      const messages = e
        .record()
        .snapshot(own)
        .messages.map((message) => message.text);
      expect(messages).toContain("Hello there");
      expect(((await older.ask("state")) as { state: Held }).state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });

    it("a bot of its own closed to a bot it isn't sent: nothing thrown, its own bot listed and used, the rule kept", async () => {
      offerUnreleased(true);
      onTestFinished(() => offerUnreleased(false));
      const dir = release(tag, commit);
      const e = engine();
      addBot(e.path, "otto", "opencode");
      // Ada is closed to Otto alone.
      e.ok("bot.update", { botId: "ada", closedTo: ["otto"] });
      const own = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const { port } = await serve(e.record());
      const older = await app(dir, port, own);
      const state = await holding(older);
      expect(state.thrown).toEqual([]);
      expect(state.bots).toContain("ada");
      expect(state.bots).not.toContain("otto");
      const answered = (await older.ask("send Still here")) as { sent?: { messageId: string } };
      expect(answered.sent?.messageId).toEqual(expect.any(String));
      // The rule is kept as it was, never opened to everyone by what the app is sent.
      expect(
        e
          .record()
          .shell()
          .bots.find((bot) => bot.id === "ada")?.closedTo,
      ).toEqual(["otto"]);
      expect(((await older.ask("state")) as { state: Held }).state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });

    it("a task of a bot it isn't sent, reached from its own: no card or chip opens it; opened anyway, it follows, sends and stops, nothing thrown", async () => {
      offerUnreleased(true);
      onTestFinished(() => offerUnreleased(false));
      const dir = release(tag, commit);
      const e = engine();
      addBot(e.path, "otto", "opencode");
      // Ada messages Otto with message_bot, which starts Otto's task, and the reply comes back.
      const own = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      e.ok("message.send", { taskId: own, text: "Ask Otto" });
      const adaTurn = e.turns(own)[0]!.id;
      e.ok("turn.begin", { turnId: adaTurn, subscriptionId: "codex" });
      const startedBy = { botId: "ada", taskId: own, turnId: adaTurn, tool: "message_bot" };
      const left = String(
        e.ok("task.start", { botId: "otto", text: "Help", startedBy, replyBack: true }).events[0]
          ?.taskId,
      );
      // The engine's own call, as the engine marks one now: a released app reads it as ever.
      e.ok("turn.item", {
        turnId: adaTurn,
        itemId: "call-1",
        kind: "tool_call",
        status: "completed",
        title: "message_bot",
        startedTaskId: left,
        engineTool: "message_bot",
        engineTitle: "otto",
      });
      expect(e.record().snapshot(own).items[0]).toMatchObject({
        engineTool: "message_bot",
        engineTitle: "otto",
      });
      e.ok("turn.end", { turnId: adaTurn, status: "finished" });
      // A person's message linking Otto's task, answered.
      e.ok("message.send", { taskId: own, text: "See that one", links: [left] });
      const linking = e.turns(own).at(-1)!.id;
      e.ok("turn.begin", { turnId: linking, subscriptionId: "codex" });
      e.ok("turn.end", { turnId: linking, status: "finished" });
      const ottoTurn = e.turns(left)[0]!.id;
      e.ok("turn.begin", { turnId: ottoTurn, subscriptionId: "opencode" });
      e.ok("turn.message", { turnId: ottoTurn, messageId: "otto-1", text: "Done.", whole: true });
      e.ok("turn.end", { turnId: ottoTurn, status: "finished" });

      const { port } = await serve(e.record());
      const older = await app(dir, port, own);
      await holding(older);
      const seen = await details(older, (got) => got.links.length > 0);
      expect(seen.thrown).toEqual([]);
      // The call is drawn as an ordinary call, never as a Messaged card.
      expect(seen.calls.length).toBeGreaterThan(0);
      for (const call of seen.calls) expect(call.card).toBe(false);
      // The link names Otto's task as the engine served it; the app lists no such task, so its
      // chip opens nothing.
      expect(seen.links).toEqual([expect.objectContaining({ key: left })]);
      const listed = ((await older.ask("state")) as { state: Held }).state.tasks;
      expect(Object.values(listed).flat()).not.toContain(left);
      // A reply that came back is never named as a bot the app has.
      expect(seen.senders.every((each) => each.label === null)).toBe(true);

      // Opened anyway, by its id: it follows, sends and stops, and throws nothing.
      const opened = await app(dir, port, left);
      const shown = await opened.look((got) => got.history.length > 0);
      expect(shown.history.length).toBeGreaterThan(0);
      const there = await details(opened, () => true);
      expect(there.listedUnder).toBeNull();
      expect(there.thrown).toEqual([]);
      const sent = (await opened.ask("send One more thing")) as { sent?: { messageId: string } };
      expect(sent.sent?.messageId).toEqual(expect.any(String));
      expect(
        e
          .record()
          .snapshot(left)
          .messages.map((each) => each.text),
      ).toContain("One more thing");
      const queued = e.turns(left).at(-1)!;
      e.ok("turn.begin", { turnId: queued.id, subscriptionId: "opencode" });
      await opened.look((got) => got.runs.some((run) => run.id === queued.id));
      // An engine call marked as it comes, live: drawn as an ordinary call, nothing thrown.
      e.ok("turn.item", {
        turnId: queued.id,
        itemId: "call-2",
        kind: "tool_call",
        status: "completed",
        title: "read_task",
        engineTool: "read_task",
        engineTitle: "Help",
      });
      const live = await details(opened, (got) => got.calls.length > 0);
      expect(live.thrown).toEqual([]);
      for (const call of live.calls) expect(call.card).toBe(false);
      expect(await opened.ask("stopall")).toEqual({ stopped: [queued.id] });
      expect(e.turns(left).find((turn) => turn.id === queued.id)?.stopRequested).toBe(true);
      expect((await details(opened, () => true)).thrown).toEqual([]);
      expect(older.errors() + opened.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

const question = {
  subscription: "codex",
  model: "small",
  prompt: "A warm theme?",
  schema: { type: "object", properties: { accent: { type: "string" } }, required: ["accent"] },
};
const askLine = `ask ${JSON.stringify(question)}`;

/** One subscription with a scripted answer. With no script it waits for Stop. */
async function designer(
  tag: string,
  commit: string,
  answers: (AskOnceAnswer | Promise<AskOnceAnswer>)[] = [],
  deadlineMs?: number,
  kinds: readonly string[] = ["codex"],
) {
  const e = engine();
  const task = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
  const record = e.record();
  const { receipt } = record.commit({
    id: `${REPORT_ID_PREFIX}models`,
    kind: "subscription.models",
    payload: {
      subscriptionId: "codex",
      models: [
        {
          id: question.model,
          name: "Small",
          isDefault: true,
          efforts: [],
          defaultEffort: null,
          fast: false,
        },
      ],
      seen: { version: "1.0.0", signedIn: true, plan: null },
      chosen: true,
    },
    at: 5000,
  });
  expect(receipt.status).toBe("accepted");
  const inputs: AskOnceInput[] = [];
  const started = Promise.withResolvers<void>();
  const agent = new ScriptedAgent({
    turns: [],
    async askOnce(input) {
      inputs.push(input);
      started.resolve();
      const next = answers.shift();
      if (next) return next;
      return new Promise<AskOnceAnswer>((_, reject) => {
        input.signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
      });
    },
  });
  Object.assign(agent, { reportsFirstOutput: true, acceptsAskImages: true });
  const asker = createAsker({
    home: tempDir("question-home-"),
    record,
    agents: new Map(kinds.map((kind) => [kind, agent])),
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  onTestFinished(() => asker.close());
  const { port } = await serve(record, { callers: asker.callers });
  const older = await app(release(tag, commit), port, task);
  // The driver starts following before the socket is ready to take a call.
  expect((await holding(older)).bots).toContain("ada");
  return { older, inputs, asker, started: started.promise };
}

describe.each(DESIGNERS)(
  "the app released as $tag, asking a question",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("lists just the subscriptions that can answer", async () => {
      const { older } = await designer(tag, commit);
      expect(await older.ask("askable")).toEqual({ subscriptions: ["codex"] });
      expect((await older.ask("sent")).asks).toEqual({
        codex: { effort: true, images: true, long: { firstReplyMs: 600_000, totalMs: 3_600_000 } },
      });
    });

    it("lists only kinds this release reads and asks on one when all are offered", async () => {
      offerUnreleased(true);
      onTestFinished(() => offerUnreleased(false));
      const { older } = await designer(
        tag,
        commit,
        [{ answer: '{"accent":"amber"}' }],
        undefined,
        KNOWN_AGENTS,
      );
      const { subscriptions } = await older.ask("askable");
      const { reads, asks } = await older.ask("sent");
      const visible = KNOWN_AGENTS.filter((agent) => (reads as string[]).includes(agent)).sort();
      expect((subscriptions as string[]).sort()).toEqual(visible);
      expect(Object.keys(asks as object).sort()).toEqual(visible);
      expect(await older.ask(askLine)).toEqual({ answer: { accent: "amber" } });
      expect((await holding(older)).thrown).toEqual([]);
    });

    it("gets its checked answer on the usual model settings and deadline", async () => {
      const answer = { accent: "#d08a2c" };
      const { older, inputs } = await designer(tag, commit, [{ answer: JSON.stringify(answer) }]);
      expect(await older.ask(askLine)).toEqual({ answer });
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toMatchObject({
        model: question.model,
        prompt: question.prompt,
        schema: question.schema,
        deadlineMs: 120_000,
      });
      expect(inputs[0]).not.toHaveProperty("effort");
      expect(inputs[0]).not.toHaveProperty("images");
    });

    it("accepts the released question fields with or without a schema", async () => {
      const answer = { accent: "amber" };
      const { older, inputs } = await designer(tag, commit, [
        { answer: JSON.stringify(answer) },
        { answer: "Amber" },
      ]);
      expect(await older.ask(askLine)).toEqual({ answer });
      const plain = { ...question, schema: undefined };
      expect(await older.ask(`ask ${JSON.stringify(plain)}`)).toEqual({ answer: "Amber" });
      expect(inputs.map((input) => input.schema)).toEqual([question.schema, undefined]);
      expect((await older.ask("sent")).refusalKinds).toEqual([]);
    });

    it("stops a question and gets the same stop sentence", async () => {
      const { older, inputs } = await designer(tag, commit);
      older.send(askLine);
      await expect.poll(() => inputs.length).toBe(1);
      older.send("askstop");
      expect([await older.read(), await older.read()]).toEqual(
        expect.arrayContaining([{ done: true }, { refused: "The question was stopped." }]),
      );
      expect(inputs[0]!.signal?.aborted).toBe(true);
      expect((await older.ask("sent")).refusalKinds).toEqual(["stopped"]);
    });

    it("drops a late answer after Stop even when the next question is under way", async () => {
      const late = Promise.withResolvers<AskOnceAnswer>();
      const next = Promise.withResolvers<AskOnceAnswer>();
      const { older, inputs } = await designer(tag, commit, [late.promise, next.promise]);
      older.send(askLine);
      await expect.poll(() => inputs.length).toBe(1);
      older.send("askstop");
      expect([await older.read(), await older.read()]).toEqual(
        expect.arrayContaining([{ done: true }, { refused: "The question was stopped." }]),
      );
      older.send(askLine);
      await expect.poll(() => inputs.length).toBe(2);
      late.resolve({ answer: '{"accent":"late"}' });
      next.resolve({ answer: '{"accent":"amber"}' });
      expect(await older.read()).toEqual({ answer: { accent: "amber" } });
      expect((await older.ask("sent")).refusalKinds).toEqual(["stopped"]);
    });

    it("gets the usual sentence at the short time limit", async () => {
      const { older, inputs, started } = await designer(tag, commit, [], 500);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      onTestFinished(() => void vi.useRealTimers());
      older.send(askLine);
      await started;
      vi.advanceTimersByTime(500);
      vi.useRealTimers();
      expect(await older.read()).toEqual({ refused: "Codex didn't answer in time." });
      expect(inputs[0]!.signal?.aborted).toBe(true);
      expect((await older.ask("sent")).refusalKinds).toEqual(["timed-out"]);
    });

    it("settles every refusal with the sentence alone", async () => {
      const cases: [AskOnceAnswer, string][] = [
        [{ answer: "{}" }, "The answer wasn't in the shape asked for."],
        [{ answer: "a".repeat(32_001) }, "The answer was too long."],
        [{ answer: " " }, "Codex gave no answer."],
        [{ failure: { kind: "other" } }, "Codex gave no answer."],
        [
          { failure: { kind: "declined", answerChars: 3 } },
          "The answer wasn't in the shape asked for.",
        ],
        [{ failure: { kind: "declined", answerChars: 0 } }, "Codex gave no answer."],
        [
          { failure: { kind: "incomplete", answerChars: 5 } },
          "The answer wasn't in the shape asked for.",
        ],
        [{ failure: { kind: "incomplete" } }, "Codex gave no answer."],
        [{ failure: { kind: "program_limit" } }, "Codex gave no answer."],
        [{ failure: { kind: "output_cut" } }, "Codex gave no answer."],
        [
          { failure: { kind: "usage_limit" } },
          "Codex has reached its usage limit. Try again once it resets.",
        ],
      ];
      const { older, inputs } = await designer(
        tag,
        commit,
        cases.map(([end]) => end),
      );
      for (const [, refused] of cases) expect(await older.ask(askLine)).toEqual({ refused });
      expect(inputs).toHaveLength(cases.length);
      expect((await older.ask("sent")).refusalKinds).toEqual([
        "wrong-shape",
        "answer-too-long",
        "no-answer",
        "failed",
        "declined",
        "declined",
        "incomplete",
        "incomplete",
        "program-limit",
        "answer-too-long",
        "usage-limit",
      ]);
      expect((await holding(older)).thrown).toEqual([]);
    });

    it("settles as the fourth caller with the engine's busy sentence alone", async () => {
      const { older, inputs, asker } = await designer(tag, commit);
      const pending = Array.from({ length: 3 }, () =>
        asker.callers["agent.ask"]!(question, new AbortController().signal),
      );
      try {
        await expect.poll(() => inputs.length).toBe(3);
        expect(await older.ask(askLine)).toEqual({
          refused: "The engine is busy with 3 other requests. Try again when one finishes.",
        });
        expect((await older.ask("sent")).refusalKinds).toEqual(["engine-busy"]);
        expect(inputs).toHaveLength(3);
      } finally {
        asker.close();
        await Promise.all(pending);
      }
    });

    it("gets the busy sentence on a second question while the first waits", async () => {
      const { older, inputs } = await designer(tag, commit);
      older.send(askLine);
      await expect.poll(() => inputs.length).toBe(1);
      expect(await older.ask(askLine)).toEqual({
        refused: "A question is already being answered here. Wait for it, or stop it.",
      });
      expect(inputs).toHaveLength(1);
      expect((await older.ask("sent")).refusalKinds).toEqual(["busy"]);
      older.send("askstop");
      expect([await older.read(), await older.read()]).toContainEqual({
        refused: "The question was stopped.",
      });
    });
  },
);

// A newer engine that migrated its record stays closed for a few seconds before it opens: its port
// is bound and turns every connection away, and its control socket answers its status, never ok.
// The newest released app keeps trying on its own schedule and comes back by itself once the engine
// opens, without an error; and that release's updater, which takes a start for come up on `ok` with
// the version alone, never takes the closed engine for one.
describe.each(DESIGNERS)(
  "the app released as $tag, through an engine closed after a migration",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("keeps trying with no error, comes back by itself once it opens, and its updater never takes the closed engine for up", async () => {
      const dir = release(tag, commit);
      const home = join(tempDir("older-closed-"), "h");
      mkdirSync(home, { recursive: true, mode: 0o700 });
      const record = join(home, "record.sqlite");
      openDatabase(record).close();
      const lower = new DatabaseSync(record);
      lower.exec(
        `${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${SCHEMA_VERSION - 1}' WHERE key = 'schema_version';`,
      );
      lower.close();
      const port = await new Promise<number>((resolve) => {
        const probe = createServer().listen(0, "127.0.0.1", () => {
          const { port: free } = probe.address() as { port: number };
          probe.close(() => resolve(free));
        });
      });
      const clock = manualClock();
      const platform = process.platform;
      const starting = startEngine({
        home,
        ownerSecret: SECRET,
        agents: new Map(),
        env: {},
        clock,
        port,
        version: "2.0.0",
        control: { platform },
      });
      const status = () => askControl(home, { request: "status" }, platform).catch(() => undefined);
      while ((await status())?.reason !== "settling")
        await new Promise((done) => setImmediate(done));
      // The release's updater, by its own check: `ok` with the version.
      const released = readFileSync(join(dir, "packages/engine/src/update.ts"), "utf8");
      expect(released).toContain(
        "if (answer?.ok === true && answer.version === version) return true;",
      );
      const takesForUp = (answer: Awaited<ReturnType<typeof status>>) =>
        answer?.ok === true && answer.version === "2.0.0";
      expect(takesForUp(await status())).toBe(false);

      const older = await app(dir, port, "none", "manual");
      type Seen = {
        connection: { status: string; retryAt: number | null; now: number };
        thrown: string[];
      };
      const seen = async () => (await older.ask("connection")) as unknown as Seen;
      /** The client's state once it is waiting to try again, on its own clock. */
      const waiting = async (): Promise<Seen> => {
        for (let tries = 0; ; tries++) {
          const got = await seen();
          if (got.connection.status === "reconnecting" && got.connection.retryAt !== null)
            return got;
          if (tries > 400) throw new Error(`Never waiting: ${JSON.stringify(got)}`);
          await new Promise((done) => setTimeout(done, 5));
        }
      };
      // Turned away again and again while the engine is closed: it waits and tries, never an error.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const got = await waiting();
        expect(got.thrown).toEqual([]);
        await older.ask(`tick ${got.connection.retryAt! - got.connection.now}`);
      }
      // The engine opens; the release takes it for up, and the app comes back at its next try.
      clock.advance(CLOSED_MS);
      const engine = await starting;
      onTestFinished(() => engine.close());
      expect(takesForUp(await status())).toBe(true);
      const last = await waiting();
      await older.ask(`tick ${last.connection.retryAt! - last.connection.now}`);
      for (let tries = 0; ; tries++) {
        const got = await seen();
        expect(got.thrown).toEqual([]);
        if (got.connection.status === "connected") break;
        if (tries > 400) throw new Error(`Never back: ${JSON.stringify(got)}`);
        await new Promise((done) => setTimeout(done, 5));
      }
    });
  },
);

describe.each(ROWS)(
  "$tag, through what a restart did to a turn",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    const readsHeavyRuns = async (extra: number) => {
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const ids: string[] = [];
      for (let n = 0; n < 6 + extra; n++) {
        e.ok("message.send", { taskId, text: `Check ${n}` });
        const { id: turnId, messageId } = e.turns(taskId).at(-1)!;
        e.ok("turn.begin", { turnId, subscriptionId: "codex" });
        if (n < 6)
          e.ok("turn.item", {
            turnId,
            itemId: "check",
            kind: "command",
            status: "completed",
            title: "check",
            detail: "x".repeat(900 * 1024),
          });
        const reply = randomUUID();
        e.ok("turn.message", { turnId, messageId: reply, text: "Done.", whole: true });
        e.ok("turn.end", { turnId, status: "finished" });
        ids.push(messageId, reply);
      }
      const { port } = await serve(e.record());
      const older = await app(release(tag, commit), port, taskId);
      let seen = await older.look((page) => page.status === "ready");
      expect(seen.history).toEqual(ids.slice(extra ? -100 : -2));
      while (seen.history.length < ids.length) {
        const before = seen.history.length;
        const page = await older.ask("earlier");
        expect(page).not.toHaveProperty("error");
        seen = page.look as Look;
        expect(seen.history.length).toBeGreaterThan(before);
        expect(seen.history).toEqual(ids.slice(-seen.history.length));
      }
      expect(seen.runs).toHaveLength(6 + extra);
    };
    it("#5913: reads every heavy run", () => readsHeavyRuns(0));
    it("#5913: reads every heavy run with 50 short runs after it", () => readsHeavyRuns(50));

    it("work a restart left unknown is an ordinary stop, never the restart's Try again; one whose message never went keeps it", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      // Its message given, an action open, when the engine restarted.
      e.ok("message.send", { taskId, text: "Clear the cache" });
      const given = e.turns(taskId)[0]!;
      e.ok("turn.begin", { turnId: given.id, subscriptionId: "codex", folder: "f" });
      e.ok("turn.hand", { turnId: given.id });
      e.ok("turn.item", {
        turnId: given.id,
        itemId: "c1",
        kind: "command",
        status: "running",
        title: "rm -r cache",
      });
      e.ok("turns.recover", {});
      expect(e.turns(taskId)[0]).toMatchObject({
        failureKind: "engine-restarted",
        recovery: { outcome: "unknown", action: true },
      });

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const stopped = await older.look((seen) =>
        seen.runs.some((run) => run.id === given.id && run.state !== "running"),
      );
      expect(stopped.runs.find((run) => run.id === given.id)).toMatchObject({
        state: "stopped",
        restarted: false,
      });
      expect(once(stopped.history, given.messageId)).toBe(1);
      expect(stopped.outbox).toEqual([]);

      // A second message whose turn began and never had its input, past its time limit at the
      // next restart: its message never went, so the restart's Try again is safe, as ever.
      e.ok("message.send", { taskId, text: "And the logs" });
      const unsent = e.turns(taskId).at(-1)!;
      e.ok("turn.begin", { turnId: unsent.id, subscriptionId: "codex", folder: "f" });
      e.record().commit({
        id: randomUUID(),
        kind: "turns.recover",
        payload: {},
        at: Date.now() + 365 * 24 * 60 * 60_000,
      });
      const kept = await older.look((seen) =>
        seen.runs.some((run) => run.id === unsent.id && run.state === "stopped"),
      );
      expect(kept.runs.find((run) => run.id === unsent.id)).toMatchObject({
        state: "stopped",
        restarted: true,
      });
      expect(e.turns(taskId).at(-1)).toMatchObject({
        failureKind: "engine-restarted",
        recovery: { outcome: "not-resumed", reasons: ["time-limit"] },
      });
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

describe.each(ROWS)(
  "$tag, showing a call the engine marked as its own",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("draws a marked call exactly as the same call unmarked, in a snapshot and live", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const own = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      /** The same call twice in one turn: the second as the engine marks its own now. */
      const pair = (turnId: string, at: string) => {
        const call = {
          turnId,
          kind: "tool_call",
          status: "completed",
          title: "clawtrate: read_task",
        };
        e.ok("turn.item", { ...call, itemId: `${at}-plain` });
        e.ok("turn.item", {
          ...call,
          itemId: `${at}-marked`,
          engineTool: "read_task",
          engineTitle: "Harbour notes",
        });
      };
      e.ok("message.send", { taskId: own, text: "Read it" });
      const first = e.turns(own)[0]!.id;
      e.ok("turn.begin", { turnId: first, subscriptionId: "codex" });
      pair(first, "kept");
      e.ok("turn.end", { turnId: first, status: "finished" });
      expect(
        e
          .record()
          .snapshot(own)
          .items.map((item) => item.engineTool ?? null),
      ).toEqual([null, "read_task"]);

      const { port } = await serve(e.record());
      const older = await app(dir, port, own);
      await holding(older);
      const kept = await details(older, (got) => got.calls.length >= 2);
      expect(kept.thrown).toEqual([]);
      expect(kept.calls).toHaveLength(2);
      expect(kept.calls[1]).toEqual(kept.calls[0]);

      // Live, as a turn reports them.
      e.ok("message.send", { taskId: own, text: "Again" });
      const second = e.turns(own).at(-1)!.id;
      e.ok("turn.begin", { turnId: second, subscriptionId: "codex" });
      pair(second, "live");
      const live = await details(older, (got) => got.calls.length >= 4);
      expect(live.thrown).toEqual([]);
      expect(live.calls).toHaveLength(4);
      expect(live.calls[3]).toEqual(live.calls[2]);
      expect(live.calls[2]).toEqual(kept.calls[0]);
      e.ok("turn.end", { turnId: second, status: "finished" });
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

describe.each(ROWS)(
  "$tag, showing a call that read a file the person gave the bot",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3867: draws it exactly as the same call without the file, in a snapshot and live", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const own = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      /** The same read twice in one turn: the second with the file the engine found it read. */
      const pair = (turnId: string, at: string) => {
        const call = {
          turnId,
          kind: "tool_call",
          status: "completed",
          title: "Read",
          detail: "/work/references/trip.txt",
        };
        e.ok("turn.item", { ...call, itemId: `${at}-plain` });
        e.ok("turn.item", {
          ...call,
          itemId: `${at}-named`,
          filesRead: [{ name: "trip.txt", addedAt: 1 }],
        });
      };
      e.ok("message.send", { taskId: own, text: "When does it leave?" });
      const first = e.turns(own)[0]!.id;
      e.ok("turn.begin", { turnId: first, subscriptionId: "codex" });
      pair(first, "kept");
      e.ok("turn.end", { turnId: first, status: "finished" });
      expect(
        e
          .record()
          .snapshot(own)
          .items.map((item) => item.filesRead ?? null),
      ).toEqual([null, [{ name: "trip.txt", addedAt: 1 }]]);

      const { port } = await serve(e.record());
      const older = await app(dir, port, own);
      await holding(older);
      const kept = await details(older, (got) => got.calls.length >= 2);
      expect(kept.thrown).toEqual([]);
      expect(kept.calls).toHaveLength(2);
      expect(kept.calls[1]).toEqual(kept.calls[0]);

      // Live, as a turn reports them.
      e.ok("message.send", { taskId: own, text: "Again" });
      const second = e.turns(own).at(-1)!.id;
      e.ok("turn.begin", { turnId: second, subscriptionId: "codex" });
      pair(second, "live");
      const live = await details(older, (got) => got.calls.length >= 4);
      expect(live.thrown).toEqual([]);
      expect(live.calls[3]).toEqual(live.calls[2]);
      expect(live.calls[2]).toEqual(kept.calls[0]);
      e.ok("turn.end", { turnId: second, status: "finished" });
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// The line that says a bot can't use Clawtrate's tools is a kind no released app draws: each leaves
// it out, in a snapshot and live, and draws the rest of the conversation as before.
describe.each(ROWS)(
  "$tag, given the line that a bot can't use Clawtrate's tools",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3190: leaves the line out in a snapshot and live, throws nothing, and draws the rest as before", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      /** A turn whose program said the server under the engine's name is up, never heard from. */
      const turn = (text: string) => {
        e.ok("message.send", { taskId, text });
        const { id } = e.turns(taskId).at(-1)!;
        e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
        e.ok("turn.notice", { taskId, toolsShadowed: "codex" });
        e.ok("turn.end", { turnId: id, status: "finished" });
      };
      /** The task's messages as the engine holds them: the lines, and every other. */
      const held = () => {
        const messages = e.record().snapshot(taskId).messages;
        const line = (each: (typeof messages)[number]) => each.line?.kind === "tools-shadowed";
        return {
          lines: messages.filter(line).map((each) => each.id),
          rest: messages.filter((each) => !line(each)).map((each) => each.id),
        };
      };
      turn("Read it");
      expect(held().lines).toHaveLength(1);

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const kept = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(kept.history).toEqual(held().rest);

      // Live, as a later turn writes another.
      turn("Again");
      expect(held().lines).toHaveLength(2);
      const live = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(live.history).toEqual(held().rest);
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// The card proposing a bot team is a line kind no released app draws, and its receipt an event none
// knows: each leaves the card out, in a snapshot and live, and shows the bot's own words.
describe.each(ROWS)(
  "$tag, given a card proposing a bot team",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4322: an older app shows the bot's words and leaves the card out, saved or not", async () => {
      const dir = release(tag, commit);
      const e = engine();
      e.ok("bot.create", { name: "Bo", job: "", agent: "codex" });
      const worker = e.record().startWorker({
        handlers: botEffectHandlers(e.record(), tempDir("older-clients-bots-")),
      });
      await worker.drain();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const team = { leadBotId: "ada", members: [{ botId: "ada" }, { botId: "bo" }] };
      /** A turn that proposes a bot team and says so. */
      const proposing = (name: string) => {
        e.ok("message.send", { taskId, text: "Set up a bot team" });
        const { id: turnId } = e.turns(taskId).at(-1)!;
        e.ok("turn.begin", { turnId, subscriptionId: "codex" });
        e.ok("botTeam.propose", { botId: "ada", taskId, turnId, name, ...team });
        const messageId = randomUUID();
        e.ok("turn.message", { turnId, messageId, text: "I can set that up.", whole: true });
        e.ok("turn.end", { turnId, status: "finished" });
        return messageId;
      };
      const held = () => {
        const messages = e.record().snapshot(taskId).messages;
        const card = (each: (typeof messages)[number]) => each.line?.kind === "bot-team-proposed";
        return {
          cards: messages.filter(card),
          rest: messages.filter((each) => !card(each)).map((each) => each.id),
        };
      };
      const said = proposing("Homes");
      expect(held().cards).toHaveLength(1);

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const all = (seen: Look) => held().rest.every((id) => seen.history.includes(id));
      const kept = await older.look(all);
      expect(kept.history).toEqual(held().rest);
      expect(kept.history).toContain(said);

      // Live: the card is saved, then another is proposed.
      const card = held().cards[0]!;
      const { proposalId } = card.line as { proposalId: string };
      e.ok("botTeam.create", {
        name: "Homes",
        ...team,
        proposal: { messageId: card.id, proposalId },
      });
      expect(held().cards[0]!.line).toMatchObject({ receipt: { did: "created" } });
      proposing("Flats");
      const live = await older.look(all);
      expect(live.history).toEqual(held().rest);
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A bot's own change to what it runs on, its Undo, and its check of a subscription are line kinds
// no released app draws: each leaves them out, in a snapshot and live, and draws the rest as before.
describe.each(ROWS)(
  "$tag, given a bot's lines about its model and a subscription",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4093: leaves the lines out in a snapshot and live, throws nothing on an Undo, and draws the rest as before", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const record = e.record();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      let calls = 0;
      /** A command as the bot's tools commit it. */
      const fromTool = (kind: string, payload: Record<string, unknown>) => {
        const { receipt, events } = record.commit({
          id: `${REPORT_ID_PREFIX}older-${++calls}`,
          kind,
          payload,
          at: 5000 + calls,
        });
        expect(receipt.status, `${kind}: ${receipt.error}`).toBe("accepted");
        return events;
      };
      const moved = (model: string) =>
        fromTool("bot.update", { botId: "ada", model, effort: null, by: "bot", taskId });
      /** A turn the person asked for, begun and finished. */
      const asked = (text: string) => {
        e.ok("message.send", { taskId, text });
        const { id } = e.turns(taskId).at(-1)!;
        e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
        e.ok("turn.end", { turnId: id, status: "finished" });
      };
      const kinds = new Set(["runs-on-changed", "subscription-checked"]);
      /** The task's messages as the engine holds them: the new lines, and every other. */
      const held = () => {
        const messages = record.snapshot(taskId).messages;
        const line = (each: (typeof messages)[number]) => kinds.has(String(each.line?.kind));
        return {
          lines: messages.filter(line).map((each) => each.id),
          rest: messages.filter((each) => !line(each)).map((each) => each.id),
        };
      };
      asked("Use the bigger model");
      moved("gpt-big");
      fromTool("subscription.checked", {
        taskId,
        subscriptionId: "codex",
        check: "models",
        models: 1,
      });
      expect(held().lines).toHaveLength(2);

      const { port } = await serve(record);
      const older = await app(dir, port, taskId);
      await holding(older);
      const kept = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(kept.history).toEqual(held().rest);

      // Live: another change, its Undo marking the line, and another check.
      asked("Try the small one");
      const changed = moved("gpt-small").find((each) => each.kind === "message.sent");
      const line = (changed?.payload as { line?: { changeId?: string } } | undefined)?.line;
      e.ok("bot.runs-on.undo", { botId: "ada", changeId: String(line?.changeId) });
      // The Undo's own effect: the line it names is marked undone in the record.
      const undone = record
        .snapshot(taskId)
        .messages.find(
          (each) => each.line?.kind === "runs-on-changed" && each.line.changeId === line?.changeId,
        )?.line;
      expect(undone).toMatchObject({ undone: true });
      fromTool("subscription.checked", {
        taskId,
        subscriptionId: "codex",
        check: "signed-in",
        models: 0,
      });
      expect(held().lines).toHaveLength(4);
      // A message after the Undo and the check: drawn only once the app took both before it.
      asked("And after that");
      const live = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(live.history).toEqual(held().rest);
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A bot's change to its own settings leaves a line of a kind no released app draws, its Undo marks
// that line, and the shell's bot carries a count (`instructionsRev`) none reads: each app leaves
// the line out, in a snapshot, live and once undone, keeps the bot, and throws nothing.
describe.each(ROWS)(
  "$tag, given a bot's change to its own settings",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4094: leaves the line out in a snapshot, live and once undone, keeps the bot, and draws the rest as before", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      /** A turn, which changed the bot's job unless `changing` is false; that change's ids. */
      const turn = (text: string, changing = true) => {
        e.ok("message.send", { taskId, text });
        const { id } = e.turns(taskId).at(-1)!;
        e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
        const change = { botId: "ada", taskId, setting: "job", before: null, after: "hash" };
        const made = changing
          ? e.ok("bot.setting.change", { ...change, job: "Plans hikes." })
          : null;
        e.ok("turn.end", { turnId: id, status: "finished" });
        const { changeId, messageId } = made?.events[0]?.payload ?? {};
        return { changeId, messageId };
      };
      /** The task's messages as the engine holds them: the lines, and every other. */
      const held = () => {
        const messages = e.record().snapshot(taskId).messages;
        const line = (each: (typeof messages)[number]) => each.line?.kind === "bot-setting-changed";
        return {
          lines: messages.filter(line).map((each) => each.id),
          rest: messages.filter((each) => !line(each)).map((each) => each.id),
        };
      };
      turn("Plan hikes");
      expect(held().lines).toHaveLength(1);

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const kept = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(kept.history.filter((id) => held().lines.includes(id))).toEqual([]);

      // Live, as a later turn writes another, and as a person undoes it.
      const later = turn("Again");
      expect(held().lines).toHaveLength(2);
      const live = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(live.history.filter((id) => held().lines.includes(id))).toEqual([]);
      e.ok("bot.setting.undo", later);
      expect(e.record().snapshot(taskId).messages.at(-1)?.line).toMatchObject({ undone: true });
      expect(e.record().view((state) => state.bot("ada")?.instructionsRev)).toBe(3);
      // A later turn, drawn once what came before it has been.
      turn("Thanks", false);
      const undone = await older.look((seen) =>
        held().rest.every((id) => seen.history.includes(id)),
      );
      expect(undone.history.filter((id) => held().lines.includes(id))).toEqual([]);
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.bots).toContain("ada");
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A bot's own change to how hard it thinks, or its fast mode turned off, leaves a line no released
// app draws: each leaves it out, in a snapshot and live, as its Undo marks it, and draws the rest
// of the conversation as before.
describe.each(ROWS)(
  "$tag, given the line of a bot's own change to its effort or fast mode",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3873: leaves the effort and fast mode lines out in a snapshot and live, throws nothing, and draws the rest as before", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const db = new DatabaseSync(e.path);
      const listed = { isDefault: true, efforts: ["low", "medium", "high"], defaultEffort: null };
      db.prepare(
        "INSERT INTO subscription_state (subscription_id, models_json, models_at) VALUES (?, ?, 1)",
      ).run("codex", JSON.stringify([{ id: "gpt", name: "GPT", fast: true, ...listed }]));
      db.close();
      e.ok("bot.update", { botId: "ada", model: "gpt", effort: "medium", fast: true });
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      /** A turn in which the bot makes one change to its own effort or fast mode. */
      const turn = (text: string, change: Record<string, unknown>) => {
        e.ok("message.send", { taskId, text });
        const { id } = e.turns(taskId).at(-1)!;
        e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
        const made = e.ok("bot.run-setting.change", { botId: "ada", taskId, ...change });
        e.ok("turn.end", { turnId: id, status: "finished" });
        return made.receipt.commandId;
      };
      /** The task's messages as the engine holds them: the lines, and every other. */
      const held = () => {
        const messages = e.record().snapshot(taskId).messages;
        const line = (each: (typeof messages)[number]) => each.line?.kind === "run-setting-changed";
        return {
          lines: messages.filter(line).map((each) => each.id),
          rest: messages.filter((each) => !line(each)).map((each) => each.id),
        };
      };
      const harder = turn("Think harder", { setting: "effort", effort: "high" });
      expect(held().lines).toHaveLength(1);

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const kept = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(kept.history).toEqual(held().rest);

      // Live, as Undo marks the first line and the bot leaves another.
      e.ok("bot.run-setting.undo", { botId: "ada", changeId: harder });
      turn("Not so fast", { setting: "fast" });
      expect(held().lines).toHaveLength(2);
      // An ordinary message after it: once the app has that one, it has been sent the line too.
      e.ok("message.send", { taskId, text: "Thanks" });
      e.ok("turn.begin", { turnId: e.turns(taskId).at(-1)!.id, subscriptionId: "codex" });
      const live = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(live.history).toEqual(held().rest);
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A bot that moved here says so in a line no released app draws: each leaves it out, in a snapshot
// and live, and draws the rest of the conversation as before.
describe.each(ROWS)(
  "$tag, given the line of a bot that moved here",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#2531: leaves the line out in a snapshot and live, throws nothing, and draws the rest as before", async () => {
      const dir = release(tag, commit);
      const e = engine();
      e.ok("task.main.check", {});
      const taskId = e
        .record()
        .shell()
        .tasks.find((task) => task.botId === "ada" && task.isMain)!.id;
      const say = (text: string) => {
        e.ok("message.send", { taskId, text });
        const { id } = e.turns(taskId).at(-1)!;
        e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
        e.ok("turn.end", { turnId: id, status: "finished" });
      };
      /** The task's messages as the engine holds them: the lines, and every other. */
      const held = () => {
        const messages = e.record().snapshot(taskId).messages;
        const line = (each: (typeof messages)[number]) => each.line?.kind === "bot-moved";
        return {
          lines: messages.filter(line).map((each) => each.id),
          rest: messages.filter((each) => !line(each)).map((each) => each.id),
        };
      };
      say("Plan hikes");
      e.ok("move.said", { botId: "ada", from: "MacBook" });
      expect(held().lines).toHaveLength(1);

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const kept = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(kept.history).toEqual(held().rest);

      // Live, with an ordinary message after it: once the app has that one, it was sent the line too.
      e.ok("move.said", { botId: "ada" });
      expect(held().lines).toHaveLength(2);
      say("Thanks");
      const live = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(live.history).toEqual(held().rest);
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A bot's own change to its routine leaves a line no released app draws: each leaves it out, in a
// snapshot and live, as its Undo marks it, and draws the rest of the conversation as before.
describe.each(ROWS)(
  "$tag, given the line of a bot's own change to its routine",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4118: leaves the routine line out in a snapshot and live, throws nothing, and draws the rest as before", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const schedule = { kind: "cron", expression: "0 8 * * *", timeZone: "Europe/Berlin" };
      const routine = String(
        e.ok("checkin.create", { botId: "ada", name: "Tides", text: "Check the tides.", schedule })
          .receipt.made[0],
      );
      /** A turn in which the bot makes one change to its routine. */
      const turn = (text: string, change: string) => {
        e.ok("message.send", { taskId, text });
        const { id } = e.turns(taskId).at(-1)!;
        e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
        e.ok("checkin.bot.change", { botId: "ada", taskId, checkInId: routine, change });
        e.ok("turn.end", { turnId: id, status: "finished" });
      };
      /** The task's messages as the engine holds them: the lines, and every other. */
      const held = () => {
        const messages = e.record().snapshot(taskId).messages;
        const line = (each: (typeof messages)[number]) => each.line?.kind === "routine-changed";
        return {
          lines: messages.filter(line).map((each) => each.id),
          rest: messages.filter((each) => !line(each)).map((each) => each.id),
        };
      };
      turn("Pause my tides", "paused");
      expect(held().lines).toHaveLength(1);

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const kept = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(kept.history).toEqual(held().rest);

      // Live, as Undo marks the first line and the bot leaves another.
      e.ok("checkin.line.undo", { messageId: held().lines[0] });
      turn("Remove my tides", "removed");
      expect(held().lines).toHaveLength(2);
      const live = await older.look((seen) => held().rest.every((id) => seen.history.includes(id)));
      expect(live.history).toEqual(held().rest);
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });

    it("#4168: leaves out a routine line that names a change of its kind of schedule, in a snapshot and live, draws the rest as before, and reads a refused Undo's words", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const schedule = { kind: "every", ms: 30 * 60_000, anchor: 0 };
      const routine = String(
        e.ok("checkin.create", { botId: "ada", name: "Tides", text: "Check the tides.", schedule })
          .receipt.made[0],
      );
      e.ok("message.send", { taskId, text: "Run my tides on Mondays" });
      const { id } = e.turns(taskId).at(-1)!;
      e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
      const days = { kind: "cron", expression: "0 8 * * 1", timeZone: "Europe/Berlin" };
      const changed = e.ok("checkin.bot.change", {
        botId: "ada",
        taskId,
        checkInId: routine,
        change: "schedule",
        schedule: days,
      });
      e.ok("turn.end", { turnId: id, status: "finished" });
      const sent = changed.events.find((event) => event.kind === "message.sent");
      expect((sent?.payload as { line: unknown }).line).toMatchObject({
        change: "schedule",
        kinds: { from: "every", to: "days" },
      });
      const messages = () => e.record().snapshot(taskId).messages;
      const rest = () =>
        messages()
          .filter((each) => each.line?.kind !== "routine-changed")
          .map((each) => each.id);

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const kept = await older.look((seen) => rest().every((each) => seen.history.includes(each)));
      expect(kept.history).toEqual(rest());

      // Live: another change of kind, then an ordinary message, held once the line was sent.
      const cron = { ...days, expression: "0 8 1 * *" };
      const bot = { botId: "ada", taskId };
      e.ok("checkin.bot.change", {
        ...bot,
        checkInId: routine,
        change: "schedule",
        schedule: cron,
      });
      e.ok("message.send", { taskId, text: "Thanks" });
      e.ok("turn.begin", { turnId: e.turns(taskId).at(-1)!.id, subscriptionId: "codex" });
      const live = await older.look((seen) => rest().every((each) => seen.history.includes(each)));
      expect(live.history).toEqual(rest());

      // A refusal with a kind this app doesn't know is read as any other: by its words.
      const brief = (name: string) =>
        String(
          e.ok("checkin.create", {
            botId: "ada",
            name,
            text: "Write the brief.",
            schedule: days,
            purpose: "brief",
            reads: [{ kind: "tasks" }],
            deliver: { chat: true, phone: false },
            target: "one-task",
            taskId,
          }).receipt.made[0],
        );
      // Removed now by the server's clock, which the app's Undo is timed by: within its hour.
      const removed = e.ok(
        "checkin.bot.change",
        { ...bot, checkInId: brief("Morning brief"), change: "removed" },
        Date.now(),
      );
      brief("Evening brief");
      const line = removed.events.find((event) => event.kind === "message.sent");
      const messageId = String((line?.payload as { messageId: unknown }).messageId);
      expect(await older.ask(`undo ${messageId}`)).toEqual({
        error:
          "The chat its briefs go to has another brief routine now, “Evening brief”. Delete that " +
          "one, and Undo works again. A removed routine can be put back for an hour.",
      });
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A document a bot sends in several formats is recorded on each format's file (`document`). An app
// from before reads none of it: each format is a file of its own, in a snapshot and live.
describe.each(ROWS)(
  "$tag, showing a document sent in several formats",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("draws each format as a file of its own, and throws nothing", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const own = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const hand = (name: string, document?: string) =>
        e.ok("file.send", {
          taskId: own,
          name,
          type: "application/octet-stream",
          size: 3,
          hash: "a".repeat(64),
          ...(document === undefined ? {} : { document }),
        });
      e.ok("message.send", { taskId: own, text: "Write the report" });
      const first = e.turns(own)[0]!.id;
      e.ok("turn.begin", { turnId: first, subscriptionId: "codex" });
      hand("report.pdf", "Trail report");
      hand("report.docx", "Trail report");
      hand("rota.docx");
      e.ok("turn.end", { turnId: first, status: "finished" });
      const kept = e
        .record()
        .snapshot(own)
        .messages.flatMap((message) => (message.file ? [message.file.document?.name ?? null] : []));
      expect(kept).toEqual(["Trail report", "Trail report", null]);

      const { port } = await serve(e.record());
      const older = await app(dir, port, own);
      await holding(older);
      const shown = await details(older, (got) => got.files.length >= 3);
      expect(shown.thrown).toEqual([]);
      expect(shown.files).toEqual(["report.pdf", "report.docx", "rota.docx"]);

      // Live, as a turn hands them.
      e.ok("message.send", { taskId: own, text: "Again" });
      const second = e.turns(own).at(-1)!.id;
      e.ok("turn.begin", { turnId: second, subscriptionId: "codex" });
      hand("report.pdf", "Trail report");
      hand("report.docx", "Trail report");
      const live = await details(older, (got) => got.files.length >= 5);
      expect(live.thrown).toEqual([]);
      expect(live.files.slice(3)).toEqual(["report.pdf", "report.docx"]);
      e.ok("turn.end", { turnId: second, status: "finished" });
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A call is the task's messages, said instead of typed, with the call named on each. An app from
// before calls reads it as any exchange: the person's words and the bot's replies, in order, in a
// snapshot and live, and the call's own events pass it by.
describe.each(ROWS)(
  "$tag, following a task that holds a call",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3340: draws the call's messages as plain messages, in order, and throws nothing", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const own = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const callId = e.ok("call.start", { taskId: own, speech: "local" }).receipt.made[0]!;
      /** The person's words in the call, and the bot's whole reply: their ids, in order. */
      const exchange = (words: string, reply: string) => {
        const sent = e.ok("message.send", { taskId: own, text: words, call: { id: callId } });
        const asked = sent.events.find((event) => event.kind === "message.sent")!.payload;
        const turnId = String(asked.startsTurn);
        e.ok("turn.begin", { turnId, subscriptionId: "codex" });
        e.ok("turn.message", { turnId, messageId: reply, text: "Sure.", whole: true });
        e.ok("turn.end", { turnId, status: "finished" });
        return [String(asked.messageId), reply];
      };
      const kept = exchange("What's on today?", "reply-kept");
      expect(
        e
          .record()
          .snapshot(own)
          .messages.map((message) => message.call?.id ?? null),
      ).toEqual([callId, callId]);

      const { port } = await serve(e.record());
      const older = await app(dir, port, own);
      await holding(older);
      const drawn = await older.look((seen) => kept.every((id) => seen.history.includes(id)));
      expect(drawn.history.filter((id) => kept.includes(id))).toEqual(kept);

      // Live, then the call's end and its feedback.
      const live = exchange("And tomorrow?", "reply-live");
      e.ok("call.end", { callId });
      e.ok("call.feedback", { callId, feedback: "good" });
      const all = [...kept, ...live];
      const later = await older.look((seen) => all.every((id) => seen.history.includes(id)));
      expect(later.history.filter((id) => all.includes(id))).toEqual(all);
      expect(later.outbox).toEqual([]);
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A routine that writes a brief keeps what it reads and where it goes on the engine. An app from
// before knows nothing of them: it reads the routine as any other, and its edit of the time sends
// only the time, so the brief's reads and delivery stay.
describe.each(ROWS)(
  "$tag, editing a brief routine's time",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3365: reads it as an ordinary routine, and its new time keeps the brief's reads and delivery", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const brief = {
        purpose: "brief",
        reads: [{ kind: "overnight" }, { kind: "questions" }],
        deliver: { chat: true, phone: true },
      };
      const made = e.ok("checkin.create", {
        botId: "ada",
        name: "Morning brief",
        text: "Write my brief.",
        schedule: { kind: "cron", expression: "30 7 * * 1-5", timeZone: "America/New_York" },
        ...brief,
      }).events[0]?.payload.checkIn as { id: string };
      const checkInId = made.id;
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const got = (await older.ask(
        `retime ${JSON.stringify({ id: checkInId, expr: "0 8 * * 1-5" })}`,
      )) as {
        retimed: { status: string; routine?: Record<string, unknown> };
        read: Record<string, unknown>;
        thrown: string[];
      };
      expect(got.thrown).toEqual([]);
      expect(got.read).toMatchObject({ id: checkInId, name: "Morning brief", delivery: "none" });
      expect(got.retimed.status).toBe("saved");
      expect(got.retimed.routine?.schedule).toMatchObject({ kind: "cron", expr: "0 8 * * 1-5" });

      const read = e.record().readers()["checkin.get"]?.({ checkInId });
      const kept = read !== undefined && "value" in read ? read.value : undefined;
      expect(kept).toMatchObject({
        schedule: { kind: "cron", expression: "0 8 * * 1-5", timeZone: "America/New_York" },
        name: "Morning brief",
        text: "Write my brief.",
        ...brief,
      });
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A brief routine may name the chat its runs go to, and a skipped run keeps its kind. An app from
// before reads it as an ordinary routine kept in that task, its last run skipped; its edit of the
// time and its pause keep the chat and the brief's fields.
describe.each(ROWS)(
  "$tag, a brief routine that names its chat",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3537: reads, re-times and pauses it, and the chat, reads and delivery stay", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const chat = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const brief = {
        purpose: "brief",
        reads: [{ kind: "overnight" }],
        deliver: { chat: true, phone: false },
      };
      const made = e.ok("checkin.create", {
        botId: "ada",
        name: "Morning brief",
        text: "Write my brief.",
        schedule: { kind: "cron", expression: "30 7 * * 1-5", timeZone: "America/New_York" },
        target: "one-task",
        taskId: chat,
        ...brief,
      }).events[0]?.payload.checkIn as { id: string };
      const checkInId = made.id;
      // Its last run was missed while the engine was away.
      const db = new DatabaseSync(e.path);
      db.prepare(
        "UPDATE check_ins SET last_status = 'skipped-missed', last_run_at = 900 WHERE id = ?",
      ).run(checkInId);
      db.close();

      const { port } = await serve(e.record());
      const older = await app(dir, port, chat);
      await holding(older);
      const got = (await older.ask(
        `retime ${JSON.stringify({ id: checkInId, expr: "0 8 * * 1-5" })}`,
      )) as {
        retimed: { status: string };
        read: Record<string, unknown>;
        thrown: string[];
      };
      expect(got.thrown).toEqual([]);
      expect(got.read).toMatchObject({ id: checkInId, lastStatus: "skipped", target: "other" });
      if ("sharedSessionKey" in got.read) expect(got.read.sharedSessionKey).toBe(chat);
      expect(got.retimed.status).toBe("saved");
      const paused = (await older.ask(`pause ${checkInId}`)) as {
        paused: { status: string };
        thrown: string[];
      };
      expect(paused.thrown).toEqual([]);
      expect(paused.paused.status).toBe("saved");

      const read = e.record().readers()["checkin.get"]?.({ checkInId });
      const kept = read !== undefined && "value" in read ? read.value : undefined;
      expect(kept).toMatchObject({
        taskId: chat,
        target: "one-task",
        enabled: false,
        schedule: { kind: "cron", expression: "0 8 * * 1-5", timeZone: "America/New_York" },
        ...brief,
      });
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A brief routine's run publishes its brief as the bot's reply: its text a whole markdown brief,
// its structure in `brief`. An app from before briefs drops `brief` and shows the text as any
// bot reply, with nothing it can't read: a routine due today it cites is a numbered note there.
describe.each(ROWS)(
  "$tag, reading the brief a routine's run published",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3365: shows the brief as an ordinary bot reply, its whole markdown text and nothing more", async () => {
      const dir = release(tag, commit);
      const e = engine();
      // Ada's own work, finished: the run is handed its task and its reply.
      const planned = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      e.ok("message.send", { taskId: planned, text: "Plan the week." });
      const work = e.turns(planned)[0]!;
      e.ok("turn.begin", { turnId: work.id, subscriptionId: "codex" });
      e.ok("turn.hand", { turnId: work.id });
      const replyId = randomUUID();
      e.ok("turn.message", { turnId: work.id, messageId: replyId, text: "Planned.", whole: true });
      e.ok("turn.end", { turnId: work.id, status: "finished" });
      // A routine of Ada's due later today, in the brief's time zone.
      const standup = e.ok("checkin.create", {
        botId: "ada",
        name: "Standup",
        text: "Standup notes.",
        schedule: { kind: "cron", expression: "0 23 * * *", timeZone: "America/New_York" },
      }).receipt.made[0]!;
      const checkInId = e.ok("checkin.create", {
        botId: "ada",
        name: "Morning brief",
        text: "Write my brief.",
        schedule: { kind: "cron", expression: "30 7 * * 1-5", timeZone: "America/New_York" },
        purpose: "brief",
        reads: [{ kind: "overnight" }, { kind: "routines" }],
        deliver: { chat: true, phone: false },
      }).receipt.made[0]!;
      const ran = e.ok("checkin.run", { checkInId });
      const taskId = String(ran.events.find((event) => event.kind === "message.sent")?.taskId);
      const turn = e.turns(taskId)[0]!;
      e.ok("turn.begin", { turnId: turn.id, subscriptionId: "codex" });
      e.ok("turn.hand", { turnId: turn.id });
      // Handed as the runner hands it, then published from what it was handed.
      const handed = handBrief(
        e.record(),
        { botId: "ada", taskId, turnId: turn.id, asksChanges: false },
        (payload) => e.ok("brief.hand", payload),
      );
      expect(handed?.overnight).toEqual([
        expect.objectContaining({
          taskId: planned,
          reply: { messageId: replyId, text: "Planned." },
        }),
      ]);
      const publish = (sources: Record<string, unknown>[]) =>
        e.record().commit({
          id: randomUUID(),
          kind: "brief.publish",
          payload: {
            botId: "ada",
            taskId,
            turnId: turn.id,
            title: "Your morning",
            sections: {
              needsYou: [],
              today: [{ text: "Standup at 11 pm.", sources: [{ kind: "routine", id: standup }] }],
              overnight: [{ text: "Ada planned the week.", sources }],
            },
          },
          at: 5000,
        }).receipt;
      // The person's own words were never handed: refused, nothing stored.
      const asked = e
        .record()
        .snapshot(planned)
        .messages.find((each) => each.role === "person")!;
      expect(publish([{ kind: "message", id: asked.id }]).error).toBe(
        `The message ${asked.id} was not handed to this run.`,
      );
      expect(
        e
          .record()
          .snapshot(taskId)
          .messages.some((message) => message.brief !== undefined),
      ).toBe(false);
      expect(
        publish([
          { kind: "task", id: planned },
          { kind: "message", id: replyId },
        ]).status,
      ).toBe("accepted");
      e.ok("turn.end", { turnId: turn.id, status: "finished" });
      const published = e
        .record()
        .snapshot(taskId)
        .messages.find((message) => message.brief !== undefined)!;
      expect(published.text).toContain("## Today\n\n- Standup at 11 pm. [1]");
      expect(published.text).toContain("## Overnight\n\n- Ada planned the week. [2, 3]");
      expect(published.text).toContain(
        "Read 1 bot's work since the last brief: 1 task and 1 routine due today.",
      );
      expect(published.text).toContain(
        "1. Ada's routine “Standup”, due 1969-12-31 23:00 (America/New_York)",
      );

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      type Words = { words: { role: string; text: string }[]; thrown: string[] };
      let seen: Words = { words: [], thrown: [] };
      await vi.waitFor(
        async () => {
          seen = (await older.ask("words")) as Words;
          expect(seen.words.some((item) => item.role === "assistant")).toBe(true);
        },
        { timeout: 20_000, interval: 50 },
      );
      expect(seen.thrown).toEqual([]);
      expect(seen.words.filter((item) => item.role === "assistant")).toEqual([
        { role: "assistant", text: published.text },
      ]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// What a person heard of a reply spoken on a call (`heardUpTo` on the message) and the call's
// subject are new: an app from before calls reads neither, and draws the reply whole, as any.
describe.each(ROWS)(
  "$tag, following a call whose reply was cut and which was named",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3340: draws the cut reply whole as a plain message, live and in a snapshot, and throws nothing", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const own = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const callId = e.ok("call.start", { taskId: own, speech: "local" }).receipt.made[0]!;
      /** The person's words in the call and the bot's whole reply, its ids in order. */
      const exchange = (words: string, reply: string) => {
        const sent = e.ok("message.send", { taskId: own, text: words, call: { id: callId } });
        const asked = sent.events.find((event) => event.kind === "message.sent")!.payload;
        const turnId = String(asked.startsTurn);
        e.ok("turn.begin", { turnId, subscriptionId: "codex" });
        e.ok("turn.message", {
          turnId,
          messageId: reply,
          text: "Two meetings today.",
          whole: true,
        });
        e.ok("turn.end", { turnId, status: "finished" });
        return [String(asked.messageId), reply];
      };
      const kept = exchange("What's on today?", "reply-cut-kept");
      e.ok("call.heard", { callId, messageId: "reply-cut-kept", upTo: 3 });
      expect(e.record().snapshot(own).messages.at(-1)?.heardUpTo).toBe(3);

      const { port } = await serve(e.record());
      const older = await app(dir, port, own);
      await holding(older);
      const drawn = await older.look((seen) => kept.every((id) => seen.history.includes(id)));
      expect(drawn.history.filter((id) => kept.includes(id))).toEqual(kept);

      // Live: another reply, still being written when the person stops hearing it and the call
      // ends; it then finishes longer than heard (`call.incomplete`), and the call is named.
      const second = e.ok("message.send", {
        taskId: own,
        text: "And tomorrow?",
        call: { id: callId },
      });
      const asked = second.events.find((event) => event.kind === "message.sent")!.payload;
      const turnId = String(asked.startsTurn);
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      e.ok("turn.message", { turnId, messageId: "reply-cut-live", text: "Three" });
      e.ok("call.heard", { callId, messageId: "reply-cut-live", upTo: 5 });
      e.ok("call.end", { callId });
      const finished = e.ok("turn.message", {
        turnId,
        messageId: "reply-cut-live",
        text: "Three meetings tomorrow.",
        whole: true,
      });
      expect(finished.events.map((event) => event.kind)).toContain("call.incomplete");
      e.ok("turn.end", { turnId, status: "finished" });
      e.ok("call.subject", { callId, subject: "Today and tomorrow" });
      expect(e.record().snapshot(own).calls[0]).toMatchObject({
        incomplete: true,
        subject: "Today and tomorrow",
      });
      const live = [String(asked.messageId), "reply-cut-live"];
      const all = [...kept, ...live];
      const later = await older.look((seen) => all.every((id) => seen.history.includes(id)));
      expect(later.history.filter((id) => all.includes(id))).toEqual(all);
      expect(later.outbox).toEqual([]);
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// An email a bot asks to send is shown whole only to an app that says it understands it. An app from
// before sees a request that names the account and offers Don't send alone, in a snapshot and live,
// and holds none of the email. Its Don't send works, from a paired copy of it too.
describe.each(ROWS)(
  "$tag, following a task where a bot asks to send an email",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4108: shows Don't send alone and none of the email, its Don't send declines it from a paired device, and throws nothing", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const body = "The shed key is under the blue pot.";
      const ask = (requestId: string) => {
        e.ok("message.send", { taskId, text: "Send the note" });
        const { id } = e.turns(taskId).at(-1)!;
        e.ok("turn.begin", { turnId: id, subscriptionId: "codex" });
        e.ok("turn.request", {
          turnId: id,
          requestId,
          kind: "approval",
          prompt: "Send this email from desk@example.com?",
          options: [
            { id: "send", label: "Send" },
            { id: "decline", label: "Don't send" },
          ],
          status: "open",
          action: {
            kind: "access",
            mail: {
              from: "desk@example.com",
              to: ["shed@example.com"],
              cc: [],
              bcc: [],
              subject: "The shed",
              body,
              digest: "d".repeat(64),
              state: "waiting",
            },
          },
        });
        return id;
      };
      const words =
        "A bot wants to send an email from desk@example.com. Update Clawtrate to see the email and decide.";
      // Drawn as an approval, the one choice is a denial; drawn as a question, it is its label.
      const offered = [["deny"], ["Don't send"]];
      type Cards = {
        cards: { words: string; offers: string[] }[];
        held: boolean;
        thrown: string[];
      };
      const cards = async (older: App, count: number) => {
        for (let tries = 0; ; tries++) {
          const seen = (await older.ask(`cards ${body}`)) as Cards;
          if (seen.cards.length >= count || seen.thrown.length > 0) return seen;
          if (tries > 200) throw new Error(`Never drawn as wanted: ${JSON.stringify(seen)}`);
          await new Promise((done) => setTimeout(done, 25));
        }
      };
      const first = ask("mail-1");

      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const kept = await cards(older, 1);
      expect(kept.thrown).toEqual([]);
      expect(kept.cards.map((card) => card.words)).toEqual([words]);
      expect(offered).toContainEqual(kept.cards[0]!.offers);
      expect(kept.held).toBe(false);

      // Live, as the first is voided and the bot asks again in a later turn.
      e.ok("mail.state", { turnId: first, requestId: "mail-1", state: "voided" });
      e.ok("turn.end", { turnId: first, status: "finished" });
      const second = ask("mail-2");
      const live = await cards(older, 2);
      expect(live.thrown).toEqual([]);
      expect(live.cards.map((card) => card.words)).toEqual([words, words]);
      expect(offered).toContainEqual(live.cards[1]!.offers);
      expect(live.held).toBe(false);

      // Its one button, on a paired copy of the release: the engine takes it, and nothing goes.
      expect(await older.ask("decline")).toEqual({ declined: expect.any(String), thrown: [] });
      const mail = e.record().view((state) => state.request(second, "mail-2")?.action?.mail);
      expect(mail?.state).toBe("declined");
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// The engine puts up the card for a bot's call of one of its own tools itself: an ordinary approval,
// so an app from before shows its words and answers it, from a paired copy of it too.
describe.each(ROWS)(
  "$tag, following a task where the engine asks about a bot's call",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4168: shows the card, its Allow and its Deny are the person's answer, and throws nothing", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      e.ok("message.send", { taskId, text: "Tell Otto about the tide" });
      const { id: turnId } = e.turns(taskId).at(-1)!;
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      const ask = (requestId: string, message: string) =>
        e.ok("turn.request", {
          turnId,
          requestId,
          kind: "approval",
          prompt: `Message Otto: ${message}`,
          options: [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Decline" },
          ],
          status: "open",
          text: `${message}\nBring the long ropes.`,
        });
      const answered = (requestId: string) =>
        e.record().view((state) => state.request(turnId, requestId)?.answer);
      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      for (const [press, optionId] of [
        ["allow", "allow_once"],
        ["decline", "decline"],
      ] as const) {
        const requestId = `tool-${randomUUID()}`;
        ask(requestId, `The tide tables changed: ${press}.`);
        await vi.waitFor(async () => {
          const { cards } = (await older.ask("cards none")) as { cards: { words: string }[] };
          expect(cards.at(-1)?.words).toBe(`Message Otto: The tide tables changed: ${press}.`);
        }, 5000);
        const pressed = press === "allow" ? "allowed" : "declined";
        expect(await older.ask(press)).toEqual({ [pressed]: expect.any(String), thrown: [] });
        expect(answered(requestId)).toEqual({ optionId });
      }
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A person's role narrows what their device may do. An app from before still shows Allow to a Member:
// the engine refuses it in words the app shows, and with no team the same device's Allow works.
describe.each(ROWS)(
  "$tag, on a device that belongs to a Member of a team",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3617: its Allow works with no team and on one is refused in plain words, as its Deny is but in a turn its own message started, and its leaving is taken, with nothing thrown", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      e.ok("message.send", { taskId, text: "Tidy the notes" });
      const { id: turnId } = e.turns(taskId).at(-1)!;
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      const ask = (requestId: string, turn = turnId) =>
        e.ok("turn.request", {
          turnId: turn,
          requestId,
          kind: "approval",
          prompt: "Tidy the notes?",
          options: [
            { id: "allow_once", label: "Allow" },
            { id: "decline", label: "Decline" },
          ],
          status: "open",
        });
      const answered = (requestId: string, turn = turnId) =>
        e.record().view((state) => state.request(turn, requestId)?.answer ?? null);
      const token = randomUUID() + randomUUID();
      const rows = e.record().deviceRows();
      rows.setSharing(true);
      rows.insert({
        id: "sams",
        name: "Phone",
        scopes: ["read", "operate", "manage"],
        tokenHash: createHash("sha256").update(token).digest("hex"),
        host: null,
        createdAt: Date.now(),
        lastSeenAt: Date.now(),
        claimed: true,
        pushAddress: null,
        pushChoices: null,
        pushKey: null,
      });
      const db = new DatabaseSync(e.path);
      onTestFinished(() => db.close());
      db.exec("UPDATE devices SET person_id = 'sam'");
      const { port } = await serve(e.record());

      ask("alone");
      const before = await app(dir, port, taskId, undefined, token);
      const works = { pressed: "allow", refused: null, thrown: [] };
      expect(await before.ask("press allow")).toEqual(works);
      expect(answered("alone")).toEqual({ optionId: "allow_once" });

      addPerson(db);
      ask("shared");
      const older = await app(dir, port, taskId, undefined, token);
      expect(await older.ask("press allow")).toEqual({
        pressed: "allow",
        refused: expect.stringContaining("Only a Manager or the owner can allow this."),
        thrown: [],
      });
      expect(answered("shared")).toBeNull();
      expect(await older.ask("press deny")).toEqual({
        pressed: "deny",
        refused: expect.stringContaining("Only a Manager or the owner can answer this."),
        thrown: [],
      });
      expect(answered("shared")).toBeNull();

      // In a chat of their own, whose turn their message started.
      const sams = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const sent = e.record().commit({
        id: randomUUID(),
        kind: "message.send",
        payload: { taskId: sams, text: "Tidy the notes" },
        at: 2000,
        from: { allowed: "operate", owner: false, person: "sam" },
      });
      expect(sent.receipt.status).toBe("accepted");
      const own = e.turns(sams).at(-1)!.id;
      e.ok("turn.begin", { turnId: own, subscriptionId: "codex" });
      ask("own", own);
      const there = await app(dir, port, sams, undefined, token);
      expect(await there.ask("press deny")).toEqual({ ...works, pressed: "deny" });
      expect(answered("own", own)).toEqual({ optionId: "decline" });
      // As it leaves the machine, it takes its own device away there.
      expect(await older.ask("leave sams")).toEqual({ left: true, refused: null, thrown: [] });
      expect(rows.all()).toEqual([]);
      for (const each of [before, older, there])
        expect(each.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

describe.each(ROWS)(
  "$tag, showing a message a bot sent itself from another task of its own",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4327: it is drawn as a message from the bot, whose task it was written in it opens, and the call that sent it as an ordinary call, nothing thrown", async () => {
      const dir = release(tag, commit);
      const e = engine();
      // Ada starts a task of its own with start_task, which runs and ends.
      const own = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      e.ok("message.send", { taskId: own, text: "Plan the garden" });
      const adaTurn = e.turns(own)[0]!.id;
      e.ok("turn.begin", { turnId: adaTurn, subscriptionId: "codex" });
      const startedBy = { botId: "ada", taskId: own, turnId: adaTurn, tool: "start_task" };
      const start = { botId: "ada", text: "Draw the beds.", title: "Garden plan", startedBy };
      const garden = String(e.ok("task.start", start).events[0]?.taskId);
      e.ok("turn.end", { turnId: adaTurn, status: "finished" });
      const first = e.turns(garden)[0]!.id;
      e.ok("turn.begin", { turnId: first, subscriptionId: "codex" });
      e.ok("turn.end", { turnId: first, status: "finished" });
      // From another task of Ada's, message_task sends to it, and its turn runs there.
      const other = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      e.ok("message.send", { taskId: other, text: "Order the seeds" });
      const otherTurn = e.turns(other)[0]!.id;
      e.ok("turn.begin", { turnId: otherTurn, subscriptionId: "codex" });
      const from = { taskId: other, turnId: otherTurn };
      e.ok("task.write", { botId: "ada", taskId: garden, text: "Water the beds.", from });
      e.ok("turn.item", {
        turnId: otherTurn,
        itemId: "call-1",
        kind: "tool_call",
        status: "completed",
        title: "message_task",
        engineTool: "message_task",
        engineTitle: "Garden plan",
      });
      e.ok("turn.end", { turnId: otherTurn, status: "finished" });
      const written = e.turns(garden).at(-1)!;
      e.ok("turn.begin", { turnId: written.id, subscriptionId: "codex" });
      e.ok("turn.message", { turnId: written.id, messageId: "ada-1", text: "Done.", whole: true });
      e.ok("turn.end", { turnId: written.id, status: "finished" });
      expect(e.record().snapshot(garden).messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ text: "Water the beds.", fromBot: "ada", fromTask: other }),
        ]),
      );

      const { port } = await serve(e.record());
      const older = await app(dir, port, garden);
      await holding(older);
      const seen = await details(older, (got) => got.senders.length > 0);
      expect(seen.thrown).toEqual([]);
      // The bot's own message, from the bot, opening the task it was written in; the brief that
      // started the task is never one.
      expect(seen.senders).toEqual([{ label: "Ada", agent: "ada", from: other }]);
      const shown = await older.look((got) => got.runs.some((run) => run.id === written.id));
      expect(shown.runs.find((run) => run.id === written.id)).toMatchObject({
        state: "completed",
      });

      // The task that sent it: the call is an ordinary call, never a Messaged card.
      const sender = await app(dir, port, other);
      await holding(sender);
      const there = await details(sender, (got) => got.calls.length > 0);
      expect(there.thrown).toEqual([]);
      for (const call of there.calls) expect(call.card).toBe(false);
      expect(there.calls.every((call) => call.messaged === null)).toBe(true);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
      expect(sender.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A bot that asks to turn its Ask before changes off: an app from before the card draws a question
// with the engine's own words and both choices, and each choice does what it says. Its line, once
// allowed, is of a kind no such app draws: it is left out.
describe.each(CARDS)(
  "$tag, following a task where a bot asks to turn its Ask before changes off",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4144: shows the open card with both buttons, each does what it says, and the line is left out", async () => {
      const dir = release(tag, commit);
      const e = engine();
      e.ok("bot.update", { botId: "ada", permissions: "ask" });
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      let turnId = "";
      const ask = (requestId: string) => {
        // At the server's own time, which an app's answer is kept with.
        e.ok("message.send", { taskId, text: "Stop asking me" }, Date.now());
        turnId = e.turns(taskId).at(-1)!.id;
        e.ok("turn.begin", { turnId, subscriptionId: "codex" });
        e.ok("turn.request", stopAskingRequest(turnId, requestId, "Ada"));
      };
      const permissions = () => e.record().view((state) => state.bot("ada")?.permissions);
      type Cards = { cards: { words: string; offers: string[] }[]; thrown: string[] };
      const card = { words: STOP_ASKING_WORDS.prompt("Ada"), offers: ["Allow", "Don't allow"] };
      ask("card-1");
      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      const drawn = (count: number) =>
        vi.waitFor(async () => {
          const seen = (await older.ask("cards none")) as Cards;
          expect(seen).toMatchObject({ cards: Array(count).fill(card), thrown: [] });
        }, 5000);
      await drawn(1);
      expect(await older.ask("choose Don't allow")).toEqual({ chosen: "Don't allow", thrown: [] });
      expect(permissions()).toBe("ask");
      e.ok("turn.end", { turnId, status: "finished" });

      // Live, in a later turn.
      ask("card-2");
      await drawn(2);
      expect(await older.ask("choose Allow")).toEqual({ chosen: "Allow", thrown: [] });
      expect(permissions()).toBe("full");
      e.ok("turn.end", { turnId, status: "finished" });
      e.ok("message.send", { taskId, text: "Thanks" });
      e.ok("turn.begin", { turnId: e.turns(taskId).at(-1)!.id, subscriptionId: "codex" });
      const { messages } = e.record().snapshot(taskId);
      const line = messages.find((each) => each.line?.kind === "asking-turned-off")!;
      const last = messages.at(-1)!.id;
      const { history } = await older.look((seen) => seen.history.includes(last));
      expect(history).not.toContain(line.id);

      // A card closed by a change can't be answered from it either.
      e.ok("bot.update", { botId: "ada", permissions: "ask" });
      e.ok("turn.end", { turnId: e.turns(taskId).at(-1)!.id, status: "finished" });
      ask("card-3");
      await drawn(3);
      e.ok("bot.update", { botId: "ada", permissions: "full" });
      const status = () => e.record().view((state) => state.request(turnId, "card-3")?.status);
      expect(status()).toBe("closed");
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A released app knows nothing of how long the engine keeps the files of a message taken back
// (#4791): it takes one back and sends it as it always did, and the file is there days later.
describe.each(CARDS)(
  "$tag, taking back a message with a file",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4791: sends it with its file days later, as it always sent one at once", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      // The engine's own uploads, on a clock this test moves: its look for files to remove runs then.
      const home = tempDir("older-files-");
      const files = createFileStore(home);
      let ahead = 0;
      const timers = new Set<() => void>();
      const clock = {
        now: () => Date.now() + ahead,
        after(_ms: number, fn: () => void) {
          timers.add(fn);
          return () => void timers.delete(fn);
        },
      };
      const record = e.record();
      const uploads = createUploads({ record, files, sweep() {}, home, clock });
      onTestFinished(() => uploads.close());
      const { port } = await serve(record, { callers: uploads.callers });
      const older = await app(dir, port, taskId);
      await older.look((seen) => seen.status === "ready");
      const attached = await older.ask("attach seeds.txt");
      expect(attached).toEqual({ sent: { messageId: expect.any(String) }, thrown: [] });
      const { sent } = attached as { sent: { messageId: string } };
      expect(await older.ask(`takeback ${sent.messageId}`)).toEqual({
        text: "Read it",
        files: ["seeds.txt"],
        thrown: [],
      });
      const rows = () => {
        const db = new DatabaseSync(e.path);
        try {
          return db.prepare("SELECT name, message_id AS messageId FROM files").all();
        } finally {
          db.close();
        }
      };
      expect(rows()).toEqual([{ name: "seeds.txt", messageId: null }]);

      // Two days on.
      ahead = 2 * 24 * 3_600_000;
      for (const look of [...timers]) look();
      const again = (await older.ask("resend")) as { sent: { messageId: string }; thrown: [] };
      expect(again.thrown).toEqual([]);
      expect(rows()).toEqual([{ name: "seeds.txt", messageId: again.sent.messageId }]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A bot on View only of its engine's Mac (#4657): an app from before it draws the Mac's card in the
// words it was given, and the card for control as a question whose choices do what they say. The
// line of the bot's own change is of a kind no such app draws: it is left out.
describe.each(CARDS)(
  "$tag, following a task of a bot on View only of its Mac",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4657: shows both cards with their buttons, each choice does what it says, and the line is left out", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const level = () => e.record().view((state) => state.bot("ada")?.macViewOnly);
      let turnId = "";
      const begin = () => {
        // At the server's own time, which an app's answer is kept with.
        e.ok("message.send", { taskId, text: "You may click there too" }, Date.now());
        turnId = e.turns(taskId).at(-1)!.id;
        e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      };
      begin();
      e.ok("computer.level.own", { botId: "ada", taskId });
      const line = e.record().snapshot(taskId).messages.at(-1)!;
      expect(line.line?.kind).toBe("mac-view-only");
      const looks = "Ada wants to see this Mac";
      e.ok("turn.request", {
        turnId,
        requestId: "look",
        kind: "approval",
        prompt: looks,
        options: [
          { id: "allow_once", label: "Allow for this task" },
          { id: "always_allow", label: "Always allow" },
        ],
        status: "open",
        action: { kind: "access", computer: "consent", macLevel: "view" },
      });
      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await holding(older);
      type Cards = { cards: { words: string; offers: string[] }[]; thrown: string[] };
      /** The app draws this many cards, the last one with `words`; what that one offers. */
      const drawn = async (count: number, words: string) => {
        let offers: string[] = [];
        await vi.waitFor(async () => {
          const seen = (await older.ask("cards none")) as Cards;
          expect(seen.thrown).toEqual([]);
          expect(seen.cards).toHaveLength(count);
          const card = seen.cards.find((each) => each.words === words);
          expect(card).toBeDefined();
          offers = card!.offers;
        }, 5000);
        return offers;
      };
      expect((await drawn(1, looks)).length).toBeGreaterThan(0);
      e.ok("turn.end", { turnId, status: "finished" });

      const { prompt } = MAC_LEVEL_WORDS;
      begin();
      e.ok("turn.request", macControlRequest(turnId, "control-1", "Ada"));
      expect(await drawn(2, prompt("Ada"))).toEqual(["Allow", "Don't allow"]);
      expect(await older.ask("choose Don't allow")).toEqual({ chosen: "Don't allow", thrown: [] });
      e.ok("computer.level.given", { turnId, requestId: "control-1" });
      expect(level()).toBe(true);
      e.ok("turn.end", { turnId, status: "finished" });

      begin();
      e.ok("turn.request", macControlRequest(turnId, "control-2", "Ada"));
      await drawn(3, prompt("Ada"));
      expect(await older.ask("choose Allow")).toEqual({ chosen: "Allow", thrown: [] });
      // The bot's own call raises the level once the answer is in.
      e.ok("computer.level.given", { turnId, requestId: "control-2" });
      expect(level()).toBe(false);
      e.ok("turn.end", { turnId, status: "finished" });

      const last = e.record().snapshot(taskId).messages.at(-1)!.id;
      const { history } = await older.look((seen) => seen.history.includes(last));
      expect(history).not.toContain(line.id);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// The card for the engine's Mac has a yes for one run beside the task's (#6463). An app from before
// it knows only the task's and Always allow: it draws those, and its yes is for what its button says.
describe.each(CARDS)("$tag, asked for this Mac", { timeout: 120_000 }, ({ tag, commit }) => {
  it("#8704: a released app following a stopped run gets the late typing count without another run", async () => {
    const dir = release(tag, commit);
    const e = engine();
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    e.ok("message.send", { taskId, text: "Type in the field" });
    const turnId = e.turns(taskId)[0]!.id;
    const itemId = "stopped-typing";
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    e.ok("turn.hand", { turnId });
    e.ok("turn.item", {
      turnId,
      itemId,
      title: "clawtrate: computer",
      kind: "tool_call",
      engineTool: "computer",
      status: "running",
      input: { action: "type", text: "Type these words in the field." },
    });
    e.ok("turn.stop", { turnId });
    e.ok("turn.end", { turnId, status: "stopped" });
    const { port } = await serve(e.record());
    const older = await app(dir, port, taskId);
    await holding(older);
    const before = await older.look((seen) => seen.runs.some((run) => run.state === "stopped"));
    e.ok("turn.typing.stopped", { turnId, itemId, taskId, count: 16, unsure: true });
    const seen = await details(older, (got) => got.calls.some((call) => !!call.typing));
    expect(seen.thrown).toEqual([]);
    expect(seen.calls).toMatchObject([{ typing: "Typing stopped after at least 16 characters." }]);
    expect((await older.look(() => true)).runs).toEqual(before.runs);
  });

  it("#6463: offers the task and Always allow without the yes for one run, and its yes is the task's", async () => {
    const dir = release(tag, commit);
    const e = engine();
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    const asks = (requestId: string) => {
      e.ok("message.send", { taskId, text: "Look at the screen" }, Date.now());
      const turnId = e.turns(taskId).at(-1)!.id;
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      e.ok("turn.request", {
        ...{ turnId, requestId, kind: "approval", prompt: "Ada wants to use this Mac" },
        options: [
          { id: ALLOW_RUN, label: "Allow for this run" },
          { id: "allow_once", label: "Allow for this task" },
          { id: "always_allow", label: "Always allow" },
        ],
        ...{ status: "open", action: { kind: "access", computer: "consent" } },
      });
      return turnId;
    };
    const request = (id: string) =>
      e
        .record()
        .snapshot(taskId)
        .requests.find((each) => each.id === id);
    const first = asks("look-1");
    const { port } = await serve(e.record());
    const older = await app(dir, port, taskId);
    await holding(older);
    const offers = async (count: number) => {
      let last: string[] = [];
      await vi.waitFor(async () => {
        const seen = (await older.ask("cards none")) as {
          cards: { offers: string[] }[];
          thrown: string[];
        };
        expect(seen.thrown).toEqual([]);
        expect(seen.cards).toHaveLength(count);
        last = seen.cards.at(-1)!.offers;
      }, 5000);
      return last;
    };
    expect(await offers(1)).toEqual(["allow-once", "allow-always"]);
    expect(await older.ask("approve allow-once")).toEqual({ approved: "allow-once", thrown: [] });
    expect(request("look-1")).toMatchObject({ answer: { optionId: "allow_once" } });
    e.ok("turn.end", { turnId: first, status: "finished" });

    // A yes for one run, given in another app, reaches it without an error.
    const second = asks("look-2");
    await offers(2);
    e.ok("request.answer", {
      ...{ turnId: second, requestId: "look-2", answer: { optionId: ALLOW_RUN } },
    });
    e.ok("turn.end", { turnId: second, status: "finished" });
    const last = e.record().snapshot(taskId).messages.at(-1)!.id;
    await older.look((seen) => seen.history.includes(last));
    await offers(2);
    expect(older.errors()).not.toMatch(/TypeError|is not a function/);
  });

  it("#6631: shows a Mac that isn't ready with what to do and the engine's own labels, never Allow", async () => {
    const dir = release(tag, commit);
    const e = engine();
    const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
    e.ok("message.send", { taskId, text: "Look at the screen" }, Date.now());
    const turnId = e.turns(taskId).at(-1)!.id;
    e.ok("turn.begin", { turnId, subscriptionId: "codex" });
    const prompt = macBlockedPrompt("copies", "studio");
    e.ok("turn.request", {
      ...{ turnId, requestId: "check-1", kind: "approval", prompt, status: "open" },
      options: [
        { id: CHECK_AGAIN, label: "Check again" },
        { id: "decline", label: "Not now" },
      ],
      action: { kind: "access", macBlocked: "copies" },
    });
    const { port } = await serve(e.record());
    const older = await app(dir, port, taskId);
    await holding(older);
    await vi.waitFor(async () => {
      const seen = (await older.ask("cards none")) as { cards: unknown[]; thrown: string[] };
      expect(seen.thrown).toEqual([]);
      expect(seen.cards).toEqual([
        expect.objectContaining({ words: prompt, offers: ["Check again", "Not now"] }),
      ]);
    }, 5000);
    expect(await older.ask("choose Check again")).toEqual({ chosen: "Check again", thrown: [] });
    const [request] = e.record().snapshot(taskId).requests;
    expect(request).toMatchObject({ status: "answered", answer: { optionId: CHECK_AGAIN } });
    expect(e.record().view((state) => state.canUseMac("ada", taskId))).toBe(false);
    expect(older.errors()).not.toMatch(/TypeError|is not a function/);
  });
});

// A brief asked for in chat has no routine. Every client must keep the whole reply, including
// when three full briefs exceed the 48 rows a client that understands briefs keeps in history.
describe.each(PINNED)(
  "$tag, reading a brief asked for in an ordinary turn",
  { timeout: 120_000 },
  ({ tag, commit, briefsOnly }) => {
    it("#3539: keeps every brief without a routine as a whole reply, with at most the newest 48 rows", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const publish = (title: string) => {
        // One new piece of work since the last brief, with two sources.
        const planned = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
        e.ok("message.send", { taskId: planned, text: "Plan the week." });
        const work = e.turns(planned)[0]!;
        e.ok("turn.begin", { turnId: work.id, subscriptionId: "codex" });
        e.ok("turn.hand", { turnId: work.id });
        const replyId = randomUUID();
        e.ok("turn.message", {
          turnId: work.id,
          messageId: replyId,
          text: "Planned.",
          whole: true,
        });
        e.ok("turn.end", { turnId: work.id, status: "finished" });

        e.ok("message.send", { taskId, text: "Write me a brief." });
        const turnId = e.turns(taskId).at(-1)!.id;
        e.ok("turn.begin", { turnId, subscriptionId: "codex" });
        e.ok("turn.hand", { turnId });
        const ids = { botId: "ada", taskId, turnId };
        const read = e
          .record()
          .readers()
          ["brief.material"]?.({ ...ids, askedIn: "UTC" });
        if (!read || !("value" in read)) throw new Error("No brief material.");
        const material = read.value as BriefMaterial;
        e.ok("brief.hand", { ...handPayload(material, turnId), botId: "ada" });
        const rows = Array.from({ length: 8 }, (_, i) => ({
          text: `Plan ${i + 1}.`,
          sources: [
            { kind: "task", id: planned },
            { kind: "message", id: replyId },
          ],
        }));
        e.ok("brief.publish", {
          ...ids,
          title,
          sections: { needsYou: rows, today: rows, overnight: rows },
        });
        e.ok("turn.end", { turnId, status: "finished" });
        const message = e.record().snapshot(taskId).messages.at(-1)!;
        expect(message.brief?.checkInId).toBeNull();
        expect(message.text).toContain("## Overnight\n\n- Plan 1. [1, 2]");
        expect(message.text).toContain("Read 1 bot's work since the last brief: 1 task.");
        const kept = rows.map(({ text }) => ({
          text,
          sources: [
            { kind: "task", taskId: planned, botId: "ada" },
            { kind: "message", messageId: replyId, taskId: planned, botId: "ada" },
          ],
          answers: [],
        }));
        return {
          words: { role: "assistant", text: message.text },
          brief: {
            routineId: "",
            title,
            needsYou: kept,
            today: kept,
            overnight: kept,
            read: material.read,
          },
        };
      };
      const replies = ["First", "Second", "Third"].map(publish);
      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await vi.waitFor(
        async () => {
          const seen = (await older.ask("words")) as {
            words: { role: string; text: string }[];
            thrown: string[];
          };
          expect(seen.thrown).toEqual([]);
          expect(seen.words.filter((item) => item.role === "assistant")).toEqual(
            replies.map(({ words }) => words),
          );
        },
        { timeout: 20_000, interval: 50 },
      );
      const kept = await older.ask("briefs");
      expect(kept.thrown).toEqual([]);
      expect(kept.briefs).toEqual(
        replies.map(({ brief }, i) => {
          if (!briefsOnly) return { brief: null, cut: [] };
          if (i > 0) return { brief, cut: [] };
          return {
            brief: { ...brief, needsYou: [], today: [], overnight: [] },
            cut: expect.arrayContaining(["routineBrief.needsYou[8<]"]),
          };
        }),
      );
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

describe.each(PINNED)(
  "$tag, reading subscription limits",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3609: reads both percentages and their resets after a partial update", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const clock = manualClock();
      clock.advance(Date.parse("2026-12-07T19:00:00Z"));
      const primary = {
        id: "primary",
        usedPercent: 10,
        windowMinutes: 300,
        resetsAt: "2026-12-07T20:00:00Z",
      };
      const secondary = {
        id: "secondary",
        usedPercent: 40,
        windowMinutes: 10080,
        resetsAt: "2026-12-12T20:00:00Z",
      };
      const report = (windows: (typeof primary)[]) =>
        e.ok("subscription.limits", { subscriptionId: "codex", limits: { windows } }, clock.now());
      const firstAt = clock.now();
      report([primary, secondary]);
      clock.advance(100);
      const updatedAt = clock.now();
      report([{ ...primary, usedPercent: 12.5 }]);
      clock.advance(100);
      report([{ ...primary, usedPercent: 12.5, resetsAt: "2026-12-07T21:00:00+01:00" }]);
      const { port } = await serve(e.record(), { clock });
      const older = await app(dir, port, taskId);
      expect((await holding(older)).thrown).toEqual([]);
      const { windows, providers } = await older.ask("limits");
      expect(windows).toEqual([
        {
          ...primary,
          usedPercent: 12.5,
          recordedAt: updatedAt,
          reading: { value: 12.5, unit: "percent" },
        },
        { ...secondary, recordedAt: firstAt, reading: { value: 40, unit: "percent" } },
      ]);
      expect(providers).toContainEqual(
        expect.objectContaining({
          account: "codex:codex",
          windows: [
            { label: "5-hour", usedPercent: 12.5, resetAt: Date.parse(primary.resetsAt) },
            { label: "Weekly", usedPercent: 40, resetAt: Date.parse(secondary.resetsAt) },
          ],
        }),
      );
    });
  },
);

describe.each(PINNED)(
  "$tag, following the chat of a routine while its computer was away",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3612: shows the original system text when a routine misses a run and on reopening", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const made = e.ok("checkin.create", {
        botId: "ada",
        name: "A_B",
        text: "Write my brief.",
        schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "America/New_York" },
        purpose: "brief",
        reads: [{ kind: "overnight" }],
        deliver: { chat: true, phone: false },
        target: "one-task",
        taskId,
      }).events[0]?.payload.checkIn as { id: string; nextRunAt: number };
      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      const initial = await older.look((seen) => seen.status === "ready");
      expect(initial.history).toEqual([]);
      const { id: checkInId, nextRunAt: slot } = made;
      e.ok("checkin.fire", { checkInId, slot }, slot + 3_600_000);
      const [missed] = e.record().snapshot(taskId).messages;
      expect(missed?.missedRun).toMatchObject({
        dueAt: slot,
        name: "A_B",
        wallAt: expect.any(Number),
      });
      const check = async (reader: typeof older) => {
        await reader.look((seen) => seen.history.includes(missed!.id));
        expect(await reader.ask("words")).toEqual({
          words: [{ role: "system", text: missed!.text }],
          thrown: [],
        });
      };
      await check(older);
      await check(await app(dir, port, taskId));
    });
  },
);

// No release knows a bot team (#4322): one made, changed and removed while an app is connected
// changes nothing it holds, and the lead's task goes on as any other.
describe.each(PINNED)(
  "$tag, connected while a bot team is made, changed and removed",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4322: keeps its bots and tasks as they are, throws nothing, and goes on with the lead's task", async () => {
      const dir = release(tag, commit);
      const e = engine();
      addBot(e.path, "bo", "codex");
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      const before = await holding(older);
      const members = [
        { botId: "ada", role: "Plans" },
        { botId: "bo", role: "Digs" },
      ];
      const made = { name: "Garden", goal: "Grow beans.", leadBotId: "ada", members };
      const teamId = e.ok("botTeam.create", made).receipt.made[0];
      e.ok("botTeam.update", { teamId, revision: 1, goal: "Grow peas." });
      e.ok("botTeam.remove", { teamId });
      e.ok("botTeam.restore", { teamId });
      // The message comes after all of it: once it is drawn, the app was sent whatever a team sends.
      e.ok("message.send", { taskId, text: "Plan the beds" });
      const sent = e.record().snapshot(taskId).messages[0]!.id;
      await older.look((seen) => [...seen.history, ...seen.outbox].includes(sent));
      const { state } = (await older.ask("state")) as { state: Held };
      expect(state).toEqual({ ...before, tasks: state.tasks });
      expect(state.tasks.ada).toContain(taskId);
      expect(state.thrown).toEqual([]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });

    it("#4322: shows a bot team's chat as a task of its lead, with the word of a run that didn't finish, and sends there", async () => {
      const dir = release(tag, commit);
      const e = engine();
      addBot(e.path, "bo", "codex");
      const members = [{ botId: "ada" }, { botId: "bo" }];
      const made = e.ok("botTeam.create", { name: "Garden", leadBotId: "ada", members });
      const chat = e.ok("botTeam.chat", { teamId: made.receipt.made[0] }).receipt.made[0]!;
      e.ok("message.send", { taskId: chat, text: "Plan the beds" });
      const lead = e.turns(chat)[0]!.id;
      e.ok("turn.begin", { turnId: lead, subscriptionId: "codex" });
      const [asked] = e.ok("task.start", {
        botId: "bo",
        text: "Which soil?",
        startedBy: { botId: "ada", taskId: chat, turnId: lead, tool: "message_bot" },
        replyBack: true,
      }).receipt.made;
      e.ok("turn.end", { turnId: lead, status: "finished" });
      const { port } = await serve(e.record());
      const older = await app(dir, port, chat);
      await older.look((seen) => seen.runs.length === 1);
      e.stopOnLimit(e.turns(asked!)[0]!.id);
      const word = e.record().snapshot(chat).messages.at(-1)!;
      expect(word.unfinished).toEqual({ kind: "run-unfinished" });
      await older.look((seen) => [...seen.history, ...seen.outbox].includes(word.id));
      expect(((await older.ask("state")) as { state: Held }).state.tasks.ada).toContain(chat);
      const { sent } = (await older.ask("send And the beans?")) as { sent?: { messageId: string } };
      expect(e.record().snapshot(chat).messages.at(-1)).toMatchObject({
        id: sent?.messageId,
        text: "And the beans?",
      });
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });

    it("#4322: shows a bot team's open chat, and a bot's task it started, as ordinary tasks, and sends there", async () => {
      const dir = release(tag, commit);
      const e = engine();
      addBot(e.path, "bo", "codex");
      const members = [{ botId: "ada" }, { botId: "bo" }];
      const team = { name: "Garden", leadBotId: "ada", members, route: "open" };
      const teamId = e.ok("botTeam.create", team).receipt.made[0];
      const chat = e.ok("botTeam.chat", { teamId }).receipt.made[0]!;
      e.ok("message.send", { taskId: chat, text: "Plan the beds" });
      const lead = e.turns(chat)[0]!.id;
      e.ok("turn.begin", { turnId: lead, subscriptionId: "codex" });
      const [asked] = e.ok("task.start", {
        botId: "bo",
        text: "Which soil?",
        startedBy: { botId: "ada", taskId: chat, turnId: lead, tool: "message_bot" },
        replyBack: true,
      }).receipt.made;
      const line = e.record().snapshot(asked!).messages.at(-1)!;
      expect(line.chatGiven).toMatchObject({ messages: 1 });
      const { port } = await serve(e.record());
      for (const taskId of [chat, asked!]) {
        const older = await app(dir, port, taskId);
        const all = e.record().snapshot(taskId).messages;
        const last = taskId === chat ? all[0]! : line;
        await older.look((seen) => [...seen.history, ...seen.outbox].includes(last.id));
        const { words } = (await older.ask("words")) as { words: { role: string; text: string }[] };
        expect(words.at(-1)).toEqual({
          role: last.role === "system" ? "system" : "user",
          text: last.text,
        });
        const { sent } = (await older.ask("send And the beans?")) as {
          sent?: { messageId: string };
        };
        expect(e.record().snapshot(taskId).messages.at(-1)).toMatchObject({
          ...{ id: sent?.messageId, text: "And the beans?" },
        });
        expect(older.errors()).not.toMatch(/TypeError|is not a function/);
      }
    });
  },
);

// A bot's change of a setting keeps its sentence as the message's text and the change beside it
// (#3873), so a released app shows the sentence as it is, with no Undo.
describe.each(PINNED)(
  "$tag, following a chat where its bot changed a setting",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#3873: shows the whole sentence of a bot's setting change", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const home = realpathSync(tempDir("work-home-"));
      const work = String(
        e.ok("subscription.add", { agent: "codex", name: "Work", home }).receipt.made[0],
      );
      const { port } = await serve(e.record());
      const older = await app(dir, port, taskId);
      await older.look((seen) => seen.status === "ready");
      e.ok("message.send", { taskId, text: "Start new Codex bots on Work." });
      const turnId = e.turns(taskId)[0]!.id;
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      e.ok("setting.change.bot", {
        botId: "ada",
        taskId,
        turnId,
        setting: "new-bots-start",
        of: "codex",
        to: work,
      });
      const changed = e.record().snapshot(taskId).messages.at(-1);
      expect(changed?.change).toMatchObject({ to: work });
      // The line of a computer's rename is of the same kind, with what the app called it beside it.
      e.ok("computer.renamed.bot", {
        ...{ botId: "ada", taskId, app: "local", computer: "home-1" },
        ...{ from: { name: "mini-2", called: null }, to: { name: "Office", called: "Office" } },
      });
      const renamed = e.record().snapshot(taskId).messages.at(-1);
      // An add's lines are plain ones of the engine's. The one that says it goes on is seen, then goes
      // as the one that says how it ended takes its place.
      e.ok("computer.add.goes-on.bot", { botId: "ada", taskId, name: "mini-2" });
      const goesOn = e.record().snapshot(taskId).messages.at(-1)!;
      expect(goesOn.text).toBe("mini-2 is still being added. How it ends will show here.");
      await older.look((seen) => seen.history.includes(goesOn.id));
      const text = "Ada added mini-2. It's connected and has 3 bots.";
      e.ok("computer.add.ended.bot", { botId: "ada", taskId, text, goesOn: goesOn.id });
      const added = e.record().snapshot(taskId).messages.at(-1);
      await older.look((seen) => !seen.history.includes(goesOn.id));
      expect(renamed?.text).toBe("Ada renamed mini-2 to Office.");
      await older.look((seen) =>
        [changed, renamed, added].every((each) => seen.history.includes(each!.id)),
      );
      const seen = (await older.ask("words")) as { words: { role: string }[]; thrown: string[] };
      expect(seen.thrown).toEqual([]);
      expect(seen.words.filter(({ role }) => role === "system")).toEqual([
        { role: "system", text: changed!.text },
        { role: "system", text: renamed!.text },
        { role: "system", text },
      ]);
    });
  },
);

// A release from before `fromBot` names a found message only by its role and the bot whose task it
// is in, and opens it under that bot. The brief of a task a bot started is sent as that bot's own
// words, so it names that bot (#4355). A message another bot sent stays under the task it is in,
// so it still opens there, and the release names it as the person's, as it did before.
describe.each(PINNED)(
  "$tag, searching the messages of tasks a bot started",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4355: names the bot as the sender of the brief of a task it started", async () => {
      const dir = release(tag, commit);
      const e = engine();
      addBot(e.path, "bo", "codex");
      const own = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      const startedBy = { botId: "ada", taskId: own };
      const start = (botId: string, text: string) => {
        const { events } = e.ok("task.start", { botId, text, startedBy });
        const sent = events.find((event) => event.kind === "message.sent");
        return { taskId: String(events[0]?.taskId), messageId: String(sent?.payload.messageId) };
      };
      const brief = start("ada", "Prune the ferns");
      const toBo = start("bo", "Water the ferns");
      const { port } = await serve(e.record());
      const older = await app(dir, port, own);
      for (let tries = 0; ; tries++) {
        const { tasks } = ((await older.ask("state")) as { state: Held }).state;
        if (tasks.ada?.includes(brief.taskId) && tasks.bo?.includes(toBo.taskId)) break;
        if (tries > 200) throw new Error(`Never listed: ${JSON.stringify(tasks)}`);
        await new Promise((done) => setTimeout(done, 25));
      }
      const found = (await older.ask("search ferns")) as {
        hits: { messageId: string; botId: string; role: string }[];
        thrown: string[];
      };
      expect(found.thrown).toEqual([]);
      expect(found.hits).toHaveLength(2);
      expect(found.hits).toEqual(
        expect.arrayContaining([
          { messageId: brief.messageId, botId: "ada", role: "assistant" },
          { messageId: toBo.messageId, botId: "bo", role: "user" },
        ]),
      );
    });
  },
);

// A bot at its weekly limit refuses a person's new message, with its kind and words (#4659). A
// release from before the limit knows no such kind: its send is refused with the words, which it
// shows as any refusal's, and its outbox lets go of the message, so the composer gives back what was
// typed. The engine keeps nothing of it.
describe.each(PINNED)(
  "$tag, sending to a bot at its weekly limit",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4659: an older app's refused send shows the reason and keeps what was typed", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const clock = manualClock();
      // A Wednesday noon: the week the run ends in is the one the send comes in.
      clock.advance(Date.parse("2026-12-09T12:00:00Z"));
      const taskId = String(e.ok("task.create", { botId: "ada" }, clock.now()).events[0]?.taskId);
      const weekLimit = { tokens: 1000, pause: true, once: false };
      e.ok("bot.update", { botId: "ada", weekLimit }, clock.now());
      e.ok("message.send", { taskId, text: "Go" }, clock.now());
      const turnId = e.turns(taskId)[0]!.id;
      e.ok("turn.begin", { turnId, subscriptionId: "codex" }, clock.now());
      const tokens = { read: 600, reread: 300, written: 100 };
      const usage = [{ of: "turn", count: { tokens }, conversation: null }];
      e.ok("turn.end", { turnId, status: "finished", usage }, clock.now());
      const { port } = await serve(e.record(), { clock });
      const older = await app(dir, port, taskId);
      const before = await older.look((seen) => seen.runs.length === 1);
      clock.advance(1000);

      const answered = (await older.ask("send One more thing")) as { error?: string };
      expect(answered.error).toBe(
        "Ada has used its 1,000 tokens this week. New work can start on Monday.",
      );
      const after = await older.look(() => true);
      expect(after.history).toEqual(before.history);
      expect(after.outbox).toEqual([]);
      expect(
        e
          .record()
          .snapshot(taskId)
          .messages.map((message) => message.text),
      ).toEqual(["Go"]);
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);

// A task whose own yes to the engine's Mac stands (#4657) says so in its row of the list
// (`mayUseMac`): an app from before that lists, opens and draws the task as any other.
describe.each(PINNED)(
  "$tag, listing a task that may use the Mac already",
  { timeout: 120_000 },
  ({ tag, commit }) => {
    it("#4657: lists and opens it as before, holds nothing of the yes, and throws nothing", async () => {
      const dir = release(tag, commit);
      const e = engine();
      const taskId = String(e.ok("task.create", { botId: "ada" }).events[0]?.taskId);
      e.ok("message.send", { taskId, text: "Water the ferns" });
      e.ok("computer.permission", { botId: "ada", taskId, on: true });
      // An engine with a Mac to use, as far as the list goes.
      const tools = { computer: {}, listening() {} } as unknown as ToolEndpoint;
      const { port } = await serve(e.record(), { tools });
      const now = await owner(port);
      now.send({ t: "follow", stream: "shell" });
      for (;;) {
        const frame = await now.next();
        if (frame.t !== "shell") continue;
        expect(frame.tasks).toMatchObject([{ id: taskId, mayUseMac: true }]);
        break;
      }
      const older = await app(dir, port, taskId);
      const held = await holding(older);
      expect(held.thrown).toEqual([]);
      expect(held.tasks.ada).toEqual([taskId]);
      const message = e.record().snapshot(taskId).messages[0]!.id;
      await older.look((seen) => seen.history.concat(seen.outbox).includes(message));
      expect(older.errors()).not.toMatch(/TypeError|is not a function/);
    });
  },
);
