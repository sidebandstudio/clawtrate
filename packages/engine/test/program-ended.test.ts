// A message that waits behind a run whose agent program ended by itself isn't used up by that end
// (#6093): a computer that shuts down or signs out ends the program before the engine, and no other
// starts then. The programs are stand-ins; the clock is the test's.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { AgentAdapter, AgentEvent, TurnFailure } from "@clawtrate/agents";
import {
  AcpAdapter,
  CodexAdapter,
  FolderSettingsError,
  OPENCODE,
  ProgramNotFoundError,
  RulesNotHeldError,
  ScriptedAgent,
  SignInNeededError,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ScriptedAcp } from "../../agents/test/acp/scripted.ts";
import {
  createTurnRunner,
  EngineClosingError,
  Live,
  type EngineRecord,
  type TurnRunnerOptions,
} from "../src/index.ts";
import { PROGRAM_ENDED_WAIT_MS, PROGRAM_STARTS_WITHIN_MS } from "../src/turns/recovery.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const TEXTS = ["First", "Second", "Third"];
type Program = "works" | "dies" | "shuts" | "stays" | "gone";

/**
 * An agent program that ends as `program` says: `works` answers, `dies` takes its turn and ends,
 * `shuts` ends as it opens, before it gets any, `stays` works on until `end` ends it, and `gone`
 * can't be started. `given` is each text a program got, `opened` how often one was started. `end`
 * with a reason ends the turn with it first, as Codex does.
 */
function agent() {
  const at = {
    ...{ program: "works" as Program, given: [] as string[], opened: 0 },
    end: (_reason?: string) => {},
    opening: () => {},
    /** Why it can't be started. */
    why: new Error("It could not be started."),
    /** What the end of one that `shuts` says. */
    shutsWith: undefined as TurnFailure | undefined,
    /** Opens the session instead of this stand-in. */
    openedBy: undefined as AgentAdapter | undefined,
    /** Run as one opens. */
    opens: undefined as (() => void) | undefined,
    /** Its session closed as its computer linked again. */
    cut: false,
  };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      at.opened += 1;
      at.opening();
      if (at.openedBy) return at.openedBy.openSession(input);
      if (at.program === "gone") throw at.why;
      const listeners = new Set<(event: AgentEvent) => void>();
      const emit = (event: AgentEvent) => listeners.forEach((listener) => listener(event));
      return {
        subscribe(listener) {
          listeners.add(listener);
          at.opens?.();
          const failure = at.shutsWith;
          if (at.program === "shuts")
            emit({ type: "session", status: "closed", ...(failure && { failure }) });
          return () => listeners.delete(listener);
        },
        async startTurn({ turnId, text }) {
          at.given.push(text);
          emit({ type: "turn_started", turnId });
          at.end = (message) => {
            const failure = { kind: "process_ended" as const, message: message! };
            if (message) emit({ type: "turn_ended", turnId, outcome: "failed", failure });
            emit({ type: "session", status: "closed" });
          };
          if (at.program === "works") emit({ type: "turn_ended", turnId, outcome: "finished" });
          else if (at.program !== "stays") at.end();
        },
        async steerTurn() {},
        async interruptTurn() {},
        async respond() {},
        async close() {},
      };
    },
  };
  return { at, adapter };
}

/** Another computer, linked, that runs its bots on `adapter`. */
const elsewhere = ({
  at,
  adapter,
}: ReturnType<typeof agent>): NonNullable<TurnRunnerOptions["machines"]> => ({
  adapter: () => adapter,
  linked: () => true,
  dropped: () => false,
  cut: () => at.cut,
  carry: async () => [],
  sendsFiles: () => undefined,
  models: () => undefined,
  canAskEveryTimeNow: async () => {},
  asksNotYet: () => undefined,
});

type Clock = ReturnType<typeof manualClock>;

/**
 * The record at `path` with its runner and worker, on `clock`; `close` ends them as the engine's own
 * close does (`start.ts`): the record takes only the worker's reports from then on, and the worker
 * stops before the runner closes.
 */
function engine(path: string, clock: Clock, program: ReturnType<typeof agent>, kind: string) {
  const { adapter } = program;
  const record = testRecord(path, { newId: randomUUID });
  const commit = record.commit.bind(record);
  let closing = false;
  record.commit = (command) => {
    if (closing) throw new EngineClosingError();
    return commit(command);
  };
  const runner = createTurnRunner({
    record,
    agents: new Map([[kind, adapter]]),
    resolveBot: async () => ({ folder: "/bots/ada", agent: kind, instructions: "" }),
    live: new Live(),
    clock,
    machines: elsewhere(program),
  });
  const worker = record.startWorker({
    handlers: runner.handlers,
    now: clock.now,
    wait: (ms) => new Promise((done) => void clock.after(ms, done)),
  });
  const close = async () => {
    closing = true;
    const stopped = worker.stop();
    await runner.close();
    await stopped;
    record.close();
  };
  /** As the engine's `pauseRuns` does. */
  const pause = (on: boolean) => {
    worker.pause(on ? ["turn.start"] : []);
    runner.leaveEnded(on);
  };
  return { record, close, pause };
}

interface More {
  /** Called as each program is about to be started. */
  opening?: (pause: (on: boolean) => void) => void;
  /** The bot works on another computer. */
  there?: boolean;
  /** What opens each session, instead of the stand-in. */
  openedBy?: AgentAdapter;
}

/** The task with `TEXTS` sent, on a program of `kind` in the state `program`. */
async function sent(
  program: Program,
  kind = "scripted",
  { opening, there = false, openedBy }: More = {},
) {
  const path = recordPath();
  const clock = manualClock();
  const made = agent();
  const { at } = made;
  at.program = program;
  at.openedBy = openedBy;
  at.opening = () => opening?.((on) => now.pause(on));
  let now = engine(path, clock, made, kind);
  onTestFinished(() => now.close());
  const taskId = taskIdOf(createTask(now.record));
  if (there) {
    const db = new DatabaseSync(path);
    db.exec("UPDATE bots SET works_on = 'shed', subscription = 'scripted'");
    db.close();
  }
  const send = (text: string) =>
    now.record.commit({
      id: `send-${text}`,
      kind: "message.send",
      payload: { taskId, text },
      at: clock.now(),
    });
  for (const text of TEXTS) send(text);
  const statuses = () => statusesOf(now.record, taskId);
  return {
    at,
    path,
    clock,
    statuses,
    record: () => now.record,
    pause: (on: boolean) => now.pause(on),
    taskId,
    send,
    async restart() {
      await now.close();
      now = engine(path, clock, made, kind);
    },
  };
}

const statusesOf = (record: EngineRecord, taskId: string) =>
  record.snapshot(taskId).turns.map((turn) => turn.failureKind ?? turn.status);

/** Everything under way has run. */
const settled = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
};

/** The adapter of `kind` with a stand-in program that ends before it answers the first request. */
function endsAsItStarts(kind: string): AgentAdapter {
  const start = () => {
    const program = new ScriptedAcp();
    program.on("initialize", () => program.exit({ status: "error", error: { code: 1 } }));
    return program.process;
  };
  const options = { start, version: "1.0.0" };
  return kind === "codex"
    ? new CodexAdapter(options)
    : new AcpAdapter({ ...options, agent: OPENCODE });
}

const ENDED = "process-ended";

describe("#6213: each message waiting for an agent program has a minute of its own", () => {
  /** The first message's program ended, and none could be started for the second one's minute. */
  async function secondGaveUp(program: Program = "gone") {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual([ENDED, "queued", "queued"]));
    e.at.program = program;
    await settled();
    e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual([ENDED, ENDED, "queued"]));
    await settled();
    /** The wait is over, and one more program was tried. */
    const tries = async () => {
      const { opened } = e.at;
      e.clock.advance(PROGRAM_ENDED_WAIT_MS);
      await vi.waitFor(() => expect(e.at.opened).toBe(opened + 1));
      await settled();
    };
    return { ...e, tries };
  }
  /** So did the third one's. */
  async function allGaveUp(program?: Program) {
    const e = await secondGaveUp(program);
    await e.tries();
    await e.tries();
    expect(e.statuses()).toEqual([ENDED, ENDED, "queued"]);
    await e.tries();
    await vi.waitFor(() => expect(e.statuses()).toEqual([ENDED, ENDED, ENDED]));
    return e;
  }

  it("#6213: one fails with why once no program could be started for a minute, and the next after its own", async () => {
    const e = await allGaveUp();
    const why = { failureMessage: "It could not be started.", handed: false };
    expect(e.record().snapshot(e.taskId).turns.slice(1)).toMatchObject([why, why]);
    expect(e.at.given).toEqual(["First"]);
  });

  it("#6213: a program that starts in the 61st second gets the next one, once", async () => {
    const e = await secondGaveUp();
    e.clock.advance(1000);
    e.at.program = "works";
    e.clock.advance(PROGRAM_ENDED_WAIT_MS - 1000);
    await vi.waitFor(() => expect(e.statuses()).toEqual([ENDED, ENDED, "finished"]));
    expect(e.at.given).toEqual(["First", "Third"]);
  });

  it("#6213: the next one keeps its minute through a restart, and then goes once", async () => {
    const e = await secondGaveUp();
    const { opened } = e.at;
    await e.restart();
    await vi.waitFor(() => expect(e.at.opened).toBe(opened + 1));
    await settled();
    expect(e.statuses()).toEqual([ENDED, ENDED, "queued"]);
    e.at.program = "works";
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual([ENDED, ENDED, "finished"]));
    expect(e.at.given).toEqual(["First", "Third"]);
  });

  it.each([
    ["can't be started", "gone", "other"],
    ["ends as it opens", "shuts", ENDED],
  ] as const)(
    "#6213: once all that waited have failed, a new message fails at once when its program %s",
    async (_, program, kind) => {
      const e = await allGaveUp(program);
      e.clock.advance(1);
      // No time passes on the test's clock from here.
      e.send("Fourth");
      const failed = [ENDED, ENDED, ENDED, kind];
      await vi.waitFor(() => expect(e.statuses()).toEqual(failed));
      expect(e.at.given).toEqual(["First"]);
    },
  );

  it.each(["codex", "opencode"])(
    "#6213: when %s ends by itself before it is ready, what waits behind that message isn't used up with it",
    async (kind) => {
      const e = await sent("works", kind, { openedBy: endsAsItStarts(kind) });
      await vi.waitFor(() => expect(e.statuses()).toEqual([ENDED, "queued", "queued"]));
      await settled();
      expect(e.at.opened).toBe(1);
      expect(e.record().snapshot(e.taskId).turns[0]).toMatchObject({ handed: false });
      e.at.openedBy = undefined;
      e.clock.advance(PROGRAM_ENDED_WAIT_MS);
      await vi.waitFor(() => expect(e.statuses()).toEqual([ENDED, "finished", "finished"]));
      expect(e.at.given).toEqual(["Second", "Third"]);
    },
  );

  it("#6213: a refusal that says more than that no program started keeps its own words", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual([ENDED, "queued", "queued"]));
    e.at.program = "gone";
    e.at.why = new RulesNotHeldError("This program can't be held to a rule of the bot's.");
    await settled();
    e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual([ENDED, "other", "other"]));
  });
});

describe("#6093: a message waiting behind a run whose agent program ended", () => {
  it("#6093: waits a little, and then each goes once, in order", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS - 1);
    await settled();
    expect(e.at.given).toEqual(["First"]);
    e.at.program = "works";
    e.clock.advance(1);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it("#6093: stays waiting while no program can be started, and then goes once", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    e.at.program = "gone";
    for (const opened of [2, 3]) {
      await settled();
      e.clock.advance(PROGRAM_ENDED_WAIT_MS);
      await vi.waitFor(() => expect(e.at.opened).toBe(opened));
      await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    }
    e.at.program = "works";
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it("#6093: stays waiting while each program ends as it opens, and then goes once", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    e.at.program = "shuts";
    for (const opened of [2, 3]) {
      await settled();
      e.clock.advance(PROGRAM_ENDED_WAIT_MS - 1);
      await settled();
      expect(e.at.opened).toBe(opened - 1);
      e.clock.advance(1);
      await vi.waitFor(() => expect(e.at.opened).toBe(opened));
      await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    }
    e.at.program = "works";
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it("#6093: fails, never given, when each program ends as it opens for a minute", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    e.at.program = "shuts";
    await settled();
    e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
    await vi.waitFor(() =>
      expect(e.statuses()).toEqual(["process-ended", "process-ended", "queued"]),
    );
    expect(e.record().snapshot(e.taskId).turns[1]).toMatchObject({ handed: false });
    expect(e.at.given).toEqual(["First"]);
  });

  it("#6093: stays stopped when the person stops it as its program opens and ends", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    await settled();
    e.at.program = "shuts";
    e.at.opens = () => {
      // The message behind it goes at once, to a program that stays open.
      e.at.opens = () => void (e.at.program = "works");
      const { id } = e.record().snapshot(e.taskId).turns[1]!;
      const stop = { id: "stop", kind: "turn.stop", payload: { turnId: id }, at: e.clock.now() };
      e.record().commit(stop);
    };
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "stopped", "finished"]));
    expect(e.at.given).toEqual(["First", "Third"]);
  });

  it("#6218: a Stop just after its program ended keeps it in the chat, never given, and the next one goes once", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    await settled();
    e.at.program = "shuts";
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.at.opened).toBe(2));
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    const { id: turnId } = e.record().snapshot(e.taskId).turns[1]!;
    // Two devices that still show it running.
    for (const id of ["stop-1", "stop-2"])
      e.record().commit({ id, kind: "turn.stop", payload: { turnId }, at: e.clock.now() });
    expect(e.statuses()).toEqual(["process-ended", "stopped", "queued"]);
    e.at.program = "works";
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "stopped", "finished"]));
    expect(e.at.given).toEqual(["First", "Third"]);
    const { messages } = e.record().snapshot(e.taskId);
    expect(messages.map(({ text }) => text)).toEqual(TEXTS);
  });

  it("#8693: Stop of a bot team's chat ends the lead's run and a helper's that wait again, and no program is ever given either", async () => {
    const e = await sent("works", "scripted", { there: true });
    await vi.waitFor(() => expect(e.statuses()).toEqual(["finished", "finished", "finished"]));
    const commit = (kind: string, payload: Record<string, unknown>) => {
      const command = { id: randomUUID(), kind, payload, at: e.clock.now() };
      const { receipt, events } = e.record().commit(command);
      expect(receipt.status, `${kind}: ${receipt.error}`).toBe("accepted");
      return { made: receipt.made[0]!, events };
    };
    const bots = ["bot-1", "bot-2"];
    const db = new DatabaseSync(e.path);
    db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status,
        subscription, works_on)
      SELECT 'bot-2', 'Bo', picture_json, agent, permissions, created_at, status, subscription,
        works_on FROM bots WHERE id = 'bot-1'`);
    db.close();
    const members = bots.map((botId) => ({ botId, role: "" }));
    const team = { name: "Homes", leadBotId: "bot-1", route: "open", members };
    const { made: teamId } = commit("botTeam.create", team);
    const { made: chat } = commit("botTeam.chat", { teamId });
    const turnsOf = (taskId: string) => e.record().snapshot(taskId).turns;

    // The lead asks the other bot, and is done. Then every program ends as it opens.
    e.at.program = "stays";
    commit("message.send", { taskId: chat, text: "Find a flat" });
    await vi.waitFor(() => expect(e.at.given.at(-1)).toContain("Find a flat"));
    e.at.program = "shuts";
    e.at.cut = true;
    const asked = { botId: "bot-1", taskId: chat, turnId: turnsOf(chat)[0]!.id };
    const { made: helper } = commit("task.start", {
      ...{ botId: "bot-2", text: "Read the listings", replyBack: true },
      startedBy: { ...asked, tool: "message_bot" },
    });
    e.at.end("It ended.");
    await vi.waitFor(() => expect(statusesOf(e.record(), chat)).toEqual(["process-ended"]));
    // Both have begun: from here they only wait.
    e.at.opening = () => {
      const last = [chat, helper].map((taskId) => turnsOf(taskId).at(-1)!.id);
      if (e.record().view((state) => last.every((id) => state.attempt(id)))) e.pause(true);
    };
    commit("message.send", { taskId: chat, text: "Near the park" });
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    const waits = () => [chat, helper].map((taskId) => statusesOf(e.record(), taskId).at(-1));
    await vi.waitFor(() => {
      expect(waits()).toEqual(["queued", "queued"]);
      const last = [chat, helper].map((taskId) => turnsOf(taskId).at(-1)!.id);
      const phases = e.record().view((state) => last.map((id) => state.attempt(id)?.phase));
      expect(phases).toEqual(["ended", "ended"]);
    });

    // On two devices.
    for (const _ of [1, 2]) commit("botTeam.stop", { taskId: chat });
    expect(waits()).toEqual(["stopped", "stopped"]);
    const { length: given } = e.at.given;
    const { opened } = e.at;
    e.at.program = "works";
    e.at.cut = false;
    e.at.opening = () => {};
    e.pause(false);
    for (const restarts of [false, true]) {
      if (restarts) await e.restart();
      await settled();
      e.clock.advance(PROGRAM_STARTS_WITHIN_MS);
      await settled();
      expect(waits()).toEqual(["stopped", "stopped"]);
      expect([e.at.given.length, e.at.opened]).toEqual([given, opened]);
    }
    const said = (taskId: string) =>
      e
        .record()
        .snapshot(taskId)
        .messages.map(({ text }) => text);
    expect(said(chat)).toEqual(expect.arrayContaining(["Find a flat", "Near the park"]));
    expect(said(helper)).toContain("Read the listings");
    // What the person sends next goes as ever.
    commit("message.send", { taskId: chat, text: "And the rent?" });
    await vi.waitFor(() => expect(waits()).toEqual(["finished", "stopped"]));
    expect(e.at.given.at(-1)).toContain("And the rent?");
  });

  it("#6093: waits behind a run whose program ended as it opened, too", async () => {
    const e = await sent("shuts");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    await settled();
    expect(e.at.opened).toBe(1);
    const [first] = e.record().snapshot(e.taskId).turns;
    expect(first).toMatchObject({ status: "failed", handed: false });
    e.at.program = "works";
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]));
    expect(e.at.given).toEqual(["Second", "Third"]);
  });

  it("#6093: goes at once, and once, when the engine starts again", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    e.at.program = "gone";
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.at.opened).toBe(2));
    e.at.program = "works";
    await e.restart();
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it.each([
    ["ends as it does", "shuts"],
    ["stays open", "works"],
  ] as const)(
    "#6093: goes again after a restart, once and in its place, when the engine closed while a program that %s was opening",
    async (_, program) => {
      const e = await sent("dies");
      await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
      await settled();
      let again: Promise<void> | undefined;
      e.at.program = program;
      e.at.opens = () => {
        e.at.opens = () => void (e.at.program = "works");
        again = e.restart();
      };
      e.clock.advance(PROGRAM_ENDED_WAIT_MS);
      await vi.waitFor(() => expect(again).toBeDefined());
      await again;
      await vi.waitFor(() =>
        expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]),
      );
      expect(e.at.given).toEqual(TEXTS);
    },
  );

  it("#6093: goes again at once, never failed, when the bot works on another computer that linked again as the program opened", async () => {
    const e = await sent("shuts", "scripted", { there: true });
    e.at.cut = true;
    e.at.opens = () => {
      e.at.opens = () => {
        e.at.program = "works";
        e.at.cut = false;
      };
    };
    await vi.waitFor(() => expect(e.statuses()).toEqual(["finished", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it.each([
    ["it isn't installed", new ProgramNotFoundError("Not found."), "not-found"],
    ["it needs a sign-in", new SignInNeededError("Sign in."), "auth-required"],
    ["the engine refuses its folder", new FolderSettingsError("unchecked"), "other"],
  ])("#6093: fails at once when waiting wouldn't help, as %s", async (_, why, kind) => {
    // Of these, only a program like Kiro says at its start that it needs a sign-in.
    const e = await sent("dies", kind === "auth-required" ? "kiro" : "scripted");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    e.at.program = "gone";
    e.at.why = why;
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", kind, kind]));
    expect(e.at.opened).toBe(3);
    expect(e.at.given).toEqual(["First"]);
  });

  it("#6186: fails at once when its program says, as it ends, that it is too old", async () => {
    const e = await sent("dies");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]));
    e.at.program = "shuts";
    e.at.shutsWith = { kind: "process_ended", tooOld: true };
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()[1]).toBe("other"));
    expect(e.record().snapshot(e.taskId).turns[1]).toMatchObject({ handed: false });
    expect(e.at.given).toEqual(["First"]);
  });

  it("#6093: a program that can't be started fails at once when none ended before it", async () => {
    const e = await sent("gone");
    await vi.waitFor(() => expect(e.statuses()).toEqual(["other", "other", "other"]));
  });
});

describe("#6093: an agent program that ends while the runs are paused, as the Windows session ends", () => {
  it("#6093: a session that goes on after all has its run fail then, and the next go once", async () => {
    const e = await sent("stays");
    await vi.waitFor(() => expect(e.at.given).toEqual(["First"]));
    e.pause(true);
    e.at.end();
    await settled();
    e.at.program = "works";
    e.pause(false);
    expect(e.statuses()).toEqual(["process-ended", "queued", "queued"]);
    await settled();
    e.clock.advance(PROGRAM_ENDED_WAIT_MS);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["process-ended", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it.each([
    ["an end while the runs are paused", true],
    ["any other end", false],
  ])(
    "#6093: a program's reason for its end is kept through its session's close, for %s",
    async (_, paused) => {
      const e = await sent("stays");
      await vi.waitFor(() => expect(e.at.given).toEqual(["First"]));
      e.pause(paused);
      e.at.end("Codex ended: exit code 7");
      await settled();
      e.pause(false);
      const [turn] = e.record().snapshot(e.taskId).turns;
      expect(turn).toMatchObject({
        failureKind: "process-ended",
        failureMessage: "Codex ended: exit code 7",
      });
    },
  );

  it("#6093: a Stop ends a run whose program has ended at once", async () => {
    const e = await sent("stays");
    await vi.waitFor(() => expect(e.at.given).toEqual(["First"]));
    e.pause(true);
    e.at.end();
    await settled();
    const [turn] = e.record().snapshot(e.taskId).turns;
    expect(turn?.status).toBe("running");
    e.record().commit({
      id: "stop",
      kind: "turn.stop",
      payload: { turnId: turn!.id },
      at: e.clock.now(),
    });
    // The clock stands still: no wait of the Stop's own runs out.
    await vi.waitFor(() => expect(e.statuses()).toEqual(["stopped", "queued", "queued"]));
    e.at.program = "works";
    e.pause(false);
    await vi.waitFor(() => expect(e.statuses()).toEqual(["stopped", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });

  it("#6093: a message whose program couldn't be started any more waits for the next start", async () => {
    let first = true;
    const e = await sent("gone", "scripted", {
      opening: (pause) => {
        if (first) pause(true);
        first = false;
      },
    });
    await vi.waitFor(() => expect(e.at.opened).toBe(1));
    await settled();
    expect(e.statuses()).toEqual(["queued", "queued", "queued"]);
    e.at.program = "works";
    await e.restart();
    await vi.waitFor(() => expect(e.statuses()).toEqual(["finished", "finished", "finished"]));
    expect(e.at.given).toEqual(TEXTS);
  });
});
