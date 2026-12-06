// Set up's install (#1657), on a GitHub-hosted macOS runner only: the job's own config runs this
// file, which no other run includes (not `*.test.ts`), and it refuses at once anywhere else. First a
// fake foreground writer of this file's own goes through the app's own code under its lock; then
// the app's own code fetches Anthropic's installer, runs it into a clean home, and its own check
// finds Claude Code. Every program here is ended only by its own handle; none is found by a pid.

import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { gatewayStamp, type ConnectionState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { ClaudeCodeSetUps, type ClaudeCodeSetUpHost } from "../../src/main/claude-code-set-up.ts";
import { ClaudeCodeLooks } from "../../src/main/claude-code-sign-in.ts";
import {
  claudeCodeInstaller,
  fetchInstaller,
  installLockFile,
  lockUsable,
  sharedStartRecord,
} from "../../src/setup/claude-code-install.ts";
import { claudeCodeQuestions, findClaudeCode, runnableFile } from "../../src/setup/claude-code.ts";

// Anywhere but the runner, nothing below runs: this throws as the file loads.
if (
  process.env.GITHUB_ACTIONS !== "true" ||
  process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
  process.env.RUNNER_OS !== "macOS" ||
  process.platform !== "darwin" ||
  userInfo().username !== "runner" ||
  process.env.HOME !== join("/Users", userInfo().username)
)
  throw new Error("refusing to run: this runs only on a GitHub-hosted macOS runner");

const CONNECTION = {
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:18789",
  gatewayId: "gateway-a",
  target: 1,
} as ConnectionState;
const STAMP = gatewayStamp(CONNECTION);
const page = () => true;
const NOT_FOUND = { status: "not-found", version: null, plan: null } as const;

/** A fake foreground writer: leaves one mark in its home's `writers`, then waits or ends. */
const writer = (body: string) =>
  new TextEncoder().encode(
    `#!/bin/bash\nmkdir -p "$HOME/writers"\nmktemp "$HOME/writers/w.XXXXXX" >/dev/null\n${body}\n`,
  );

/**
 * One run of the app on a clean home, with its own data folder; the start record is beside the
 * lock, shared by every copy, as `index.ts` has it.
 */
function app(home: string, data: string, script: Uint8Array | null) {
  const children: ChildProcess[] = [];
  const scripts: string[] = [];
  // The app's own spawn, keeping each `lockf` child's own handle.
  const spawn = ((...args: Parameters<typeof nodeSpawn>) => {
    const child = nodeSpawn(...args);
    children.push(child);
    return child;
  }) as typeof nodeSpawn;
  const lock = installLockFile(home);
  const installs = join(data, "claude-code-install");
  const folder = join(data, "claude-code-check");
  const questions = claudeCodeQuestions(folder, home);
  // As `index.ts` makes it: its own command and environment, from the attempt it prepared.
  const installer = claudeCodeInstaller({
    lockFile: lock,
    root: installs,
    home,
    lang: "en_US.UTF-8",
    spawn,
  });
  const host: ClaudeCodeSetUpHost = {
    find: script
      ? async () => ({ check: NOT_FOUND, signIn: null })
      : () =>
          findClaudeCode({
            home,
            folder,
            run: questions.run,
            runnable: runnableFile,
            lang: "en_US.UTF-8",
          }),
    looks: new ClaudeCodeLooks(),
    client: { state: { connection: CONNECTION }, gatewayOnThisMac: () => true },
    lockUsable: () => lockUsable(lock),
    fetch: script ? async () => script : () => fetchInstaller(),
    installer: {
      prepare: async (bytes) => {
        const made = await installer.prepare(bytes);
        scripts.push(made.script);
        return made;
      },
      start: (made) => installer.start(made),
      remove: (made) => installer.remove(made),
    },
    record: sharedStartRecord(lock),
  };
  return { host, children, scripts, setUps: new ClaudeCodeSetUps() };
}

const fresh = () => {
  const root = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "set-up-"));
  const home = join(root, "home");
  const data = join(root, "data");
  mkdirSync(home, { recursive: true });
  mkdirSync(data, { recursive: true });
  return { home, data };
};
const writers = (home: string) =>
  existsSync(join(home, "writers")) ? readdirSync(join(home, "writers")).length : 0;
const ended = (child: ChildProcess) =>
  child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise<void>((done) => child.once("exit", () => done()));

describe("Set up on a GitHub-hosted macOS runner", () => {
  it("F-644: a writer kept alive across an exit and a relaunch, and across an expired or malformed record: a second press starts no writer and leaves the first attempt's script", async () => {
    const { home, data } = fresh();
    const first = app(home, data, writer("sleep 20\nexit 0"));
    expect(await first.setUps.setUp(STAMP, first.host, page)).toEqual({ started: true });
    await expect.poll(() => writers(home)).toBe(1);
    // The first writer's own record, the one start on record.
    const starts = join(installLockFile(home), "..", "claude-code-install-starts");
    const own = readdirSync(starts).filter((name) => name.endsWith(".start"));
    expect(own).toHaveLength(1);
    const recordFile = join(starts, own[0]!);
    // The app quits and opens again: a new run, the same record, the writer still going.
    for (const record of ["as left", "expired", "malformed", "removed"] as const) {
      const again = app(home, data, writer("exit 0"));
      // That very record aged an hour, or made unreadable as a time, in place.
      if (record === "expired")
        writeFileSync(recordFile, new Date(Date.now() - 60 * 60_000).toISOString());
      if (record === "malformed") writeFileSync(recordFile, "x");
      if (record === "removed") again.host.record.remove(again.host.record.names());
      if (record !== "removed")
        expect(await again.setUps.state(again.host, page), record).toEqual(
          record === "as left"
            ? { phase: "installing" }
            : { phase: "unfinished", retry: false, cause: null },
        );
      await again.setUps.setUp(STAMP, again.host, page);
      await Promise.all(again.children.map(ended));
      if (record === "removed") {
        // With no record, the start goes as far as the lock, which the first writer's holds:
        // exactly one child, refused there (75), and nothing of its script ran.
        expect(again.children).toHaveLength(1);
        expect(again.children[0]!.exitCode).toBe(75);
      } else expect(again.children, record).toHaveLength(0);
      expect(writers(home), record).toBe(1);
      expect(existsSync(first.scripts[0]!), record).toBe(true);
    }
    await Promise.all(first.children.map(ended));
  }, 120_000);

  it("F-644: after a normal failure this run saw, one immediate retry starts", async () => {
    const { home, data } = fresh();
    const run = app(home, data, writer("exit 1"));
    expect(await run.setUps.setUp(STAMP, run.host, page)).toEqual({ started: true });
    await Promise.all(run.children.map(ended));
    expect(await run.setUps.state(run.host, page)).toEqual({
      phase: "unfinished",
      retry: true,
      cause: null,
    });
    expect(await run.setUps.setUp(STAMP, run.host, page)).toEqual({ started: true });
    await Promise.all(run.children.map(ended));
    expect(writers(home)).toBe(2);
  }, 120_000);

  it("F-644: the lock's owner lost with its writer still alive: it fails closed", async () => {
    const { home, data } = fresh();
    // It leaves a second mark only once it ends: no mark, still writing.
    const run = app(home, data, writer('sleep 20\ntouch "$HOME/writer-ended"\nexit 0'));
    const alive = () => !existsSync(join(home, "writer-ended"));
    expect(await run.setUps.setUp(STAMP, run.host, page)).toEqual({ started: true });
    await expect.poll(() => writers(home)).toBe(1);
    // `lockf` ended by its own handle; the writer it started goes on.
    run.children[0]!.kill("SIGKILL");
    await ended(run.children[0]!);
    // Closed: installing while its record is young, as the app can't tell, and no second start.
    expect(await run.setUps.state(run.host, page)).toEqual({ phase: "installing" });
    expect(await run.setUps.setUp(STAMP, run.host, page)).toEqual({ started: false });
    expect(run.children).toHaveLength(1);
    // Refused while the writer is still alive.
    expect(alive()).toBe(true);
    // Another copy of the app, its own data folder, the same home: the shared record stops it.
    const other = app(home, fresh().data, writer("sleep 20\nexit 0"));
    expect(await other.setUps.setUp(STAMP, other.host, page)).toEqual({ started: false });
    expect(other.children).toHaveLength(0);
    expect(writers(home)).toBe(1);
    expect(alive()).toBe(true);
  }, 120_000);

  it("F-644: the app's own code fetches and runs Anthropic's installer, and its own check finds Claude Code; a second press during it starts nothing", async () => {
    const { home, data } = fresh();
    const run = app(home, data, null);
    expect(await run.setUps.setUp(STAMP, run.host, page)).toEqual({ started: true });
    expect(await run.setUps.state(run.host, page)).toEqual({ phase: "installing" });
    expect(await run.setUps.setUp(STAMP, run.host, page)).toEqual({ started: false });
    expect(run.children).toHaveLength(1);
    await ended(run.children[0]!);
    expect(run.children[0]!.exitCode).toBe(0);
    const found = await run.host.find!();
    expect(found.check.status).toBe("signed-out");
    expect(found.check.version).toMatch(/^\d+\.\d+\.\d+$/);
  }, 600_000);
});
