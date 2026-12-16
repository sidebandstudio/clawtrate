import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  CODEX_SIGN_IN,
  ScriptedAgent,
  sessionProgram,
  type AgentLook,
  type ProgramLaunch,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { PROGRAM } from "../../agents/test/windows-host.ts";
import {
  createAgentWork,
  INSTALL_LIMIT_MS,
  LOOK_DEADLINE_MS,
  spawnSetUpProgram,
  type SetUpChild,
  type SetUpEnd,
} from "../src/agents/setup.ts";
import {
  INSTALLER_FETCH_MS,
  INSTALLER_MAX_BYTES,
  type InstallerResponse,
} from "../src/agents/install.ts";
import { REFUSED, UNHELD } from "../src/agents/install-job-windows.ts";
import { INTERNET_ZONE } from "../src/agents/install-windows.ts";
import { ownEnvironment, subscriptionDeciders } from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { countingClock } from "./setup-fixtures.ts";

const until = (test: () => void) => vi.waitFor(test, { timeout: 5000, interval: 10 });

// Stand in for the preparation process when a test controls the interpreter's exit.
function prepareFiles(launch: ProgramLaunch) {
  const dir = launch.env.CLAWTRATE_ATTEMPT!;
  const script = join(dir, "install.ps1");
  const marker = join(dir, ".clawtrate-attempt");
  mkdirSync(dir);
  writeFileSync(script, "", { flag: "wx" });
  writeFileSync(marker, "", { flag: "wx" });
  const ids = [dir, script, marker].map((path) => lstatSync(path, { bigint: true }).ino);
  writeFileSync(marker, [basename(dir), ...ids, launch.env.CLAWTRATE_SHA256!].join("|"));
  return dir;
}

function computer(
  agent: "claude" | "codex",
  personal = true,
  home = realpathSync.native(tempDir("Person Zoë & Co-")),
) {
  const cwd = tempDir("engine-");
  const env = ownEnvironment(
    { Path: "", USERPROFILE: home, LOCALAPPDATA: join(home, "Local"), EXAMPLE: "private" },
    "win32",
    home,
  );
  const folder = env.Path!.split(";")[agent === "claude" ? 0 : 1]!;
  const program = join(folder, agent + ".exe");
  const clock = countingClock();
  const record = testRecord(recordPath(), { deciders: subscriptionDeciders({ engineHome: cwd }) });
  const look = vi.fn(async (): Promise<AgentLook> =>
    (await sessionProgram(agent, env)) === undefined
      ? { found: false }
      : { found: true, signedIn: false },
  );
  const signInLaunch = vi.fn(async () => ({ command: program, args: CODEX_SIGN_IN, env, cwd }));
  const adapter = Object.assign(new ScriptedAgent({ turns: [] }), {
    look,
    ...(agent === "codex" && { signInLaunch }),
  });
  const launches: ProgramLaunch[] = [];
  const exit: ((value: SetUpEnd) => void)[] = [];
  const start = vi.fn((launch: ProgramLaunch): SetUpChild => {
    launches.push(launch);
    const { promise, resolve } = Promise.withResolvers<SetUpEnd>();
    exit.push(resolve);
    return {
      exited: promise,
      end: async () => resolve({ code: null, signal: "SIGTERM", started: true }),
    };
  });
  const fetch = vi.fn(async (_url: URL, _signal: AbortSignal): Promise<InstallerResponse> => ({
    status: 200,
    location: null,
    body: (async function* () {
      yield Buffer.from("exit 0");
    })(),
    close() {},
  }));
  const work = createAgentWork({
    record,
    agents: new Map([[agent, adapter]]),
    env,
    cwd,
    clock,
    ...(personal
      ? { setUp: { home, platform: "win32" as const, start, fetch, canRun: () => true } }
      : {}),
  });
  onTestFinished(() => work.close());
  const install = () => work.callers["agent.install"]!({ agent }, new AbortController().signal);
  const signIn = () => work.callers["agent.sign-in"]!({ agent }, new AbortController().signal);
  const row = () => work.list()[0]!;
  const place = () => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(program, PROGRAM);
  };
  const attempts = () => readdirSync(home).filter((name) => name.startsWith(".clawtrate-install-"));
  const answer = (code: number) => exit.at(-1)!({ started: true, signal: null, code });
  const prepare = async (beforeExit?: (dir: string) => void) => {
    const count = launches.length;
    await until(() => expect(launches).toHaveLength(count + 1));
    const attempt = prepareFiles(launches.at(-1)!);
    beforeExit?.(attempt);
    answer(0);
    return attempt;
  };
  return {
    home,
    cwd,
    program,
    work,
    row,
    install,
    signIn,
    signInLaunch,
    fetch,
    look,
    start,
    launches,
    answer,
    place,
    clock,
    attempts,
    prepare,
  };
}

describe("F-792: installing an agent on Windows", () => {
  it("offers a person setup without fetching or running anything until a press", async () => {
    for (const agent of ["claude", "codex"] as const) {
      const pc = computer(agent);
      await pc.work.lookAll();
      expect(pc.row()).toMatchObject({ canInstall: true, installing: false, state: "not-found" });
      expect(pc.fetch).not.toHaveBeenCalled();
      expect(pc.start).not.toHaveBeenCalled();
    }
  });

  it("refuses a launch without personal setup even when asked directly", async () => {
    const pc = computer("codex", false);
    await pc.work.lookAll();
    expect(pc.row().canInstall).toBe(false);
    expect(await pc.install()).toEqual({ refused: "This engine does not set agents up." });
    expect(pc.fetch).not.toHaveBeenCalled();
    expect(pc.start).not.toHaveBeenCalled();
  });
});

const failure = (reason: string) => ({ value: { result: "failed", reason } });
const script = (text: string): InstallerResponse => ({
  status: 200,
  location: null,
  body: (async function* () {
    yield Buffer.from(text);
  })(),
  close() {},
});

const CHECKING = { refused: "Set up hasn't finished checking this program." };
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const POWERSHELL = join(
  process.env.SystemRoot ?? "C:\\Windows",
  "System32",
  "WindowsPowerShell",
  "v1.0",
  "powershell.exe",
);

/** Puts Codex's stand-in program where its installer would. */
const PLACES_CODEX = [
  "$folder=Join-Path $env:LOCALAPPDATA 'Programs\\OpenAI\\Codex\\bin'",
  "[void][IO.Directory]::CreateDirectory($folder)",
  "[IO.File]::Copy((Join-Path $env:USERPROFILE 'placeholder'),(Join-Path $folder 'codex.exe'))",
].join("\n");

/**
 * Starts a child and exits at once. The child keeps writing until the test creates `release`,
 * then puts Codex in place and exits, as an installer's own helper might.
 */
const leavesChild = (after = PLACES_CODEX) =>
  [
    "$code='[IO.File]::WriteAllText((Join-Path $env:USERPROFILE ''working''),[Environment]::CurrentDirectory); [IO.File]::WriteAllText((Join-Path $env:USERPROFILE ''kid''),[string]$PID); while (!(Test-Path (Join-Path $env:USERPROFILE ''release''))) {[IO.File]::WriteAllText((Join-Path $env:USERPROFILE ''beat''),[string][DateTime]::UtcNow.Ticks); Start-Sleep -Milliseconds 100}; " +
      after.replaceAll("'", "''").replaceAll("\n", "; ") +
      "'",
    "Start-Process -NoNewWindow -WorkingDirectory $env:USERPROFILE -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList '-NoProfile','-NonInteractive','-Command',$code",
    "[IO.File]::WriteAllText((Join-Path $env:USERPROFILE 'script-done'),'')",
  ].join("\n");

const RAN = "[IO.File]::WriteAllText((Join-Path $env:USERPROFILE 'ran'),'')";

type Pc = ReturnType<typeof computer>;

/**
 * Real Windows PowerShell for `pc`'s installer, which runs only the locally written stand-ins
 * here. The private folder is made as the stand-ins' `prepare` makes it, unless `prepare` asks for
 * the engine's own script. The saved file keeps its internet mark with `keepMark`, for a process
 * policy to judge. Otherwise the test checks the mark and removes it, so the file stands in for
 * one written on this computer, which the runner's own policy allows. No policy is relaxed.
 */
function real(
  pc: Pc,
  options: {
    prepare?: boolean;
    policy?: string;
    keepMark?: boolean;
    code?: (code: string) => string;
    spawn?: (launch: ProgramLaunch) => SetUpChild;
  } = {},
) {
  const started = performance.now();
  const at = () => `+${Math.round(performance.now() - started)} ms`;
  // What each PowerShell did and when, without paths or environments: a failure's message.
  const log: string[] = [];
  const exits: (number | null)[] = [];
  const children: SetUpChild[] = [];
  pc.start.mockImplementation((launch) => {
    const holder = launch.env.CLAWTRATE_PROGRAM !== undefined;
    const phase = holder ? "installer" : "folder";
    if (!holder && options.prepare !== true) {
      prepareFiles(launch);
      log.push(`folder made by the test ${at()}`);
      return {
        exited: Promise.resolve({ code: 0, signal: null, started: true }),
        end: async () => {},
      };
    }
    let given = launch;
    if (holder) {
      const mark = join(launch.cwd, "install.ps1:Zone.Identifier");
      expect(readFileSync(mark, "utf8")).toBe(INTERNET_ZONE);
      if (options.keepMark !== true) unlinkSync(mark);
      given = {
        ...launch,
        args: options.code
          ? [...launch.args.slice(0, 4), options.code(launch.args[4]!)]
          : launch.args,
        env: options.policy
          ? { ...launch.env, PSExecutionPolicyPreference: options.policy }
          : launch.env,
      };
    }
    log.push(`${phase} started ${at()}`);
    const child = (holder && options.spawn ? options.spawn : spawnSetUpProgram)(given);
    children.push(child);
    void child.exited.then((end) => {
      if (holder) exits.push(end.signal === null ? end.code : null);
      log.push(`${phase} ended with ${end.code ?? end.signal} ${at()}`);
    });
    return child;
  });
  return { log, exits, children };
}

/**
 * Waits, for at most `ms`, until `seen` while `install` has no answer. An answer first or the
 * deadline fails with what each PowerShell did and when, so a slow start reads differently from
 * an early end.
 */
async function whileRunning(
  install: Promise<unknown>,
  seen: () => boolean,
  ms: number,
  log: readonly string[],
) {
  let answer: { value: unknown } | undefined;
  void install.then(
    (value) => (answer = { value }),
    (error: unknown) => (answer = { value: String(error) }),
  );
  const deadline = performance.now() + ms;
  while (!seen()) {
    if (answer)
      throw new Error(
        `answered ${JSON.stringify(answer.value)} before it was seen running: ${log.join(", ")}`,
      );
    if (performance.now() > deadline)
      throw new Error(`not seen running within ${ms} ms: ${log.join(", ")}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Waits for at most ten seconds for a process to be gone. */
async function gone(pid: number) {
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 10_000, interval: 50 });
}

/**
 * A process of the test's own, outside any install, that must outlive every one of them. It
 * works in `cwd` when given, and has started once it writes `started`.
 */
async function bystander(started: string, cwd?: string) {
  const child = spawn(
    POWERSHELL,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[IO.File]::WriteAllText($env:STARTED,''); Start-Sleep 300",
    ],
    {
      stdio: "ignore",
      windowsHide: true,
      env: { SYSTEMROOT: process.env.SystemRoot!, STARTED: started },
      ...(cwd && { cwd }),
    },
  );
  onTestFinished(() => void child.kill());
  await vi.waitFor(() => expect(existsSync(started)).toBe(true), {
    timeout: 60_000,
    interval: 50,
  });
  return child;
}

describe.runIf(process.platform === "win32")("F-792: Windows install processes", () => {
  // Windows PowerShell runs only these locally authored stand-ins. No live download,
  // installed program or sign-in is used. Never relax the runner's execution policy.
  it("finds a program put in place by a real child under a temporary profile", async () => {
    const pc = computer("claude");
    writeFileSync(join(pc.home, "placeholder"), PROGRAM);
    real(pc, { prepare: true });
    pc.fetch.mockResolvedValueOnce(
      script(
        [
          "$folder=Join-Path $env:USERPROFILE '.local\\bin'",
          "[void][IO.Directory]::CreateDirectory($folder)",
          "[IO.File]::Copy((Join-Path $env:USERPROFILE 'placeholder'),(Join-Path $folder 'claude.exe'))",
        ].join("\n"),
      ),
    );
    expect(await pc.install()).toEqual({ value: { result: "installed" } });
    expect(pc.row()).toMatchObject({ state: "not-signed-in", signingIn: false });
    expect(pc.attempts()).toEqual([]);
  }, 120_000);

  it("refuses an internet-marked file under restricted process policies and runs nothing", async () => {
    const pc = computer("claude");
    const ran = join(pc.home, "ran");
    // Restricted runs no script, AllSigned no unsigned one, RemoteSigned no unsigned internet one.
    for (const policy of ["Restricted", "AllSigned", "RemoteSigned"]) {
      const refused = real(pc, { keepMark: true, policy });
      pc.fetch.mockResolvedValueOnce(script(RAN));
      expect(await pc.install(), policy).toEqual(failure("blocked-by-policy"));
      expect(refused.exits, policy).toEqual([REFUSED]);
      expect(existsSync(ran), policy).toBe(false);
    }
    // The control: the same file without its mark runs under RemoteSigned.
    const control = real(pc, { policy: "RemoteSigned" });
    pc.fetch.mockResolvedValueOnce(script(RAN));
    expect(await pc.install()).toEqual(failure("still-not-found"));
    expect(control.exits).toEqual([0]);
    expect(existsSync(ran)).toBe(true);
    expect(pc.attempts()).toEqual([]);
  }, 240_000);

  it("reports a policy refusal before preparing a private folder in constrained language", async () => {
    const pc = computer("claude");
    pc.start.mockImplementationOnce((launch) => {
      expect(launch.cwd).toBe(pc.home);
      expect(launch.env.CLAWTRATE_PROGRAM).toBeUndefined();
      return spawnSetUpProgram({
        ...launch,
        args: [
          ...launch.args.slice(0, 4),
          "$ExecutionContext.SessionState.LanguageMode='ConstrainedLanguage'\n" + launch.args[4]!,
        ],
      });
    });
    expect(await pc.install()).toEqual(failure("blocked-by-policy"));
    expect(pc.start).toHaveBeenCalledOnce();
    expect(pc.attempts()).toEqual([]);
  }, 90_000);

  it("tells a session limited by policy from an error in the script and a failed start", async () => {
    const pc = computer("claude");
    const ran = join(pc.home, "ran");
    // A session limited to constrained language, as WDAC or AppLocker would make it.
    const limited = real(pc, {
      code: (code) => "$ExecutionContext.SessionState.LanguageMode='ConstrainedLanguage'\n" + code,
    });
    pc.fetch.mockResolvedValueOnce(script(RAN));
    expect(await pc.install()).toEqual(failure("blocked-by-policy"));
    expect(limited.exits).toEqual([REFUSED]);
    expect(existsSync(ran)).toBe(false);
    // The same exception as Windows' refusal, thrown by the script itself, is the installer failing.
    const thrown = real(pc);
    pc.fetch.mockResolvedValueOnce(
      script("throw [System.Management.Automation.PSSecurityException]::new('blocked')"),
    );
    expect(await pc.install()).toEqual(failure("installer-failed"));
    expect(thrown.exits).toEqual([1]);
    // An interpreter that can't start runs nothing and is no refusal.
    const failed = real(pc);
    pc.start.mockImplementation((launch) => {
      if (launch.env.CLAWTRATE_PROGRAM !== undefined) throw Error("no interpreter");
      prepareFiles(launch);
      return {
        exited: Promise.resolve({ code: 0, signal: null, started: true }),
        end: async () => {},
      };
    });
    expect(await pc.install()).toEqual(failure("cannot-start"));
    expect(failed.exits).toEqual([]);
    expect(pc.fetch).toHaveBeenCalledTimes(3);
    expect(pc.attempts()).toEqual([]);
  }, 180_000);

  it("holds the lock in the interpreter, recovers after its crash and keeps the folder private", async () => {
    const first = computer("codex");
    // A second profile for the same Windows user also reaches the interpreter mutex.
    const other = computer("codex");
    const reached = join(first.home, "running");
    const { children, log } = real(first, { prepare: true });
    const second = real(other);
    first.fetch.mockResolvedValueOnce(
      script(
        [
          "$ErrorActionPreference='Stop'",
          "$acl=([IO.DirectoryInfo]::new($PSScriptRoot)).GetAccessControl()",
          "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User",
          "$rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])",
          "if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid) {exit 1}",
          // Check each file separately. The default file owner can be Administrators even
          // when the folder belongs to the user.
          "foreach ($name in 'install.ps1','.clawtrate-attempt') {",
          "$file=[IO.File]::GetAccessControl([IO.Path]::Combine($PSScriptRoot,$name))",
          "$rules=$file.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])",
          "if (!$file.AreAccessRulesProtected -or $file.GetOwner([Security.Principal.SecurityIdentifier]) -ne $sid -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid) {exit 1}",
          "}",
          "if ($env:CODEX_NON_INTERACTIVE -ne '1' -or $env:EXAMPLE -or $env:CLAWTRATE_HOLD -or $env:CLAWTRATE_PROGRAM -or $env:CLAWTRATE_ATTEMPT -or $env:CLAWTRATE_SHA256 -or $env:NODE_OPTIONS -or $env:PSExecutionPolicyPreference) {exit 1}",
          "if ($env:TEMP -ne $PSScriptRoot -or $PWD.Path -ne $PSScriptRoot) {exit 1}",
          "[IO.File]::WriteAllText((Join-Path $env:USERPROFILE 'running'),'ready')",
          "Start-Sleep -Seconds 120",
        ].join("\n"),
      ),
    );
    const one = first.install();
    try {
      await whileRunning(one, () => existsSync(reached), 90_000, log);
      expect(await other.install()).toEqual(failure("busy"));
      expect(second.exits).toEqual([75]);
      expect(first.attempts()).toHaveLength(1);
    } finally {
      await children.at(-1)?.end();
    }
    expect(await one).toEqual(failure("cannot-start"));
    expect(first.attempts()).toEqual([]);
    expect(await other.install()).toEqual(failure("still-not-found"));
    expect(other.attempts()).toEqual([]);
  }, 180_000);

  it("keeps a second engine off the new program through child exit and verification", async () => {
    const first = computer("codex");
    const { home } = first;
    const other = computer("codex", true, home);
    const different = computer("claude", true, home);
    different.place();
    await other.work.lookAll();
    expect(other.row().state).toBe("not-found");
    other.look.mockClear();
    writeFileSync(join(home, "placeholder"), PROGRAM);
    const { log, exits } = real(first);
    first.fetch.mockResolvedValueOnce(script(PLACES_CODEX + "\n" + leavesChild("")));
    const one = first.install();
    const checked = Promise.withResolvers<AgentLook>();
    const held = async () => {
      expect(await other.signIn()).toEqual(CHECKING);
      await other.work.lookAll();
      expect(other.row()).toMatchObject({ state: "unchecked", installing: true, canSignIn: false });
      expect(other.look).not.toHaveBeenCalled();
      expect(other.signInLaunch).not.toHaveBeenCalled();
      expect(other.start).not.toHaveBeenCalled();
    };
    try {
      await whileRunning(one, () => existsSync(join(home, "beat")), 90_000, log);
      expect(existsSync(first.program)).toBe(true);
      await held();
      other.clock.advance(1000);
      expect(other.look).not.toHaveBeenCalled();
      await different.work.lookAll();
      expect(different.row()).toMatchObject({ state: "not-signed-in", installing: false });
      first.look.mockImplementationOnce(() => checked.promise);
      writeFileSync(join(home, "release"), "");
      await whileRunning(one, () => first.look.mock.calls.length === 3, 90_000, log);
      expect(exits).toEqual([0]);
      await held();
    } finally {
      checked.resolve({ found: true, signedIn: false });
      if (!existsSync(join(home, "release"))) await first.work.close();
    }
    expect(await one).toEqual({ value: { result: "installed" } });
    other.clock.advance(1000);
    await until(() => expect(other.row().state).toBe("not-signed-in"));
    expect(other.row()).toMatchObject({
      state: "not-signed-in",
      installing: false,
      canSignIn: true,
    });
    expect(await other.signIn()).toMatchObject({ value: { result: "started" } });
    expect(other.start).toHaveBeenCalledOnce();
    other.answer(0);
  }, 210_000);

  it("holds the install until a child the installer left running has exited", async () => {
    const first = computer("codex");
    const other = computer("codex", true, first.home);
    const { home } = first;
    writeFileSync(join(home, "placeholder"), PROGRAM);
    const { log } = real(first);
    const second = real(other);
    const unrelated = await bystander(join(tempDir("bystander-"), "started"));
    first.fetch.mockResolvedValueOnce(script(leavesChild()));
    const one = first.install();
    await whileRunning(
      one,
      () => existsSync(join(home, "script-done")) && existsSync(join(home, "beat")),
      90_000,
      log,
    );
    const kid = Number(readFileSync(join(home, "kid"), "utf8"));
    expect(alive(kid)).toBe(true);
    // The script has exited and its child still writes: the lock holds and nothing is checked yet.
    expect(await other.install()).toEqual(failure("busy"));
    expect(second.exits).toEqual([]);
    expect(other.fetch).not.toHaveBeenCalled();
    expect(first.row().installing).toBe(true);
    expect(await first.signIn()).toEqual(CHECKING);
    writeFileSync(join(home, "release"), "");
    expect(await one).toEqual({ value: { result: "installed" } });
    expect(alive(kid)).toBe(false);
    expect(alive(unrelated.pid!)).toBe(true);
    expect(first.attempts()).toEqual([]);
  }, 180_000);

  for (const how of ["the limit", "the engine's close", "the engine process ending"] as const)
    it(
      "ends what the installer left running at " + how + ", and the next install starts after",
      async () => {
        const pc = computer("codex");
        const { home } = pc;
        writeFileSync(join(home, "placeholder"), PROGRAM);
        const unrelated = await bystander(join(tempDir("bystander-"), "started"));
        const { log } = real(pc);
        let engine: ReturnType<typeof spawn> | undefined;
        let pending: Promise<unknown>;
        if (how === "the engine process ending") {
          // The process we kill must own both the profile hold and the interpreter.
          const dir = tempDir("engine-stand-in-");
          writeFileSync(join(dir, "install.ps1"), leavesChild(""));
          const module = (file: string) =>
            JSON.stringify(new URL("../src/agents/" + file, import.meta.url).href);
          const code = [
            'import { spawn } from "node:child_process";',
            "import { holdWindowsInstall } from " + module("install-lock-windows.ts") + ";",
            "import { holderScript } from " + module("install-job-windows.ts") + ";",
            'const hold = holdWindowsInstall(process.env.USERPROFILE, "codex");',
            "const env = { ...process.env, CLAWTRATE_HOLD: hold.file };",
            'spawn(process.argv[1], ["-NoLogo","-NoProfile","-NonInteractive","-Command",holderScript("codex")], { env, stdio: "ignore", windowsHide: true })',
            '  .on("exit", (code) => process.exit(code ?? 1));',
          ].join("\n");
          engine = spawn(process.execPath, ["--input-type=module", "-e", code, POWERSHELL], {
            cwd: dir,
            env: {
              SYSTEMROOT: process.env.SystemRoot!,
              TEMP: dir,
              TMP: dir,
              USERPROFILE: home,
              LOCALAPPDATA: join(home, "Local"),
              CLAWTRATE_PROGRAM: pc.program,
              CLAWTRATE_ATTEMPT: basename(dir),
            },
            stdio: "ignore",
            windowsHide: true,
          });
          onTestFinished(() => void engine?.kill());
          pending = new Promise((resolve) => engine!.once("exit", resolve));
        } else {
          pc.fetch.mockResolvedValueOnce(script(leavesChild("")));
          pending = pc.install();
        }
        await whileRunning(pending, () => existsSync(join(home, "beat")), 90_000, log);
        const kid = Number(readFileSync(join(home, "kid"), "utf8"));
        expect(alive(kid)).toBe(true);
        expect(readFileSync(join(home, "working"), "utf8")).toBe(home);
        // Contend while the helper is writing, then keep racing the shutdown. Neither the
        // competitor nor its script waits for the old process, its folder or its answer.
        const next = computer("codex", true, home);
        const overlaps: boolean[] = [];
        const after = real(next, {
          spawn(launch) {
            overlaps.push(alive(kid));
            return spawnSetUpProgram(launch);
          },
        });
        next.fetch.mockImplementation(async () =>
          script(
            [
              "$old=[int][IO.File]::ReadAllText((Join-Path $env:USERPROFILE 'kid'))",
              "if (Get-Process -Id $old -ErrorAction SilentlyContinue) {exit 42}",
              PLACES_CODEX,
            ].join("\n"),
          ),
        );
        expect(await next.install()).toEqual(failure("busy"));
        expect(alive(kid)).toBe(true);
        const racing = (async () => {
          const deadline = performance.now() + 90_000;
          do {
            const answer = await next.install();
            if (!isDeepStrictEqual(answer, failure("busy"))) return answer;
            await new Promise((resolve) => setTimeout(resolve, 1));
          } while (performance.now() < deadline);
          throw Error("the next install never acquired the hold");
        })();
        if (how === "the limit") pc.clock.advance(INSTALL_LIMIT_MS);
        else if (how === "the engine's close") await pc.work.close();
        else engine!.kill();
        expect(await racing).toEqual({ value: { result: "installed" } });
        expect(overlaps).toEqual([false]);
        expect(after.exits).toEqual([0]);
        if (engine) expect(await pending).not.toBe(0);
        else
          expect(await pending).toEqual(
            how === "the limit"
              ? failure("timed-out")
              : expect.objectContaining({ refused: expect.any(String) }),
          );
        await gone(kid);
        const beat = readFileSync(join(home, "beat"), "utf8");
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(readFileSync(join(home, "beat"), "utf8")).toBe(beat);
        expect(alive(unrelated.pid!)).toBe(true);
        expect(pc.attempts()).toEqual([]);
      },
      180_000,
    );

  it("leaves unrelated old folders, links and unmarked attempts intact", async () => {
    const pc = computer("codex");
    const prefix = ".clawtrate-install-codex-";
    const other = tempDir("elsewhere-");
    const old = new Date(Date.now() - 600_000);
    writeFileSync(join(other, "keep"), "outside");
    symlinkSync(other, join(pc.home, prefix + randomUUID()), "junction");
    const unrelated = ["notes", "00000000-0000-0000-0000-000000000000", randomUUID(), randomUUID()];
    for (const suffix of unrelated) {
      const dir = join(pc.home, prefix + suffix);
      mkdirSync(dir);
      writeFileSync(join(dir, "install.ps1"), "keep");
      if (suffix === unrelated.at(-1)) writeFileSync(join(dir, ".clawtrate-attempt"), "wrong");
      utimesSync(dir, old, old);
    }
    const before = pc.attempts();
    real(pc);
    expect(await pc.install()).toEqual(failure("still-not-found"));
    expect(pc.attempts()).toEqual(before);
    for (const suffix of unrelated)
      expect(readFileSync(join(pc.home, prefix + suffix, "install.ps1"), "utf8")).toBe("keep");
    expect(readFileSync(join(other, "keep"), "utf8")).toBe("outside");
  }, 90_000);

  it("reclaims only an idle unchanged attempt with its original files", async () => {
    const pc = computer("codex");
    const { home } = pc;
    // Stop after real preparation. Put the attempt aside until the engine has finished, as
    // though the process had ended before it could tidy up.
    const leftover = async (agent: "codex" | "claude" = "codex") => {
      const maker = computer(agent, true, home);
      let dir = "";
      const aside = join(home, "aside");
      maker.start.mockImplementation((launch) => {
        if (!launch.env.CLAWTRATE_PROGRAM) return spawnSetUpProgram(launch);
        dir = launch.cwd;
        renameSync(dir, aside);
        throw Error("interrupted");
      });
      expect(await maker.install()).toEqual(failure("cannot-start"));
      renameSync(aside, dir);
      return dir;
    };
    const busy = await leftover();
    const old = new Date(Date.now() - 600_000);
    utimesSync(busy, old, old);
    const user = await bystander(join(tempDir("bystander-"), "started"), busy);
    real(pc);
    expect(await pc.install()).toEqual(failure("busy"));
    expect(alive(user.pid!)).toBe(true);
    expect(existsSync(join(busy, "install.ps1"))).toBe(true);
    user.kill();
    await gone(user.pid!);
    const outside = tempDir("outside-");
    writeFileSync(join(outside, "keep"), "outside");
    const extra = await leftover();
    writeFileSync(join(extra, "notes"), "keep");
    const linked = await leftover();
    symlinkSync(outside, join(linked, "link"), "junction");
    const replaced = await leftover();
    renameSync(join(replaced, "install.ps1"), join(outside, "original"));
    writeFileSync(join(replaced, "install.ps1"), "exit 0");
    const changed = await leftover();
    writeFileSync(join(changed, "install.ps1"), "changed");
    const marked = await leftover();
    writeFileSync(join(marked, ".clawtrate-attempt"), "wrong");
    const copied = await leftover();
    const marker = join(copied, ".clawtrate-attempt");
    renameSync(marker, join(outside, "original-marker"));
    writeFileSync(marker, readFileSync(join(outside, "original-marker")));
    const hard = await leftover();
    linkSync(join(hard, "install.ps1"), join(outside, "another"));
    const moved = await leftover();
    renameSync(moved, join(outside, "folder"));
    mkdirSync(moved);
    for (const name of readdirSync(join(outside, "folder")))
      renameSync(join(outside, "folder", name), join(moved, name));
    const other = await leftover("claude");
    const kept = [extra, linked, replaced, changed, marked, copied, hard, moved, other];
    for (const dir of kept) utimesSync(dir, old, old);
    kept.push(await leftover());
    const before = kept.map((dir) => readdirSync(dir));
    expect(await pc.install()).toEqual(failure("still-not-found"));
    expect(existsSync(busy)).toBe(false);
    expect(kept.map((dir) => readdirSync(dir))).toEqual(before);
    expect(readFileSync(join(outside, "keep"), "utf8")).toBe("outside");
    expect(readFileSync(join(extra, "notes"), "utf8")).toBe("keep");
  }, 360_000);

  it("keeps an attempt that gained unknown contents while its installer ran", async () => {
    const pc = computer("codex");
    const pending = pc.install();
    const dir = await pc.prepare();
    await until(() => expect(pc.row().installing).toBe(true));
    writeFileSync(join(dir, "notes"), "keep");
    pc.answer(1);
    expect(await pending).toEqual(failure("installer-failed"));
    expect(readFileSync(join(dir, "notes"), "utf8")).toBe("keep");
  });

  it("refuses a sign-in until the install has checked the program it put in place", async () => {
    const pc = computer("codex");
    const pending = pc.install();
    await pc.prepare();
    await until(() => expect(pc.row().installing).toBe(true));
    pc.place();
    await pc.work.lookAll();
    expect(pc.row().state).toBe("not-signed-in");
    expect(await pc.signIn()).toEqual(CHECKING);
    pc.answer(0);
    expect(await pending).toEqual({ value: { result: "installed" } });
    expect(await pc.signIn()).not.toEqual(CHECKING);
  });

  for (const agent of ["claude", "codex"] as const) {
    const site =
      agent === "claude"
        ? "https://claude.ai/install.ps1"
        : "https://chatgpt.com/codex/install.ps1";
    const redirect =
      agent === "claude"
        ? "https://downloads.claude.ai/claude-code-releases/bootstrap.ps1"
        : "https://releases.openai.com/codex/install.ps1";
    it("runs only the shown " + agent + " command and looks again without a restart", async () => {
      const pc = computer(agent);
      pc.fetch.mockResolvedValueOnce({ ...script(""), status: 302, location: redirect });
      const first = pc.install();
      const second = pc.install();
      const folder = await pc.prepare();
      await until(() => expect(pc.row().installing).toBe(true));
      expect(pc.fetch.mock.calls.map(([url]) => url.href)).toEqual([site, redirect]);
      expect(pc.launches).toHaveLength(2);
      const launch = pc.launches[1]!;
      expect(launch.command).toBe(
        join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      );
      expect(launch.cwd).toBe(folder);
      expect(launch.env).toMatchObject({
        TEMP: folder,
        TMP: folder,
        USERPROFILE: pc.home,
        CLAWTRATE_PROGRAM: pc.program,
        CLAWTRATE_ATTEMPT: basename(folder),
      });
      expect(basename(folder)).toMatch(new RegExp(`^\\.clawtrate-install-${agent}-[0-9a-f-]{36}$`));
      expect(launch.env).not.toHaveProperty("EXAMPLE");
      expect(launch.env).not.toHaveProperty("PSExecutionPolicyPreference");
      expect(launch.args.slice(0, 4)).toEqual([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
      ]);
      const line =
        (agent === "codex" ? "$env:CODEX_NON_INTERACTIVE='1'; " : "") +
        "& .\\install.ps1 # " +
        site;
      expect(pc.row().installCommand).toBe(line);
      expect(launch.args[4]!.split("\n")).toContain(line);
      expect(launch.args[4]).not.toMatch(
        /iex|ExecutionPolicy|Bypass|Unrestricted|Unblock-File|Zone\.Identifier|Invoke-Expression|Start-Process/iu,
      );
      expect(readFileSync(join(folder, "install.ps1"), "utf8")).toBe("exit 0");
      // Marked as from the internet before PowerShell was ever started on it.
      expect(readFileSync(join(folder, "install.ps1:Zone.Identifier"), "utf8")).toBe(INTERNET_ZONE);
      pc.place();
      pc.answer(0);
      for (const result of await Promise.all([first, second]))
        expect(result).toEqual({ value: { result: "installed" } });
      expect(pc.row()).toMatchObject({
        state: "not-signed-in",
        installing: false,
        signingIn: false,
      });
      expect(pc.attempts()).toEqual([]);
      expect(await pc.install()).toEqual({ value: { result: "already" } });
      expect(pc.launches).toHaveLength(2);
    });
  }

  it("refuses another program's origin, unsafe redirects, oversize and incomplete downloads before launch", async () => {
    const pc = computer("claude");
    const withUser = new URL("https://claude.ai/install.ps1");
    withUser.username = "example";
    for (const location of [
      "https://releases.openai.com/install.ps1",
      "http://claude.ai/install.ps1",
      "https://claude.ai:8443/",
      withUser.href,
      "https://claude.ai.example/",
    ]) {
      pc.fetch.mockResolvedValueOnce({ ...script(""), status: 307, location });
      expect(await pc.install()).toEqual(failure("download-failed"));
    }
    pc.fetch
      .mockResolvedValueOnce(script("x".repeat(INSTALLER_MAX_BYTES + 1)))
      .mockResolvedValueOnce({ ...script("partial"), status: 206 })
      .mockResolvedValueOnce(script(""))
      .mockResolvedValueOnce({
        ...script(""),
        body: (async function* () {
          yield Buffer.from("part");
          throw Error("cut");
        })(),
      });
    for (let i = 0; i < 4; i++) expect(await pc.install()).toEqual(failure("download-failed"));
    expect(pc.start).not.toHaveBeenCalled();
    expect(pc.attempts()).toEqual([]);
  });

  it("bounds a stalled download and cancels another on close", async () => {
    const pc = computer("codex");
    pc.fetch.mockImplementation(() => new Promise(() => {}));
    const slow = pc.install();
    await until(() => expect(pc.fetch).toHaveBeenCalledOnce());
    pc.clock.advance(INSTALLER_FETCH_MS);
    expect(await slow).toEqual(failure("download-failed"));
    const next = pc.install();
    await until(() => expect(pc.fetch).toHaveBeenCalledTimes(2));
    await pc.work.close();
    expect(await next).toHaveProperty("refused");
    expect(pc.fetch.mock.calls.every(([, signal]) => signal.aborted)).toBe(true);
    expect(pc.launches).toEqual([]);
  });

  it("leaves an install made while downloading alone", async () => {
    const pc = computer("claude");
    pc.fetch.mockImplementationOnce(async () => {
      pc.place();
      return script("exit 0");
    });
    const installing = pc.install();
    await pc.prepare();
    expect(await installing).toEqual({ value: { result: "already" } });
    expect(pc.launches).toHaveLength(1);
    expect(pc.attempts()).toEqual([]);
  });

  it("cleans up after a refused launch or failure, and retries only on another press", async () => {
    const pc = computer("claude");
    const folders = new Set<string>();
    for (const [code, reason] of [
      [REFUSED, "blocked-by-policy"],
      [UNHELD, "cannot-start"],
      [1, "installer-failed"],
      [0, "still-not-found"],
      [0, "installed"],
    ] as const) {
      const pending = pc.install();
      folders.add(await pc.prepare());
      await until(() => expect(pc.row().installing).toBe(true));
      if (reason === "installed") pc.place();
      pc.answer(code);
      expect(await pending).toEqual(
        reason === "installed" ? { value: { result: "installed" } } : failure(reason),
      );
      expect(pc.attempts()).toEqual([]);
      expect(pc.row().installing).toBe(false);
      expect(pc.fetch).toHaveBeenCalledTimes(folders.size);
    }
    expect(folders.size).toBe(5);
  });

  it("rejects a different Codex that appeared earlier on PATH during installation", async () => {
    const pc = computer("codex");
    const pending = pc.install();
    await pc.prepare();
    await until(() => expect(pc.row().installing).toBe(true));
    pc.place();
    const other = join(pc.home, ".local", "bin");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "codex.exe"), PROGRAM);
    expect(await pc.look()).toEqual({ found: true, signedIn: false });
    pc.answer(0);
    expect(await pending).toEqual(failure("still-not-found"));
  });

  it("requires a finished look even with the intended file in place", async () => {
    for (const failureKind of ["failed", "timed-out"]) {
      const pc = computer("codex");
      const pending = pc.install();
      const answered = vi.fn();
      void pending.then(answered);
      await pc.prepare();
      await until(() => expect(pc.row().installing).toBe(true));
      pc.place();
      const looks = pc.look.mock.calls.length;
      if (failureKind === "timed-out") pc.look.mockImplementationOnce(() => new Promise(() => {}));
      else pc.look.mockRejectedValueOnce(Error("look failed"));
      pc.answer(0);
      if (failureKind === "timed-out") {
        await until(() => expect(pc.look).toHaveBeenCalledTimes(looks + 1));
        pc.clock.advance(LOOK_DEADLINE_MS - 1);
        expect(answered).not.toHaveBeenCalled();
        expect(pc.clock.armed()).toBe(1);
        pc.clock.advance(1);
        expect(pc.clock.armed()).toBe(0);
      }
      expect(await pending).toEqual(failure("still-not-found"));
      expect(pc.look).toHaveBeenCalledTimes(looks + 1);
      expect(pc.clock.armed()).toBe(0);
      expect(pc.attempts()).toEqual([]);
      expect(pc.row()).toMatchObject({ installing: false, checkFailed: failureKind });
    }
  });

  it("does not run the file when the private folder or interpreter cannot start", async () => {
    const pc = computer("claude");
    pc.start.mockImplementationOnce(() => {
      throw Error("no interpreter");
    });
    expect(await pc.install()).toEqual(failure("cannot-start"));
    const waiting = pc.install();
    await until(() => expect(pc.launches).toHaveLength(1));
    mkdirSync(pc.launches[0]!.env.CLAWTRATE_ATTEMPT!);
    pc.clock.advance(60_000);
    expect(await waiting).toEqual(failure("cannot-start"));
    expect(pc.attempts()).toEqual([]);
    expect(pc.row().installing).toBe(false);

    // A replacement with the same bytes between preparation and writing is not ours.
    for (const name of ["install.ps1", ".clawtrate-attempt"]) {
      const pending = pc.install();
      const folder = await pc.prepare((dir) => {
        const original = join(pc.home, name);
        renameSync(join(dir, name), original);
        writeFileSync(join(dir, name), readFileSync(original));
      });
      expect(await pending).toEqual(failure("cannot-start"));
      expect(readFileSync(join(folder, "install.ps1"), "utf8")).toBe("");
      expect(existsSync(join(folder, "install.ps1:Zone.Identifier"))).toBe(false);
    }
  });

  it("ends the attempt and releases its folder on timeout and on engine close", async () => {
    const pc = computer("codex");
    for (const closing of [false, true]) {
      const pending = pc.install();
      await pc.prepare();
      await until(() => expect(pc.row().installing).toBe(true));
      if (closing) await pc.work.close();
      else pc.clock.advance(INSTALL_LIMIT_MS);
      expect(await pending).toEqual(
        closing ? expect.objectContaining({ refused: expect.any(String) }) : failure("timed-out"),
      );
      expect(pc.attempts()).toEqual([]);
    }
  });
});
