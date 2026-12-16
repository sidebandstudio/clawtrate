import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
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
  spawnSetUpProgram,
  type SetUpChild,
  type SetUpEnd,
} from "../src/agents/setup.ts";
import {
  INSTALLER_FETCH_MS,
  INSTALLER_MAX_BYTES,
  type InstallerResponse,
} from "../src/agents/install.ts";
import { ownEnvironment, subscriptionDeciders } from "../src/index.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const until = (test: () => void) => vi.waitFor(test, { timeout: 5000, interval: 10 });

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
  const clock = manualClock();
  const record = testRecord(recordPath(), { deciders: subscriptionDeciders({ engineHome: cwd }) });
  const look = vi.fn(async (): Promise<AgentLook> =>
    (await sessionProgram(agent, env)) === undefined
      ? { found: false }
      : { found: true, signedIn: false },
  );
  const adapter = Object.assign(new ScriptedAgent({ turns: [] }), { look });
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
  const row = () => work.list()[0]!;
  const place = () => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(program, PROGRAM);
  };
  const attempts = () => readdirSync(home).filter((name) => name.startsWith(".clawtrate-install-"));
  const answer = (code: number) => exit.at(-1)!({ started: true, signal: null, code });
  const prepare = async () => {
    const count = launches.length;
    await until(() => expect(launches).toHaveLength(count + 1));
    const attempt = launches.at(-1)!.env.CLAWTRATE_ATTEMPT!;
    mkdirSync(attempt);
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

describe.runIf(process.platform === "win32")("F-792: Windows install processes", () => {
  // Windows PowerShell runs only these locally authored stand-ins. No live download,
  // installed program or sign-in is used. Never relax the runner's execution policy.
  it("finds a program put in place by a real child under a temporary profile", async () => {
    const pc = computer("claude");
    writeFileSync(join(pc.home, "placeholder"), PROGRAM);
    pc.start.mockImplementation(spawnSetUpProgram);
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
  }, 30_000);

  it("treats a PowerShell policy refusal as a failed start and never retries it", async () => {
    const pc = computer("claude");
    pc.start.mockImplementation(spawnSetUpProgram);
    pc.fetch.mockResolvedValueOnce(
      script("throw [System.Management.Automation.PSSecurityException]::new('blocked')"),
    );
    expect(await pc.install()).toEqual(failure("cannot-start"));
    expect(pc.fetch).toHaveBeenCalledOnce();
    expect(pc.row()).toMatchObject({ state: "not-found", installing: false });
    expect(pc.attempts()).toEqual([]);
  }, 30_000);

  it("holds the lock in the interpreter, recovers after its crash and keeps the folder private", async () => {
    const first = computer("codex");
    const other = computer("codex", true, first.home);
    const reached = join(first.home, "running");
    const children: SetUpChild[] = [];
    first.start.mockImplementation((launch) => {
      const child = spawnSetUpProgram(launch);
      children.push(child);
      return child;
    });
    other.start.mockImplementation(spawnSetUpProgram);
    first.fetch.mockResolvedValueOnce(
      script(
        [
          "$ErrorActionPreference='Stop'",
          "$acl=([IO.DirectoryInfo]::new($PSScriptRoot)).GetAccessControl()",
          "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User",
          "$rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])",
          "if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid) {exit 1}",
          "if ($env:CODEX_NON_INTERACTIVE -ne '1' -or $env:EXAMPLE -or $env:CLAWTRATE_PROGRAM -or $env:NODE_OPTIONS) {exit 1}",
          "if ($env:TEMP -ne $PSScriptRoot -or $PWD.Path -ne $PSScriptRoot) {exit 1}",
          "[IO.File]::WriteAllText((Join-Path $env:USERPROFILE 'running'),'ready')",
          "Start-Sleep -Seconds 40",
        ].join("\n"),
      ),
    );
    const one = first.install();
    try {
      await vi.waitFor(() => expect(existsSync(reached)).toBe(true), { timeout: 15_000 });
      expect(await other.install()).toEqual(failure("busy"));
      expect(first.attempts()).toHaveLength(1);
    } finally {
      await children.at(-1)?.end();
    }
    expect(await one).toEqual(failure("cannot-start"));
    expect(first.attempts()).toEqual([]);
    expect(await other.install()).toEqual(failure("still-not-found"));
    expect(other.attempts()).toEqual([]);
  }, 50_000);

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
      });
      expect(launch.env).not.toHaveProperty("EXAMPLE");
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
        /iex|ExecutionPolicy|Unblock-File|Invoke-Expression|Start-Process/iu,
      );
      expect(readFileSync(join(folder, "install.ps1"), "utf8")).toBe("exit 0");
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
      [77, "cannot-start"],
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
    expect(folders.size).toBe(4);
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
    const pc = computer("codex");
    const pending = pc.install();
    await pc.prepare();
    await until(() => expect(pc.row().installing).toBe(true));
    pc.place();
    pc.look.mockRejectedValueOnce(Error("look failed"));
    pc.answer(0);
    expect(await pending).toEqual(failure("still-not-found"));
    expect(pc.attempts()).toEqual([]);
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
