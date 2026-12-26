// OpenCode's free models used up: its turn ends and so does its program, which would wait for them
// in silence. Over a real child process, a made-up one with no model behind it, and over answers as
// OpenCode 1.19.6 gives them.

import { spawn } from "node:child_process";
import { chmodSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ProgramLaunch, TurnEndedEvent, TurnFailure } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { OPENCODE, openCodeFreeLimit } from "../../src/acp/opencode.ts";
import { LIMIT_ASK_MS } from "../../src/acp/session.ts";
import type { Clock } from "../../src/clock.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import { Heard } from "./scripted.ts";

const FAKE = fileURLToPath(new URL("./fake-opencode.mjs", import.meta.url));
const HERE = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const FREE_MODEL = "opencode/pickle-free";
const HOUR = 3_600_000;

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Time where only the wait between two looks at the limit passes, and quickly. */
const quick: Clock = {
  sleep: (ms) =>
    ms === LIMIT_ASK_MS
      ? new Promise((resolve) => setTimeout(resolve, 40).unref())
      : new Promise(() => {}),
};

/** Starts the made-up program and keeps the number of each. Call it before a session is opened. */
function starts() {
  chmodSync(FAKE, 0o755);
  const pids: number[] = [];
  const ends: Promise<unknown>[] = [];
  // Each start's own file goes once its program has ended. Runs last, after the sessions close.
  onTestFinished(async () => void (await Promise.all(ends)));
  const start = (launch: ProgramLaunch) =>
    spawnCodex(launch, ((...args: Parameters<typeof spawn>) => {
      const child = spawn(...args);
      pids.push(child.pid!);
      ends.push(new Promise((resolve) => child.once("close", resolve)));
      return child;
    }) as typeof spawn);
  return { start, pids };
}

async function open(env: Record<string, string> = {}, model = FREE_MODEL) {
  const { start: startProgram, pids } = starts();
  const adapter = new AcpAdapter({
    agent: OPENCODE,
    version: "1",
    programPath: FAKE,
    clock: quick,
    start: startProgram,
  });
  const start = async () => {
    const session = await adapter.openSession({
      cwd: HERE,
      instructions: "",
      env: { PATH: process.env.PATH ?? "", ...env },
      model,
    });
    onTestFinished(() => session.close());
    const heard = new Heard(session);
    const turn = async (text: string) => {
      await session.startTurn({ turnId: "t1", text, files: [] });
      return (await heard.ended("t1")) as TurnEndedEvent & { failure?: TurnFailure };
    };
    return { session, heard, turn };
  };
  return { ...(await start()), pids };
}

const gone = (pid: number) => vi.waitFor(() => expect(running(pid)).toBe(false), 5_000);

describe("OpenCode's free models used up", () => {
  it("#5467: end the turn with the time they go on, and OpenCode with it", async () => {
    const { turn, heard, pids } = await open();
    const before = Date.now();
    const ended = await turn("used up until later");
    expect(ended).toMatchObject({
      outcome: "failed",
      failure: { kind: "usage_limit", free: true },
    });
    const { resetsAt } = ended.failure as { resetsAt: string };
    expect(Date.parse(resetsAt) - before).toBeGreaterThanOrEqual(5 * HOUR);
    expect(Date.parse(resetsAt) - Date.now()).toBeLessThanOrEqual(5 * HOUR);
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
    await gone(pids[0]!);
  });

  it("#5467: after that end, an answer OpenCode still sends changes nothing", async () => {
    const { turn, heard, pids } = await open({ FAKE_DEAF: "1" });
    await turn("used up until later, then goes on");
    const then = heard.events.length;
    await gone(pids[0]!);
    expect(heard.events).toHaveLength(then);
    expect(JSON.stringify(heard.events)).not.toContain("Done.");
  });

  it("#5467: with no time given, end the turn for now", async () => {
    const { turn } = await open();
    expect((await turn("used up for now")).failure).toEqual({
      kind: "usage_limit",
      free: true,
      message: "OpenCode's free models are used up for now.",
    });
  });

  it("#5467: end the turn when a helper of the bot's waits for them", async () => {
    const { turn } = await open();
    expect((await turn("helper used up")).failure).toMatchObject({ free: true });
  });

  it.each(["a short error", "resets in seconds", "works in silence"])(
    "#5467: never end a turn that goes on by itself: %s",
    async (words) => {
      const { turn } = await open();
      expect(await turn(words)).toMatchObject({ outcome: "finished" });
    },
  );

  it.each([
    ["no answer", { FAKE_LOCKED: "1" }, FREE_MODEL],
    ["another provider's model", {}, "bravo/small"],
  ])("#5467: %s: nothing is known, and Stop ends the turn as ever", async (_, env, model) => {
    const { session, heard } = await open(env, model);
    await session.startTurn({ turnId: "t1", text: "used up until later", files: [] });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(heard.of("turn_ended")).toEqual([]);
    await session.interruptTurn();
    expect(heard.of("turn_ended")).toMatchObject([{ outcome: "stopped" }]);
  });

  it("#5467: Stop while it waits is a stop, not a limit", async () => {
    const { session, heard, pids } = await open();
    await session.startTurn({ turnId: "t1", text: "used up until later", files: [] });
    await session.interruptTurn();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(heard.of("turn_ended")).toMatchObject([{ outcome: "stopped" }]);
    expect(running(pids[0]!)).toBe(true);
  });
});

describe("what OpenCode says it is doing", () => {
  it("#5467: is asked only while a turn is quiet, for one path", async () => {
    const paths: string[] = [];
    const { path, ...rest } = OPENCODE.freeLimit!;
    const agent = {
      ...OPENCODE,
      freeLimit: { ...rest, path: (cwd: string) => (paths.push(path(cwd)), paths.at(-1)!) },
    };
    const { start } = starts();
    const adapter = new AcpAdapter({ agent, version: "1", programPath: FAKE, clock: quick, start });
    const session = await adapter.openSession({
      cwd: HERE,
      instructions: "",
      env: { PATH: process.env.PATH ?? "" },
      model: FREE_MODEL,
    });
    onTestFinished(() => session.close());
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(paths).toEqual([]);
    const heard = new Heard(session);
    await session.startTurn({ turnId: "t1", text: "works in silence", files: [] });
    await heard.ended("t1");
    expect(paths.length).toBeGreaterThan(0);
    expect(new Set(paths)).toEqual(
      new Set([`/session/status?directory=${encodeURIComponent(HERE)}`]),
    );
    const then = paths.length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(paths).toHaveLength(then);
  });
});

describe("what it says, read", () => {
  const NOW = Date.parse("2026-12-24T19:00:00.000Z");
  const MIDNIGHT = Date.parse("2026-12-25T00:00:00.000Z");
  const free = { reason: "free_tier_limit", provider: "opencode" };
  const retry = (more: Record<string, unknown>) => ({
    ses_one: { type: "retry", attempt: 1, message: "Free usage exceeded", next: MIDNIGHT, ...more },
  });

  it.each([
    ["used up until midnight", retry({ action: free }), { until: MIDNIGHT }],
    ["given no time, its third try", retry({ action: free, attempt: 3, next: NOW + 9_000 }), {}],
    ["a time no clock has", retry({ action: free, next: Number.MAX_VALUE }), {}],
    ["given no time, its first try", retry({ action: free, next: NOW + 2_000 }), undefined],
    ["an ordinary error", retry({}), undefined],
    ["a paid plan's limit", retry({ action: { reason: "account_rate_limit" } }), undefined],
    ["at work", { ses_one: { type: "busy" } }, undefined],
    ["another conversation alone", { ses_two: retry({ action: free }).ses_one }, undefined],
    ["nothing going on", {}, undefined],
    ["no such answer", ["ses_one"], undefined],
    ["none", undefined, undefined],
  ])("#5467: %s", (_, answer, read) => {
    expect(openCodeFreeLimit(answer, "ses_one", NOW)).toEqual(read);
  });
});
