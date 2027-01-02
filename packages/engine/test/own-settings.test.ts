// A bot changes its own settings from its chat (#4094): on an engine whose bot runs on the scripted
// agent, its turns call `set_job`, `set_instructions` and `set_asking`, then say what the call read
// back. Each check holds the file or the record to the write Settings makes, the line to its Undo,
// and Ask before changes to what the bot may do: turn it on, from its next run. Asking to turn it
// off is in `stop-asking.test.ts`.
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentCapabilities,
  type ScriptStep,
} from "@clawtrate/agents";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { asMessage } from "../src/bots/files.ts";
import { createBot, readBotFile, writeBotFile } from "../src/bots/index.ts";
import {
  SETTING_CHANGED_SINCE,
  SETTING_NOTHING_TO_UNDO,
  undoSetting,
} from "../src/bots/own-settings.ts";
import { ENGINE_PROTOCOL, startEngine, TOOLS_RULES } from "../src/index.ts";
import type { EngineRecord } from "../src/record.ts";
import { openDatabase } from "../src/schema.ts";
import { setInstructions, setJob } from "../src/tools/own-settings.ts";
import { ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import type { Command, CommitResult } from "../src/types.ts";
import { SETTING_UNDO_UNFINISHED } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { connect, owner, SECRET, until, type Frame, type Peer } from "./socket.ts";

// A second credential that may read and operate but not manage.
const OPERATOR = "operator-secret-4094-4c1d-9f70-3e5a";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === OPERATOR
        ? ["read", "operate"]
        : real.credentialScopes(credential, ownerSecret),
  };
});

let ids = 0;
async function send(peer: Peer, t: "command" | "call" | "read", kind: string, payload: Frame) {
  const id = `s-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => frame.id === id && (frame.t === "result" || frame.t === "answer"));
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
  (shown.turns as Frame[]).filter((turn) => turn.status !== "running" && turn.status !== "queued")
    .length >= count;

const tool = (id: string, name: string, input: Frame): ScriptStep => ({
  type: "tool",
  id,
  tool: name,
  input,
  tell: true,
});

/**
 * An engine whose one bot, Ada, plays the script `plays` names for each message's text, in a task
 * named Chores. A session opened again (its files changed) still plays by the message. `opened`
 * keeps the mode each session was opened with; `capabilities` are the agent's own, for one the
 * engine can't hold to ask first. `prepare` is given the engine's new record before it starts: the
 * engine holds it alone from then on.
 */
async function engineWith(
  plays: Record<string, ScriptStep[]>,
  permissions: "ask" | "full" = "ask",
  capabilities: Partial<AgentCapabilities> = {},
  prepare?: (db: DatabaseSync) => void,
) {
  const home = join(tempDir("engine-own-settings-"), "home");
  if (prepare !== undefined) {
    mkdirSync(home);
    const db = openDatabase(join(home, "record.sqlite"));
    try {
      prepare(db);
    } finally {
      db.close();
    }
  }
  const opened: (string | undefined)[] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [], capabilities }).capabilities(),
    async openSession(input) {
      opened.push(input.permissionMode);
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn(turn) {
          turns.push(plays[turn.text] ?? [{ type: "say", pieces: ["Noted."] }]);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["claude", adapter]]),
    env: {},
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const create = { name: "Ada", job: "Plans.", agent: "claude", permissions };
  const botId = ((await send(peer, "command", "bot.create", create)).made as string[])[0]!;
  peer.send({ t: "follow", stream: "shell" });
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  const created = await send(peer, "command", "task.create", { botId, title: "Chores" });
  const taskId = (created.made as string[])[0]!;
  let sent = 0;
  /** Sends `text` and waits for its turn to end; the task as it is then. */
  const turn = async (text: string, more: Frame = {}) => {
    sent += 1;
    await send(peer, "command", "message.send", { taskId, text, ...more });
    return snapshotWhen(peer, taskId, turnsEnded(sent));
  };
  const file = async (name: string) =>
    ((await send(peer, "read", "bot.file", { botId, name })).value as { text: string }).text;
  /** The bot as the shell has it now. */
  const shellBot = async () => {
    peer.send({ t: "follow", stream: "shell" });
    const shell = await until(peer, (each) => each.t === "shell");
    peer.send({ t: "unfollow", stream: "shell" });
    return (shell.bots as Frame[]).find((each) => each.id === botId)!;
  };
  const permissionsNow = async () => (await shellBot()).permissions;
  const undo = (changeId: unknown) => send(peer, "call", "bot.setting.undo", { botId, changeId });
  return { engine, home, peer, botId, taskId, turn, file, shellBot, permissionsNow, undo, opened };
}

/** The lines of the task's own settings changes, in order. */
const lines = (shown: Frame) =>
  (shown.messages as Frame[]).filter(
    (message) => (message.line as Frame | undefined)?.kind === "bot-setting-changed",
  );
/** The bot's last reply. */
const said = (shown: Frame) =>
  (shown.messages as Frame[]).findLast((message) => message.role === "bot")?.text;
/** What the call `id` failed with, in the tool's words. */
const refusal = (shown: Frame, id: string) =>
  (shown.items as Frame[]).find((item) => item.id === id && item.status === "failed")?.detail;

describe("#9114: a bot changes another bot's files when the person asks", () => {
  it("#9114: Undo puts another bot's job back, and a file the person saved since stays", async () => {
    const e = await engineWith({
      "Kit plans the garden": [tool("job", "set_job", { job: "Plans the garden.", bot: "Kit" })],
      "Kit plans hikes": [tool("hikes", "set_job", { job: "Plans hikes.", bot: "Kit" })],
    });
    const create = { name: "Kit", job: "Keeps lists.", agent: "claude", permissions: "ask" };
    const kit = ((await send(e.peer, "command", "bot.create", create)).made as string[])[0]!;
    e.peer.send({ t: "follow", stream: "shell" });
    await until(
      e.peer,
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((each) => each.id === kit && each.status === "ready"),
    );
    e.peer.send({ t: "unfollow", stream: "shell" });
    const file = async () =>
      (await send(e.peer, "read", "bot.file", { botId: kit, name: "SOUL.md" })).value as Frame;
    const change = (shown: Frame) =>
      (shown.messages as Frame[]).findLast((each) => each.change !== undefined)?.change as Frame;
    /** Asks in Ada's chat, allows the card, and gives the line's change once the run ended. */
    let runs = 0;
    const asked = async (text: string) => {
      await send(e.peer, "command", "message.send", { taskId: e.taskId, text });
      const isOpen = (request: Frame) => request.status === "open";
      const shown = await snapshotWhen(e.peer, e.taskId, (each) =>
        (each.requests as Frame[]).some(isOpen),
      );
      const { turnId, id: requestId } = (shown.requests as Frame[]).find(isOpen)!;
      const answer = { optionId: "allow_once" };
      await send(e.peer, "command", "request.answer", { turnId, requestId, answer });
      return change(await snapshotWhen(e.peer, e.taskId, turnsEnded(++runs)));
    };
    const undo = ({ changeId }: Frame) => send(e.peer, "command", "setting.undo", { changeId });

    const before = (await file()).text;
    const first = await asked("Kit plans the garden");
    expect((await file()).text).toBe("Plans the garden.\n");
    expect(await undo(first)).toMatchObject({ ok: true });
    expect((await file()).text).toBe(before);
    const shown = await snapshotWhen(e.peer, e.taskId, (each) => change(each).undone === true);
    expect(change(shown).undoneText).toBe("Kit has the job it had before.");
    expect(await undo(first)).toMatchObject({ ok: false });

    const second = await asked("Kit plans hikes");
    const { hash } = await file();
    const mine = { botId: kit, name: "SOUL.md", text: "Mine.\n", hash };
    expect(await send(e.peer, "call", "bot.file.write", mine)).toMatchObject({ ok: true });
    expect(await undo(second)).toMatchObject({ ok: false });
    expect((await file()).text).toBe("Mine.\n");
  });
});

describe("#9035: what a bot changed of itself names the run it did that in", () => {
  const PLAYS = {
    "Set yourself up": [
      tool("job", "set_job", { job: "Plans the garden." }),
      tool("instructions", "set_instructions", { text: "Water on Mondays.\n" }),
    ],
    "Plan hikes": [tool("hikes", "set_job", { job: "Plans hikes." })],
  };
  const turnIds = (shown: Frame) => (shown.turns as Frame[]).map((turn) => turn.id);
  const madeIn = (shown: Frame) =>
    lines(shown).map((message) => {
      const { turnId, setup } = message.line as Frame;
      return { turnId, setup };
    });

  it("#9035: each line names its run, and says setup only for the one asked to set the bot up, also once undone", async () => {
    const e = await engineWith(PLAYS);
    await e.turn("Set yourself up", { setup: true });
    let shown = await e.turn("Plan hikes");
    const [first, second] = turnIds(shown);
    const said = [
      { turnId: first, setup: true },
      { turnId: first, setup: true },
      { turnId: second, setup: undefined },
    ];
    expect(madeIn(shown)).toEqual(said);

    const { changeId } = lines(shown)[2]!.line as Frame;
    expect(await e.undo(changeId)).toMatchObject({ ok: true });
    shown = await snapshotWhen(e.peer, e.taskId, (each) =>
      lines(each).some((one) => (one.line as Frame).undone === true),
    );
    expect(madeIn(shown)).toEqual(said);
  });

  it("#9035: a daily limit, a weekly limit and a skill stay in their run once undone", async () => {
    let folder = "";
    const e = await engineWith({
      get "Set yourself up"() {
        // The agent writes the skill itself, while its run goes.
        mkdirSync(join(folder, "skills", "tides"), { recursive: true });
        writeFileSync(join(folder, "skills", "tides", "SKILL.md"), "Read the tide table.\n");
        return [
          tool("day", "set_run_limit", { runs_a_day: 5 }),
          tool("week", "set_week_limit", { tokens: 1_000_000 }),
        ];
      },
    });
    folder = join(e.home, "bots", e.botId);
    /** Each change's line, by its kind. */
    const changes = (shown: Frame) =>
      Object.fromEntries(
        (shown.messages as Frame[])
          .map((each) => (each.limitLowered ?? each.weekLowered ?? each.line) as Frame | null)
          .filter((line) => line?.turnId !== undefined)
          .map((line) => [line!.kind as string, line!]),
      );
    await e.turn("Set yourself up", { setup: true });
    const all = (undone: boolean) => (shown: Frame) => {
      const lines = Object.values(changes(shown));
      return lines.length === 3 && lines.every((line) => line.undone === undone);
    };
    let shown = await snapshotWhen(e.peer, e.taskId, all(false));
    const inIt = { turnId: turnIds(shown)[0], setup: true };
    const kinds = ["run-limit-lowered", "week-limit-lowered", "skill-learned"];
    expect(changes(shown)).toMatchObject(Object.fromEntries(kinds.map((kind) => [kind, inIt])));

    for (const [t, undo, kind] of [
      ["command", "bot.run-setting.undo", "run-limit-lowered"],
      ["command", "bot.run-setting.undo", "week-limit-lowered"],
      ["call", "bot.skill.undo", "skill-learned"],
    ] as const) {
      const { changeId } = changes(shown)[kind]!;
      expect(await send(e.peer, t, undo, { botId: e.botId, changeId })).toMatchObject({ ok: true });
    }
    shown = await snapshotWhen(e.peer, e.taskId, all(true));
    expect(changes(shown)).toMatchObject(Object.fromEntries(kinds.map((kind) => [kind, inIt])));
  });

  it("#9035: only setup: true asks for it", async () => {
    const e = await engineWith(PLAYS);
    const shown = await e.turn("Set yourself up", { setup: "yes" });
    expect(madeIn(shown).map(({ setup }) => setup)).toEqual([undefined, undefined]);
  });

  it("#9035: a failed setup sent again still says so", async () => {
    let failing = true;
    const failed = {
      type: "end",
      outcome: "failed",
      failure: { kind: "other", message: "It stopped." },
    } as const;
    const e = await engineWith({
      get "Set yourself up"() {
        const steps: ScriptStep[] = failing ? [failed] : PLAYS["Set yourself up"];
        failing = false;
        return steps;
      },
    });
    const before = await e.turn("Set yourself up", { setup: true });
    const asked = (before.messages as Frame[]).find((each) => each.role === "person");
    await send(e.peer, "command", "message.send", {
      taskId: e.taskId,
      text: "Set yourself up",
      again: asked!.id,
    });
    const shown = await snapshotWhen(
      e.peer,
      e.taskId,
      (each) => lines(each).length === 2 && turnsEnded(1)(each),
    );
    expect(madeIn(shown).map(({ setup }) => setup)).toEqual([true, true]);
  });
});

describe("#4094: a bot changes its own settings from its chat", () => {
  it("#4094: set_job saves the job as Settings does, says it in a line with Undo, and reads it back", async () => {
    const e = await engineWith({
      "Your job is the garden now": [
        tool("job", "set_job", { job: "  # Plans the garden\nand keeps\tits notes. " }),
      ],
      "Same again": [tool("again", "set_job", { job: "Plans the garden and keeps its notes." })],
    });
    const before = await e.file("SOUL.md");
    let shown = await e.turn("Your job is the garden now");
    expect(await e.file("SOUL.md")).toBe("Plans the garden and keeps its notes.\n");
    expect(said(shown)).toBe("Your job is now: Plans the garden and keeps its notes.");
    const [line] = lines(shown);
    expect(line).toMatchObject({
      role: "system",
      text: "Ada changed its job.",
      line: {
        kind: "bot-setting-changed",
        botId: e.botId,
        setting: "job",
        job: "Plans the garden and keeps its notes.",
        jobCut: false,
        undone: false,
      },
    });
    // What was there before is kept in the record, never sent.
    expect(JSON.stringify(shown)).not.toContain(before.trim());
    // The shell tells every open view of the job to read it again.
    expect((await e.shellBot()).instructionsRev).toBe(1);

    // The same job again is no change: no write and no line.
    shown = await e.turn("Same again");
    expect(said(shown)).toBe("Your job is already: Plans the garden and keeps its notes.");
    expect(lines(shown)).toHaveLength(1);

    const { changeId } = line!.line as Frame;
    expect(await e.undo(changeId)).toMatchObject({ ok: true });
    expect(await e.file("SOUL.md")).toBe(before);
    shown = await snapshotWhen(e.peer, e.taskId, (each) =>
      lines(each).some((one) => (one.line as Frame).undone === true),
    );
    expect(lines(shown)[0]?.line).toMatchObject({ changeId, undone: true });
    expect((await e.shellBot()).instructionsRev).toBe(2);
    expect(await e.undo(changeId)).toMatchObject({
      ok: false,
      reason: "There is nothing to undo.",
    });
  });

  it("#9522: given a new job, a bot with a longer personality says what it would have replaced and opens it", async () => {
    const personality = "# Who I am\n\nI look after the garden.\n\n## Voice\nWarm.\n";
    const e = await engineWith({
      "Garden instead": [tool("personality", "set_job", { job: "Plans the garden." })],
    });
    const { hash } = (await send(e.peer, "read", "bot.file", { botId: e.botId, name: "SOUL.md" }))
      .value as { hash: string };
    const written = { botId: e.botId, name: "SOUL.md", text: personality, hash };
    expect(await send(e.peer, "call", "bot.file.write", written)).toMatchObject({ ok: true });
    const shown = await e.turn("Garden instead");
    expect(refusal(shown, "personality")).toContain("a new job would replace all of it");
    expect(said(shown)).toContain("[Open Personality](clawtrate-setting:");
    expect(await e.file("SOUL.md")).toBe(personality);
  });

  it("#4094: set_job refuses an empty job and a longer personality, and Undo refuses once the job changed again", async () => {
    const personality = `${"Who I am. ".repeat(100)}\n\n## Voice\nWarm.\n`;
    const e = await engineWith({
      "Clear your job": [tool("empty", "set_job", { job: " \n\t " })],
      "Plan hikes": [tool("job", "set_job", { job: "Plans hikes." })],
      "Garden instead": [tool("personality", "set_job", { job: "Plans the garden." })],
    });
    let shown = await e.turn("Clear your job");
    expect(refusal(shown, "empty")).toBe(
      "A job can't be empty. Say in a sentence or two what you are for.",
    );
    expect(lines(shown)).toEqual([]);

    shown = await e.turn("Plan hikes");
    const { changeId } = lines(shown)[0]!.line as Frame;
    // The person writes a personality in Settings: the bot's change can no longer be undone.
    const { hash } = (await send(e.peer, "read", "bot.file", { botId: e.botId, name: "SOUL.md" }))
      .value as { hash: string };
    const written = { botId: e.botId, name: "SOUL.md", text: personality, hash };
    expect(await send(e.peer, "call", "bot.file.write", written)).toMatchObject({ ok: true });
    expect(await e.undo(changeId)).toMatchObject({
      ok: false,
      reason:
        "That setting changed after this, so Undo would lose the newer change. It was left as it is.",
    });

    shown = await e.turn("Garden instead");
    expect(refusal(shown, "personality")).toBe(
      "Nothing was changed: your personality is more than a short job, and a new job would replace " +
        "all of it. The person can edit it.",
    );
    expect(await e.file("SOUL.md")).toBe(personality);
  });

  it("#4094: set_instructions replaces the instructions whole, with a line, a read-back and Undo", async () => {
    const text = "# How I work\n\nWater the beds on Mondays.\n";
    const e = await engineWith({
      "Water on Mondays": [tool("instructions", "set_instructions", { text })],
      "Write a book": [tool("long", "set_instructions", { text: "x".repeat(64 * 1024 + 1) })],
    });
    const before = await e.file("AGENTS.md");
    let shown = await e.turn("Water on Mondays");
    expect(await e.file("AGENTS.md")).toBe(text);
    expect(said(shown)).toBe("Your instructions are saved: 3 lines, as you gave them.");
    const [line] = lines(shown);
    expect(line).toMatchObject({
      text: "Ada changed its instructions.",
      line: { setting: "instructions", undone: false },
    });
    expect((line!.line as Frame).job).toBeUndefined();

    shown = await e.turn("Write a book");
    expect(refusal(shown, "long")).toBe(
      "Those instructions are too long to save. Shorten them. Nothing was changed.",
    );
    expect(await e.file("AGENTS.md")).toBe(text);

    expect(await e.undo((line!.line as Frame).changeId)).toMatchObject({ ok: true });
    expect(await e.file("AGENTS.md")).toBe(before);
  });

  it("#4094: after set_instructions, a save read before it is refused, and Undo refuses once the instructions changed again", async () => {
    const text = "# How I work\n\nWater the beds on Mondays.\n";
    const e = await engineWith({
      "Water on Mondays": [tool("instructions", "set_instructions", { text })],
    });
    // The person opened the instructions in Settings before the bot changed them.
    const read = (await send(e.peer, "read", "bot.file", { botId: e.botId, name: "AGENTS.md" }))
      .value as { hash: string };
    const shown = await e.turn("Water on Mondays");
    const { changeId } = lines(shown)[0]!.line as Frame;
    const stale = { botId: e.botId, name: "AGENTS.md", text: "# Mine\n", hash: read.hash };
    expect(await send(e.peer, "call", "bot.file.write", stale)).toMatchObject({ ok: false });
    expect(await e.file("AGENTS.md")).toBe(text);
    // Saved again from what the bot wrote: the bot's change can no longer be undone.
    const { hash } = (await send(e.peer, "read", "bot.file", { botId: e.botId, name: "AGENTS.md" }))
      .value as { hash: string };
    const mine = { botId: e.botId, name: "AGENTS.md", text: "# Mine\n", hash };
    expect(await send(e.peer, "call", "bot.file.write", mine)).toMatchObject({ ok: true });
    expect(await e.undo(changeId)).toMatchObject({
      ok: false,
      reason:
        "That setting changed after this, so Undo would lose the newer change. It was left as it is.",
    });
    expect(await e.file("AGENTS.md")).toBe("# Mine\n");
  });

  it("#4094: set_instructions clears the instructions with empty text, as Settings saves them, with Undo", async () => {
    const text = "# How I work\n\nWater the beds on Mondays.\n";
    const e = await engineWith({
      "Water on Mondays": [tool("instructions", "set_instructions", { text })],
      "Forget your instructions": [tool("clear", "set_instructions", { text: "" })],
      "Forget them again": [tool("again", "set_instructions", { text: "" })],
    });
    await e.turn("Water on Mondays");
    let shown = await e.turn("Forget your instructions");
    expect(await e.file("AGENTS.md")).toBe("");
    expect(said(shown)).toBe("Your instructions are empty now.");
    const [, line] = lines(shown);
    expect(line).toMatchObject({
      text: "Ada changed its instructions.",
      line: { setting: "instructions", undone: false },
    });
    expect((await e.shellBot()).instructionsRev).toBe(2);
    shown = await e.turn("Forget them again");
    expect(said(shown)).toBe("Your instructions are already empty.");
    expect(lines(shown)).toHaveLength(2);
    expect(await e.undo((line!.line as Frame).changeId)).toMatchObject({ ok: true });
    expect(await e.file("AGENTS.md")).toBe(text);
    expect((await e.shellBot()).instructionsRev).toBe(3);
  });

  it("#4094: set_asking turns Ask before changes on from the bot's next run: the running session is kept, and the next opens asking", async () => {
    const e = await engineWith(
      {
        "Ask me first from now on": [
          tool("on", "set_asking", { on: true }),
          tool("again", "set_asking", { on: true }),
        ],
      },
      "full",
    );
    const shown = await e.turn("Ask me first from now on");
    expect(await e.permissionsNow()).toBe("ask");
    const items = shown.items as Frame[];
    const result = (id: string) =>
      items.find((item) => item.id === id && item.status === "completed");
    expect(result("on")).toBeDefined();
    expect(
      (shown.messages as Frame[]).filter((each) => each.role === "bot").map((each) => each.text),
    ).toEqual([
      "Ask before changes is on. Clawtrate's own changes ask from your next call. Your program's " +
        "own changes and commands ask from your next run; until then, ask the person with " +
        "ask_question before you make one.",
      "Ask before changes is already on.",
    ]);
    expect(shown.requests).toEqual([]);
    const [line] = lines(shown);
    expect(lines(shown)).toHaveLength(1);
    expect(line).toMatchObject({
      text: "Ada turned on Ask before changes.",
      line: { setting: "asking", undone: false },
    });
    // The run it was turned on in kept the session it opened, with no mode to ask.
    expect(e.opened).toEqual(["full-access"]);
    // The next run opens its session asking.
    await e.turn("And now?");
    expect(e.opened).toEqual(["full-access", "ask"]);
    // Asking is no file: nothing reads the job or the instructions again.
    expect((await e.shellBot()).instructionsRev).toBeUndefined();
  });

  it("#4094: set_asking doesn't turn Ask before changes off itself, and no client sends the engine's own change", async () => {
    const e = await engineWith({ "Stop asking me": [tool("off", "set_asking", { on: false })] });
    await send(e.peer, "command", "message.send", { taskId: e.taskId, text: "Stop asking me" });
    // It asks the person, and changes nothing (`stop-asking.test.ts`).
    const shown = await snapshotWhen(
      e.peer,
      e.taskId,
      (each) => (each.requests as Frame[]).length > 0,
    );
    expect(shown.requests).toMatchObject([{ status: "open", stopAsking: "asked" }]);
    expect(lines(shown)).toEqual([]);
    expect(await e.permissionsNow()).toBe("ask");
    // The engine's own commands are its alone: no client turns it on or puts it back.
    const change = { botId: e.botId, taskId: e.taskId, setting: "asking" };
    expect(await send(e.peer, "command", "bot.setting.change", change)).toMatchObject({
      ok: false,
    });
    expect(lines(await snapshotWhen(e.peer, e.taskId, () => true))).toEqual([]);

    // Already off, it says so.
    const off = await engineWith(
      { "Stop asking me": [tool("off", "set_asking", { on: false })] },
      "full",
    );
    expect(said(await off.turn("Stop asking me"))).toBe("Ask before changes is already off.");
    expect(await off.permissionsNow()).toBe("full");
  });

  it("#4094: the bot is told that turning Ask before changes on is its to do", () => {
    expect(TOOLS_RULES).toContain(
      "set_job and set_instructions change your own job and instructions, and set_asking turns " +
        "your own Ask before changes on;",
    );
  });

  it("#4094: set_asking is refused on an agent the engine can't hold to ask before changes", async () => {
    const e = await engineWith(
      { "Ask me first from now on": [tool("on", "set_asking", { on: true })] },
      "full",
      { ownPermissions: true },
    );
    const shown = await e.turn("Ask me first from now on");
    expect(refusal(shown, "on")).toBe(
      "The agent you run on can't be held to ask before changes. Nothing was changed.",
    );
    expect(lines(shown)).toEqual([]);
    expect(await e.permissionsNow()).toBe("full");
  });

  it("#4094: asking turned on and its line are one commit, and so are its Undo and the line's undone state", async () => {
    const path = recordPath();
    const record = testRecord(path, { newId: randomUUID });
    onTestFinished(() => record.close());
    const db = new DatabaseSync(path);
    db.exec(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES ('ada', 'Ada', 'null', 'codex', 'full', 0, 'ready', 'codex')`,
    );
    db.close();
    let at = 1000;
    const commit = (kind: string, payload: Frame) =>
      record.commit({ id: randomUUID(), kind, payload, at: ++at });
    const taskId = String(commit("task.create", { botId: "ada" }).events[0]?.taskId);
    const permissions = () => record.view((state) => state.bot("ada")?.permissions);

    const on = commit("bot.setting.change", { botId: "ada", taskId, setting: "asking" });
    expect(on.receipt.status).toBe("accepted");
    expect(on.events.map((event) => event.kind)).toEqual([
      "bot.requested",
      "bot.set",
      "bot.setting.changed",
      "message.sent",
    ]);
    expect(permissions()).toBe("ask");
    const changed = on.events.find((event) => event.kind === "bot.setting.changed")!.payload;
    const undo = { changeId: changed.changeId, messageId: changed.messageId };

    // Turned off in Settings meanwhile: Undo is refused, and changes neither the setting nor the line.
    commit("bot.update", { botId: "ada", permissions: "full" });
    const stale = commit("bot.setting.undo", { ...undo, before: "full", after: "ask" });
    expect(stale.receipt).toMatchObject({
      status: "refused",
      error:
        "That setting changed after this, so Undo would lose the newer change. It was left as it is.",
    });
    expect(record.snapshot(taskId).messages.at(-1)?.line).toMatchObject({ undone: false });

    // On again as the change left it: Undo turns it off and marks the line in the same commit.
    commit("bot.update", { botId: "ada", permissions: "ask" });
    const put = commit("bot.setting.undo", { ...undo, before: "full", after: "ask" });
    expect(put.events.map((event) => event.kind)).toEqual([
      "bot.requested",
      "bot.set",
      "bot.setting.undone",
    ]);
    expect(permissions()).toBe("full");
    expect(record.snapshot(taskId).messages.at(-1)?.line).toMatchObject({ undone: true });
  });

  it("#4094: Undo of asking turned on is the person's, and turns it off", async () => {
    const e = await engineWith(
      { "Ask me first from now on": [tool("on", "set_asking", { on: true })] },
      "full",
    );
    const shown = await e.turn("Ask me first from now on");
    const [line] = lines(shown);
    // A device that may not manage the bot can't undo it.
    const operator = await connect(e.engine.port);
    operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
    expect(await operator.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    const changeId = (line!.line as Frame).changeId;
    expect(
      await send(operator, "call", "bot.setting.undo", { botId: e.botId, changeId }),
    ).toMatchObject({ ok: false });
    expect(await e.permissionsNow()).toBe("ask");
    expect(await e.undo(changeId)).toMatchObject({ ok: true });
    expect(await e.permissionsNow()).toBe("full");
    const undone = await snapshotWhen(e.peer, e.taskId, (each) =>
      lines(each).some((one) => (one.line as Frame).undone === true),
    );
    expect(lines(undone)[0]?.line).toMatchObject({ changeId, undone: true });
  });
});

type Keep = (kind: string, payload: Frame) => CommitResult;

/**
 * Ada's folder and record, and her tools called in a task of hers. `instead`, when set, takes the
 * place of the next commit, with the real one to call (`keep`): a stand-in for a record that
 * throws or refuses.
 */
function direct() {
  const root = tempDir("engine-own-settings-direct-");
  createBot(root, {
    id: "ada",
    name: "Ada",
    agent: "claude",
    permissions: "full",
    job: "Plans.",
    instructions: "# How I work\n\nWater the beds.\n",
    at: 0,
  });
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  onTestFinished(() => record.close());
  const db = new DatabaseSync(path);
  db.exec(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('ada', 'Ada', 'null', 'claude', 'full', 0, 'ready', 'claude')`,
  );
  db.close();
  let at = 1000;
  const keep: Keep = (kind, payload) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++at });
  const taskId = String(keep("task.create", { botId: "ada" }).events[0]?.taskId);
  const d = {
    root,
    path,
    record,
    taskId,
    instead: undefined as ((kind: string, payload: Frame, keep: Keep) => CommitResult) | undefined,
    // Where the tools find the bot's folder: elsewhere, it can't be read.
    context: {
      botId: "ada",
      taskId,
      record,
      botsRoot: root,
      commit(kind: string, payload: Frame): CommitResult {
        const instead = d.instead;
        d.instead = undefined;
        return instead === undefined ? keep(kind, payload) : instead(kind, payload, keep);
      },
    },
    /** A tool's answer as the bot reads it: its text, or its refusal as `refused`. */
    async run(tool: Tool, input: Frame): Promise<string | { refused: string }> {
      try {
        const result = await tool.run(input as never, d.context as unknown as ToolContext);
        return typeof result === "string" ? result : result.text;
      } catch (error) {
        if (error instanceof ToolRefusal) return { refused: error.message };
        throw error;
      }
    },
    file: (name: string) => readBotFile(root, "ada", name),
    /** The lines of Ada's own settings changes, as the record keeps them. */
    lines: () =>
      record
        .snapshot(taskId)
        .messages.flatMap((message) =>
          message.line?.kind === "bot-setting-changed" ? [message.line] : [],
        ),
    undo: (changeId: unknown, on: Pick<EngineRecord, "readers" | "commit"> = record) =>
      undoSetting(on as EngineRecord, root, "ada", String(changeId), ++at),
    /** The record, with `instead` in place of each commit of `kind`. */
    failing: (kind: string, instead: (command: Command) => CommitResult) => ({
      readers: () => record.readers(),
      commit: (command: Command) =>
        command.kind === kind ? instead(command) : record.commit(command),
    }),
  };
  return d;
}

const NOT_SAVED = { refused: "Your settings could not be saved. Nothing was changed." };
const broken = (): never => {
  throw new Error("the record could not be written");
};
const refused = (): CommitResult =>
  ({ committed: false, receipt: { status: "refused", error: "Refused." }, events: [] }) as never;

describe("#4202: a bot's change to its own settings when saving fails", () => {
  it("#4202: a change that can't be recorded puts the earlier job and instructions back, and an edit made since stays", async () => {
    const d = direct();
    const job = d.file("SOUL.md");
    const instructions = d.file("AGENTS.md");

    d.instead = broken;
    expect(await d.run(setJob, { job: "Plans the garden." })).toEqual(NOT_SAVED);
    expect(d.file("SOUL.md")).toEqual(job);

    d.instead = refused;
    expect(await d.run(setInstructions, { text: "# Mine\n" })).toEqual(NOT_SAVED);
    expect(d.file("AGENTS.md")).toEqual(instructions);
    expect(d.lines()).toEqual([]);

    // No file before: it is left empty, as Undo leaves it.
    rmSync(join(d.root, "ada", "AGENTS.md"));
    expect(d.file("AGENTS.md").hash).toBeNull();
    d.instead = broken;
    expect(await d.run(setInstructions, { text: "# Mine\n" })).toEqual(NOT_SAVED);
    expect(readFileSync(join(d.root, "ada", "AGENTS.md"), "utf8")).toBe("");

    // Edited by the person between the bot's write and its record: their edit stays.
    d.instead = () => {
      writeBotFile(d.root, "ada", "SOUL.md", "Theirs.\n", d.file("SOUL.md").hash);
      return broken();
    };
    expect(await d.run(setJob, { job: "Plans the garden." })).toEqual({
      refused: "That setting changed while it was being saved. Nothing was changed. Try again.",
    });
    expect(d.file("SOUL.md").text).toBe("Theirs.\n");
    expect(d.lines()).toEqual([]);
  });

  it("#4202: a setting saved and not read back says it was saved; one not read before saving says nothing was changed", async () => {
    const d = direct();
    const elsewhere = join(d.root, "elsewhere");
    // Kept, then the bot's folder can't be read.
    const keptThenUnread = (kind: string, payload: Frame, keep: Keep) => {
      const kept = keep(kind, payload);
      d.context.botsRoot = elsewhere;
      return kept;
    };

    d.instead = keptThenUnread;
    expect(await d.run(setJob, { job: "Plans the garden." })).toBe(
      "Your job was saved, but it could not be read back.",
    );
    d.context.botsRoot = d.root;
    expect(d.file("SOUL.md").text).toBe("Plans the garden.\n");

    d.instead = keptThenUnread;
    expect(await d.run(setInstructions, { text: "# Mine\n" })).toBe(
      "Your instructions were saved, but they could not be read back.",
    );
    d.context.botsRoot = d.root;
    expect(d.file("AGENTS.md").text).toBe("# Mine\n");
    expect(d.lines().map((line) => line.setting)).toEqual(["job", "instructions"]);

    // There, with settings that can't be read: nothing says it isn't the bot's own.
    mkdirSync(join(elsewhere, "ada"), { recursive: true });
    d.context.botsRoot = elsewhere;
    expect(await d.run(setJob, { job: "Plans hikes." })).toEqual({
      refused: "Your settings could not be read. Nothing was changed.",
    });
    d.context.botsRoot = d.root;
    expect(d.file("SOUL.md").text).toBe("Plans the garden.\n");
    expect(d.lines()).toHaveLength(2);
  });
});

describe("#4239: Undo of a bot's own setting, and what the bot is told, when something fails", () => {
  const unfinished = asMessage(SETTING_UNDO_UNFINISHED);
  const changedSince = asMessage(SETTING_CHANGED_SINCE);

  it("#4239: an Undo that stopped after it wrote the text is finished by Undo again, after a restart too", async () => {
    const d = direct();
    const instructions = d.file("AGENTS.md").text;
    const stops = d.failing("bot.setting.undo", broken);

    await d.run(setInstructions, { text: "# Mine\n" });
    const first = d.lines()[0]!;
    expect(() => d.undo(first.changeId, stops)).toThrow(unfinished);
    expect(d.file("AGENTS.md").text).toBe(instructions);
    expect(d.lines()[0]).toMatchObject({ undone: false });
    d.undo(first.changeId);
    expect(d.lines()[0]).toMatchObject({ undone: true });
    expect(d.file("AGENTS.md").text).toBe(instructions);

    // No file before: Undo leaves it empty, and an engine started since finishes from that.
    rmSync(join(d.root, "ada", "SOUL.md"));
    await d.run(setJob, { job: "Plans hikes." });
    const second = d.lines()[1]!;
    expect(() => d.undo(second.changeId, stops)).toThrow(unfinished);
    expect(d.file("SOUL.md").text).toBe("");
    d.record.close();
    const restarted = testRecord(d.path, { newId: randomUUID });
    onTestFinished(() => restarted.close());
    d.undo(second.changeId, restarted);
    expect(restarted.snapshot(d.taskId).messages.at(-1)?.line).toMatchObject({ undone: true });
    expect(d.file("SOUL.md").text).toBe("");
  });

  it("#4239: an app is told by its kind that an Undo may work when pressed again, and it does", async () => {
    // The record takes nothing that marks a change undone while the task is named Chores.
    const e = await engineWith(
      { "Water on Mondays": [tool("instructions", "set_instructions", { text: "# Mine\n" })] },
      "ask",
      {},
      (db) =>
        db.exec(`CREATE TRIGGER held BEFORE UPDATE ON setting_changes
          WHEN NEW.undone = 1 AND EXISTS (SELECT 1 FROM tasks WHERE title = 'Chores')
          BEGIN SELECT RAISE(ABORT, 'held'); END`),
    );
    const before = await e.file("AGENTS.md");
    const [line] = lines(await e.turn("Water on Mondays"));
    const { changeId } = line!.line as Frame;
    expect(await e.undo(changeId)).toMatchObject({
      ok: false,
      reason: "the change couldn't be saved. Try again.",
      kind: "undo-unfinished",
    });
    expect(await e.file("AGENTS.md")).toBe(before);

    await send(e.peer, "command", "task.rename", { taskId: e.taskId, title: "Garden" });
    expect(await e.undo(changeId)).toMatchObject({ ok: true });
    const again = await e.undo(changeId);
    expect(again).toMatchObject({ ok: false, reason: "There is nothing to undo." });
    expect(again.kind).toBeUndefined();
  });

  it("#4239: after an Undo that stopped, the same text saved by anyone else doesn't count as that Undo's", async () => {
    const d = direct();
    const instructions = d.file("AGENTS.md").text;
    await d.run(setInstructions, { text: "# Mine\n" });
    const { changeId } = d.lines()[0]!;
    const stops = d.failing("bot.setting.undo", broken);
    expect(() => d.undo(changeId, stops)).toThrow(unfinished);
    writeBotFile(d.root, "ada", "AGENTS.md", instructions, d.file("AGENTS.md").hash);
    expect(() => d.undo(changeId)).toThrow(changedSince);
    expect(d.lines()[0]).toMatchObject({ undone: false });

    // Another text is a newer change: it is left as it is.
    writeBotFile(d.root, "ada", "AGENTS.md", "# Theirs\n", d.file("AGENTS.md").hash);
    expect(() => d.undo(changeId)).toThrow(changedSince);
    expect(d.file("AGENTS.md").text).toBe("# Theirs\n");
    expect(d.lines()[0]).toMatchObject({ undone: false });
  });

  it("#4239: a change and a change back are undone newest first, and the first is refused until then", async () => {
    const d = direct();
    const a = d.file("AGENTS.md").text;
    const b = "# Mine\n";
    await d.run(setInstructions, { text: b });
    await d.run(setInstructions, { text: a });
    const [first, second] = d.lines();
    expect(() => d.undo(first!.changeId)).toThrow(changedSince);
    expect(d.lines().map((line) => line.undone)).toEqual([false, false]);
    d.undo(second!.changeId);
    expect(d.file("AGENTS.md").text).toBe(b);
    d.undo(first!.changeId);
    expect(d.file("AGENTS.md").text).toBe(a);
    expect(d.lines().map((line) => line.undone)).toEqual([true, true]);
  });

  it("#4279: an older Undo marks the newer changes whose own Undo stopped, in any of the bot's tasks", async () => {
    const d = direct();
    const instructions = d.file("AGENTS.md").text;
    const stops = d.failing("bot.setting.undo", broken);
    await d.run(setInstructions, { text: "# Two\n" });
    const first = d.lines()[0]!;
    const made = { id: randomUUID(), kind: "task.create", payload: { botId: "ada" }, at: 2000 };
    const other = String(d.record.commit(made).events[0]?.taskId);
    d.context.taskId = other;
    await d.run(setInstructions, { text: "# Three\n" });
    await d.run(setInstructions, { text: "# Four\n" });
    const newer = () =>
      d.record
        .snapshot(other)
        .messages.flatMap(({ line }) => (line?.kind === "bot-setting-changed" ? [line] : []));
    const [second, third] = newer();
    // Each stops after its text is put back and before its line is marked.
    for (const { changeId } of [third!, second!])
      expect(() => d.undo(changeId, stops)).toThrow(unfinished);
    expect(d.file("AGENTS.md").text).toBe("# Two\n");
    expect(newer().map((line) => line.undone)).toEqual([false, false]);

    d.undo(first.changeId);
    expect(d.file("AGENTS.md").text).toBe(instructions);
    expect([...d.lines(), ...newer()].map((line) => line.undone)).toEqual([true, true, true]);
    for (const { changeId } of [first, second!, third!])
      expect(() => d.undo(changeId)).toThrow(asMessage(SETTING_NOTHING_TO_UNDO));
    expect(d.file("AGENTS.md").text).toBe(instructions);
  });

  it("#4279: a newer Undo leaves an older change whose own Undo stopped as it was", async () => {
    const d = direct();
    await d.run(setInstructions, { text: "# Mine\n" });
    // The person saves while its Undo is on its way: theirs stays, and the change isn't undone.
    const meets = d.failing("bot.setting.undoing", (command) => {
      writeBotFile(d.root, "ada", "AGENTS.md", "# Theirs\n", d.file("AGENTS.md").hash);
      return d.record.commit(command);
    });
    expect(() => d.undo(d.lines()[0]!.changeId, meets)).toThrow(changedSince);
    await d.run(setInstructions, { text: "# Later\n" });
    d.undo(d.lines()[1]!.changeId);
    expect(d.file("AGENTS.md").text).toBe("# Theirs\n");
    expect(d.lines().map((line) => line.undone)).toEqual([false, true]);
  });

  it("#7094: an Undo on a full disk can be pressed again, and then it does what it says", async () => {
    const d = direct();
    const instructions = d.file("AGENTS.md").text;
    await d.run(setInstructions, { text: "# Mine\n" });
    const { changeId } = d.lines()[0]!;
    const full = d.failing("bot.setting.undoing", () => {
      throw Object.assign(new Error("database or disk is full"), { errcode: 13 });
    });
    expect(() => d.undo(changeId, full)).toThrow(unfinished);
    expect(d.file("AGENTS.md").text).toBe("# Mine\n");
    d.undo(changeId);
    expect(d.file("AGENTS.md").text).toBe(instructions);
  });

  it("#4239: an Undo that can't be kept writes nothing, and one that meets a newer edit leaves it", async () => {
    const d = direct();
    const instructions = d.file("AGENTS.md").text;
    await d.run(setInstructions, { text: "# Mine\n" });
    const { changeId } = d.lines()[0]!;
    expect(() => d.undo(changeId, d.failing("bot.setting.undoing", broken))).toThrow(unfinished);
    expect(d.file("AGENTS.md").text).toBe("# Mine\n");

    // The person saves while Undo is on its way: their text stays, and the reason says so.
    const meets = d.failing("bot.setting.undoing", (command) => {
      writeBotFile(d.root, "ada", "AGENTS.md", "# Theirs\n", d.file("AGENTS.md").hash);
      return d.record.commit(command);
    });
    expect(() => d.undo(changeId, meets)).toThrow(changedSince);
    expect(d.file("AGENTS.md").text).toBe("# Theirs\n");

    writeBotFile(d.root, "ada", "AGENTS.md", "# Mine\n", d.file("AGENTS.md").hash);
    d.undo(changeId);
    expect(d.file("AGENTS.md").text).toBe(instructions);
    expect(d.lines()[0]).toMatchObject({ undone: true });
  });

  it("#4239: instructions that start with a byte order mark are saved as given, and undone", async () => {
    const d = direct();
    const instructions = d.file("AGENTS.md").text;
    const saved = "Your instructions are saved: 1 line, as you gave them.";
    expect(await d.run(setInstructions, { text: "\ufeff# Mine\n" })).toBe(saved);
    d.undo(d.lines()[0]!.changeId);
    expect(d.file("AGENTS.md").text).toBe(instructions);
    expect(d.lines()[0]).toMatchObject({ undone: true });

    // One not recorded is put back too.
    d.instead = broken;
    expect(await d.run(setInstructions, { text: "\ufeff# Mine\n" })).toEqual(NOT_SAVED);
    expect(d.file("AGENTS.md").text).toBe(instructions);

    // A file saved with the mark, as Settings saves what was typed: its hash is the one read back.
    const { hash } = d.file("AGENTS.md");
    const written = writeBotFile(d.root, "ada", "AGENTS.md", "\ufeff# Theirs\n", hash);
    expect(d.file("AGENTS.md")).toEqual({ text: "# Theirs\n", hash: written });
  });

  it("#4239: when neither the change can be recorded nor the earlier text put back, the bot is told so and what the file holds", async () => {
    const d = direct();
    const elsewhere = join(d.root, "elsewhere");
    /** Not recorded; then the next `times` looks for the bot's folder don't find it. */
    const thenAway = (times: number) => () => {
      let left = times;
      Object.defineProperty(d.context, "botsRoot", {
        configurable: true,
        get: () => (left-- > 0 ? elsewhere : d.root),
      });
      return broken();
    };

    d.instead = thenAway(1);
    expect(await d.run(setJob, { job: "Plans the garden." })).toEqual({
      refused: "That change could not be recorded in the chat. Your job is now: Plans the garden.",
    });
    d.instead = thenAway(1);
    expect(await d.run(setInstructions, { text: "# Mine\n" })).toEqual({
      refused:
        "That change could not be recorded in the chat. " +
        "Your instructions are saved: 1 line, as you gave them.",
    });
    d.instead = thenAway(2);
    expect(await d.run(setInstructions, { text: "# Again\n" })).toEqual({
      refused:
        "That change could not be recorded in the chat, and your settings could not be read to " +
        "check what they hold now.",
    });
    expect(d.lines()).toEqual([]);
  });
});
