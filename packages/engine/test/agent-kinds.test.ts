// The agents this engine knows and the ones it offers: a kind known and not offered has its own
// install line and sign-in, is refused wherever it is named, and is never listed, made or run; a
// record a newer build wrote that names one keeps it, and runs nothing for it. Then what a look and
// a turn say of an agent's sign-in: `unknown` when nothing says, why a look did not finish, and a
// turn the agent refused, typed for one model choice or not typed at all, which signs nothing out.
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  COULD_NOT_LOOK,
  ScriptedAgent,
  type AgentAdapter,
  type AgentLook,
  type ProgramLaunch,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { installLine, signInCommand } from "../src/agents/installers.ts";
import { seenOf } from "../src/agents/models.ts";
import { createAgentWork, LOOK_DEADLINE_MS, SIGN_INS } from "../src/agents/setup.ts";
import { SETTINGS_CHANGED_LINE, type BotSetup } from "../src/turns/runner.ts";
import {
  createBot,
  listBotFiles,
  listBotFolder,
  readBot,
  readBotFile,
  readBotPicture,
  readBotPiece,
  readBotSkill,
  removeBot,
  writeBotFile,
} from "../src/bots/index.ts";
import {
  botEffectHandlers,
  checkBots,
  createBotResolver,
  createNamer,
  createTurnRunner,
  Live,
  subscriptionDeciders,
  type EngineRecord,
  type Payload,
} from "../src/index.ts";
import {
  AGENTS,
  CHOICE_REQUIRED,
  isOffered,
  KNOWN_AGENTS,
  NOT_OFFERED_LINE,
  SIGN_IN_COMMANDS,
} from "../src/wire/frames.ts";
import { BEFORE_MADE_HOME, recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const commit = (record: EngineRecord, kind: string, payload: Payload) =>
  record.commit({ id: randomUUID(), kind, payload, at: 5000 });
const refusal = (result: ReturnType<typeof commit>) => result.receipt.error;
const madeId = (result: ReturnType<typeof commit>) => result.receipt.made[0] as string;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A kind this engine knows and does not offer. */
const UNOFFERED = KNOWN_AGENTS.filter((kind) => !isOffered(kind));

describe("the agents an engine knows and the ones it offers", () => {
  it("offers Claude Code, Codex, OpenCode, Kiro, pi and Antigravity, and knows GitHub Copilot besides", () => {
    expect([...AGENTS].sort()).toEqual([
      "antigravity",
      "claude",
      "codex",
      "kiro",
      "opencode",
      "pi",
    ]);
    expect(UNOFFERED).toEqual(["copilot"]);
    for (const kind of UNOFFERED)
      expect(AGENTS.some((each) => each === (kind as string))).toBe(false);
  });

  it("gives every known kind its own install line and sign-in, never another program's", () => {
    const programs = Object.values(SIGN_INS).map((each) => each.program);
    expect(new Set(programs).size).toBe(KNOWN_AGENTS.length);
    for (const kind of KNOWN_AGENTS) {
      const own = SIGN_INS[kind].program;
      expect(signInCommand(kind, "darwin").split(" ")[0]).toBe(own);
      for (const other of KNOWN_AGENTS.filter((each) => each !== kind)) {
        for (const platform of ["darwin", "linux", "win32"] as const) {
          // By its words: Copilot's name has pi's in it.
          expect(signInCommand(kind, platform).split(/[^\w.-]+/u)).not.toContain(
            SIGN_INS[other].program,
          );
          expect(installLine(kind, platform)).not.toBe(installLine(other, platform));
        }
      }
    }
    // OpenCode's: its own sign-in, and its maker's own line, never Codex's.
    expect(signInCommand("opencode", "linux")).toBe("opencode auth login");
    expect(SIGN_INS.opencode).toEqual({
      program: "opencode",
      args: ["auth", "login"],
      homeVariable: null,
    });
    // For a version of the major its adapter is for, on every system.
    for (const platform of ["darwin", "linux"] as const) {
      expect(installLine("opencode", platform)).toBe(
        "curl -fsSL https://opencode.ai/install | bash -s -- --version 1.19.6",
      );
    }
    expect(installLine("opencode", "win32")).toBe(
      "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1",
    );
    expect(installLine("opencode", "aix")).toBeUndefined();
    // Kiro's: its own sign-in, and its maker's own line for each system.
    expect(signInCommand("kiro", "linux")).toBe("kiro-cli login");
    expect(SIGN_INS.kiro).toEqual({ program: "kiro-cli", args: ["login"], homeVariable: null });
    for (const platform of ["darwin", "linux"] as const) {
      expect(installLine("kiro", platform)).toBe(
        "curl -fsSL https://cli.kiro.dev/install | bash -s -- --version 3.14.0",
      );
    }
    expect(installLine("kiro", "win32")).toBe("irm 'https://cli.kiro.dev/install.ps1' | iex");
    expect(installLine("kiro", "aix")).toBeUndefined();
    // pi's: its own screen, where /login chooses a provider, and its maker's own line for each system.
    expect(signInCommand("pi", "linux")).toBe("pi");
    expect(SIGN_INS.pi).toEqual({ program: "pi", args: [], homeVariable: null });
    for (const platform of ["darwin", "linux"] as const)
      expect(installLine("pi", platform)).toBe("curl -fsSL https://pi.dev/install.sh | sh");
    expect(installLine("pi", "win32")).toBe("irm https://pi.dev/install.ps1 | iex");
  });

  it("#8657: no line shown on Windows starts an npm .ps1, which PowerShell blocks by default; other systems keep theirs", () => {
    expect(installLine("opencode", "win32")).toBe(
      "npm.cmd install -g --allow-scripts=opencode-ai opencode-ai@1",
    );
    expect(installLine("copilot", "win32")).toBe("npm.cmd install -g @github/copilot@1");
    // `cmd` takes the `.cmd` npm put there, or the `.exe` of a copy that came another way, and
    // nothing in the folder the person is in.
    expect(KNOWN_AGENTS.map((kind) => signInCommand(kind, "win32")).toSorted()).toEqual([
      'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& agy login"',
      'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& claude auth login"',
      'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& codex login"',
      'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& copilot login"',
      'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& opencode auth login"',
      'cmd /c "set NoDefaultCurrentDirectoryInExePath=1& pi"',
      "kiro-cli login",
    ]);
    for (const kind of KNOWN_AGENTS)
      for (const platform of ["darwin", "linux"] as const) {
        expect(installLine(kind, platform)).not.toMatch(/npm|cmd/u);
        expect(signInCommand(kind, platform)).toBe(SIGN_IN_COMMANDS[kind]);
      }
  });

  it("says which kinds need a chosen model: OpenCode, Kiro, GitHub Copilot, pi and Antigravity", () => {
    expect(CHOICE_REQUIRED).toEqual({
      codex: false,
      claude: false,
      opencode: true,
      kiro: true,
      copilot: true,
      pi: true,
      antigravity: true,
    });
  });

  it("refuses a subscription, a bot or a change naming a kind it doesn't offer, saying so", async () => {
    const record = testRecord(recordPath(), {
      deciders: subscriptionDeciders({ engineHome: tempDir("engine-home-") }),
    });
    for (const agent of UNOFFERED) {
      const home = realpathSync(tempDir(`${agent}-home-`));
      for (const [kind, payload] of [
        ["subscription.add", { agent, name: "Work", home }],
        ["subscription.default.set", { agent, subscription: agent }],
        ["bot.create", { name: "Ada", job: "Helps.", agent }],
        ["bot.update", { botId: "bot-1", agent }],
      ] as const) {
        const result = commit(record, kind, payload);
        expect(refusal(result), `${agent} ${kind}`).toContain(NOT_OFFERED_LINE);
        expect(result.events, `${agent} ${kind}`).toEqual([]);
      }
    }
    // Nothing of it was made, and the bot that was named runs on Codex as it did.
    const shell = record.shell();
    expect(shell.subscriptions.map((each) => each.agent).sort()).toEqual([
      "antigravity",
      "claude",
      "codex",
      "kiro",
      "opencode",
      "pi",
    ]);
    expect(shell.bots.map((each) => [each.id, each.agent])).toEqual([["bot-1", "codex"]]);
    // A kind nobody knows keeps its own refusal.
    expect(
      refusal(commit(record, "bot.create", { name: "Bo", job: "Helps.", agent: "x" })),
    ).not.toContain(NOT_OFFERED_LINE);
  });
});

/** An engine's agent work over stand-in adapters, with a stand-in for the programs it starts. */
function agentWork(agents: ReadonlyMap<string, AgentAdapter>) {
  const cwd = tempDir("engine-home-");
  const path = recordPath();
  const record = testRecord(path, { deciders: subscriptionDeciders({ engineHome: cwd }) });
  const launches: ProgramLaunch[] = [];
  const clock = manualClock();
  const work = createAgentWork({
    record,
    agents,
    env: { PATH: tempDir("agents-path-") },
    cwd,
    clock,
    setUp: {
      start: (launch) => {
        launches.push(launch);
        return { exited: new Promise(() => {}), end: async () => {} };
      },
      platform: "darwin",
      home: realpathSync(tempDir("person-")),
      fetch: () => Promise.reject(new Error("nothing is fetched here")),
      canRun: () => true,
    },
  });
  onTestFinished(() => work.close());
  const call = (kind: string, payload: Record<string, unknown>) =>
    work.callers[kind]!(payload, new AbortController().signal);
  const row = (agent: string) => work.list().find((each) => each.agent === agent);
  return { record, path, work, launches, clock, call, row };
}

/** A Codex stand-in whose look answers `look`, and whose sign-in is Codex's own. */
const codexLooking = (look: () => Promise<AgentLook>): AgentAdapter => ({
  kind: "codex",
  capabilities: () => ({
    canSteer: false,
    canResumeAfterRestart: true,
    permissionModes: [],
    hasSpeedOption: false,
  }),
  openSession: () => Promise.reject(new Error("no session here")),
  look,
  signInLaunch: async () => undefined,
});

/** A Copilot stand-in that would say it is ready, if anything asked. */
const copilotReady: AgentAdapter = {
  ...codexLooking(async () => ({ found: true, signedIn: true })),
  kind: "copilot",
};

describe("an agent the engine knows and doesn't offer, at its own work", () => {
  it("lists no row for it, looks at nothing of it, and refuses its install and sign-in", async () => {
    let looked = 0;
    const counting: AgentAdapter = {
      ...copilotReady,
      look: async () => (looked++, { found: true, signedIn: true }),
    };
    const { work, launches, call, row } = agentWork(
      new Map([
        ["codex", codexLooking(async () => ({ found: true, signedIn: true }))],
        ["copilot", counting],
      ]),
    );
    await work.lookAll();
    expect(work.list().map((each) => each.agent)).toEqual(["codex"]);
    expect(looked).toBe(0);
    for (const agent of UNOFFERED) {
      expect(row(agent)).toBeUndefined();
      for (const kind of ["agent.install", "agent.sign-in", "agent.sign-in.away"]) {
        expect(await call(kind, { agent }), `${agent} ${kind}`).toEqual({
          refused: NOT_OFFERED_LINE,
        });
      }
    }
    await settle();
    // Nothing started, Codex's sign-in or installer least of all.
    expect(launches).toEqual([]);
  });

  it("refuses to look at or sign in to a subscription of it that a newer build wrote", async () => {
    const { path, call, launches } = agentWork(
      new Map([["codex", codexLooking(async () => ({ found: true, signedIn: true }))]]),
    );
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare(
      "INSERT INTO subscriptions (id, agent, name, home, created_at) VALUES ('oc', 'copilot', 'Work', ?, 1)",
    ).run(realpathSync(tempDir("copilot-home-")));
    for (const kind of ["agents.look", "agent.sign-in"]) {
      expect(await call(kind, { subscription: "oc" }), kind).toEqual({ refused: NOT_OFFERED_LINE });
    }
    expect(launches).toEqual([]);
  });
});

describe("asks first, on an agent's row", () => {
  it("tells the app which agents can be held to ask first", async () => {
    const { work, row } = agentWork(
      new Map([
        ["codex", codexLooking(async () => ({ found: true, signedIn: true }))],
        [
          "kiro",
          {
            ...codexLooking(async () => ({ found: true, signedIn: true })),
            kind: "kiro",
            capabilities: () => ({
              canSteer: false,
              canResumeAfterRestart: true,
              permissionModes: [],
              hasSpeedOption: false,
              ownPermissions: true,
            }),
          },
        ],
      ]),
    );
    await work.lookAll();
    expect(row("codex")).toMatchObject({ canAskFirst: true });
    expect(row("kiro")).toMatchObject({ canAskFirst: false });
  });
});

describe("what a look says of a sign-in", () => {
  it("is unknown when the program is there and gives no answer on its sign-in", async () => {
    const { work, row } = agentWork(
      new Map([["codex", codexLooking(async () => ({ found: true }) as unknown as AgentLook)]]),
    );
    await work.lookAll();
    // Neither ready nor signed out: the program's own sign-in is offered, as for a signed-out one.
    expect(row("codex")).toMatchObject({ state: "unknown", canSignIn: true });
    expect(row("codex")).not.toHaveProperty("checkFailed");
  });

  it("keeps the models a look gave with no answer on its sign-in, and stays unknown", async () => {
    const model = { id: "m-1", name: "M one", isDefault: true, efforts: [], fast: false };
    const { work, row } = agentWork(
      new Map([
        [
          "codex",
          codexLooking(async () => ({ found: true, models: [model] }) as unknown as AgentLook),
        ],
      ]),
    );
    await work.lookAll();
    expect(row("codex")).toMatchObject({
      state: "unknown",
      modelsListed: true,
      models: [{ id: "m-1" }],
    });
    // What is kept with the list says nothing of the sign-in either.
    expect(seenOf({ version: "1.0" })).toEqual({ version: "1.0", signedIn: null, plan: null });
    expect(seenOf({ signedIn: false })).toMatchObject({ signedIn: false });
  });

  it("keeps why a look didn't finish apart from every sign-in state, and drops it once one does", async () => {
    let answer: () => Promise<AgentLook> = async () => COULD_NOT_LOOK;
    const { work, row, clock } = agentWork(new Map([["codex", codexLooking(() => answer())]]));
    await work.lookAll();
    expect(row("codex")).toMatchObject({ state: "unchecked", checkFailed: "could-not-look" });

    answer = () => Promise.reject(new Error("it broke"));
    await work.lookAll();
    expect(row("codex")).toMatchObject({ state: "unchecked", checkFailed: "failed" });

    answer = async () => ({ found: true, signedIn: false });
    await work.lookAll();
    expect(row("codex")).toMatchObject({ state: "not-signed-in" });
    expect(row("codex")).not.toHaveProperty("checkFailed");

    // Cut by its deadline: the state the last finished look gave, and why this one didn't.
    answer = () => new Promise(() => {});
    const looking = work.lookAll();
    await settle();
    clock.advance(LOOK_DEADLINE_MS);
    await looking;
    expect(row("codex")).toMatchObject({ state: "not-signed-in", checkFailed: "timed-out" });
  });
});

const SAY: ScriptStep = { type: "say", pieces: ["Hi."] };

/** A record, a turn runner over a scripted Codex playing `turns`, and their worker. */
function engine(turns: (readonly ScriptStep[])[]) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  const scripted = new ScriptedAgent({ turns, sessionId: "session-1" });
  const adapter: AgentAdapter = {
    kind: "codex",
    capabilities: () => scripted.capabilities(),
    openSession: (input) => scripted.openSession(input),
  };
  const resolveBot = createBotResolver({ record, botsRoot: root, rules: "" });
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", adapter]]),
    resolveBot,
    live: new Live(),
    clock,
    env: { ENGINE_TEST: "yes" },
  });
  onTestFinished(() => runner.close());
  const worker = record.startWorker({
    handlers: { ...runner.handlers, ...botEffectHandlers(record, root) },
    now: clock.now,
  });
  const task = async () => {
    const made = commit(record, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    await worker.drain();
    return madeId(commit(record, "task.create", { botId: madeId(made), title: "Plan" }));
  };
  return { record, path, worker, scripted, task };
}

describe("a turn the agent refused", () => {
  it("typed for one model choice: that choice kept on the turn, nothing signed out or used up", async () => {
    const refused = {
      type: "end",
      outcome: "failed",
      failure: { kind: "auth_required", choice: "bravo/small", message: "Sign in to bravo." },
    } as unknown as ScriptStep;
    const e = engine([[refused], [SAY]]);
    const taskId = await e.task();
    commit(e.record, "message.send", { taskId, text: "Hello" });
    await e.worker.drain();
    const [turn] = e.record.snapshot(taskId).turns;
    expect(turn).toMatchObject({
      status: "failed",
      failureKind: "auth-required",
      failureChoice: "bravo/small",
      failureMessage: "Sign in to bravo.",
      subscriptionId: "codex",
    });
    expect(e.record.shell().subscriptions.find((each) => each.id === "codex")?.out).toBeNull();
    // The next message runs as before, on the same subscription.
    commit(e.record, "message.send", { taskId, text: "Again" });
    await e.worker.drain();
    expect(e.record.snapshot(taskId).turns.map((each) => each.status)).toEqual([
      "failed",
      "finished",
    ]);
  });

  it("with no type: its own words kept for that turn and subscription, and nothing more done", async () => {
    const refused: ScriptStep = {
      type: "end",
      outcome: "failed",
      failure: { kind: "other", message: "The provider refused this request." },
    };
    const e = engine([[refused]]);
    const taskId = await e.task();
    commit(e.record, "message.send", { taskId, text: "Hello" });
    await e.worker.drain();
    const { turns, messages } = e.record.snapshot(taskId);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      status: "failed",
      failureKind: "other",
      failureMessage: "The provider refused this request.",
      subscriptionId: "codex",
    });
    expect(turns[0]).not.toHaveProperty("failureChoice");
    // Not used up, not signed out, not moved, and not run again.
    const shell = e.record.shell();
    expect(shell.subscriptions.find((each) => each.id === "codex")?.out).toBeNull();
    expect(shell.bots.find((each) => each.agent === "codex")?.subscription).toBe("codex");
    expect(e.scripted.started).toHaveLength(1);
    expect(messages.filter((message) => message.role === "person")).toHaveLength(1);
    const live = e.record
      .eventsAfter(0, { taskId })
      .find((event) => event.kind === "turn.ended")?.payload;
    expect(live).toMatchObject({
      failureKind: "other",
      failureMessage: "The provider refused this request.",
      subscriptionId: "codex",
    });
  });
});

describe("a record a newer build wrote, naming a kind this engine doesn't offer", () => {
  it("keeps its bot and task, and sends nothing to it", () => {
    const path = recordPath();
    const record = testRecord(path, { newId: randomUUID });
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES ('oc-bot', 'Otto', 'null', 'copilot', 'full', 1, 'ready', 'copilot')`,
    ).run();
    const taskId = madeId(commit(record, "task.create", { botId: "oc-bot", title: "Plan" }));
    expect(record.shell().bots.find((each) => each.id === "oc-bot")).toMatchObject({
      agent: "copilot",
      status: "ready",
    });
    const sent = commit(record, "message.send", { taskId, text: "Hello" });
    expect(refusal(sent)).toBe(NOT_OFFERED_LINE);
    expect(record.snapshot(taskId).messages.filter((each) => each.role === "person")).toEqual([]);
    expect(record.snapshot(taskId).turns).toEqual([]);
  });
});

describe("the model a bot's agent runs on, kept with the subscription it was chosen under", () => {
  it("is the bot's subscription when it is chosen, and stays that one when the bot moves", () => {
    const cwd = tempDir("engine-home-");
    const record = testRecord(recordPath(), {
      newId: randomUUID,
      deciders: subscriptionDeciders({ engineHome: cwd }),
    });
    const home = realpathSync(tempDir("codex-work-"));
    const work = madeId(commit(record, "subscription.add", { agent: "codex", name: "Work", home }));
    const shellBot = () => record.shell().bots.find((each) => each.id === "bot-1")!;
    expect(shellBot()).not.toHaveProperty("modelSubscription");
    commit(record, "bot.update", { botId: "bot-1", model: "m1" });
    expect(shellBot()).toMatchObject({ model: "m1", modelSubscription: "codex" });
    // Moved: the choice is still the one made on Codex's own.
    commit(record, "bot.update", { botId: "bot-1", subscription: work });
    expect(shellBot()).toMatchObject({ subscription: work, modelSubscription: "codex" });
    // Chosen again, it is Work's; no model, none.
    commit(record, "bot.update", { botId: "bot-1", model: "m2" });
    expect(shellBot()).toMatchObject({ model: "m2", modelSubscription: work });
    commit(record, "bot.update", { botId: "bot-1", model: null });
    expect(shellBot()).not.toHaveProperty("modelSubscription");
  });
});

describe("migration 35", () => {
  it("keeps every turn and bot as it was, naming no choice, and takes the two new kinds", () => {
    const path = recordPath();
    testRecord(path).close();
    const db = new DatabaseSync(path);
    // The turns' table as schema 34 had it, and its bots without the model's subscription, once
    // the later migrations are undone.
    db.exec(`
      PRAGMA foreign_keys = OFF;
      ${BEFORE_MADE_HOME}
      DROP TABLE turns;
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('queued', 'running', 'finished', 'stopped', 'failed')),
        can_steer INTEGER NOT NULL DEFAULT 0,
        stop_requested INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        failure_kind TEXT CHECK (failure_kind IN ('usage-limit', 'not-found', 'not-signed-in',
          'process-ended', 'engine-restarted', 'model-refused', 'home-changed', 'other')),
        failure_message TEXT,
        resets_at INTEGER,
        stop_reason TEXT CHECK (stop_reason IN ('limit')),
        failure_detail TEXT,
        subscription_id TEXT
      );
      CREATE INDEX turns_by_task ON turns (task_id, status);
      ALTER TABLE bots DROP COLUMN model_subscription;
      UPDATE bots SET model = 'm1' WHERE id = 'bot-1';
      INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
        VALUES ('t1', 'bot-1', 'Plan', 'idle', 1, 1, 0);
      INSERT INTO turns (id, task_id, message_id, status, created_at, failure_kind, failure_message,
          resets_at, subscription_id)
        VALUES
          ('u1', 't1', 'm1', 'failed', 1, 'home-changed', 'Moved.', NULL, 'codex'),
          ('u2', 't1', 'm2', 'running', 2, NULL, NULL, NULL, 'codex'),
          ('u3', 't1', 'm3', 'queued', 3, NULL, NULL, NULL, NULL);
      INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal, turn_id)
        VALUES ('m1', 't1', 'person', 'Hi', 'sent', 1, 1, 'u1');
      INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal)
        VALUES ('u2', 'w', 't1', 'action', 'running', 'Read', '{}', 1);
      INSERT INTO requests (turn_id, id, task_id, kind, prompt, options_json, status, created_at)
        VALUES ('u2', 'q', 't1', 'question', 'Which?', '[]', 'open', 1);
      UPDATE meta SET value = '34' WHERE key = 'schema_version';
    `);
    const before = db.prepare("SELECT * FROM turns ORDER BY id").all();
    const kept = (on: DatabaseSync) =>
      ["messages", "items", "requests"].map((table) =>
        on.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
      );
    const others = kept(db);
    db.close();

    testRecord(path).close();
    const after = new DatabaseSync(path);
    onTestFinished(() => after.close());
    expect(after.prepare("SELECT * FROM turns ORDER BY id").all()).toEqual(
      before.map((row) => ({
        ...{ ...row, failure_choice: null, works_on: null, recovery_json: null },
        read_service: 0,
        used_account: 0,
        read_unproven: 0,
        files_before: null,
        ran_model: null,
        ran_effort: null,
      })),
    );
    // Migration 38 gives each item its times, none for one from before; 40 each message its reply,
    // none; 42 no message from before a place among its turn's calls; 43 each item its changes,
    // none; 46 no message from before a task a reply came back from; 47 each request what it asks
    // to do and when it was answered, none; 48 no message from before a question it answers;
    // 51 no passages quoted from replies; 52 no item from before a call of the engine's own;
    // 55 no request a restart closed; 56 no message from before said in a call; 58 nothing heard of
    // one; 59 no message from before a brief; 67 no message from before a progress note; 85 no
    // message from before who it is from; 86 no item from before a given file it read; 95 no first
    // message of one from before; 96 no message from before another bot it was handed to; 97 no
    // request from before who answered it; and from `CHAT_MIGRATION` no message from before the
    // service it came through, nor a turn from before words from one or an account used, and from
    // `WORK_MIGRATION` none that started real work there; from `SETTING_LINES_MIGRATION` no message
    // from before a bot's change to a setting.
    const [messages, items, requests] = others;
    const unreplied = messages?.map((row) => ({
      ...row,
      reply_json: null,
      calls_before: null,
      from_task: null,
      answers_json: null,
      quotes_json: null,
      call_id: null,
      heard_up_to: null,
      brief_json: null,
      progress: null,
      missed_run_json: null,
      person_id: null,
      allowed: null,
      runs_used: null,
      first_message_id: null,
      handed_to_json: null,
      via: null,
      unproven: null,
      work: null,
      change_json: null,
      app_id: null,
    }));
    const untimed = items?.map((row) => ({
      ...row,
      started_at: null,
      ended_at: null,
      changes_json: null,
      engine_tool: null,
      engine_title: null,
      engine_existed: null,
      files_read_json: null,
    }));
    const unasked = requests?.map((row) => ({
      ...row,
      action_json: null,
      answered_at: null,
      closed_by_restart: null,
      item_id: null,
      answered_by: null,
    }));
    expect(kept(after)).toEqual([unreplied, untimed, unasked]);
    expect(after.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    expect(after.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    // A model chosen before is kept, the subscription it was chosen under unknown.
    expect(
      after.prepare("SELECT model, model_subscription FROM bots WHERE id = 'bot-1'").get(),
    ).toEqual({ model: "m1", model_subscription: null });
    for (const kind of ["auth-required", "choice-needed"]) {
      after.prepare("UPDATE turns SET failure_kind = ? WHERE id = 'u1'").run(kind);
    }
    expect(() =>
      after.prepare("UPDATE turns SET failure_kind = 'made-up' WHERE id = 'u1'").run(),
    ).toThrow();
  });
});

describe("every write that would start a turn for a bot this engine can't run", () => {
  /** A record with Codex's `bot-1`, a ready Copilot bot a newer build wrote, and a task of each. */
  function record() {
    const path = recordPath();
    const made = testRecord(path, { newId: randomUUID });
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES ('oc', 'Otto', 'null', 'copilot', 'full', 1, 'ready', 'copilot')`,
    ).run();
    const codexTask = madeId(commit(made, "task.create", { botId: "bot-1", title: "Codex" }));
    const otto = madeId(commit(made, "task.create", { botId: "oc", title: "Otto" }));
    /** How many tasks, messages and turns the record holds. */
    const counts = () =>
      ["tasks", "messages", "turns"].map((table) =>
        Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n),
      );
    return { record: made, db, codexTask, otto, counts };
  }

  it("a new task with a first message, with or without a link, refused; an empty one made", () => {
    const { record: r, codexTask, counts } = record();
    const before = counts();
    const link = [codexTask];
    for (const payload of [{ text: "Hello" }, { text: "Hello", links: link }]) {
      const result = commit(r, "task.create", { botId: "oc", title: "", ...payload });
      expect(refusal(result)).toBe(NOT_OFFERED_LINE);
      expect(result.events).toEqual([]);
    }
    expect(counts()).toEqual(before);
    expect(refusal(commit(r, "task.create", { botId: "oc", title: "Empty" }))).toBeNull();
    // Codex's, as before.
    const sent = commit(r, "task.create", {
      botId: "bot-1",
      title: "",
      text: "Hello",
      links: link,
    });
    expect(refusal(sent)).toBeNull();
    expect(counts()).toEqual([before[0]! + 2, before[1]! + 1, before[2]! + 1]);
  });

  it("a task another bot starts: closed to it says so first, then refused, nothing kept", () => {
    const { record: r, db, codexTask, counts } = record();
    const before = counts();
    const start = { botId: "oc", text: "Help", startedBy: { botId: "bot-1", taskId: codexTask } };
    expect(refusal(commit(r, "task.start", start))).toBe(NOT_OFFERED_LINE);
    db.prepare(`UPDATE bots SET closed_to_json = '["bot-1"]' WHERE id = 'oc'`).run();
    expect(refusal(commit(r, "task.start", start))).toBe("You can't message Otto.");
    expect(counts()).toEqual(before);
    const own = { botId: "bot-1", text: "Help", startedBy: { botId: "bot-1", taskId: codexTask } };
    expect(refusal(commit(r, "task.start", own))).toBeNull();
  });

  it("a routine's Run now refused; its due run kept as failed, its schedule moved on, nothing sent", () => {
    const { record: r, db, counts } = record();
    const at = 10_000_000;
    // A routine a newer build made for it: none can be made for it here.
    const created = commit(r, "checkin.create", {
      botId: "bot-1",
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "every", ms: 3_600_000, anchor: at },
    });
    expect(refusal(created)).toBeNull();
    const checkInId = created.events[0]?.payload.checkIn as { id: string; nextRunAt: number };
    db.prepare("UPDATE check_ins SET bot_id = 'oc' WHERE id = ?").run(checkInId.id);
    const before = counts();
    expect(refusal(commit(r, "checkin.run", { checkInId: checkInId.id }))).toBe(NOT_OFFERED_LINE);
    const due = checkInId.nextRunAt;
    const fired = r.commit({
      id: `effect:checkin:${checkInId.id}:${due}`,
      kind: "checkin.fire",
      payload: { checkInId: checkInId.id, slot: due },
      at: due,
    });
    const ran = fired.events.find((event) => event.kind === "checkin.ran")?.payload as {
      run: { status: string; reason: string; taskId: string | null; turnId: string | null };
      fields: { nextRunAt: number };
    };
    expect(ran.run).toMatchObject({
      status: "failed",
      reason: NOT_OFFERED_LINE,
      taskId: null,
      turnId: null,
    });
    expect(ran.fields.nextRunAt).toBeGreaterThan(due);
    expect(fired.events.map((event) => event.kind)).toEqual(["checkin.ran"]);
    expect(counts()).toEqual(before);
  });

  /** A turn of `taskId` that has ended, with an open question and an open approval on it. */
  function endedTurnWithRequests(db: DatabaseSync, taskId: string, id: string) {
    db.prepare(
      `INSERT INTO turns (id, task_id, message_id, status, created_at, ended_at)
       VALUES (?, ?, ?, 'stopped', 1, 2)`,
    ).run(id, taskId, `${id}-m`);
    for (const [request, kind] of [
      ["q", "question"],
      ["a", "approval"],
    ] as const) {
      db.prepare(
        `INSERT INTO requests (turn_id, id, task_id, kind, prompt, options_json, status, created_at)
         VALUES (?, ?, ?, ?, 'Which?', '[{"id":"yes","label":"Yes"}]', 'open', 1)`,
      ).run(id, request, taskId, kind);
    }
  }
  const statusOf = (db: DatabaseSync, turnId: string, id: string) =>
    db.prepare("SELECT status FROM requests WHERE turn_id = ? AND id = ?").get(turnId, id)?.status;

  it("a late answer to a question refused and left open; an old approval closed as before", () => {
    const { record: r, db, otto, codexTask, counts } = record();
    endedTurnWithRequests(db, otto, "u-oc");
    endedTurnWithRequests(db, codexTask, "u-codex");
    const before = counts();
    const answer = (turnId: string, requestId: string) =>
      commit(r, "request.answer", { turnId, requestId, answer: { optionId: "yes" } });
    expect(refusal(answer("u-oc", "q"))).toBe(NOT_OFFERED_LINE);
    expect(statusOf(db, "u-oc", "q")).toBe("open");
    const approval = answer("u-oc", "a");
    expect(refusal(approval)).toBeNull();
    expect(approval.events.map((event) => event.kind)).toEqual([
      "request.answered",
      "request.closed",
    ]);
    expect(counts()).toEqual(before);
    // Codex's question, answered late, starts a turn as before.
    expect(refusal(answer("u-codex", "q"))).toBeNull();
    expect(counts()).toEqual([before[0], before[1]! + 1, before[2]! + 1]);
  });

  it("an answer taken while its turn ran, then forwarded once it ended: kept, and no turn for it", () => {
    const { record: r, db, otto, codexTask, counts } = record();
    endedTurnWithRequests(db, otto, "u-oc");
    endedTurnWithRequests(db, codexTask, "u-codex");
    db.prepare(
      `UPDATE requests SET status = 'answered', answer_json = '{"optionId":"yes"}' WHERE id = 'q'`,
    ).run();
    const before = counts();
    const forward = (turnId: string) => commit(r, "request.forward", { turnId, requestId: "q" });
    expect(forward("u-oc").events).toEqual([]);
    expect(statusOf(db, "u-oc", "q")).toBe("answered");
    expect(counts()).toEqual(before);
    expect(forward("u-codex").events.map((event) => event.kind)).toContain("message.sent");
  });
});

describe("work already queued for a bot that can't run now", () => {
  it("ends failed, saying why, and starts no program, another agent's least of all", async () => {
    const e = engine([[SAY]]);
    const taskId = await e.task();
    const botId = e.record.snapshot(taskId).task!.botId;
    commit(e.record, "message.send", { taskId, text: "Hello" });
    // A newer build's record names another agent for it before the turn starts.
    const db = new DatabaseSync(e.path);
    onTestFinished(() => db.close());
    db.prepare("UPDATE bots SET agent = 'copilot', subscription = 'copilot' WHERE id = ?").run(
      botId,
    );
    await e.worker.drain();
    expect(e.record.snapshot(taskId).turns).toMatchObject([
      { status: "failed", failureKind: "other", failureMessage: NOT_OFFERED_LINE },
    ]);
    expect(e.scripted.started).toEqual([]);
  });
});

describe("a bot a newer build made on an agent this one doesn't offer, kept as it is", () => {
  /** A record with Codex's `bot-1` and that bot, `oc`, each with a task. */
  function record() {
    const path = recordPath();
    const made = testRecord(path, { newId: randomUUID });
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription,
         model, model_subscription)
       VALUES ('oc', 'Otto', 'null', 'copilot', 'full', 1, 'ready', 'copilot', 'm', 'copilot')`,
    ).run();
    const rowOf = (id: string) => ({ ...db.prepare("SELECT * FROM bots WHERE id = ?").get(id) });
    return { record: made, db, rowOf };
  }

  it("is never copied, edited, renamed or given a picture: nothing kept, its row as it was", () => {
    const { record: r, rowOf } = record();
    const before = rowOf("oc");
    const picture = { creature: "owl", colour: "teal" };
    for (const [kind, payload] of [
      ["bot.duplicate", { botId: "oc", name: "Otto copy" }],
      ["bot.rename", { botId: "oc", name: "Ottilie" }],
      ["bot.rename", { botId: "oc", name: "Ottilie", by: "bot" }],
      ["bot.update", { botId: "oc", label: "Work" }],
      ["bot.update", { botId: "oc", model: "other" }],
      ["bot.update", { botId: "oc", closedTo: [] }],
      ["bot.update", { botId: "oc", agent: "codex" }],
      ["bot.picture", { botId: "oc", picture }],
    ] as const) {
      const result = commit(r, kind, payload);
      expect(refusal(result), `${kind} ${JSON.stringify(payload)}`).toBe(NOT_OFFERED_LINE);
      expect(result.events, kind).toEqual([]);
    }
    expect(rowOf("oc")).toEqual(before);
    expect(r.shell().bots.map((bot) => bot.id)).toContain("oc");
  });

  it("refuses an Undo of its rename, and a message waiting to be sent now or again", () => {
    const { record: r, db, rowOf } = record();
    db.prepare(
      "UPDATE bots SET previous_name = 'Old', rename_id = 'r1', name_by = 'person' WHERE id = 'oc'",
    ).run();
    const before = rowOf("oc");
    expect(refusal(commit(r, "bot.rename.undo", { botId: "oc", renameId: "r1" }))).toBe(
      NOT_OFFERED_LINE,
    );
    expect(rowOf("oc")).toEqual(before);
    const taskId = madeId(commit(r, "task.create", { botId: "oc", title: "Plan" }));
    db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
       VALUES ('m1', ?, 'person', 'Hi', 'steered', 1, 1)`,
    ).run(taskId);
    db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
       VALUES ('m2', ?, 'person', 'Hi', 'sent', 1, 2)`,
    ).run(taskId);
    db.prepare(
      "INSERT INTO turns (id, task_id, message_id, status, created_at) VALUES ('q', ?, 'm2', 'queued', 1)",
    ).run(taskId);
    // A steered message its turn could not take ends as not run, saying why; nothing starts.
    const starts = () =>
      Number(db.prepare("SELECT count(*) AS n FROM effects WHERE kind = 'turn.start'").get()?.n);
    const startsBefore = starts();
    // The runner's own id for this requeue.
    const requeueCommand = {
      id: "m1:requeue",
      kind: "message.requeue",
      payload: { messageId: "m1" },
      at: 5000,
    };
    const requeue = r.commit(requeueCommand);
    expect(refusal(requeue)).toBeNull();
    expect(starts()).toBe(startsBefore);
    expect(requeue.events.at(-1)).toMatchObject({
      kind: "turn.ended",
      payload: { status: "failed", failureKind: "other", failureMessage: NOT_OFFERED_LINE },
    });
    const sendNow = commit(r, "queued.send-now", { messageId: "m2" });
    expect(refusal(sendNow)).toBe(NOT_OFFERED_LINE);
    expect(r.snapshot(taskId).turns.map((turn) => turn.status)).toEqual(["queued", "failed"]);
    // Replayed, by its own id or by another command: no second turn, and still nothing starts.
    const replayed = r.commit(requeueCommand);
    expect(replayed.committed).toBe(false);
    expect(replayed.receipt).toEqual(requeue.receipt);
    expect(replayed.events).toEqual(requeue.events);
    commit(r, "message.requeue", { messageId: "m1" });
    expect(r.snapshot(taskId).turns.map((turn) => turn.status)).toEqual(["queued", "failed"]);
    expect(starts()).toBe(startsBefore);
  });

  it("is never asked to name a task, whatever adapter there is for it", async () => {
    const { record: r, db } = record();
    const taskId = madeId(commit(r, "task.create", { botId: "oc", title: "Plan" }));
    db.prepare(
      `INSERT INTO messages (id, task_id, role, text, status, created_at, ordinal)
       VALUES ('m1', ?, 'person', 'Plan the garden', 'whole', 1, 1)`,
    ).run(taskId);
    let asked = 0;
    const copilot = {
      ...copilotReady,
      nameTask: async () => (asked++, "A name"),
    };
    const namer = createNamer({
      record: r,
      agents: new Map([["copilot", copilot]]),
      resolveBot: async () => ({ folder: "/nowhere", agent: "copilot", instructions: "" }),
    });
    onTestFinished(() => namer.close());
    const answer = await namer.callers["task.name.again"]!(
      { taskId },
      new AbortController().signal,
    );
    expect(answer).toMatchObject({ value: { status: "failed" } });
    expect(asked).toBe(0);
  });

  it("leaves a Codex bot's copy, edit, rename and picture as they were", () => {
    const { record: r } = record();
    for (const [kind, payload] of [
      ["bot.duplicate", { botId: "bot-1", name: "Bot copy" }],
      ["bot.update", { botId: "bot-1", label: "Work" }],
      ["bot.rename", { botId: "bot-1", name: "Bot two" }],
      ["bot.picture", { botId: "bot-1", picture: { creature: "owl", colour: "teal" } }],
    ] as const) {
      expect(refusal(commit(r, kind, payload)), kind).toBeNull();
    }
  });

  it("gives a copy its source's model choice as kept, not one made now", () => {
    const { record: r, db } = record();
    // Codex's bot chose its model on Work, then moved to its default: no choice counts there.
    db.prepare(
      "UPDATE bots SET model = 'm1', model_subscription = 'work', subscription = 'codex' WHERE id = 'bot-1'",
    ).run();
    const copy = madeId(commit(r, "bot.duplicate", { botId: "bot-1", name: "Bot copy" }));
    expect(
      db.prepare("SELECT model, model_subscription, subscription FROM bots WHERE id = ?").get(copy),
    ).toEqual({ model: "m1", model_subscription: "work", subscription: "codex" });
  });
});

describe("a bot's permissions changed as its turn is about to start", () => {
  /**
   * A Codex bot behind the engine's own resolver, and a change committed while the resolver runs,
   * after it has read the record: the turn must not start on what it read.
   */
  function engineWith(change: (record: EngineRecord, botId: string) => void) {
    const path = recordPath();
    const record = testRecord(path, { newId: randomUUID });
    const root = tempDir("bots-");
    const clock = manualClock();
    clock.advance(10_000);
    const scripted = new ScriptedAgent({ turns: [[SAY], [SAY]], sessionId: "session-1" });
    const adapter: AgentAdapter = {
      kind: "codex",
      capabilities: () => scripted.capabilities(),
      openSession: (input) => (afterOpen?.(), scripted.openSession(input)),
    };
    let afterOpen: (() => void) | undefined;
    let pending = true;
    const real = createBotResolver({ record, botsRoot: root, rules: "" });
    const resolveBot = async (botId: string) => {
      const resolved = await real(botId);
      if (pending) {
        pending = false;
        change(record, botId);
      }
      return resolved;
    };
    const runner = createTurnRunner({
      record,
      agents: new Map([["codex", adapter]]),
      resolveBot,
      live: new Live(),
      clock,
      env: { ENGINE_TEST: "yes" },
    });
    onTestFinished(() => runner.close());
    const worker = record.startWorker({
      handlers: { ...runner.handlers, ...botEffectHandlers(record, root) },
      now: clock.now,
    });
    const setUp = async (permissions: "full" | "ask") => {
      const made = commit(record, "bot.create", {
        name: "Ada",
        job: "Helps.",
        agent: "codex",
        permissions,
      });
      await worker.drain();
      const taskId = madeId(commit(record, "task.create", { botId: madeId(made), title: "Plan" }));
      return { taskId, botId: madeId(made) };
    };
    const turn = async (taskId: string) => {
      commit(record, "message.send", { taskId, text: "Hello" });
      await worker.drain();
      return record.snapshot(taskId).turns.at(-1)!;
    };
    return { record, scripted, setUp, turn, onOpen: (fn: () => void) => (afterOpen = fn) };
  }
  const setPermissions = (to: "full" | "ask") => (record: EngineRecord, botId: string) =>
    commit(record, "bot.update", { botId, permissions: to });

  it("from full access to ask: the turn starts with ask, never with full access", async () => {
    const e = engineWith(setPermissions("ask"));
    const { taskId } = await e.setUp("full");
    expect(await e.turn(taskId)).toMatchObject({ status: "finished" });
    expect(e.scripted.opened.map((each) => each.permissionMode)).toEqual(["ask"]);
  });

  it("from ask to full access: the turn starts on the change, never on what was read before", async () => {
    const e = engineWith(setPermissions("full"));
    const { taskId } = await e.setUp("ask");
    expect(await e.turn(taskId)).toMatchObject({ status: "finished" });
    expect(e.scripted.opened.map((each) => each.permissionMode)).toEqual(["full-access"]);
  });

  it("changed once the turn has begun: the begun turn keeps what it began with", async () => {
    const e = engineWith(() => {});
    const { taskId, botId } = await e.setUp("full");
    e.onOpen(() => setPermissions("ask")(e.record, botId));
    expect(await e.turn(taskId)).toMatchObject({ status: "finished" });
    expect(e.scripted.opened.map((each) => each.permissionMode)).toEqual(["full-access"]);
  });
});

describe("a newer build's bot, on a build that knows its agent and doesn't offer it", () => {
  /**
   * Codex's `bot-1` with a folder, and that bot `oc`, with a folder of its own whose `bot.json` names
   * Copilot, an instruction file, a skill and a field this build doesn't know, as a newer build
   * leaves them; both rows ready, each with a task.
   */
  function newer() {
    const path = recordPath();
    const record = testRecord(path, {
      newId: randomUUID,
      deciders: subscriptionDeciders({ engineHome: tempDir("engine-home-") }),
    });
    const root = tempDir("bots-");
    createBot(root, { id: "oc", name: "Otto", agent: "codex", permissions: "full", at: 1 });
    createBot(root, { id: "bot-1", name: "Bot", agent: "codex", permissions: "full", at: 0 });
    const json = join(root, "oc", "bot.json");
    const file = JSON.parse(readFileSync(json, "utf8")) as Record<string, unknown>;
    writeFileSync(
      json,
      `${JSON.stringify({ ...file, agent: "copilot", newer: { kept: true } }, null, 2)}\n`,
    );
    mkdirSync(join(root, "oc", "skills", "notes"), { recursive: true });
    writeFileSync(join(root, "oc", "skills", "notes", "SKILL.md"), "Take notes.");
    writeFileSync(join(root, "oc", "notes.md"), "Plan.");
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES ('oc', 'Otto', 'null', 'copilot', 'full', 1, 'ready', 'copilot')`,
    ).run();
    const folder = () => snapshotFolder(join(root, "oc"));
    const row = () => ({ ...db.prepare("SELECT * FROM bots WHERE id = 'oc'").get() });
    return { path, record, root, db, folder, row };
  }
  /** Every file under `dir`, by its path, with its bytes. */
  const snapshotFolder = (dir: string): Record<string, string> =>
    Object.fromEntries(
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => {
          const at = join(entry.parentPath, entry.name);
          return [at.slice(dir.length + 1), readFileSync(at, "utf8")];
        }),
    );

  it("is read as any ready bot is: its settings, files, skills and folder", async () => {
    const { root } = newer();
    expect(readBot(root, "oc")).toMatchObject({ id: "oc", name: "Otto", agent: "copilot" });
    expect(readBotFile(root, "oc", "AGENTS.md")).toMatchObject({ text: expect.any(String) });
    expect(listBotFiles(root, "oc").map((each) => each.name)).toContain("AGENTS.md");
    expect(readBotSkill(root, "oc", "notes")).toBe("Take notes.");
    expect(readBotPiece(root, "oc", "notes.md", 0, 4, 1024)).toMatchObject({ size: 5 });
    expect(readBotPicture(root, "oc")).toBeUndefined();
    const listed = await listBotFolder(root, "oc", "", null, 50);
    expect(JSON.stringify(listed)).toContain("notes.md");
  });

  it("is never written: its files, its bot.json and its unknown fields stay as they were", () => {
    const { root, folder } = newer();
    const before = folder();
    expect(() => writeBotFile(root, "oc", "notes.md", "Changed.", null)).toThrow();
    expect(() => removeBot(root, "oc", 5)).toThrow();
    expect(folder()).toEqual(before);
    expect(before["bot.json"]).toContain('"newer"');
  });

  it("is never removed, put back, purged or undone, and its folder stays where it is", () => {
    const { record: r, db, folder, row } = newer();
    const before = [folder(), row()];
    for (const kind of ["bot.remove", "bot.restore", "bot.purge"]) {
      const result = commit(r, kind, { botId: "oc" });
      expect(refusal(result), kind).toBe(NOT_OFFERED_LINE);
      expect(result.events, kind).toEqual([]);
    }
    db.prepare("UPDATE bots SET status = 'removed', removed_entry = 'oc-1' WHERE id = 'oc'").run();
    for (const kind of ["bot.restore", "bot.purge"]) {
      expect(refusal(commit(r, kind, { botId: "oc" })), kind).toBe(NOT_OFFERED_LINE);
    }
    db.prepare("UPDATE bots SET status = 'ready', removed_entry = NULL WHERE id = 'oc'").run();
    expect([folder(), row()]).toEqual(before);
  });

  it("is never moved to another subscription, of its own agent or to its agent's default", () => {
    const { record: r, db, row } = newer();
    db.prepare(
      "INSERT INTO subscriptions (id, agent, name, home, created_at) VALUES ('w', 'copilot', 'W', ?, 1), ('w2', 'copilot', 'W2', ?, 1)",
    ).run(realpathSync(tempDir("w-")), realpathSync(tempDir("w2-")));
    db.prepare(
      `UPDATE bots SET subscription = 'w', commands_json = '[{"name":"plan"}]',
         commands_at = 7, commands_under = 'w', commands_rev = 3 WHERE id = 'oc'`,
    ).run();
    const before = row();
    for (const payload of [
      { subscription: null },
      { subscription: "w2" },
      { subscription: "w2", label: "Work" },
    ]) {
      const result = commit(r, "bot.update", { botId: "oc", ...payload });
      expect(refusal(result), JSON.stringify(payload)).toBe(NOT_OFFERED_LINE);
      expect(result.events).toEqual([]);
    }
    expect(row()).toEqual(before);
    // Codex's bot moves between its own as before.
    const home = realpathSync(tempDir("codex-work-"));
    const work = madeId(commit(r, "subscription.add", { agent: "codex", name: "Work", home }));
    expect(refusal(commit(r, "bot.update", { botId: "bot-1", subscription: work }))).toBeNull();
  });

  it("keeps its row as it was when a start adopts a folder its list of who may message it names", async () => {
    const { record: r, root, db, row } = newer();
    db.prepare(`UPDATE bots SET closed_to_json = '["lost"]' WHERE id = 'oc'`).run();
    createBot(root, { id: "lost", name: "Lost", agent: "codex", permissions: "full", at: 2 });
    const before = row();
    await checkBots({ record: r, botsRoot: root, at: 5000 });
    expect(r.shell().bots.map((each) => each.id)).toContain("lost");
    expect(row()).toEqual(before);
  });

  it("at a start, a folder of such a bot is never adopted or moved, orphaned or under a removed bot's id", () => {
    const { record: r, root, db } = newer();
    // Its folder with no row; and its folder under the id of a bot this build removed.
    db.prepare("DELETE FROM bots WHERE id = 'oc'").run();
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription, removed_entry)
       VALUES ('gone', 'Gone', 'null', 'codex', 'full', 1, 'removed', 'codex', NULL)`,
    ).run();
    renameSync(join(root, "oc"), join(root, "gone"));
    const json = join(root, "gone", "bot.json");
    writeFileSync(json, readFileSync(json, "utf8").replace('"id": "oc"', '"id": "gone"'));
    createBot(root, { id: "oc", name: "Otto", agent: "codex", permissions: "full", at: 1 });
    const ocJson = join(root, "oc", "bot.json");
    writeFileSync(
      ocJson,
      readFileSync(ocJson, "utf8").replace('"agent": "codex"', '"agent": "copilot"'),
    );
    const folders = () => [snapshotFolder(join(root, "oc")), snapshotFolder(join(root, "gone"))];
    const before = folders();
    const shellBefore = r.shell().bots.map((each) => [each.id, each.status]);
    checkBots({ record: r, botsRoot: root, at: 5000 });
    expect(folders()).toEqual(before);
    expect(r.shell().bots.map((each) => [each.id, each.status])).toEqual(shellBefore);
  });

  it("runs no work queued for it before: it settles as skipped, its folder and row as they were", async () => {
    const { record: r, root, folder, row } = newer();
    const before = [folder(), row()];
    const handlers = botEffectHandlers(r, root);
    for (const [kind, payload] of [
      ["bot.change", { botId: "oc", change: { label: "Work" } }],
      ["bot.picture", { botId: "oc", picture: null }],
      ["bot.remove", { botId: "oc", at: 5 }],
      ["bot.purge", { botId: "oc", entry: "oc" }],
    ] as const) {
      const report = await handlers[kind]!({ payload } as never);
      expect(report, kind).toMatchObject({ payload: { skipped: true } });
      const settled = r.commit({ id: randomUUID(), ...report!, at: 5000 });
      expect(refusal(settled), kind).toBeNull();
    }
    expect([folder(), row()]).toEqual(before);
  });

  it("keeps its folder through a restart, neither adopted, moved nor repaired", () => {
    const { record: r, root, folder, row } = newer();
    const before = [folder(), row()];
    checkBots({ record: r, botsRoot: root, at: 5000 });
    expect([folder(), row()]).toEqual(before);
    expect(r.shell().bots.find((each) => each.id === "oc")).toMatchObject({ status: "ready" });
  });

  it("is shown as missing at a restart when its folder is gone, as a bot of any kind is", () => {
    const { record: r, root, row } = newer();
    rmSync(join(root, "oc"), { recursive: true });
    checkBots({ record: r, botsRoot: root, at: 5000 });
    expect(row()).toMatchObject({ status: "failed", failure: "missing" });
  });

  it("gets no new routine; one of its routines is paused or removed, never changed or turned on", () => {
    const { record: r, db } = newer();
    const schedule = { kind: "every", ms: 3_600_000, anchor: 10_000_000 };
    expect(
      refusal(commit(r, "checkin.create", { botId: "oc", name: "M", text: "T", schedule })),
    ).toBe(NOT_OFFERED_LINE);
    // A routine a newer build made for it.
    const made = commit(r, "checkin.create", { botId: "bot-1", name: "M", text: "T", schedule });
    const id = (made.events[0]?.payload.checkIn as { id: string }).id;
    db.prepare("UPDATE check_ins SET bot_id = 'oc' WHERE id = ?").run(id);
    expect(refusal(commit(r, "checkin.update", { checkInId: id, name: "N" }))).toBe(
      NOT_OFFERED_LINE,
    );
    const skip = { checkInId: id, ifChange: id, slot: schedule.anchor, skip: true };
    expect(refusal(commit(r, "checkin.skip", skip))).toBe(NOT_OFFERED_LINE);
    expect(refusal(commit(r, "checkin.disable", { checkInId: id }))).toBeNull();
    expect(refusal(commit(r, "checkin.enable", { checkInId: id }))).toBe(NOT_OFFERED_LINE);
    expect(refusal(commit(r, "checkin.remove", { checkInId: id }))).toBeNull();
  });

  it("refuses a change to a subscription a newer build added for that agent", () => {
    const { record: r, db } = newer();
    db.prepare(
      "INSERT INTO subscriptions (id, agent, name, home, created_at) VALUES ('w', 'copilot', 'W', ?, 1)",
    ).run(realpathSync(tempDir("w-")));
    for (const [kind, payload] of [
      ["subscription.rename", { subscriptionId: "w", name: "X" }],
      ["subscription.remove", { subscriptionId: "w" }],
      ["subscription.home.confirm", { subscriptionId: "w" }],
    ] as const) {
      expect(refusal(commit(r, kind, payload)), kind).toBe(NOT_OFFERED_LINE);
    }
  });

  it("is never the agent a bring-over starts with", () => {
    const { record: r } = newer();
    const start = { home: "hermes-0123456789abcdef", bots: ["x"], agent: "copilot" };
    expect(refusal(commit(r, "import.start", start))).toBe(NOT_OFFERED_LINE);
    expect(refusal(commit(r, "import.start", { ...start, agent: "x" }))).toBe(
      "Choose an agent for the bots.",
    );
  });

  it("says why in one sentence with one full stop", () => {
    const { record: r } = newer();
    expect(refusal(commit(r, "bot.create", { name: "Bo", job: "J", agent: "copilot" }))).toBe(
      NOT_OFFERED_LINE,
    );
    expect(refusal(commit(r, "bot.update", { botId: "bot-1", agent: "copilot" }))).toBe(
      NOT_OFFERED_LINE,
    );
  });

  it("is brought nothing more into, whatever the bring-over finds, and a Codex bot still is", () => {
    const { record: r, db } = newer();
    db.prepare("UPDATE bots SET source = 'src-oc' WHERE id = 'oc'").run();
    db.prepare("UPDATE bots SET source = 'src-1' WHERE id = 'bot-1'").run();
    expect(
      refusal(
        r.commit({
          id: randomUUID(),
          kind: "import.bot",
          payload: { source: "src-oc", name: "Otto", agent: "codex" },
          at: 5000,
        }),
      ),
    ).toBe(NOT_OFFERED_LINE);
    expect(
      r.commit({
        id: randomUUID(),
        kind: "import.bot",
        payload: { source: "src-1", name: "Bot", agent: "codex" },
        at: 5000,
      }).receipt.made,
    ).toEqual(["bot-1"]);
    const ocTask = madeId(commit(r, "task.create", { botId: "oc", title: "T" }));
    const work = (kind: string, payload: Payload) =>
      refusal(r.commit({ id: randomUUID(), kind, payload, at: 5000 }));
    expect(work("import.files", { botId: "oc", files: [] })).toBe(NOT_OFFERED_LINE);
    expect(work("import.task", { source: "chat-oc", botId: "oc", title: "C", main: false })).toBe(
      NOT_OFFERED_LINE,
    );
    expect(work("import.messages", { taskId: ocTask, entries: [] })).toBe(NOT_OFFERED_LINE);
    expect(work("import.line", { taskId: ocTask, importId: "i", product: "openclaw" })).toBe(
      NOT_OFFERED_LINE,
    );
    // A chat brought over before into it is not given back.
    db.prepare("UPDATE tasks SET source = 'chat-old' WHERE id = ?").run(ocTask);
    expect(work("import.task", { source: "chat-old", botId: "oc", title: "C", main: false })).toBe(
      NOT_OFFERED_LINE,
    );
  });
});

describe("the engine's resolver, held to the record before a turn begins", () => {
  // Synthetic: no resolver of the engine answers settings the record doesn't hold. Each case hands
  // the runner the engine's own resolver, its `current` kept, with one setting of its answer
  // stale, as a resolver that went wrong would: the turn starts nothing.
  const cases: [string, (setup: BotSetup) => BotSetup][] = [
    ["its settings as they are", (setup) => setup],
    ["a stale home", (setup) => ({ ...setup, home: "/elsewhere" })],
    ["a stale permission", (setup) => ({ ...setup, permissions: "full-access" })],
    ["a stale subscription", (setup) => ({ ...setup, subscription: "other" })],
    ["a stale model", (setup) => ({ ...setup, model: "unchosen" })],
    [
      "a stale list of the tools it asks about",
      (setup) => ({ ...setup, askFirst: ["mcp__clawtrate__message_bot"] }),
    ],
  ];
  for (const [name, stale] of cases) {
    it(`${name === "its settings as they are" ? "runs on" : "never runs on"} ${name}`, async () => {
      const record = testRecord(recordPath(), { newId: randomUUID });
      const root = tempDir("bots-");
      const scripted = new ScriptedAgent({ turns: [[SAY]], sessionId: "s-1" });
      const adapter: AgentAdapter = {
        kind: "codex",
        capabilities: () => scripted.capabilities(),
        openSession: (input) => scripted.openSession(input),
      };
      const real = createBotResolver({ record, botsRoot: root, rules: "" });
      const resolveBot = Object.assign(
        async (botId: string) => {
          const setup = await real(botId);
          return setup === undefined ? undefined : stale(setup);
        },
        { current: real.current },
      );
      const runner = createTurnRunner({
        record,
        agents: new Map([["codex", adapter]]),
        resolveBot,
        live: new Live(),
        clock: manualClock(),
        env: {},
      });
      onTestFinished(() => runner.close());
      const worker = record.startWorker({
        handlers: { ...runner.handlers, ...botEffectHandlers(record, root) },
      });
      const made = commit(record, "bot.create", {
        name: "Ada",
        job: "Helps.",
        agent: "codex",
        permissions: "ask",
        model: "chosen",
      });
      await worker.drain();
      const taskId = madeId(commit(record, "task.create", { botId: madeId(made), title: "P" }));
      commit(record, "message.send", { taskId, text: "Hello" });
      await worker.drain();
      if (name === "its settings as they are") {
        expect(record.snapshot(taskId).turns.at(-1)).toMatchObject({ status: "finished" });
        expect(scripted.opened).toHaveLength(1);
        return;
      }
      expect(record.snapshot(taskId).turns.at(-1)).toMatchObject({
        status: "failed",
        failureMessage: SETTINGS_CHANGED_LINE,
      });
      expect(scripted.opened).toEqual([]);
    });
  }
});
