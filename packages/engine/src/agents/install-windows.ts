// The Windows counterpart of lockf and bash. Only fixed PowerShell code goes on the
// command line. Paths travel in the environment and the download stays a file.
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { win32 } from "node:path";
import { sameProgram, sessionStart, type LaunchHost, type ProgramLaunch } from "@clawtrate/agents";
import type { TurnClock } from "../turns/runner.ts";
import { canRun, fetchInstaller, INSTALLERS, LOCK_BUSY } from "./install.ts";
import { WINDOWS_SOURCES, windowsDestinations, windowsInstallLine } from "./installers.ts";
import type { AgentSetUp, InstallAnswer } from "./setup.ts";

type Program = keyof typeof WINDOWS_SOURCES;
const PREPARE_MS = 60_000;
const ALREADY = 76;
const REFUSED = 77;

// Windows ignores mkdir's mode. Create the folder with a protected ACL and check
// what Windows actually made before the engine writes a byte to it.
const PRIVATE_FOLDER = [
  "$ErrorActionPreference='Stop'",
  "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User",
  "$path=$env:CLAWTRATE_ATTEMPT",
  "if ([IO.Directory]::Exists($path) -or [IO.File]::Exists($path)) {exit 1}",
  "$acl=[Security.AccessControl.DirectorySecurity]::new()",
  "$acl.SetOwner($sid)",
  "$acl.SetAccessRuleProtection($true,$false)",
  "$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))",
  "$dir=[IO.Directory]::CreateDirectory($path,$acl)",
  "$actual=$dir.GetAccessControl()",
  "$rules=$actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])",
  "if (!$actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid -or $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl' -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {exit 1}",
].join("\n");

// One kernel object per person and program across logon sessions. Only its creator
// proceeds. The handle belongs to the interpreter running the file, even if the
// engine goes away. Windows closes it on process exit, including a crash.
function guarded(agent: Program): string {
  return [
    "$ErrorActionPreference='Stop'",
    "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$created=$false",
    "$lock=[Threading.Mutex]::new($true,('Global\\Clawtrate.install." +
      agent +
      ".'+$sid),[ref]$created)",
    "if (!$created) {exit " + LOCK_BUSY + "}",
    "try {",
    // A competing install may have finished while PowerShell started.
    "if ([IO.File]::Exists($env:CLAWTRATE_PROGRAM)) {exit " + ALREADY + "}",
    "Remove-Item Env:CLAWTRATE_PROGRAM",
    windowsInstallLine(agent),
    "if (!$?) {exit 1}",
    "} catch [System.Management.Automation.PSSecurityException] {exit " + REFUSED + "}",
    "finally {$lock.Dispose()}",
  ].join("\n");
}

const localPath = (path: string) =>
  /^[a-z]:\\[^;:"<>|?*]+$/iu.test(path) &&
  win32.normalize(path) === path &&
  !Array.from(path).some((c) => c.charCodeAt(0) < 32);

export async function installWindows(
  agent: Program,
  setup: AgentSetUp,
  env: Readonly<Record<string, string>>,
  host: LaunchHost,
  clock: TurnClock,
  limit: number,
  stopped: AbortSignal,
  look: () => Promise<{ finished: boolean; state: string }>,
  running: (started: boolean) => void,
): Promise<InstallAnswer> {
  const failed = (reason: Extract<InstallAnswer, { result: "failed" }>["reason"]) =>
    ({ result: "failed", reason }) as const;
  const { home, canRun: runnable = canRun } = setup;
  const { profile, local, folders } = windowsDestinations(env, home);
  const root = process.env.SystemRoot ?? "C:\\Windows";
  const system = win32.join(root, "System32");
  const powershell = win32.join(system, "WindowsPowerShell", "v1.0");
  const command = win32.join(powershell, "powershell.exe");
  if (
    profile.toLowerCase() !== home.toLowerCase() ||
    ![home, local, root].every(localPath) ||
    !runnable(command)
  )
    return failed("cannot-start");
  const program = win32.join(folders[agent], agent + ".exe");
  const first = await look();
  if (!first.finished || stopped.aborted) return failed("cannot-start");
  if (first.state !== "not-found") return { result: "already" };
  const spec = { ...INSTALLERS[agent]!, url: WINDOWS_SOURCES[agent] };
  let bytes: Uint8Array;
  try {
    bytes = await fetchInstaller(
      spec,
      (ms, fn) => clock.after(ms, fn),
      setup.fetch,
      undefined,
      stopped,
    );
    if (bytes.length === 0) return failed("download-failed");
  } catch {
    return failed("download-failed");
  }

  const attempt = win32.join(home, ".clawtrate-install-" + randomUUID());
  // libuv adds missing Windows logon variables to child environments. Supply them
  // explicitly, including empty values for those an installer has no use for.
  const fixed = {
    SYSTEMROOT: root,
    WINDIR: root,
    SYSTEMDRIVE: root.slice(0, 2),
    USERPROFILE: home,
    HOMEDRIVE: home.slice(0, 2),
    HOMEPATH: home.slice(2),
    USERNAME: "",
    USERDOMAIN: "",
    LOGONSERVER: "",
    LOCALAPPDATA: local,
    APPDATA: win32.join(home, "AppData", "Roaming"),
    PROCESSOR_ARCHITECTURE: process.arch === "arm64" ? "ARM64" : "AMD64",
    COMSPEC: win32.join(system, "cmd.exe"),
    PATH: system + ";" + powershell,
  };
  const run = async (code: string, cwd: string, extra: Record<string, string>, ms: number) => {
    if (stopped.aborted) throw Error("closed");
    const launch: ProgramLaunch = {
      command,
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", code],
      env: { ...fixed, TEMP: cwd, TMP: cwd, ...extra },
      cwd,
    };
    const child = setup.start(launch);
    const stop = Promise.withResolvers<"stop">();
    const abort = () => stop.resolve("stop");
    stopped.addEventListener("abort", abort, { once: true });
    const cancel = clock.after(ms, abort);
    try {
      if (stopped.aborted) abort();
      else if (cwd === attempt) running(true);
      const end = await Promise.race([child.exited, stop.promise]);
      if (end === "stop") {
        await child.end();
        return "late";
      }
      return end.started && end.signal === null ? end.code : null;
    } finally {
      cancel();
      stopped.removeEventListener("abort", abort);
    }
  };

  let made = false;
  try {
    const prepared = await run(PRIVATE_FOLDER, home, { CLAWTRATE_ATTEMPT: attempt }, PREPARE_MS);
    if (prepared !== 0) return failed("cannot-start");
    if (
      !lstatSync(attempt).isDirectory() ||
      realpathSync.native(attempt) !==
        win32.join(realpathSync.native(home), win32.basename(attempt))
    )
      return failed("cannot-start");
    made = true;
    writeFileSync(win32.join(attempt, "install.ps1"), bytes, { flag: "wx" });
    const fresh = await look();
    if (!fresh.finished || stopped.aborted) return failed("cannot-start");
    if (fresh.state !== "not-found") return { result: "already" };
    if (!runnable(command)) return failed("cannot-start");
    const ended = await run(guarded(agent), attempt, { CLAWTRATE_PROGRAM: program }, limit);
    if (stopped.aborted || ended === REFUSED || ended === null) return failed("cannot-start");
    if (ended === "late") return failed("timed-out");
    if (ended === LOCK_BUSY) return failed("busy");
    if (ended !== 0 && ended !== ALREADY) return failed("installer-failed");
    const found = await sessionStart(agent, env, host);
    if (!found || !sameProgram(program, found.command, host)) return failed("still-not-found");
    const after = await look();
    if (!after.finished || after.state === "not-found") return failed("still-not-found");
    return { result: ended === ALREADY ? "already" : "installed" };
  } catch {
    return failed("cannot-start");
  } finally {
    running(false);
    try {
      if (made) rmSync(attempt, { recursive: true, force: true });
      // Preparation can stop between creation and verification. Only remove an empty directory.
      else rmdirSync(attempt);
    } catch {
      // The folder was never created or Windows still holds it open. Never reuse it.
    }
  }
}
