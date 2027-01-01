// A turn whose input never went to its agent carries on after the engine restarts, once, in its
// place in its task's lane; one whose input may have gone ends stopped, as before. The cuts are
// real: an engine of its own process, killed by its handle at each point (`resume-child.ts`).
import { spawn } from "node:child_process";
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  carriedOnLine,
  openRecord,
  SESSION_OPEN_WAIT_MS,
  startEngine,
  TICK_MS,
  TURN_LIMIT_CHECK_MS,
  type StartEngineOptions,
} from "../src/index.ts";
import { ACTIVATION_LOOK_MS, mayRunWork } from "../src/activation.ts";
import { askControl } from "../src/control.ts";
import { SWITCH_FILE } from "../src/record-copy.ts";
import { retireSwitch, writeSwitch } from "../src/record-switch.ts";
import { openDatabase, SCHEMA_VERSION } from "../src/schema.ts";
import { AWAKE_WAIT_MS } from "../src/turns/awake.ts";
import { HISTORY_OPEN } from "../src/turns/handoff.ts";
import { MAX_RECOVERIES } from "../src/turns/recovery.ts";
import { processStartedAt, UPDATE_LOCK } from "../src/update.ts";
import { addPerson, BEFORE_LAST_MIGRATION } from "./helpers.ts";
import { manualClock, owner, SECRET, until, type Frame, type Peer } from "./socket.ts";

const CHILD = fileURLToPath(new URL("./resume-child.ts", import.meta.url));
const ENV = { ENGINE_TEST: "yes" };

const say = (text: string): ScriptStep[] => [{ type: "say", pieces: [text] }];

/**
 * The scripted agent as the bots' `codex`, counting the sessions it opened and turns it started;
 * `open`, when given, is waited on before a session opens, and `sessionId` names its conversation.
 */
function scripted(
  turns: (readonly ScriptStep[])[],
  open?: () => Promise<void>,
  sessionId?: string,
) {
  // A pause ends once everything already under way has run.
  const clock = { sleep: () => new Promise<void>((wake) => setImmediate(wake)) };
  const agent = new ScriptedAgent({
    turns,
    clock,
    ...(sessionId === undefined ? {} : { sessionId }),
  });
  const counts = { opened: 0, started: 0 };
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    async openSession(input) {
      counts.opened += 1;
      await open?.();
      const session = await agent.openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => ((counts.started += 1), session.startTurn(turn)),
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  return { agent, counts, agents: new Map([["codex", adapter]]) };
}

async function start(
  home: string,
  agents: ReadonlyMap<string, AgentAdapter>,
  more: Partial<StartEngineOptions> = {},
) {
  const engine = await startEngine({ home, ownerSecret: SECRET, agents, env: ENV, ...more });
  onTestFinished(() => engine.close());
  return engine;
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result).toMatchObject({ ok: true });
  return result;
}

/** A home with a ready bot and a task of it, made by an engine that then closed. */
async function seeded(): Promise<{ home: string; taskId: string; botId: string }> {
  const home = join(tempDir("res-"), "h");
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: scripted([]).agents,
    env: ENV,
  });
  const peer = await owner(engine.port);
  peer.send({ t: "follow", stream: "shell" });
  const { made } = await command(peer, "bot.create", {
    name: "Ada",
    job: "Helps.",
    agent: "codex",
  });
  const botId = (made as string[])[0] as string;
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  const task = await command(peer, "task.create", { botId, title: "Plan" });
  const taskId = (task.made as string[])[0] as string;
  await engine.close();
  return { home, taskId, botId };
}

/** Messages put in the task's queue while no engine runs, as a client's are, in order, at `at`. */
function queued(home: string, taskId: string, texts: string[], at = Date.now()): void {
  const record = openRecord(join(home, "record.sqlite"));
  try {
    for (const text of texts) {
      record.commit({
        id: `queued-${++ids}`,
        kind: "message.send",
        payload: { taskId, text },
        at,
      });
    }
  } finally {
    record.close();
  }
}

/** An engine of its own process, killed by its handle at `cut` (`resume-child.ts`). */
async function cutAt(home: string, cut: "taken" | "opening" | "giving" | "afresh"): Promise<void> {
  const child = spawn(process.execPath, [CHILD, home, cut], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  // Never left running, whatever the test met.
  onTestFinished(
    () => void (child.exitCode === null && child.signalCode === null && child.kill("SIGKILL")),
  );
  await new Promise<void>((resolve) => {
    let said = "";
    child.stdout.on("data", (chunk: Buffer) => {
      said += chunk.toString("utf8");
      if (said.includes("cut\n")) resolve();
    });
  });
  child.kill("SIGKILL");
  await ended;
}

interface Kept {
  turns: { id: string; status: string; failure_kind: string | null }[];
  starts: { effect_id: string; turn: string; status: string; rowid: number }[];
  attempts: { turn_id: string; generation: number; phase: string; recovered_at: number | null }[];
  people: { text: string }[];
  bots: { text: string }[];
  lines: { text: string }[];
}

/** What the home's record keeps, read while no engine holds it. */
function kept(home: string): Kept {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    const all = (sql: string) => db.prepare(sql).all() as never;
    return {
      turns: all("SELECT id, status, failure_kind FROM turns ORDER BY rowid"),
      starts: all(
        `SELECT effect_id, json_extract(payload_json, '$.turnId') AS turn, status, rowid
         FROM effects WHERE kind = 'turn.start' ORDER BY rowid`,
      ),
      attempts: all(
        "SELECT turn_id, generation, phase, recovered_at FROM turn_attempts ORDER BY turn_id, generation",
      ),
      people: all("SELECT text FROM messages WHERE role = 'person' ORDER BY ordinal"),
      bots: all("SELECT text FROM messages WHERE role = 'bot' ORDER BY ordinal"),
      lines: all("SELECT text FROM messages WHERE role = 'system' ORDER BY ordinal"),
    };
  } finally {
    db.close();
  }
}

/** The task's snapshot once `done` holds of it, as its follower is told. */
async function shownWhen(
  engine: { port: number },
  taskId: string,
  done: (shown: Frame) => boolean,
): Promise<Frame> {
  const peer = await owner(engine.port);
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(
      peer,
      (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
    );
    if (done(shown)) return shown;
    await until(peer, (frame) => frame.t === "task.events" && frame.taskId === taskId);
  }
}

/** Waits for the task's turns to be ended, as its follower is told. */
async function allEnded(engine: { port: number }, taskId: string, count: number): Promise<void> {
  const peer = await owner(engine.port);
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(
      peer,
      (frame) => frame.t === "task.snapshot" && frame.taskId === taskId,
    );
    const turns = shown.turns as { status: string }[];
    if (
      turns.length === count &&
      turns.every((turn) => !["queued", "running"].includes(turn.status))
    )
      return;
    await until(peer, (frame) => frame.t === "task.events" && frame.taskId === taskId);
  }
}

describe("a restart after the engine was killed", () => {
  for (const [handoff, receipt] of [
    ["here", "missing"],
    ["task", "missing"],
    ["here", "running"],
    ["here", "completed"],
    ["background", "completed"],
  ] as const) {
    it(`F-587: resumes only the task after a committed ${handoff} start with its receipt ${receipt}`, async () => {
      const { home, taskId, botId } = await seeded();
      queued(home, taskId, ["Have a task write the report."]);
      await cutAt(home, "giving");
      const turnId = kept(home).turns[0]!.id;
      // What survived on disk: the program had its input and the tool committed the start,
      // but the engine never got to end the calling turn.
      const record = openRecord(join(home, "record.sqlite"));
      let child: string;
      try {
        const result = record.commit({
          id: "start-report",
          kind: "task.start",
          payload: {
            botId,
            ...(handoff !== "background" && { handoff }),
            text: "Write the report.",
            startedBy: { botId, taskId, turnId, tool: "start_task" },
          },
          at: Date.now(),
        });
        expect(result.receipt.status).toBe("accepted");
        child = String(result.events[0]!.taskId);
        if (receipt !== "missing") {
          const item = record.commit({
            id: "start-item",
            kind: "turn.item",
            payload: {
              turnId,
              itemId: "call",
              kind: "tool_call",
              title: "start_task",
              engineTool: "start_task",
              status: receipt,
              ...(receipt === "completed" && { startedTaskId: child }),
            },
            at: Date.now(),
          });
          expect(item.receipt.status).toBe("accepted");
        }
      } finally {
        record.close();
      }
      const again = scripted([say("Report ready.")]);
      const engine = await start(home, again.agents);
      await allEnded(engine, child, 1);
      await engine.close();
      expect(again.agent.started.map((turn) => turn.text)).toEqual(["Write the report."]);
      const after = openRecord(join(home, "record.sqlite"));
      try {
        const source = after.snapshot(taskId);
        expect(source.turns).toMatchObject([
          { status: handoff === "background" ? "stopped" : "finished" },
        ]);
        // What the restart did to the calling turn: a turn its handoff finished says nothing of a
        // restart; one that went on after a background start is work whose outcome is unknown,
        // its start no action left open.
        if (handoff === "background") {
          expect(source.turns[0]).toMatchObject({
            failureKind: "engine-restarted",
            recovery: { outcome: "unknown" },
          });
          expect(source.turns[0]!.recovery).not.toHaveProperty("action");
        } else {
          expect(source.turns[0]).not.toHaveProperty("recovery");
          expect(source.turns[0]!.failureKind).toBeNull();
        }
        expect(source.items).toMatchObject([{ status: "completed", startedTaskId: child }]);
        if (receipt !== "missing") expect(source.items[0]!.id).toBe("call");
        expect(
          source.messages
            .filter((message) => message.role === "bot")
            .map((message) => message.text),
        ).toEqual(handoff === "here" ? ["Report ready."] : []);
      } finally {
        after.close();
      }
    }, 30_000);
  }

  it.each([
    ["a question", ["Which quarter?"]],
    ["a question and then the next one", ["Which quarter?", "Which year?"]],
  ])(
    "#9466: work a chat handed to a new task comes back once the person answers %s that a restart left open",
    async (_, questions) => {
      const { home, taskId } = await seeded();
      const asks = (prompt: string): ScriptStep[] => [
        { type: "ask", id: "q", kind: "question", prompt },
      ];
      const hands: ScriptStep = {
        ...{ type: "tool", id: "start", tool: "start_task" },
        input: { handoff: "here", message: "Write the report." },
      };
      // A session plays its scripts from the first: the chat's, then the new task's.
      const sessions = [[[hands]], [asks(questions[0]!)]].map((turns) => scripted(turns).agents);
      const codex = sessions[0]!.get("codex")!;
      const each: AgentAdapter = {
        kind: codex.kind,
        capabilities: () => codex.capabilities(),
        openSession: (input) => sessions.shift()!.get("codex")!.openSession(input),
      };
      let engine = await start(home, new Map([["codex", each]]));
      let peer = await owner(engine.port);
      const look = async (id: string) => {
        peer.send({ t: "follow", stream: "task", taskId: id });
        const shown = await until(peer, (frame) => frame.t === "task.snapshot");
        peer.send({ t: "unfollow", stream: "task", taskId: id });
        return shown as Record<"items" | "messages" | "requests" | "turns", Frame[]>;
      };
      await command(peer, "message.send", { taskId, text: "Have a task write the report." });
      await allEnded(engine, taskId, 1);
      const child = String((await look(taskId)).items[0]!.startedTaskId);

      const part = (text: string): ScriptStep => ({
        ...{ type: "say", pieces: [text], responseId: "r" },
      });
      const report = [part("Report ready."), part("It has 3 pages.")];
      for (const [at, prompt] of questions.entries()) {
        const { turnId, id: requestId } = await vi.waitFor(async () => {
          const open = (await look(child)).requests.find(({ status }) => status === "open");
          expect(open).toMatchObject({ prompt });
          return open!;
        });
        await engine.close();
        const next = questions[at + 1];
        engine = await start(home, scripted([next ? asks(next) : report]).agents);
        peer = await owner(engine.port);
        await command(peer, "request.answer", { turnId, requestId, answer: { text: "The last." } });
      }
      await allEnded(engine, child, questions.length + 1);

      const source = await look(taskId);
      expect(source.turns).toHaveLength(1);
      expect(source.messages.slice(1)).toMatchObject([
        { role: "bot", text: "Report ready.\n\nIt has 3 pages.", fromTask: child },
      ]);
    },
    30_000,
  );

  it("#9466: of two questions a restart left open, only the run of the last answer brings the work back", async () => {
    const { home, taskId } = await seeded();
    const hands: ScriptStep = {
      ...{ type: "tool", id: "start", tool: "start_task" },
      input: { handoff: "here", message: "Write the report." },
    };
    const asks: ScriptStep = { type: "ask", id: "q1", kind: "question", prompt: "Which quarter?" };
    const sessions = [[[hands]], [[asks]]].map((turns) => scripted(turns).agents.get("codex")!);
    const codex = sessions[0]!;
    const each: AgentAdapter = {
      kind: codex.kind,
      capabilities: () => codex.capabilities(),
      openSession: async (input) => {
        const session = await sessions.shift()!.openSession(input);
        const subscribe = session.subscribe.bind(session);
        // A program asks the parts of one question together.
        session.subscribe = (listener) =>
          subscribe((event) => {
            listener(event);
            if (event.type === "request" && event.status === "open")
              listener({ ...event, id: "q2", prompt: "Which year?" });
          });
        return session;
      },
    };
    let engine = await start(home, new Map([["codex", each]]));
    let peer = await owner(engine.port);
    const look = async (id: string) => {
      peer.send({ t: "follow", stream: "task", taskId: id });
      const shown = await until(peer, (frame) => frame.t === "task.snapshot");
      peer.send({ t: "unfollow", stream: "task", taskId: id });
      return shown as Record<"items" | "messages" | "requests", Frame[]>;
    };
    await command(peer, "message.send", { taskId, text: "Have a task write the report." });
    await allEnded(engine, taskId, 1);
    const child = String((await look(taskId)).items[0]!.startedTaskId);
    const open = await vi.waitFor(async () => {
      const found = (await look(child)).requests.filter(({ status }) => status === "open");
      expect(found).toHaveLength(2);
      return found;
    });
    await engine.close();
    const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
    // The run of the first answer waits until the second is given too.
    const both = Promise.withResolvers<void>();
    const answers = scripted([[say("Noted.")], [say("Report ready.")]], () => both.promise);
    engine = await start(home, answers.agents);
    peer = await owner(engine.port);
    await Promise.all(
      open.map(({ turnId, id: requestId }) =>
        command(peer, "request.answer", { turnId, requestId, answer: { text: "The last." } }),
      ),
    );
    both.resolve();
    await allEnded(engine, child, 3);
    expect((await look(taskId)).messages.slice(1)).toMatchObject([
      { role: "bot", text: "Report ready.", fromTask: child },
    ]);
  }, 30_000);

  for (const cut of ["taken", "opening"] as const) {
    it(`with the turn's input never given (${cut}): runs it once, in its place ahead of the next, on the same start`, async () => {
      const { home, taskId } = await seeded();
      queued(home, taskId, ["First", "Second"]);
      const before = kept(home).starts;
      await cutAt(home, cut);
      const left = kept(home);
      const [first, second] = left.turns;
      // As the kill left it: the first turn's start taken, the second still waiting behind it.
      expect(left.starts.map((each) => each.status)).toEqual(["running", "pending"]);
      expect(first?.status).toBe(cut === "taken" ? "queued" : "running");
      expect(left.attempts.map((each) => each.phase)).toEqual(cut === "taken" ? [] : ["claimed"]);

      const again = scripted([say("First back"), say("Second back")]);
      const engine = await start(home, again.agents);
      await allEnded(engine, taskId, 2);
      await engine.close();
      const after = kept(home);
      // Once each, the first first, from the same start in the same place: no other was queued.
      expect(again.agent.started.map((turn) => turn.text)).toEqual(["First", "Second"]);
      expect(after.turns.map((turn) => turn.status)).toEqual(["finished", "finished"]);
      // A settled start's payload is cleared: its row, in the same order, is what was queued.
      expect(after.starts.map((each) => [each.effect_id, each.rowid, each.status])).toEqual(
        before.map((each) => [each.effect_id, each.rowid, "succeeded"]),
      );
      // One message from the person each, and one answer each.
      expect(after.people.map((each) => each.text)).toEqual(["First", "Second"]);
      expect(after.bots.map((each) => each.text)).toEqual(["First back", "Second back"]);
      // The first turn's attempt the restart put back, and the second's one.
      const of = (turn: string) => after.attempts.filter((each) => each.turn_id === turn);
      expect(of(first!.id).map((each) => [each.generation, each.phase])).toEqual(
        cut === "taken"
          ? [[1, "ended"]]
          : [
              [1, "claimed"],
              [2, "ended"],
            ],
      );
      expect(of(first!.id).at(-1)?.recovered_at).not.toBeNull();
      expect(of(second!.id).map((each) => [each.generation, each.phase])).toEqual([[1, "ended"]]);
    }, 30_000);
  }

  it("with the turn's input being given (its attempt sending): stops it as before, never giving it again, and runs the next", async () => {
    const { home, taskId } = await seeded();
    queued(home, taskId, ["First", "Second"]);
    await cutAt(home, "giving");
    expect(kept(home).attempts.map((each) => each.phase)).toEqual(["sending"]);

    const again = scripted([say("Second back")]);
    const engine = await start(home, again.agents);
    await allEnded(engine, taskId, 2);
    await engine.close();
    const after = kept(home);
    // The child gave the first; this start gives only the second.
    expect(again.agent.started.map((turn) => turn.text)).toEqual(["Second"]);
    expect(after.turns.map((turn) => [turn.status, turn.failure_kind])).toEqual([
      ["stopped", "engine-restarted"],
      ["finished", null],
    ]);
    expect(after.people.map((each) => each.text)).toEqual(["First", "Second"]);
  }, 30_000);

  // Its input not given yet, so the turn goes on; and given, so it ends stopped.
  for (const cut of ["opening", "giving"] as const) {
    it(`#3617: with a team, what was changed in the bot's folder before the cut (${cut}) is told to the owner`, async () => {
      const { home, taskId, botId } = await seeded();
      const db = new DatabaseSync(join(home, "record.sqlite"));
      addPerson(db, "kit", "manager");
      db.close();
      queued(home, taskId, ["First"]);
      await cutAt(home, cut);
      writeFileSync(join(home, "bots", botId, "AGENTS.md"), "Be kind.\n");
      const engine = await start(home, scripted([say("First back")]).agents);
      await allEnded(engine, taskId, 1);
      const peer = await owner(engine.port);
      peer.send({ t: "read", id: "changes", kind: "bot.changes", payload: { botId } });
      const { value } = await until(peer, (frame) => frame.id === "changes");
      expect(value).toMatchObject([{ what: "instructions", run: {} }]);
    }, 30_000);
  }

  it("#5957: a message sent into the run, which had not said it took it, isn't given again", async () => {
    const { home, taskId } = await seeded();
    queued(home, taskId, ["First", "Second"]);
    await cutAt(home, "giving");
    // As the kill leaves a message on its way into the run: given as far as the record can tell,
    // its delivery taken and never answered.
    queued(home, taskId, ["Third"]);
    const db = new DatabaseSync(join(home, "record.sqlite"));
    db.prepare("UPDATE messages SET handed_at = ? WHERE text = 'Third' AND status = 'steered'").run(
      Date.now(),
    );
    const taken = db
      .prepare("UPDATE effects SET status = 'running', attempt_count = 1 WHERE kind = 'turn.steer'")
      .run();
    db.close();
    expect(taken.changes).toBe(1);

    const again = scripted([say("Second back")]);
    const engine = await start(home, again.agents);
    await allEnded(engine, taskId, 3);
    await engine.close();
    expect(kept(home).turns.map((turn) => turn.status)).toEqual(["stopped", "finished", "failed"]);
    // The new conversation is told of both as history, as of any words given before the kill.
    const [history, request] = again.agent.prompts[0]!.split("</task-history>");
    expect(history).toContain(HISTORY_OPEN);
    expect(history).toContain("First");
    expect(history).toContain("Third");
    expect(request?.endsWith("Second")).toBe(true);
    expect(request).not.toContain("Third");
    expect(again.agent.prompts).toHaveLength(1);
  }, 30_000);

  it.each<[string, readonly ScriptStep[], string, string | null]>([
    ["runs it once in a new one, handed what was said", say("Second back"), "finished", null],
    [
      "shows its card when that one is too long as well, and opens no other",
      // It takes the turn first, and only then says so.
      [
        { type: "pause", ms: 1 },
        { type: "end", outcome: "failed", failure: { kind: "other", tooLong: true } },
      ],
      "failed",
      "other",
    ],
  ])(
    "#4332: with its conversation too long and a new one opening: %s",
    async (_, script, status, kind) => {
      const { home, taskId } = await seeded();
      queued(home, taskId, ["First", "Second"]);
      await cutAt(home, "afresh");
      // As the kill left it: the second turn out of the full conversation, its input not given again.
      const left = kept(home);
      expect(left.turns.map((turn) => turn.status)).toEqual(["finished", "running"]);
      const second = left.turns[1]!.id;
      const of = (record: Kept) =>
        record.attempts
          .filter((each) => each.turn_id === second)
          .map((each) => [each.generation, each.phase]);
      expect(of(left)).toEqual([
        [1, "ended"],
        [2, "claimed"],
      ]);

      const again = scripted([script], undefined, "conversation-new");
      const engine = await start(home, again.agents);
      await allEnded(engine, taskId, 2);
      await engine.close();
      const after = kept(home);
      expect(again.counts).toEqual({ opened: 1, started: 1 });
      expect(again.agent.opened[0]).not.toHaveProperty("resumeSessionId");
      expect(again.agent.prompts[0]).toContain("From the child");
      expect(again.agent.prompts[0]?.endsWith("Second")).toBe(true);
      expect(after.turns.map((turn) => [turn.status, turn.failure_kind])).toEqual([
        ["finished", null],
        [status, kind],
      ]);
      // Said only above an answer: never above the card.
      expect(after.lines.map((each) => each.text)).toEqual(
        status === "finished" ? [carriedOnLine("codex")] : [],
      );
      expect(of(after)).toEqual([
        [1, "ended"],
        [2, "claimed"],
        [3, "ended"],
      ]);
      expect(after.people.map((each) => each.text)).toEqual(["First", "Second"]);
    },
    30_000,
  );

  it("with its message marked handed by a steer that never reached the agent, its own turn never given: still runs it once", async () => {
    const { home, taskId } = await seeded();
    queued(home, taskId, ["First"]);
    // As a steer leaves it when its delivery went unanswered: the message marked handed, and a turn
    // of its own queued for it. The mark says nothing of whether this turn's input went.
    const db = new DatabaseSync(join(home, "record.sqlite"));
    db.prepare("UPDATE messages SET handed_at = ? WHERE role = 'person'").run(Date.now());
    db.close();
    await cutAt(home, "taken");
    const again = scripted([say("First back")]);
    const engine = await start(home, again.agents);
    await allEnded(engine, taskId, 1);
    await engine.close();
    expect(again.agent.started.map((turn) => turn.text)).toEqual(["First"]);
    expect(kept(home).turns.map((turn) => turn.status)).toEqual(["finished"]);
  }, 30_000);

  it("before its start was taken: runs it as it was queued", async () => {
    const { home, taskId } = await seeded();
    queued(home, taskId, ["First"]);
    const again = scripted([say("First back")]);
    const engine = await start(home, again.agents);
    await allEnded(engine, taskId, 1);
    await engine.close();
    expect(again.counts.started).toBe(1);
    expect(
      kept(home).attempts.map((each) => [each.generation, each.phase, each.recovered_at]),
    ).toEqual([[1, "ended", null]]);
  }, 30_000);

  it.each([
    ["question", "open", "waiting"],
    ["approval", "closed", "stopped"],
  ] as const)(
    "#6302: a run's %s is %s at the next start, once its engine closed the normal way",
    async (kind, status, task) => {
      const { home, taskId } = await seeded();
      const first = await start(
        home,
        scripted([[{ type: "ask", id: "q1", kind, prompt: "This one?" }]], undefined, "talk-1")
          .agents,
      );
      const peer = await owner(first.port);
      peer.send({ t: "follow", stream: "shell" });
      await command(peer, "message.send", { taskId, text: "Plan the week" });
      await until(
        peer,
        (frame) =>
          frame.t === "shell" &&
          (frame.tasks as Frame[]).some((each) => each.id === taskId && each.status === "waiting"),
      );
      await first.close();

      const { agents, counts } = scripted([say("Thanks")], undefined, "talk-1");
      const again = await start(home, agents);
      await owner(again.port);
      await again.close();
      const record = openRecord(join(home, "record.sqlite"));
      try {
        const shown = record.snapshot(taskId);
        expect(shown.requests).toMatchObject([{ id: "q1", kind, status }]);
        expect(shown.task).toMatchObject({ status: task });
        expect(counts.started).toBe(0);
      } finally {
        record.close();
      }
    },
  );

  it("after its turn ended: gives it nothing again", async () => {
    const { home, taskId } = await seeded();
    queued(home, taskId, ["First"]);
    const first = scripted([say("First back")]);
    const engine = await start(home, first.agents);
    await allEnded(engine, taskId, 1);
    await engine.close();
    const again = scripted([]);
    const next = await start(home, again.agents);
    await allEnded(next, taskId, 1);
    await next.close();
    expect(again.counts).toEqual({ opened: 0, started: 0 });
    expect(kept(home).turns.map((turn) => turn.status)).toEqual(["finished"]);
  }, 30_000);

  it(`killed again during the turn's recovery: goes once more, and after ${MAX_RECOVERIES} restarts in five minutes with nothing to show, stops and waits`, async () => {
    const { home, taskId } = await seeded();
    queued(home, taskId, ["First"]);
    // The first cut, then three more, each during the recovery the one before put back.
    for (let cut = 0; cut <= MAX_RECOVERIES; cut += 1) await cutAt(home, "opening");
    const left = kept(home);
    expect(left.attempts.map((each) => each.generation)).toEqual([1, 2, 3, 4]);
    expect(left.attempts.filter((each) => each.recovered_at !== null)).toHaveLength(MAX_RECOVERIES);

    const again = scripted([say("First back")]);
    const engine = await start(home, again.agents);
    await allEnded(engine, taskId, 1);
    await engine.close();
    // A fourth time would make four restarts with nothing to show: it waits for the person.
    expect(again.counts).toEqual({ opened: 0, started: 0 });
    expect(kept(home).turns.map((turn) => [turn.status, turn.failure_kind])).toEqual([
      ["stopped", "engine-restarted"],
    ]);
  }, 60_000);

  it("killed during the turn's second recovery, within the cap: goes once", async () => {
    const { home, taskId } = await seeded();
    queued(home, taskId, ["First"]);
    await cutAt(home, "opening");
    await cutAt(home, "taken");
    const again = scripted([say("First back")]);
    const engine = await start(home, again.agents);
    await allEnded(engine, taskId, 1);
    await engine.close();
    expect(again.counts.started).toBe(1);
    const after = kept(home);
    expect(after.turns.map((turn) => turn.status)).toEqual(["finished"]);
    expect(after.attempts.map((each) => [each.generation, each.phase])).toEqual([
      [1, "claimed"],
      [2, "queued"],
      [3, "ended"],
    ]);
  }, 30_000);
});

/** A turn that works on and never ends by itself: its command runs on while it asks. */
const WORKS: ScriptStep[] = [
  { type: "work", id: "w1", kind: "command", title: "make", status: "running" },
  { type: "ask", id: "q1", kind: "question", prompt: "Which one?" },
];

/** Commits `kind` to the home's record while no engine runs, as a client would. */
function committed(home: string, kind: string, payload: Frame, at: number): void {
  const record = openRecord(join(home, "record.sqlite"));
  try {
    const done = record.commit({ id: `later-${++ids}`, kind, payload, at });
    expect(done.receipt.status).toBe("accepted");
  } finally {
    record.close();
  }
}

/**
 * A home whose turn began, its session still opening, when its engine was quit: its input never
 * went. The engines run on `clock`.
 */
async function quitWhileOpening(clock: ReturnType<typeof manualClock>, before?: () => void) {
  const { home, taskId, botId } = await seeded();
  let mark!: () => void;
  const opening = new Promise<void>((resolve) => (mark = resolve));
  const first = scripted([], () => (mark(), new Promise<void>(() => {})));
  const engine = await start(home, first.agents, { clock });
  const peer = await owner(engine.port);
  await command(peer, "message.send", { taskId, text: "First" });
  await opening;
  before?.();
  let closed = false;
  const closing = engine.close().then(() => (closed = true));
  while (!closed) {
    clock.advance(SESSION_OPEN_WAIT_MS);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await closing;
  const turnId = kept(home).turns[0]!.id;
  expect(kept(home).attempts.map((each) => each.phase)).toEqual(["claimed"]);
  return { home, taskId, botId, turnId };
}

/**
 * The same after its turn worked `worked` minutes and its computer slept `slept`. `again` starts its
 * engine on a system that answers as `awake` how long it was awake; `pass` lets minutes awake go by.
 */
async function quitAfterSleep(worked: number, slept: number) {
  const timer = manualClock();
  timer.jump(1_000_000);
  let asleep = 0;
  const now = () => timer.now() + asleep;
  const clock = { ...timer, now, elapsed: now, up: now, awake: async () => timer.now() };
  const at = await quitWhileOpening(clock, () => {
    timer.advance(worked * 60_000);
    asleep = slept * 60_000;
  });
  const again = (
    agents: ReadonlyMap<string, AgentAdapter>,
    awake: () => Promise<number | undefined>,
  ) => start(at.home, agents, { clock: { ...clock, awake } });
  const pass = async (minutes: number) => {
    for (let step = 0; step < (minutes * 60_000) / TURN_LIMIT_CHECK_MS; step += 1) {
      timer.advance(TURN_LIMIT_CHECK_MS);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  };
  return { ...at, timer, again, pass };
}

describe("a turn put back by a restart", () => {
  it("#6208: goes on after a sleep the engine closed right after, and keeps the time it worked before", async () => {
    const timer = manualClock();
    timer.jump(1_000_000);
    let asleep = 0;
    const now = () => timer.now() + asleep;
    const clock = { ...timer, now, elapsed: now, up: now, awake: async () => timer.now() };
    const { home, taskId } = await quitWhileOpening(clock, () => {
      timer.advance(47 * 60_000);
      // No check has run since it woke.
      asleep = 8 * 60 * 60_000;
    });
    const again = scripted([WORKS]);
    const engine = await start(home, again.agents, { clock });
    await shownWhen(engine, taskId, (shown) => (shown.items as Frame[]).length === 1);
    expect(again.counts.started).toBe(1);
    for (let step = 0; step < (3 * 60_000) / TURN_LIMIT_CHECK_MS; step += 1) {
      timer.advance(TURN_LIMIT_CHECK_MS);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await allEnded(engine, taskId, 1);
    const ended = await shownWhen(engine, taskId, () => true);
    expect(ended.turns).toMatchObject([{ status: "stopped", stopReason: "limit" }]);
  }, 30_000);

  it("#6208: alone waits to know how long the computer slept: the engine starts, and another chat is answered", async () => {
    const { taskId, botId, timer, again, pass } = await quitAfterSleep(40, 8 * 60);
    const reading = Promise.withResolvers<number | undefined>();
    // Each session plays its agent's script from the start, so each chat has an agent of its own: the
    // first session to open is the other chat's.
    const [here, alone] = [scripted([say("Here")]), scripted([WORKS])];
    const next = [here, alone].map(({ agents }) => agents.get("codex")!);
    const agents = new Map<string, AgentAdapter>([
      ["codex", { ...next[0]!, openSession: (input) => next.shift()!.openSession(input) }],
    ]);
    const engine = await again(agents, () => reading.promise);
    const peer = await owner(engine.port);
    const made = await command(peer, "task.create", { botId, title: "Other" });
    const other = (made.made as string[])[0] as string;
    await command(peer, "message.send", { taskId: other, text: "Hello" });
    await allEnded(engine, other, 1);
    const waiting = await shownWhen(engine, taskId, () => true);
    expect(waiting.turns).toMatchObject([{ status: "running", stopReason: null }]);
    expect([here.counts.started, alone.counts.opened]).toEqual([1, 0]);
    reading.resolve(timer.now());
    await shownWhen(engine, taskId, (shown) => (shown.items as Frame[]).length === 1);
    expect(alone.counts.started).toBe(1);
    await pass(10);
    await allEnded(engine, taskId, 1);
    const ended = await shownWhen(engine, taskId, () => true);
    expect(ended.turns).toMatchObject([{ status: "stopped", stopReason: "limit" }]);
  }, 30_000);

  it("#6208: goes on at once within its limit, and its sleep comes off when that is read later", async () => {
    const { taskId, timer, again, pass } = await quitAfterSleep(30, 15);
    const reading = Promise.withResolvers<number | undefined>();
    const agent = scripted([WORKS]);
    const engine = await again(agent.agents, () => reading.promise);
    await shownWhen(engine, taskId, (shown) => (shown.items as Frame[]).length === 1);
    reading.resolve(timer.now());
    await pass(10);
    const going = await shownWhen(engine, taskId, () => true);
    expect(going.turns).toMatchObject([{ status: "running", stopReason: null }]);
    await pass(10);
    await allEnded(engine, taskId, 1);
    const ended = await shownWhen(engine, taskId, () => true);
    expect(ended.turns).toMatchObject([{ status: "stopped", stopReason: "limit" }]);
    expect(agent.counts.started).toBe(1);
  }, 30_000);

  it.each<[string, () => Promise<number | undefined>]>([
    ["fails", async () => undefined],
    ["never comes", () => new Promise(() => {})],
  ])(
    "#6208: within its limit goes on and stops at it when the reading of the sleep %s",
    async (_, awake) => {
      const { taskId, again, pass } = await quitAfterSleep(30, 15);
      const agent = scripted([WORKS]);
      const engine = await again(agent.agents, awake);
      await shownWhen(engine, taskId, (shown) => (shown.items as Frame[]).length === 1);
      // The sleep counts, as it did before it was ever read.
      await pass(5);
      await allEnded(engine, taskId, 1);
      const ended = await shownWhen(engine, taskId, () => true);
      expect(ended.turns).toMatchObject([{ status: "stopped", stopReason: "limit" }]);
      expect(agent.counts.started).toBe(1);
    },
    30_000,
  );

  it.each<[string, () => Promise<number | undefined>]>([
    ["fails", async () => undefined],
    ["fails late", () => new Promise((resolve) => setTimeout(resolve, 200, undefined))],
    ["never comes", () => new Promise(() => {})],
  ])(
    "#6208: past its limit by the wall clock ends once, as before, when the reading of the sleep %s",
    async (what, awake) => {
      const { home, taskId, timer, again } = await quitAfterSleep(40, 8 * 60);
      const agent = scripted([WORKS]);
      const engine = await again(agent.agents, awake);
      if (what === "never comes") timer.advance(AWAKE_WAIT_MS);
      await allEnded(engine, taskId, 1);
      const ended = await shownWhen(engine, taskId, () => true);
      expect(ended.turns).toMatchObject([
        {
          status: "stopped",
          failureKind: "engine-restarted",
          stopReason: null,
          recovery: { outcome: "not-resumed", reasons: ["time-limit"] },
        },
      ]);
      await engine.close();
      expect(agent.counts.started).toBe(0);
      const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
      const ends = db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'turn.ended'").get();
      db.close();
      expect(ends).toMatchObject({ n: 1 });
    },
    30_000,
  );

  it("#6208: is stopped by a Stop at once while it waits to know how long the computer slept", async () => {
    const { taskId, turnId, again } = await quitAfterSleep(40, 8 * 60);
    const agent = scripted([WORKS]);
    const engine = await again(agent.agents, () => new Promise(() => {}));
    await command(await owner(engine.port), "turn.stop", { turnId });
    await allEnded(engine, taskId, 1);
    const ended = await shownWhen(engine, taskId, () => true);
    expect(ended.turns).toMatchObject([{ status: "stopped", stopReason: null }]);
    expect(agent.counts.started).toBe(0);
  }, 30_000);

  it("#6208: a start that finds no run under way doesn't read how long the computer was awake", async () => {
    const { home } = await seeded();
    let asked = 0;
    const awake = async () => ((asked += 1), 1);
    const engine = await start(home, scripted([]).agents, { clock: { ...manualClock(), awake } });
    await engine.close();
    expect(asked).toBe(0);
  });

  it("keeps the time limit it began with: it stops when that runs out, not later", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId } = await quitWhileOpening(clock);
    // Back two minutes before the 50 minutes from its begin run out.
    clock.jump(48 * 60_000);
    const again = scripted([WORKS]);
    const engine = await start(home, again.agents, { clock });
    await shownWhen(engine, taskId, (shown) => (shown.items as Frame[]).length === 1);
    expect(again.counts.started).toBe(1);
    // Three minutes on: past the limit from its first begin, though not from its restart.
    for (let step = 0; step < (3 * 60_000) / TURN_LIMIT_CHECK_MS; step += 1) {
      clock.advance(TURN_LIMIT_CHECK_MS);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    await allEnded(engine, taskId, 1);
    await engine.close();
    const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
    const turn = db.prepare("SELECT status, stop_reason FROM turns").get();
    db.close();
    expect(turn).toMatchObject({ status: "stopped", stop_reason: "limit" });
  }, 30_000);

  const cases: [
    string,
    (at: { home: string; turnId: string; taskId: string; botId: string }, now: number) => void,
    string | undefined,
  ][] = [
    [
      "Stop pressed before the restart",
      ({ home, turnId }, now) => committed(home, "turn.stop", { turnId }, now),
      "stopped",
    ],
    [
      "its task deleted",
      ({ home, taskId }, now) => committed(home, "task.delete", { taskId }, now),
      undefined,
    ],
    [
      "its task archived, its turn stopped with it",
      ({ home, taskId }, now) => committed(home, "task.archive", { taskId, stop: true }, now),
      "stopped",
    ],
  ];
  for (const [what, change, status] of cases) {
    it(`never goes when ${what}`, async () => {
      const clock = manualClock();
      clock.jump(1_000_000);
      const at = await quitWhileOpening(clock);
      change(at, clock.now());
      const again = scripted([say("Back")]);
      const engine = await start(at.home, again.agents, { clock });
      if (status !== undefined) await allEnded(engine, at.taskId, 1);
      await engine.close();
      expect(again.counts.started).toBe(0);
      expect(kept(at.home).turns.map((turn) => turn.status)).toEqual(
        status === undefined ? [] : [status],
      );
    }, 30_000);
  }

  it("#6726: goes again on the model it was sent for when its bot moved to another before the restart", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId, botId } = await quitWhileOpening(clock);
    committed(home, "bot.update", { botId, model: "another" }, clock.now());
    const again = scripted([say("Back")]);
    const engine = await start(home, again.agents, { clock });
    await allEnded(engine, taskId, 1);
    await engine.close();
    expect(again.counts.started).toBe(1);
    expect(again.agent.opened.map((each) => each.model)).toEqual([undefined]);
    expect(kept(home).turns.map((turn) => turn.status)).toEqual(["finished"]);
  }, 30_000);

  it("#6726: goes on, on the model it was sent for, when its bot moves to another while its session opens", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId, botId } = await quitWhileOpening(clock);
    let reached!: () => void;
    const opening = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const again = scripted([say("Back")], () => (reached(), held));
    const engine = await start(home, again.agents, { clock });
    await opening;
    // Moved while its session opens, after it resumed on the model it was sent for.
    const peer = await owner(engine.port);
    await command(peer, "bot.update", { botId, model: "another" });
    release();
    await allEnded(engine, taskId, 1);
    await engine.close();
    expect(again.counts).toEqual({ opened: 1, started: 1 });
    expect(again.agent.opened.map((each) => each.model)).toEqual([undefined]);
    expect(kept(home).turns.map((turn) => turn.status)).toEqual(["finished"]);
  }, 30_000);

  it("writes its reply under ids of its own attempt, never an earlier attempt's, and is said resumed", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId, turnId } = await quitWhileOpening(clock);
    const again = scripted([say("Back")]);
    const engine = await start(home, again.agents, { clock });
    await allEnded(engine, taskId, 1);
    await engine.close();
    const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
    const replies = db.prepare("SELECT id FROM messages WHERE role = 'bot'").all() as {
      id: string;
    }[];
    const recovery = db.prepare("SELECT recovery_json FROM turns").get() as {
      recovery_json: string;
    };
    db.close();
    expect(replies.map((each) => each.id.startsWith(`${turnId}~2/`))).toEqual([true]);
    expect(JSON.parse(recovery.recovery_json)).toMatchObject({ generation: 2, outcome: "resumed" });
  }, 30_000);

  it("never goes once its time limit ran out while the engine was off", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId } = await quitWhileOpening(clock);
    clock.jump(51 * 60_000);
    const again = scripted([say("Back")]);
    const engine = await start(home, again.agents, { clock });
    await allEnded(engine, taskId, 1);
    await engine.close();
    expect(again.counts).toEqual({ opened: 0, started: 0 });
    expect(kept(home).turns.map((turn) => [turn.status, turn.failure_kind])).toEqual([
      ["stopped", "engine-restarted"],
    ]);
  }, 30_000);
});

/** A program layout with versions 1.0.0 and 2.0.0, `current` at 2.0.0. */
function layout(): string {
  const root = join(tempDir("engine-program-"), "program");
  for (const version of ["1.0.0", "2.0.0"]) mkdirSync(join(root, version), { recursive: true });
  symlinkSync("2.0.0", join(root, "current"));
  return root;
}

/** Points `current` in `root` at `version`, as an update does. */
function pointCurrent(root: string, version: string): void {
  symlinkSync(version, join(root, ".current-next"));
  renameSync(join(root, ".current-next"), join(root, "current"));
}

/** The update lock, held by this live process, or by `pid` of one that ended. */
function updateLock(root: string, pid = process.pid): void {
  const startedAt = processStartedAt(pid);
  writeFileSync(
    join(root, UPDATE_LOCK),
    `${pid}${startedAt === undefined ? "" : ` ${startedAt}`}\n`,
  );
}

/** Moves the clock on in steps, each letting what it fired run. */
async function onFor(clock: ReturnType<typeof manualClock>, ms: number): Promise<void> {
  for (let gone = 0; gone < ms; gone += ACTIVATION_LOOK_MS) {
    clock.advance(ACTIVATION_LOOK_MS);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * A home with a message queued and a check-in that comes due in a minute, switched to 2.0.0 by an
 * update that does not migrate and is still watching it.
 */
async function switchedWithoutMigrating(clock: ReturnType<typeof manualClock>) {
  const { home, taskId, botId } = await seeded();
  queued(home, taskId, ["First"], clock.now());
  committed(
    home,
    "checkin.create",
    {
      botId,
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "once", at: clock.now() + 60_000 },
    },
    clock.now(),
  );
  const root = layout();
  const pending = {
    from: "1.0.0",
    to: "2.0.0",
    kept: undefined,
    home,
    schema: SCHEMA_VERSION,
    migrates: false as const,
  };
  writeSwitch(pending);
  return { home, taskId, root, pending };
}

/** How many check-in runs the home's record holds. */
function checkInRuns(home: string): number {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return Number(db.prepare("SELECT COUNT(*) AS n FROM check_in_runs").get()?.n);
  } finally {
    db.close();
  }
}

describe("only the engine an update ends on runs work", () => {
  it("a version an update that does not migrate still watches runs nothing; sent back, the version before runs it once", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId, root } = await switchedWithoutMigrating(clock);
    updateLock(root);
    const held = scripted([say("From 2.0.0")]);
    const engine = await start(home, held.agents, { clock, version: "2.0.0", programRoot: root });
    // Past the check-in's time, and many looks: the update holds its lock, and has not decided.
    await onFor(clock, 2 * 60_000);
    expect(held.counts).toEqual({ opened: 0, started: 0 });
    // The update sends it back: `current` at 1.0.0, the engine stopped, the update ended.
    pointCurrent(root, "1.0.0");
    await engine.close();
    expect(held.counts).toEqual({ opened: 0, started: 0 });
    expect(checkInRuns(home)).toBe(0);
    expect(kept(home).starts.map((each) => each.status)).toEqual(["pending"]);
    expect(kept(home).attempts).toEqual([]);
    const before = scripted([say("From 1.0.0"), say("Check-in done")]);
    const back = await start(home, before.agents, { clock, version: "1.0.0", programRoot: root });
    // The message, and the check-in that came due: each once, from 1.0.0.
    await allEnded(back, taskId, 1);
    await onFor(clock, TICK_MS);
    await expect.poll(() => before.counts.started).toBe(2);
    await back.close();
    expect(before.agent.started.filter((turn) => turn.text === "First")).toHaveLength(1);
    expect(before.counts.started).toBe(2);
    expect(checkInRuns(home)).toBe(1);
    expect(existsSync(join(home, SWITCH_FILE))).toBe(false);
  }, 30_000);

  it("runs its work once the update decides it ran, retiring its switch", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId, root, pending } = await switchedWithoutMigrating(clock);
    updateLock(root);
    const agent = scripted([say("From 2.0.0"), say("Check-in done")]);
    const engine = await start(home, agent.agents, { clock, version: "2.0.0", programRoot: root });
    await onFor(clock, 2 * 60_000);
    expect(agent.counts).toEqual({ opened: 0, started: 0 });
    retireSwitch(home, pending);
    await onFor(clock, ACTIVATION_LOOK_MS);
    await allEnded(engine, taskId, 1);
    await onFor(clock, TICK_MS);
    await expect.poll(() => agent.counts.started).toBe(2);
  }, 30_000);

  it("#6441: the shell says that a message waits for the update that still watches this start, until it decides", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId, root, pending } = await switchedWithoutMigrating(clock);
    updateLock(root);
    const agent = scripted([say("First done"), say("Second done")]);
    const engine = await start(home, agent.agents, { clock, version: "2.0.0", programRoot: root });
    const peer = await owner(engine.port);
    peer.send({ t: "follow", stream: "shell" });
    await until(peer, (frame) => frame.t === "shell" && frame.runsHeld === true);
    await command(peer, "message.send", { taskId, text: "Second" });
    await onFor(clock, 15_000);
    expect(agent.counts).toEqual({ opened: 0, started: 0 });
    retireSwitch(home, pending);
    await onFor(clock, ACTIVATION_LOOK_MS);
    await until(peer, (frame) => frame.t === "shell" && !("runsHeld" in frame));
    await allEnded(engine, taskId, 2);
    expect(agent.agent.started.map((turn) => turn.text)).toEqual(["First", "Second"]);
  }, 30_000);

  it("takes the switch an update that died left, under its lock, and runs its work once", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId, root } = await switchedWithoutMigrating(clock);
    // The lock of a process that ended: no run can decide any more.
    updateLock(root, 2 ** 22 - 3);
    const agent = scripted([say("From 2.0.0"), say("Check-in done")]);
    const engine = await start(home, agent.agents, { clock, version: "2.0.0", programRoot: root });
    await onFor(clock, 2 * 60_000);
    await allEnded(engine, taskId, 1);
    await expect.poll(() => agent.counts.started).toBe(2);
    expect(existsSync(join(home, SWITCH_FILE))).toBe(false);
    expect(existsSync(join(root, UPDATE_LOCK))).toBe(false);
  }, 30_000);

  it("#8670: runs nothing while the update's switch can't be read, and its work once it can and is decided", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId, root, pending } = await switchedWithoutMigrating(clock);
    updateLock(root);
    const { readFileSync } = fs;
    const free = () => {
      fs.readFileSync = readFileSync;
      syncBuiltinESMExports();
    };
    onTestFinished(free);
    fs.readFileSync = ((...args: Parameters<typeof readFileSync>) => {
      if (args[0] !== join(home, SWITCH_FILE)) return readFileSync(...args);
      throw Object.assign(new Error("EBUSY: open"), { code: "EBUSY", syscall: "open" });
    }) as typeof readFileSync;
    syncBuiltinESMExports();
    const agent = scripted([say("From 2.0.0"), say("Check-in done")]);
    const engine = await start(home, agent.agents, { clock, version: "2.0.0", programRoot: root });
    await onFor(clock, 2 * 60_000);
    expect(agent.counts).toEqual({ opened: 0, started: 0 });
    free();
    await onFor(clock, ACTIVATION_LOOK_MS);
    expect(agent.counts).toEqual({ opened: 0, started: 0 });
    retireSwitch(home, pending);
    await onFor(clock, ACTIVATION_LOOK_MS);
    await allEnded(engine, taskId, 1);
  }, 30_000);

  /** Puts a switch nobody can ever read in the place of the one in `home`: a link to itself. */
  function unreadable(home: string): void {
    rmSync(join(home, SWITCH_FILE));
    symlinkSync(SWITCH_FILE, join(home, SWITCH_FILE));
  }

  it("#8670: a switch that can never be read holds work only while the update runs", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, taskId, root } = await switchedWithoutMigrating(clock);
    unreadable(home);
    updateLock(root);
    const agent = scripted([say("From 2.0.0"), say("Check-in done")]);
    const engine = await start(home, agent.agents, { clock, version: "2.0.0", programRoot: root });
    await onFor(clock, 2 * 60_000);
    expect(agent.counts).toEqual({ opened: 0, started: 0 });
    rmSync(join(root, UPDATE_LOCK));
    await onFor(clock, ACTIVATION_LOOK_MS);
    await allEnded(engine, taskId, 1);
    await onFor(clock, TICK_MS);
    await expect.poll(() => agent.counts.started).toBe(2);
  }, 30_000);

  it("#8670: with a switch that can't be read, work waits for an update that may still run or sends this version back", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, root } = await switchedWithoutMigrating(clock);
    unreadable(home);
    const may = () => mayRunWork(home, "2.0.0", root);
    const lock = join(root, UPDATE_LOCK);
    expect(may()).toBe(true);
    // A lock that is there and can't be opened, or a disk with no room for another beside it.
    const real = { openSync: fs.openSync, writeFileSync: fs.writeFileSync, statSync: fs.statSync };
    const put = (change: Partial<typeof real>) => {
      Object.assign(fs, real, change);
      syncBuiltinESMExports();
    };
    onTestFinished(() => put({}));
    const failing = (code: string) => () => {
      throw Object.assign(new Error(`${code}: open`), { code, syscall: "open" });
    };
    updateLock(root);
    const opened = (...args: Parameters<typeof fs.openSync>) =>
      args[0] === lock ? failing("EMFILE")() : real.openSync(...args);
    put({ openSync: opened as typeof fs.openSync });
    expect(may()).toBe(false);
    const hourAgo = Date.now() / 1000 - 61 * 60;
    utimesSync(lock, hourAgo, hourAgo);
    expect(may()).toBe(true);
    put({});
    updateLock(root);
    put({ writeFileSync: failing("ENOSPC") });
    expect(may()).toBe(false);
    // The update sends it back and ends right after a look at `current`.
    put({
      statSync: ((...args: Parameters<typeof fs.statSync>) => {
        const said = real.statSync(...args);
        if (args[0] === join(root, "2.0.0") && existsSync(lock)) {
          pointCurrent(root, "1.0.0");
          rmSync(lock);
        }
        return said;
      }) as typeof fs.statSync,
    });
    expect(may()).toBe(false);
    put({});
    pointCurrent(root, "1.0.0");
    rmSync(lock, { force: true });
    expect(may()).toBe(false);
  });

  it("never runs while being sent back, even with the update gone", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home, root } = await switchedWithoutMigrating(clock);
    updateLock(root);
    const agent = scripted([say("From 2.0.0")]);
    const engine = await start(home, agent.agents, { clock, version: "2.0.0", programRoot: root });
    pointCurrent(root, "1.0.0");
    updateLock(root, 2 ** 22 - 3);
    await onFor(clock, 2 * 60_000);
    await engine.close();
    expect(agent.counts).toEqual({ opened: 0, started: 0 });
    expect(checkInRuns(home)).toBe(0);
    expect(existsSync(join(home, SWITCH_FILE))).toBe(true);
  }, 30_000);
});

/** What the engine's control socket in `home` answers, once it is `reason`. */
async function untilControl(home: string, reason: string): Promise<void> {
  for (;;) {
    const answer = await askControl(home, { request: "status" }, process.platform).catch(
      () => undefined,
    );
    if (answer !== undefined && !answer.ok && answer.reason === reason) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * A home whose record is from the release before the last migration, with a message queued and a
 * check-in that comes due in a minute, on `clock`.
 */
async function fromBefore(clock: ReturnType<typeof manualClock>) {
  const { home, taskId, botId } = await seeded();
  queued(home, taskId, ["First"], clock.now());
  committed(
    home,
    "checkin.create",
    {
      botId,
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "once", at: clock.now() + 60_000 },
    },
    clock.now(),
  );
  const db = new DatabaseSync(join(home, "record.sqlite"));
  db.exec(
    `${BEFORE_LAST_MIGRATION} UPDATE meta SET value = '${SCHEMA_VERSION - 1}' WHERE key IN ('schema_version', 'opened_for_schema');`,
  );
  db.close();
  return { home, taskId };
}

/** A start of 2.0.0 on `home`, which migrates its record and stays closed until it is stopped. */
async function closedThenStopped(
  home: string,
  agents: ReadonlyMap<string, AgentAdapter>,
  clock: ReturnType<typeof manualClock>,
  meanwhile: () => void = () => {},
): Promise<void> {
  const stop = new AbortController();
  const starting = startEngine({
    home,
    ownerSecret: SECRET,
    agents,
    env: ENV,
    clock,
    version: "2.0.0",
    control: { platform: process.platform },
    closedMs: 10 * 60_000,
    stop: stop.signal,
  });
  // A start that fails first says why, rather than waiting on.
  await Promise.race([
    untilControl(home, "settling"),
    starting.then(() => {
      throw new Error("It opened.");
    }),
  ]);
  // Past the check-in's time, still closed.
  await onFor(clock, 2 * 60_000);
  meanwhile();
  stop.abort();
  await expect(starting).rejects.toThrow();
}

const schemaOfHome = (home: string): number => {
  const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
  try {
    return Number(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value);
  } finally {
    db.close();
  }
};

describe("a start that does not end up the engine", () => {
  it("closed after its migration and stopped before it commits, its copy put back, three times, then held: never calls an agent or fires a check-in", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home } = await fromBefore(clock);
    const agent = scripted([say("From 2.0.0")]);
    for (let start = 0; start < 3; start += 1) {
      await closedThenStopped(home, agent.agents, clock);
      expect(schemaOfHome(home)).toBe(SCHEMA_VERSION - 1);
    }
    // The fourth holds the record closed.
    const held = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: agent.agents,
      env: ENV,
      clock,
      version: "2.0.0",
      control: { platform: process.platform },
    });
    await untilControl(home, "held");
    await onFor(clock, 2 * 60_000);
    await held.close();
    expect(agent.counts).toEqual({ opened: 0, started: 0 });
    expect(checkInRuns(home)).toBe(0);
    // Its start never taken: the record, put back as it was, still has it waiting.
    const db = new DatabaseSync(join(home, "record.sqlite"), { readOnly: true });
    const starts = db
      .prepare("SELECT status, attempt_count FROM effects WHERE kind = 'turn.start'")
      .all();
    db.close();
    expect(starts).toEqual([{ status: "pending", attempt_count: 0 }]);
  }, 60_000);

  it("closed after its migration, whose own restore of its copy fails: never calls an agent or fires a check-in", async () => {
    const clock = manualClock();
    clock.jump(1_000_000);
    const { home } = await fromBefore(clock);
    const agent = scripted([say("From 2.0.0")]);
    const copyOf = () => readdirSync(home).find((name) => name.startsWith("record.before-schema-"));
    await closedThenStopped(home, agent.agents, clock, () => {
      // Its copy can't be read: putting it back fails, and the record stays migrated.
      chmodSync(join(home, copyOf()!), 0o000);
    });
    chmodSync(join(home, copyOf()!), 0o600);
    expect(schemaOfHome(home)).toBe(SCHEMA_VERSION);
    expect(agent.counts).toEqual({ opened: 0, started: 0 });
    expect(checkInRuns(home)).toBe(0);
  }, 60_000);
});

describe("an attempt's phase", () => {
  it.each([
    ["on a Mac into the drive itself, checkpoints too (fullfsync)", "darwin", 1],
    ["elsewhere by fsync, which reaches the drive there", "linux", 0],
  ] as const)(
    "#4286: is on disk once its commit returns: the record flushes each commit (synchronous FULL), %s",
    (_, platform, full) => {
      const path = join(tempDir("engine-durable-"), "record.sqlite");
      // As the engine runs, without the unit tests' CLAWTRATE_TEST_NO_FULLFSYNC.
      vi.stubGlobal(
        "process",
        Object.create(process, { platform: { value: platform }, env: { value: {} } }),
      );
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      const db = openDatabase(path, { exclusive: true });
      try {
        // The connection's own settings, so every commit and checkpoint on it uses them.
        expect(db.prepare("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });
        expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
        expect(db.prepare("PRAGMA fullfsync").get()).toEqual({ fullfsync: full });
        expect(db.prepare("PRAGMA checkpoint_fullfsync").get()).toEqual({
          checkpoint_fullfsync: full,
        });
      } finally {
        db.close();
      }
    },
  );
});
