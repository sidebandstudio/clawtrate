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
  MAX_CLAUDE_CODE_MOVES,
  REPLY_CHECK_LABEL,
  REPLY_CHECK_LABEL_TRIES,
  REPLY_CHECK_TEXT,
  type ClaudeCodeChange,
  type ConnectionState,
} from "@clawtrate/core";
import { execFile } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  answerClaudeCodeCommand,
  ClaudeCodeMoves,
  connectedHere,
  ELSEWHERE,
  isClaudeCodeCommand,
  NO_PLAN_NOW,
  onThisMac,
  type ClaudeCodeClient,
} from "../src/main/claude-code-commands.ts";
import {
  checkClaudeCode,
  claudeCodeRequestCheck,
  isClaudeCodeQuestion,
  pathFor,
  runnableFile,
  trustedClaudeCode,
} from "../src/setup/claude-code.ts";
import type { ProgramRequest, ProgramResult } from "../src/setup/programs.ts";

/** A temporary home as its folder resolves (the system's temporary folder is reached by a link). */
const homeFor = (prefix: string) => realpathSync(tempDir(prefix));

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
    ...change,
  }) as ConnectionState;

const CHANGE: ClaudeCodeChange = {
  botId: "otto",
  ref: "anthropic/claude-sonnet-5-5",
  key: "anthropic/claude-sonnet-5-5",
  before: { model: { absent: true }, models: "absent", entry: "absent", runtime: { absent: true } },
};

/** A client of the test's own: answers the move as told, and records what it was asked. */
function host(
  options: {
    applied?: "yes" | "no" | "unknown";
    ask?: "ok" | "refused";
    /** How many of the bot's task names are taken already, from the first. */
    taken?: number;
    connection?: ConnectionState;
    check?: boolean;
    /** What the host's own check finds now. */
    found?: "plan" | "signed-out" | "not-found";
    /** What of a bot made on the plan didn't land. */
    missing?: Array<"task" | "identity">;
  } = {},
) {
  const calls: string[] = [];
  const labels: string[] = [];
  const state = { connection: options.connection ?? connection() };
  const client: ClaudeCodeClient = {
    state,
    useClaudeCode: async (botId) => {
      calls.push(`use ${botId}`);
      return { change: { ...CHANGE, botId }, applied: options.applied ?? "yes" };
    },
    undoClaudeCode: async (change) => {
      calls.push(`undo ${change.botId}`);
      return { kept: [], restored: true };
    },
    createTaskAsked: async (botId, text, { label }) => {
      calls.push(`ask ${botId} ${text === REPLY_CHECK_TEXT} ${label === REPLY_CHECK_LABEL}`);
      labels.push(label);
      if (labels.length <= (options.taken ?? 0)) throw new Error(`label already in use: ${label}`);
      if (options.ask === "refused") throw new Error("The gateway refused the new task.");
      return { key: `agent:${botId}:plan-check`, runId: `ask-${labels.length}` };
    },
    createClaudeCodeBot: async ({ name }) => {
      calls.push(`make ${name}`);
      return { botId: name.toLowerCase(), missing: options.missing ?? [] };
    },
  };
  let next = 0;
  const moves = new ClaudeCodeMoves(() => `move-${++next}`);
  return {
    calls,
    labels,
    state,
    moves,
    parts: {
      check:
        options.check === false
          ? null
          : async () => ({
              status: options.found ?? ("plan" as const),
              version: "2.1.120",
              plan: (options.found ?? "plan") === "plan" ? "pro" : null,
            }),
      client,
      moves,
    },
  };
}

const STAMP = { gatewayId: "gateway-a", target: 1 };
const use = (botId = "otto") => ({ type: "useClaudeCode" as const, botId, stamp: STAMP });
const undo = (id: string, stamp = STAMP) => ({ type: "undoClaudeCode" as const, id, stamp });
const make = (name = "Juniper") => ({
  type: "createClaudeCodeBot" as const,
  name,
  avatar: null,
  stamp: STAMP,
});
const page = () => true;

describe("the commands on the desktop host", () => {
  it("F-644: the check is answered only for a gateway on this Mac, connected now, for the app's own page, where the host can look", async () => {
    expect(isClaudeCodeCommand({ type: "checkClaudeCode" })).toBe(true);
    expect(isClaudeCodeCommand(use())).toBe(true);
    expect(onThisMac("ws://127.0.0.1:18789")).toBe(true);
    expect(onThisMac("ws://localhost:18789")).toBe(true);
    expect(onThisMac("wss://gateway.example.com")).toBe(false);
    expect(onThisMac("ws://box.example.org:18789")).toBe(false);
    expect(onThisMac(null)).toBe(false);
    // A remembered address on this Mac while disconnected isn't a gateway here.
    expect(connectedHere(connection({ status: "disconnected" }))).toBe(false);
    const check = { type: "checkClaudeCode" as const };
    const unavailable = { status: "unavailable", version: null, plan: null };
    expect(await answerClaudeCodeCommand(check, host().parts, page)).toEqual({
      status: "plan",
      version: "2.1.120",
      plan: "pro",
    });
    for (const parts of [
      host({ check: false }).parts,
      host({ connection: connection({ gatewayUrl: "wss://gateway.example.com" }) }).parts,
      host({ connection: connection({ status: "disconnected" }) }).parts,
    ])
      expect(await answerClaudeCodeCommand(check, parts, page)).toEqual(unavailable);
    expect(await answerClaudeCodeCommand(check, host().parts, () => false)).toEqual(unavailable);
    // A check that throws is a value too.
    const throwing = { ...host().parts, check: () => Promise.reject(new Error("boom")) };
    expect(await answerClaudeCodeCommand(check, throwing, page)).toEqual({
      status: "unknown",
      version: null,
      plan: null,
    });
  });

  it("F-644: the move and its Undo are refused off this Mac, while disconnected, where the host can't look, and for another page", async () => {
    for (const parts of [
      host({ check: false }).parts,
      host({ connection: connection({ gatewayUrl: "wss://gateway.example.com" }) }).parts,
      host({ connection: connection({ status: "disconnected" }) }).parts,
    ]) {
      await expect(answerClaudeCodeCommand(use(), parts, page)).rejects.toThrow(ELSEWHERE);
      await expect(answerClaudeCodeCommand(undo("move-1"), parts, page)).rejects.toThrow(ELSEWHERE);
      await expect(answerClaudeCodeCommand(make(), parts, page)).rejects.toThrow(ELSEWHERE);
    }
    const at = host();
    await expect(answerClaudeCodeCommand(use(), at.parts, () => false)).rejects.toThrow(ELSEWHERE);
    expect(at.calls).toEqual([]);
  });

  it("F-644: the first reply is asked only once the gateway has applied the move; the move is kept either way", async () => {
    const applied = host();
    expect(await answerClaudeCodeCommand(use(), applied.parts, page)).toEqual({
      id: "move-1",
      botId: "otto",
      applied: "yes",
      key: "agent:otto:plan-check",
      // The run the host's own message started: the only one whose reply counts.
      runId: "ask-1",
      askError: null,
    });
    expect(applied.calls).toEqual(["use otto", "ask otto true true"]);
    for (const state of ["no", "unknown"] as const) {
      const at = host({ applied: state });
      expect(await answerClaudeCodeCommand(use(), at.parts, page)).toEqual({
        id: "move-1",
        botId: "otto",
        applied: state,
        key: null,
        runId: null,
        askError: null,
      });
      expect(at.calls).toEqual(["use otto"]);
      expect(at.moves.get("move-1")?.change.botId).toBe("otto");
    }
  });

  it("F-644: a first reply that couldn't be asked keeps the move and its Undo, and says why", async () => {
    const at = host({ ask: "refused" });
    expect(await answerClaudeCodeCommand(use(), at.parts, page)).toMatchObject({
      id: "move-1",
      applied: "yes",
      key: null,
      askError: "The gateway refused the new task.",
    });
    expect(await answerClaudeCodeCommand(undo("move-1"), at.parts, page)).toEqual({
      kept: [],
      restored: true,
    });
    expect(at.calls).toEqual(["use otto", "ask otto true true", "undo otto"]);
  });

  it("F-644: a bot moved before gets its first reply asked under the next name no task of it has", async () => {
    const again = host({ taken: 2 });
    expect(await answerClaudeCodeCommand(use(), again.parts, page)).toMatchObject({
      key: "agent:otto:plan-check",
      askError: null,
    });
    expect(again.labels).toEqual([
      REPLY_CHECK_LABEL,
      `${REPLY_CHECK_LABEL} (2)`,
      `${REPLY_CHECK_LABEL} (3)`,
    ]);
    // Only so many: then it says why, and the move and its Undo stay.
    const full = host({ taken: REPLY_CHECK_LABEL_TRIES });
    expect(await answerClaudeCodeCommand(use(), full.parts, page)).toMatchObject({
      id: "move-1",
      key: null,
      askError: `label already in use: ${REPLY_CHECK_LABEL} (${REPLY_CHECK_LABEL_TRIES})`,
    });
    expect(full.labels).toHaveLength(REPLY_CHECK_LABEL_TRIES);
    expect(full.moves.get("move-1")).toBeDefined();
    // Any other refusal isn't asked again.
    const refused = host({ ask: "refused" });
    await answerClaudeCodeCommand(use(), refused.parts, page);
    expect(refused.labels).toEqual([REPLY_CHECK_LABEL]);
  });

  it("F-644: a bot is made on the plan only while this host's own check finds the plan, then moved and asked as any bot", async () => {
    expect(isClaudeCodeCommand(make())).toBe(true);
    for (const found of ["signed-out", "not-found"] as const) {
      const none = host({ found });
      await expect(answerClaudeCodeCommand(make(), none.parts, page)).rejects.toThrow(NO_PLAN_NOW);
      expect(none.calls).toEqual([]);
    }
    const at = host();
    expect(await answerClaudeCodeCommand(make(), at.parts, page)).toEqual({
      botId: "juniper",
      missing: [],
      move: {
        id: "move-1",
        botId: "juniper",
        applied: "yes",
        key: "agent:juniper:plan-check",
        runId: "ask-1",
        askError: null,
      },
    });
    expect(at.calls).toEqual(["make Juniper", "use juniper", "ask juniper true true"]);
    // Its Undo is the host's own record of that move, as for any bot.
    expect(await answerClaudeCodeCommand(undo("move-1"), at.parts, page)).toEqual({
      kept: [],
      restored: true,
    });
  });

  it("F-644: a bot made on the plan that isn't whole is left to New bot's Finish, never moved", async () => {
    const at = host({ missing: ["identity"] });
    expect(await answerClaudeCodeCommand(make(), at.parts, page)).toEqual({
      botId: "juniper",
      missing: ["identity"],
      move: null,
    });
    expect(at.calls).toEqual(["make Juniper"]);
  });

  it("F-644: Undo puts back only a move this host made, on the gateway it made it on", async () => {
    const at = host();
    await answerClaudeCodeCommand(use("otto"), at.parts, page);
    await answerClaudeCodeCommand(use("pip"), at.parts, page);
    // No id of its own: nothing of it to put back.
    await expect(answerClaudeCodeCommand(undo("move-9"), at.parts, page)).rejects.toThrow(
      "This change wasn't made here",
    );
    // Another gateway's stamp, even with the move's own id.
    await expect(
      answerClaudeCodeCommand(
        undo("move-1", { gatewayId: "gateway-b", target: 1 }),
        at.parts,
        page,
      ),
    ).rejects.toThrow("This change wasn't made here");
    // Each id puts back its own bot, and is let go once restored.
    await answerClaudeCodeCommand(undo("move-2"), at.parts, page);
    expect(at.calls.filter((call) => call.startsWith("undo"))).toEqual(["undo pip"]);
    expect(at.moves.get("move-2")).toBeUndefined();
    expect(at.moves.get("move-1")?.change.botId).toBe("otto");
  });

  it("F-644: at most a few moves are kept", () => {
    const moves = new ClaudeCodeMoves();
    const ids = Array.from({ length: MAX_CLAUDE_CODE_MOVES + 2 }, () =>
      moves.add({ change: CHANGE, gatewayId: "gateway-a" }),
    );
    expect(moves.get(ids[0]!)).toBeUndefined();
    expect(moves.get(ids.at(-1)!)).toBeDefined();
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
      `${join(home, ".local/bin")}:${versions}:/usr/bin:/bin:/usr/sbin:/sbin`,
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
