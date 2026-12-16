// The service on Windows (#2109): a task of the person's own in Task Scheduler, which needs no
// administrator rights. It starts at their login, and a trigger that repeats every minute starts it
// again once it has stopped, as no other instance may run beside it. It runs as them, only while
// they are logged in, and never elevated. Task Scheduler is driven through its own COM interface
// in Windows PowerShell, by the full path Windows names, with every value in the environment and
// none in the script's text (`runWindowsPowerShell`). A task's action has no environment of its own,
// so the service's marker and the environment `install` chose are in `service.env` in the engine's
// home, which Node reads (`--env-file`) before the engine starts; `serve` then keeps only those and
// the names Windows itself needs (`windowsServiceEnvironment`).
import { win32 } from "node:path";

/** The start of the task's name in Task Scheduler's top folder; the person's SID ends it. */
export const TASK_PREFIX = "Clawtrate engine ";
/** The file in the engine's home that holds the service's environment. */
export const SERVICE_ENV_FILE = "service.env";
/** The variable in that file that holds the environment `install` chose, as base64url JSON. */
export const SERVICE_VALUES = "CLAWTRATE_ENGINE_SERVICE_ENV";
/** A `service.env` larger than this is not one of ours. */
export const MAX_ENV_FILE_BYTES = 48 * 1024;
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

/** What the task runs: the program, then its arguments, in the folder it runs in. */
export interface TaskAction {
  node: string;
  args: readonly string[];
  folder: string;
}

/** The task's program as Task Scheduler keeps it: in quotes, as its own editor writes a path. */
const taskCommand = (node: string): string => `"${node}"`;

/**
 * The task's definition, its description our marker, with no user named: the script names the
 * person who registers it, by SID, as the task's user and as the one whose login starts it.
 */
export function taskXml(marker: string, { node, args, folder }: TaskAction): string {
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
    `      <Command>${xml(taskCommand(node))}</Command>`,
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
  const node = /^"([^"]*)"$/.exec(command)?.[1] ?? command;
  return [node, ...windowsArgs(args)];
}

/**
 * What `service.env` holds: our marker as a comment, the service's own variable, and the values
 * `install` chose, as base64url JSON, so no character in them can be read another way.
 */
export function serviceEnvText(
  marker: string,
  serviceVariable: string,
  values: Readonly<Record<string, string>>,
): string {
  const encoded = Buffer.from(JSON.stringify(values), "utf8").toString("base64url");
  return `# ${marker}\n${serviceVariable}=1\n${SERVICE_VALUES}=${encoded}\n`;
}

/** Whether `text` is a `service.env` we wrote: our marker on its first line. */
export const serviceEnvOurs = (marker: string, text: string): boolean =>
  text.split("\n")[0] === `# ${marker}`;

/** The values in `SERVICE_VALUES`, when it holds only names in `allowed` with text values. */
export function serviceValues(
  encoded: string | undefined,
  allowed: readonly string[],
): Record<string, string> | undefined {
  if (encoded === undefined || !/^[A-Za-z0-9_-]+$/.test(encoded)) return undefined;
  let values: unknown;
  try {
    values = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof values !== "object" || values === null || Array.isArray(values)) return undefined;
  const entries = Object.entries(values);
  const valid = entries.every(
    ([name, value]) => allowed.includes(name) && typeof value === "string",
  );
  return valid ? Object.fromEntries(entries as [string, string][]) : undefined;
}

/**
 * The environment `serve` keeps under the service on Windows: the names in `WINDOWS_KEPT` from
 * `env`, whatever their case, then the values `install` chose (`allowed`), and the service's own
 * variable. Undefined when those values can't be read.
 */
export function windowsServiceEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  serviceVariable: string,
  allowed: readonly string[],
): Record<string, string> | undefined {
  const chosen = serviceValues(env[SERVICE_VALUES], allowed);
  if (chosen === undefined) return undefined;
  const kept = new Set<string>(WINDOWS_KEPT.map((name) => name.toUpperCase()));
  const own = Object.entries(env).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined && kept.has(entry[0].toUpperCase()),
  );
  return { ...Object.fromEntries(own), ...chosen, [serviceVariable]: "1" };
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
  /** Nobody is logged in as the person, so it can't start now; it starts at their next login. */
  | "no-session";

/** Task Scheduler, as the service uses it. Each call is one look, then its change, in one run. */
export interface WindowsTasks {
  /** What is at the task's name; with `want`, whether a task of ours has that definition. */
  look(want?: string): Promise<TaskLook>;
  /**
   * Registers `want`: only where nothing is (`create`) or over ours (`update`). With `restart`, a
   * run of ours is stopped first, waited for up to `waitMs`. Then it is turned on and started.
   */
  put(want: string, mode: "create" | "update", restart: boolean, waitMs: number): Promise<TaskDone>;
  /** Turns ours on, and starts it when no run of it is going. */
  start(): Promise<TaskDone>;
  /** Stops a run of ours, waiting up to `waitMs` for it to end, then starts it. */
  restart(waitMs: number): Promise<TaskDone>;
  /**
   * Turns ours off, stops its run, waiting up to `waitMs`, then removes it. When it is still
   * running then, it is turned on again and left as it was.
   */
  remove(waitMs: number): Promise<TaskDone>;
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
  const dones: readonly string[] = ["done", "taken", "gone", "stuck", "no-session"];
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

/**
 * What Windows PowerShell runs, through Task Scheduler's COM interface and .NET calls alone, so no
 * module loads. Every value comes from the environment. It prints the person's SID, the task's
 * name (their SID after `CLAWTRATE_TASK_PREFIX`), then what is there: nothing, a task they can't
 * read, one that is not ours (another description, or another user), or ours, with its state, its
 * last result and its action, and with `CLAWTRATE_TASK_XML` whether its definition is that one,
 * both read through the same calls with the person named by SID. Then `CLAWTRATE_TASK_DO` changes
 * it, only when what it looked at allows: `put`, `start`, `restart`, `remove`, or `validate`,
 * which has Task Scheduler check the definition and registers nothing. Free text is printed as
 * base64, so what is printed is ASCII alone.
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
  "function Quiet($t, [int]$ms) {",
  "  $until = [DateTime]::UtcNow.AddMilliseconds($ms)",
  "  if ($t.GetInstances(0).Count -gt 0) { try { $t.Stop(0) } catch { } }",
  "  while ($t.GetInstances(0).Count -gt 0) {",
  "    if ([DateTime]::UtcNow -ge $until) { return $false }",
  "    [Threading.Thread]::Sleep(250)",
  "  }",
  "  $true",
  "}",
  "function Go($t) {",
  "  $t.Enabled = $true",
  "  if ($t.GetInstances(0).Count -gt 0) { return 'done' }",
  "  try { [void]$t.Run($null) } catch { if ((Codes $_) -contains -2147216619) { return 'no-session' }; throw }",
  "  'done'",
  "}",
  "$do = $env:CLAWTRATE_TASK_DO",
  "$wait = [int]$env:CLAWTRATE_TASK_WAIT_MS",
  "if ($do -ceq 'put') {",
  "  $create = $env:CLAWTRATE_TASK_MODE -ceq 'create'",
  "  if (($create -and $kind -cne 'none') -or (-not $create -and -not $ours)) { 'done|taken'; exit 0 }",
  "  $flags = 4",
  "  if ($create) { $flags = 2 }",
  "  try { [void]$root.RegisterTaskDefinition($name, (Want), $flags, $null, $null, 3, $null) } catch { if ((Codes $_) -contains -2147024713) { 'done|taken'; exit 0 }; throw }",
  "  $task = $root.GetTask($name)",
  "  if ($env:CLAWTRATE_TASK_RESTART -ceq '1' -and -not (Quiet $task $wait)) { 'done|stuck'; exit 0 }",
  "  'done|' + (Go $task)",
  "} elseif ($do -ceq 'start') {",
  "  if (-not $ours) { 'done|gone'; exit 0 }",
  "  'done|' + (Go $task)",
  "} elseif ($do -ceq 'restart') {",
  "  if (-not $ours) { 'done|gone'; exit 0 }",
  "  if (-not (Quiet $task $wait)) { 'done|stuck'; exit 0 }",
  "  'done|' + (Go $task)",
  "} elseif ($do -ceq 'remove') {",
  "  if (-not $ours) { 'done|gone'; exit 0 }",
  "  $task.Enabled = $false",
  "  if (-not (Quiet $task $wait)) { $task.Enabled = $true; 'done|stuck'; exit 0 }",
  "  $root.DeleteTask($name, 0)",
  "  'done|done'",
  "} elseif ($do -ceq 'validate') {",
  "  [void]$root.RegisterTaskDefinition($name, (Want), 1, $null, $null, 3, $null)",
  "  'done|done'",
  "}",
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
    put: (want, mode, restart, waitMs) =>
      doing({
        CLAWTRATE_TASK_DO: "put",
        CLAWTRATE_TASK_XML: want,
        CLAWTRATE_TASK_MODE: mode,
        CLAWTRATE_TASK_RESTART: restart ? "1" : "0",
        CLAWTRATE_TASK_WAIT_MS: String(waitMs),
      }),
    start: () => doing({ CLAWTRATE_TASK_DO: "start" }),
    restart: (waitMs) =>
      doing({ CLAWTRATE_TASK_DO: "restart", CLAWTRATE_TASK_WAIT_MS: String(waitMs) }),
    remove: (waitMs) =>
      doing({ CLAWTRATE_TASK_DO: "remove", CLAWTRATE_TASK_WAIT_MS: String(waitMs) }),
    validate: async (want) => {
      await doing({ CLAWTRATE_TASK_DO: "validate", CLAWTRATE_TASK_XML: want });
    },
  };
}
