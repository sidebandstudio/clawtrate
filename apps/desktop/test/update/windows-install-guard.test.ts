// The update helper's install guard, run for real in Windows PowerShell. The C# is the helper's
// own, cut from the script windowsInstaller hands its runner. Its registrations sit in two hives
// of the test's own, loaded from files with RegLoadAppKey: no other program sees them, loading
// them needs no administrator, and they go when the test's PowerShell ends. Its folders sit in a
// temporary folder of the test's own, which it removes. The two whole launches read the
// computer's registry at a key nobody has and change nothing there. Nothing is started.
// Elsewhere these are skipped.

import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { inspectUpdateFile } from "../../src/main/inspect-update-file.ts";
import { runUpdatePowerShell } from "../../src/main/private-update-directory.ts";
import { windowsInstaller, type RunScript } from "../../src/main/windows-install.ts";

/** The test's folders: the app's, others beside it, a junction to it and a file in it. */
type Folders = Record<"root" | "app" | "other" | "claw" | "link" | "exe" | "gone", string>;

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
  allowed: boolean | [boolean, boolean];
};

const s = (data: (at: Folders) => string): Value => ({ kind: "String", data });
const mine = s((at) => at.app);
const extended = (at: Folders) => `\\\\?\\${at.app}`;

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
    name: "a per-user registration of a folder whose name begins the app's refuses",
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
];

const driver = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:CLAWTRATE_GUARD_SOURCE))
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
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
'@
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
$machine = [TestHive]::Load($env:CLAWTRATE_GUARD_MACHINE)
$user = [TestHive]::Load($env:CLAWTRATE_GUARD_USER)
$closed = [TestHive]::Load($env:CLAWTRATE_GUARD_CLOSED)
$closed.Dispose()
$cases = Get-Content -Raw -LiteralPath $env:CLAWTRATE_GUARD_CASES | ConvertFrom-Json
for ($i = 0; $i -lt $cases.Count; $i++) {
  $c = $cases[$i]
  $key = "Software\\case-$i"
  Put $machine $key $c.machine
  Put $user $key $c.user
  [Environment]::CurrentDirectory = $c.cwd
  $m = if ($c.closed -eq 'machine') { $closed } else { $machine }
  $u = if ($c.closed -eq 'user') { $closed } else { $user }
  $seen = @([UpdateLaunch]::InPlace($m, $u, $key, $c.app))
  if ($null -ne $c.then) {
    Put $machine $key $c.then
    $seen += [UpdateLaunch]::InPlace($m, $u, $key, $c.app)
  }
  "$i $(($seen | ForEach-Object { $_.ToString().ToLower() }) -join ',')"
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

describe.runIf(process.platform === "win32")("the update helper's install guard on Windows", () => {
  let root: string;
  const seen = new Map<string, boolean[]>();

  beforeAll(async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), "clawtrate-guard-")));
    const at: Folders = {
      root,
      app: join(root, "Clawtrate"),
      other: join(root, "Other"),
      claw: join(root, "Claw"),
      link: join(root, "Link"),
      exe: join(root, "Clawtrate", "Clawtrate.exe"),
      gone: join(root, "Gone"),
    };
    for (const folder of [at.app, at.other, at.claw]) mkdirSync(folder);
    symlinkSync(at.app, at.link, "junction");
    writeFileSync(at.exe, "not a program");
    const value = (v: Value) => v && { kind: v.kind, data: v.data?.(at) };
    const resolved = cases.map((c) => ({
      machine: value(c.machine),
      user: value(c.user),
      then: value(c.then ?? null),
      app: (c.app ?? ((f) => f.app))(at),
      cwd: (c.cwd ?? ((f) => f.root))(at),
      closed: c.closed ?? null,
    }));
    const { source } = await helper();
    writeFileSync(join(root, "guard.cs"), source);
    writeFileSync(join(root, "cases.json"), JSON.stringify(resolved));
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
      const [index, answers] = line.split(" ");
      seen.set(
        cases[Number(index)]!.name,
        answers!.split(",").map((answer) => answer === "true"),
      );
    }
  }, 150_000);

  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  });

  it.each(cases)("#309: $name", ({ name, allowed }) => {
    expect(seen.get(name)).toEqual(Array.isArray(allowed) ? allowed : [allowed]);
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
