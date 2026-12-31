// How the engine waits for the program that makes a bot's skill junctions on Windows, with a
// stand-in for that program, so it runs on every system: what answer it takes, how a run past its
// time or stopped is let go, and that no other run starts in the same bot's folder, nor is the bot
// removed, until the program has ended.
import type * as childProcess from "node:child_process";
import type { EventEmitter } from "node:events";
import type * as fs from "node:fs";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import type { PassThrough } from "node:stream";
import { ScriptedAgent } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  JUNCTIONS_END_WAIT_MS,
  JUNCTIONS_TIMEOUT_MS,
  junctionsEnded,
  type Lacking,
  makeJunctions,
} from "../../src/bots/junctions.ts";
import { leavingFor, moveOut, ownBots } from "../../src/move.ts";
import { SCAN_TIMEOUT_MS, scanPlaces } from "../../src/bots/scan.ts";
import {
  addSkillFile,
  botCallers,
  botEffectHandlers,
  botReaders,
  checkBots,
  createBot,
  createBotResolver,
  createCheckInScheduler,
  createTurnRunner,
  EngineClosingError,
  linkBotSkills,
  recheckFolder,
  Live,
} from "../../src/index.ts";
import { createTask, recordPath, sendMessage, taskIdOf, testRecord } from "../helpers.ts";
import { manualClock } from "../socket.ts";

/** A program the stand-in started: its pipes, and how often it was told to end. */
type Program = EventEmitter & {
  path: string;
  args: string[];
  stdin: PassThrough;
  stdout: PassThrough;
  told: number;
};

type Failure = "refused" | "stopped";
const started = vi.hoisted(() => ({
  programs: [] as unknown[],
  failure: undefined as Failure | undefined,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof childProcess>();
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const spawn = (path: string, args: string[]) => {
    const failure = started.failure;
    const program = Object.assign(new EventEmitter(), {
      path,
      args,
      pid: failure === "refused" ? undefined : 40_000 + started.programs.length,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      told: 0,
      // Told to end, it does not: only the test ends it.
      kill: () => ((program.told += 1), true),
    });
    started.programs.push(program);
    if (failure) {
      queueMicrotask(() => {
        program.stdout.end();
        if (failure === "refused") program.emit("error", new Error("Access denied"));
        else program.emit("exit", null, "SIGTERM");
        program.emit("close", null, failure === "refused" ? null : "SIGTERM");
      });
    }
    return program;
  };
  const spawnSync = () => {
    throw new Error("A folder scan held up the engine.");
  };
  return { ...original, spawn, spawnSync, default: { ...original, spawn, spawnSync } };
});

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  // The kernel's Windows folder, on any system.
  const realpathSync = Object.assign(
    (path: fs.PathLike, options?: fs.EncodingOption) => original.realpathSync(path, options),
    {
      native: (path: fs.PathLike, options?: fs.EncodingOption) =>
        path === "\\\\?\\GLOBALROOT\\SystemRoot"
          ? "C:\\System Folder\\Windows".padEnd(260, "x")
          : original.realpathSync.native(path, options),
    },
  ) as typeof fs.realpathSync;
  return { ...original, realpathSync, default: { ...original, realpathSync } };
});

const programs = () => started.programs as Program[];
const last = () => programs().at(-1) as Program;

/** The program answers `lines` and ends with `code`. */
async function answer(program: Program, lines: string[], code = 0): Promise<void> {
  const ended = new Promise((resolve) => program.stdout.once("end", resolve));
  program.stdout.end(lines.map((line) => `${line}\r\n`).join(""));
  program.stdout.resume();
  await ended;
  program.emit("exit", code, null);
  program.emit("close", code, null);
}

/** The program ends, saying nothing. */
function end(program: Program): void {
  program.stdout.end();
  program.emit("exit", 1, null);
  program.emit("close", 1, null);
}

const ID = { dev: 7n, ino: 9n };
const PLACE: Lacking = {
  parts: [".claude", "skills"],
  seen: [null, null],
  links: [
    { from: "skills", name: "alpha", source: [ID, ID] },
    { from: "skills", name: "beta", source: [ID, ID] },
  ],
};
const STOPPED = { made: [], taken: [], stopped: true };

/** A bot's folder path of the test's own: runs are told apart by their folder. */
const botFolder = () => join(tempDir("junction-runs-"), "bot-1");

function failPowerShell(failure: Failure) {
  vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
  started.failure = failure;
  onTestFinished(() => {
    started.failure = undefined;
    vi.unstubAllGlobals();
  });
}

/** Whether `promise` has settled once what is due now has run. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(
    () => (done = true),
    () => (done = true),
  );
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  return done;
}

describe("the program that makes a bot's skill junctions", () => {
  it.each(["junctions", "scan"])(
    "#2112: the whole %s command fits in fewer than 28,000 UTF-16 units",
    async (helper) => {
      const run =
        helper === "junctions"
          ? makeJunctions(botFolder(), ID, [PLACE])
          : scanPlaces(botFolder(), ID, [PLACE.parts], 1001);
      const program = last();
      end(program);
      await run;
      // The stand-in gives the Windows root 260 units and a space, so the path needs quotes.
      const command = `"${program.path}" ${program.args.join(" ")}\0`;
      expect(command.length).toBeLessThan(28_000);
      const source = readFileSync(new URL(`../../src/bots/${helper}.ts`, import.meta.url), "utf8");
      const script = /String\.raw`([\s\S]*?)`;/.exec(source)?.[1] as string;
      const lines = script.split("\n").map((line) => line.trimStart());
      const sent = Buffer.from(program.args.at(-1)!, "base64").toString("utf16le");
      expect(sent).toBe(lines.filter((line) => !line.startsWith("#")).join("\n"));
    },
  );

  it("#2112: takes its answer when every link has its outcome", async () => {
    const run = makeJunctions(botFolder(), ID, [PLACE]);
    await answer(last(), ["made 0 alpha", "taken 0 beta", "done"]);
    expect(await run).toEqual([{ made: ["alpha"], taken: ["beta"], stopped: false }]);
  });

  for (const failure of ["refused", "stopped"] as const) {
    it(`#2112: with PowerShell ${failure}, the first message gets an answer and skill notices`, async () => {
      const botsRoot = tempDir("junction-bots-");
      const record = testRecord(recordPath(), { botsRoot });
      createBot(botsRoot, { id: "bot-1", name: "Bot", agent: "codex", at: 0 });
      addSkillFile(botsRoot, "bot-1", ["skills", "alpha", "SKILL.md"], Buffer.from("# Alpha"));
      failPowerShell(failure);
      const clock = manualClock();
      clock.advance(10_000);
      const agent = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Done"] }]] });
      const runner = createTurnRunner({
        record,
        agents: new Map([["codex", agent]]),
        resolveBot: createBotResolver({ record, botsRoot, rules: "" }),
        live: new Live(),
        clock,
        skills: { link: (id, signal) => linkBotSkills(botsRoot, id, {}, signal) },
      });
      onTestFinished(() => runner.close());
      const worker = record.startWorker({ handlers: runner.handlers, now: clock.now });
      onTestFinished(() => worker.stop());
      const taskId = taskIdOf(createTask(record));
      const before = programs().length;
      sendMessage(record, taskId, "first");
      await worker.drain();
      expect(programs().length).toBeGreaterThan(before);
      const { turns, messages } = record.snapshot(taskId);
      expect(turns).toMatchObject([{ status: "finished" }]);
      expect(messages.at(-1)).toMatchObject({ role: "bot", text: "Done" });
      expect(messages.filter((each) => each.line?.kind === "skill-left")).toMatchObject(
        [".agents/skills", ".claude/skills"].map((path) => ({
          line: { kind: "skill-left", reason: "place", name: null, path },
          text: `The bot's skills could not be linked in ${path}.`,
        })),
      );
    });

    it(`#2112: with PowerShell ${failure}, a returned folder stays untouched until verified`, async () => {
      const botsRoot = tempDir("junction-return-");
      const record = testRecord(recordPath(), { botsRoot });
      const botId = "bot-1";
      const read = botReaders({ record, botsRoot })["bot.file"]!;
      const check = () => read({ botId, name: "SOUL.md" }, new AbortController().signal);
      const row = () => record.view((state) => state.bot(botId));
      const missing = await check();
      expect(missing).toHaveProperty("refused");
      createBot(botsRoot, { id: botId, name: "Bot", job: "Notes", agent: "codex", at: 0 });
      const folder = join(botsRoot, botId);
      rmSync(join(folder, "CLAUDE.md"));
      const tree = () =>
        readdirSync(folder, { recursive: true, encoding: "utf8" }).map((name) => {
          const path = join(folder, name);
          const entry = lstatSync(path, { bigint: true });
          return [name, entry.ino, entry.isFile() ? readFileSync(path) : null];
        });
      const before = tree();
      failPowerShell(failure);
      await checkBots({ record, botsRoot });
      expect(row()).toMatchObject({ failure: "missing" });
      const count = programs().length;
      expect(await check()).toEqual({
        refused: "The folder is back. Clawtrate couldn't check its skill links yet.",
      });
      expect(programs()).toHaveLength(count + 1);
      const edit = botCallers({ record, botsRoot })["bot.file.write"]!;
      expect(edit({ botId, name: "USER.md", text: "New", hash: null })).toHaveProperty("refused");
      expect(row()).toMatchObject({ failure: "missing" });
      expect(tree()).toEqual(before);

      started.failure = undefined;
      const retry = check();
      expect(programs()).toHaveLength(count + 2);
      expect(row()).toMatchObject({ failure: "missing" });
      await answer(last(), ["place 0 none", "place 1 none", "done"]);
      expect(await retry).toMatchObject({ value: { text: "Notes\n" } });
      expect(row()).toMatchObject({ status: "ready", failure: null });
    });
  }

  it("#2112: an incomplete scan never reports a different bot's folder as back", async () => {
    const botsRoot = tempDir("junction-return-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    const read = botReaders({ record, botsRoot })["bot.file"]!;
    const check = () => read({ botId, name: "SOUL.md" }, new AbortController().signal);
    const missing = await check();
    expect(missing).toMatchObject({ refused: expect.stringContaining("folder is missing") });
    createBot(botsRoot, { id: botId, name: "Other", agent: "codex", at: 1 });
    failPowerShell("stopped");
    expect(await check()).toEqual(missing);
    expect(record.view((state) => state.bot(botId)?.failure)).toBe("missing");
  });

  it("#2112: startup reserves a found folder while a different bot claims the same id", async () => {
    const botsRoot = tempDir("junction-start-");
    const record = testRecord(recordPath(), { botsRoot });
    const bot = { id: "found", name: "Discovered", agent: "codex", at: 1 } as const;
    createBot(botsRoot, bot);
    const file = join(botsRoot, bot.id, "CLAUDE.md");
    rmSync(file);
    const count = programs().length;
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    const checked = checkBots({ record, botsRoot });
    expect(programs()).toHaveLength(count + 1);
    expect(record.view((state) => state.bot("bot-1")?.failure)).toBe("missing");
    expect(record.view((state) => state.bot(bot.id))).toBeUndefined();
    expect(existsSync(file)).toBe(false);
    const payload = { name: "Found", job: "", agent: "codex" };
    const duplicate = record.commit({
      id: "duplicate",
      kind: "bot.create",
      payload: { ...payload, name: bot.name },
      at: 2,
    });
    expect(duplicate.receipt.status).toBe("refused");
    const created = record.commit({ id: "claim", kind: "bot.create", payload, at: 2 });
    expect(created.receipt.error).toBeNull();
    expect(record.view((state) => state.bot("found-2")?.createdAt)).toBe(2);
    await answer(last(), ["place 0 none", "place 1 none", "done"]);
    await checked;
    expect(existsSync(file)).toBe(true);
    expect(record.view((state) => state.bot(bot.id))).toMatchObject({
      status: "ready",
      createdAt: 1,
    });
    expect(record.view((state) => state.bot("found-2")?.status)).toBe("creating");
  });

  it("#2112: a newly found bot cannot start a run or add a skill until its check finishes", async () => {
    const botsRoot = tempDir("junction-start-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "found";
    createBot(botsRoot, { id: botId, name: "Found", agent: "codex", at: 1 });
    const start = (id: string) =>
      record.commit({ id, kind: "task.create", payload: { botId, text: "Plan the day." }, at: 2 });
    const add = botCallers({ record, botsRoot })["bot.skill.add"]!;
    const skill = { botId, name: "notes", description: "Take notes", text: "Write a list." };
    const file = join(botsRoot, botId, "skills", skill.name, "SKILL.md");
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    const count = programs().length;
    const checked = checkBots({ record, botsRoot });
    expect(programs()).toHaveLength(count + 1);
    const refused = start("before");
    expect(refused.receipt.error).toBe("That bot is not ready.");
    expect(refused.events).toEqual([]);
    expect(add(skill)).toEqual({ refused: "No such bot." });
    expect(existsSync(file)).toBe(false);
    expect(programs()).toHaveLength(count + 1);

    await answer(last(), ["place 0 none", "place 1 none", "done"]);
    await checked;
    expect(add(skill)).toEqual({ value: {} });
    expect(existsSync(file)).toBe(true);
    expect(programs()).toHaveLength(count + 2);
    await answer(last(), ["made 0 notes", "made 1 notes", "done"]);
    const accepted = start("after");
    expect(accepted.receipt.status).toBe("accepted");
    expect(record.snapshot(taskIdOf(accepted)).turns).toMatchObject([{ status: "queued" }]);
  });

  it("#2112: a routine due during startup shares its bot's scan and waits for repair", async () => {
    const botsRoot = tempDir("junction-start-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    const clock = manualClock();
    const schedule = { kind: "once", at: 3_600_000 };
    const payload = { botId, name: "Once", text: "Plan the day.", schedule };
    expect(
      record.commit({ id: "once", kind: "checkin.create", payload, at: 0 }).receipt.error,
    ).toBeNull();
    record.commit({ id: "missing", kind: "bot.folder", payload: { botId, missing: true }, at: 1 });
    createBot(botsRoot, { id: botId, name: "Bot", agent: "codex", at: 0 });
    const file = join(botsRoot, botId, "CLAUDE.md");
    rmSync(file);
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    const scheduler = createCheckInScheduler({
      record,
      clock,
      recheckBot: (id, signal) => recheckFolder(record, botsRoot, id, signal),
    });
    const count = programs().length;
    const checked = checkBots({ record, botsRoot });
    clock.advance(schedule.at);
    expect(scheduler.tick()).toBe(0);
    expect(programs()).toHaveLength(count + 1);
    expect(existsSync(file)).toBe(false);
    await answer(last(), ["place 0 none", "place 1 none", "done"]);
    await checked;
    expect(existsSync(file)).toBe(true);
    expect(record.view((state) => state.bot(botId)?.status)).toBe("ready");
    expect(record.readers()["checkins.due"]!({ now: clock.now() })).toEqual({ value: [] });
    expect(scheduler.lastError).toBeUndefined();
  });

  it.each(["safe", "unfinished"])(
    "#2112: Check again shares the startup scan when its result is %s",
    async (result) => {
      const botsRoot = tempDir("junction-start-");
      const record = testRecord(recordPath(), { botsRoot });
      const botId = "bot-1";
      record.commit({
        id: "missing",
        kind: "bot.folder",
        payload: { botId, missing: true },
        at: 1,
      });
      createBot(botsRoot, { id: botId, name: "Bot", job: "Notes", agent: "codex", at: 0 });
      const file = join(botsRoot, botId, "CLAUDE.md");
      rmSync(file);
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      onTestFinished(() => void vi.unstubAllGlobals());
      const count = programs().length;
      const checked = checkBots({ record, botsRoot });
      const read = botReaders({ record, botsRoot })["bot.file"]!;
      const answerFile = read({ botId, name: "SOUL.md" }, new AbortController().signal);
      expect(programs()).toHaveLength(count + 1);
      expect(existsSync(file)).toBe(false);
      expect(record.view((state) => state.bot(botId)?.failure)).toBe("missing");
      if (result === "safe") await answer(last(), ["place 0 none", "place 1 none", "done"]);
      else end(last());
      await checked;
      expect(programs()).toHaveLength(count + 1);
      if (result === "safe") {
        expect(await answerFile).toMatchObject({ value: { text: "Notes\n" } });
        expect(existsSync(file)).toBe(true);
        expect(record.view((state) => state.bot(botId)?.failure)).toBeNull();
      } else {
        expect(await answerFile).toEqual({
          refused: "The folder is back. Clawtrate couldn't check its skill links yet.",
        });
        expect(existsSync(file)).toBe(false);
        expect(record.view((state) => state.bot(botId)?.failure)).toBe("missing");
      }
    },
  );

  it("#2112: startup leaves another bot's folder under a missing bot's id untouched", async () => {
    const botsRoot = tempDir("junction-start-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    record.commit({ id: "missing", kind: "bot.folder", payload: { botId, missing: true }, at: 1 });
    createBot(botsRoot, { id: botId, name: "Other", agent: "codex", at: 2 });
    const file = join(botsRoot, botId, "CLAUDE.md");
    rmSync(file);
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    const count = programs().length;
    const checked = checkBots({ record, botsRoot });
    expect(programs()).toHaveLength(count);
    await checked;
    expect(existsSync(file)).toBe(false);
    expect(record.view((state) => state.bot(botId)?.failure)).toBe("missing");
  });

  it.each(["finish", "stop"])(
    "#2112: after two startup writes fail, later checks %s and release all five folders",
    async (action) => {
      const botsRoot = tempDir("junction-start-");
      const record = testRecord(recordPath(), { botsRoot });
      const ids = ["a", "b", "c", "d", "e"];
      for (const id of ids) createBot(botsRoot, { id, name: id, agent: "codex", at: 1 });
      const full = new Error("Disk full");
      const commit = record.commit.bind(record);
      const writes: string[] = [];
      const spy = vi.spyOn(record, "commit").mockImplementation((command) => {
        if (command.kind === "bot.check" && typeof command.payload.checked === "string") {
          writes.push(command.payload.checked);
          if (writes.length <= 2) throw full;
        }
        return commit(command);
      });
      onTestFinished(() => void spy.mockRestore());
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      onTestFinished(() => void vi.unstubAllGlobals());
      const count = programs().length;
      const stop = new AbortController();
      const checked = Promise.resolve(checkBots({ record, botsRoot, signal: stop.signal })).catch(
        (error: unknown) => error,
      );
      const waiting = Promise.all(ids.map((id) => recheckFolder(record, botsRoot, id)));
      expect(programs()).toHaveLength(count + 2);
      const finish = async (index: number) => {
        await answer(programs()[count + index]!, ["place 0 none", "place 1 none", "done"]);
        await new Promise<void>((resolve) => setImmediate(resolve));
      };
      await finish(0);
      await finish(1);
      expect(writes).toEqual(["a", "b"]);
      expect(programs()).toHaveLength(count + 4);
      expect(await settled(checked)).toBe(false);
      expect(await settled(waiting)).toBe(false);
      if (action === "stop") {
        stop.abort();
        expect(
          programs()
            .slice(count + 2)
            .map((child) => child.told),
        ).toEqual([1, 1]);
      }
      await finish(2);
      await finish(3);
      if (action === "finish") await finish(4);
      expect(await checked).toBe(full);
      expect(await settled(waiting)).toBe(true);
      expect(record.view((state) => state.folderChecks.size)).toBe(0);
      expect(programs()).toHaveLength(count + (action === "stop" ? 4 : 5));
      expect(writes).toEqual(action === "stop" ? ["a", "b"] : ids);
      const adopted = record.view((state) => ids.filter((id) => state.bot(id)?.status === "ready"));
      expect(adopted).toEqual(action === "stop" ? [] : ["c", "d", "e"]);
    },
  );

  it("#2112: a returned bot recovers when startup first adopts a bot on its messages-from list", async () => {
    const botsRoot = tempDir("junction-start-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "back";
    const worker = record.startWorker({ handlers: botEffectHandlers(record, botsRoot) });
    const bot = { name: "Back", agent: "codex", job: "" };
    expect(
      record.commit({ id: "create", kind: "bot.create", payload: bot, at: 1 }).receipt.error,
    ).toBeNull();
    await worker.drain();
    const payload = { botId, closedTo: ["found"] };
    expect(
      record.commit({ id: "list", kind: "bot.update", payload, at: 2 }).receipt.error,
    ).toBeNull();
    await worker.drain();
    await worker.stop();
    const folder = join(botsRoot, botId);
    const away = join(botsRoot, ".away");
    renameSync(folder, away);
    await recheckFolder(record, botsRoot, botId);
    const row = () => record.view((state) => state.bot(botId));
    expect(row()).toMatchObject({ failure: "missing", closedTo: ["found"] });
    const sequence = row()?.botSequence;
    expect(sequence).toBeGreaterThan(0);
    renameSync(away, folder);
    createBot(botsRoot, { id: "found", name: "Found", agent: "codex", at: 3 });
    const file = join(botsRoot, botId, "CLAUDE.md");
    rmSync(file);
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    const count = programs().length;
    const checked = checkBots({ record, botsRoot });
    expect(programs()).toHaveLength(count + 2);
    await answer(last(), ["place 0 none", "place 1 none", "done"]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(record.view((state) => state.bot("found")?.status)).toBe("ready");
    expect(row()).toMatchObject({ failure: "missing", closedTo: null, botSequence: sequence });
    expect(existsSync(file)).toBe(false);
    await answer(programs()[count]!, ["place 0 none", "place 1 none", "done"]);
    await checked;
    expect(row()).toMatchObject({
      status: "ready",
      failure: null,
      closedTo: null,
      botSequence: sequence,
    });
    expect(existsSync(file)).toBe(true);
  });

  it("#2112: startup adopts a checked folder while another waits and stops that scan on shutdown", async () => {
    const botsRoot = tempDir("junction-start-");
    const record = testRecord(recordPath(), { botsRoot });
    for (const id of ["first", "second"]) {
      createBot(botsRoot, { id, name: id, agent: "codex", at: 1 });
      rmSync(join(botsRoot, id, "CLAUDE.md"));
    }
    const count = programs().length;
    const stop = new AbortController();
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    const checked = checkBots({ record, botsRoot, signal: stop.signal });
    expect(programs()).toHaveLength(count + 2);
    const waiting = programs()[count]!;
    await answer(last(), ["place 0 none", "place 1 none", "done"]);
    // Let the completed scan settle its row while the other process is still running.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const adopted = () =>
      ["first", "second"].filter((id) => record.view((state) => state.bot(id)?.status === "ready"));
    const repaired = () =>
      ["first", "second"].filter((id) => existsSync(join(botsRoot, id, "CLAUDE.md")));
    expect(adopted()).toHaveLength(1);
    expect(repaired()).toEqual(adopted());
    stop.abort();
    expect(waiting.told).toBe(1);
    await answer(waiting, ["place 0 none", "place 1 none", "done"]);
    await checked;
    expect(adopted()).toHaveLength(1);
    expect(repaired()).toEqual(adopted());
  });

  it("#2112: a machine move checks a returned folder before reading the bot", async () => {
    const botsRoot = tempDir("junction-move-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    record.commit({ id: "missing", kind: "bot.folder", payload: { botId, missing: true }, at: 1 });
    createBot(botsRoot, { id: botId, name: "Bot", agent: "codex", at: 0 });
    const own = ownBots({ record, botsRoot, closeBot: async () => {} });
    const read = vi.spyOn(own, "read");
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    const count = programs().length;
    const moving = leavingFor(own, tempDir("move-"), "home/join", botId);
    expect(programs()).toHaveLength(count + 1);
    expect(read).not.toHaveBeenCalled();
    expect(record.view((state) => state.bot(botId)?.failure)).toBe("missing");
    await answer(last(), ["place 0 none", "place 1 none", "done"]);
    expect(await moving).toMatchObject({ folder: join(botsRoot, botId) });
    expect(read).toHaveBeenCalledOnce();
    expect(record.view((state) => state.bot(botId)?.failure)).toBeNull();
  });

  it.each(["check", "move"])(
    "#2112: shutdown stops a machine %s before a late scan can restore or read the bot",
    async (step) => {
      const botsRoot = tempDir("junction-move-");
      const record = testRecord(recordPath(), { botsRoot });
      const botId = "bot-1";
      record.commit({
        id: "missing",
        kind: "bot.folder",
        payload: { botId, missing: true },
        at: 1,
      });
      createBot(botsRoot, { id: botId, name: "Bot", agent: "codex", at: 0 });
      const own = ownBots({ record, botsRoot, closeBot: async () => {} });
      const read = vi.spyOn(own, "read");
      const ask = vi.fn(async () => ({}));
      const stop = new AbortController();
      const parent = tempDir("move-");
      const takes = [false, false, [], undefined, stop.signal] as const;
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      onTestFinished(() => void vi.unstubAllGlobals());
      const count = programs().length;
      const moving =
        step === "check"
          ? leavingFor(own, parent, "home/join", botId, ...takes)
          : moveOut(own, ask, parent, "home/join", [botId], undefined, ...takes);
      expect(programs()).toHaveLength(count + 1);
      const child = last();
      stop.abort();
      await answer(child, ["place 0 none", "place 1 none", "done"]);
      await expect(moving).rejects.toBe(stop.signal.reason);
      expect(child.told).toBe(1);
      expect(read).not.toHaveBeenCalled();
      expect(ask).not.toHaveBeenCalled();
      expect(record.view((state) => state.bot(botId)?.failure)).toBe("missing");
    },
  );

  it("#2112: a move leaves the folder in place and reports an unfinished link check", async () => {
    const botsRoot = tempDir("junction-move-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    record.commit({ id: "missing", kind: "bot.folder", payload: { botId, missing: true }, at: 1 });
    createBot(botsRoot, { id: botId, name: "Bot", agent: "codex", at: 0 });
    const own = ownBots({ record, botsRoot, closeBot: async () => {} });
    failPowerShell("stopped");
    await expect(leavingFor(own, tempDir("move-"), "home/join", botId)).rejects.toThrow(
      "The folder is back. Clawtrate couldn't check its skill links yet.",
    );
    expect(record.view((state) => state.bot(botId)?.failure)).toBe("missing");
    expect(existsSync(join(botsRoot, botId, "bot.json"))).toBe(true);
  });

  it("#2112: passes a name with spaces and Unicode as one word and checks the reply", async () => {
    const name = "Caf\u00e9 orders (new)";
    const encoded = "~" + Buffer.from(name, "utf16le").toString("base64");
    const run = makeJunctions(botFolder(), ID, [
      { ...PLACE, links: [{ from: "skills", name, source: [ID, ID] }] },
    ]);
    expect(String(last().stdin.read())).toContain(`link skills ${encoded} 7 9 7 9\n`);
    await answer(last(), [`made 0 ${encoded}`, "done"]);
    expect(await run).toEqual([{ made: [name], taken: [], stopped: false }]);
  });

  it("#2112: hands the program each link's target as seen, each folder from the bot's down, and takes changed for one", async () => {
    const other: Lacking = {
      parts: [".agents", "skills"],
      seen: [null, null],
      links: [
        { from: "skills", name: "alpha", source: [ID, { dev: 7n, ino: 10n }] },
        {
          from: ".claude\\skills",
          name: "made",
          source: [
            { dev: 7n, ino: 11n },
            { dev: 7n, ino: 2n ** 53n + 1n },
            { dev: 7n, ino: 13n },
          ],
        },
      ],
    };
    const run = makeJunctions(botFolder(), ID, [other]);
    expect(String(last().stdin.read()).split("\n")).toEqual([
      "7 9",
      "place .agents - - skills - -",
      "link skills alpha 7 9 7 10",
      "link .claude\\skills made 7 11 7 9007199254740993 7 13",
      "",
    ]);
    await answer(last(), ["changed 0 alpha", "made 0 made", "done"]);
    expect(await run).toEqual([{ made: ["made"], taken: [], stopped: false }]);
  });

  for (const lines of [["done"], ["made 0 alpha", "done"]]) {
    it(`#2112: answers the place as stopped when the program says only ${lines.join(", ")}`, async () => {
      const run = makeJunctions(botFolder(), ID, [PLACE]);
      await answer(last(), lines);
      expect(await run).toEqual([STOPPED]);
    });
  }

  it.each(["ten minutes", "a skill change"])(
    "#2112: after a timeout only this bot avoids another wait until %s",
    async (until) => {
      const root = tempDir("junction-delay-");
      for (const id of ["one", "two"]) {
        createBot(root, { id, name: id, agent: "codex" });
        addSkillFile(root, id, ["skills", "alpha", "SKILL.md"], Buffer.from("# Alpha"));
      }
      vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
      });
      const first = linkBotSkills(root, "one");
      const slow = last();
      vi.advanceTimersByTime(JUNCTIONS_TIMEOUT_MS + JUNCTIONS_END_WAIT_MS);
      const left = await first;
      expect(left).toHaveLength(2);
      const turn = linkBotSkills(root, "one", {}, new AbortController().signal);
      expect(await settled(turn)).toBe(true);
      expect(await turn).toEqual(left);
      end(slow);
      const count = programs().length;
      const other = linkBotSkills(root, "two");
      expect(programs()).toHaveLength(count + 1);
      await answer(last(), ["made 0 alpha", "made 1 alpha", "done"]);
      expect(await other).toEqual([]);
      vi.advanceTimersByTime(9 * 60_000);
      const edit = linkBotSkills(root, "one");
      expect(programs()).toHaveLength(count + 1);
      expect(await edit).toEqual(left);
      if (until === "ten minutes") vi.advanceTimersByTime(60_000);
      else addSkillFile(root, "one", ["skills", "alpha", "guide.md"], Buffer.from("New"));
      const next = linkBotSkills(root, "one");
      expect(programs()).toHaveLength(count + 2);
      await answer(last(), ["made 0 alpha", "made 1 alpha", "done"]);
      expect(await next).toEqual([]);
    },
  );

  it("#2112: a retry after a timeout leaves the current destination for a returning skill free", async () => {
    const root = tempDir("junction-waiting-");
    createBot(root, { id: "one", name: "One", agent: "codex" });
    addSkillFile(root, "one", ["skills", "alpha", "SKILL.md"], Buffer.from("# Alpha"));
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });
    let waiting = [".agents/skills/alpha"];
    const link = () => linkBotSkills(root, "one", {}, undefined, () => waiting);
    const first = link();
    const slow = last();
    vi.advanceTimersByTime(JUNCTIONS_TIMEOUT_MS);
    end(slow);
    expect(await first).toMatchObject([{ path: ".claude/skills" }]);

    waiting = [".claude/skills/alpha"];
    expect(await link()).toMatchObject([{ path: ".agents/skills" }]);
    expect(last()).toBe(slow);
    vi.advanceTimersByTime(10 * 60_000);
    const retry = link();
    expect(last()).not.toBe(slow);
    const request = String(last().stdin.read());
    expect(request).toContain("place .agents ");
    expect(request).not.toContain("place .claude ");
    await answer(last(), ["made 0 alpha", "done"]);
    expect(await retry).toEqual([]);
  });

  it("#8610: another folder put in place while a run waits for an earlier helper gets no links", async () => {
    const [root, others] = [tempDir("junction-replaced-"), tempDir("junction-other-")];
    for (const [at, place] of [root, others].entries()) {
      createBot(place, { id: "one", name: "One", agent: "codex", at });
      addSkillFile(place, "one", ["skills", "alpha", "SKILL.md"], Buffer.from("# Alpha"));
    }
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    onTestFinished(() => void vi.unstubAllGlobals());
    const edit = linkBotSkills(root, "one").catch(() => {});
    const helper = last();
    const { signal } = new AbortController();
    const run = expect(linkBotSkills(root, "one", {}, signal, undefined, 0)).rejects;
    const refused = run.toThrow("no such bot");
    const count = programs().length;
    renameSync(join(root, "one"), join(root, "own"));
    renameSync(join(others, "one"), join(root, "one"));
    await answer(helper, ["made 0 alpha", "made 1 alpha", "done"]);
    await edit;
    await refused;
    expect(programs()).toHaveLength(count);
    expect(existsSync(join(root, "one/.claude"))).toBe(false);
  });

  it("#2112: a one-time routine stays due without repeating a timed-out scan each tick", async () => {
    const botsRoot = tempDir("junction-once-");
    const record = testRecord(recordPath(), { botsRoot });
    const botId = "bot-1";
    const clock = manualClock();
    const schedule = { kind: "once", at: 3_600_000 };
    const payload = { botId, name: "Once", text: "Plan the day.", schedule };
    const created = record.commit({ id: "once", kind: "checkin.create", payload, at: 0 });
    expect(created.receipt.error).toBeNull();
    record.commit({ id: "missing", kind: "bot.folder", payload: { botId, missing: true }, at: 1 });
    createBot(botsRoot, { id: botId, name: "Bot", agent: "codex", at: 0 });
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });
    const scheduler = createCheckInScheduler({
      record,
      clock,
      recheckBot: (id, signal) => recheckFolder(record, botsRoot, id, signal),
    });
    const due = () => record.readers()["checkins.due"]!({ now: clock.now() });
    const count = programs().length;
    clock.advance(schedule.at);
    scheduler.tick();
    expect(programs()).toHaveLength(count + 1);
    vi.advanceTimersByTime(SCAN_TIMEOUT_MS);
    expect(last().told).toBe(1);
    end(last());
    await new Promise<void>((resolve) => setImmediate(resolve));
    clock.advance(5000);
    scheduler.tick();
    expect(due()).toMatchObject({ value: [{ botId }] });
    expect(programs()).toHaveLength(count + 1);
    clock.advance(10 * 60_000);
    scheduler.tick();
    expect(programs()).toHaveLength(count + 2);
    await answer(last(), ["place 0 none", "place 1 none", "done"]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(due()).toMatchObject({ value: [] });
    expect(scheduler.lastError).toBeUndefined();
  });

  it("#2112: lets a run past its time go after a bounded wait, and starts none in its folder until it ends", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const bot = botFolder();
    const run = makeJunctions(bot, ID, [PLACE]);
    const program = last();
    vi.advanceTimersByTime(JUNCTIONS_TIMEOUT_MS);
    // Told to end at its time, it does not: its step still waits, for a bounded time.
    expect(program.told).toBe(1);
    expect(await settled(run)).toBe(false);
    vi.advanceTimersByTime(JUNCTIONS_END_WAIT_MS);
    expect(await settled(run)).toBe(true);
    expect(await run).toEqual([STOPPED]);
    // While it runs, a step in the same folder starts nothing and answers its places as stopped.
    const count = programs().length;
    const second = makeJunctions(bot, ID, [PLACE]);
    expect(programs()).toHaveLength(count);
    expect(await second).toEqual([STOPPED]);
    // Another bot's folder is not held up.
    const other = makeJunctions(botFolder(), ID, [PLACE]);
    expect(programs()).toHaveLength(count + 1);
    await answer(last(), ["made 0 alpha", "made 0 beta", "done"]);
    expect((await other)[0]?.stopped).toBe(false);
    // What waits for the folder's runs to end waits until it has.
    const ended = junctionsEnded(bot);
    expect(await settled(ended)).toBe(false);
    end(program);
    expect(await ended).toBe(true);
    const again = makeJunctions(bot, ID, [PLACE]);
    expect(programs()).toHaveLength(count + 2);
    await answer(last(), ["made 0 alpha", "made 0 beta", "done"]);
    expect((await again)[0]?.stopped).toBe(false);
  });

  it("#2112: lets a run its step stopped go after a bounded wait, and what waits for its end stops with its signal", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const bot = botFolder();
    const stop = new AbortController();
    const run = makeJunctions(bot, ID, [PLACE], stop.signal);
    const program = last();
    stop.abort();
    expect(program.told).toBe(1);
    expect(await settled(run)).toBe(false);
    vi.advanceTimersByTime(JUNCTIONS_END_WAIT_MS);
    expect(await settled(run)).toBe(true);
    expect(await run).toEqual([STOPPED]);
    const giveUp = new AbortController();
    const ended = junctionsEnded(bot, giveUp.signal);
    giveUp.abort();
    expect(await ended).toBe(false);
    end(program);
    expect(await junctionsEnded(bot)).toBe(true);
  });

  it("#2112: closes a bot only once its run has ended, and lets the wait go when the engine closes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const parent = tempDir("junction-bots-");
    const root = join(parent, "bots");
    mkdirSync(root);
    for (const id of ["bot-1", "bot-2"])
      createBot(root, { id, name: "Bot", job: "", agent: "codex" });
    const runner = createTurnRunner({
      record: testRecord(),
      agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
      resolveBot: async () => undefined,
      live: new Live(),
      clock: manualClock(),
      skills: {
        link: async () => [],
        ended: (botId, signal) => junctionsEnded(join(root, botId), signal),
      },
    });
    onTestFinished(() => runner.close());
    // A run in bot-1's folder that has not ended, though its step was answered.
    const first = new AbortController();
    const run = makeJunctions(join(root, "bot-1"), ID, [PLACE], first.signal);
    const program = last();
    first.abort();
    vi.advanceTimersByTime(JUNCTIONS_END_WAIT_MS);
    expect(await settled(run)).toBe(true);
    expect(await run).toEqual([STOPPED]);
    const closed = runner.closeBot("bot-1");
    expect(await settled(closed)).toBe(false);
    // Another bot closes at once.
    await runner.closeBot("bot-2");
    end(program);
    await closed;
    // Again, with the engine closing while it waits: the bot's removal is put back for the next
    // start, its folder as it was.
    const again = makeJunctions(join(root, "bot-1"), ID, [PLACE]);
    const held = last();
    const removing = botEffectHandlers(testRecord(), root, runner.closeBot)["bot.remove"]?.({
      effectId: "e-1",
      commandId: "c-1",
      taskId: null,
      kind: "bot.remove",
      payload: { botId: "bot-1", at: 1 },
      status: "running",
      attemptCount: 0,
      availableAt: 0,
      diesWithAgent: false,
      lastError: null,
    });
    expect(await settled(removing as Promise<unknown>)).toBe(false);
    await runner.close();
    await expect(removing).rejects.toBeInstanceOf(EngineClosingError);
    expect(existsSync(join(root, "bot-1", "bot.json"))).toBe(true);
    await answer(held, ["made 0 alpha", "made 0 beta", "done"]);
    expect((await again)[0]?.stopped).toBe(false);
  });
});
