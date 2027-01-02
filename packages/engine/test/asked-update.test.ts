// The engine's own update asked for from a bot's chat (#3873), with a stand-in for the program that
// makes it: no real `update` runs, nothing is fetched and nothing is installed. First against the
// engine's record as the tool endpoint commits to it, then through an engine that stops and starts
// on the next version, as the update restarts it.
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type RequestAnswer,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { askedUpdates, UPDATE_ENDS_HERE, UPDATE_LOOK_MS } from "../src/asked-update.ts";
import { ENGINE_PROTOCOL, SCHEMA_VERSION, startEngine } from "../src/index.ts";
import { retireSwitch, writeSwitch } from "../src/record-switch.ts";
import { SETTING_CHANGE_NOTHING_TO_UNDO } from "../src/setting-changes.ts";
import { CHANGED, DECLINED, NOT_ANSWERED, STOPPED } from "../src/tools/asking.ts";
import { createRunChecks } from "../src/tools/run-checks.ts";
import { ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import {
  cancelUpdate,
  checkForUpdate,
  UPDATE_TOOL_WORDS,
  updateClawtrate,
} from "../src/tools/update-clawtrate.ts";
import { processStartedAt, UPDATE_LOCK } from "../src/update.ts";
import { updateCallers, type StartUpdate } from "../src/update-calls.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { connect, manualClock, owner, SECRET, until, type Frame, type Peer } from "./socket.ts";

const ALLOW: RequestAnswer = { optionId: "allow_once" };
const DECLINE: RequestAnswer = { optionId: "decline" };
const UPDATING = "Ada is updating Clawtrate on mini-2 to 1.1.0. It restarts by itself.";
const WAITING =
  "Ada set Clawtrate on mini-2 to update to 1.1.0 once the bots finish. It restarts by itself.";
const NOW_CARD =
  "Update Clawtrate on mini-2 to 1.1.0 now? It restarts by itself, which stops every bot at work there.";
const STILL = "Clawtrate on mini-2 is still on 1.0.0.";
const OFFERED = '{"available":"1.1.0","current":"1.0.0"}\n';

/** A stand-in for the program: a check prints `offers`, and an update ends when the test answers it. */
function program(offers: string[] = []) {
  const updates: { args: readonly string[]; answer(printed: string): void }[] = [];
  const start: StartUpdate = (args) =>
    args[0] === "--check"
      ? Promise.resolve(offers.shift() ?? OFFERED)
      : new Promise((resolve) => updates.push({ args, answer: resolve }));
  return { start, updates, offers };
}

/** A record with Ada and Kit, each with a main task, on an engine at 1.0.0 the program can update. */
function engineRecord(permissions: "full" | "ask" = "full") {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
     VALUES ('ada', 'Ada', 'null', 'codex', ?, 0, 'ready', 'codex'),
       ('kit', 'Kit', 'null', 'codex', 'full', 0, 'ready', 'codex')`,
  ).run(permissions);
  db.close();
  let at = 1000;
  const clock = manualClock();
  /** Whether an update's program that an earlier start began still runs. */
  const left = { runs: false };
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: randomUUID(), kind, payload, at: ++at });
  const ok = (kind: string, payload: Record<string, unknown>) => {
    const result = commit(kind, payload);
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  ok("task.main.check", {});
  const main = (bot: string) => record.view((state) => state.mainTask(bot)!.id);
  /** A run in the bot's main chat a person's own message began; its id. */
  const asked = (bot = "ada", taskId = main(bot)) => {
    ok("message.send", { taskId, text: "Update Clawtrate." });
    const turnId = record.snapshot(taskId).turns.at(-1)!.id;
    ok("turn.begin", { turnId });
    return turnId;
  };
  const ended = (turnId: string) => ok("turn.end", { turnId, status: "finished" });
  const stand = program();
  /** The engine's updates, as each start makes them. */
  const engineAt = (version: string, inApp = false, program?: string) =>
    askedUpdates({
      ...(program !== undefined && { program }),
      ...{ inApp, runs: () => left.runs },
      record,
      updates: updateCallers({ record, home: "/engine/home", start: stand.start }),
      version,
      computer: () => "mini-2",
      clock,
    });
  const updates = engineAt("1.0.0");
  const checks = createRunChecks(record);
  const cards: string[] = [];
  const answers: (RequestAnswer | undefined)[] = [];
  const meanwhile: (() => void)[] = [];
  const context = (bot: string, taskId = main(bot)) => {
    return {
      ...{ botId: bot, taskId, record, updates, checks },
      turnId: record.view((state) => state.runningTurn(taskId)?.id),
      computerName: () => "mini-2",
      signal: new AbortController().signal,
      waitsFor: <T>(work: Promise<T>) => work,
      commit: (kind: string, payload: Record<string, unknown>) =>
        record.commit({ id: `effect:tool:${randomUUID()}`, kind, payload, at: ++at }),
      async awaitAnswer(turnId: string, requestId: string, open: () => boolean) {
        if (!open()) return undefined;
        cards.push(String(record.view((state) => state.request(turnId, requestId))!.prompt));
        meanwhile.shift()?.();
        const answer = answers.shift();
        if (answer !== undefined) ok("request.answer", { turnId, requestId, answer });
        return answer;
      },
    } as unknown as ToolContext;
  };
  const call = async (
    tool: Tool,
    input: Record<string, unknown> = {},
    taskId?: string,
    by = updates,
  ) => {
    try {
      const result = await tool.run(input as never, { ...context("ada", taskId), updates: by });
      return typeof result === "string" ? result : result.text;
    } catch (error) {
      if (error instanceof ToolRefusal) return { refused: error.message };
      throw error;
    }
  };
  const update = (when: "idle" | "now", taskId?: string) => call(updateClawtrate, { when }, taskId);
  /** What the engine says in Ada's main chat. */
  const said = (taskId = main("ada")) =>
    record
      .snapshot(taskId)
      .messages.filter((message) => message.role === "system")
      .map((message) => message.text);
  return {
    ...{ record, commit, ok, main, asked, ended, stand, updates, engineAt, clock, left },
    ...{ cards, answers, meanwhile, call, update, said, checks },
  };
}

describe("#3873: a bot updates the engine it runs on", () => {
  it("#1649: in a run that looked at a bot with check_bot, an update asks first", async () => {
    const s = engineRecord();
    s.checks.look({ taskId: s.main("ada"), turnId: s.asked() }, "ada");
    await s.update("idle");
    expect(s.cards).toHaveLength(1);
    expect(s.stand.updates).toEqual([]);
  });

  it("#3873: check_for_update says what is out and changes nothing", async () => {
    const s = engineRecord();
    s.asked();
    expect(await s.call(checkForUpdate)).toBe(
      "Clawtrate on mini-2 is on 1.0.0. 1.1.0 is out: update_clawtrate updates it.",
    );
    s.stand.offers.push('{"updated":false,"current":"1.0.0"}\n', '{"refused":"no-feed"}\n');
    expect(await s.call(checkForUpdate)).toBe(
      "Clawtrate on mini-2 is on 1.0.0, the newest version.",
    );
    expect(await s.call(checkForUpdate)).toEqual({
      refused: `Clawtrate couldn't look for an update. Couldn't reach the update server. ${UPDATE_ENDS_HERE}`,
    });
    expect(s.said()).toEqual([]);
    expect(s.stand.updates).toEqual([]);
  });

  it("#9119: where the app brings the update, asking for one names the tool that gets it, and nothing fails", async () => {
    const s = engineRecord();
    s.asked();
    const inApp = {
      ...s.engineAt("1.0.0", true),
      check: () =>
        Promise.resolve({ result: "failed", reason: "not-packaged", inApp: true } as const),
    };
    const byApp = UPDATE_TOOL_WORDS.byApp("mini-2");
    expect(byApp).toContain("Call check_app_update now");
    expect(await s.call(checkForUpdate, {}, undefined, inApp)).toBe(byApp);
    expect(await s.call(updateClawtrate, { when: "idle" }, undefined, inApp)).toBe(byApp);
    expect(s.cards).toEqual([]);
    expect(s.said()).toEqual([]);
    // Each tool's own words send "update Clawtrate" to the app's first.
    for (const tool of [checkForUpdate, updateClawtrate])
      expect(tool.description).toContain("check_app_update");
  });

  it("#3873: asked for in the owner's own message it goes with no card, once the run that asked ended whole", async () => {
    const s = engineRecord();
    const turnId = s.asked();
    expect(await s.update("idle")).toContain(UPDATING);
    expect(s.cards).toEqual([]);
    expect(s.said()).toEqual([UPDATING]);
    // The run goes on to its end first: nothing was started while it ran.
    s.ok("message.send", { taskId: s.main("kit"), text: "Hello." });
    await Promise.resolve();
    expect(s.stand.updates).toEqual([]);
    s.ended(turnId);
    // Kit has a message waiting now, so it waits for Kit too.
    await Promise.resolve();
    expect(s.stand.updates).toEqual([]);
    const kits = s.record.snapshot(s.main("kit")).turns.at(-1)!.id;
    s.ok("turn.begin", { turnId: kits });
    s.ended(kits);
    await expect.poll(() => s.stand.updates.length).toBe(1);
    // Never the one that stops runs.
    expect(s.stand.updates[0]!.args).toEqual(["--home", "/engine/home", "--json"]);
  });

  it("#3873: with another bot at work the line says it waits, and a second ask starts nothing more", async () => {
    const s = engineRecord();
    s.asked("kit");
    s.asked();
    expect(await s.update("idle")).toContain(WAITING);
    expect(await s.update("idle")).toBe(UPDATE_TOOL_WORDS.waiting);
    expect(s.said()).toEqual([WAITING]);
  });

  it("#3873: its line has no Undo", async () => {
    const s = engineRecord();
    s.asked();
    await s.update("idle");
    const { change } = s.record.snapshot(s.main("ada")).messages.at(-1)!;
    expect(change).toMatchObject({ from: "1.0.0", to: "1.1.0", undone: false });
    expect(change!.replacedBy).toBe(change!.changeId);
    expect(s.commit("setting.undo", { changeId: change!.changeId }).receipt).toMatchObject({
      status: "refused",
      error: SETTING_CHANGE_NOTHING_TO_UNDO,
    });
  });

  it("#3873: now always asks on a card that says it stops the bots, and starts at once after Allow", async () => {
    const s = engineRecord();
    s.asked("kit");
    s.asked();
    s.answers.push(DECLINE, undefined);
    expect(await s.update("now")).toEqual({ refused: DECLINED });
    expect(await s.update("now")).toEqual({ refused: NOT_ANSWERED });
    expect(s.stand.updates).toEqual([]);
    expect(s.said()).toEqual([]);
    s.answers.push(ALLOW);
    expect(await s.update("now")).toContain(UPDATING);
    expect(s.cards).toEqual([NOW_CARD, NOW_CARD, NOW_CARD]);
    // Both runs still go on: it waits for neither.
    await expect.poll(() => s.stand.updates.length).toBe(1);
    expect(s.stand.updates[0]!.args).toEqual(["--home", "/engine/home", "--now", "--json"]);
  });

  it("#3873: a yes covers the version its card named, and nothing once the run was stopped", async () => {
    const s = engineRecord();
    const turnId = s.asked();
    s.stand.offers.push(OFFERED, '{"available":"1.2.0","current":"1.0.0"}\n');
    s.answers.push(ALLOW);
    expect(await s.update("now")).toEqual({ refused: CHANGED });
    s.answers.push(ALLOW);
    s.meanwhile.push(() => s.ok("turn.stop", { turnId }));
    expect(await s.update("now")).toEqual({ refused: STOPPED });
    expect(s.said()).toEqual([]);
    expect(s.stand.updates).toEqual([]);
  });

  it("#3873: a bot that asks before changes asks for the one that waits too", async () => {
    const s = engineRecord("ask");
    s.asked();
    s.answers.push(ALLOW);
    expect(await s.update("idle")).toContain(UPDATING);
    expect(s.cards).toEqual([
      "Update Clawtrate on mini-2 to 1.1.0 once the bots finish? It restarts by itself.",
    ]);
  });

  it("#3873: Allow for now, while one waits, goes at once and leaves one end to say", async () => {
    const s = engineRecord();
    s.asked("kit");
    s.asked();
    await s.update("idle");
    s.answers.push(ALLOW);
    expect(await s.update("now")).toContain(UPDATING);
    await expect.poll(() => s.stand.updates.length).toBe(1);
    s.stand.updates[0]!.answer('{"refused":"bad-download"}\n');
    const failed = `The update to 1.1.0 didn't go through. The download didn't finish intact. ${STILL}`;
    await expect.poll(() => s.said()).toEqual([WAITING, UPDATING, failed]);
  });

  it("#3873: a Stop of the run that asked calls off an update that hasn't begun, and the task says so", async () => {
    const s = engineRecord();
    const turnId = s.asked();
    await s.update("idle");
    s.ok("turn.stop", { turnId });
    await expect
      .poll(() => s.said())
      .toEqual([UPDATING, `The update was called off when the run was stopped. ${STILL}`]);
    s.commit("turn.end", { turnId, status: "stopped" });
    await Promise.resolve();
    expect(s.updates.standing()).toBeUndefined();
    expect(s.stand.updates).toEqual([]);
  });

  it("#3873: cancel_update calls off one that waits, and not one that has begun", async () => {
    const s = engineRecord();
    const kits = s.asked("kit");
    s.asked();
    expect(await s.call(cancelUpdate)).toEqual({ refused: UPDATE_TOOL_WORDS.noneWaits });
    await s.update("idle");
    await s.call(cancelUpdate);
    expect(s.said()).toEqual([WAITING, `The update was called off. ${STILL}`]);
    s.ended(kits);
    s.answers.push(ALLOW);
    await s.update("now");
    expect(await s.call(cancelUpdate)).toEqual({ refused: UPDATE_TOOL_WORDS.tooLate });
    expect(await s.update("idle")).toBe(UPDATE_TOOL_WORDS.begun);
  });

  it("#3873: the next start says in the task whether it worked, once, by the version it is on", async () => {
    for (const [version, says] of [
      ["1.1.0", "Clawtrate on mini-2 is on 1.1.0 now."],
      // A newer one came out while it waited.
      ["1.2.0", "Clawtrate on mini-2 is on 1.2.0 now."],
      ["1.0.0", `The update to 1.1.0 didn't go through. ${STILL}`],
    ] as const) {
      const s = engineRecord();
      s.ended(s.asked());
      s.asked();
      await s.update("idle");
      s.updates.close();
      const next = s.engineAt(version);
      next.sayRestarted(undefined);
      next.sayRestarted(undefined);
      expect(s.said(), version).toEqual([UPDATING, says]);
      next.close();
    }
  });

  it("#3873: while an update from before this start goes on, another isn't begun or called off", async () => {
    const s = engineRecord();
    s.ended(s.asked());
    s.asked();
    await s.update("idle");
    s.updates.close();
    s.left.runs = true;
    const next = s.engineAt("1.0.0");
    next.sayRestarted(undefined);
    expect(await s.call(updateClawtrate, { when: "now" }, undefined, next)).toBe(
      UPDATE_TOOL_WORDS.begun,
    );
    expect(await s.call(cancelUpdate, {}, undefined, next)).toEqual({
      refused: UPDATE_TOOL_WORDS.tooLate,
    });
    expect(s.said()).toEqual([UPDATING]);
    s.left.runs = false;
    s.clock.advance(UPDATE_LOOK_MS);
    expect(s.said()).toEqual([UPDATING, `The update to 1.1.0 didn't go through. ${STILL}`]);
    expect(next.standing()).toBeUndefined();
    next.close();
  });

  it("#3873: now asked for in another chat ends the wait of the first, and both hear how it ended", async () => {
    const s = engineRecord();
    s.asked("kit");
    const first = s.asked();
    await s.update("idle");
    s.ended(first);
    const other = s.ok("task.create", { botId: "ada", title: "Other" }).events[0]!.taskId!;
    s.asked("ada", other);
    s.answers.push(ALLOW);
    expect(await s.update("now", other)).toContain(UPDATING);
    await expect.poll(() => s.stand.updates.length).toBe(1);
    s.updates.close();
    s.engineAt("1.1.0").sayRestarted(undefined);
    const now = "Clawtrate on mini-2 is on 1.1.0 now.";
    expect(s.said()).toEqual([WAITING, now]);
    expect(s.said(other)).toEqual([UPDATING, now]);
  });

  it("#3873: an engine that nothing restarts says the new version runs at its next start", async () => {
    const s = engineRecord();
    const turnId = s.asked();
    await s.update("idle");
    s.ended(turnId);
    await expect.poll(() => s.stand.updates.length).toBe(1);
    s.stand.updates[0]!.answer('{"updated":true,"from":"1.0.0","to":"1.1.0"}\n');
    const installed =
      "Clawtrate 1.1.0 is installed on mini-2. It runs the next time Clawtrate starts there.";
    await expect.poll(() => s.said()).toEqual([UPDATING, installed]);
    s.asked();
    expect(await s.call(checkForUpdate)).toBe(installed);
    expect(await s.update("idle")).toBe(installed);
  });

  it("#5144: an update that was cut off is said as that, and asked for again it is begun again", async () => {
    const s = engineRecord();
    for (const [at, printed] of ["\n", '{"refused":"failed"}\n'].entries()) {
      const turnId = s.asked();
      await s.update("idle");
      s.ended(turnId);
      await expect.poll(() => s.stand.updates.length).toBe(at + 1);
      s.stand.updates[at]!.answer(printed);
      await expect.poll(() => s.said().length).toBe(2 * (at + 1));
    }
    expect(s.said()).toEqual([
      UPDATING,
      "The update of Clawtrate on mini-2 was cut off. Ask again to finish it.",
      UPDATING,
      `The update to 1.1.0 didn't go through. A file of Clawtrate's on mini-2 couldn't be changed. ${STILL}`,
    ]);
  });

  it("#5164: an update that doesn't go through says in the chat what was the matter", async () => {
    const s = engineRecord();
    const cases = [
      [
        '{"refused":"no-room","missing":1600000000}',
        "There isn't enough free space there to back up your data before the update. Free up about 2 GB, then try again.",
      ],
      // #8386: an engine that says both figures.
      [
        '{"refused":"no-room","missing":1200000000,"room":{"needed":3000000000,"free":1800000000}}',
        "This update needs 3 GB free there. Only 1.8 GB is free. Make some room, then try again.",
      ],
      ['{"refused":"disk-full"}', "There isn't enough free space there for the update."],
      [
        '{"refused":"not-running"}',
        "An earlier update there isn't finished. Try again in a minute.",
      ],
      ["no answer", "Something went wrong with the update there. Try again in a minute."],
    ] as const;
    for (const [at, [printed]] of cases.entries()) {
      const turnId = s.asked();
      await s.update("idle");
      s.ended(turnId);
      await expect.poll(() => s.stand.updates.length).toBe(at + 1);
      s.stand.updates[at]!.answer(`${printed}\n`);
      await expect.poll(() => s.said().length).toBe(2 * (at + 1));
    }
    expect(s.said()).toEqual(
      cases.flatMap(([, says]) => [
        UPDATING,
        `The update to 1.1.0 didn't go through. ${says} ${STILL}`,
      ]),
    );
  });

  it("#3873: an update whose task was deleted before it began isn't made", async () => {
    const s = engineRecord();
    const kits = s.asked("kit");
    const { events } = s.ok("task.create", { botId: "ada", title: "Update" });
    const taskId = events[0]!.taskId!;
    const turnId = s.asked("ada", taskId);
    expect(await s.update("idle", taskId)).toContain(WAITING);
    s.ended(turnId);
    s.ok("task.delete", { taskId });
    s.ended(kits);
    await expect.poll(s.updates.standing).toBeUndefined();
    expect(s.stand.updates).toEqual([]);
  });
});

const ASK = "Update Clawtrate, please.";

/** Starts the engine of `home` at `version`, its bot calling update_clawtrate when asked `ASK`. */
async function start(
  home: string,
  version: string,
  update: StartUpdate,
  options: {
    programRoot?: string;
    when?: "idle" | "now";
    clock?: ReturnType<typeof manualClock>;
  } = {},
) {
  const { when = "idle", ...given } = options;
  const plays: ScriptStep[] = [
    { type: "tool", id: "update", tool: "update_clawtrate", input: { when } },
    // With now, still at work as the restart comes.
    ...(when === "now"
      ? [{ type: "ask", id: "ask", kind: "question", prompt: "Well?" } as const]
      : []),
    { type: "say", pieces: ["It updates once I'm done."] },
  ];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    openSession: (input) => new ScriptedAgent({ turns: [plays] }).openSession(input),
  };
  const engine = await startEngine({
    home,
    version,
    update,
    ownerSecret: SECRET,
    agents: new Map([["claude", adapter]]),
    env: {},
    computer: { host: "mini-2", os: "macOS 26", arch: "arm64" },
    ...given,
  });
  onTestFinished(() => engine.close());
  return { engine, peer: await owner(engine.port) };
}

it("#4280: the welcome says of the desktop app's own engine alone that it runs with the app", async () => {
  const computer = { host: "mini-2", os: "macOS 26", arch: "arm64" };
  const told = async (given: Partial<Parameters<typeof startEngine>[0]>) => {
    const engine = await startEngine({
      home: tempDir("clawtrate-with-app-"),
      ownerSecret: SECRET,
      agents: new Map(),
      env: {},
      ...given,
    });
    onTestFinished(() => engine.close());
    const peer = await connect(engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: SECRET });
    return (await peer.next()).computer;
  };
  expect(await told({ computer })).toEqual({ ...computer, withApp: true });
  const update = () => Promise.reject(new Error("Not in this test."));
  expect(await told({ computer, update })).toEqual(computer);
  expect(await told({})).toBeUndefined();
});

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame) {
  const id = `command-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  expect(await until(peer, (frame) => frame.id === id)).toMatchObject({ ok: true });
}
async function follow(peer: Peer, stream: Frame, t: string) {
  peer.send({ t: "follow", ...stream });
  const frame = await until(peer, (each) => each.t === t);
  peer.send({ t: "unfollow", ...stream });
  return frame;
}
const chat = async (peer: Peer, taskId: string) => {
  const frame = await follow(peer, { stream: "task", taskId }, "task.snapshot");
  return {
    turns: (frame.turns as Frame[]).map(({ status }) => status),
    texts: (frame.messages as Frame[]).map(({ text }) => text),
  };
};

/** A program folder an update switched to 1.1.0 and hasn't decided on, its lock this process's. */
function undecided(home: string) {
  const root = join(tempDir("engine-program-"), "program");
  for (const version of ["1.0.0", "1.1.0"]) mkdirSync(join(root, version), { recursive: true });
  symlinkSync("1.1.0", join(root, "current"));
  writeSwitch({
    ...{ from: "1.0.0", to: "1.1.0", kept: undefined, home },
    ...{ schema: SCHEMA_VERSION, migrates: false },
  });
  const startedAt = processStartedAt(process.pid);
  const lock = join(root, UPDATE_LOCK);
  writeFileSync(lock, `${process.pid}${startedAt === undefined ? "" : ` ${startedAt}`}\n`);
  return { root, decide: () => rmSync(lock) };
}

/** Makes Ada on an engine just started, and asks her for the update; her main chat's id. */
async function askAda(peer: Peer): Promise<string> {
  const ada = { name: "Ada", job: "Plans.", agent: "claude", permissions: "full" };
  await command(peer, "bot.create", ada);
  let taskId = "";
  await expect
    .poll(async () => {
      const shell = await follow(peer, { stream: "shell" }, "shell");
      taskId = String((shell.tasks as Frame[]).find((each) => each.isMain)?.id);
      return (shell.bots as Frame[])[0]?.status;
    })
    .toBe("ready");
  await command(peer, "message.send", { taskId, text: ASK });
  return taskId;
}

describe("#3873: a bot's update across the engine's restart", () => {
  it("#3873: the run that asked ends whole, and the engine that stays says in its task that it worked, only once the update has decided", async () => {
    const home = join(tempDir("asked-update-"), "home");
    const stand = program();
    const before = await start(home, "1.0.0", stand.start);
    const taskId = await askAda(before.peer);
    // The program begins only once the run has ended.
    await expect.poll(() => stand.updates.length).toBe(1);
    const asked = await chat(before.peer, taskId);
    expect(asked.turns).toEqual(["finished"]);
    expect(asked.texts).toEqual(
      expect.arrayContaining([ASK, UPDATING, expect.stringContaining("once I'm done.")]),
    );
    expect(asked.texts).toHaveLength(3);
    // The restart the update makes: the call that began it is never answered.
    await before.engine.close();

    const { root, decide } = undecided(home);
    const after = await start(home, "1.1.0", stand.start, { programRoot: root });
    expect((await chat(after.peer, taskId)).texts).toEqual(asked.texts);
    decide();
    await expect
      .poll(async () => (await chat(after.peer, taskId)).texts, { timeout: 10_000 })
      .toEqual([...asked.texts, "Clawtrate on mini-2 is on 1.1.0 now."]);
    await after.engine.close();

    // Said once: another start adds nothing.
    const later = await start(home, "1.1.0", stand.start);
    expect((await chat(later.peer, taskId)).texts).toHaveLength(asked.texts.length + 1);
  });

  it("#3873: a new version that doesn't start says so in the task, by the version the engine is back on", async () => {
    const home = join(tempDir("asked-update-"), "home");
    const stand = program();
    const before = await start(home, "1.0.0", stand.start);
    const taskId = await askAda(before.peer);
    await expect.poll(() => stand.updates.length).toBe(1);
    const asked = await chat(before.peer, taskId);
    await before.engine.close();

    // The update switched to 1.1.0, which never came up, and points `current` back at 1.0.0. Its
    // switch is there as 1.0.0 starts, and it holds its lock until 1.0.0 has stayed up.
    const { root, decide } = undecided(home);
    rmSync(join(root, "current"));
    symlinkSync("1.0.0", join(root, "current"));
    const clock = manualClock();
    const back = await start(home, "1.0.0", stand.start, { programRoot: root, clock });
    clock.advance(UPDATE_LOOK_MS);
    expect((await chat(back.peer, taskId)).texts).toEqual(asked.texts);
    decide();
    clock.advance(UPDATE_LOOK_MS);
    expect((await chat(back.peer, taskId)).texts).toEqual([
      ...asked.texts,
      "Clawtrate 1.1.0 didn't start on mini-2, so it went back to 1.0.0.",
    ]);
  });

  it("#3873: an engine that starts again on the old version while the update goes on says nothing, and the new version says how it went", async () => {
    const home = join(tempDir("asked-update-"), "home");
    const stand = program();
    const before = await start(home, "1.0.0", stand.start);
    const taskId = await askAda(before.peer);
    await expect.poll(() => stand.updates.length).toBe(1);
    const asked = await chat(before.peer, taskId);
    await before.engine.close();

    // Still downloading: its lock is held, and it has switched nothing.
    const { root, decide } = undecided(home);
    retireSwitch(home, { from: "1.0.0", to: "1.1.0" });
    rmSync(join(root, "current"));
    symlinkSync("1.0.0", join(root, "current"));
    const clock = manualClock();
    const still = await start(home, "1.0.0", stand.start, { programRoot: root, clock });
    for (let looks = 0; looks < 3; looks += 1) clock.advance(UPDATE_LOOK_MS);
    expect((await chat(still.peer, taskId)).texts).toEqual(asked.texts);
    await still.engine.close();

    rmSync(join(root, "current"));
    symlinkSync("1.1.0", join(root, "current"));
    decide();
    const after = await start(home, "1.1.0", stand.start, { programRoot: root });
    expect((await chat(after.peer, taskId)).texts).toEqual([
      ...asked.texts,
      "Clawtrate on mini-2 is on 1.1.0 now.",
    ]);
  });

  it("#3873: now stops the run that asked too, and its chat still says after the restart how it went", async () => {
    const home = join(tempDir("asked-update-"), "home");
    const stand = program();
    const before = await start(home, "1.0.0", stand.start, { when: "now" });
    const taskId = await askAda(before.peer);
    let card: Frame | undefined;
    const open = async () => {
      const { requests } = await follow(before.peer, { stream: "task", taskId }, "task.snapshot");
      return (card = (requests as Frame[]).find(({ status }) => status === "open"))?.prompt;
    };
    await expect.poll(open).toBe(NOW_CARD);
    const { turnId, id } = card!;
    await command(before.peer, "request.answer", { turnId, requestId: id, answer: ALLOW });
    await expect.poll(() => stand.updates.length).toBe(1);
    await expect.poll(open).toBe("Well?");
    const asked = await chat(before.peer, taskId);
    expect(asked.turns).toEqual(["running"]);
    expect(asked.texts).toContain(UPDATING);
    await before.engine.close();

    const after = await start(home, "1.1.0", stand.start);
    const { turns, texts } = await chat(after.peer, taskId);
    expect(turns).toEqual(["stopped"]);
    expect(texts.at(-1)).toBe("Clawtrate on mini-2 is on 1.1.0 now.");
    expect(texts.filter((text) => String(text).startsWith("Clawtrate on"))).toHaveLength(1);
  });

  it("#9522: an engine's update or a look for one that fails is the whole answer: not tried again, and no other update tool called", async () => {
    const s = engineRecord();
    s.asked();
    const refused =
      "Clawtrate couldn't look for an update. Couldn't reach the update server. That is the whole " +
      "answer: say it in one sentence, don't try again yourself and call no other update tool.";
    s.stand.offers.push('{"refused":"no-feed"}\n', '{"refused":"no-feed"}\n');
    expect(await s.call(checkForUpdate)).toEqual({ refused });
    expect(await s.update("idle")).toEqual({ refused });
    expect(s.stand.updates).toEqual([]);
  });

  it("#8540: an older computer names where to open Clawtrate without a command", async () => {
    const s = engineRecord();
    s.asked();
    s.stand.offers.push('{"refused":"not-available"}\n');
    expect(await s.update("idle")).toEqual({
      refused: `Clawtrate couldn't look for an update. Clawtrate on mini-2 is too old to update from here. Open it there: it offers the update. ${UPDATE_ENDS_HERE}`,
    });
  });

  it("#3873: why there is no update is said in the app's own words, by the reason", async () => {
    const s = engineRecord();
    s.asked();
    const inApp = s.engineAt("1.0.0", true);
    expect(inApp.why({ result: "failed", reason: "not-packaged" })).toBe(
      "The Clawtrate app on mini-2 updates it. Update the app there.",
    );
    // Each as the app's update card says it, with Clawtrate for the engine.
    for (const [reason, says] of [
      ["no-feed", "Couldn't reach the update server."],
      ["bad-feed", "The update server's answer couldn't be read."],
      [
        "bad-signature",
        "The update server's answer wasn't signed by Clawtrate. Try again in a few minutes.",
      ],
      ["no-file", "There's no Clawtrate release for this kind of computer yet."],
      ["not-newer", "The newest release is older than Clawtrate on mini-2."],
      ["bad-download", "The download didn't finish intact."],
      ["bad-package", "The download didn't pass its checks, so it wasn't installed."],
      ["busy", "Another install or update is already running on mini-2."],
      [
        "no-room",
        "There isn't enough free space there to back up your data before the update. Make some room, then try again.",
      ],
      ["disk-full", "There isn't enough free space there for the update."],
      ["not-running", "An earlier update there isn't finished. Try again in a minute."],
      ["unexpected", "Something went wrong with the update there. Try again in a minute."],
      ["root", "Clawtrate runs as an administrator account on mini-2, so it can't update itself."],
      [
        "not-supported",
        "Clawtrate on mini-2 can't start its updater. Update it the way it was installed.",
      ],
      [
        "not-packaged",
        "It wasn't installed from a release, so update it the way it was installed.",
      ],
      ["failed", "A file of Clawtrate's on mini-2 couldn't be changed."],
      ["another-word", "Something went wrong with the update there. Try again in a minute."],
    ] as const) {
      s.stand.offers.push(`{"refused":"${reason}"}\n`);
      expect(await s.update("idle"), reason).toEqual({
        refused: `Clawtrate couldn't look for an update. ${says} ${UPDATE_ENDS_HERE}`,
      });
    }
    expect(s.said()).toEqual([]);
  });

  it("#5474: neither the answer nor the chat gives a command when the updater cannot start", async () => {
    const s = engineRecord();
    const says = "Clawtrate on mini-2 can't start its updater. Update it the way it was installed.";
    const engine = s.engineAt("1.0.0", false, "~/.local/bin/clawtrate-engine");
    expect(engine.why({ result: "failed", reason: "not-supported" })).toBe(says);
    const run = s.asked();
    await s.call(updateClawtrate, { when: "idle" }, undefined, engine);
    s.ended(run);
    await expect.poll(() => s.stand.updates.length).toBe(1);
    s.stand.updates[0]!.answer('{"refused":"not-supported"}\n');
    await expect
      .poll(() => s.said().at(-1))
      .toBe(`The update to 1.1.0 didn't go through. ${says} ${STILL}`);
  });
});
