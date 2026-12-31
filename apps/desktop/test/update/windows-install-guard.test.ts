// The update helper's install guard, run for real in Windows PowerShell. The C# is the helper's
// own, cut from the script windowsInstaller hands its runner. Its registrations sit in two hives
// of the test's own, loaded from files with RegLoadAppKey: no other program sees them, loading
// them needs no administrator, and they go when the test's PowerShell ends. Its folders sit in a
// temporary folder of the test's own, which it removes, with a drive letter of its own for one
// of them while it runs. Where a case starts the app, a stand-in program the test compiles runs
// from that spelling of its folder and says the path Windows gives it, which is what
// process.execPath reads; the installer's own PowerShell check for a running app
// (packaging/installer.nsh) is then asked whether it finds it, with one stand-in running and again
// with two, as the app runs as several processes, and both are stopped. The two whole launches
// read the computer's registry at a key nobody has and change nothing there. No installer is
// started. Elsewhere these are skipped.

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { inspectUpdateFile } from "../../src/main/inspect-update-file.ts";
import { runUpdatePowerShell } from "../../src/main/private-update-directory.ts";
import { WINDOWS_REGISTRATION } from "../../src/main/update/build-info.ts";
import { windowsInstaller, type RunScript } from "../../src/main/windows-install.ts";

/**
 * The test's folders: the app's, another whose name begins with the app's, junctions to it (one
 * named by the start of the app's folder's name), a file in it, folders whose names hold quotes,
 * symbols and other scripts, and the app's folder by its short name and through a drive letter.
 */
type Folders = Record<
  | "root"
  | "app"
  | "other"
  | "claw"
  | "link"
  | "exe"
  | "gone"
  | "quote"
  | "curly"
  | "short"
  | "drive",
  string
>;

type Kind = "Key" | "String" | "ExpandString" | "MultiString" | "DWord" | "Binary";

/** An InstallLocation value: its kind and data. `null` is no key; Key is a key without the value. */
type Value = { kind: Kind; data?: (at: Folders) => string } | null;

type Case = {
  name: string;
  machine: Value;
  user: Value;
  /** The folder the app runs from. The app's folder by default. */
  app?: (at: Folders) => string;
  /** The process's current folder while the guard looks. The root by default. */
  cwd?: (at: Folders) => string;
  /** Which hive is handed over already closed, so reading it throws. */
  closed?: "machine" | "user";
  /** A per-machine value written after a first look, before a second. */
  then?: Value;
  /**
   * Starts the stand-in from this path, and the guard gets the folder Windows names for it in
   * place of `app`. The case then also asks the installer's own check, with the per-user value,
   * whether it finds the stand-in, alone and then with a second one from the same path. It expects
   * both to be found exactly when the guard lets the update start, unless `found` says otherwise.
   */
  launch?: (at: Folders) => string;
  /**
   * Whether the installer's check finds the launched app, where it differs from the guard, or
   * "ask" when it can't be sure of the copy and asks the person to quit it.
   */
  found?: boolean | "ask";
  /** A refusal that names the quote, the one a person can act on by running the installer. */
  quoted?: true;
  /** Why the case can't show anything on this computer, or null. It then fails with that reason. */
  unmet?: (at: Folders) => string | null;
  allowed: boolean | [boolean, boolean];
};

const s = (data: (at: Folders) => string): Value => ({ kind: "String", data });
const mine = s((at) => at.app);
const extended = (at: Folders) => `\\\\?\\${at.app}`;
const program = (folder: (at: Folders) => string) => (at: Folders) =>
  join(folder(at), "Clawtrate.exe");

const cases: Case[] = [
  {
    name: "a per-user registration naming the app's folder lets the update start",
    machine: null,
    user: mine,
    allowed: true,
  },
  {
    name: "the registration may differ from the app's folder in case and a trailing separator",
    machine: null,
    user: s((at) => at.app.toUpperCase() + "\\"),
    allowed: true,
  },
  {
    name: "a per-machine key without InstallLocation is no per-machine registration",
    machine: { kind: "Key" },
    user: mine,
    allowed: true,
  },
  {
    name: "a registration and an app both through one junction are one folder",
    machine: null,
    user: s((at) => at.link),
    app: (at) => at.link,
    allowed: true,
  },
  {
    name: "a registration and an app both spelled extended-length are one folder",
    machine: null,
    user: s(extended),
    app: extended,
    allowed: true,
  },
  {
    name: "a per-machine registration of the same folder refuses",
    machine: mine,
    user: mine,
    allowed: false,
  },
  {
    name: "a per-machine registration of another folder refuses",
    machine: s((at) => at.other),
    user: mine,
    allowed: false,
  },
  { name: "a per-machine registration alone refuses", machine: mine, user: null, allowed: false },
  { name: "an empty per-machine value refuses", machine: s(() => ""), user: mine, allowed: false },
  { name: "a per-machine number refuses", machine: { kind: "DWord" }, user: mine, allowed: false },
  {
    name: "a per-machine binary value refuses",
    machine: { kind: "Binary" },
    user: mine,
    allowed: false,
  },
  {
    name: "a per-machine expandable value refuses",
    machine: { kind: "ExpandString", data: (at) => at.app },
    user: mine,
    allowed: false,
  },
  { name: "no registration refuses", machine: null, user: null, allowed: false },
  {
    name: "a per-user key without InstallLocation refuses",
    machine: null,
    user: { kind: "Key" },
    allowed: false,
  },
  { name: "an empty per-user value refuses", machine: null, user: s(() => ""), allowed: false },
  {
    name: "a per-user expandable value refuses even when it names the app's folder",
    machine: null,
    user: { kind: "ExpandString", data: (at) => at.app },
    allowed: false,
  },
  {
    name: "a per-user list of strings refuses even when it names the app's folder",
    machine: null,
    user: { kind: "MultiString", data: (at) => at.app },
    allowed: false,
  },
  { name: "a per-user number refuses", machine: null, user: { kind: "DWord" }, allowed: false },
  {
    name: "a relative per-user value refuses even where it opens the app's folder",
    machine: null,
    user: s(() => "Clawtrate"),
    allowed: false,
  },
  {
    name: "a drive-relative per-user value refuses even where it opens the app's folder",
    machine: null,
    user: s((at) => at.app.slice(0, 2)),
    cwd: (at) => at.app,
    allowed: false,
  },
  {
    name: "a per-user registration of another folder refuses",
    machine: null,
    user: s((at) => at.other),
    allowed: false,
  },
  {
    name: "a per-user registration of the folder above the app's refuses",
    machine: null,
    user: s((at) => at.root),
    allowed: false,
  },
  {
    name: "a per-user registration of a junction to the app's folder, named by the start of its name, refuses",
    machine: null,
    user: s((at) => at.claw),
    allowed: false,
  },
  {
    name: "a registration through a junction to the app's folder refuses",
    machine: null,
    user: s((at) => at.link),
    allowed: false,
  },
  {
    name: "a registration spelled extended-length refuses when the app's folder is not",
    machine: null,
    user: s(extended),
    allowed: false,
  },
  {
    name: "an app run through a junction to the registered folder refuses",
    machine: null,
    user: mine,
    app: (at) => at.link,
    allowed: false,
  },
  {
    name: "a registration and an app that name a file refuse",
    machine: null,
    user: s((at) => at.exe),
    app: (at) => at.exe,
    allowed: false,
  },
  {
    name: "a registration and an app that name a missing folder refuse",
    machine: null,
    user: s((at) => at.gone),
    app: (at) => at.gone,
    allowed: false,
  },
  {
    name: "a per-machine hive that can't be read refuses",
    machine: null,
    user: mine,
    closed: "machine",
    allowed: false,
  },
  {
    name: "a per-user hive that can't be read refuses",
    machine: null,
    user: mine,
    closed: "user",
    allowed: false,
  },
  {
    name: "a per-machine registration made after a passing look refuses at the next",
    machine: null,
    user: mine,
    then: mine,
    allowed: [true, false],
  },
  {
    name: "an app started from its registered folder is found by the installer",
    machine: null,
    user: mine,
    launch: program((at) => at.app),
    allowed: true,
  },
  {
    name: "an app started from its folder in other case passes, and the installer asks for a quit",
    machine: null,
    user: mine,
    launch: program((at) => at.app.toUpperCase()),
    found: "ask",
    allowed: true,
  },
  {
    name: "an app started through the junction it was registered by is found by the installer",
    machine: null,
    user: s((at) => at.link),
    launch: program((at) => at.link),
    allowed: true,
  },
  {
    name: "an app started by the extended-length path it was registered by is found by the installer",
    machine: null,
    user: s(extended),
    launch: program(extended),
    allowed: true,
  },
  {
    name: "an app started by the short name it was registered by is found by the installer",
    machine: null,
    user: s((at) => at.short),
    launch: program((at) => at.short),
    unmet: (at) =>
      at.short.toLowerCase() === at.app.toLowerCase()
        ? "This volume gives the test's folder no 8.3 name, so there is no short spelling to start"
        : null,
    allowed: true,
  },
  {
    name: "an app started through the drive letter it was registered by is found by the installer",
    machine: null,
    user: s((at) => at.drive),
    launch: program((at) => at.drive),
    allowed: true,
  },
  {
    name: "a second copy started from a folder whose name begins the app's refuses and is left alone by the installer",
    machine: null,
    user: mine,
    launch: program((at) => at.other),
    allowed: false,
  },
  {
    name: "a registration with a quote, spaces, symbols, other scripts and a trailing separator refuses, and the installer finds its app",
    machine: null,
    user: s((at) => at.quote + "\\"),
    launch: program((at) => at.quote),
    quoted: true,
    found: true,
    allowed: false,
  },
  {
    name: "a registration with each curly quote refuses, and the installer finds its app",
    machine: null,
    user: s((at) => at.curly),
    launch: program((at) => at.curly),
    quoted: true,
    found: true,
    allowed: false,
  },
];

/**
 * The arguments the installer gives PowerShell to find a running copy, with NSIS's `$$` filled in
 * as it fills them. The folder goes in CLAWTRATE_INSTALL_DIR.
 */
function installerCheck(): string {
  const nsh = readFileSync(join(import.meta.dirname, "../../packaging/installer.nsh"), "utf8");
  const running = /^!define CLAWTRATE_RUNNING "(.*)"$/m.exec(nsh)![1]!;
  const line =
    /!macro CLAWTRATE_POWERSHELL[\s\S]*?nsExec::Exec [^`]*`"\$PowerShellPath" ([^`]+)`/.exec(
      nsh,
    )![1]!;
  const find = /!insertmacro CLAWTRATE_POWERSHELL "(.*)"\s+Pop \$\{_RETURN\}/.exec(nsh)![1]!;
  return line
    .replace("${CLAWTRATE_RUNNING}", () => running)
    .replace("${COMMAND}", () => find)
    .replaceAll("$$", "$");
}

/** The installer's PowerShell: the 32-bit one on 64-bit Windows, as the installer runs 32-bit. */
const installerShell = (() => {
  const windows = process.env.SystemRoot ?? "C:\\Windows";
  const wow = join(windows, "SysWOW64");
  return join(
    existsSync(wow) ? wow : join(windows, "System32"),
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
})();

const driver = `
$ErrorActionPreference = 'Stop'
${WINDOWS_REGISTRATION}
Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:CLAWTRATE_GUARD_SOURCE))
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
public static class TestHive {
  [DllImport("advapi32", CharSet=CharSet.Unicode)]
  static extern int RegLoadAppKeyW(string file, out IntPtr key, int access, int options, int reserved);
  public static RegistryKey Load(string file) {
    IntPtr key;
    int error = RegLoadAppKeyW(file, out key, 0xF003F, 0, 0);
    if (error != 0) throw new Win32Exception(error);
    return RegistryKey.FromHandle(new SafeRegistryHandle(key, true));
  }
}
public static class TestProgram {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct Startup {
    public int size;
    public string reserved, desktop, title;
    public int x, y, width, height, columns, rows, fill, flags;
    public short show, extra;
    public IntPtr more, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct Started { public IntPtr process, thread; public int id, threadId; }
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool CreateProcessW(string app, StringBuilder line, IntPtr processSecurity,
    IntPtr threadSecurity, bool inherit, uint flags, IntPtr environment, string folder,
    ref Startup startup, out Started started);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("kernel32", SetLastError=true)] static extern bool TerminateProcess(IntPtr handle, uint code);
  // Starts the program by exactly this path, without a window, as a shortcut would name it, and
  // gives the handle to its process, kept until Close so its number can't name another one.
  public static IntPtr Start(string path, string argument) {
    var startup = new Startup();
    startup.size = Marshal.SizeOf(startup);
    Started started;
    var line = new StringBuilder("\\"" + path + "\\" \\"" + argument + "\\"");
    if (!CreateProcessW(path, line, IntPtr.Zero, IntPtr.Zero, false, 0x08000000, IntPtr.Zero, null,
        ref startup, out started)) throw new Win32Exception();
    CloseHandle(started.thread);
    return started.process;
  }
  // Whether it still runs: a wait on a running process times out.
  public static bool Running(IntPtr process) { return WaitForSingleObject(process, 0) == 0x102; }
  // Ends it and waits for it to go.
  public static void Stop(IntPtr process) {
    if (!TerminateProcess(process, 1)) throw new Win32Exception();
    if (WaitForSingleObject(process, 10000) != 0) throw new TimeoutException("the stand-in didn't end");
  }
  public static void Close(IntPtr process) { CloseHandle(process); }
}
'@
# The stand-in: it writes the path Windows gives as its own, as process.execPath reads it, and
# waits five minutes.
$standIn = @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class StandIn {
  [DllImport("kernel32", CharSet=CharSet.Unicode)]
  static extern uint GetModuleFileNameW(IntPtr module, StringBuilder name, uint size);
  public static void Main(string[] args) {
    var name = new StringBuilder(32768);
    GetModuleFileNameW(IntPtr.Zero, name, (uint)name.Capacity);
    File.WriteAllText(args[0] + ".part", name.ToString());
    File.Move(args[0] + ".part", args[0]);
    // Long enough for its case, and never past the job.
    Thread.Sleep(TimeSpan.FromMinutes(5));
  }
}
'@
# Waits for a stand-in to say its path, and gives it.
function Read-Said($said) {
  $until = [DateTime]::UtcNow.AddSeconds(20)
  while (-not [IO.File]::Exists($said) -and [DateTime]::UtcNow -lt $until) { Start-Sleep -Milliseconds 100 }
  [IO.File]::ReadAllText($said)
}
# Whether the installer's check finds a running app in the folder. A failed search fails the case.
function Test-Found($check, $folder) {
  $ask = New-Object Diagnostics.ProcessStartInfo($plan.shell, $check)
  $ask.UseShellExecute = $false
  $ask.CreateNoWindow = $true
  $ask.EnvironmentVariables['CLAWTRATE_INSTALL_DIR'] = $folder
  $asked = [Diagnostics.Process]::Start($ask)
  $asked.WaitForExit()
  if ($asked.ExitCode -eq 0) { return $true }
  if ($asked.ExitCode -eq 3) { return $false }
  if ($asked.ExitCode -eq 4) { return 'ask' }
  throw "The installer's search failed with exit code $($asked.ExitCode)"
}
function Put($root, $key, $value) {
  if ($null -eq $value) { return }
  $made = $root.CreateSubKey($key)
  try {
    if ($value.kind -eq 'Key') { return }
    # Each branch assigns: a switch's output would unroll the arrays, and SetValue refuses those.
    switch ($value.kind) {
      'MultiString' { $data = [string[]]@($value.data) }
      'DWord' { $data = [int]1 }
      'Binary' { $data = [byte[]]@(1, 2) }
      default { $data = [string]$value.data }
    }
    $made.SetValue('InstallLocation', $data, [Microsoft.Win32.RegistryValueKind]$value.kind)
  } finally { $made.Dispose() }
}
# Read as UTF-8: two folders' names hold characters outside ASCII.
$plan = [IO.File]::ReadAllText($env:CLAWTRATE_GUARD_CASES) | ConvertFrom-Json
Add-Type -TypeDefinition $standIn -OutputAssembly $plan.program -OutputType ConsoleApplication
# Not Copy-Item: its destination reads brackets as a pattern.
foreach ($copy in $plan.copies) { [IO.File]::Copy($plan.program, $copy) }
$ids = @([UpdateLaunch]::Identity(7, 0, 0), [UpdateLaunch]::Identity(7, [uint32]::MaxValue, [uint32]::MaxValue),
  [UpdateLaunch]::Identity(7, 0, 5), [UpdateLaunch]::Identity(7, [uint32]::MaxValue, 0))
"identity $(ConvertTo-Json -Compress -InputObject $ids)"
$machine = [TestHive]::Load($env:CLAWTRATE_GUARD_MACHINE)
$user = [TestHive]::Load($env:CLAWTRATE_GUARD_USER)
$closed = [TestHive]::Load($env:CLAWTRATE_GUARD_CLOSED)
$closed.Dispose()
$cases = $plan.cases
for ($i = 0; $i -lt $cases.Count; $i++) {
  $c = $cases[$i]
  $key = "Software\\case-$i"
  Put $machine $key $c.machine
  Put $user $key $c.user
  $registration = Get-MachineRegistration $machine $key
  [Environment]::CurrentDirectory = $c.cwd
  $m = if ($c.closed -eq 'machine') { $closed } else { $machine }
  $u = if ($c.closed -eq 'user') { $closed } else { $user }
  $app = $c.app
  $seen = @()
  $why = $null
  $alone = $null
  $found = $null
  $module = $null
  $failed = $null
  $running = @()
  try {
    if ($null -ne $c.launch) {
      $said = Join-Path $plan.root "said-$i.txt"
      $running += [TestProgram]::Start($c.launch, $said)
      $module = Read-Said $said
      $app = $module.Substring(0, $module.LastIndexOf('\\'))
    }
    $why = [UpdateLaunch]::Refusal($m, $u, $key, $app)
    $seen = @($null -eq $why)
    if ($null -ne $c.then) {
      Put $machine $key $c.then
      $seen += $null -eq [UpdateLaunch]::Refusal($m, $u, $key, $app)
    }
    if ($null -ne $c.check) {
      $alone = Test-Found $c.check $c.folder
      $running += [TestProgram]::Start($c.launch, "$said.second")
      $null = Read-Said "$said.second"
      $found = Test-Found $c.check $c.folder
    }
  } catch {
    $failed = $_.Exception.Message
  } finally {
    # A stand-in that ended early fails its own case and stops no other.
    foreach ($process in $running) {
      try {
        if ([TestProgram]::Running($process)) { [TestProgram]::Stop($process) }
        elseif ($null -eq $failed) { $failed = 'The stand-in ended before its case did' }
      } catch {
        if ($null -eq $failed) { $failed = "Stopping the stand-in: $($_.Exception.Message)" }
      } finally { [TestProgram]::Close($process) }
    }
  }
  $result = @{ i = $i; answers = $seen; why = $why; alone = $alone; found = $found; module = $module; failed = $failed }
  $result.registration = $registration
  "case $(ConvertTo-Json -Compress -InputObject $result)"
}
`;

/** The helper's script as windowsInstaller hands it over, and the C# it compiles. */
async function helper(): Promise<{ script: string; source: string }> {
  const run = vi.fn<RunScript>(async () => ({ stdout: "started" }));
  const file = {
    offerId: "o",
    track: "nightly" as const,
    version: "0.3.0",
    path: "C:\\x.exe",
    identity: "1.2.3",
    sha512: "x",
    size: 1,
  };
  await windowsInstaller(run).launch(file, new AbortController().signal, () => {});
  const script = run.mock.calls[0]![0];
  const start =
    script.indexOf("Add-Type -TypeDefinition @'\n") + "Add-Type -TypeDefinition @'\n".length;
  const end = script.indexOf("\n'@\n", start);
  return { script, source: script.slice(start, end) };
}

/** What the driver saw for one case: the guard's answers and, for a launch, the installer's. */
type Seen = {
  registration: string;
  answers: boolean[];
  /** The guard's reason at the first look: null when it lets the update start. */
  why: "elsewhere" | "quoted" | null;
  /** The installer's answer with one stand-in running. */
  alone: boolean | "ask" | null;
  /** Its answer with two. */
  found: boolean | "ask" | null;
  module: string | null;
  failed: string | null;
};

describe.runIf(process.platform === "win32")("the update helper's install guard on Windows", () => {
  let root: string;
  let letter: string | undefined;
  const seen = new Map<string, Seen>();
  let identities: unknown;

  beforeAll(async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate-guard-")));
    const app = join(root, "Clawtrate");
    const made = [app, join(root, "Clawtrate2")];
    made.push(join(root, "Claw'trate & $x `y [1] (2); %TEMP% \u00e9\u043a\u10e5\u540d"));
    made.push(join(root, "Claw\u2018\u2019\u201a\u201btrate"));
    for (const folder of made) mkdirSync(folder);
    // The app's folder by its 8.3 name, if this volume gives it one, and by a letter of its own.
    const short = (
      await runUpdatePowerShell(
        "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:CLAWTRATE_GUARD_APP).ShortPath",
        { CLAWTRATE_GUARD_APP: app },
        60_000,
      )
    ).stdout.trim();
    letter = [..."ZYXWVUTSRQPONM"].find((l) => !existsSync(`${l}:\\`));
    expect(letter).toBeDefined();
    execFileSync("subst", [`${letter}:`, root]);
    const at: Folders = {
      root,
      app,
      other: made[1]!,
      claw: join(root, "Claw"),
      link: join(root, "Link"),
      exe: join(app, "Clawtrate.exe"),
      gone: join(root, "Gone"),
      quote: made[2]!,
      curly: made[3]!,
      short,
      drive: `${letter}:\\Clawtrate`,
    };
    symlinkSync(at.app, at.link, "junction");
    symlinkSync(at.app, at.claw, "junction");
    const value = (v: Value) => v && { kind: v.kind, data: v.data?.(at) };
    const resolved = cases.map((c) => ({
      machine: value(c.machine),
      user: value(c.user),
      then: value(c.then ?? null),
      app: (c.app ?? ((f) => f.app))(at),
      cwd: (c.cwd ?? ((f) => f.root))(at),
      closed: c.closed ?? null,
      launch: c.launch?.(at) ?? null,
      check: c.launch ? installerCheck() : null,
      folder: c.launch ? c.user!.data!(at) : null,
    }));
    const { source } = await helper();
    writeFileSync(join(root, "guard.cs"), source);
    // The stand-in is compiled to the app's own program, then copied to the other folders.
    const copies = [at.other, at.quote, at.curly].map((folder) => join(folder, "Clawtrate.exe"));
    const plan = { root, program: at.exe, copies, shell: installerShell, cases: resolved };
    writeFileSync(join(root, "cases.json"), JSON.stringify(plan));
    const { stdout } = await runUpdatePowerShell(
      driver,
      {
        CLAWTRATE_GUARD_SOURCE: join(root, "guard.cs"),
        CLAWTRATE_GUARD_CASES: join(root, "cases.json"),
        CLAWTRATE_GUARD_MACHINE: join(root, "machine.dat"),
        CLAWTRATE_GUARD_USER: join(root, "user.dat"),
        CLAWTRATE_GUARD_CLOSED: join(root, "closed.dat"),
      },
      120_000,
    );
    for (const line of stdout.trim().split(/\r?\n/)) {
      if (line.startsWith("identity ")) identities = JSON.parse(line.slice("identity ".length));
      if (!line.startsWith("case ")) continue;
      const { i, ...result } = JSON.parse(line.slice("case ".length)) as Seen & { i: number };
      seen.set(cases[i]!.name, { ...result, failed: cases[i]!.unmet?.(at) ?? result.failed });
    }
  }, 150_000);

  afterAll(() => {
    try {
      if (letter) execFileSync("subst", [`${letter}:`, "/D"]);
    } finally {
      if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  it.each(cases)("#309: $name", ({ name, machine, allowed, launch, found, quoted }) => {
    const result = seen.get(name);
    // Before downloading, any machine InstallLocation blocks the offer, even an empty one.
    expect(result?.registration).toBe(machine && machine.kind !== "Key" ? "all" : "absent");
    const answers = Array.isArray(allowed) ? allowed : [allowed];
    // For a launch the installer must find one stand-in and two exactly when the guard lets the
    // update start, or as the case says.
    const finds = launch ? (found ?? allowed === true) : null;
    expect(
      {
        answers: result?.answers,
        why: result?.why,
        alone: result?.alone,
        found: result?.found,
        failed: result?.failed,
      },
      JSON.stringify(result),
    ).toEqual({
      answers,
      why: answers[0] ? null : quoted ? "quoted" : "elsewhere",
      alone: finds,
      found: finds,
      failed: null,
    });
  });

  it("#309: a folder whose file index reads 0 or all ones has no identity to compare", () => {
    // The two indexes no folder can be told apart by, and two that are real.
    expect(identities).toEqual([null, null, "7.0.5", "7.4294967295.0"]);
  });

  it("#309: a whole launch over an install nobody registered starts nothing", async () => {
    const { file, run, handed } = await launchable(root, "unregistered");
    expect(
      await windowsInstaller(run, join(root, "Clawtrate", "Clawtrate.exe")).launch(
        file,
        new AbortController().signal,
        handed,
      ),
    ).toBe("no-installer-path");
    expect(run).toHaveBeenCalledTimes(1);
    expect(handed).not.toHaveBeenCalled();
  }, 60_000);

  it("#309: a whole launch of a file changed after its check is refused as changed", async () => {
    const { file, run, handed } = await launchable(root, "changed");
    writeFileSync(file.path, Buffer.alloc(file.size, 7));
    expect(
      await windowsInstaller(run, join(root, "Clawtrate", "Clawtrate.exe")).launch(
        file,
        new AbortController().signal,
        handed,
      ),
    ).toBe("artifact-changed");
    expect(handed).not.toHaveBeenCalled();
  }, 60_000);
});

/**
 * A stand-in installer the real helper checks, and a runner that hands the real script to Windows
 * PowerShell with a key nobody has, so nothing the computer registered is read.
 */
async function launchable(root: string, name: string) {
  const path = join(root, `${name}.exe`);
  writeFileSync(path, Buffer.alloc(4096, 1));
  const proof = await inspectUpdateFile(path, 4096);
  expect(proof).not.toBeNull();
  const file = { offerId: name, track: "nightly" as const, version: "0.3.0", path, ...proof! };
  const key = `Software\\clawtrate-test-${randomUUID()}`;
  const run = vi.fn<RunScript>((script, values, timeout, signal) =>
    runUpdatePowerShell(script, { ...values, CLAWTRATE_UPDATE_KEY: key }, timeout, signal),
  );
  return { file, run, handed: vi.fn() };
}
