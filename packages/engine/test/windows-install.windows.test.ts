// An agent's install on a real Windows PC, in its own Windows PowerShell, with local stand-in
// scripts in temporary profiles. No maker's installer is fetched or run, and no agent program
// runs: a script stands in for the installer, and Node, copied under the program's name, for what
// it installs. The PC's own policy is never changed. A case that needs one sets it for its own
// PowerShell alone (`PSExecutionPolicyPreference`, the process scope). A hosted runner has one set
// for the machine, so a PC where nobody set any, and one with each other scope set, are stood in for:
// `scopes` gives that one PowerShell, while it reads its policies, registry hives of the test's own
// in the place of the machine's and the person's. In a profile that no PowerShell ran in before, one
// took about 22 seconds here on a hosted runner, two at once 25 and four at once about 40. So the
// cases run side by side, each with a profile, hives and a lock of its own. The one that counts
// processes and needs the lock an install really takes runs alone, last. Elsewhere these cases are
// skipped; the engine's side of the same rules is checked with stand-ins in agents.test.ts.
import { execFile, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { findClaude } from "@clawtrate/agents";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LOCK_BUSY, prepareAttempt, removeAttempt } from "../src/agents/install.ts";
import {
  closeFolderLaunch,
  AS_ADMINISTRATOR,
  holderCode,
  installerSum,
  INSTALLER_FAILED,
  INTERNET_ZONE,
  NOT_HELD,
  PATH_REFUSED,
  POLICY_REFUSED,
  settlePathLaunch,
  WINDOWS_PATH_KEPT,
  WINDOWS_SCRIPT,
  windowsInstaller,
  windowsInstallLaunch,
} from "../src/agents/install-windows.ts";
import { setUpStarter, type SetUpChild } from "../src/agents/setup.ts";
import { ownEnvironment } from "../src/real.ts";

/** PowerShell can take many seconds to start on a hosted runner, more with others beside it. */
const SLOW = 300_000;
const until = (check: () => void) => vi.waitFor(check, { timeout: 180_000, interval: 50 });

/** The cases run side by side, up to five at once, as Vitest has it. */
const TOGETHER = { concurrent: true };

/** The file's own folder. The profiles are in it, as a case that ends takes no other's with it. */
let root = "";
/** What the cases started, ended with the file. */
const children: SetUpChild[] = [];

/** `text` as a string in PowerShell's own text, where a typographic quote ends one as well. */
const ps = (text: string) => `'${text.replaceAll(/['\u2018-\u201b]/gu, "$&$&")}'`;

/**
 * A profile of its own, an apostrophe in its name as in O'Brien's, with the folders Windows gives
 * one, and the engine's environment there.
 */
function profile() {
  const home = realpathSync.native(mkdtempSync(join(root, "o'brien-")));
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

const system = (program: string) => join(process.env.SystemRoot!, "System32", program);
/** What one of Windows' own programs prints. */
const printed = (program: string, ...args: string[]) =>
  spawnSync(system(program), args, { encoding: "utf8" }).stdout;

/** Whether the tests run with administrator rights, as a hosted runner's do: at the high level. */
const asAdministrator = () =>
  /S-1-16-(?:12288|16384)\b/u.test(printed("whoami.exe", "/groups", "/fo", "csv", "/nh"));
/** The holder's refusal of administrator rights, its own line. */
const NO_ADMINISTRATOR = /^if \(\[Security\.Principal\.WindowsPrincipal\].*\n/mu;

/** Where a policy that lasts is kept, in the machine's hive and in the person's. */
const GROUP_POLICY = "Software\\Policies\\Microsoft\\Windows\\PowerShell";
const OWN_POLICY = "Software\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell";
const set = (hive: "$machine" | "$person", key: string, value: string) =>
  `$key=${hive}.CreateSubKey('${key}'); $key.SetValue('ExecutionPolicy',${value})` +
  // A group policy says beside it that it is on; PowerShell passes over one that doesn't.
  (key === GROUP_POLICY ? "; $key.SetValue('EnableScripts',1)" : "");
/** The PC's own lasting policies, as its registry has them. */
const policies = () =>
  ["HKLM", "HKCU"]
    .flatMap((hive) => [GROUP_POLICY, OWN_POLICY].map((key) => `${hive}\\${key}`))
    .map((key) => printed("reg.exe", "query", key))
    .join("\n");

/** `Open-Hive`: the root of a registry hive kept in a file of the test's own, made when missing. */
const HIVES = `
$t=[AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('Hives'),'Run').DefineDynamicModule('Hives').DefineType('Hives','Public, Class')
$t.DefinePInvokeMethod('RegLoadAppKeyW','advapi32.dll','Public, Static, PinvokeImpl','Standard',[Int32],[Type[]]@([String],[IntPtr].MakeByRefType(),[Int32],[Int32],[Int32]),'Winapi','Unicode').SetImplementationFlags('PreserveSig')
$t.DefinePInvokeMethod('RegOverridePredefKey','advapi32.dll','Public, Static, PinvokeImpl','Standard',[Int32],[Type[]]@([IntPtr],[IntPtr]),'Winapi','Unicode').SetImplementationFlags('PreserveSig')
$hives=$t.CreateType()
function Open-Hive($file) {
  $key=[IntPtr]::Zero
  # A PowerShell that just ended may hold it for a moment more (32).
  for ($try=0; ($code=$hives::RegLoadAppKeyW($file,[ref]$key,0xF003F,0,0)) -eq 32 -and $try -lt 50; $try++) {
    [Threading.Thread]::Sleep(100)
  }
  if ($code -ne 0) {throw "no hive: $code"}
  [Microsoft.Win32.RegistryKey]::FromHandle([Microsoft.Win32.SafeHandles.SafeRegistryHandle]::new($key,$true))
}
`;
/**
 * Runs the PowerShell text in `file`. No command of a module does it (`Invoke-Expression` would):
 * a profile that no PowerShell ran in before has no list of them, and making it takes long.
 */
const saved = (file: string) => `. ([scriptblock]::Create([IO.File]::ReadAllText(${ps(file)})))`;
/** The holder's two modules by their names, so that it needn't look for them. */
const MODULES = "Import-Module Microsoft.PowerShell.Management,Microsoft.PowerShell.Security";

/** A registry stood in for: the lines that do it, what PowerShell read there, and its two hives. */
interface Scopes {
  before: string;
  said: () => string;
  hives: readonly [machine: string, person: string];
}
let made = 0;
/**
 * PowerShell lines to run before the holder's: from when it reads its policies until it sets one,
 * this one process finds the test's own two hives, empty but for what `lines` puts in them, where
 * the machine's and the person's registry are (`RegOverridePredefKey`). The person's stays until it
 * ends, so nothing of it reaches the real one, whose PATH Codex's holder adds to. The commands are still
 * Windows' own, called by their full names, and what the first says is kept. PowerShell remembers a
 * group policy it read as it started; its own switch for tests makes it read again.
 */
function scopes({ home }: ReturnType<typeof profile>, ...lines: string[]): Scopes {
  made += 1;
  const own = (name: string) => join(home, `${name}-${made}`);
  const hives = [own("machine.dat"), own("person.dat")] as const;
  const said = own("scopes.txt");
  const text = `
${HIVES}
[Management.Automation.Internal.InternalTestHooks]::SetTestHook('BypassGroupPolicyCaching',$true)
$machine=Open-Hive ${ps(hives[0])}
$person=Open-Hive ${ps(hives[1])}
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
  [IO.File]::WriteAllText(${ps(said)},($all.ForEach({"$($_.Scope)=$($_.ExecutionPolicy)"}) -join ' '))
  $all
}
function Set-ExecutionPolicy {
  Use-Hives ([IntPtr]::Zero) $person.Handle.DangerousGetHandle()
  Microsoft.PowerShell.Security\\Set-ExecutionPolicy @args
}
`;
  const file = own("scopes.ps1.txt");
  writeFileSync(file, text);
  return {
    before: saved(file),
    said: () => readFileSync(said, "utf8"),
    hives,
  };
}

/** What Windows PowerShell prints for the lines in `file`; it throws where they fail. */
async function run({ installer }: ReturnType<typeof profile>, file: string): Promise<string> {
  const running = promisify(execFile)(
    installer.powershell,
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", saved(file)],
    { env: { ...installer.env }, encoding: "utf8" },
  );
  running.child.stdin?.end();
  return (await running).stdout;
}

/** Every policy each of `given`'s hives holds, once the PowerShell that used them has ended. */
async function kept(
  place: ReturnType<typeof profile>,
  given: readonly Scopes[],
): Promise<string[]> {
  const line = `
${HIVES}
foreach ($file in ${given.flatMap(({ hives }) => hives.map(ps)).join(",")}) {
  $hive=Open-Hive $file
  @(foreach ($at in '${GROUP_POLICY}','${OWN_POLICY}') {
    $key=$hive.OpenSubKey($at)
    if ($key) {
      $names=$key.GetValueNames()
      [Array]::Sort($names)
      foreach ($name in $names) {"$name=$($key.GetValue($name))"}
    }
  }) -join ' '
}`;
  const file = join(place.home, "kept.ps1.txt");
  writeFileSync(file, line);
  const rows = (await run(place, file)).trimEnd().split(/\r?\n/u);
  return given.map((_, at) => `${rows[at * 2]}|${rows[at * 2 + 1] ?? ""}`);
}
const NOTHING_SET =
  "MachinePolicy=Undefined UserPolicy=Undefined Process=Undefined CurrentUser=Undefined LocalMachine=Undefined";

/** How many locks of the tests' own were taken. */
let locks = 0;
/** The engine's `code` with a lock of its own, `lock` once more or a new one. */
const ownLock = (code: string, lock = ++locks) => {
  const name = "Clawtrate.install.";
  expect(code.split(name)).toHaveLength(2);
  return { code: code.replace(name, `${name}${lock}.`), lock };
};
/**
 * The holder for `agent` started on `script`, its text or its very bytes, saved as an install
 * saves it. `extra` goes in its environment and `before` (`scopes`) runs first: stand-ins for the
 * PC's policies, only where a case says so. With administrator rights, as on a hosted runner, it
 * runs without the one line that refuses those, unless `whole`; a case below is of that line. Its
 * lock is one of its own, so that others run at the same time, unless `alone`. `cold`: PowerShell
 * looks for the holder's modules itself, as it does in an install.
 */
async function holder(
  place: ReturnType<typeof profile>,
  agent: "claude" | "codex",
  script: string | Uint8Array,
  options: {
    extra?: Record<string, string>;
    before?: string;
    marked?: boolean;
    sum?: string;
    whole?: true;
    alone?: true;
    cold?: true;
  } = {},
): Promise<{ child: SetUpChild; path: string; lock: number }> {
  const bytes = typeof script === "string" ? new TextEncoder().encode(script) : script;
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
  if (options.whole !== true && asAdministrator()) code = code.replace(NO_ADMINISTRATOR, "");
  let lock = 0;
  if (!options.alone) ({ code, lock } = ownLock(code));
  if (options.before !== undefined) code = `${options.before}\n${code}`;
  if (!options.cold) code = `${MODULES}\n${code}`;
  const child = setUpStarter()({
    ...launch,
    args: [...launch.args.slice(0, -1), code],
    env: { ...launch.env, ...options.extra },
  });
  children.push(child);
  return { child, path, lock };
}

/**
 * What Codex's script does with the person's PATH, in the same .NET calls: read with its variables
 * filled in, and written back whole as plain text unless its folder is on it. `$case` may ask for
 * the write although it is.
 */
const CODEX_PATH = `
$folder=Join-Path $env:LOCALAPPDATA 'Programs\\OpenAI\\Codex\\bin'
$user=[Environment]::GetEnvironmentVariable('Path','User')
$on=@("$user".Split(';') | Where-Object {$_.TrimEnd('\\') -ieq $folder}).Count -gt 0
if ($on -and $case.does.rewrites) {[Environment]::SetEnvironmentVariable('Path',$user,'User')}
if (!$on) {[Environment]::SetEnvironmentVariable('Path',$(if ($user) {"$folder;$user"} else {$folder}),'User')}
`;

/** Ends it before anything may write, unless what .NET reads as the person's is a stand-in. */
const ONLY_STAND_IN =
  "if ([Environment]::GetEnvironmentVariable('STAND_IN','User') -ne 'yes') {throw 'no stand-in'}";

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

describe.runIf(process.platform === "win32")("an install on a Windows PC", TOGETHER, () => {
  beforeAll(() => {
    root = tempDir("win-install-");
  });
  afterAll(() => Promise.all(children.map((child) => child.end())));

  it(
    "#2109: runs the saved script in Windows PowerShell with only its fixed variables, waits for the programs it starts, and one it puts in the profile is found without a restart",
    async () => {
      const place = profile();
      // As the makers' scripts do: a program by its name alone, then one by its full path, which
      // takes a few seconds and ends with a code the script has to see. Last, Node under Claude
      // Code's name, where its maker's installer puts it. Nothing runs it.
      const script = [
        "$ErrorActionPreference='Stop'",
        "$names=[Environment]::GetEnvironmentVariables().Keys -join ','",
        `[IO.File]::WriteAllText("$env:USERPROFILE\\names.txt", $names)`,
        "tar --version | Out-Null",
        "$byName=$LASTEXITCODE",
        "$from=[DateTime]::UtcNow",
        `& "$env:COMSPEC" /d /c "PING.EXE -n 4 127.0.0.1 > nul & exit 7"`,
        "$took=([DateTime]::UtcNow-$from).TotalSeconds -ge 2",
        `[IO.File]::WriteAllText("$env:USERPROFILE\\ran.txt", "$byName $LASTEXITCODE $took")`,
        `New-Item -ItemType Directory -Force "$env:USERPROFILE\\.local\\bin" | Out-Null`,
        `Copy-Item -LiteralPath ${ps(process.execPath)} "$env:USERPROFILE\\.local\\bin\\claude.exe"`,
        "exit 0",
      ].join("\n");
      // This PC's policy may refuse a marked script: Bypass, for this PowerShell alone, lets the
      // case show what the script is given.
      const { child } = await holder(place, "claude", script, {
        extra: { PSExecutionPolicyPreference: "Bypass" },
        cold: true,
      });
      expect(await child.exited).toMatchObject({ code: 0, started: true });
      const names = readFileSync(join(place.home, "names.txt"), "utf8").toUpperCase().split(",");
      const allowed = [...Object.keys(place.installer.env), "PSEXECUTIONPOLICYPREFERENCE"];
      expect(
        names.filter((name) => !allowed.map((each) => each.toUpperCase()).includes(name)),
      ).toEqual([]);
      expect(names).not.toContain("CLAWTRATE_TEST_MARKER");
      expect(names.filter((name) => name.startsWith("CLAWTRATE_INSTALLER"))).toEqual([]);
      expect(readFileSync(join(place.home, "ran.txt"), "utf8")).toBe("0 7 True");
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
      const own = policies();
      const none = scopes(place);
      const script = [
        "param([string]$Target='latest')",
        `[IO.File]::WriteAllText("$env:USERPROFILE\\own.txt", ([Environment]::GetEnvironmentVariables().Keys -join ','))`,
        `& "$env:COMSPEC" /d /c "set > %USERPROFILE%\\child.txt"`,
      ].join("\n");
      const { child, path } = await holder(place, "claude", script, { before: none.before });
      expect(await child.exited).toMatchObject({ code: 0, started: true });
      expect(none.said()).toBe(NOTHING_SET);
      for (const seen of ["own.txt", "child.txt"]) {
        const text = readFileSync(join(place.home, seen), "utf8").toUpperCase();
        expect(text, seen).toContain("USERPROFILE");
        expect(text, seen).not.toContain("PSEXECUTIONPOLICYPREFERENCE");
      }
      expect(readFileSync(`${path}:Zone.Identifier`, "utf8")).toBe(INTERNET_ZONE);
      expect(policies()).toBe(own);
    },
    SLOW,
  );

  it(
    "#2109: a policy that refuses, set for the PC or the person or by a group policy of either, is obeyed: nothing runs and it stays as it was",
    async () => {
      const place = profile();
      const own = policies();
      const cases = [
        ["MachinePolicy", "RemoteSigned", "$machine", GROUP_POLICY],
        ["UserPolicy", "AllSigned", "$person", GROUP_POLICY],
        ["CurrentUser", "Restricted", "$person", OWN_POLICY],
        ["LocalMachine", "RemoteSigned", "$machine", OWN_POLICY],
      ] as const;
      const given = cases.map(([, policy, hive, key]) =>
        scopes(place, set(hive, key, `'${policy}'`)),
      );
      const ends = await Promise.all(
        cases.map(async ([scope], at) => {
          const { child } = await holder(place, "claude", leave(`${scope}.txt`), {
            before: given[at]!.before,
          });
          return (await child.exited).code;
        }),
      );
      expect(ends).toEqual(cases.map(() => POLICY_REFUSED));
      for (const [at, [scope, policy]] of cases.entries()) {
        // PowerShell's own answer names the scope: the stand-in is where it reads.
        expect(given[at]!.said()).toBe(
          NOTHING_SET.replace(`${scope}=Undefined`, `${scope}=${policy}`),
        );
        expect(existsSync(join(place.home, `${scope}.txt`)), scope).toBe(false);
      }
      expect(await kept(place, given)).toEqual(
        cases.map(([, policy, hive, key]) => {
          const value = `${key === GROUP_POLICY ? "EnableScripts=1 " : ""}ExecutionPolicy=${policy}`;
          return hive === "$machine" ? `${value}|` : `|${value}`;
        }),
      );
      expect(policies()).toBe(own);
    },
    SLOW,
  );

  it(
    "#2109: a group policy that lets scripts run lets this one, with no policy of the engine's; one that isn't text is still one set",
    async () => {
      const place = profile();
      const group = scopes(place, set("$machine", GROUP_POLICY, "'Bypass'"));
      // PowerShell calls this one unset, as it isn't text: it is there, so it isn't "nothing set".
      const odd = scopes(place, set("$machine", OWN_POLICY, "1"));
      const policy = `[IO.File]::WriteAllText("$env:USERPROFILE\\group.txt", "[$env:PSExecutionPolicyPreference]")`;
      const [runs, refused] = await Promise.all([
        holder(place, "claude", policy, { before: group.before }),
        holder(place, "claude", leave("odd.txt"), { before: odd.before }),
      ]);
      expect((await runs.child.exited).code).toBe(0);
      expect(group.said()).toBe(
        NOTHING_SET.replace("MachinePolicy=Undefined", "MachinePolicy=Bypass"),
      );
      expect(readFileSync(join(place.home, "group.txt"), "utf8")).toBe("[]");
      expect((await refused.child.exited).code).toBe(POLICY_REFUSED);
      expect(odd.said()).toBe(NOTHING_SET);
      expect(existsSync(join(place.home, "odd.txt"))).toBe(false);
    },
    SLOW,
  );

  it(
    "#2109: a policy that can't be read counts as one that refuses: nothing runs",
    async () => {
      const place = profile();
      // A machine hive whose top key was deleted while open: Windows answers an error, not "none".
      const { before } = scopes(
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
      // A small module of Microsoft's, byte for byte, for the signature it carries itself: all it
      // does is define functions. Windows signs most of its own only in its catalogs, and to
      // PowerShell's policy those aren't signed. The one that comes with PowerShell 7 is.
      const modules = [
        ["PowerShell", "7", "Modules", "PSReadLine", "PSReadLine.psm1"],
        ["PowerShell", "7", "Modules", "Microsoft.PowerShell.Archive"],
        ["WindowsPowerShell", "Modules", "PSReadLine"],
        ["WindowsPowerShell", "Modules", "PackageManagement"],
      ].flatMap((parts) => {
        const at = join(process.env.ProgramFiles!, ...parts);
        if (!existsSync(at)) return [];
        if (at.endsWith(".psm1")) return [at];
        return readdirSync(at, { recursive: true, encoding: "utf8" })
          .filter((name) => name.endsWith(".psm1"))
          .map((name) => join(at, name));
      });
      const module = modules.find((at) =>
        readFileSync(at, "latin1").replaceAll("\0", "").includes("# SIG # Begin signature block"),
      );
      if (module === undefined)
        throw new Error(
          `none of these carries a signature, so this case can't tell: ${modules.join(", ")}`,
        );
      const bytes = readFileSync(module);
      const extra = { PSExecutionPolicyPreference: "RemoteSigned" };
      const signature = join(place.home, "signature.txt");
      const reason = join(place.home, "reason.txt");
      // What Windows says of the saved script, and whether the PC trusts who signed it. Then why
      // PowerShell itself refuses it: Windows also finds a signature in its catalogs, where
      // PowerShell's policy doesn't look.
      const before = `
$signature=Get-AuthenticodeSignature -LiteralPath $env:CLAWTRATE_INSTALLER
$trusted=@(foreach ($at in 'CurrentUser','LocalMachine') {
  $store=[Security.Cryptography.X509Certificates.X509Store]::new('TrustedPublisher',$at)
  $store.Open('ReadOnly')
  foreach ($each in $store.Certificates) {$each.Thumbprint}
  $store.Close()
}) -contains $signature.SignerCertificate.Thumbprint
[IO.File]::WriteAllText(${ps(signature)},"$($signature.Status), trusted: $trusted")
$why=try {$null=& $env:CLAWTRATE_INSTALLER; 'ran'} catch {
  $inner=$_.Exception.InnerException
  "$($_.Exception.GetType().Name), $(if ($inner) {$inner.GetType().Name} else {'nothing'}): $($_.Exception.Message)"
}
[IO.File]::WriteAllText(${ps(reason)},$why)`;
      const [refused, control] = await Promise.all([
        holder(place, "claude", bytes, { extra, before }),
        // The control: the same bytes without the mark pass everything else the holder asks.
        holder(place, "claude", bytes, { extra, marked: false }),
      ]);
      const [end, ran] = [await refused.child.exited, await control.child.exited];
      expect(
        readFileSync(signature, "utf8"),
        `${module} is no script with a good signature of a publisher this PC doesn't trust, so this case can't tell`,
      ).toBe("Valid, trusted: False");
      // For a script it takes as not signed, that is UnauthorizedAccessException. For a publisher
      // it doesn't trust it asks the person, which this session can't.
      expect(readFileSync(reason, "utf8")).toMatch(
        /^PSSecurityException, (?!UnauthorizedAccessException|nothing)\w+: /u,
      );
      expect(end.code).toBe(POLICY_REFUSED);
      expect([0, INSTALLER_FAILED]).toContain(ran.code);
    },
    SLOW,
  );

  it(
    "#2109: runs only the very bytes that were fetched",
    async () => {
      const place = profile();
      const { child } = await holder(place, "claude", leave("other.txt"), {
        before: scopes(place).before,
        sum: installerSum(new TextEncoder().encode("what was fetched")),
      });
      expect((await child.exited).code).toBe(NOT_HELD);
      expect(existsSync(join(place.home, "other.txt"))).toBe(false);
    },
    SLOW,
  );

  it(
    "#2109: an attempt's folder in one that everyone may write to is its owner's alone to write to, and nobody can change, rename or delete the script while it runs",
    async () => {
      const place = profile();
      const root = join(place.home, "installs");
      mkdirSync(root);
      const opened = spawnSync(place.installer.icacls, [root, "/grant", "*S-1-1-0:(OI)(CI)F"]);
      expect(opened.status).toBe(0);
      // The script says who may do what with its own file, its folder and the one above.
      const script = [
        "$rights=foreach ($at in $PSCommandPath,$PSScriptRoot,(Split-Path $PSScriptRoot)) {",
        "(Get-Acl -LiteralPath $at).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]).ForEach({",
        `"$($_.IdentityReference)=$($_.FileSystemRights)"}) -join ';'}`,
        `[IO.File]::WriteAllLines("$env:USERPROFILE\\rights.txt", [string[]]$rights)`,
        leave("runs.txt"),
        `while (!(Test-Path "$env:USERPROFILE\\go.txt")) {[Threading.Thread]::Sleep(100)}`,
      ].join("\n");
      const { child, path } = await holder(place, "claude", script, {
        before: scopes(place).before,
      });
      await until(() => expect(existsSync(join(place.home, "runs.txt"))).toBe(true));
      const [file, folder, above] = readFileSync(join(place.home, "rights.txt"), "utf8")
        .split(/\r?\n/u)
        .map((each) => each.split(";").toSorted());
      for (const each of [file, folder])
        expect(each).toEqual(["S-1-3-4=FullControl", "S-1-5-18=ReadAndExecute, Synchronize"]);
      // The control: the folder above lets everyone in.
      expect(above).toContain("S-1-1-0=FullControl");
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
    "#2109: with administrator rights it runs nothing, and says that is why",
    async () => {
      const place = profile();
      const { child } = await holder(place, "claude", leave("whole.txt"), {
        before: scopes(place).before,
        whole: true,
      });
      const admin = asAdministrator();
      expect((await child.exited).code).toBe(admin ? AS_ADMINISTRATOR : 0);
      expect(existsSync(join(place.home, "whole.txt"))).toBe(!admin);
    },
    SLOW,
  );

  it(
    "#2109: under a policy that refuses the saved script, ends with blocked-by-policy before a line of it runs; the same file without its mark runs under RemoteSigned",
    async () => {
      const place = profile();
      const extra = { PSExecutionPolicyPreference: "RemoteSigned" };
      const [refused, control] = await Promise.all([
        holder(place, "claude", leave("marked.txt"), { extra }),
        // The control: RemoteSigned runs a local script, so the mark is what made it refuse.
        holder(place, "claude", leave("unmarked.txt"), { extra, marked: false }),
      ]);
      expect((await refused.child.exited).code).toBe(POLICY_REFUSED);
      expect(existsSync(join(place.home, "marked.txt"))).toBe(false);
      expect(existsSync(`${control.path}:Zone.Identifier`)).toBe(false);
      expect((await control.child.exited).code).toBe(0);
      expect(existsSync(join(place.home, "unmarked.txt"))).toBe(true);
    },
    SLOW,
  );

  it(
    "#2109: a session a policy limits to constrained language ends with blocked-by-policy, and nothing runs",
    async () => {
      const place = profile();
      // The stand-in for that policy: the session limits itself, before the holder's first line.
      const { child } = await holder(place, "claude", leave("limited.txt"), {
        extra: { PSExecutionPolicyPreference: "Bypass" },
        before: "$ExecutionContext.SessionState.LanguageMode='ConstrainedLanguage'",
        cold: true,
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
      const [thrown, own] = await Promise.all([
        holder(
          place,
          "claude",
          "throw [Management.Automation.PSSecurityException]::new('a stand-in')",
          { extra: { PSExecutionPolicyPreference: "Bypass" } },
        ),
        holder(place, "claude", "exit 3", { before: scopes(place).before }),
      ]);
      expect((await thrown.child.exited).code).toBe(INSTALLER_FAILED);
      expect((await own.child.exited).code).toBe(INSTALLER_FAILED);
    },
    SLOW,
  );

  it(
    "#2109: the person's own PATH comes out of Codex's install as it was stored, with Codex's folder in front, and as it was after one that failed; what else changed it meanwhile stays",
    async () => {
      const place = profile();
      const bin = join(place.env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin");
      // An empty entry, a variable nobody has set, other letters, and a character that sorts as none.
      const own =
        "%USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps;%PNPM_HOME%;;C:\\Tools\\\\;%NOPE%\\x;D:\\Zubehör\\日本;C:\\a|b\u00ad";
      const filled = own.replace("%USERPROFILE%", place.home);
      const long = (length: number) =>
        "C:\\some folder\\bin;%NOPE%\\x;".repeat(1200).slice(0, length);
      const other = ";E:\\other\\%NEW%";
      const X = "ExpandString";
      interface Case {
        /** The PATH before, its kind empty where there is none. */
        was: [text: string, kind: string];
        /** What the stand-in does: puts the program in the folder, writes the PATH back filled in
         * although the folder is on it, or puts another in its place. */
        does?: { program?: true; rewrites?: true; replaces?: string };
        /** What another program adds to the PATH while it runs. */
        other?: string;
        /** What a person edits meanwhile: a text in place of another, or the value's kind. */
        edits?: [from: string, to: string];
        repairs?: true;
        /** Windows refuses the engine's write, just as the person adds the folder themselves. */
        denied?: true;
        /** The install fails while another copy's holds the lock and puts the program there. */
        busy?: true;
        /** The local application data's folder ends in a backslash. */
        slash?: true;
        /** Without the engine's two steps: the stand-in alone. */
        alone?: true;
        ends: [text: string, kind: string];
        /** The codes of the two steps, the first only where it ended the install. */
        how: string;
      }
      const program = { program: true } as const;
      const cases: Record<string, Case> = {
        installed: { was: [own, X], does: program, ends: [`${bin};${own}`, X], how: "0" },
        failed: { was: [own, X], ends: [own, X], how: "0" },
        long: { was: [long(3000), X], does: program, ends: [`${bin};${long(3000)}`, X], how: "0" },
        "near Windows' limit": {
          ...{ was: [long(32_000), X], does: program },
          ...{ ends: [`${bin};${long(32_000)}`, X], how: "0" },
        },
        "too long once added to": {
          ...{ was: [long(32_760), X], does: program, ends: [long(32_760), X], how: "81" },
        },
        "not text": { was: ["5", "DWord"], does: program, ends: ["5", "DWord"], how: "81" },
        // Nothing was added, so the folder on it now is the person's, and stays.
        "can't be written": { was: [own, X], denied: true, ends: [`${bin};${own}`, X], how: "81" },
        // The folder is the other's too by now, and Codex is in it: it stays.
        "failed, another copy's runs": {
          ...{ was: [own, X], busy: true, ends: [`${bin};${own}`, X], how: "0" },
        },
        "none before": { was: ["", ""], does: program, ends: [bin, X], how: "0" },
        "none before, failed": { was: ["", ""], ends: ["", ""], how: "0" },
        "plain text": {
          ...{ was: ["C:\\a;%B%", "String"], does: program },
          ...{ ends: [`${bin};C:\\a;%B%`, "String"], how: "0" },
        },
        "there before": {
          ...{ was: [`${own};${bin}\\`, X], does: program, ends: [`${own};${bin}\\`, X], how: "0" },
        },
        "there before, failed": { was: [`${bin};${own}`, X], ends: [`${bin};${own}`, X], how: "0" },
        "there by a variable": {
          was: ["%LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin;%NOPE%", X],
          does: program,
          ends: ["%LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin;%NOPE%", X],
          how: "0",
        },
        "written back filled in": {
          was: [own, X],
          does: { program: true, rewrites: true },
          ends: [`${bin};${own}`, X],
          how: "0",
        },
        "written back filled in, failed": {
          ...{ was: [own, X], does: { rewrites: true }, ends: [own, X], how: "0" },
        },
        "replaced by the installer": {
          was: [own, X],
          does: { program: true, replaces: "C:\\only" },
          ends: ["C:\\only", "String"],
          how: "82",
        },
        "another program's": {
          ...{ was: [own, X], does: program, other },
          ...{ ends: [`${bin};${own}${other}`, X], how: "82" },
        },
        "another program's, failed": {
          ...{ was: [own, X], other, ends: [`${own}${other}`, X], how: "82" },
        },
        "another program's, there before, failed": {
          was: [`${bin};${own}`, X],
          other,
          ends: [`${bin};${own}${other}`, X],
          how: "82",
        },
        "another program's, filled in": {
          was: [own, X],
          does: { program: true, rewrites: true },
          other,
          ends: [`${bin};${filled}${other}`, "String"],
          how: "82",
        },
        // Edits that come to the same folders are edits all the same.
        ...Object.fromEntries(
          [true, false].flatMap((good): [string, Case][] => {
            const does = good ? { does: program } : {};
            const front = good ? `${bin};` : "";
            const when = good ? "" : ", failed";
            return [
              [
                `a person's variable for a full path${when}`,
                {
                  ...{ was: [`${place.home}\\go\\bin;%NOPE%`, X], ...does },
                  edits: [`${place.home}\\go\\bin`, "%USERPROFILE%\\go\\bin"],
                  ...{ ends: [`${front}%USERPROFILE%\\go\\bin;%NOPE%`, X], how: "82" },
                },
              ],
              [
                `a person's repair of the kind${when}`,
                {
                  ...{ was: ["C:\\Tools;%NOPE%", "String"], ...does, repairs: true },
                  ...{ ends: [`${front}C:\\Tools;%NOPE%`, X], how: "82" },
                },
              ],
            ];
          }),
        ),
        "a local folder that ends in a backslash": {
          ...{ was: [own, X], does: program, slash: true, ends: [`${bin};${own}`, X], how: "0" },
        },
        // The control: the same stand-in, without the engine's steps, spoils it.
        "the installer alone": {
          ...{ was: [own, X], does: program, alone: true },
          ...{ ends: [`${bin};${filled}`, "String"], how: "alone" },
        },
      };
      const at = (name: string) => join(place.home, name);
      mkdirSync(bin, { recursive: true });
      writeFileSync(at("cases.json"), JSON.stringify(Object.values(cases)));
      // The engine's own code: what the holder does before the script, and what follows it.
      const code = holderCode("codex");
      const ended = (text: string) => text.replaceAll(/\bexit (\d+)/gu, "return $1");
      const from = code.indexOf("try {\n$bin=$env:LOCALAPPDATA");
      const refuses = `exit ${PATH_REFUSED}}`;
      const write = "function Write-Path($to) {";
      expect(code).toContain(write);
      const add = ended(code.slice(from, code.indexOf(refuses, from) + refuses.length)).replace(
        write,
        `${write}\nif ($case.denied) {$store.SetValue('Path',$bin+';'+(Get-Raw),(Get-RawKind)); throw 'denied'}`,
      );
      const settle = ended(
        ownLock(settlePathLaunch(place.installer, at("path.txt")).args.at(-1)!).code,
      );
      const lock = /'Global\\Clawtrate[^']*'/u.exec(settle)![0];
      writeFileSync(
        at("table.ps1.txt"),
        `
$ErrorActionPreference='Stop'
Import-Module Microsoft.PowerShell.Management,Microsoft.PowerShell.Utility
${HIVES}
$person=Open-Hive ${ps(at("table.dat"))}
$code=$hives::RegOverridePredefKey([IntPtr]::new(-2147483647),$person.Handle.DangerousGetHandle())
if ($code -ne 0) {throw "no stand-in: $code"}
$store=$person.CreateSubKey('Environment')
$store.SetValue('STAND_IN','yes')
${ONLY_STAND_IN}
$local=$env:LOCALAPPDATA
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$program=${ps(join(bin, "codex.exe"))}
$file=${ps(at(WINDOWS_SCRIPT))}
$env:CLAWTRATE_PATH_KEPT=${ps(at("path.txt"))}
function Get-Raw {[string]$store.GetValue('Path','','DoNotExpandEnvironmentNames')}
function Get-RawKind {if ($store.GetValueNames() -contains 'Path') {[string]$store.GetValueKind('Path')} else {''}}
$cases=[IO.File]::ReadAllText(${ps(at("cases.json"))}) | ConvertFrom-Json
$all=foreach ($case in $cases) {
  $env:LOCALAPPDATA=$local+$(if ($case.slash) {'\\'})
  $store.DeleteValue('Path',$false)
  if ($case.was[1]) {$store.SetValue('Path',$case.was[0],$case.was[1])}
  if ([IO.File]::Exists($program)) {[IO.File]::Delete($program)}
  [IO.File]::Delete($env:CLAWTRATE_PATH_KEPT)
  $how=if ($case.alone) {'alone'} else {[string](& {
${add}
  })}
  if (!$how -or $case.alone) {
    if ($case.other) {$store.SetValue('Path',(Get-Raw)+$case.other,(Get-RawKind))}
    if ($case.edits) {$store.SetValue('Path',(Get-Raw).Replace($case.edits[0],$case.edits[1]),(Get-RawKind))}
    if ($case.repairs) {$store.SetValue('Path',(Get-Raw),'ExpandString')}
${CODEX_PATH}
    if ($case.does.replaces) {[Environment]::SetEnvironmentVariable('Path',$case.does.replaces,'User')}
    if ($case.does.program) {[IO.File]::WriteAllText($program,'')}
  }
  # Another copy's install, in a thread of its own: it has the lock, and puts the program there late.
  if ($case.busy) {
    $has=[Threading.ManualResetEvent]::new($false)
    $copy=[PowerShell]::Create().AddScript({param($name,$has,$program)
      $lock=[Threading.Mutex]::new($true,$name)
      [void]$has.Set()
      [Threading.Thread]::Sleep(2000)
      [IO.File]::WriteAllText($program,'')
      $lock.Dispose()
    }).AddArgument(${lock}+$me).AddArgument($has).AddArgument($program)
    $runs=$copy.BeginInvoke()
    if (!$has.WaitOne(60000)) {throw 'no other copy'}
  }
  # As the engine does it: the second step only where the first kept what was there.
  if ([IO.File]::Exists($env:CLAWTRATE_PATH_KEPT)) {$how+=[string](& {
${settle}
  })}
  if ($case.busy) {[void]$copy.EndInvoke($runs)}
  $how+'|'+(Get-RawKind)+'|'+(Get-Raw)
}
[IO.File]::WriteAllLines(${ps(at("ends.txt"))},[string[]]$all)
`,
      );
      await run(place, at("table.ps1.txt"));
      const ends = readFileSync(at("ends.txt"), "utf8").split(/\r?\n/u);
      expect(Object.fromEntries(Object.keys(cases).map((name, n) => [name, ends[n]]))).toEqual(
        Object.fromEntries(
          Object.entries(cases).map(([name, { ends, how }]) => [
            name,
            `${how}|${ends[1]}|${ends[0]}`,
          ]),
        ),
      );
    },
    SLOW,
  );

  it(
    "#2109: Codex's folder is on the person's PATH before the installer's first line, never for one that a policy refuses, and goes again when the engine ends the installer half-way",
    async () => {
      const place = profile();
      const bin = join(place.env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin");
      const own = "%USERPROFILE%\\bin;%NOPE%\\x";
      const has =
        `$own=$person.CreateSubKey('Environment'); $own.SetValue('Path','${own}','ExpandString'); ` +
        "$own.SetValue('STAND_IN','yes')";
      const open = scopes(place, has);
      const refusing = scopes(place, has, set("$person", OWN_POLICY, "'RemoteSigned'"));
      const script = [
        "$ErrorActionPreference='Stop'",
        ONLY_STAND_IN,
        "$case=$null",
        CODEX_PATH,
        leave("stalled.txt"),
        "[Threading.Thread]::Sleep(600000)",
      ].join("\n");
      const first = await holder(place, "codex", script, { before: open.before });
      const second = await holder(place, "codex", leave("never.txt"), { before: refusing.before });
      expect((await second.child.exited).code).toBe(POLICY_REFUSED);
      expect(existsSync(join(place.home, "never.txt"))).toBe(false);
      expect(existsSync(join(dirname(second.path), WINDOWS_PATH_KEPT))).toBe(false);
      await until(() => expect(existsSync(join(place.home, "stalled.txt"))).toBe(true));
      await first.child.end();
      /** Each hive's PATH and its kind, with `code` run on the first before they are read. */
      const settle = settlePathLaunch(
        place.installer,
        join(dirname(first.path), WINDOWS_PATH_KEPT),
      ).args.at(-1)!;
      // The holder's lock, free again since that ended.
      const { code } = ownLock(settle, first.lock);
      const file = join(place.home, "after.ps1.txt");
      writeFileSync(
        file,
        `
${HIVES}
$env:CLAWTRATE_PATH_KEPT=${ps(join(dirname(first.path), WINDOWS_PATH_KEPT))}
$person=Open-Hive ${ps(open.hives[1])}
$other=Open-Hive ${ps(refusing.hives[1])}
if ($hives::RegOverridePredefKey([IntPtr]::new(-2147483647),$person.Handle.DangerousGetHandle()) -ne 0) {throw 'no stand-in'}
${ONLY_STAND_IN}
function Show($hive) {
  $key=$hive.OpenSubKey('Environment')
  [string]$key.GetValueKind('Path')+' '+$key.GetValue('Path','','DoNotExpandEnvironmentNames')
}
$lines=@((Show $other),(Show $person))
$lines+=[string](& {
${code.replaceAll(/\bexit (\d+)/gu, "return $1")}
})
$lines+=Show $person
[IO.File]::WriteAllLines(${ps(join(place.home, "after.txt"))},[string[]]$lines)
`,
      );
      await run(place, file);
      expect(readFileSync(join(place.home, "after.txt"), "utf8").trimEnd().split(/\r?\n/u)).toEqual(
        [`ExpandString ${own}`, `ExpandString ${bin};${own}`, "0", `ExpandString ${own}`],
      );
    },
    SLOW,
  );

  it(
    "#2109: ending the holder ends every process its installer started and nothing else, and a second one is busy, running nothing, while it holds",
    { concurrent: false, timeout: SLOW },
    async () => {
      const place = profile();
      const ping = join(process.env.SystemRoot!, "System32", "PING.EXE");
      const script = [
        `$p=Start-Process -FilePath ${ps(ping)} -ArgumentList '-n','600','127.0.0.1' -WindowStyle Hidden -PassThru`,
        `[IO.File]::WriteAllText("$env:USERPROFILE\\child.txt", [string]$p.Id)`,
        "[Threading.Thread]::Sleep(600000)",
      ].join("\n");
      const policy = { extra: { PSExecutionPolicyPreference: "Bypass" }, alone: true } as const;
      const first = await holder(place, "claude", script, policy);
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
      children.push(own);
      expect(await own.started).toBe(true);
      // While the first holds the install, another of the same agent runs nothing.
      const second = await holder(place, "claude", leave("second.txt"), policy);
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
      const third = await holder(place, "claude", leave("third.txt"), policy);
      expect((await third.child.exited).code).toBe(0);
      expect(existsSync(join(place.home, "third.txt"))).toBe(true);
    },
  );
});
