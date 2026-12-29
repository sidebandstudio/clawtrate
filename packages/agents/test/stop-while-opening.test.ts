// A Stop that comes while a session is being prepared starts no agent program. Stand-ins take the
// programs' places, so nothing here finds or starts a real Claude Code or Codex.
import { Server } from "node:net";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { RunQuery } from "../src/claude/launch.ts";
import { ASKS_FIRST_FROM } from "../src/claude/version.ts";
import { SYSTEM_CLOCK } from "../src/codex/rpc.ts";
import { ClaudeAdapter, CodexAdapter } from "../src/index.ts";
import { claude } from "./claude/harness.ts";

afterEach(() => vi.restoreAllMocks());
afterAll(() => claude.remove());

const stopped = new Error("stopped by the person");
const asks = { instructions: "", permissionMode: "ask" } as const;

it("#6096: a Stop while Codex's own questions are set up starts no Codex", async () => {
  const stop = new AbortController();
  const servers: Server[] = [];
  const { listen } = Server.prototype;
  vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server, ...given) {
    servers.push(this);
    stop.abort(stopped);
    return Reflect.apply(listen, this, given) as Server;
  });
  const start = vi.fn<() => never>(() => {
    throw new Error("no program starts here");
  });
  const codex = new CodexAdapter({ version: "0.0.0", start });
  const opened = codex.openSession({
    ...asks,
    cwd: tempDir("stop-"),
    env: {},
    signal: stop.signal,
  });
  await expect(opened).rejects.toBe(stopped);
  expect(start).not.toHaveBeenCalled();
  // Nothing is left listening for a Codex that never started.
  expect(servers.map((server) => server.listening)).toEqual([false]);
});

it("#6096: a Stop while Claude Code says its version starts no Claude Code", async () => {
  const stop = new AbortController();
  const run = vi.fn<RunQuery>(() => {
    throw new Error("no program starts here");
  });
  const adapter = new ClaudeAdapter({
    run,
    startProgram: () => {
      stop.abort(stopped);
      const stdout = `${ASKS_FIRST_FROM} (Claude Code)\n`;
      return { ended: Promise.resolve({ code: 0, stdout }), stop: () => {} };
    },
  });
  const env = { PATH: claude.dir };
  const opened = adapter.openSession({ ...asks, cwd: tempDir("stop-"), env, signal: stop.signal });
  await expect(opened).rejects.toBe(stopped);
  expect(run).not.toHaveBeenCalled();
});

it("#6112: a Stop ends Claude Code's version check at once", async () => {
  const stop = new AbortController();
  const ended = vi.fn();
  const run = vi.fn<RunQuery>(() => {
    throw new Error("no program starts here");
  });
  const adapter = new ClaudeAdapter({
    run,
    // The check's own limit never comes: only the Stop can end it.
    clock: { ...SYSTEM_CLOCK, sleep: () => new Promise(() => {}) },
    startProgram: () => {
      queueMicrotask(() => stop.abort(stopped));
      return { ended: new Promise(() => {}), stop: ended };
    },
  });
  const env = { PATH: claude.dir };
  const opened = adapter.openSession({ ...asks, cwd: tempDir("stop-"), env, signal: stop.signal });
  await expect(opened).rejects.toBe(stopped);
  expect(ended).toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});
