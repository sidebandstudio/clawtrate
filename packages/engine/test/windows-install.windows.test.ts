// An agent's install on a real Windows PC, in its own Windows PowerShell, with local stand-in
// scripts in temporary profiles. No maker's installer is fetched or run, and no agent program
// runs: a script stands in for the installer, and Node, copied under the program's name, for what
// it installs. The PC's own policy is never changed. A case that needs one sets it for its own
// PowerShell alone (`PSExecutionPolicyPreference`, the process scope). A hosted runner has one set
// for the machine, so a PC where nobody set any, and one with each other scope set, are stood in for:
// `scopes` gives that one PowerShell, while it reads its policies, registry hives of the test's own
// in the place of the machine's and the person's. Elsewhere these cases are skipped; the engine's
// side of the same rules is checked with stand-ins in agents.test.ts.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { findClaude } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LOCK_BUSY, prepareAttempt, removeAttempt } from "../src/agents/install.ts";
import {
  closeFolderLaunch,
  installerSum,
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

/** What Windows PowerShell prints for `line`, run as the installer's is, with this PC's own policy. */
function shell({ installer }: ReturnType<typeof profile>, line: string, more = {}): string {
  const { stdout, stderr, status } = spawnSync(
    installer.powershell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", line],
    { env: { ...installer.env, ...more }, encoding: "utf8" },
  );
  expect(status, stderr).toBe(0);
  return stdout.trim();
}

const ELEVATED =
  "[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)";
let elevated: boolean | undefined;
/** Whether the tests run with administrator rights, as a hosted runner's do. */
const asAdministrator = (place: ReturnType<typeof profile>) =>
  (elevated ??= shell(place, ELEVATED) === "True");
/** The holder's refusal of administrator rights, its own line. */
const NO_ADMINISTRATOR = /^if \(\[Security\.Principal\.WindowsPrincipal\].*\n/mu;

/** Where a policy that lasts is kept, in the machine's hive and in the person's. */
const GROUP_POLICY = "Software\\Policies\\Microsoft\\Windows\\PowerShell";
const OWN_POLICY = "Software\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell";
const set = (hive: "$machine" | "$person", key: string, value = "'RemoteSigned'") =>
  `${hive}.CreateSubKey('${key}').SetValue('ExecutionPolicy',${value})`;

let hives = 0;
/**
 * PowerShell lines to run before the holder's: from when it reads its policies until it sets one,
 * this one process finds the test's own two hives, empty but for what `lines` puts in them, where
 * the machine's and the person's registry are (`RegOverridePredefKey`). The commands are still
 * Windows' own, called by their full names, and what the first says is left in `scopes.txt`.
 */
function scopes({ home }: ReturnType<typeof profile>, ...lines: string[]): string {
  hives += 1;
  const hive = (name: string) => join(home, `${name}-${hives}.dat`);
  const text = `
$t=[AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('Hives'),'Run').DefineDynamicModule('Hives').DefineType('Hives','Public, Class')
$t.DefinePInvokeMethod('RegLoadAppKeyW','advapi32.dll','Public, Static, PinvokeImpl','Standard',[Int32],[Type[]]@([String],[IntPtr].MakeByRefType(),[Int32],[Int32],[Int32]),'Winapi','Unicode').SetImplementationFlags('PreserveSig')
$t.DefinePInvokeMethod('RegOverridePredefKey','advapi32.dll','Public, Static, PinvokeImpl','Standard',[Int32],[Type[]]@([IntPtr],[IntPtr]),'Winapi','Unicode').SetImplementationFlags('PreserveSig')
$hives=$t.CreateType()
function Open-Hive($file) {
  $key=[IntPtr]::Zero
  $code=$hives::RegLoadAppKeyW($file,[ref]$key,0xF003F,0,0)
  if ($code -ne 0) {throw "no hive: $code"}
  [Microsoft.Win32.RegistryKey]::FromHandle([Microsoft.Win32.SafeHandles.SafeRegistryHandle]::new($key,$true))
}
$machine=Open-Hive '${hive("machine")}'
$person=Open-Hive '${hive("person")}'
${lines.join("\n")}
function Use-Hives($first,$second) {
  foreach ($each in @(-2147483646,$first),@(-2147483647,$second)) {
    $code=$hives::RegOverridePredefKey([IntPtr]::new($each[0]),$each[1])
    if ($code -ne 0) {throw "no stand-in: $code"}
  }
}
Import-Module Microsoft.PowerShell.Security
function Get-ExecutionPolicy {
  Use-Hives $machine.Handle.DangerousGetHandle() $person.Handle.DangerousGetHandle()
  $all=@(Microsoft.PowerShell.Security\\Get-ExecutionPolicy @args)
  [IO.File]::WriteAllText('${join(home, "scopes.txt")}',($all.ForEach({"$($_.Scope)=$($_.ExecutionPolicy)"}) -join ' '))
  $all
}
function Set-ExecutionPolicy {
  Use-Hives ([IntPtr]::Zero) ([IntPtr]::Zero)
  Microsoft.PowerShell.Security\\Set-ExecutionPolicy @args
}
`;
  const file = join(home, "scopes.ps1.txt");
  writeFileSync(file, text);
  return `Invoke-Expression ([IO.File]::ReadAllText('${file}'))`;
}
const NOTHING_SET =
  "MachinePolicy=Undefined UserPolicy=Undefined Process=Undefined CurrentUser=Undefined LocalMachine=Undefined";

/**
 * The holder for `agent` started on `script`, saved as an install saves it. `extra` goes in its
 * environment and `before` (`scopes`) runs first: stand-ins for the PC's policies, only where a
 * case says so. With administrator rights, as on a hosted runner, it runs without the one line
 * that refuses those, unless `whole`; a case below is of that line.
 */
async function holder(
  place: ReturnType<typeof profile>,
  agent: "claude" | "codex",
  script: string,
  options: {
    extra?: Record<string, string>;
    before?: string;
    marked?: boolean;
    sum?: string;
    whole?: true;
  } = {},
): Promise<{ child: SetUpChild; path: string }> {
  const bytes = new TextEncoder().encode(script);
  const path = await prepareAttempt(join(place.home, "installs"), agent, bytes, undefined, {
    name: WINDOWS_SCRIPT,
    close: async (folder) => {
      const closing = setUpStarter()(closeFolderLaunch(place.installer, folder));
      expect(await closing.exited).toMatchObject({ code: 0, started: true });
    },
    ...(options.marked === false ? {} : { zone: INTERNET_ZONE }),
  });
  const sum = options.sum ?? installerSum(bytes);
  const launch = windowsInstallLaunch(place.installer, agent, path, sum);
  let code = launch.args.at(-1)!;
  expect(code).toMatch(NO_ADMINISTRATOR);
  if (options.whole !== true && asAdministrator(place)) code = code.replace(NO_ADMINISTRATOR, "");
  if (options.before !== undefined) code = `${options.before}\n${code}`;
  const child = setUpStarter()({
    ...launch,
    args: [...launch.args.slice(0, -1), code],
    env: { ...launch.env, ...options.extra },
  });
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
        extra: { PSExecutionPolicyPreference: "Bypass" },
      });
      expect(await child.exited).toMatchObject({ code: 0, started: true });
      const names = readFileSync(join(place.home, "names.txt"), "utf8").toUpperCase().split(",");
      const allowed = [...Object.keys(place.installer.env), "PSEXECUTIONPOLICYPREFERENCE"];
      expect(
        names.filter((name) => !allowed.map((each) => each.toUpperCase()).includes(name)),
      ).toEqual([]);
      expect(names).not.toContain("CLAWTRATE_TEST_MARKER");
      expect(names.filter((name) => name.startsWith("CLAWTRATE_INSTALLER"))).toEqual([]);
      // The engine's own PATH lacks the folder, as it does before a restart.
      expect(place.env.Path.toLowerCase()).not.toContain(".local");
      expect(await findClaude(ownEnvironment(place.env, "win32", place.home))).toBe(
        join(place.home, ".local", "bin", "claude.exe"),
      );
    },
    SLOW,
  );

  it(
    "#2109: where no policy is set in any scope the marked script runs, nothing it starts is given a policy, and the PC's own policies and the mark stay as they were",
    async () => {
      const place = profile();
      const own =
        "(Get-ExecutionPolicy -List | ForEach-Object {$_.Scope,$_.ExecutionPolicy}) -join ' '";
      const before = shell(place, own);
      const script = [
        "param([string]$Target='latest')",
        `[IO.File]::WriteAllText("$env:USERPROFILE\\own.txt", ([Environment]::GetEnvironmentVariables().Keys -join ','))`,
        `& "$env:COMSPEC" /d /c "set > %USERPROFILE%\\child.txt"`,
      ].join("\n");
      const { child, path } = await holder(place, "claude", script, { before: scopes(place) });
      expect(await child.exited).toMatchObject({ code: 0, started: true });
      expect(readFileSync(join(place.home, "scopes.txt"), "utf8")).toBe(NOTHING_SET);
      for (const seen of ["own.txt", "child.txt"]) {
        const text = readFileSync(join(place.home, seen), "utf8").toUpperCase();
        expect(text, seen).toContain("USERPROFILE");
        expect(text, seen).not.toContain("PSEXECUTIONPOLICYPREFERENCE");
      }
      expect(readFileSync(`${path}:Zone.Identifier`, "utf8")).toBe(INTERNET_ZONE);
      expect(shell(place, own)).toBe(before);
      // Its own exit code still says it failed.
      const failed = await holder(place, "claude", "exit 3", { before: scopes(place) });
      expect((await failed.child.exited).code).toBe(1);
    },
    SLOW,
  );

  it(
    "#2109: a policy set in any one scope is obeyed: RemoteSigned refuses the marked script and Bypass runs it, and none is changed",
    async () => {
      const place = profile();
      const lasting = (value: string): [string, string[], Record<string, string>?][] => [
        ["MachinePolicy", [set("$machine", GROUP_POLICY, value)]],
        ["UserPolicy", [set("$person", GROUP_POLICY, value)]],
        ["CurrentUser", [set("$person", OWN_POLICY, value)]],
        ["LocalMachine", [set("$machine", OWN_POLICY, value)]],
      ];
      const cases = [
        ...lasting("'RemoteSigned'"),
        ["Process", [], { PSExecutionPolicyPreference: "RemoteSigned" }] as const,
        // One PowerShell calls unset, as it isn't text: it is there, so it isn't "nothing set".
        ["not text", [set("$machine", OWN_POLICY, "1")]] as const,
      ];
      for (const [scope, lines, extra] of cases) {
        const name = `${scope}.txt`;
        const { child } = await holder(place, "codex", leave(name), {
          before: scopes(place, ...lines),
          ...(extra === undefined ? {} : { extra }),
        });
        expect((await child.exited).code, scope).toBe(POLICY_REFUSED);
        expect(existsSync(join(place.home, name)), scope).toBe(false);
      }
      // PowerShell's own answer names the scope: the stand-ins are where it reads.
      for (const [scope, line] of [
        ["CurrentUser", set("$person", OWN_POLICY, "'Bypass'")],
        ["LocalMachine", set("$machine", OWN_POLICY, "'Bypass'")],
      ] as const) {
        const { child } = await holder(place, "codex", leave(`${scope}-runs.txt`), {
          before: scopes(place, line),
        });
        expect((await child.exited).code, scope).toBe(0);
        expect(existsSync(join(place.home, `${scope}-runs.txt`)), scope).toBe(true);
        expect(readFileSync(join(place.home, "scopes.txt"), "utf8")).toBe(
          NOTHING_SET.replace(`${scope}=Undefined`, `${scope}=Bypass`),
        );
      }
    },
    SLOW,
  );

  it(
    "#2109: a policy that can't be read counts as one that refuses: nothing runs",
    async () => {
      const place = profile();
      // A machine hive whose top key was deleted while open: Windows answers an error, not "none".
      const before = scopes(
        place,
        "$gone=$machine.CreateSubKey('gone')",
        "$machine.DeleteSubKey('gone')",
        "$machine=$gone",
      );
      const { child } = await holder(place, "claude", leave("unread.txt"), { before });
      expect((await child.exited).code).toBe(POLICY_REFUSED);
      expect(existsSync(join(place.home, "unread.txt"))).toBe(false);
    },
    SLOW,
  );

  it(
    "#2109: RemoteSigned refuses a marked script whose good signature is of a publisher the PC doesn't trust, as Codex's is",
    async () => {
      const place = profile();
      // Windows' own signed module, under the installer's name, for its bytes and signature alone.
      const signed = join(
        dirname(place.installer.powershell),
        ...["Modules", "PSDiagnostics", "PSDiagnostics.psm1"],
      );
      const text = readFileSync(signed, "utf8");
      const bytes = readFileSync(signed);
      expect(Buffer.from(text, "utf8").equals(bytes), "a module that is plain UTF-8").toBe(true);
      const { child, path } = await holder(place, "codex", text, {
        extra: { PSExecutionPolicyPreference: "RemoteSigned" },
      });
      expect(shell(place, `(Get-AuthenticodeSignature -LiteralPath '${path}').Status`)).toBe(
        "Valid",
      );
      expect((await child.exited).code).toBe(POLICY_REFUSED);
    },
    SLOW,
  );

  it(
    "#2109: runs only the very bytes that were fetched, and nobody can change, rename or delete the script while it runs",
    async () => {
      const place = profile();
      const other = await holder(place, "claude", leave("other.txt"), {
        before: scopes(place),
        sum: installerSum(new TextEncoder().encode("what was fetched")),
      });
      expect((await other.child.exited).code).toBe(NOT_HELD);
      expect(existsSync(join(place.home, "other.txt"))).toBe(false);

      const script = [
        leave("runs.txt"),
        `while (!(Test-Path "$env:USERPROFILE\\go.txt")) {Start-Sleep -Milliseconds 100}`,
      ].join("\n");
      const { child, path } = await holder(place, "claude", script, { before: scopes(place) });
      await until(() => expect(existsSync(join(place.home, "runs.txt"))).toBe(true));
      expect(() => appendFileSync(path, "more")).toThrow();
      expect(() => renameSync(path, `${path}.old`)).toThrow();
      expect(() => rmSync(path)).toThrow();
      expect(() => renameSync(dirname(path), `${dirname(path)}-moved`)).toThrow();
      expect(readFileSync(path, "utf8")).toBe(script);
      writeFileSync(join(place.home, "go.txt"), "");
      expect((await child.exited).code).toBe(0);
      // Ended, its folder goes.
      removeAttempt(path);
      expect(existsSync(dirname(path))).toBe(false);
    },
    SLOW,
  );

  it(
    "#2109: an attempt's folder in one that everyone may write to is its owner's alone to write to, and so is the script in it",
    async () => {
      const place = profile();
      const root = join(place.home, "installs");
      mkdirSync(root);
      const opened = spawnSync(place.installer.icacls, [root, "/grant", "*S-1-1-0:(OI)(CI)F"]);
      expect(opened.status).toBe(0);
      const { child, path } = await holder(place, "claude", leave("closed.txt"), {
        before: scopes(place),
      });
      const rights = (at: string) =>
        shell(
          place,
          `(Get-Acl -LiteralPath '${at}').GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]).ForEach({"$($_.IdentityReference)=$($_.FileSystemRights)"}) -join ';'`,
        )
          .split(";")
          .toSorted();
      // The control: the folder above lets everyone in.
      expect(rights(root).join()).toContain("S-1-1-0=FullControl");
      for (const at of [dirname(path), path])
        expect(rights(at), at).toEqual([
          "S-1-3-4=FullControl",
          "S-1-5-18=ReadAndExecute, Synchronize",
        ]);
      // It still runs there, for the person.
      expect((await child.exited).code).toBe(0);
      expect(existsSync(join(place.home, "closed.txt"))).toBe(true);
    },
    SLOW,
  );

  it(
    "#2109: with administrator rights it runs nothing",
    async () => {
      const place = profile();
      const { child } = await holder(place, "claude", leave("whole.txt"), {
        before: scopes(place),
        whole: true,
      });
      const admin = asAdministrator(place);
      expect((await child.exited).code).toBe(admin ? NOT_HELD : 0);
      expect(existsSync(join(place.home, "whole.txt"))).toBe(!admin);
    },
    SLOW,
  );

  it(
    "#2109: under a policy that refuses the saved script, ends with blocked-by-policy before a line of it runs; the same file without its mark runs under RemoteSigned",
    async () => {
      const place = profile();
      for (const policy of ["Restricted", "AllSigned", "RemoteSigned"]) {
        const { child } = await holder(place, "codex", leave(`${policy}.txt`), {
          extra: { PSExecutionPolicyPreference: policy },
        });
        expect((await child.exited).code, policy).toBe(POLICY_REFUSED);
        expect(existsSync(join(place.home, `${policy}.txt`)), policy).toBe(false);
      }
      // The control: RemoteSigned runs a local script, so the mark is what made it refuse.
      const { child, path } = await holder(place, "codex", leave("unmarked.txt"), {
        extra: { PSExecutionPolicyPreference: "RemoteSigned" },
        marked: false,
      });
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
        extra: { __PSLockdownPolicy: "4", PSExecutionPolicyPreference: "Bypass" },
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
          extra: { PSExecutionPolicyPreference: "Bypass" },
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
      const policy = { extra: { PSExecutionPolicyPreference: "Bypass" } };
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
