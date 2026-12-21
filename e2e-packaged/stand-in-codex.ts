// The Codex stand-in the packaged console check (#312) puts first on the PATH, and the whole
// environment a launch from its console gets. Nothing of the run's own environment passes beyond
// the run's own folders, so neither a program nor a Codex home of the person's can be reached.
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
 * Writes the stand-in into `bin`: a `codex.cmd` that has Windows PowerShell append its PID and its
 * console's window, 0 for none, to `record`, and exit. It runs nothing else.
 */
export function codexStandIn(bin: string, record: string, systemRoot: string): void {
  mkdirSync(bin, { recursive: true });
  const script = join(bin, "record.ps1");
  const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;
  writeFileSync(
    script,
    String.raw`$ErrorActionPreference = 'Stop'
Add-Content -LiteralPath ${quoted(record)} -Value "started $PID"
Add-Type -Namespace ClawtrateCheck -Name Window -MemberDefinition '[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();'
Add-Content -LiteralPath ${quoted(record)} -Value ("window {0} {1}" -f $PID, [int64][ClawtrateCheck.Window]::GetConsoleWindow())
`,
  );
  const powershell = win32.join(
    systemRoot,
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  writeFileSync(
    join(bin, "codex.cmd"),
    `@"${powershell}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${script}"\r\n`,
  );
}
