// Claude Code on this Mac, asked by the host (#1657, F-644): found only where its installers put it,
// the place's link resolved and its target checked and run, asked only its version and
// `auth status --json` in the app's own empty folder, with an environment named in full, and
// nothing of its answer kept but its status, version and plan name; and the move and its Undo,
// answered only for a gateway on this Mac connected now, with Undo held to the host's own record.
// The real program is never run here: the cases use a runner of the test's own, and inert
// stand-ins of the test's own, shell scripts in a temporary home that answer as the published
// program does and record what they were asked. They are started directly, as this account's own
// children, and no process is ever signalled; nothing outside the temporary home is started.
import {
  CONNECTION_CHANGED,
  MAX_CLAUDE_CODE_MOVES,
  type ClaudeCodeChange,
  type ClaudeCodeCheck,
  type ClaudeCodeMade,
  type ClaudeCodeShown,
  type ConnectionState,
} from "@clawtrate/core";
import { execFile, type ChildProcess, type spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ClaudeCodeLooks } from "../src/main/claude-code-sign-in.ts";
import {
  answerClaudeCodeCommand,
  ClaudeCodeMoves,
  ELSEWHERE,
  isClaudeCodeCommand,
  NO_PLAN_NOW,
  NO_PLAN_NOW_MADE,
  type ClaudeCodeClient,
} from "../src/main/claude-code-commands.ts";
import {
  checkClaudeCode,
  claudeCodeQuestions,
  ClaudeCodeQuestions,
  claudeCodeRequestCheck,
  QUESTIONS_STOPPED,
  isClaudeCodeQuestion,
  pathFor,
  runnableFile,
  trustedClaudeCode,
} from "../src/setup/claude-code.ts";
import type { ProgramRequest, ProgramResult } from "../src/setup/programs.ts";

// The setup runner's identity lookup, which asks the system's `ps` after each spawn: recorded
// here and never run, so a test can see that Claude Code's runner looks nothing up.
const lookedUp = vi.hoisted(() => [] as number[]);
vi.mock("../../../tools/dev-gateway/src/state-guard.ts", async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  processIdentity: (pid: number) => {
    lookedUp.push(pid);
    return { state: "unknown", reason: "not asked in this test" };
  },
}));

/** A temporary home as its folder resolves (the system's temporary folder is reached by a link). */
const homeFor = (prefix: string) => realpathSync(tempDir(prefix));

/** A promise the test settles when it chooses. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** The empty folder of the app's own the questions run in. */
const FOLDER = tempDir("claude-check-");
const ok = (stdout: string, exitCode = 0): ProgramResult => ({
  exitCode,
  stdout,
  timedOut: false,
  tooLarge: false,
  failed: false,
});
const PLAN = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", subscriptionType: "pro" });
const OUT = JSON.stringify({ loggedIn: false });

/** A file the test makes, runnable or not. */
function file(path: string, text = "", mode = 0o755) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
}

/** A runner of the test's own: answers by program and command, and keeps what it was asked. */
function runner(home: string, answers: Record<string, ProgramResult>, places?: readonly string[]) {
  const check = claudeCodeRequestCheck(FOLDER, home, places);
  const asked: ProgramRequest[] = [];
  return {
    asked,
    run: async (request: ProgramRequest) => {
      check(request);
      asked.push(request);
      return answers[`${request.program} ${request.args.join(" ")}`] ?? ok("", 1);
    },
  };
}

describe("the host's check of Claude Code", () => {
  it("F-644: no install at any of its places is not found, and nothing is run", async () => {
    const home = homeFor("claude-none-");
    const { asked, run } = runner(home, {});
    expect(await checkClaudeCode({ home, folder: FOLDER, run, runnable: runnableFile })).toEqual({
      status: "not-found",
      version: null,
      plan: null,
    });
    expect(asked).toEqual([]);
  });

  it("F-644: the first install signed in to a plan is the answer; asked only its two questions, in the app's own folder, with its environment named in full", async () => {
    const home = homeFor("claude-two-");
    const first = file(join(home, "a/claude"));
    const second = file(join(home, "b/claude"));
    const { asked, run } = runner(
      home,
      {
        [`${first} --version`]: ok("2.1.98 (Claude Code)"),
        [`${first} auth status --json`]: ok(OUT, 1),
        [`${second} --version`]: ok("2.1.120 (Claude Code)"),
        [`${second} auth status --json`]: ok(PLAN),
      },
      [first, second],
    );
    const before = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "a-key-the-program-must-not-get";
    try {
      expect(
        await checkClaudeCode({
          home,
          folder: FOLDER,
          run,
          runnable: runnableFile,
          places: [first, second],
        }),
      ).toEqual({ status: "plan", version: "2.1.120", plan: "pro" });
    } finally {
      if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = before;
    }
    expect(asked.map((each) => [each.program, ...each.args])).toEqual([
      [first, "--version"],
      [first, "auth", "status", "--json"],
      [second, "--version"],
      [second, "auth", "status", "--json"],
    ]);
    for (const each of asked) {
      expect(Object.keys(each.env).sort()).toEqual(["HOME", "LANG", "NO_COLOR", "PATH"]);
      // In the app's own empty folder, never the person's home or a project.
      expect(each.cwd).toBe(FOLDER);
      expect(each.env.HOME).toBe(home);
    }
  });

  it("F-644: an answer that didn't end whole is unknown; with no plan anywhere, the install that says most", async () => {
    const home = homeFor("claude-late-");
    const first = file(join(home, "a/claude"));
    const second = file(join(home, "b/claude"));
    const late: ProgramResult = { ...ok(PLAN), timedOut: true };
    const { run } = runner(
      home,
      { [`${first} auth status --json`]: late, [`${second} auth status --json`]: ok(OUT, 1) },
      [first, second],
    );
    const both = { home, folder: FOLDER, run, runnable: runnableFile };
    expect(await checkClaudeCode({ ...both, places: [first, second] })).toEqual({
      status: "signed-out",
      version: null,
      plan: null,
    });
    expect(await checkClaudeCode({ ...both, places: [first] })).toEqual({
      status: "unknown",
      version: null,
      plan: null,
    });
  });

  it("F-644: Claude Code's runner runs only its two questions, in its own folder: never a sign-in, a prompt or a look command", () => {
    const home = "/var/empty/someone";
    const check = claudeCodeRequestCheck(FOLDER, home);
    const request = (args: string[]): ProgramRequest => ({
      program: "/opt/homebrew/bin/claude",
      args,
      env: { HOME: home },
      cwd: FOLDER,
      timeoutMs: 1_000,
      maxBytes: 1_000,
    });
    expect(() => check(request(["--version"]))).not.toThrow();
    expect(() => check(request(["auth", "status", "--json"]))).not.toThrow();
    for (const args of [
      ["auth", "login"],
      ["auth", "logout"],
      ["auth", "status"],
      ["-p", "hello"],
      ["update"],
      ["gateway", "status", "--json"],
    ])
      expect(() => check(request(args))).toThrow(
        "refusing a command Claude Code's check doesn't run",
      );
    // Only in its own folder: never the home, a project or anywhere else.
    for (const cwd of [home, "/", join(FOLDER, "..")])
      expect(() => check({ ...request(["--version"]), cwd })).toThrow(
        "refusing a program outside Claude Code's check's own folder",
      );
    // Only a program Claude Code's installers put there.
    expect(() =>
      check({ ...request(["--version"]), program: "/opt/homebrew/bin/claudette" }),
    ).toThrow("refusing a command Claude Code's check doesn't run");
    expect(isClaudeCodeQuestion(["auth", "status", "--json"])).toBe(true);
  });
});

describe("where Claude Code's installers put it", () => {
  const home = "/var/empty/person";

  it("F-644: a plain file named claude, the native installer's versions, Homebrew's cask and npm's package, and nothing else", () => {
    expect(trustedClaudeCode(home, "/opt/homebrew/bin/claude")).toBe(true);
    expect(trustedClaudeCode(home, `${home}/.local/share/claude/versions/2.1.120`)).toBe(true);
    expect(trustedClaudeCode(home, "/opt/homebrew/Caskroom/claude-code/2.1.120/claude")).toBe(true);
    expect(
      trustedClaudeCode(
        home,
        `${home}/.npm-global/lib/node_modules/@anthropic-ai/claude-code/cli.js`,
      ),
    ).toBe(true);
    for (const target of [
      "/tmp/claude",
      `${home}/.local/share/claude/versions/latest`,
      `${home}/.local/share/claude/versions/2.1.120/../../evil`,
      "/opt/homebrew/Caskroom/claude-code/2.1.120/other",
      "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/evil.js",
      "/usr/bin/python3",
    ])
      expect(trustedClaudeCode(home, target), target).toBe(false);
  });

  it("F-644: Homebrew's claude-code@latest cask and npm's native binary, each by its exact shape, and none of their near misses", () => {
    for (const prefix of ["/opt/homebrew", "/usr/local"]) {
      for (const cask of ["claude-code", "claude-code@latest"])
        expect(trustedClaudeCode(home, `${prefix}/Caskroom/${cask}/2.1.337/claude`), cask).toBe(
          true,
        );
      for (const file of ["bin/claude.exe", "cli.js"])
        expect(
          trustedClaudeCode(home, `${prefix}/lib/node_modules/@anthropic-ai/claude-code/${file}`),
          file,
        ).toBe(true);
    }
    expect(
      trustedClaudeCode(
        home,
        `${home}/.npm-global/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe`,
      ),
    ).toBe(true);
    for (const target of [
      // One folder off.
      "/opt/homebrew/Caskroom/claude-code@latest/claude",
      "/opt/homebrew/Caskroom/claude-code@latest/2.1.337/bin/claude",
      "/opt/homebrew/Caskroom/claude-code@latest/2.1.337/claude/claude",
      "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/claude.exe",
      "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/bin/x/claude.exe",
      "/opt/homebrew/lib/node_modules/@anthropic-ai/bin/claude.exe",
      // Another name in the right folder, or a folder of another name.
      "/opt/homebrew/Caskroom/claude-code@latest/2.1.337/claude2",
      "/opt/homebrew/Caskroom/claude-code@beta/2.1.337/claude",
      "/opt/homebrew/Caskroom/claude-code@latest-x/2.1.337/claude",
      "/opt/homebrew/Caskroom/xclaude-code@latest/2.1.337/claude",
      "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/bin/claude",
      "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe.old",
      "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code-darwin-arm64/claude",
      "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code-x/bin/claude.exe",
      // A version that isn't a version.
      "/opt/homebrew/Caskroom/claude-code@latest/latest/claude",
      "/opt/homebrew/Caskroom/claude-code@latest/2.1/claude",
      "/opt/homebrew/Caskroom/claude-code@latest/2.1.337a/claude",
      // Outside the trusted places.
      "/opt/other/Caskroom/claude-code@latest/2.1.337/claude",
      "/opt/other/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe",
      `${home}/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe`,
      // `..` on the way.
      "/opt/homebrew/Caskroom/claude-code@latest/../claude-code@latest/2.1.337/claude",
      "/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/bin/../bin/claude.exe",
      "relative/Caskroom/claude-code@latest/2.1.337/claude",
    ])
      expect(trustedClaudeCode(home, target), target).toBe(false);
  });

  it("F-644: npm's package, its native binary today and its script before, is found through npm's link and its resolved target is what is asked", async () => {
    for (const inPackage of ["bin/claude.exe", "cli.js"]) {
      const home = homeFor("claude-npm-");
      const target = file(
        join(home, ".npm-global/lib/node_modules/@anthropic-ai/claude-code", inPackage),
        "#!/bin/sh\nexit 0\n",
      );
      mkdirSync(join(home, ".npm-global/bin"), { recursive: true });
      // npm's own link, relative, as it writes it.
      symlinkSync(
        join("../lib/node_modules/@anthropic-ai/claude-code", inPackage),
        join(home, ".npm-global/bin/claude"),
      );
      const { asked, run } = runner(home, {
        [`${target} --version`]: ok("2.1.337 (Claude Code)"),
        [`${target} auth status --json`]: ok(PLAN),
      });
      expect(await checkClaudeCode({ home, folder: FOLDER, run, runnable: runnableFile })).toEqual({
        status: "plan",
        version: "2.1.337",
        plan: "pro",
      });
      expect(asked.map((each) => each.program)).toEqual([target, target]);
    }
  });

  it("F-644: a link at npm's place that leaves npm's package is no install and is never run", async () => {
    const home = homeFor("claude-npm-off-");
    const off = file(
      join(home, ".npm-global/lib/node_modules/other/bin/claude.exe"),
      "#!/bin/sh\n",
    );
    mkdirSync(join(home, ".npm-global/bin"), { recursive: true });
    symlinkSync(off, join(home, ".npm-global/bin/claude"));
    const { asked, run } = runner(home, {});
    expect(
      (await checkClaudeCode({ home, folder: FOLDER, run, runnable: runnableFile })).status,
    ).toBe("not-found");
    expect(asked).toEqual([]);
  });

  it("F-644: a place that links to a file of another name, outside the installers' layouts, is no install and is never run", async () => {
    const home = homeFor("claude-link-");
    const inert = file(join(home, "elsewhere/inert"), "#!/bin/sh\nexit 0\n");
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    symlinkSync(inert, join(home, ".local/bin/claude"));
    const { asked, run } = runner(home, {});
    expect(await checkClaudeCode({ home, folder: FOLDER, run, runnable: runnableFile })).toEqual({
      status: "not-found",
      version: null,
      plan: null,
    });
    expect(asked).toEqual([]);
  });
});

/** A connection as the host has it. */
const connection = (change: Partial<ConnectionState> = {}) =>
  ({
    status: "connected",
    gatewayUrl: "ws://127.0.0.1:18789",
    gatewayId: "gateway-a",
    target: 1,
    hello: 1,
    ...change,
  }) as ConnectionState;

const CHANGE: ClaudeCodeChange = {
  botId: "otto",
  ref: "anthropic/claude-sonnet-5-5",
  key: "anthropic/claude-sonnet-5-5",
  before: { model: { absent: true }, models: "absent", entry: "absent", runtime: { absent: true } },
};
const PLAN_FOUND: ClaudeCodeCheck = { status: "plan", version: "2.1.120", plan: "pro" };

/** A client of the test's own: answers the move as told, and records what it was asked. */
function host(
  options: {
    applied?: "yes" | "no" | "unknown";
    connection?: ConnectionState;
    /** Local connect's proof that the gateway's socket is on this Mac. */
    proved?: boolean;
    check?: ((still: () => boolean) => Promise<ClaudeCodeCheck>) | null;
    undo?: "refused";
    /** Holds the client's config read before Undo's write, as the real one waits for it. */
    undoRead?: Promise<void>;
    /** What of a bot made on the plan didn't land. */
    missing?: Array<"task" | "identity">;
    /** Holds the client's own catalog read, before its write, as the real one waits for it. */
    catalog?: Promise<void>;
    /** Holds the client's config read after the host's last word, right before its write. */
    configRead?: Promise<void>;
  } = {},
) {
  const calls: string[] = [];
  const state = { connection: options.connection ?? connection() };
  const at = { proved: options.proved ?? true };
  const client: ClaudeCodeClient = {
    state,
    gatewayOnThisMac: () =>
      at.proved && state.connection.status === "connected" && state.connection.gatewayUrl !== null,
    // As the real client: its catalog read, the host's last word, then the guard right before
    // the write goes out; a write is recorded only once it went.
    useClaudeCode: async (botId, _stamp, { guard, ready }) => {
      await options.catalog;
      await ready?.();
      await options.configRead;
      guard?.();
      calls.push(`use ${botId}`);
      return { change: { ...CHANGE, botId }, applied: options.applied ?? "yes" };
    },
    undoClaudeCode: async (change, _stamp, { guard }) => {
      guard?.();
      await options.undoRead;
      guard?.();
      calls.push(`undo ${change.botId}`);
      if (options.undo === "refused") throw new Error("The gateway refused the change.");
      return { kept: [], restored: true, throughProgram: false };
    },
    createClaudeCodeBot: async ({ name }, _stamp, { guard, ready }) => {
      await options.catalog;
      await ready?.();
      await options.configRead;
      guard?.();
      calls.push(`make ${name}`);
      return { botId: name.toLowerCase(), missing: options.missing ?? [] };
    },
  };
  let next = 0;
  const moves = new ClaudeCodeMoves(() => `move-${++next}`);
  return {
    calls,
    state,
    at,
    moves,
    parts: {
      check: options.check === undefined ? async () => PLAN_FOUND : options.check,
      client,
      moves,
    },
  };
}

const STAMP = { gatewayId: "gateway-a", target: 1 };
const check = { type: "checkClaudeCode" as const };
/** What a card checked on this Mac showed, on the first connection. */
const LOCAL = { mode: "local", hello: 1 } as const;
const use = (botId = "otto", shown: ClaudeCodeShown = LOCAL) => ({
  type: "useClaudeCode" as const,
  botId,
  stamp: STAMP,
  shown,
});
const undo = (id: string, stamp = STAMP, shown: ClaudeCodeShown = LOCAL) => ({
  type: "undoClaudeCode" as const,
  id,
  stamp,
  shown,
});
const standing = (stamp = STAMP) => ({ type: "claudeCodeMoves" as const, stamp });
const make = (name = "Juniper", shown: ClaudeCodeShown = LOCAL) => ({
  type: "createClaudeCodeBot" as const,
  name,
  avatar: null,
  stamp: STAMP,
  shown,
});
const page = () => true;
const UNAVAILABLE = { status: "unavailable", version: null, plan: null };
/** What a card that can't check showed, on the first connection. */
const ELSEWHERE_SHOWN = { mode: "elsewhere", hello: 1 } as const;
const ELSEWHERE_CHECK = { status: "elsewhere", version: null, plan: null, shown: ELSEWHERE_SHOWN };

describe("the commands on the desktop host", () => {
  it("F-644, F-681: the check is a look only for a gateway proved on this Mac where the host can look; elsewhere it says it can't check; for another page or no connection, unavailable", async () => {
    expect(isClaudeCodeCommand(check)).toBe(true);
    expect(isClaudeCodeCommand(use())).toBe(true);
    expect(isClaudeCodeCommand(standing())).toBe(true);
    expect(await answerClaudeCodeCommand(check, host().parts, page)).toEqual({
      ...PLAN_FOUND,
      shown: LOCAL,
    });
    for (const made of [
      host({ check: null }),
      // A gateway reached through a forwarded port on this Mac's loopback: no proof, no look.
      host({ proved: false }),
    ]) {
      let looked = 0;
      const parts = { ...made.parts, check: made.parts.check && (() => (looked++, PLAN_FOUND)) };
      expect(await answerClaudeCodeCommand(check, parts as typeof made.parts, page)).toEqual(
        ELSEWHERE_CHECK,
      );
      expect(looked).toBe(0);
    }
    expect(
      await answerClaudeCodeCommand(
        check,
        host({ connection: connection({ status: "disconnected" }) }).parts,
        page,
      ),
    ).toEqual(UNAVAILABLE);
    expect(await answerClaudeCodeCommand(check, host().parts, () => false)).toEqual(UNAVAILABLE);
    expect(await answerClaudeCodeCommand(check, host({ check: null }).parts, () => false)).toEqual(
      UNAVAILABLE,
    );
    // A check that throws is a value too.
    const throwing = host({ check: () => Promise.reject(new Error("boom")) });
    expect(await answerClaudeCodeCommand(check, throwing.parts, page)).toEqual({
      status: "unknown",
      version: null,
      plan: null,
      shown: LOCAL,
    });
  });

  it("F-644: a press shown checked here, on a forwarded gateway, a disconnected one, a host that can't look or another page, makes no move, and its Undo is refused; what stands is said only while connected for the app's page", async () => {
    const made = host();
    await answerClaudeCodeCommand(use(), made.parts, page);
    for (const change of ["forwarded", "disconnected", "no look", "page"] as const) {
      const at = host(change === "no look" ? { check: null } : {});
      // A move this host made stands, so only the context can refuse Undo and the list.
      at.moves.add({
        change: CHANGE,
        gatewayId: "gateway-a",
        local: true,
        move: made.moves.standing("gateway-a")[0]!,
      });
      if (change === "forwarded") at.at.proved = false;
      if (change === "disconnected") at.state.connection = connection({ status: "disconnected" });
      const caller = change === "page" ? () => false : page;
      await expect(answerClaudeCodeCommand(use(), at.parts, caller)).rejects.toThrow(ELSEWHERE);
      await expect(answerClaudeCodeCommand(undo("move-1"), at.parts, caller)).rejects.toThrow(
        ELSEWHERE,
      );
      // Still connected to that gateway for the app's page: the move stands, and is said to.
      expect(await answerClaudeCodeCommand(standing(), at.parts, caller)).toEqual(
        change === "forwarded" || change === "no look" ? made.moves.standing("gateway-a") : [],
      );
      expect(at.calls).toEqual([]);
    }
  });

  it("F-644: the move is made only while the host's own check, right before it, finds a plan", async () => {
    for (const status of ["other", "signed-out", "not-found", "unknown"] as const) {
      const at = host({ check: async () => ({ status, version: null, plan: null }) });
      await expect(answerClaudeCodeCommand(use(), at.parts, page)).rejects.toThrow(NO_PLAN_NOW);
      expect(at.calls).toEqual([]);
    }
    const failing = host({ check: () => Promise.reject(new Error("boom")) });
    await expect(answerClaudeCodeCommand(use(), failing.parts, page)).rejects.toThrow(NO_PLAN_NOW);
    expect(failing.calls).toEqual([]);
  });

  it("F-644: the move says what the gateway did and the plan found; it is kept whether applied or not", async () => {
    for (const applied of ["yes", "no", "unknown"] as const) {
      const at = host({ applied });
      const move = { id: "move-1", botId: "otto", applied, plan: "pro", onThisMac: true };
      expect(await answerClaudeCodeCommand(use(), at.parts, page)).toEqual(move);
      expect(at.calls).toEqual(["use otto"]);
      expect(await answerClaudeCodeCommand(standing(), at.parts, page)).toEqual([move]);
    }
  });

  it("F-644: a plan found is never said for a connection, a proof or a page that changed while the host looked", async () => {
    const changes: Array<Partial<ConnectionState> | "page" | "proof"> = [
      { status: "disconnected" },
      { gatewayId: "gateway-b" },
      { target: 2 },
      { gatewayUrl: "ws://127.0.0.1:18790" },
      "page",
      "proof",
    ];
    for (const change of changes)
      for (const ends of ["answers", "throws"] as const) {
        const held = deferred<void>();
        let shown = true;
        const at = host({
          check: async () => {
            await held.promise;
            if (ends === "throws") throw new Error("boom");
            return PLAN_FOUND;
          },
        });
        const answer = answerClaudeCodeCommand(check, at.parts, () => shown);
        // The probe is held while the connection, its proof or the page changes.
        if (change === "page") shown = false;
        else if (change === "proof") at.at.proved = false;
        else at.state.connection = { ...at.state.connection, ...change };
        held.resolve();
        expect(await answer).toEqual(UNAVAILABLE);
      }
  });

  it("F-644: nothing is written for a context that changed during the check before the move", async () => {
    for (const change of ["page", "proof", "target"] as const) {
      const held = deferred<void>();
      let shown = true;
      const at = host({
        check: async () => {
          await held.promise;
          return PLAN_FOUND;
        },
      });
      const moved = answerClaudeCodeCommand(use(), at.parts, () => shown);
      if (change === "page") shown = false;
      else if (change === "proof") at.at.proved = false;
      else at.state.connection = { ...at.state.connection, target: 2 };
      held.resolve();
      await expect(moved).rejects.toThrow(ELSEWHERE);
      expect(at.calls).toEqual([]);
    }
  });

  it("F-644: nothing is written for a page or a proof gone while the client read its catalog, for the move and for a bot made on the plan", async () => {
    for (const command of [use(), make()])
      for (const change of ["page", "proof"] as const) {
        const catalog = deferred<void>();
        let shown = true;
        let checks = 0;
        const at = host({
          catalog: catalog.promise,
          check: async () => {
            checks++;
            return PLAN_FOUND;
          },
        });
        const asked = answerClaudeCodeCommand(command, at.parts, () => shown);
        // The catalog answer held while the page goes or the proof drops, then released.
        if (change === "page") shown = false;
        else at.at.proved = false;
        catalog.resolve();
        await expect(asked).rejects.toThrow(ELSEWHERE);
        expect(at.calls).toEqual([]);
        // No probe either: the context is checked before it starts.
        expect(checks).toBe(0);
      }
  });

  it("F-644: the guard the client asks right before its write stops it for a context gone after the plan was found", async () => {
    for (const command of [use(), make()]) {
      const configRead = deferred<void>();
      const at = host({ configRead: configRead.promise });
      const asked = answerClaudeCodeCommand(command, at.parts, page);
      // The plan found, then the proof drops while the client reads the config it writes from.
      await new Promise((done) => setTimeout(done, 10));
      at.at.proved = false;
      configRead.resolve();
      await expect(asked).rejects.toThrow(ELSEWHERE);
      expect(at.calls).toEqual([]);
    }
  });

  it("F-644: the plan is found after the client's own reads, right before its first write", async () => {
    const catalog = deferred<void>();
    let signedIn = true;
    const at = host({
      catalog: catalog.promise,
      check: async () =>
        signedIn ? PLAN_FOUND : { status: "signed-out", version: null, plan: null },
    });
    const moved = answerClaudeCodeCommand(use(), at.parts, page);
    signedIn = false;
    catalog.resolve();
    await expect(moved).rejects.toThrow(NO_PLAN_NOW);
    expect(at.calls).toEqual([]);
  });

  it("F-644: a page left while its move is out finds the move standing when it comes back, with its Undo", async () => {
    const held = deferred<void>();
    const at = host();
    const useClaudeCode = at.parts.client.useClaudeCode;
    at.parts.client.useClaudeCode = async (botId, stamp, hooks) => {
      await held.promise;
      return useClaudeCode(botId, stamp, hooks);
    };
    void answerClaudeCodeCommand(use(), at.parts, page);
    // The page that asked is gone; the one opened next asks what stands, which waits for the move.
    const asked = answerClaudeCodeCommand(standing(), at.parts, page);
    held.resolve();
    expect(await asked).toEqual([
      { id: "move-1", botId: "otto", applied: "yes", plan: "pro", onThisMac: true },
    ]);
    expect(await answerClaudeCodeCommand(undo("move-1"), at.parts, page)).toEqual({
      kept: [],
      restored: true,
      throughProgram: false,
    });
    expect(await answerClaudeCodeCommand(standing(), at.parts, page)).toEqual([]);
  });

  it("F-644: a move written as the context changed is kept for Undo, though its page is told it can't be said", async () => {
    let shown = true;
    const at = host();
    const useClaudeCode = at.parts.client.useClaudeCode;
    at.parts.client.useClaudeCode = async (botId, stamp, hooks) => {
      const done = await useClaudeCode(botId, stamp, hooks);
      shown = false;
      return done;
    };
    await expect(answerClaudeCodeCommand(use(), at.parts, () => shown)).rejects.toThrow(ELSEWHERE);
    expect(at.moves.get("move-1")?.change.botId).toBe("otto");
  });

  it("F-644: Undo after a sign-out still puts the bot back: it never asks for the plan", async () => {
    let signedIn = true;
    const at = host({
      check: async () =>
        signedIn ? PLAN_FOUND : { status: "signed-out", version: null, plan: null },
    });
    await answerClaudeCodeCommand(use(), at.parts, page);
    signedIn = false;
    expect(await answerClaudeCodeCommand(undo("move-1"), at.parts, page)).toMatchObject({
      restored: true,
    });
    expect(at.calls).toEqual(["use otto", "undo otto"]);
  });

  it("F-644: a refused Undo keeps the move, and its Undo", async () => {
    const at = host({ undo: "refused" });
    await answerClaudeCodeCommand(use(), at.parts, page);
    await expect(answerClaudeCodeCommand(undo("move-1"), at.parts, page)).rejects.toThrow(
      "The gateway refused the change.",
    );
    expect(await answerClaudeCodeCommand(standing(), at.parts, page)).toMatchObject([
      { id: "move-1", botId: "otto" },
    ]);
  });

  it("F-644: Undo puts back only a move this host made, on the gateway it made it on", async () => {
    const at = host();
    await answerClaudeCodeCommand(use("otto"), at.parts, page);
    await answerClaudeCodeCommand(use("pip"), at.parts, page);
    // No id of its own: nothing of it to put back.
    await expect(answerClaudeCodeCommand(undo("move-9"), at.parts, page)).rejects.toThrow(
      "This change wasn't made here",
    );
    // Another gateway's stamp, even with the move's own id: not the gateway connected now.
    await expect(
      answerClaudeCodeCommand(
        undo("move-1", { gatewayId: "gateway-b", target: 1 }),
        at.parts,
        page,
      ),
    ).rejects.toThrow(ELSEWHERE);
    expect(
      await answerClaudeCodeCommand(
        standing({ gatewayId: "gateway-b", target: 1 }),
        at.parts,
        page,
      ),
    ).toEqual([]);
    // Each id puts back its own bot, and is let go once restored.
    await answerClaudeCodeCommand(undo("move-2"), at.parts, page);
    expect(at.calls.filter((call) => call.startsWith("undo"))).toEqual(["undo pip"]);
    expect(at.moves.get("move-2")).toBeUndefined();
    expect(at.moves.get("move-1")?.change.botId).toBe("otto");
  });

  it("F-644: a bot is made on the plan only while this host's own check finds the plan, then moved as any bot", async () => {
    expect(isClaudeCodeCommand(make())).toBe(true);
    for (const status of ["signed-out", "not-found", "other"] as const) {
      const none = host({ check: async () => ({ status, version: null, plan: null }) });
      await expect(answerClaudeCodeCommand(make(), none.parts, page)).rejects.toThrow(
        NO_PLAN_NOW_MADE,
      );
      expect(none.calls).toEqual([]);
    }
    // Off this Mac, or for another page: nothing is made.
    for (const at of [host({ proved: false }), host({ check: null })]) {
      await expect(answerClaudeCodeCommand(make(), at.parts, page)).rejects.toThrow(ELSEWHERE);
      expect(at.calls).toEqual([]);
    }
    const at = host();
    expect(await answerClaudeCodeCommand(make(), at.parts, page)).toEqual({
      botId: "juniper",
      missing: [],
      move: { id: "move-1", botId: "juniper", applied: "yes", plan: "pro", onThisMac: true },
      notMoved: null,
    });
    // Made, then moved: nothing is asked of the bot.
    expect(at.calls).toEqual(["make Juniper", "use juniper"]);
    expect(await answerClaudeCodeCommand(standing(), at.parts, page)).toMatchObject([
      { id: "move-1", botId: "juniper" },
    ]);
  });

  it("F-644: a bot made on the plan that isn't whole is left to New bot's Finish, never moved", async () => {
    const at = host({ missing: ["identity"] });
    expect(await answerClaudeCodeCommand(make(), at.parts, page)).toEqual({
      botId: "juniper",
      missing: ["identity"],
      move: null,
      notMoved: null,
    });
    expect(at.calls).toEqual(["make Juniper"]);
  });

  it("F-644: a bot made whole is moved only once the plan is found again and the context still holds, else it says why", async () => {
    // The plan gone between the making and the move.
    let checks = 0;
    const gone = host({
      check: async () =>
        ++checks === 1 ? PLAN_FOUND : { status: "signed-out", version: null, plan: null },
    });
    expect(await answerClaudeCodeCommand(make(), gone.parts, page)).toEqual({
      botId: "juniper",
      missing: [],
      move: null,
      notMoved: NO_PLAN_NOW,
    });
    expect(gone.calls).toEqual(["make Juniper"]);
    // The page gone while the bot was made.
    let shown = true;
    const left = host();
    const createClaudeCodeBot = left.parts.client.createClaudeCodeBot;
    left.parts.client.createClaudeCodeBot = async (input, stamp, hooks) => {
      const made = await createClaudeCodeBot(input, stamp, hooks);
      shown = false;
      return made;
    };
    expect(await answerClaudeCodeCommand(make(), left.parts, () => shown)).toEqual({
      botId: "juniper",
      missing: [],
      move: null,
      notMoved: ELSEWHERE,
    });
    expect(left.calls).toEqual(["make Juniper"]);
  });

  it("F-644: at most a few moves are kept, the latest for each bot standing", () => {
    const moves = new ClaudeCodeMoves();
    const move = { botId: "otto", applied: "yes" as const, plan: null, onThisMac: true };
    const ids = Array.from(
      { length: MAX_CLAUDE_CODE_MOVES + 2 },
      () => moves.add({ change: CHANGE, gatewayId: "gateway-a", local: true, move }).id,
    );
    expect(moves.get(ids[0]!)).toBeUndefined();
    expect(moves.get(ids.at(-1)!)).toBeDefined();
    expect(moves.standing("gateway-a").map((each) => each.id)).toEqual([ids.at(-1)]);
  });
});

describe("F-681: the plan on a gateway the host can't prove is on this Mac", () => {
  /** A host that can't check here: the check, if asked, is counted. */
  const elsewhereHost = (options: Parameters<typeof host>[0] = {}) => {
    const made = host({ proved: false, ...options });
    let looks = 0;
    const counted = made.parts.check;
    if (counted) made.parts.check = (still) => (looks++, counted(still));
    return Object.assign(made, { looks: () => looks });
  };
  const useElsewhere = (botId = "otto") => use(botId, ELSEWHERE_SHOWN);

  it("F-681: the host tells three cases apart: checked here, can't check here, and no answer for another page or no connection", async () => {
    expect((await answerClaudeCodeCommand(check, host().parts, page)) as ClaudeCodeCheck).toEqual({
      ...PLAN_FOUND,
      shown: LOCAL,
    });
    const at = elsewhereHost();
    expect(await answerClaudeCodeCommand(check, at.parts, page)).toEqual(ELSEWHERE_CHECK);
    expect(await answerClaudeCodeCommand(check, host({ check: null }).parts, page)).toEqual(
      ELSEWHERE_CHECK,
    );
    expect(await answerClaudeCodeCommand(check, at.parts, () => false)).toEqual(UNAVAILABLE);
    at.state.connection = connection({ status: "disconnected" });
    expect(await answerClaudeCodeCommand(check, at.parts, page)).toEqual(UNAVAILABLE);
    expect(at.looks()).toBe(0);
  });

  it("F-681: one press makes one write, with no check before it, and says no plan; Undo puts it back as merged", async () => {
    for (const parts of ["proved false", "no look"] as const) {
      const at =
        parts === "no look" ? elsewhereHost({ check: null, proved: true }) : elsewhereHost();
      const move = await answerClaudeCodeCommand(useElsewhere(), at.parts, page);
      expect(move).toEqual({
        id: "move-1",
        botId: "otto",
        applied: "yes",
        plan: null,
        onThisMac: false,
      });
      expect(at.calls).toEqual(["use otto"]);
      expect(at.looks()).toBe(0);
      expect(await answerClaudeCodeCommand(standing(), at.parts, page)).toEqual([move]);
      expect(
        await answerClaudeCodeCommand(undo("move-1", STAMP, ELSEWHERE_SHOWN), at.parts, page),
      ).toEqual({
        kept: [],
        restored: true,
        throughProgram: false,
      });
      expect(at.calls).toEqual(["use otto", "undo otto"]);
      expect(await answerClaudeCodeCommand(standing(), at.parts, page)).toEqual([]);
      expect(at.looks()).toBe(0);
    }
  });

  it("F-681: a bot made on the plan elsewhere is made and moved with no check", async () => {
    const at = elsewhereHost();
    const made = (await answerClaudeCodeCommand(
      make("Juniper", ELSEWHERE_SHOWN),
      at.parts,
      page,
    )) as ClaudeCodeMade;
    expect(made.move).toEqual({
      id: "move-1",
      botId: "juniper",
      applied: "yes",
      plan: null,
      onThisMac: false,
    });
    expect(at.calls).toEqual(["make Juniper", "use juniper"]);
    expect(at.looks()).toBe(0);
  });

  it("F-681: a press is written only in the mode its card showed: shown checked, the proof gone, or shown unchecked, the proof come, and nothing is sent", async () => {
    const proofGone = host();
    proofGone.at.proved = false;
    await expect(answerClaudeCodeCommand(use(), proofGone.parts, page)).rejects.toThrow(ELSEWHERE);
    const proofCame = elsewhereHost();
    proofCame.at.proved = true;
    await expect(answerClaudeCodeCommand(useElsewhere(), proofCame.parts, page)).rejects.toThrow(
      CONNECTION_CHANGED,
    );
    expect([...proofGone.calls, ...proofCame.calls]).toEqual([]);
    expect(proofCame.looks()).toBe(0);
  });

  it("F-681: across a wait before the write, the proof coming or going, or a reconnect to the same gateway, sends nothing; a fresh press does", async () => {
    for (const change of ["proof came", "proof went", "reconnect"] as const) {
      let release!: () => void;
      const catalog = new Promise<void>((done) => (release = done));
      const local = change === "proof went";
      const at = local ? host({ catalog }) : elsewhereHost({ catalog });
      const asked = answerClaudeCodeCommand(local ? use() : useElsewhere(), at.parts, page);
      if (change === "proof came") at.at.proved = true;
      if (change === "proof went") at.at.proved = false;
      if (change === "reconnect") at.state.connection = connection({ hello: 2 });
      release();
      await expect(asked, change).rejects.toThrow(local ? ELSEWHERE : CONNECTION_CHANGED);
      expect(at.calls, change).toEqual([]);
      expect(await answerClaudeCodeCommand(standing(), at.parts, page), change).toEqual([]);
    }
    // A fresh press, shown on the connection there now, is written.
    const at = elsewhereHost();
    at.state.connection = connection({ hello: 2 });
    await expect(answerClaudeCodeCommand(useElsewhere(), at.parts, page)).rejects.toThrow(
      CONNECTION_CHANGED,
    );
    await answerClaudeCodeCommand(use("otto", { mode: "elsewhere", hello: 2 }), at.parts, page);
    expect(at.calls).toEqual(["use otto"]);
  });

  it("F-681: a write that went keeps its result and its Undo, whatever changes after it; that Undo is put back from a card shown on the connection there now", async () => {
    const at = elsewhereHost();
    const write = at.parts.client.useClaudeCode;
    at.parts.client.useClaudeCode = async (...args) => {
      const done = await write(...args);
      // The connection goes right after the gateway took the write.
      at.state.connection = connection({ hello: 2 });
      return done;
    };
    await expect(answerClaudeCodeCommand(useElsewhere(), at.parts, page)).rejects.toThrow(
      CONNECTION_CHANGED,
    );
    expect(at.calls).toEqual(["use otto"]);
    // Kept: listed, whatever changed after the write.
    const standingNow = await answerClaudeCodeCommand(standing(), at.parts, page);
    expect(standingNow).toEqual([
      { id: "move-1", botId: "otto", applied: "yes", plan: null, onThisMac: false },
    ]);
    // Its Undo from the card of the press's connection is refused; from one shown now, put back.
    await expect(
      answerClaudeCodeCommand(undo("move-1", STAMP, ELSEWHERE_SHOWN), at.parts, page),
    ).rejects.toThrow(CONNECTION_CHANGED);
    expect(at.calls).toEqual(["use otto"]);
    await answerClaudeCodeCommand(
      undo("move-1", STAMP, { mode: "elsewhere", hello: 2 }),
      at.parts,
      page,
    );
    expect(at.calls).toEqual(["use otto", "undo otto"]);
  });

  it("F-681: Undo is written only on the mode and the connection its result card showed: a reconnect to the same gateway, or the proof come or gone, at entry or across its wait, sends nothing", async () => {
    for (const when of ["entry", "wait"] as const)
      for (const change of ["reconnect", "proof came", "proof went"] as const) {
        const local = change === "proof went";
        let release!: () => void;
        const undoRead = new Promise<void>((done) => (release = done));
        const at = local ? host({ undoRead }) : elsewhereHost({ undoRead });
        const shown = local ? LOCAL : ELSEWHERE_SHOWN;
        await answerClaudeCodeCommand(local ? use() : useElsewhere(), at.parts, page);
        const alter = () => {
          if (change === "reconnect") at.state.connection = connection({ hello: 2 });
          if (change === "proof came") at.at.proved = true;
          if (change === "proof went") at.at.proved = false;
        };
        if (when === "entry") alter();
        const asked = answerClaudeCodeCommand(undo("move-1", STAMP, shown), at.parts, page);
        if (when === "wait") alter();
        release();
        await expect(asked, `${change} at ${when}`).rejects.toThrow(
          local ? ELSEWHERE : CONNECTION_CHANGED,
        );
        expect(at.calls, `${change} at ${when}`).toEqual(["use otto"]);
        // Still standing: a fresh card can put it back.
        expect(await answerClaudeCodeCommand(standing(), at.parts, page)).toHaveLength(1);
      }
  });

  it("F-681: a look queued behind another starts nothing once the proof is gone when its turn comes", async () => {
    const looks = new ClaudeCodeLooks();
    let release!: () => void;
    const first = new Promise<void>((done) => (release = done));
    let probes = 0;
    const find = async () => (probes++, PLAN_FOUND);
    // A look under way holds the queue.
    const holding = looks.run(() => first.then(find));
    const at = host({ check: (still) => looks.run(find, still) });
    const asked = answerClaudeCodeCommand(check, at.parts, page);
    // The proof goes while the page's look waits for its turn.
    at.at.proved = false;
    release();
    await holding;
    expect(await asked).toEqual(UNAVAILABLE);
    // Only the look that held the queue probed.
    expect(probes).toBe(1);
  });
});

/** The stand-in: answers `--version`, `auth status --json` as `mode` says, and a prompt; logs each. */
const STAND_IN = `#!/bin/sh
here=$(dirname "$0")
echo "$*" >> "$here/asked.log"
case "$*" in
  "--version") echo "2.1.120 (Claude Code)" ;;
  "auth status --json")
    case "$(cat "$here/mode")" in
      plan) echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","email":"someone@example.com"}' ;;
      other) echo '{"loggedIn":true,"authMethod":"api_key"}' ;;
      out) echo '{"loggedIn":false}'; exit 1 ;;
      *) echo 'not json' ;;
    esac ;;
  "-p"*) echo '{"type":"result","subtype":"success","result":"Yes."}' ;;
  *) exit 2 ;;
esac
`;

/** Starts only a program inside `home`, after the runner's own check. */
const runInside = (home: string) => {
  const check = claudeCodeRequestCheck(FOLDER, home);
  return (request: ProgramRequest) =>
    new Promise<ProgramResult>((resolve) => {
      check(request);
      if (!request.program.startsWith(home)) throw new Error("not the stand-in");
      execFile(
        request.program,
        [...request.args],
        {
          env: request.env,
          cwd: request.cwd,
          timeout: request.timeoutMs,
          maxBuffer: request.maxBytes,
        },
        (error, stdout) =>
          resolve({
            exitCode: error ? (typeof error.code === "number" ? error.code : null) : 0,
            stdout: String(stdout),
            timedOut: false,
            tooLarge: false,
            failed: false,
          }),
      );
    });
};

describe("Claude Code's questions at quit", () => {
  it("F-644: stopped while the version question runs, the sign-in question never starts, and the stop waits for what runs", async () => {
    const home = homeFor("claude-quit-");
    const program = file(join(home, "a/claude"));
    const asked: string[] = [];
    const version = deferred<ProgramResult>();
    const ended = deferred<void>();
    let running = 0;
    // A runner of the test's own: it starts nothing, and holds the version question until stopped.
    const fake = {
      run: async (request: ProgramRequest) => {
        asked.push(request.args.join(" "));
        running++;
        const result = request.args[0] === "--version" ? await version.promise : ok(PLAN);
        running--;
        return result;
      },
      stopAllAndWait: async () => {
        version.resolve({ ...ok(""), exitCode: null, failed: true });
        await ended.promise;
      },
      running: () => (running > 0 ? [1] : []),
      groupsLeft: () => 0,
    };
    const questions = new ClaudeCodeQuestions(fake);
    const checked = checkClaudeCode({
      home,
      folder: FOLDER,
      run: questions.run,
      runnable: runnableFile,
      places: [program],
    }).catch((error: Error) => error.message);
    await expect.poll(() => asked).toEqual(["--version"]);
    expect(questions.left()).toBe(1);
    let stopped = false;
    const stopping = questions.stopAndWait().then(() => (stopped = true));
    // The held question ends, and the check would go on: its next question isn't started.
    expect(await checked).toBe(QUESTIONS_STOPPED);
    expect(asked).toEqual(["--version"]);
    // The stop waits for the runner's own wait, which covers its groups.
    await Promise.resolve();
    expect(stopped).toBe(false);
    ended.resolve();
    await stopping;
    expect(stopped).toBe(true);
    await expect(
      questions.run({
        program,
        args: ["--version"],
        env: {},
        cwd: FOLDER,
        timeoutMs: 1_000,
        maxBytes: 1_024,
      }),
    ).rejects.toThrow(QUESTIONS_STOPPED);
    expect(asked).toEqual(["--version"]);
  });
});

describe("what Claude Code's runner starts", () => {
  it("F-644: a check starts the two questions of the validated program and nothing else: no ps after either", async () => {
    const home = homeFor("claude-spawn-");
    const program = file(join(home, ".local/bin/claude"));
    const spawned: string[] = [];
    // A spawn of the test's own: it starts nothing, and answers as the program does at once.
    const spy = ((command: string, args: readonly string[]) => {
      spawned.push([command, ...args].join(" "));
      const child = Object.assign(new EventEmitter(), {
        // A pid only for the runner's bookkeeping: nothing here is ever signalled.
        pid: 2_000_000_000,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null,
        kill: () => true,
      });
      // The program ends once its whole answer has been read.
      child.stdout.once("end", () =>
        setImmediate(() => {
          child.emit("exit", 0);
          child.emit("close", 0);
        }),
      );
      setImmediate(() => {
        child.stderr.end();
        child.stdout.end(args[0] === "--version" ? "2.1.120 (Claude Code)\n" : PLAN);
      });
      return child as unknown as ChildProcess;
    }) as unknown as typeof spawn;
    lookedUp.length = 0;
    const questions = claudeCodeQuestions(FOLDER, home, spy);
    const found = await checkClaudeCode({
      home,
      folder: FOLDER,
      run: questions.run,
      runnable: runnableFile,
      places: [program],
    });
    expect(found).toEqual({ status: "plan", version: "2.1.120", plan: "pro" });
    expect(spawned).toEqual([`${program} --version`, `${program} auth status --json`]);
    expect(lookedUp).toEqual([]);
    expect(questions.left()).toBe(0);
  });

  it("F-644: an npm install under another prefix is asked with Homebrew's folders, where its node is", () => {
    const place = "/h/someone/.npm-global/bin/claude";
    const target = "/h/someone/.npm-global/lib/node_modules/@anthropic-ai/claude-code/cli.js";
    expect(pathFor(place, target).split(":")).toEqual([
      "/h/someone/.npm-global/bin",
      "/h/someone/.npm-global/lib/node_modules/@anthropic-ai/claude-code",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin",
    ]);
  });
});

describe("an inert stand-in Claude Code", () => {
  it("F-644: its answers read as the plan, another sign-in, signed out or unknown, and it is asked only its two questions", async () => {
    const home = homeFor("claude-home-");
    const bin = join(home, ".local/bin");
    file(join(bin, "claude"), STAND_IN);
    const run = runInside(home);
    const as = async (mode: string) => {
      writeFileSync(join(bin, "mode"), mode);
      return checkClaudeCode({ home, folder: FOLDER, run, runnable: runnableFile });
    };
    expect(await as("plan")).toEqual({ status: "plan", version: "2.1.120", plan: "max" });
    expect(await as("other")).toEqual({ status: "other", version: "2.1.120", plan: null });
    expect(await as("out")).toEqual({ status: "signed-out", version: "2.1.120", plan: null });
    expect(await as("garbage")).toEqual({ status: "unknown", version: "2.1.120", plan: null });
    const asked = readFileSync(join(bin, "asked.log"), "utf8").trim().split("\n");
    expect(new Set(asked)).toEqual(new Set(["--version", "auth status --json"]));
    // A file that isn't there, or can't be run, is no install.
    expect(await runnableFile(join(home, "nothing"))).toBe(false);
    expect(await runnableFile(file(join(home, "plain"), "", 0o644))).toBe(false);
  });

  it("F-644: an install that starts with env node finds the node beside it, through the native installer's link, which is resolved and its target run", async () => {
    const home = homeFor("claude-node-");
    const versions = join(home, ".local/share/claude/versions");
    const real = file(
      join(versions, "2.1.120"),
      STAND_IN.replace("#!/bin/sh", "#!/usr/bin/env standinnode"),
    );
    file(join(versions, "standinnode"), '#!/bin/sh\nexec /bin/sh "$@"\n');
    // The target is what runs: it reads how to answer, and logs, beside itself.
    writeFileSync(join(versions, "mode"), "plan");
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    const place = join(home, ".local/bin/claude");
    symlinkSync(real, place);
    expect(pathFor(place, real)).toBe(
      `${join(home, ".local/bin")}:${versions}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    );
    const asked: string[] = [];
    const inside = runInside(home);
    const run = async (request: ProgramRequest) => {
      asked.push(request.program);
      return inside(request);
    };
    expect(await checkClaudeCode({ home, folder: FOLDER, run, runnable: runnableFile })).toEqual({
      status: "plan",
      version: "2.1.120",
      plan: "max",
    });
    expect(new Set(asked)).toEqual(new Set([real]));
  });
});
