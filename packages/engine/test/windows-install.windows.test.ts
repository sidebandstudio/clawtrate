// An agent's install on a real Windows PC, in its own Windows PowerShell, with local stand-in
// scripts in temporary profiles. No maker's installer is fetched or run, and no agent program
// runs: a script stands in for the installer, and Node, copied under the program's name, for what
// it installs. The PC's own policy is never changed: a case that needs one sets it for its own
// PowerShell alone (`PSExecutionPolicyPreference`, the process scope). Elsewhere these cases are
// skipped; the engine's side of the same rules is checked with stand-ins in agents.test.ts.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { findClaude } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LOCK_BUSY, prepareAttempt } from "../src/agents/install.ts";
import {
  INTERNET_ZONE,
  NOT_HELD,
  POLICY_REFUSED,
  WINDOWS_SCRIPT,
  windowsInstaller,
  windowsInstallLaunch,
} from "../src/agents/install-windows.ts";
import { setUpStarter, type SetUpChild } from "../src/agents/setup.ts";
import { ownEnvironment } from "../src/real.ts";

/** PowerShell can take many seconds to start on a hosted runner. */
const SLOW = 120_000;
const until = (check: () => void) => vi.waitFor(check, { timeout: 60_000, interval: 50 });

/** A profile of its own, with the folders Windows gives one, and the engine's environment there. */
function profile() {
  const home = realpathSync.native(tempDir("win-install-"));
  const local = join(home, "AppData", "Local");
  mkdirSync(join(local, "Temp"), { recursive: true });
  const env = {
    Path: join(process.env.SystemRoot!, "System32"),
    SystemRoot: process.env.SystemRoot!,
    USERPROFILE: home,
    LOCALAPPDATA: local,
    CLAWTRATE_TEST_MARKER: "from-the-engine",
  };
  const installer = windowsInstaller(env, home, existsSync);
  expect(installer, "a temporary profile on a drive, and PowerShell").toBeDefined();
  return { home, env, installer: installer! };
}

/**
 * The holder for `agent` started on `script`, saved as an install saves it, with `extra` in its
 * environment: a stand-in for the PC's policy, only where a case says so.
 */
async function holder(
  place: ReturnType<typeof profile>,
  agent: "claude" | "codex",
  script: string,
  extra: Record<string, string> = {},
  marked = true,
): Promise<{ child: SetUpChild; path: string }> {
  const path = await prepareAttempt(
    join(place.home, "installs"),
    agent,
    new TextEncoder().encode(script),
    undefined,
    { name: WINDOWS_SCRIPT, ...(marked ? { zone: INTERNET_ZONE } : {}) },
  );
  const launch = windowsInstallLaunch(place.installer, agent, path);
  const child = setUpStarter()({ ...launch, env: { ...launch.env, ...extra } });
  onTestFinished(() => child.end());
  return { child, path };
}

/** A script line that leaves a file named `name` in the profile: proof that the script ran. */
const leave = (name: string) => `[IO.File]::WriteAllText("$env:USERPROFILE\\${name}", 'ran')`;
/** Whether a process is still there, asked without a signal. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.runIf(process.platform === "win32")("an install on a Windows PC", () => {
  it(
    "#2109: runs the saved script in Windows PowerShell with only its fixed variables, and a program it puts in the profile is found without a restart",
    async () => {
      const place = profile();
      // Node under Claude Code's name, where its maker's installer puts it. Nothing runs it.
      const script = [
        "$names=[Environment]::GetEnvironmentVariables().Keys -join ','",
        `[IO.File]::WriteAllText("$env:USERPROFILE\\names.txt", $names)`,
        `New-Item -ItemType Directory -Force "$env:USERPROFILE\\.local\\bin" | Out-Null`,
        `Copy-Item -LiteralPath '${process.execPath}' "$env:USERPROFILE\\.local\\bin\\claude.exe"`,
      ].join("\n");
      // This PC's policy may refuse a marked script: Bypass, for this PowerShell alone, lets the
      // case show what the script is given.
      const { child } = await holder(place, "claude", script, {
        PSExecutionPolicyPreference: "Bypass",
      });
      expect(await child.exited).toMatchObject({ code: 0, started: true });
      const names = readFileSync(join(place.home, "names.txt"), "utf8").toUpperCase().split(",");
      const allowed = [...Object.keys(place.installer.env), "PSEXECUTIONPOLICYPREFERENCE"];
      expect(
        names.filter((name) => !allowed.map((each) => each.toUpperCase()).includes(name)),
      ).toEqual([]);
      expect(names).not.toContain("CLAWTRATE_TEST_MARKER");
      expect(names).not.toContain("CLAWTRATE_INSTALLER");
      // The engine's own PATH lacks the folder, as it does before a restart.
      expect(place.env.Path.toLowerCase()).not.toContain(".local");
      expect(await findClaude(ownEnvironment(place.env, "win32", place.home))).toBe(
        join(place.home, ".local", "bin", "claude.exe"),
      );
    },
    SLOW,
  );

  it(
    "#2109: under a policy that refuses the saved script, ends with blocked-by-policy before a line of it runs; the same file without its mark runs under RemoteSigned",
    async () => {
      const place = profile();
      for (const policy of ["Restricted", "AllSigned", "RemoteSigned"]) {
        const { child } = await holder(place, "codex", leave(`${policy}.txt`), {
          PSExecutionPolicyPreference: policy,
        });
        expect((await child.exited).code, policy).toBe(POLICY_REFUSED);
        expect(existsSync(join(place.home, `${policy}.txt`)), policy).toBe(false);
      }
      // The control: RemoteSigned runs a local script, so the mark is what made it refuse.
      const { child, path } = await holder(
        place,
        "codex",
        leave("unmarked.txt"),
        { PSExecutionPolicyPreference: "RemoteSigned" },
        false,
      );
      expect(existsSync(`${path}:Zone.Identifier`)).toBe(false);
      expect((await child.exited).code).toBe(0);
      expect(existsSync(join(place.home, "unmarked.txt"))).toBe(true);
    },
    SLOW,
  );

  it(
    "#2109: a session a policy limits to constrained language ends with blocked-by-policy, and nothing runs",
    async () => {
      const place = profile();
      // The stand-in for that policy, proved first: it does limit a Windows PowerShell.
      const mode = spawnSync(
        place.installer.powershell,
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$ExecutionContext.SessionState.LanguageMode",
        ],
        { env: { ...place.installer.env, __PSLockdownPolicy: "4" }, encoding: "utf8" },
      );
      expect(mode.stdout.trim()).toBe("ConstrainedLanguage");
      const { child } = await holder(place, "claude", leave("limited.txt"), {
        __PSLockdownPolicy: "4",
        PSExecutionPolicyPreference: "Bypass",
      });
      expect((await child.exited).code).toBe(POLICY_REFUSED);
      expect(existsSync(join(place.home, "limited.txt"))).toBe(false);
    },
    SLOW,
  );

  it(
    "#2109: an error the script throws, a security one too, or its own exit code, ends it as failed, never as refused",
    async () => {
      const place = profile();
      for (const script of [
        "throw [Management.Automation.PSSecurityException]::new('a stand-in')",
        "Write-Error 'a stand-in' -ErrorAction Stop",
        "exit 3",
      ]) {
        const { child } = await holder(place, "claude", script, {
          PSExecutionPolicyPreference: "Bypass",
        });
        expect((await child.exited).code, script).toBe(1);
      }
      expect([POLICY_REFUSED, NOT_HELD, LOCK_BUSY]).not.toContain(1);
    },
    SLOW,
  );

  it(
    "#2109: ending the holder ends every process its installer started and nothing else, and a second one is busy, running nothing, while it holds",
    async () => {
      const place = profile();
      const ping = join(process.env.SystemRoot!, "System32", "PING.EXE");
      const script = [
        `$p=Start-Process -FilePath '${ping}' -ArgumentList '-n','600','127.0.0.1' -WindowStyle Hidden -PassThru`,
        `[IO.File]::WriteAllText("$env:USERPROFILE\\child.txt", [string]$p.Id)`,
        "Start-Sleep -Seconds 600",
      ].join("\n");
      const policy = { PSExecutionPolicyPreference: "Bypass" };
      const first = await holder(place, "codex", script, policy);
      const childFile = join(place.home, "child.txt");
      await until(() => expect(existsSync(childFile)).toBe(true));
      const started = Number(readFileSync(childFile, "utf8"));
      expect(alive(started)).toBe(true);
      // A program of the test's own, started outside the install: it must outlive it.
      const own = setUpStarter()({
        command: ping,
        args: ["-n", "600", "127.0.0.1"],
        env: {},
        cwd: place.home,
      });
      onTestFinished(() => own.end());
      expect(await own.started).toBe(true);
      // While the first holds the install, another of the same agent runs nothing.
      const second = await holder(place, "codex", leave("second.txt"), policy);
      expect((await second.child.exited).code).toBe(LOCK_BUSY);
      expect(existsSync(join(place.home, "second.txt"))).toBe(false);
      await first.child.end();
      await until(() => expect(alive(started)).toBe(false));
      const ownEnd = await Promise.race([
        own.exited,
        new Promise((wake) => setTimeout(wake, 2_000, "running")),
      ]);
      expect(ownEnd).toBe("running");
      // Once it has ended, the next one holds the install and runs.
      rmSync(childFile);
      const third = await holder(place, "codex", leave("third.txt"), policy);
      expect((await third.child.exited).code).toBe(0);
      expect(existsSync(join(place.home, "third.txt"))).toBe(true);
    },
    SLOW,
  );
});
