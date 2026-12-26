// The Codex stand-in the packaged console check (#312) puts first on the PATH, and the whole
// environment a launch from its console gets. Nothing of the run's own environment passes beyond
// the run's own folders, so neither a program nor a Codex home of the person's can be reached.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";

/** What a launch keeps of the run's own place (`launchPlace`): its profile, home and temporary folders. */
const PLACE = [
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "HOME",
  "TEMP",
  "TMP",
  "TMPDIR",
] as const;

/** The program extensions Windows looks for by default, `.CMD` among them. */
export const PATHEXT = ".COM;.EXE;.BAT;.CMD";

/**
 * The whole environment of a launch: the run's own folders from `place`, Windows' own folder and
 * command interpreter, a PATH of `bin` before Windows' own folders and nothing else, the default
 * program extensions, and a Codex home of the run's own. A missing folder of the place is refused.
 */
export function standInEnvironment(
  place: Readonly<Record<string, string | undefined>>,
  { systemRoot, bin, codexHome }: { systemRoot: string; bin: string; codexHome: string },
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PLACE) {
    const value = place[name];
    if (value === undefined) throw new Error(`the run's place has no ${name}`);
    env[name] = value;
  }
  const system32 = win32.join(systemRoot, "System32");
  return {
    ...env,
    SystemRoot: systemRoot,
    windir: systemRoot,
    SystemDrive: win32.parse(systemRoot).root.replace(/\\$/, ""),
    ComSpec: win32.join(system32, "cmd.exe"),
    PATH: [bin, system32, systemRoot, win32.join(system32, "WindowsPowerShell", "v1.0")].join(";"),
    PATHEXT,
    CODEX_HOME: codexHome,
  };
}

/**
 * Writes the stand-in into `bin`: a `codex.exe`, the program the engine starts directly, that
 * appends its PID and its console's window, 0 for none, to `record`, and exits. It runs nothing
 * else. Windows PowerShell compiles it here, from C#, with the .NET Framework's own compiler.
 */
export function codexStandIn(bin: string, record: string, systemRoot: string): void {
  mkdirSync(bin, { recursive: true });
  const source = join(bin, "stand-in.cs");
  const verbatim = (value: string) => `@"${value.replaceAll('"', '""')}"`;
  writeFileSync(
    source,
    `using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

public static class StandIn {
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();

  public static int Main() {
    int pid = Process.GetCurrentProcess().Id;
    File.AppendAllText(${verbatim(record)}, "started " + pid + "\\r\\n");
    File.AppendAllText(${verbatim(record)}, "window " + pid + " " + GetConsoleWindow().ToInt64() + "\\r\\n");
    return 0;
  }
}
`,
  );
  const powershell = win32.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const built = spawnSync(
    powershell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference = 'Stop'; Add-Type -Path ${quoted(source)} -OutputAssembly ${quoted(join(bin, "codex.exe"))} -OutputType ConsoleApplication`,
    ],
    { encoding: "utf8", windowsHide: true },
  );
  if (built.status !== 0)
    throw new Error(`the Codex stand-in did not compile: ${built.error ?? built.stderr}`);
}
