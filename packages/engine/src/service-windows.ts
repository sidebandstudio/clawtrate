// The service on Windows (#2109): a task of the person's own in Task Scheduler, which needs no
// administrator rights. It starts at their login, and a trigger that repeats every minute starts it
// again once it has stopped, as no other instance may run beside it. It runs as them, only while
// they are logged in, and never elevated. Task Scheduler is driven through its own COM interface
// in Windows PowerShell, by the full path Windows names, with every value in the environment and
// none in the script's text (`runWindowsPowerShell`). A task's action has no environment of its own,
// and Node is a console program that a task would give a window, so the task runs the engine's
// launcher (`LAUNCHER_TEMPLATE`), a program with no window that `install` builds in the engine's home
// from the text here. The task's arguments tell the launcher the engine's exact program and the
// environment to start it with, made before Node starts: the names Windows needs, the values
// `install` chose and the service's marker, and nothing else of the person's environment.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { win32 } from "node:path";
import { POWERSHELL_MS } from "./control-windows.ts";

/** The start of the task's name in Task Scheduler's top folder; the person's SID ends it. */
export const TASK_PREFIX = "Clawtrate engine ";
/**
 * A fixed start for the trigger that repeats: Task Scheduler counts its minutes from it, and a
 * time in the past keeps the definition the same at each install.
 */
const REPEAT_FROM = "2026-01-01T00:00:00";

/**
 * What Windows and the programs on it look for in the environment, kept from the one Task
 * Scheduler gives the service, which is the person's own: their folders, the system's folders, and
 * how a program is found and run. Nothing else of it is kept.
 */
export const WINDOWS_KEPT = [
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "PATHEXT",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "CommonProgramFiles",
  "CommonProgramFiles(x86)",
  "CommonProgramW6432",
  "ALLUSERSPROFILE",
  "PUBLIC",
  "USERNAME",
  "USERDOMAIN",
  "COMPUTERNAME",
  "OS",
  "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS",
] as const;

const xml = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * `value` as one argument a Windows program's own start-up code reads back as it is: in quotes,
 * with each quote mark escaped and the backslashes before one, or before the closing quote,
 * written twice.
 */
export function windowsArg(value: string): string {
  if (value !== "" && !/[\s"]/.test(value)) return value;
  let out = '"';
  let slashes = 0;
  for (const char of value) {
    if (char === "\\") {
      slashes += 1;
      continue;
    }
    out += "\\".repeat(char === '"' ? slashes * 2 + 1 : slashes) + char;
    slashes = 0;
  }
  return `${out}${"\\".repeat(slashes * 2)}"`;
}

/** The arguments a Windows program's own start-up code reads in `line`, as `windowsArg` writes them. */
export function windowsArgs(line: string): string[] {
  const words: string[] = [];
  let at = 0;
  while (at < line.length) {
    while (line[at] === " " || line[at] === "\t") at += 1;
    if (at >= line.length) break;
    let word = "";
    let quoted = false;
    while (at < line.length && (quoted || (line[at] !== " " && line[at] !== "\t"))) {
      let slashes = 0;
      while (line[at] === "\\") {
        slashes += 1;
        at += 1;
      }
      if (line[at] === '"') {
        word += "\\".repeat(Math.floor(slashes / 2));
        if (slashes % 2 === 1) word += '"';
        else if (quoted && line[at + 1] === '"') {
          word += '"';
          at += 1;
        } else quoted = !quoted;
        at += 1;
      } else {
        word += "\\".repeat(slashes);
        if (at < line.length && (quoted || (line[at] !== " " && line[at] !== "\t"))) {
          word += line[at];
          at += 1;
        }
      }
    }
    words.push(word);
  }
  return words;
}

/**
 * The launcher's text, in C# 5, which the C# compiler of the .NET Framework that ships with Windows
 * builds (`buildLauncher`). `__MARKER__` and `__VERSION__` are filled in, so that its file says
 * whose it is and which text it was built from.
 */
export const LAUNCHER_TEMPLATE = [
  "// The engine's launcher on Windows, built by clawtrate-engine service install. Task Scheduler",
  "// starts it as the person, never elevated. It has no window, and the program it starts has none.",
  "// It starts exactly the program its arguments name, with an environment made of the names they",
  "// keep from its own and the values they give, so nothing else of the person's environment reaches",
  "// that program. It holds the program, and all the program starts, in a job that ends with the",
  "// launcher, waits for it, and ends with its exit code. Each argument is a letter, then base64url",
  "// text: p the program, a each of its arguments in order, k a name kept from its own environment,",
  "// e a NAME=VALUE given. It ends with 120 for arguments it can't read, 121 when the program can't",
  "// start, and 122 when the program can't be held in the job, which then ends the program.",
  "using System;",
  "using System.Collections.Generic;",
  "using System.Runtime.InteropServices;",
  "using System.Text;",
  "",
  '[assembly: System.Reflection.AssemblyDescription("__MARKER__")]',
  '[assembly: System.Reflection.AssemblyInformationalVersion("__VERSION__")]',
  "",
  "static class Launcher",
  "{",
  "    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]",
  "    struct StartupInfo",
  "    {",
  "        public int cb;",
  "        public string reserved, desktop, title;",
  "        public int x, y, width, height, columns, rows, fill, flags;",
  "        public short show, reserved2;",
  "        public IntPtr reserved3, input, output, error;",
  "    }",
  "",
  "    [StructLayout(LayoutKind.Sequential)]",
  "    struct ProcessInfo",
  "    {",
  "        public IntPtr process, thread;",
  "        public int pid, tid;",
  "    }",
  "",
  "    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION, its basic limits and I/O counters laid out in it.",
  "    [StructLayout(LayoutKind.Sequential)]",
  "    struct Limits",
  "    {",
  "        public long processTime, jobTime;",
  "        public int flags;",
  "        public UIntPtr minimumSet, maximumSet;",
  "        public int processes;",
  "        public UIntPtr affinity;",
  "        public int priority, scheduling;",
  "        public ulong reads, writes, others, readBytes, writeBytes, otherBytes;",
  "        public UIntPtr processMemory, jobMemory, peakProcessMemory, peakJobMemory;",
  "    }",
  "",
  '    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
  "    static extern bool CreateProcessW(string application, StringBuilder line, IntPtr processAttributes,",
  "        IntPtr threadAttributes, bool inherit, int flags, IntPtr environment, string folder,",
  "        ref StartupInfo startup, out ProcessInfo info);",
  '    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]',
  "    static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);",
  '    [DllImport("kernel32.dll", SetLastError = true)]',
  "    static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits limits, int size);",
  '    [DllImport("kernel32.dll", SetLastError = true)]',
  "    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);",
  '    [DllImport("kernel32.dll", SetLastError = true)]',
  "    static extern int ResumeThread(IntPtr thread);",
  '    [DllImport("kernel32.dll", SetLastError = true)]',
  "    static extern bool TerminateProcess(IntPtr process, int code);",
  '    [DllImport("kernel32.dll", SetLastError = true)]',
  "    static extern int WaitForSingleObject(IntPtr handle, int ms);",
  '    [DllImport("kernel32.dll", SetLastError = true)]',
  "    static extern bool GetExitCodeProcess(IntPtr process, out int code);",
  '    [DllImport("kernel32.dll")]',
  "    static extern int SetErrorMode(int mode);",
  "",
  "    const int Unreadable = 120, NotStarted = 121, NotHeld = 122;",
  "",
  "    static string Text(string encoded)",
  "    {",
  "        foreach (char c in encoded)",
  "        {",
  "            bool plain = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');",
  "            if (!plain && c != '-' && c != '_') throw new FormatException();",
  "        }",
  "        if (encoded.Length % 4 == 1) throw new FormatException();",
  "        string base64 = encoded.Replace('-', '+').Replace('_', '/');",
  "        base64 += new string('=', (4 - base64.Length % 4) % 4);",
  "        return new UTF8Encoding(false, true).GetString(Convert.FromBase64String(base64));",
  "    }",
  "",
  "    // As the program's start-up code reads it back, the way windowsArg in service-windows.ts writes it.",
  "    static string Quoted(string value)",
  "    {",
  "        bool plain = value.Length > 0;",
  "        foreach (char c in value) if (char.IsWhiteSpace(c) || c == '\"') plain = false;",
  "        if (plain) return value;",
  '        StringBuilder quoted = new StringBuilder("\\"");',
  "        int slashes = 0;",
  "        foreach (char c in value)",
  "        {",
  "            if (c == '\\\\') { slashes++; continue; }",
  "            quoted.Append('\\\\', c == '\"' ? slashes * 2 + 1 : slashes).Append(c);",
  "            slashes = 0;",
  "        }",
  "        return quoted.Append('\\\\', slashes * 2).Append('\"').ToString();",
  "    }",
  "",
  "    static int Main(string[] given)",
  "    {",
  "        // No dialog for a failure, here or in what it starts, which inherits this.",
  "        SetErrorMode(0x8003);",
  "        try { return Run(given); }",
  "        catch (Exception) { return NotStarted; }",
  "    }",
  "",
  "    static int Run(string[] given)",
  "    {",
  "        string program = null;",
  "        List<string> args = new List<string>();",
  "        List<string> kept = new List<string>();",
  "        List<KeyValuePair<string, string>> values = new List<KeyValuePair<string, string>>();",
  "        try",
  "        {",
  "            foreach (string each in given)",
  "            {",
  "                if (each.Length < 1) return Unreadable;",
  "                string text = Text(each.Substring(1));",
  "                char kind = each[0];",
  "                if (kind == 'p' && program == null) program = text;",
  "                else if (kind == 'a') args.Add(text);",
  "                else if (kind == 'k') kept.Add(text);",
  "                else if (kind == 'e')",
  "                {",
  "                    int at = text.IndexOf('=', 1);",
  "                    if (at < 1) return Unreadable;",
  "                    values.Add(new KeyValuePair<string, string>(text.Substring(0, at), text.Substring(at + 1)));",
  "                }",
  "                else return Unreadable;",
  "            }",
  "        }",
  "        catch (FormatException) { return Unreadable; }",
  "        catch (ArgumentException) { return Unreadable; }",
  "        if (program == null) return Unreadable;",
  "",
  "        // The names kept, whatever their case in its own environment, then the values given.",
  "        Dictionary<string, string> environment = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);",
  "        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())",
  "        {",
  "            string name = (string)entry.Key;",
  "            foreach (string keep in kept)",
  "                if (string.Equals(keep, name, StringComparison.OrdinalIgnoreCase)) environment[name] = (string)entry.Value;",
  "        }",
  "        foreach (KeyValuePair<string, string> value in values)",
  "        {",
  "            environment.Remove(value.Key);",
  "            environment[value.Key] = value.Value;",
  "        }",
  "        // In the order Windows keeps an environment block: by name, whatever the case.",
  "        List<string> names = new List<string>(environment.Keys);",
  "        names.Sort(StringComparer.OrdinalIgnoreCase);",
  "        StringBuilder block = new StringBuilder();",
  "        foreach (string name in names) block.Append(name).Append('=').Append(environment[name]).Append('\\0');",
  "        if (block.Length == 0) block.Append('\\0');",
  "",
  "        StringBuilder line = new StringBuilder(Quoted(program));",
  "        foreach (string arg in args) line.Append(' ').Append(Quoted(arg));",
  "",
  "        // Every process in the job ends when its last handle, this process's, closes.",
  "        IntPtr job = CreateJobObjectW(IntPtr.Zero, null);",
  "        if (job == IntPtr.Zero) return NotHeld;",
  "        Limits limits = new Limits();",
  "        limits.flags = 0x2000 | 0x400;",
  "        if (!SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(Limits)))) return NotHeld;",
  "",
  "        StartupInfo startup = new StartupInfo();",
  "        startup.cb = Marshal.SizeOf(typeof(StartupInfo));",
  "        startup.flags = 0x80;",
  "        ProcessInfo info;",
  "        IntPtr made = Marshal.StringToHGlobalUni(block.ToString());",
  "        // Suspended until it is in the job, with no window, in the environment made above.",
  "        bool started = CreateProcessW(program, line, IntPtr.Zero, IntPtr.Zero, false, 0x4 | 0x400 | 0x08000000,",
  "            made, null, ref startup, out info);",
  "        Marshal.FreeHGlobal(made);",
  "        if (!started) return NotStarted;",
  "        if (!AssignProcessToJobObject(job, info.process) || ResumeThread(info.thread) == -1)",
  "        {",
  "            TerminateProcess(info.process, NotHeld);",
  "            return NotHeld;",
  "        }",
  "        WaitForSingleObject(info.process, -1);",
  "        int code;",
  "        return GetExitCodeProcess(info.process, out code) ? code : NotStarted;",
  "    }",
  "}",
  "",
].join("\n");

/** Which launcher text a launcher was built from: its file's product version. */
export const LAUNCHER_VERSION = createHash("sha256")
  .update(LAUNCHER_TEMPLATE)
  .digest("hex")
  .slice(0, 16);
/** The launcher's file in the engine's home: a new text makes a new file beside the old one. */
export const LAUNCHER_FILE = `clawtrate-service-${LAUNCHER_VERSION.slice(0, 8)}.exe`;

/** The launcher's text, saying it is ours and which text it is. */
export const launcherSource = (marker: string): string =>
  LAUNCHER_TEMPLATE.replace("__MARKER__", marker).replace("__VERSION__", LAUNCHER_VERSION);

/** What the launcher starts: the exact program and arguments, and the environment it is given. */
export interface LauncherSpec {
  program: string;
  args: readonly string[];
  /** The names it keeps from its own environment, which Task Scheduler gives it. */
  kept: readonly string[];
  /** The values it gives, in place of any of the same name. */
  values: Readonly<Record<string, string>>;
}

const b64url = (text: string): string => Buffer.from(text, "utf8").toString("base64url");

/** The launcher's arguments for `spec`, each a letter then base64url text, which no quoting changes. */
export function launcherArgs({ program, args, kept, values }: LauncherSpec): string[] {
  return [
    `p${b64url(program)}`,
    ...args.map((arg) => `a${b64url(arg)}`),
    ...kept.map((name) => `k${b64url(name)}`),
    ...Object.entries(values).map(([name, value]) => `e${b64url(`${name}=${value}`)}`),
  ];
}

/** What `launcherArgs` wrote, read back; undefined for anything else. */
export function parseLauncherArgs(words: readonly string[]): LauncherSpec | undefined {
  let program: string | undefined;
  const args: string[] = [];
  const kept: string[] = [];
  const values: Record<string, string> = {};
  for (const word of words) {
    const encoded = word.slice(1);
    if (!/^[A-Za-z0-9_-]*$/.test(encoded)) return undefined;
    const text = Buffer.from(encoded, "base64url").toString("utf8");
    if (b64url(text) !== encoded) return undefined;
    if (word[0] === "p" && program === undefined) program = text;
    else if (word[0] === "a" && program !== undefined) args.push(text);
    else if (word[0] === "k") kept.push(text);
    else if (word[0] === "e") {
      const at = text.indexOf("=", 1);
      if (at < 1) return undefined;
      values[text.slice(0, at)] = text.slice(at + 1);
    } else return undefined;
  }
  return program === undefined ? undefined : { program, args, kept, values };
}

/** What the task runs: the program, then its arguments, in the folder it runs in. */
export interface TaskAction {
  program: string;
  args: readonly string[];
  folder: string;
}

/** The task's program as Task Scheduler keeps it: in quotes, as its own editor writes a path. */
const taskCommand = (program: string): string => `"${program}"`;

/**
 * The task's definition, its description our marker, with no user named: the script names the
 * person who registers it, by SID, as the task's user and as the one whose login starts it.
 */
export function taskXml(marker: string, { program, args, folder }: TaskAction): string {
  return [
    `<?xml version="1.0" encoding="UTF-16"?>`,
    `<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">`,
    `  <RegistrationInfo>`,
    `    <Description>${xml(marker)}</Description>`,
    `  </RegistrationInfo>`,
    `  <Triggers>`,
    `    <LogonTrigger>`,
    `      <Enabled>true</Enabled>`,
    `    </LogonTrigger>`,
    `    <TimeTrigger>`,
    `      <Enabled>true</Enabled>`,
    `      <StartBoundary>${REPEAT_FROM}</StartBoundary>`,
    `      <Repetition>`,
    `        <Interval>PT1M</Interval>`,
    `        <StopAtDurationEnd>false</StopAtDurationEnd>`,
    `      </Repetition>`,
    `    </TimeTrigger>`,
    `  </Triggers>`,
    `  <Principals>`,
    `    <Principal id="Author">`,
    `      <LogonType>InteractiveToken</LogonType>`,
    `      <RunLevel>LeastPrivilege</RunLevel>`,
    `    </Principal>`,
    `  </Principals>`,
    `  <Settings>`,
    `    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>`,
    `    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>`,
    `    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>`,
    `    <AllowHardTerminate>true</AllowHardTerminate>`,
    `    <StartWhenAvailable>false</StartWhenAvailable>`,
    `    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>`,
    `    <IdleSettings>`,
    `      <StopOnIdleEnd>false</StopOnIdleEnd>`,
    `      <RestartOnIdle>false</RestartOnIdle>`,
    `    </IdleSettings>`,
    `    <AllowStartOnDemand>true</AllowStartOnDemand>`,
    `    <Enabled>true</Enabled>`,
    `    <Hidden>false</Hidden>`,
    `    <RunOnlyIfIdle>false</RunOnlyIfIdle>`,
    `    <WakeToRun>false</WakeToRun>`,
    `    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>`,
    `    <Priority>5</Priority>`,
    `    <RestartOnFailure>`,
    `      <Interval>PT1M</Interval>`,
    `      <Count>999</Count>`,
    `    </RestartOnFailure>`,
    `  </Settings>`,
    `  <Actions Context="Author">`,
    `    <Exec>`,
    `      <Command>${xml(taskCommand(program))}</Command>`,
    `      <Arguments>${xml(args.map(windowsArg).join(" "))}</Arguments>`,
    `      <WorkingDirectory>${xml(folder)}</WorkingDirectory>`,
    `    </Exec>`,
    `  </Actions>`,
    `</Task>`,
    ``,
  ].join("\n");
}

/** The program and its arguments a task of ours runs, read back from its action. */
export function taskProgram(command: string, args: string): string[] {
  const program = /^"([^"]*)"$/.exec(command)?.[1] ?? command;
  return [program, ...windowsArgs(args)];
}

/** Whether `path` is a full path on a drive: what a task's action and its folder may name. */
export const drivePath = (path: string): boolean =>
  /^[A-Za-z]:\\/.test(path) && win32.isAbsolute(path);

/** What is at the task's name. */
export type TaskFound =
  | { kind: "none" }
  /** A task this user can't read, or one that is not ours: left as it is. */
  | { kind: "other"; what: "denied" | "not-ours" }
  | {
      kind: "ours";
      /** Task Scheduler's state: 1 disabled, 2 queued, 3 ready, 4 running; 0 unknown. */
      state: number;
      enabled: boolean;
      /** The last run's result: its exit code once it has ended, else one of Task Scheduler's. */
      result: number;
      /** The program and arguments of its first action that runs a program; undefined for none. */
      program: string[] | undefined;
      /** Its folder. */
      folder: string | undefined;
      /** How many actions it has: ours has one. */
      actions: number;
      /** With the definition `look` was given, whether the task's is the same. */
      same?: boolean;
    };

export interface TaskLook {
  /** The person's SID. */
  me: string;
  /** The task's path in Task Scheduler. */
  name: string;
  found: TaskFound;
}

/** What a change to the task came to. */
export type TaskDone =
  /** Done as asked. */
  | "done"
  /** Something not ours, or something new, is at the name: nothing was changed. */
  | "taken"
  /** Ours is gone, or no longer ours: nothing was changed. */
  | "gone"
  /** It was still running when the wait was over: it is left as it was. */
  | "stuck"
  /**
   * A run of ours could not be told for certain, or its process could not be held to see it end:
   * nothing was changed.
   */
  | "unsure"
  /** Nobody is logged in as the person, so it can't start now; it starts at their next login. */
  | "no-session"
  /** Task Scheduler's service is not running, so it can't start now. */
  | "no-scheduler"
  /** Task Scheduler refused to start it now for another reason; its triggers still start it. */
  | "unstarted";

/** Task Scheduler, as the service uses it. Each call is one look, then its change, in one run. */
export interface WindowsTasks {
  /** What is at the task's name; with `want`, whether a task of ours has that definition. */
  look(want?: string): Promise<TaskLook>;
  /**
   * Registers `want`: only where nothing is (`create`) or over ours (`update`). Over ours, its run
   * is stopped first and seen to end, as `restart` does. Then it is turned on and started. Once it
   * is registered, what came of the start is no-session, no-scheduler or unstarted, with the task
   * in place; anything but those and done changed nothing.
   */
  put(want: string, mode: "create" | "update", waitMs: number): Promise<TaskDone>;
  /** Turns ours on, and starts it when no run of it is going. */
  start(): Promise<TaskDone>;
  /**
   * Holds the processes of each run of ours, turns it off, stops its runs, and waits up to
   * `waitMs` until every process it held has ended and no run is left, then turns it on and starts
   * it. When one is still running then, it is turned on again and left as it was.
   */
  restart(waitMs: number): Promise<TaskDone>;
  /** As `restart` stops its runs, then removes ours. */
  remove(waitMs: number): Promise<TaskDone>;
  /**
   * Waits up to `waitMs` until no other `install` or `uninstall` of this person's service holds it,
   * and holds it until the function it gives is called; undefined when the wait ended first.
   */
  hold(waitMs: number): Promise<(() => Promise<void>) | undefined>;
}

/** A result below this is a program's exit code; Task Scheduler's own start at 0x41300. */
const EXIT_CODES = 256;
/** `TASK_STATE_RUNNING`. */
export const TASK_RUNNING = 4;
/** `TASK_STATE_DISABLED`. */
export const TASK_DISABLED = 1;

/** The exit code of the task's last run, once it has ended; undefined while it runs or never ran. */
export const taskEnded = (found: TaskFound): number | undefined =>
  found.kind === "ours" &&
  found.state !== TASK_RUNNING &&
  found.result >= 0 &&
  found.result < EXIT_CODES
    ? found.result
    : undefined;

const b64 = (text: string | undefined): string | undefined =>
  text !== undefined && /^[A-Za-z0-9+/]*={0,2}$/.test(text)
    ? Buffer.from(text, "base64").toString("utf8")
    : undefined;

const numberOf = (text: string | undefined): number | undefined =>
  text !== undefined && /^-?\d{1,11}$/.test(text) ? Number(text) : undefined;

/** What the script printed, or undefined for anything else. */
export function parseTaskLook(
  stdout: string,
): (TaskLook & { done: TaskDone | undefined }) | undefined {
  const said = new Map<string, string[]>();
  for (const line of stdout.split(/\r?\n/)) {
    if (line === "") continue;
    const [key = "", ...rest] = line.split("|");
    if (said.has(key)) return undefined;
    said.set(key, rest);
  }
  const me = said.get("me")?.[0];
  const name = b64(said.get("name")?.[0]);
  const kind = said.get("task")?.[0];
  if (me === undefined || !/^S-1-[\d-]+$/.test(me) || name === undefined) return undefined;
  const doneWord = said.get("done")?.[0];
  const dones: readonly string[] = [
    "done",
    "taken",
    "gone",
    "stuck",
    "unsure",
    "no-session",
    "no-scheduler",
    "unstarted",
  ];
  if (doneWord !== undefined && !dones.includes(doneWord)) return undefined;
  const done = doneWord as TaskDone | undefined;
  if (kind === "none") return { me, name, found: { kind }, done };
  if (kind === "denied" || kind === "other") {
    return {
      me,
      name,
      found: { kind: "other", what: kind === "denied" ? "denied" : "not-ours" },
      done,
    };
  }
  if (kind !== "ours") return undefined;
  const state = numberOf(said.get("state")?.[0]);
  const enabled = numberOf(said.get("enabled")?.[0]);
  const result = numberOf(said.get("result")?.[0]);
  const actions = numberOf(said.get("actions")?.[0]);
  if (state === undefined || enabled === undefined || result === undefined || actions === undefined)
    return undefined;
  const exec = said.get("exec");
  const [command, args, folder] = (exec ?? []).map(b64);
  if (exec !== undefined && (exec.length !== 3 || folder === undefined)) return undefined;
  const same = said.get("same")?.[0];
  return {
    me,
    name,
    found: {
      kind,
      state,
      enabled: enabled === 1,
      result,
      program: command === undefined || args === undefined ? undefined : taskProgram(command, args),
      folder,
      actions,
      ...(same !== undefined && { same: same === "1" }),
    },
    done,
  };
}

/** A line of Windows PowerShell that declares one kernel32 call on `$kernel`, with no compiler. */
const kernel32 = (name: string, returns: string, takes: string): string =>
  `$kernel.DefinePInvokeMethod('${name}', 'kernel32.dll', 'Public, Static, PinvokeImpl', 'Standard', ${returns}, [Type[]]@(${takes}), 'Winapi', 'Unicode').SetImplementationFlags('PreserveSig')`;

/**
 * The Windows PowerShell that stops a run of the task `$t` and sees it end, given the task's program
 * in `$program` and the wait in `$wait`: `Off $t` gives done, stuck or unsure. Exported for the
 * tests, which drive it with a stand-in for the task.
 */
export const STOP_LINES = [
  "$kernel = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('ServiceTask'), 'Run').DefineDynamicModule('ServiceTask').DefineType('Kernel32', 'Public, Class')",
  kernel32("OpenProcess", "[IntPtr]", "[UInt32], [Boolean], [UInt32]"),
  kernel32("GetProcessTimes", "[Boolean]", `[IntPtr]${", [Int64].MakeByRefType()".repeat(4)}`),
  kernel32(
    "QueryFullProcessImageNameW",
    "[Boolean]",
    "[IntPtr], [UInt32], [Text.StringBuilder], [UInt32].MakeByRefType()",
  ),
  kernel32("WaitForSingleObject", "[UInt32]", "[IntPtr], [UInt32]"),
  kernel32("TerminateProcess", "[Boolean]", "[IntPtr], [UInt32]"),
  kernel32("CloseHandle", "[Boolean]", "[IntPtr]"),
  "$kernel = $kernel.CreateType()",
  "function Image([IntPtr]$h) { $b = [Text.StringBuilder]::new(32768); $n = [UInt32]32768; if ($kernel::QueryFullProcessImageNameW($h, 0, $b, [ref]$n)) { $b.ToString() } else { '' } }",
  "function Born([IntPtr]$h) { $c = [Int64]0; $u = [Int64]0; if ($kernel::GetProcessTimes($h, [ref]$c, [ref]$u, [ref]$u, [ref]$u)) { $c } else { [Int64]-1 } }",
  // WAIT_TIMEOUT alone shows a process running; a handle keeps an ended one readable.
  "function Alive([IntPtr]$h) { $kernel::WaitForSingleObject($h, 0) -eq 0x102 }",
  "function Free($held) { foreach ($x in $held) { [void]$kernel::CloseHandle($x[0]) } }",
  "function Listed($t, [int]$id) {",
  "  for ($try = 0; $try -lt 4; $try++) {",
  "    $found = $false",
  "    foreach ($i in @($t.GetInstances(0))) { if ([int]$i.EnginePID -eq $id) { $found = $true } }",
  "    if (-not $found) { return $false }",
  "    [Threading.Thread]::Sleep(250)",
  "  }",
  "  $true",
  "}",
  // Whether the task's program is a launcher of ours: only a run of one is ended through a handle.
  // A run of any other program, Node itself say, is waited for and never ended.
  "$launcher = [bool]$program -and ([IO.Path]::GetFileName($program) -match '^clawtrate-service-[0-9a-f]{8}\\.exe$')",
  // The process of each run Task Scheduler lists for the task, each held by a handle so that its
  // end can be seen and its PID can't pass to another process; then each process one of those
  // started after it began. A run whose process can't be opened, or is not the task's program,
  // makes it unsure. Another process of the same program is no run of the task, started by hand
  // say, and is never held: a program's path says what runs, not who started it.
  "function Held($t) {",
  "  $held = [Collections.Generic.List[object]]::new()",
  "  $ids = [Collections.Generic.HashSet[int]]::new()",
  "  foreach ($i in @($t.GetInstances(0))) { if ([int]$i.EnginePID -le 0) { return $null }; [void]$ids.Add([int]$i.EnginePID) }",
  "  foreach ($id in $ids) {",
  "    $h = $kernel::OpenProcess(0x101001, $false, $id)",
  "    if ($h -eq [IntPtr]::Zero) { if (Listed $t $id) { Free $held; return $null }; continue }",
  "    $image = Image $h",
  "    if (-not (Alive $h)) { [void]$kernel::CloseHandle($h); continue }",
  "    if (-not [string]::Equals($image, $program, [StringComparison]::OrdinalIgnoreCase)) {",
  "      [void]$kernel::CloseHandle($h)",
  "      if (Listed $t $id) { Free $held; return $null }",
  "      continue",
  "    }",
  "    $born = Born $h",
  "    $held.Add(@($h, $launcher))",
  "    foreach ($c in ([wmisearcher]('SELECT ProcessId FROM Win32_Process WHERE ParentProcessId = ' + $id)).Get()) {",
  "      $ch = $kernel::OpenProcess(0x101000, $false, [int]$c.ProcessId)",
  "      if ($ch -eq [IntPtr]::Zero) { continue }",
  "      if ((Alive $ch) -and (Born $ch) -ge $born) { $held.Add(@($ch, $false)) } else { [void]$kernel::CloseHandle($ch) }",
  "    }",
  "  }",
  "  ,$held",
  "}",
  "function Ended($held, [DateTime]$until) {",
  "  foreach ($x in $held) {",
  "    $left = [UInt32][Math]::Max(0, [Math]::Floor(($until - [DateTime]::UtcNow).TotalMilliseconds))",
  "    if ($kernel::WaitForSingleObject($x[0], $left) -ne 0) { return $false }",
  "  }",
  "  $true",
  "}",
  // Held again once turned off, for a run that began in between; then stopped, and seen to end. A
  // launcher of ours still going at half the wait is ended through the handle that holds it.
  "function Quiet($t, $held, [int]$ms) {",
  "  $until = [DateTime]::UtcNow.AddMilliseconds($ms)",
  "  $more = Held $t",
  "  if ($null -eq $more) { Free $held; return 'unsure' }",
  "  foreach ($x in $more) { $held.Add($x) }",
  "  if (@($t.GetInstances(0)).Count -gt 0) {",
  "    try { $t.Stop(0) } catch { if (@($t.GetInstances(0)).Count -gt 0) { Free $held; return 'stuck' } }",
  "  }",
  "  if (-not (Ended $held ([DateTime]::UtcNow.AddMilliseconds($ms / 2)))) {",
  "    foreach ($x in $held) { if ($x[1] -and (Alive $x[0])) { [void]$kernel::TerminateProcess($x[0], 1) } }",
  "  }",
  "  $ended = Ended $held $until",
  "  Free $held",
  "  if (-not $ended) { return 'stuck' }",
  "  while (@($t.GetInstances(0)).Count -gt 0) {",
  "    if ([DateTime]::UtcNow -ge $until) { return 'stuck' }",
  "    [Threading.Thread]::Sleep(250)",
  "  }",
  "  'done'",
  "}",
  // Its runs held before anything changes, then turned off so that no trigger starts one, and
  // quiet: or turned back as it was, with why, whatever stopped it.
  "function Off($t) {",
  "  $first = Held $t",
  "  if ($null -eq $first) { return 'unsure' }",
  "  $was = [bool]$t.Enabled",
  "  try {",
  "    $t.Enabled = $false",
  "    $quiet = Quiet $t $first $wait",
  "  } catch { try { $t.Enabled = $was } catch { }; throw }",
  "  if ($quiet -cne 'done') { $t.Enabled = $was }",
  "  $quiet",
  "}",
];

/**
 * The Windows PowerShell that changes the task, given what the script looked at (`$root`, `$name`,
 * `$task`, `$kind`, `$ours`, `$do`, and `Want`, which makes the wanted definition): `Act` gives
 * what came of it. A change over ours goes on only once `Off` stopped its runs, and turns it back
 * as it was when it fails. Exported for the tests, which drive it with stand-ins.
 */
export const TASK_LINES = [
  "function Go($t) {",
  "  $t.Enabled = $true",
  "  if (@($t.GetInstances(0)).Count -gt 0) { return 'done' }",
  "  try { [void]$t.Run($null) } catch {",
  "    $codes = Codes $_",
  // SCHED_E_USER_NOT_LOGGED_ON, or ERROR_REQUEST_REFUSED, which a task that runs only while its
  // user is logged on can get when they are not.
  "    if ($codes -contains -2147216608 -or $codes -contains -2147020576) { return 'no-session' }",
  // SCHED_E_SERVICE_NOT_RUNNING.
  "    if ($codes -contains -2147216619) { return 'no-scheduler' }",
  "    return 'unstarted'",
  "  }",
  "  'done'",
  "}",
  "function Act() {",
  "  if ($do -ceq 'put') {",
  "    $create = $env:CLAWTRATE_TASK_MODE -ceq 'create'",
  "    if (($create -and $kind -cne 'none') -or (-not $create -and -not $ours)) { return 'taken' }",
  "    $flags = 2",
  "    if (-not $create) {",
  "      $flags = 4",
  "      $was = [bool]$task.Enabled",
  "      $off = Off $task",
  "      if ($off -cne 'done') { return $off }",
  "    }",
  "    try { [void]$root.RegisterTaskDefinition($name, (Want), $flags, $null, $null, 3, $null) } catch {",
  "      if (-not $create) { $task.Enabled = $was }",
  "      if ((Codes $_) -contains -2147024713) { return 'taken' }",
  "      throw",
  "    }",
  // Registered: what is left only starts it, and says so when it can't.
  "    try { $now = $root.GetTask($name) } catch { return 'unstarted' }",
  "    return (Go $now)",
  "  }",
  "  if ($do -ceq 'start') {",
  "    if (-not $ours) { return 'gone' }",
  "    return (Go $task)",
  "  }",
  "  if ($do -ceq 'restart') {",
  "    if (-not $ours) { return 'gone' }",
  "    $off = Off $task",
  "    if ($off -cne 'done') { return $off }",
  "    return (Go $task)",
  "  }",
  "  if ($do -ceq 'remove') {",
  "    if (-not $ours) { return 'gone' }",
  "    $was = [bool]$task.Enabled",
  "    $off = Off $task",
  "    if ($off -cne 'done') { return $off }",
  "    try { $root.DeleteTask($name, 0) } catch { try { $task.Enabled = $was } catch { }; throw }",
  "    return 'done'",
  "  }",
  "  if ($do -ceq 'validate') {",
  "    [void]$root.RegisterTaskDefinition($name, (Want), 1, $null, $null, 3, $null)",
  "    return 'done'",
  "  }",
  "  throw 'Nothing to do.'",
  "}",
];

/**
 * What Windows PowerShell runs, through Task Scheduler's COM interface and .NET calls alone, so no
 * module loads. Every value comes from the environment. It prints the person's SID, the task's
 * name (their SID after `CLAWTRATE_TASK_PREFIX`), then what is there: nothing, a task they can't
 * read, one that is not ours (another description, or another user), or ours, with its state, its
 * last result and its action, and with `CLAWTRATE_TASK_XML` whether its definition is that one,
 * both read through the same calls with the person named by SID. Then `CLAWTRATE_TASK_DO` changes
 * it, only when what it looked at allows: `put`, `start`, `restart`, `remove`, or `validate`,
 * which has Task Scheduler check the definition and registers nothing (`TASK_LINES`). A change
 * that stops a run first holds a handle to each process of each run Task Scheduler lists, and goes
 * on only once each of those has ended (`Off`). Free text is printed as base64, so what is printed
 * is ASCII alone.
 */
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "function B([string]$s) { if ($null -eq $s) { $s = '' }; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s)) }",
  "function Codes($e) { $codes = @(); $x = $e.Exception; while ($null -ne $x) { $codes += $x.HResult; $x = $x.InnerException }; $codes }",
  "function Sid([string]$user) {",
  "  if ([string]::IsNullOrEmpty($user)) { return '' }",
  "  if ($user -match '^S-1-[0-9-]+$') { return $user }",
  "  try { return [Security.Principal.NTAccount]::new($user).Translate([Security.Principal.SecurityIdentifier]).Value } catch { return $user }",
  "}",
  "function Facts($d) {",
  "  $f = [Collections.Generic.List[string]]::new()",
  "  $f.Add('d|' + $d.RegistrationInfo.Description)",
  "  $p = $d.Principal",
  "  $f.Add('p|' + (Sid $p.UserId) + '|' + $p.LogonType + '|' + $p.RunLevel)",
  "  foreach ($t in $d.Triggers) {",
  "    $r = $t.Repetition",
  "    $line = 't|' + $t.Type + '|' + $t.Enabled + '|' + $t.StartBoundary + '|' + $t.EndBoundary + '|' + $r.Interval + '|' + $r.Duration + '|' + $r.StopAtDurationEnd",
  "    if ($t.Type -eq 9) { $line += '|' + (Sid $t.UserId) }",
  "    $f.Add($line)",
  "  }",
  "  $s = $d.Settings",
  "  $f.Add('s|' + (@($s.MultipleInstances, $s.ExecutionTimeLimit, $s.DisallowStartIfOnBatteries, $s.StopIfGoingOnBatteries, $s.AllowHardTerminate, $s.AllowDemandStart, $s.StartWhenAvailable, $s.RunOnlyIfNetworkAvailable, $s.RunOnlyIfIdle, $s.WakeToRun, $s.Hidden, $s.Priority, $s.RestartInterval, $s.RestartCount, $s.IdleSettings.StopOnIdleEnd) -join '|'))",
  "  foreach ($a in $d.Actions) {",
  "    if ($a.Type -eq 0) { $f.Add('a|0|' + $a.Path + '|' + $a.Arguments + '|' + $a.WorkingDirectory) } else { $f.Add('a|' + $a.Type) }",
  "  }",
  '  $f -join "`n"',
  "}",
  "$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  "$name = $env:CLAWTRATE_TASK_PREFIX + $me",
  "'me|' + $me",
  "'name|' + (B $name)",
  "$service = [Activator]::CreateInstance([Type]::GetTypeFromProgID('Schedule.Service'))",
  "$service.Connect()",
  "$root = $service.GetFolder('\\')",
  "function Want() {",
  "  $w = $service.NewTask(0)",
  "  $w.XmlText = $env:CLAWTRATE_TASK_XML",
  "  $w.Principal.UserId = $me",
  "  foreach ($t in $w.Triggers) { if ($t.Type -eq 9) { $t.UserId = $me } }",
  "  $w",
  "}",
  "$task = $null",
  "$kind = 'none'",
  "try { $task = $root.GetTask($name) } catch {",
  "  $codes = Codes $_",
  "  if ($codes -contains -2147024891) { $kind = 'denied' } elseif ($codes -notcontains -2147024894) { throw }",
  "}",
  "$ours = $false",
  "if ($null -ne $task) {",
  "  $d = $task.Definition",
  "  $ours = ($d.RegistrationInfo.Description -ceq $env:CLAWTRATE_TASK_MARKER) -and ((Sid $d.Principal.UserId) -ceq $me)",
  "  if ($ours) { $kind = 'ours' } else { $kind = 'other' }",
  "}",
  "'task|' + $kind",
  "if ($ours) {",
  "  'state|' + [int]$task.State",
  "  'enabled|' + [int][bool]$task.Enabled",
  "  'result|' + [int]$task.LastTaskResult",
  "  $count = 0",
  "  $exec = $null",
  "  foreach ($a in $d.Actions) { $count++; if ($a.Type -eq 0 -and $null -eq $exec) { $exec = $a } }",
  "  'actions|' + $count",
  "  if ($null -ne $exec) { 'exec|' + (B $exec.Path) + '|' + (B $exec.Arguments) + '|' + (B $exec.WorkingDirectory) }",
  "  if ($env:CLAWTRATE_TASK_XML) { if ((Facts $d) -ceq (Facts (Want))) { 'same|1' } else { 'same|0' } }",
  "}",
  "$do = $env:CLAWTRATE_TASK_DO",
  "$wait = [int]$env:CLAWTRATE_TASK_WAIT_MS",
  "if (-not $do) { exit 0 }",
  "$program = ''",
  "if ($null -ne $exec) { $program = ([string]$exec.Path).Trim([char]34) }",
  ...STOP_LINES,
  ...TASK_LINES,
  "'done|' + (Act)",
].join("\n");

/** Runs Windows PowerShell's `script` with `values` as its environment, and gives what it printed. */
export type PowerShellRunner = (
  script: string,
  values: Readonly<Record<string, string>>,
) => Promise<string>;

/**
 * Task Scheduler through `run` (Windows PowerShell), for the task whose name is `prefix` and the
 * person's SID. Tests on Windows give a prefix of their own, for a task of their own.
 */
export function powerShellTasks(
  prefix: string,
  marker: string,
  run: PowerShellRunner,
): WindowsTasks & { validate(want: string): Promise<void> } {
  const call = async (
    values: Readonly<Record<string, string>>,
  ): Promise<TaskLook & { done: TaskDone | undefined }> => {
    let stdout: string;
    try {
      stdout = await run(SCRIPT, {
        CLAWTRATE_TASK_PREFIX: prefix,
        CLAWTRATE_TASK_MARKER: marker,
        ...values,
      });
    } catch (error) {
      throw new Error("Task Scheduler did not answer as the engine expected.", { cause: error });
    }
    const said = parseTaskLook(stdout);
    if (said === undefined || ("CLAWTRATE_TASK_DO" in values && said.done === undefined)) {
      throw new Error("Task Scheduler did not answer as the engine expected.");
    }
    return said;
  };
  const doing = async (values: Readonly<Record<string, string>>): Promise<TaskDone> =>
    (await call(values)).done!;
  return {
    look: async (want) => {
      const { me, name, found } = await call(
        want === undefined ? {} : { CLAWTRATE_TASK_XML: want },
      );
      return { me, name, found };
    },
    put: (want, mode, waitMs) =>
      doing({
        CLAWTRATE_TASK_DO: "put",
        CLAWTRATE_TASK_XML: want,
        CLAWTRATE_TASK_MODE: mode,
        CLAWTRATE_TASK_WAIT_MS: String(waitMs),
      }),
    start: () => doing({ CLAWTRATE_TASK_DO: "start" }),
    restart: (waitMs) =>
      doing({ CLAWTRATE_TASK_DO: "restart", CLAWTRATE_TASK_WAIT_MS: String(waitMs) }),
    remove: (waitMs) =>
      doing({ CLAWTRATE_TASK_DO: "remove", CLAWTRATE_TASK_WAIT_MS: String(waitMs) }),
    hold: (waitMs) => holdWindowsLock(prefix, waitMs),
    validate: async (want) => {
      await doing({ CLAWTRATE_TASK_DO: "validate", CLAWTRATE_TASK_XML: want });
    },
  };
}

/** Windows PowerShell, from the system folder Windows itself names, never the environment. */
function windowsPowerShell(): { root: string; shell: string } {
  const root = realpathSync.native("\\\\?\\GLOBALROOT\\SystemRoot");
  return {
    root,
    shell: win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
  };
}

/**
 * Holds a mutex named for the task, so for the person alone whichever session they run in, until
 * its standard input ends: when the engine lets it go, or when the engine's process ends, however
 * it ends. A holder that is killed leaves the mutex abandoned, which the next one takes.
 */
const LOCK_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$name = 'Global\\' + $env:CLAWTRATE_TASK_PREFIX + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  "$mutex = [Threading.Mutex]::new($false, $name)",
  "$held = $false",
  "try { $held = $mutex.WaitOne([int]$env:CLAWTRATE_LOCK_MS) } catch [Threading.AbandonedMutexException] { $held = $true }",
  "if (-not $held) { [Console]::Out.WriteLine('lock|busy'); exit 0 }",
  "[Console]::Out.WriteLine('lock|held')",
  "[Console]::Out.Flush()",
  "[void][Console]::In.ReadToEnd()",
  "$mutex.ReleaseMutex()",
].join("\n");

/** `WindowsTasks.hold` on this computer, for the task whose name starts with `prefix`. */
export function holdWindowsLock(
  prefix: string,
  waitMs: number,
): Promise<(() => Promise<void>) | undefined> {
  const { root, shell } = windowsPowerShell();
  const script = `$PSModuleAutoLoadingPreference = 'None'\n${LOCK_SCRIPT}`;
  const child = spawn(
    shell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    {
      env: { SystemRoot: root, CLAWTRATE_TASK_PREFIX: prefix, CLAWTRATE_LOCK_MS: String(waitMs) },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    },
  );
  const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));
  return new Promise((resolve, reject) => {
    let said = "";
    const fail = (error: Error) => {
      clearTimeout(timer);
      child.kill();
      reject(error);
    };
    const timer = setTimeout(
      () => fail(new Error("Windows did not say whether another install was running.")),
      waitMs + POWERSHELL_MS,
    );
    child.on("error", fail);
    void exited.then(() =>
      fail(new Error("Windows did not say whether another install was running.")),
    );
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      said += chunk;
      if (said.startsWith("lock|busy")) {
        clearTimeout(timer);
        resolve(undefined);
      } else if (said.startsWith("lock|held")) {
        clearTimeout(timer);
        resolve(async () => {
          child.stdin.end();
          const late = setTimeout(() => child.kill(), POWERSHELL_MS);
          await exited;
          clearTimeout(late);
        });
      }
    });
  });
}

/** What is at a path the service keeps its launcher at. */
export type LauncherFound =
  | { kind: "none" }
  | { kind: "other"; what: string }
  | {
      kind: "file";
      /** Whether its version resource holds our marker, and the version of the launcher text. */
      ours: boolean;
      current: boolean;
      /** Its full path as Windows resolves it through every folder on the way. */
      final: string;
      /** The volume and file index that name this file whatever path reaches it. */
      id: string;
      links: number;
      /**
       * Whether its owner is one the home's check trusts: this user, SYSTEM, or the administrators,
       * who own what an elevated administrator makes.
       */
      mine: boolean;
    };

/**
 * What Windows PowerShell runs on one file of the service's, with .NET calls and kernel32 alone.
 * Each file is opened once, and what is judged of it, and what is done to it, is through that one
 * handle: its full path, its file index and links, its owner and its bytes. `CLAWTRATE_FILE_DO`
 * is `look`; `build`, which builds the launcher's text at `CLAWTRATE_FILE_NEW` with the .NET
 * Framework's C# compiler, then moves it to `CLAWTRATE_FILE`, only where nothing is; or `remove`,
 * which deletes it through its handle only when it is the launcher of ours at
 * `CLAWTRATE_FILE_FINAL`, with the file index `CLAWTRATE_FILE_ID` when one is given.
 */
const FILE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "function B([string]$s) { if ($null -eq $s) { $s = '' }; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s)) }",
  "$kernel = [AppDomain]::CurrentDomain.DefineDynamicAssembly([Reflection.AssemblyName]::new('ServiceFile'), 'Run').DefineDynamicModule('ServiceFile').DefineType('Kernel32', 'Public, Class')",
  kernel32("GetFileInformationByHandle", "[Boolean]", "[IntPtr], [byte[]]"),
  kernel32(
    "GetFinalPathNameByHandleW",
    "[UInt32]",
    "[IntPtr], [Text.StringBuilder], [UInt32], [UInt32]",
  ),
  kernel32("SetFileInformationByHandle", "[Boolean]", "[IntPtr], [Int32], [byte[]], [UInt32]"),
  "$kernel = $kernel.CreateType()",
  "$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  "$path = $env:CLAWTRATE_FILE",
  "function Open([string]$at, [string]$rights, [string]$share) { [IO.FileStream]::new($at, [IO.FileMode]::Open, [Security.AccessControl.FileSystemRights]$rights, [IO.FileShare]$share, 4096, [IO.FileOptions]::None) }",
  "function Facts([IO.FileStream]$fs) {",
  "  $h = $fs.SafeFileHandle.DangerousGetHandle()",
  "  $info = [byte[]]::new(52)",
  "  if (-not $kernel::GetFileInformationByHandle($h, $info)) { throw 'The file could not be read.' }",
  "  $b = [Text.StringBuilder]::new(32768)",
  "  $n = $kernel::GetFinalPathNameByHandleW($h, $b, 32768, 0)",
  "  if ($n -eq 0 -or $n -ge 32768) { throw 'The file could not be read.' }",
  "  $final = $b.ToString()",
  "  if ($final.StartsWith('\\\\?\\UNC\\')) { $final = '\\\\' + $final.Substring(8) } elseif ($final.StartsWith('\\\\?\\')) { $final = $final.Substring(4) }",
  "  $length = [int][Math]::Min($fs.Length, 4194304)",
  "  $bytes = [byte[]]::new($length)",
  "  $read = 0",
  "  while ($read -lt $length) { $r = $fs.Read($bytes, $read, $length - $read); if ($r -le 0) { break }; $read += $r }",
  // A version resource keeps its strings in UTF-16, each on an even offset.
  "  $text = [Text.Encoding]::Unicode.GetString($bytes, 0, $read - ($read % 2))",
  "  $ours = ($bytes.Length -gt 2) -and ($bytes[0] -eq 77) -and ($bytes[1] -eq 90) -and $text.Contains($env:CLAWTRATE_FILE_MARKER)",
  "  $current = $ours -and $text.Contains($env:CLAWTRATE_FILE_VERSION)",
  "  $owner = $fs.GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]).Value",
  "  $attributes = [BitConverter]::ToUInt32($info, 0)",
  "  $id = '' + [BitConverter]::ToUInt32($info, 28) + ':' + [BitConverter]::ToUInt32($info, 44) + ':' + [BitConverter]::ToUInt32($info, 48)",
  // The owners the home's own check trusts: this user, SYSTEM, and the administrators, who own
  // what an elevated administrator makes.
  "  $mine = ($owner -ceq $me) -or ($owner -ceq 'S-1-5-18') -or ($owner -ceq 'S-1-5-32-544')",
  "  @{ attributes = $attributes; links = [BitConverter]::ToUInt32($info, 40); id = $id; final = $final; ours = $ours; current = $current; mine = $mine }",
  "}",
  "function Say($f) { 'file|' + (@('found', [int]$f.ours, [int]$f.current, [int]$f.mine, $f.links, $f.id, (B $f.final)) -join '|') }",
  "function Gone([IO.FileStream]$fs) { $kernel::SetFileInformationByHandle($fs.SafeFileHandle.DangerousGetHandle(), 4, [byte[]]@(1), 1) }",
  "if ($env:CLAWTRATE_FILE_DO -ceq 'build') {",
  "  $compiler = [Microsoft.CSharp.CSharpCodeProvider]::new()",
  "  $options = [CodeDom.Compiler.CompilerParameters]::new()",
  "  $options.GenerateExecutable = $true",
  "  $options.IncludeDebugInformation = $false",
  "  $options.OutputAssembly = $env:CLAWTRATE_FILE_NEW",
  "  $options.CompilerOptions = '/target:winexe /optimize+ /platform:anycpu'",
  "  $built = $compiler.CompileAssemblyFromSource($options, $env:CLAWTRATE_FILE_SOURCE)",
  "  if ($built.Errors.HasErrors) { $why = foreach ($e in $built.Errors) { $e.ToString() }; 'file|unbuilt|' + (B (@($why) -join ' ')); exit 0 }",
  "  $fs = Open $env:CLAWTRATE_FILE_NEW 'Read, Delete' 'Read, Delete'",
  "  try {",
  "    try { [IO.File]::Move($env:CLAWTRATE_FILE_NEW, $path) } catch { [void](Gone $fs); 'file|taken'; exit 0 }",
  "    Say (Facts $fs)",
  "  } finally { $fs.Dispose() }",
  "  exit 0",
  "}",
  "try { $attributes = [IO.File]::GetAttributes($path) } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { 'file|none'; exit 0 }",
  "if (($attributes -band 0x400) -ne 0) { 'file|other|' + (B 'is a link'); exit 0 }",
  "if (($attributes -band 0x10) -ne 0) { 'file|other|' + (B 'is a folder'); exit 0 }",
  "if ($env:CLAWTRATE_FILE_DO -ceq 'look') {",
  "  $fs = Open $path 'Read' 'ReadWrite, Delete'",
  "  try { Say (Facts $fs) } finally { $fs.Dispose() }",
  "  exit 0",
  "}",
  "if ($env:CLAWTRATE_FILE_DO -ceq 'remove') {",
  "  try { $fs = Open $path 'Read, Delete' 'Read' } catch { 'file|kept|' + (B 'is open in another program'); exit 0 }",
  "  try {",
  "    $f = Facts $fs",
  "    $why = $null",
  "    if (($f.attributes -band 0x400) -ne 0) { $why = 'is a link' }",
  "    elseif (-not [string]::Equals($f.final, $env:CLAWTRATE_FILE_FINAL, [StringComparison]::OrdinalIgnoreCase)) { $why = 'is reached through a link to another folder' }",
  "    elseif ($env:CLAWTRATE_FILE_ID -and $f.id -cne $env:CLAWTRATE_FILE_ID) { $why = 'is not the file the engine put there' }",
  "    elseif ($f.links -ne 1) { $why = 'has more than one name' }",
  "    elseif (-not $f.ours) { $why = 'was not written by clawtrate-engine' }",
  "    elseif (-not $f.mine) { $why = 'is owned by another account' }",
  "    if ($null -ne $why) { 'file|kept|' + (B $why); exit 0 }",
  "    if (-not (Gone $fs)) { 'file|kept|' + (B 'is in use'); exit 0 }",
  "    'file|removed'",
  "  } finally { $fs.Dispose() }",
  "}",
].join("\n");

/** What `FILE_SCRIPT` printed: a file's facts, or what came of the change. */
type FileSaid =
  | LauncherFound
  | { kind: "taken" }
  | { kind: "unbuilt"; why: string }
  | { kind: "removed" }
  | { kind: "kept"; why: string };

function parseFileSaid(stdout: string): FileSaid | undefined {
  const lines = stdout.split(/\r?\n/).filter((line) => line !== "");
  if (lines.length !== 1) return undefined;
  const [tag, kind, ...rest] = lines[0]!.split("|");
  if (tag !== "file") return undefined;
  if (kind === "none" || kind === "taken" || kind === "removed") {
    return rest.length === 0 ? { kind } : undefined;
  }
  if (kind === "other" || kind === "kept" || kind === "unbuilt") {
    const why = b64(rest[0]);
    if (rest.length !== 1 || why === undefined) return undefined;
    return kind === "other" ? { kind, what: why } : { kind, why };
  }
  if (kind !== "found" || rest.length !== 6) return undefined;
  const [ours, current, mine, links, id, final] = rest;
  const flag = (value: string | undefined) =>
    value === "1" ? true : value === "0" ? false : undefined;
  const [isOurs, isCurrent, isMine] = [flag(ours), flag(current), flag(mine)];
  const linkCount = numberOf(links);
  const path = b64(final);
  if (
    isOurs === undefined ||
    isCurrent === undefined ||
    isMine === undefined ||
    linkCount === undefined ||
    !/^\d+:\d+:\d+$/.test(id ?? "") ||
    path === undefined
  ) {
    return undefined;
  }
  return {
    kind: "file",
    ours: isOurs,
    current: isCurrent,
    mine: isMine,
    links: linkCount,
    id: id!,
    final: path,
  };
}

/** The service's launcher file, through `run` (Windows PowerShell), for `marker`'s launchers. */
export interface LauncherFiles {
  /** What is at `path`. */
  look(path: string): Promise<LauncherFound>;
  /**
   * Builds the launcher at `path`, by way of a new file beside it, only where nothing is there;
   * `taken` when something is, which is left as it is. Gives the file's facts as they are once
   * it is there, read through the handle it was built under.
   */
  build(path: string): Promise<Extract<LauncherFound, { kind: "file" }> | "taken">;
  /**
   * Deletes the launcher of ours at `path` whose full path, through every folder on the way, is
   * `final`, and, given `id`, whose file index is that one; else leaves it, and says why.
   */
  remove(path: string, final: string, id?: string): Promise<{ removed: true } | { why: string }>;
}

export function launcherFiles(marker: string, run: PowerShellRunner): LauncherFiles {
  const call = async (values: Readonly<Record<string, string>>): Promise<FileSaid> => {
    let stdout: string;
    try {
      stdout = await run(FILE_SCRIPT, {
        CLAWTRATE_FILE_MARKER: marker,
        CLAWTRATE_FILE_VERSION: LAUNCHER_VERSION,
        ...values,
      });
    } catch (error) {
      throw new Error("Windows could not read the service's launcher.", { cause: error });
    }
    const said = parseFileSaid(stdout);
    if (said === undefined) throw new Error("Windows could not read the service's launcher.");
    return said;
  };
  return {
    look: async (path) => {
      const said = await call({ CLAWTRATE_FILE_DO: "look", CLAWTRATE_FILE: path });
      if (said.kind !== "none" && said.kind !== "other" && said.kind !== "file") {
        throw new Error("Windows could not read the service's launcher.");
      }
      return said;
    },
    build: async (path) => {
      const fresh = `${path.replace(/\.exe$/i, "")}.${randomUUID()}.exe`;
      const said = await call({
        CLAWTRATE_FILE_DO: "build",
        CLAWTRATE_FILE: path,
        CLAWTRATE_FILE_NEW: fresh,
        CLAWTRATE_FILE_SOURCE: launcherSource(marker),
      });
      if (said.kind === "unbuilt") {
        throw new Error(`The service's launcher could not be built: ${said.why}`);
      }
      if (said.kind === "taken") return "taken";
      if (said.kind !== "file") throw new Error("Windows could not read the service's launcher.");
      return said;
    },
    remove: async (path, final, id) => {
      const said = await call({
        CLAWTRATE_FILE_DO: "remove",
        CLAWTRATE_FILE: path,
        CLAWTRATE_FILE_FINAL: final,
        ...(id !== undefined && { CLAWTRATE_FILE_ID: id }),
      });
      if (said.kind === "removed") return { removed: true };
      if (said.kind === "none") return { why: "is no longer there" };
      if (said.kind === "kept") return { why: said.why };
      if (said.kind === "other") return { why: said.what };
      throw new Error("Windows could not read the service's launcher.");
    },
  };
}
