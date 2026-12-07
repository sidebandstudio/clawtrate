// #933: a development gateway never runs an agent tool of the person running it. OpenClaw asks
// such a tool for its sign-in when it refreshes its model list (`claude auth status --json` for
// Claude Code), and at start it adds the folders people install tools into (`~/.local/bin`,
// `~/.npm-global/bin`, pnpm's, bun's and yarn's) to the end of its PATH unless told its PATH is
// set; docs/development/dev-gateway.md lists what each version looks for and where. Here a
// tripwire of each agent tool's name records being run, first on the caller's PATH and in each of
// those folders under a home folder the test gives the tool: starting the gateway, seeding it and
// refreshing its model list run none of them. Each profile file a login or interactive shell
// reads in that home runs a tripwire by its full path: the seed's approved shell command, before
// which the gateway reads a PATH from a login shell, runs none of them either. A test's own
// stand-ins (`DEV_GATEWAY_STAND_INS`) come first for that command, as on the gateway's PATH: the
// seed's approved `ls` runs the test's `ls`, which notes it and runs the system's.
//
// Its own instance, started in beforeAll and reset in afterAll, recorded first in a run record of
// its own with the home it lives in, so a worker killed outright is cleaned up by the next
// `pnpm e2e`; the last test kills such a worker and shows it.
import { expect, test } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInstance } from "../tools/dev-gateway/src/cli.ts";
import { stateDirFor } from "../tools/dev-gateway/src/instance.ts";
import {
  newRunId,
  ownIdentity,
  processIdentity,
  processState,
  readMarker,
} from "../tools/dev-gateway/src/state-guard.ts";
import { listInstances, resetInstance } from "./global-setup.ts";
import {
  cleanUp,
  readRecord,
  recordPath,
  recoverDeadRuns,
  saveRecord,
  TEMP_PREFIX,
  type RunRecord,
} from "./run-record.ts";

const RECORDS = join(import.meta.dirname, "../tools/dev-gateway/.run/e2e");
const CLI = join(import.meta.dirname, "../tools/dev-gateway/src/cli.ts");
const WORKER = join(import.meta.dirname, "killed-worker.ts");
const ROOT = join(import.meta.dirname, "..");
const record: RunRecord = {
  run: randomBytes(4).toString("hex"),
  runner: { pid: process.pid, identity: "" },
  instances: [],
  host: null,
  dirs: [],
};
const INSTANCE = `e2e-${record.run}-path`;
/** The agent tools OpenClaw runs by name, and those of the coding-agent harnesses it can start. */
const TOOLS = [
  ...["agent", "claude", "codex", "copilot", "cursor-agent", "droid", "gemini", "grok"],
  ...["kimi", "kiro-cli", "opencode", "qwen"],
];
/**
 * The folders under the home that OpenClaw 2026.10.6 and 2026.11.10 add to a gateway's PATH
 * (`ensureOpenClawCliOnPath`), and where Claude Code's resolver looks when `claude` is on no PATH.
 */
const HOME_BIN_DIRS = [
  ".local/bin",
  ".npm-global/bin",
  ".local/share/pnpm",
  ".local/share/pnpm/bin",
  ".bun/bin",
  ".yarn/bin",
  "Library/pnpm",
  "Library/pnpm/bin",
  "Library/Application Support/Claude/claude-code/9.9.9/claude.app/Contents/MacOS",
];
/** The profile files a login or interactive sh, bash or zsh reads in its home. */
const PROFILES = [
  ...[".zshenv", ".zprofile", ".zshrc", ".zlogin"],
  ...[".profile", ".bash_profile", ".bash_login", ".bashrc"],
];

let home = "";
let ran = "";
let profileRan = "";
let standInRan = "";
let callerPath = "";
let savedHome: string | undefined;

/** What a tripwire file recorded: one line per run, the program and its arguments. */
const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim() : "");
const tripwire = (file: string) => `#!/bin/sh\nprintf '%s %s\\n' "$0" "$*" >> '${file}'\nexit 1\n`;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // The seed waits up to 45 s more for the bots' main tasks to go quiet.
  test.setTimeout(540_000);
  record.runner.identity = ownIdentity();
  const runId = newRunId();
  // The home folder the tool runs with, and so the instance's state folder; recorded with the
  // instance, so a reset after a worker is killed runs in it.
  home = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
  record.dirs.push(home);
  record.instances.push({ name: INSTANCE, runId, home });
  saveRecord(RECORDS, record);
  ran = join(home, "ran.txt");
  profileRan = join(home, "profile-ran.txt");
  for (const dir of ["caller-bin", ...HOME_BIN_DIRS]) {
    mkdirSync(join(home, dir), { recursive: true });
    for (const tool of TOOLS) {
      writeFileSync(join(home, dir, tool), tripwire(ran));
      chmodSync(join(home, dir, tool), 0o755);
    }
  }
  // A person's profile that calls an agent tool by its full path, which no PATH can stop.
  const called = join(home, "profile-bin", "agent-tool");
  mkdirSync(join(home, "profile-bin"));
  writeFileSync(called, tripwire(profileRan));
  chmodSync(called, 0o755);
  for (const file of PROFILES) writeFileSync(join(home, file), `'${called}' ${file}\n`);
  // A test's own stand-in for the seed's approved command, which notes it and runs the system's.
  const standIns = join(home, "test-stand-ins");
  standInRan = join(home, "stand-in-ran.txt");
  mkdirSync(standIns);
  writeFileSync(
    join(standIns, "ls"),
    `#!/bin/sh\nprintf 'ls %s\\n' "$*" >> '${standInRan}'\nexec /bin/ls "$@"\n`,
  );
  chmodSync(join(standIns, "ls"), 0o755);
  // The caller's PATH, with tripwires first: where a developer's own tools would be.
  callerPath = `${join(home, "caller-bin")}:${process.env.PATH ?? ""}`;
  savedHome = process.env.HOME;
  // This process's own calls to the tool (listing, resetting, the runner below) use it too.
  process.env.HOME = home;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: callerPath,
    DEV_GATEWAY_STAND_INS: standIns,
  };
  delete env.CLAWTRATE_DEV_INSTANCE;
  // Started and seeded, as every development gateway is.
  process.stdout.write(
    execFileSync(process.execPath, [CLI, "start", "--run-id", runId, "--instance", INSTANCE], {
      cwd: ROOT,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }),
  );
  const row = listInstances().find((entry) => entry.name === INSTANCE);
  if (!row?.gatewayRunning) throw new Error(`instance ${INSTANCE} is not running`);
  if (!row.stateDir.startsWith(`${home}/`))
    throw new Error(`instance ${INSTANCE} is not in the test's home: ${row.stateDir}`);
});

test.afterAll(async () => {
  test.setTimeout(180_000);
  try {
    // Reset in its home, then the home goes with the run's folders and the record.
    expect(cleanUp(RECORDS, record, resetInstance)).toEqual([]);
  } finally {
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
  }
});

test("#933: a seeded start runs nothing the person's login profile calls", async () => {
  // The seed runs the shell bot's command, approved by the tool, on the gateway (seed-data.ts).
  expect(read(profileRan)).toBe("");
});

test("#933: a command a bot runs on the gateway finds a test's own stand-ins first", async () => {
  // The seed's approved `ls`, with the login shell's PATH and the agent stand-ins behind them.
  expect(read(standInRan)).toBe("ls");
});

test("#933: starting, seeding and refreshing the model list run no agent tool of the person's", async () => {
  test.setTimeout(240_000);
  expect(read(ran)).toBe("");
  // The refreshes a gateway does when Clawtrate reads accounts and models, asked with the caller's
  // PATH in this process too: each OpenClaw command the tool runs builds its own.
  const saved = process.env.PATH;
  process.env.PATH = callerPath;
  try {
    const runner = openInstance(INSTANCE).runner;
    for (const [method, params] of [
      ["models.authStatus", { refresh: true }],
      ["models.list", {}],
    ] as const) {
      const result = await runner.run([
        "gateway",
        "call",
        method,
        "--params",
        JSON.stringify(params),
        "--json",
      ]);
      expect(result.status, `${method}: ${result.stderr}`).toBe(0);
    }
  } finally {
    process.env.PATH = saved;
  }
  expect(read(ran)).toBe("");
  expect(read(profileRan)).toBe("");
});

test("#933: the next run stops the gateway and provider of a worker killed mid-run", async () => {
  test.setTimeout(360_000);
  // A worker that recorded its run, started its instance in a home of its own and was killed.
  const worker = spawn(process.execPath, [WORKER, RECORDS], {
    cwd: ROOT,
    env: { ...process.env, HOME: savedHome },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = new Promise<void>((resolve) => worker.once("exit", () => resolve()));
  let started: { run: string; name: string; runId: string; home: string } | null = null;
  try {
    started = await new Promise((resolve, reject) => {
      let said = "";
      worker.stdout!.on("data", (chunk: Buffer) => {
        said += chunk.toString("utf8");
        if (said.includes("\n")) resolve(JSON.parse(said.slice(0, said.indexOf("\n"))));
      });
      worker.once("exit", (code, signal) =>
        reject(new Error(`the worker exited (${code ?? signal}) before its instance started`)),
      );
    });
    const marker = readMarker(stateDirFor(started!.name, started!.home));
    const procs = [
      { pid: marker?.gatewayPid ?? 0, identity: marker?.gatewayIdentity ?? "" },
      { pid: marker?.providerPid ?? 0, identity: marker?.providerIdentity ?? "" },
    ];
    for (const { pid, identity } of procs)
      expect(processState(pid, identity, processIdentity), `pid ${pid}`).toBe("alive");
    worker.kill("SIGKILL");
    await exited;

    const lines: string[] = [];
    recoverDeadRuns(RECORDS, resetInstance, (line) => void lines.push(line));
    expect(lines).toContain(`Cleaning up interrupted end-to-end run ${started!.run}`);
    // Its gateway and its scripted provider, by the pids on record, then its record and home.
    for (const { pid, identity } of procs)
      expect(processState(pid, identity, processIdentity), `pid ${pid}`).toBe("dead");
    expect(existsSync(recordPath(RECORDS, started!.run))).toBe(false);
    expect(existsSync(started!.home)).toBe(false);
  } finally {
    // Whatever failed above, the worker's run is cleaned up as an interrupted run is: its instance
    // reset in its home, which proves its processes stopped, and only then its home and record
    // removed. Whatever can't be is kept, with the record, for the next run to try again.
    worker.kill("SIGKILL");
    await exited;
    const left = started && readRecord(recordPath(RECORDS, started.run));
    if (left) {
      for (const problem of cleanUp(RECORDS, left, resetInstance))
        process.stderr.write(`${problem}\n`);
    }
  }
});
