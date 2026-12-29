// What a bot on a Claude Code older than any bot runs on says. A stand-in for the SDK's query ends
// as such a program does, before it says anything; no program is used.
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { OpenSessionInput } from "../../src/adapter.ts";
import type { RunQuery } from "../../src/claude/launch.ts";
import { AsyncQueue } from "../../src/claude/queue.ts";
import { SYSTEM_CLOCK } from "../../src/codex/rpc.ts";
import {
  ASKS_EVERY_TIME_FROM,
  ASKS_FIRST_FROM,
  goodFor,
  RUNS_FROM,
} from "../../src/claude/version.ts";
import { CantAskEveryTimeError, ClaudeAdapter, ProgramNeedsError } from "../../src/index.ts";
import { claude, saysVersion, Watched } from "./harness.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));
afterAll(() => claude.remove());

const OLD = "2.1.325";
const UNKNOWN_OPTION = "error: unknown option '--await-initialize'\n";
const TURN = { turnId: "t1", text: "Hello", files: [] };

/**
 * An adapter on a stand-in that says it is `version`, how often it was asked, and each start of it.
 * `die` ends the one started last, with `stderr`; `says` is a message of it before that.
 */
function standIn(version: string | (() => Promise<string>)) {
  const at = { asked: 0, prompts: 0 };
  const started: { options: Options; out: AsyncQueue<SDKMessage>; fail: () => void }[] = [];
  const run: RunQuery = ({ prompt, options }) => {
    const out = new AsyncQueue<SDKMessage>();
    let failed = false;
    started.push({ options, out, fail: () => ((failed = true), out.end()) });
    void (async () => {
      for await (const _ of prompt) at.prompts += 1;
    })();
    return {
      async *[Symbol.asyncIterator]() {
        yield* out;
        if (failed) throw new Error("Claude Code process exited with code 1");
      },
      interrupt: async () => undefined,
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
      close: () => out.end(),
    } as unknown as ReturnType<RunQuery>;
  };
  const adapter = new ClaudeAdapter({
    run,
    log: () => {},
    // No wait comes to its end, so nothing here is done only as time passed.
    clock: { ...SYSTEM_CLOCK, sleep: () => new Promise(() => {}) },
    startProgram: (call) => {
      at.asked += 1;
      if (typeof version === "string") return saysVersion(() => version)(call);
      const ended = version().then((said) => ({ code: 0, stdout: `${said} (Claude Code)\n` }));
      return { ended, stop() {} };
    },
  });
  const input: OpenSessionInput = {
    ...{ cwd: "/tmp", instructions: "", env: { PATH: claude.dir } },
    toolServer: { url: "http://127.0.0.1:1/tools", bearerToken: "stand-in" },
  };
  const open = async (more: Partial<OpenSessionInput> = {}) =>
    new Watched(await adapter.openSession({ ...input, ...more }));
  const die = (stderr = UNKNOWN_OPTION) => {
    const last = started.at(-1)!;
    last.options.stderr?.(stderr);
    last.fail();
  };
  const says = (message: object) => started.at(-1)!.out.push(message as SDKMessage);
  return { adapter, at, die, input, open, says, started };
}

const ended = (failure: object) => ({
  type: "turn_ended",
  turnId: "t1",
  outcome: "failed",
  failure,
});
const TOO_OLD = ended({ kind: "process_ended", tooOld: true });
const AS_EVER = ended({ kind: "process_ended" });

describe("a Claude Code older than any bot runs on", () => {
  it.each([
    [OLD, "nothing"],
    ["2.0.999", "nothing"],
    ["1.9.999", "nothing"],
    [RUNS_FROM, "full access"],
    ["2.1.330", "full access"],
    [ASKS_FIRST_FROM, "asking"],
    ["2.1.1000", "asking"],
    ["2.2.0", "asking"],
    ["3.0.0", "asking"],
    // Not known to be older, so nobody is told to update it.
    ["2.1.325-beta.1", undefined],
    ["unknown", undefined],
    [undefined, undefined],
  ])("#5648: %s is good for %s", (version, good) => {
    expect(goodFor(version)).toBe(good);
  });

  it("#5648: the oldest version a bot runs on is the one the SDK names for how it gives tool servers", () => {
    const sdk = readFileSync(
      createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk"),
      "utf8",
    );
    // Each place that says from which version on the servers are read as it gives them by default.
    const named = [
      ...sdk.matchAll(
        /sends (?:MCP servers over stdin|them) by default[^`"]{0,400}?(\d+\.\d+\.\d+) or newer/g,
      ),
    ].map(([, version]) => version);
    expect(named.length).toBeGreaterThanOrEqual(2);
    expect(new Set(named)).toEqual(new Set([RUNS_FROM]));
  });

  it("#5648: a turn it ends before it says anything is failed as too old, and its version is asked only then", async () => {
    const e = standIn(OLD);
    const watched = await e.open();
    void watched.session.startTurn(TURN);
    await vi.waitFor(() => expect(e.at.prompts).toBe(1));
    expect(e.at.asked).toBe(0);
    e.die();
    expect(await watched.ended("t1")).toEqual(TOO_OLD);
    await watched.closed();
    expect(e.at.asked).toBe(1);
  });

  it.each([
    ["of a version new enough", RUNS_FROM],
    ["that says no version", "unknown"],
  ])("#5648: one %s that ends so is failed as ever", async (_, version) => {
    const e = standIn(version);
    const watched = await e.open();
    void watched.session.startTurn(TURN);
    e.die();
    expect(await watched.ended("t1")).toEqual(AS_EVER);
    await watched.closed();
    expect(e.at.asked).toBe(1);
  });

  it("#5648: one that ends after it said something is failed as ever, and not asked its version", async () => {
    const e = standIn(OLD);
    const watched = await e.open();
    void watched.session.startTurn(TURN);
    e.says({ type: "system", subtype: "status", session_id: "s1", uuid: "u1", status: null });
    e.die();
    expect(await watched.ended("t1")).toEqual(AS_EVER);
    expect(e.at.asked).toBe(0);
  });

  it("#5648: one that refuses the model says so, whatever its version", async () => {
    const e = standIn(OLD);
    const watched = await e.open();
    void watched.session.startTurn(TURN);
    e.die("error: option '--effort <level>' argument 'x' is invalid\n");
    expect(await watched.ended("t1")).toEqual(ended({ kind: "model_refused" }));
    expect(e.at.asked).toBe(0);
  });

  it("#5648: one that ends before its first turn comes says it to that turn", async () => {
    const e = standIn(OLD);
    const watched = await e.open();
    e.die();
    await vi.waitFor(() => expect(e.at.asked).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(
      watched.events.filter((event) => event.type === "session" && event.status === "closed"),
    ).toEqual([]);
    await watched.session.startTurn(TURN);
    expect(watched.events.map((event) => event.type).slice(-3)).toEqual([
      "turn_started",
      "turn_ended",
      "session",
    ]);
    expect(await watched.ended("t1")).toEqual(TOO_OLD);
    expect(e.at).toEqual({ asked: 1, prompts: 0 });
  });

  it("#5648: one new enough that ends before its first turn closes the session, as ever", async () => {
    const e = standIn(RUNS_FROM);
    const watched = await e.open();
    e.die();
    expect(await watched.closed()).toMatchObject({ status: "closed" });
  });

  it.each(["stop", "close"] as const)(
    "#5648: a %s while its version is asked is done at once",
    async (how) => {
      let say = (_: string): void => {};
      const e = standIn(() => new Promise((resolve) => (say = resolve)));
      const watched = await e.open();
      void watched.session.startTurn(TURN);
      e.die();
      await vi.waitFor(() => expect(e.at.asked).toBe(1));
      expect(watched.events.some((event) => event.type === "turn_ended")).toBe(false);
      if (how === "stop") await watched.session.interruptTurn();
      else await watched.session.close();
      expect(await watched.ended("t1")).toMatchObject(
        how === "stop" ? { outcome: "stopped" } : { turnId: "t1" },
      );
      const count = () => watched.events.filter((event) => event.type === "turn_ended").length;
      say(OLD);
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(count()).toBe(1);
    },
  );

  it("#5648: a bot that asks before changes isn't started on it, and says it too", async () => {
    const e = standIn(OLD);
    const opening = e.open({ permissionMode: "ask" });
    await expect(opening).rejects.toThrow(ProgramNeedsError);
    await expect(opening).rejects.toMatchObject({
      message: "Update Claude Code to use this bot.",
      needs: "runs",
    });
    expect(e.started).toEqual([]);
  });

  it("#5648: on one good for full access alone, a bot that asks before changes isn't started, and one that doesn't is", async () => {
    const e = standIn(RUNS_FROM);
    await expect(e.open({ permissionMode: "ask" })).rejects.toThrow(CantAskEveryTimeError);
    expect(e.started).toEqual([]);
    await (await e.open()).session.close();
    expect(e.started).toHaveLength(1);
  });

  const NO_SHELL = { deny: ["shell"], ask: [] };
  it.each<[string, Partial<OpenSessionInput>, number]>([
    ["with full access isn't asked its version", {}, 0],
    ["that asks before changes is asked it once", { permissionMode: "ask" }, 1],
    ["whose rules refuse commands is asked it once", { rules: NO_SHELL }, 1],
    [
      "that asks for every step is asked it once",
      { permissionMode: "ask", asksEveryTime: true, rules: NO_SHELL },
      1,
    ],
  ])("#5648: at its start, the program of a bot %s", async (_, more, asked) => {
    const e = standIn(ASKS_EVERY_TIME_FROM);
    const watched = await e.open(more);
    expect(e.at.asked).toBe(asked);
    // Nor again when it ends at once, where its start went by it.
    void watched.session.startTurn(TURN);
    await vi.waitFor(() => expect(e.at.prompts).toBe(1));
    e.die();
    expect(await watched.ended("t1")).toEqual(AS_EVER);
    expect(e.at.asked).toBe(1);
  });

  it("#5648: nor when it says no version, by what the same program said last", async () => {
    const said = [OLD];
    const e = standIn(async () => {
      if (said.length === 0) throw new Error("no answer");
      return said.shift()!;
    });
    for (let tries = 0; tries < 2; tries += 1)
      await expect(e.open({ permissionMode: "ask" })).rejects.toMatchObject({ needs: "runs" });
    expect(e.at.asked).toBe(2);
    expect(e.started).toEqual([]);
  });

  it("#5648: nor is one whose rules refuse commands started on one too old", async () => {
    const e = standIn(OLD);
    await expect(e.open({ rules: NO_SHELL })).rejects.toMatchObject({ needs: "runs" });
    expect(e.started).toEqual([]);
  });

  it("#5648: nor is one that asks about a connected tool, with its version asked once", async () => {
    const e = standIn(OLD);
    const askFirst = ["mcp__mail"];
    await expect(e.open({ askFirst })).rejects.toMatchObject({ needs: "runs" });
    expect(e.started).toEqual([]);
    expect(e.at.asked).toBe(1);
    const newer = standIn(ASKS_EVERY_TIME_FROM);
    await (await newer.open({ askFirst })).session.close();
    expect(newer.at.asked).toBe(1);
  });

  it.each([
    [OLD, { needs: "runs" }],
    [RUNS_FROM, { needs: "asks" }],
    [ASKS_FIRST_FROM, {}],
  ])("#5648: a look at %s says what it is too old for", async (version, says) => {
    const e = standIn(version);
    const adapter = new ClaudeAdapter({
      run: () => {
        throw new Error("no models are asked for");
      },
      startProgram: (call) =>
        call.args[0] === "--version"
          ? saysVersion(() => version)(call)
          : {
              ended: Promise.resolve({
                code: 0,
                stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }),
              }),
              stop() {},
            },
    });
    const { cwd, env } = e.input;
    const signal = new AbortController().signal;
    const look = await adapter.look({ cwd, env, signal, readModels: () => false });
    expect(look).toEqual({ found: true, signedIn: true, ...says });
  });
});
