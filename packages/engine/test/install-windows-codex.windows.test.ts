// Codex's install on a real Windows PC, in its own Windows PowerShell, with made-up scripts in
// temporary profiles. OpenAI's script is never fetched or run, and neither is a Codex. Nothing of the
// PC's or the person's is read or written: each PowerShell finds registry hives of the test's own
// where the machine's and the person's registry are (`RegOverridePredefKey`), the machine's only while
// the policies are read. The question before the download, as for rights an install isn't given, is
// Claude Code's file's. Here the PowerShell that answers it only holds the job the cases run in.
// Made-up scripts carry no signature, so a stand-in says OpenAI's is on them, but where the signature
// is what a case is about: that one asks Windows, with a file Microsoft signed. A PowerShell takes many
// seconds to start there, so the cases run side by side, four PowerShells at a time. Elsewhere they
// are skipped; the engine's side is checked in install-windows-codex.test.ts.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { JOB_EMPTY, makeJob, WITHDRAWN_MS, type Job } from "../src/agents/install-windows-check.ts";
import { installCodex } from "../src/agents/install-windows-codex.ts";
import { windowsPlaces } from "../src/agents/install-windows.ts";
import { setUpStarter, spawnAwayProgram, type SetUpChild } from "../src/agents/setup.ts";

const SLOW = 600_000;
const until = (check: () => void) => vi.waitFor(check, { timeout: 180_000, interval: 50 });

const GROUP_POLICY = "Software\\Policies\\Microsoft\\Windows\\PowerShell";
const RESTRICTIONS = "Software\\Policies\\Microsoft\\Windows\\Safer\\CodeIdentifiers";
const OWN_POLICY = "Software\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell";

/** `text` as a string in PowerShell's own text. */
const ps = (text: string) => `'${text.replaceAll(/['\u2018-\u201b]/gu, "$&$&")}'`;
/** A script line that leaves a file named `name` in the profile: proof that the script ran. */
const leave = (name: string) => `[IO.File]::WriteAllText("$env:USERPROFILE\\${name}", 'ran')`;
const system = (program: string) => join(process.env.SystemRoot!, "System32", program);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The session limits itself, as Windows does where application control limits scripts. */
const LIMITED = "$ExecutionContext.SessionState.LanguageMode='ConstrainedLanguage'";

/** Lines that set `policy` in one of the stand-in hives, as Windows keeps it there. */
const set = (hive: "$machine" | "$person", key: string, policy: string, on = true) =>
  `$at=${hive}.CreateSubKey('${key}'); $at.SetValue('ExecutionPolicy','${policy}')` +
  // A group policy says beside it that it is on; PowerShell passes over one that doesn't.
  (key === GROUP_POLICY && on ? "; $at.SetValue('EnableScripts',1)" : "");

/** Lines that set the one switch of software restriction policies that a PC without any has too. */
const signerRules = (hive: "$machine" | "$person", value: string) =>
  `$machine.CreateSubKey('${RESTRICTIONS}').DeleteValue('AuthenticodeEnabled')` +
  `; ${hive}.CreateSubKey('${RESTRICTIONS}').SetValue('AuthenticodeEnabled',${value})`;
/** From here on no value's kind can be read. */
const UNREADABLE =
  "Update-TypeData -TypeName Microsoft.Win32.RegistryKey -MemberType ScriptMethod -MemberName GetValueKind -Value {throw 'a stand-in'} -Force";

/** What runs before the holder's first line: the hives in the registry's place, `lines` in them. */
const standIn = (machine: string, person: string, lines: string) => `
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
function Use-Hive([int]$root,$handle) {
  $code=$hives::RegOverridePredefKey([IntPtr]::new($root),$handle)
  if ($code -ne 0) {throw "no stand-in: $code"}
}
Import-Module Microsoft.PowerShell.Management,Microsoft.PowerShell.Security,Microsoft.PowerShell.Utility
# PowerShell remembers a group policy it read as it started; its own switch for tests makes it read again.
[Management.Automation.Internal.InternalTestHooks]::SetTestHook('BypassGroupPolicyCaching',$true)
$machine=Open-Hive ${ps(machine)}
$person=Open-Hive ${ps(person)}
$own=$person.CreateSubKey('Environment')
$own.SetValue('STAND_IN','yes')
$own.SetValue('CLAWTRATE_PATH_CHANGED','keep')
$at=$machine.CreateSubKey('${OWN_POLICY}'); $at.SetValue('Path','powershell.exe')
$at=$machine.CreateSubKey('${RESTRICTIONS}'); $at.SetValue('AuthenticodeEnabled',0)
${lines}
Use-Hive -2147483647 $person.Handle.DangerousGetHandle()
if ([Environment]::GetEnvironmentVariable('STAND_IN','User') -ne 'yes') {throw 'no stand-in'}
Use-Hive -2147483646 $machine.Handle.DangerousGetHandle()
`;

/** The person's PATH as it is stored, in the stand-in, whatever `pathReads` has changed. */
const STORED = "$own.psbase.GetValue('Path','','DoNotExpandEnvironmentNames')";
/**
 * From here on each read of a value named `Path` runs `line`: `$read` is how many there were with it,
 * `$else` what .NET brings for one it can't read, and `$stored` what is there.
 */
const pathReads = (line: string) =>
  `$global:reads=0; Update-TypeData -TypeName Microsoft.Win32.RegistryKey -MemberType ScriptMethod -MemberName GetValue -Force -Value {param($name,$else,$how)
if ($name -ne 'Path') {return $this.psbase.GetValue($name,$else)}
$global:reads++; $read=$global:reads; $stored=$this.psbase.GetValue('Path','','DoNotExpandEnvironmentNames')
${line}
$stored}`;
const ENV = { SystemRoot: process.env.SystemRoot ?? "", CLAWTRATE_TEST_MARKER: "the engine's" };

/** What says in Windows' place how a file is signed: `status`, and by `signer`. */
const signs = (
  status = "Valid",
  signer = "OpenAI OpCo, LLC",
) => `function Get-AuthenticodeSignature($LiteralPath) {
  $by=[pscustomobject]@{} | Add-Member ScriptMethod GetNameInfo {'${signer}'} -PassThru
  [pscustomobject]@{Status='${status}';SignerCertificate=$by}
}
`;

/** What the cases started, ended with the file. */
const children: SetUpChild[] = [];
let made = 0;

let free = 4;
const waiting: (() => void)[] = [];
/** Waits for its turn to run a PowerShell; `leaves` gives it to the next. */
const enters = async () => {
  if (free > 0) free -= 1;
  else await new Promise<void>((go) => waiting.push(go));
};
const leaves = () => {
  const next = waiting.shift();
  if (next) next();
  else free += 1;
};

/** A profile of the file's own, its name with both apostrophes and letters of another script. */
let shared: ReturnType<typeof profile>;
function profile() {
  const home = join(realpathSync.native(tempDir("codex-win-")), "o'brien\u2019\u65e5");
  const local = join(home, "AppData", "Local");
  mkdirSync(join(local, "Temp"), { recursive: true });
  return {
    home,
    bin: join(local, "Programs", "OpenAI", "Codex", "bin"),
    env: { USERPROFILE: home, LOCALAPPDATA: local },
  };
}

/** A job as an install has it, held by the same PowerShell: made once for nearly every case. */
let shares: Job;
async function newJob(): Promise<Job> {
  const { home, env } = shared;
  const windows = windowsPlaces({ ...ENV, ...env }, home, existsSync)!;
  const job = await makeJob({
    ...{ windows, now: () => 0, after: () => () => {}, over: new AbortController().signal },
    talk({ command, args }, pick) {
      // A hosted runner has the rights that an install isn't given.
      const text = args
        .at(-1)!
        .replace(/^if \(\[Security\.Principal\.WindowsPrincipal\].*\n/mu, "");
      const given = { env: { ...windows.env }, cwd: home };
      return spawnAwayProgram({ command, args: [...args.slice(0, -1), text], ...given }, pick);
    },
  });
  if (typeof job === "string") throw new Error(job);
  return job;
}
/** Ends what is in the job: how what held it ended. */
const ends = async ({ holder }: Job) => {
  holder.write("\n");
  return (await holder.exited).code;
};

interface Options {
  /** The job it runs in, or the name of one. */
  job?: Job | string;
  /** The profile it runs in, instead of the file's own. */
  in?: ReturnType<typeof profile>;
  /** The script's last line, such as one that throws or exits, after a mark of its own: see `meant`. */
  last?: string;
  /** PowerShell lines that fill the stand-in registry (`$machine`, `$person`, `$own`). */
  has?: string;
  /** More to run before the holder's first line. */
  first?: string;
  /** What `signs` says; `windows`, and Windows itself is asked. */
  signed?: string | "windows";
  /** What the question whether a certificate was withdrawn brings; `good` when not given. */
  withdrawn?: string;
  /** Each question about the signature may take three seconds, instead of a minute. */
  slow?: true;
  /** The signer that counts, in OpenAI's place. */
  signer?: string;
  /** Windows' 32-bit PowerShell runs it. */
  narrow?: true;
  /** What is in the file once it was fetched, instead of `script`. */
  swapped?: string;
}

/** Codex's install, with `script` for what the network answers, started as the engine starts it. */
async function install(script: string, options: Options = {}) {
  const at = ++made;
  const place = options.in ?? shared;
  const { job = shares } = options;
  const own = (name: string) => join(place.home, `${name}-${at}`);
  const before = own("before.txt");
  writeFileSync(
    before,
    standIn(own("machine.dat"), own("person.dat"), options.has ?? "") + (options.first ?? ""),
  );
  const folder = own("installs");
  mkdirSync(folder);
  const path = own("path.txt");
  const reached = own("reached.txt");
  const { last } = options;
  const text =
    last === undefined
      ? script
      : `${script}\n[IO.File]::WriteAllText(${ps(reached)},[string](Test-Path Variable:newUserPath))\n${last}`;
  const { home } = place;
  const windows = windowsPlaces({ ...ENV, ...place.env }, home, existsSync);
  expect(windows, "a temporary profile on a drive, and PowerShell").toBeDefined();
  const never = () => {
    throw new Error("Codex's install starts no program that helps.");
  };
  const can = {
    ...{ exited: new Promise<never>(() => {}), end: async () => {}, write: () => true },
    address: Promise.resolve(`can ${typeof job === "string" ? job : job.name}`),
  };
  let left = "";
  const ready = await installCodex.prepare({
    now: () => 0,
    pathLeft: () => void (left = ", PATH left"),
    checked: join(folder, "checked"),
    ...{ folder, windows: windows!, step: never, help: never, talk: () => can },
    after: () => () => {},
    over: new AbortController().signal,
    get: async () => ({
      status: 200,
      location: null,
      body: (async function* () {
        yield new TextEncoder().encode(text);
      })(),
      close: () => {},
    }),
  });
  if (typeof ready === "string") throw new Error(ready);
  if (options.swapped !== undefined) writeFileSync(join(folder, "install.ps1"), options.swapped);
  let code = ready.launch.args.at(-1)!;
  const swap = (from: string | RegExp, to: string) => {
    expect(code.split(from), String(from)).toHaveLength(2);
    code = code.replace(from, () => to);
  };
  // The machine's own registry is back once the policies are read.
  swap("\n$bytes=", "\nUse-Hive -2147483646 ([IntPtr]::Zero)\n$bytes=");
  // That goes over the network, so Windows isn't asked here.
  swap(
    "$asks={param($k,$path)\n",
    `$asks={param($k,$path)\nreturn '${options.withdrawn ?? "good"}'\n`,
  );
  // In the thread of its own that asks it, as no other function is known there.
  if (options.signed !== "windows")
    swap("$signs={param($k,$path)\n", `$signs={param($k,$path)\n${options.signed ?? signs()}\n`);
  if (options.slow === true) swap(`WaitOne(${WITHDRAWN_MS})`, "WaitOne(3000)");
  if (options.signer !== undefined) swap("'OpenAI OpCo, LLC'", ps(options.signer));
  // The person's PATH as it is when the holder ends.
  const kind = "$(if ($own.GetValueNames() -contains 'Path') {$own.GetValueKind('Path')})";
  const other =
    "$(if ($own.GetValue('CLAWTRATE_PATH_CHANGED') -ne 'keep') {'another setting gone, '})";
  // It begins with a text: PowerShell makes `[string]` of nothing null, and null and a kind no text.
  const says = `[IO.File]::WriteAllText(${ps(path)},''+${other}+${kind}+'|'+${STORED})`;
  swap(/\n\} catch \{(?=if \(\$clawtrate\.Done\))/u, `\n${says}\n} catch {${says}; `);
  swap(/\} catch \{(?=exit 1129578577\})/u, `} catch {${says}; `);
  await enters();
  const child = setUpStarter()({
    command: options.narrow
      ? ready.launch.command.replace(/System32/iu, "SysWOW64")
      : ready.launch.command,
    ...{ env: { ...windows!.env }, cwd: home },
    args: [
      ...ready.launch.args.slice(0, -1),
      `. ([scriptblock]::Create([IO.File]::ReadAllText(${ps(before)})))\n${code}`,
    ],
  });
  children.push(child);
  void child.exited.then(leaves);
  let ended: number | null = null;
  return {
    end: () => child.end(),
    /** How it ended: `ran`, or the reason, and whether the PATH was left. */
    result: child.exited.then((end) => {
      ended = end.code;
      return end.started ? (ready.failed(end) ?? "ran") + left : "no start";
    }),
    /** The PATH's kind and text, once it has ended but for a script that ended the process. */
    path: () =>
      existsSync(path)
        ? readFileSync(path, "utf8")
        : `no word of the PATH: PowerShell ended with ${ended} before it was noted`,
    /** Whether the script wrote the PATH: its lines name the new text only then. */
    wrote: () => readFileSync(reached, "utf8") === "True",
    /** PowerShell's own exit code, where the script came to its `last` line: no other error did it. */
    meant: () =>
      existsSync(reached) ? ended : `ended with ${ended} before the script's last line`,
  };
}

/**
 * What Codex's script does with the person's PATH: its own function and its own lines, without the
 * branch for another Codex on the PATH it was started with, as none is on an install's. From `install.ps1` of
 * github.com/openai/codex, "OpenAI Codex, Copyright 2025 OpenAI", under the Apache License 2.0.
 */
const CODEX_PATH = `
if ([Environment]::GetEnvironmentVariable('STAND_IN','User') -ne 'yes') {throw 'no stand-in'}
$visibleBinDir=Join-Path $env:LOCALAPPDATA "Programs\\OpenAI\\Codex\\bin"
function Write-Step {}
function Path-Contains {
    param(
        [string]$PathValue,
        [string]$Entry
    )

    if ([string]::IsNullOrWhiteSpace($PathValue)) {
        return $false
    }

    $needle = $Entry.TrimEnd("\\")
    foreach ($segment in $PathValue.Split(";", [System.StringSplitOptions]::RemoveEmptyEntries)) {
        if ($segment.TrimEnd("\\") -ieq $needle) {
            return $true
        }
    }

    return $false
}

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not (Path-Contains -PathValue $userPath -Entry $visibleBinDir)) {
    if ([string]::IsNullOrWhiteSpace($userPath)) {
        $newUserPath = $visibleBinDir
    } else {
        $newUserPath = "$visibleBinDir;$userPath"
    }

    [Environment]::SetEnvironmentVariable("Path", $newUserPath, "User")
    Write-Step "PATH updated for future PowerShell sessions."
}
`;
/** A script that reads the PATH with its variables filled in, and writes it back as plain text. */
const REWRITES = `
[Environment]::SetEnvironmentVariable("Path",[Environment]::GetEnvironmentVariable("Path","User"),"User")
`;

const onWindows = describe.runIf(process.platform === "win32");

onWindows.concurrent("Codex's install in Windows PowerShell", () => {
  beforeAll(async () => {
    shared = profile();
    shares = await newJob();
  }, SLOW);
  afterAll(() => Promise.all([ends(shares), ...children.map((child) => child.end())]));

  it(
    "#2109: the text that was fetched runs whole and as it is, with nothing of the engine's environment and no policy given to it or to what it starts",
    async () => {
      const script = [
        "\ufeffparam([string]$Release = 'latest')",
        "Set-StrictMode -Version Latest",
        '$ErrorActionPreference = "Stop"',
        `# ${"\u00e4".repeat(100_000)}`,
        `[IO.File]::WriteAllText("$env:USERPROFILE\\ran.txt", "$Release \u65e5\u672c $PSScriptRoot|")`,
        `& "$env:COMSPEC" /d /c "set > %USERPROFILE%\\child.txt"`,
      ].join("\r\n");
      expect(await (await install(script)).result).toBe("ran");
      expect(readFileSync(join(shared.home, "ran.txt"), "utf8")).toBe("latest \u65e5\u672c |");
      const child = readFileSync(join(shared.home, "child.txt"), "utf8").toUpperCase();
      expect(child).toContain("CODEX_NON_INTERACTIVE=1");
      for (const name of ["PSEXECUTIONPOLICYPREFERENCE", "CLAWTRATE_"])
        expect(child).not.toContain(name);
      // Variables of Windows' own that a PATH can hold, and that aren't filled in there.
      for (const name of ["PROGRAMFILES", "PROGRAMDATA", "PUBLIC", "ONEDRIVE"])
        expect(child).not.toMatch(new RegExp(`^${name}=`, "mu"));
      // Named and empty, so that libuv doesn't give it the engine's own value (`windowsPlaces`).
      expect(child).not.toMatch(/^USERNAME=[^\r\n]/mu);
    },
    SLOW,
  );

  it(
    "#2109: a policy for the whole PC or from its managers that keeps scripts from running ends it with nothing run, also a manager's that asks for signed downloads, and one that says what isn't known is told apart from those, and so are software restriction policies, whatever they say; one that lets them run doesn't, and neither does the PC's own that asks for those, or the person's",
    async () => {
      const cases: Record<string, [has: string, end: string]> = {
        machine: [set("$machine", GROUP_POLICY, "AllSigned"), "blocked-by-policy"],
        person: [set("$person", GROUP_POLICY, "Restricted"), "blocked-by-policy"],
        off: [
          `$at=$machine.CreateSubKey('${GROUP_POLICY}'); $at.SetValue('EnableScripts',0)`,
          "blocked-by-policy",
        ],
        pc: [set("$machine", OWN_POLICY, "Restricted"), "blocked-by-policy"],
        unknown: [set("$machine", OWN_POLICY, "Sometimes"), "could-not-check"],
        unsaid: [set("$machine", GROUP_POLICY, "AllSigned", false), "could-not-check"],
        "person-unknown": [set("$person", GROUP_POLICY, "Sometimes"), "could-not-check"],
        "machine-signed": [set("$machine", GROUP_POLICY, "RemoteSigned"), "blocked-by-policy"],
        "person-signed": [set("$person", GROUP_POLICY, "RemoteSigned"), "blocked-by-policy"],
        "rules-level": [
          `$at=$person.CreateSubKey('${RESTRICTIONS}'); $at.SetValue('DefaultLevel',262144)`,
          "could-not-check",
        ],
        "rules-none-may-run": [
          `$at=$person.CreateSubKey('${RESTRICTIONS}'); $at.SetValue('DefaultLevel',0)`,
          "could-not-check",
        ],
        "rules-of-files": [
          `[void]$machine.CreateSubKey('${RESTRICTIONS}\\0\\Hashes')`,
          "could-not-check",
        ],
        // The machine's is off in every other case.
        "signers-person-off": [signerRules("$person", "0"), "ran"],
        ...Object.fromEntries(
          (["$machine", "$person"] as const).flatMap((hive) =>
            Object.entries({
              on: signerRules(hive, "1"),
              unknown: signerRules(hive, "2"),
              text: signerRules(hive, "'0','String'"),
              // Its name is there, and reading it fails.
              unreadable: `${signerRules(hive, "0")}; ${UNREADABLE}`,
            }).map(([name, has]) => [`signers-${hive.slice(1)}-${name}`, [has, "could-not-check"]]),
          ),
        ),
        "pc-signed": [set("$machine", OWN_POLICY, "RemoteSigned"), "ran"],
        lets: [set("$machine", GROUP_POLICY, "Unrestricted"), "ran"],
        own: [set("$person", OWN_POLICY, "Restricted"), "ran"],
      };
      const ends = await Promise.all(
        Object.entries(cases).map(
          async ([name, [has]]) =>
            [name, await (await install(leave(`${name}.txt`), { has })).result] as const,
        ),
      );
      expect(Object.fromEntries(ends)).toEqual(
        Object.fromEntries(Object.entries(cases).map(([name, [, end]]) => [name, end])),
      );
      for (const [name, [, end]] of Object.entries(cases))
        expect(existsSync(join(shared.home, `${name}.txt`)), name).toBe(end === "ran");
    },
    SLOW,
  );

  it(
    "#2109: a limited PowerShell session, a 32-bit PowerShell, a job that isn't there and a text other than the one fetched each end it with nothing run",
    async () => {
      const cases = [
        [leave("limited.txt"), { first: LIMITED }],
        [leave("other.txt"), { swapped: `${leave("other.txt")} ` }],
        [leave("narrow.txt"), { narrow: true }],
        [leave("no-job.txt"), { job: `Local\\Clawtrate-${"0".repeat(32)}` }],
      ] as const;
      const [limited, other, narrow, noJob] = await Promise.all(
        cases.map(async ([script, options]) => (await install(script, options)).result),
      );
      expect([limited, other, narrow, noJob]).toEqual([
        "blocked-by-policy",
        "not-genuine",
        "cannot-start",
        "cannot-start",
      ]);
      expect(existsSync(join(shared.home, "limited.txt"))).toBe(false);
      expect(existsSync(join(shared.home, "other.txt"))).toBe(false);
      expect(existsSync(join(shared.home, "narrow.txt"))).toBe(false);
      expect(existsSync(join(shared.home, "no-job.txt"))).toBe(false);
    },
    SLOW,
  );

  it(
    "#2109: only a script with OpenAI's valid signature runs: none, another signer's and a changed text aren't OpenAI's, and where Windows gives no clear answer that is said",
    async () => {
      // A list of a module's commands, which does nothing when it is run.
      const theirs = readFileSync(
        join(
          ...[process.env.ProgramFiles!, "PowerShell", "7", "Modules"],
          ...["Microsoft.PowerShell.Utility", "Microsoft.PowerShell.Utility.psd1"],
        ),
        "utf8",
      );
      const signer = "Microsoft Corporation";
      const windows = { signed: "windows", signer };
      const cases: Record<string, [script: string, options: Options, end: string]> = {
        "as that maker signed it": [theirs, windows, "ran"],
        "another signer": [theirs, { signed: "windows" }, "not-genuine"],
        "a changed text": [theirs.replace("GUID", "Guid"), windows, "not-genuine"],
        "no signature": [leave("unsigned.txt"), windows, "not-genuine"],
        "nearly the name": [
          leave("nearly.txt"),
          { signed: signs("Valid", "OpenAI OpCo, LLc") },
          "not-genuine",
        ],
        "not known": [leave("not-known.txt"), { signed: signs("UnknownError") }, "could-not-check"],
        // Windows' word for a signature whose certificate it knows to be withdrawn.
        withdrawn: [
          leave("withdrawn.txt"),
          { withdrawn: "withdrawn", signed: signs("UnknownError") },
          "not-genuine",
        ],
        "no answer": [leave("no-answer.txt"), { withdrawn: "unknown" }, "check-too-long"],
        "no answer for another signer": [
          leave("no-answer.txt"),
          { withdrawn: "unknown", signed: signs("Valid", "Another Maker") },
          "not-genuine",
        ],
        "not trusted after all": [
          leave("not-trusted.txt"),
          { withdrawn: "other" },
          "could-not-check",
        ],
        "an error": [
          leave("error.txt"),
          { signed: "function Get-AuthenticodeSignature {throw 'a stand-in'}" },
          "could-not-check",
        ],
        "an error after no answer": [
          leave("error.txt"),
          {
            withdrawn: "unknown",
            signed: "function Get-AuthenticodeSignature {throw 'a stand-in'}",
          },
          "check-too-long",
        ],
        "a second question that hangs": [
          leave("hangs.txt"),
          { slow: true, signed: "Start-Sleep 100000" },
          "check-too-long",
        ],
      };
      expect(cases["a changed text"]![0]).not.toBe(theirs);
      const ends = await Promise.all(
        Object.entries(cases).map(
          async ([name, [script, options]]) =>
            [name, await (await install(script, options)).result] as const,
        ),
      );
      expect(Object.fromEntries(ends)).toEqual(
        Object.fromEntries(Object.entries(cases).map(([name, [, , end]]) => [name, end])),
      );
      for (const name of [
        ...["unsigned", "nearly", "not-known", "error", "hangs"],
        ...["withdrawn", "no-answer", "not-trusted"],
      ])
        expect(existsSync(join(shared.home, `${name}.txt`)), name).toBe(false);
    },
    SLOW,
  );

  it(
    "#2109: a script that ends with `exit 0`, or ends its process itself with 0, never counts as installed",
    async () => {
      const [left, ended] = await Promise.all([
        install(CODEX_PATH, {
          has: "$own.SetValue('Path','%NOPE%\\x','ExpandString')",
          last: "exit 0",
        }),
        install("", { last: "[Environment]::Exit(0)" }),
      ]);
      expect([await left.result, await ended.result]).toEqual([
        "installer-failed",
        "installer-failed",
      ]);
      expect([left.meant(), ended.meant()]).toEqual([0, 0]);
      expect(left.path()).toBe("ExpandString|%NOPE%\\x");
      expect(ended.path()).toBe("no word of the PATH: PowerShell ended with 0 before it was noted");
    },
    SLOW,
  );

  it(
    "#2109: the person's PATH has Codex's folder in front before OpenAI's own lines look at it, in the kind it was stored, so they write nothing; after a failed install that left no such folder it is as it was; one that a script writes back as plain text is put right, also where the script changed every variable it could; no other setting of the person's is touched, and one that is anything else by then, also where the script wrote over somebody's change, stays as it is, and that, as well as one that can't be put right at the second try either, is said beside how it ended",
    async () => {
      // The folder is there in one of them alone.
      const [without, having] = [profile(), profile()];
      mkdirSync(having.bin, { recursive: true });
      const { bin } = without;
      const own = "%USERPROFILE%\\bin;%NOPE%\\x;;D:\\Zubeh\u00f6r\\\u65e5\u672c";
      const filled = own.replace("%USERPROFILE%", without.home);
      const X = "ExpandString";
      const edit = (text: string, kind: string) => `\n$own.SetValue('Path',${text},'${kind}')`;
      /** The installer's good end with a PATH that is neither what was written nor what the script makes of it. */
      const LEFT: { how: string; last: [string, number] } = {
        ...{ how: "ran, PATH left", last: ["", 0x43540000 + 79] },
      };
      const cases: Record<
        string,
        {
          was: [text: string, kind: string];
          /** What somebody does before OpenAI's own lines read the PATH, which then write it. */
          before?: string;
          /** The script's lines after OpenAI's own, and whether Codex's folder is there then. */
          more?: string;
          there?: true;
          /** The script's last line, and PowerShell's exit code after it: none, and the holder's good end. */
          last?: [line: string, code: number];
          ends: string;
          how?: string;
        }
      > = {
        variables: { was: [own, X], ends: `${X}|${bin};${own}` },
        "the script's own variable": {
          was: ["%USERPROFILE%\\bin;D:\\%CODEX_NON_INTERACTIVE%\\tools", X],
          ends: `${X}|${bin};%USERPROFILE%\\bin;D:\\%CODEX_NON_INTERACTIVE%\\tools`,
        },
        "no PATH": { was: ["", ""], ends: `String|${bin}` },
        "every variable changed": {
          was: [own, X],
          more:
            REWRITES +
            "\nGet-Variable | Where-Object {$_.Name -like 'c[tl]*' -or 'was','ours','theirs','read','key','k' -contains $_.Name} |" +
            " ForEach-Object {Set-Variable $_.Name 0 -Force -ErrorAction SilentlyContinue}",
          ends: `${X}|${bin};${own}`,
        },
        "put right at the second try": {
          was: [own, X],
          more: `${REWRITES}$clawtrate.Key.Close()`,
          ends: `${X}|${bin};${own}`,
        },
        "can't be put right": {
          ...{
            was: [own, X],
            more: `${REWRITES}$clawtrate.Read={throw 'a stand-in'}`,
            ...LEFT,
          },
          ends: `String|${bin};${filled}`,
        },
        "can't be put right, and failed": {
          ...{ was: [own, X], how: "installer-failed, PATH left" },
          more: `${REWRITES}Set-StrictMode -Version Latest; $clawtrate.Read={throw 'a stand-in'}`,
          // The holder's own code for it, in place of the script's.
          last: ["exit 7", 0x43540000 + 84],
          ends: `String|${bin};${filled}`,
        },
        "changed before the second try": {
          was: [own, X],
          more: `${edit("'E:\\new'", "String")}\n$clawtrate.Key.Close()`,
          ...LEFT,
          ends: "String|E:\\new",
        },
        plain: { was: ["C:\\a;%B%", "String"], ends: `String|${bin};C:\\a;%B%` },
        empty: { was: ["", X], ends: `${X}|${bin}` },
        there: { was: [`${own};${bin}`, X], ends: `${X}|${own};${bin}` },
        "changed in between": {
          was: [own, X],
          more: edit(`${STORED}+';E:\\new'`, "String"),
          ...LEFT,
          ends: `String|${bin};${own};E:\\new`,
        },
        "changed in between, in its kind": {
          was: [own, X],
          more: edit("'%NEW%\\x'", X),
          ...LEFT,
          ends: `${X}|%NEW%\\x`,
        },
        "written back as plain text": {
          ...{ was: [own, X], more: REWRITES },
          ends: `${X}|${bin};${own}`,
        },
        failed: {
          ...{ was: [own, X], last: ["throw 'a stand-in'", 1], how: "installer-failed" },
          ends: `${X}|${own}`,
        },
        "failed, and had written it back": {
          ...{ was: [own, X], more: REWRITES, last: ["exit 7", 7], how: "installer-failed" },
          ends: `${X}|${own}`,
        },
        "failed, and had no PATH before": {
          ...{ was: ["", ""], last: ["exit 7", 7], how: "installer-failed" },
          ends: "|",
        },
        "failed with the folder there": {
          ...{ was: [own, X], there: true, last: ["exit 7", 7], how: "installer-failed" },
          ends: `${X}|${bin};${own}`,
        },
        "failed, and the folder was on it before": {
          ...{ was: [`${bin};${own}`, X], last: ["exit 7", 7], how: "installer-failed" },
          ends: `${X}|${bin};${own}`,
        },
        "written anew as plain text": {
          ...{ was: [own, X], more: edit("'C:\\a'", "String"), ...LEFT },
          ends: "String|C:\\a",
        },
        "failed, and was written anew as plain text": {
          ...{ was: [own, X], more: edit("'C:\\a'", "String") },
          ...{ last: ["exit 7", 0x43540000 + 84], how: "installer-failed, PATH left" },
          ends: "String|C:\\a",
        },
        "had no variables, and was written anew as plain text": {
          ...{ was: ["C:\\b", X], more: edit("'C:\\a'", "String"), ...LEFT },
          ends: "String|C:\\a",
        },
        "failed, and was changed in between": {
          ...{ was: [own, X], more: edit("'%NEW%\\x'", X) },
          ...{ last: ["exit 7", 0x43540000 + 84], how: "installer-failed, PATH left" },
          ends: `${X}|%NEW%\\x`,
        },
        // Theirs had the folder no more, and its variables are text from then on.
        "the script wrote over somebody's change": {
          ...{ was: ["C:\\tool", "String"], before: edit("'%MY_SDK%\\bin;C:\\tool'", X), ...LEFT },
          ends: `String|${bin};%MY_SDK%\\bin;C:\\tool`,
        },
        "the script read nothing": {
          ...{ was: ["C:\\tool", "String"], before: "\n$own.DeleteValue('Path')\n", ...LEFT },
          ends: `String|${bin}`,
        },
        "there, and changed in between": {
          ...{ was: [`${own};${bin}`, X], more: edit("'%NEW%\\x'", X), ...LEFT },
          ends: `${X}|%NEW%\\x`,
        },
      };
      const ends = await Promise.all(
        Object.entries(cases).map(async ([name, { was, before = "", more = "", there, last }]) => {
          const at = await install(before + CODEX_PATH + more, {
            in: there ? having : without,
            has: was[1] && `$own.SetValue('Path',${ps(was[0])},'${was[1]}')`,
            last: last?.[0] ?? "",
          });
          const ended = `${await at.result} ${at.path().replaceAll(having.home, without.home)}`;
          return [name, [ended, at.meant(), at.wrote()]];
        }),
      );
      expect(Object.fromEntries(ends)).toEqual(
        Object.fromEntries(
          Object.entries(cases).map(([name, { before, ends, how = "ran", last }]) => [
            name,
            [`${how} ${ends}`, last?.[1] ?? 0x43540000 + 76, before !== undefined],
          ]),
        ),
      );
    },
    SLOW,
  );

  it(
    "#2109: a PATH that can't be read, changes before the write or would be too long stays as it is, and nothing runs; one in plain text has no variables to fill in, as for the script",
    async () => {
      const long = "C:\\tool;".repeat(4_093);
      const named = "%LOCALAPPDATA%\\Programs\\OpenAI\\Codex\\bin;C:\\tool";
      const expands = "$own.SetValue('Path','C:\\tool','ExpandString')";
      const cases: Record<string, [has: string, ends: string, last?: string]> = {
        "a read that fails": [
          `${expands}; ${pathReads("return $else")}`,
          "path-unreadable ExpandString|C:\\tool",
        ],
        "a change before the write": [
          `${expands}; ${pathReads("if ($read -eq 1) {$this.SetValue('Path','C:\\tool;C:\\new','ExpandString')}")}`,
          "path-unreadable ExpandString|C:\\tool;C:\\new",
        ],
        "too long with the folder": [
          `$own.SetValue('Path',${ps(long)},'String')`,
          `path-unreadable String|${long}`,
        ],
        "the folder by a variable, in plain text": [
          `$own.SetValue('Path',${ps(named)},'String')`,
          `ran String|${shared.bin};${named}`,
        ],
        "the same, and failed": [
          `$own.SetValue('Path',${ps(named)},'String')`,
          `installer-failed String|${named}`,
          "exit 7",
        ],
        "the folder by a variable that is filled in": [
          `$own.SetValue('Path',${ps(named)},'ExpandString')`,
          `ran ExpandString|${named}`,
        ],
      };
      const ends = await Promise.all(
        Object.entries(cases).map(async ([name, [has, , last = ""]]) => {
          const at = await install(CODEX_PATH, { has, last });
          const ended = await at.result;
          // Where nothing ran, the script came to no line of its own.
          const ran = ended !== "path-unreadable";
          expect(typeof at.meant(), name).toBe(ran ? "number" : "string");
          if (ran) expect(at.wrote(), name).toBe(false);
          return [name, `${ended} ${at.path()}`];
        }),
      );
      expect(Object.fromEntries(ends)).toEqual(
        Object.fromEntries(Object.entries(cases).map(([name, [, end]]) => [name, end])),
      );
    },
    SLOW,
  );

  it(
    "#2109: with a PATH that can't be read as text nothing runs, and an install that fails before it writes leaves the PATH alone",
    async () => {
      const [number, failed] = await Promise.all([
        install(leave("number.txt"), { has: "$own.SetValue('Path',5,'DWord')" }),
        install("", {
          has: "$own.SetValue('Path','%NOPE%\\x','ExpandString')",
          last: "throw 'a stand-in'",
        }),
      ]);
      expect(await number.result).toBe("path-unreadable");
      expect(existsSync(join(shared.home, "number.txt"))).toBe(false);
      expect(await failed.result).toBe("installer-failed");
      expect(failed.meant()).toBe(1);
      expect(failed.path()).toBe("ExpandString|%NOPE%\\x");
    },
    SLOW,
  );

  it(
    "#2109: everything the script started has ended once what holds its job says so, after its own end and where the engine ended it, and nothing else does",
    async () => {
      const ping = system("PING.EXE");
      const args = ["-n", "600", "127.0.0.1"];
      const starts = (name: string) =>
        `$p=Start-Process -FilePath ${ps(ping)} -ArgumentList ${args.map(ps).join(",")} -WindowStyle Hidden -PassThru\n` +
        `[IO.File]::WriteAllText("$env:USERPROFILE\\${name}", [string]$p.Id)\n`;
      const pid = (name: string) => Number(readFileSync(join(shared.home, name), "utf8"));
      // A program of the test's own, started outside the install: it must outlive it.
      const other = setUpStarter()({ command: ping, args, env: {}, cwd: shared.home });
      children.push(other);
      const jobs = [await newJob(), await newJob()] as const;
      const [ended, done] = await Promise.all([
        install(`${starts("ended.txt")}[Threading.Thread]::Sleep(600000)`, { job: jobs[0] }),
        install(starts("done.txt"), { job: jobs[1] }),
      ]);
      await until(() => expect(pid("ended.txt")).toBeGreaterThan(0));
      expect(alive(pid("ended.txt"))).toBe(true);
      await ended.end();
      expect(await done.result).toBe("ran");
      for (const [job, name] of [
        [jobs[0], "ended.txt"],
        [jobs[1], "done.txt"],
      ] as const) {
        expect(await ends(job)).toBe(JOB_EMPTY);
        // At once: Windows counted it out.
        expect(alive(pid(name))).toBe(false);
      }
      const still = new Promise((wake) => setTimeout(wake, 1_000, "running"));
      expect(await Promise.race([other.exited, still])).toBe("running");
    },
    SLOW,
  );

  it(
    "#2109: where what holds the job is ended in place of counting, as the engine's close does when it hangs, Windows ends the script and what it started",
    async () => {
      const ping = ps(system("PING.EXE"));
      const job = await newJob();
      const at = await install(
        `$p=Start-Process -FilePath ${ping} -ArgumentList '-n','600','127.0.0.1' -WindowStyle Hidden -PassThru\n` +
          `[IO.File]::WriteAllText("$env:USERPROFILE\\held.txt", [string]$p.Id)\n` +
          "[Threading.Thread]::Sleep(600000)",
        { job },
      );
      const pid = () => Number(readFileSync(join(shared.home, "held.txt"), "utf8"));
      await until(() => expect(pid()).toBeGreaterThan(0));
      expect(alive(pid())).toBe(true);
      await job.holder.end();
      expect((await job.holder.exited).code).not.toBe(JOB_EMPTY);
      await until(() => expect(alive(pid())).toBe(false));
      // The script too, which would have gone on for ten minutes. Windows gives its end no code of its own.
      await at.result;
    },
    SLOW,
  );
});
