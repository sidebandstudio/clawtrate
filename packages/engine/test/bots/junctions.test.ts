// How the engine waits for the program that makes a bot's skill junctions on Windows, with a
// stand-in for that program, so it runs on every system: what answer it takes, how a run past its
// time or stopped is let go, and that no other run starts in the same bot's folder, nor is the bot
// removed, until the program has ended.
import type * as childProcess from "node:child_process";
import type { EventEmitter } from "node:events";
import type * as fs from "node:fs";
import { existsSync, mkdirSync } from "node:fs";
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
import {
  botEffectHandlers,
  createBot,
  createTurnRunner,
  EngineClosingError,
  Live,
} from "../../src/index.ts";
import { testRecord } from "../helpers.ts";
import { manualClock } from "../socket.ts";

/** A program the stand-in started: its pipes, and how often it was told to end. */
type Program = EventEmitter & {
  pid: number;
  stdin: PassThrough;
  stdout: PassThrough;
  told: number;
};

const started = vi.hoisted(() => ({ programs: [] as unknown[] }));

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof childProcess>();
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const spawn = () => {
    const program = Object.assign(new EventEmitter(), {
      pid: 40_000 + started.programs.length,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      told: 0,
      // Told to end, it does not: only the test ends it.
      kill: () => ((program.told += 1), true),
    });
    started.programs.push(program);
    return program;
  };
  return { ...original, spawn, default: { ...original, spawn } };
});

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof fs>();
  // The kernel's Windows folder, on any system.
  const realpathSync = Object.assign(
    (path: fs.PathLike, options?: fs.EncodingOption) => original.realpathSync(path, options),
    {
      native: (path: fs.PathLike, options?: fs.EncodingOption) =>
        path === "\\\\?\\GLOBALROOT\\SystemRoot"
          ? "C:\\Windows"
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
  it("takes its answer when every link has its outcome", async () => {
    const run = makeJunctions(botFolder(), ID, [PLACE]);
    await answer(last(), ["made 0 alpha", "taken 0 beta", "done"]);
    expect(await run).toEqual([{ made: ["alpha"], taken: ["beta"], stopped: false }]);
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

  it("hands the program each link's target as seen, each folder from the bot's down, and takes changed for one", async () => {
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
    it(`answers the place as stopped when the program says only ${lines.join(", ")}`, async () => {
      const run = makeJunctions(botFolder(), ID, [PLACE]);
      await answer(last(), lines);
      expect(await run).toEqual([STOPPED]);
    });
  }

  it("lets a run past its time go after a bounded wait, and starts none in its folder until it ends", async () => {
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

  it("lets a run its step stopped go after a bounded wait, and what waits for its end stops with its signal", async () => {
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

  it("closes a bot only once its run has ended, and lets the wait go when the engine closes", async () => {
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
