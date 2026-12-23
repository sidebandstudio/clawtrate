// The window the Windows installer opens after an upgrade, as the upgrade trial (trial.ts) reads
// it. The installer reopens the app as a person's own start: `--updated` alone, with no data folder
// and no debugging port. Such a start keeps the account's ordinary data folder, so the trial seeds
// that folder on its disposable runner and reads the window from outside, through Windows and UI
// Automation, by the app's own process ID. Nothing here attaches to the app or changes it.

import { win32 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PRODUCT_NAME } from "../../apps/desktop/src/main/identity.ts";
import { SANDBOX_MARKERS, SANDBOX_SWITCHES } from "../../apps/desktop/src/setup/world.ts";

/** The account's ordinary data folder, which a person's own start of the installed app keeps. */
export const ordinaryProfile = (roamingAppData: string): string =>
  win32.join(roamingAppData, PRODUCT_NAME);

/** `env` without the variables that mark a run as automated: a start from it is a person's own. */
export function withoutMarkers(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const marked = new Set(SANDBOX_MARKERS.map((name) => name.toLowerCase()));
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !marked.has(name.toLowerCase())),
  );
}

/** The switches of a start the trial drives, which a person's own start never has. */
const TRIAL_SWITCHES = ["user-data-dir", ...SANDBOX_SWITCHES];

/** The switches of the trial's own on `commandLine`: none for a person's own start. */
export function trialSwitches(commandLine: string): string[] {
  return TRIAL_SWITCHES.filter((name) =>
    new RegExp(`(?:^|[\\s"])--${name}(?:[=\\s"]|$)`).test(commandLine),
  );
}

/** A row in the window named `name`, alone or followed by its state, as the rail names its rows. */
export function row(name: string): RegExp {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${literal}(,|$)`);
}

/** What one look at the app's window saw. */
export interface Look {
  /** The app process's top-level windows, as UI Automation lists them. */
  windows: { className: string; name: string }[];
  /** The names in its window's accessibility tree, in tree order. */
  names: string[];
  /** Whether Windows says the process answers its window's messages. */
  responding: boolean;
  /** Whether a running app holds the ordinary data folder's lock file. */
  held: boolean;
  /** The name of the element pressed, when a press was asked for and one matched. */
  pressed: string | null;
}

const MAX_ELEMENTS = 4000;
const MAX_NAMES = 2000;
const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;

/**
 * The PowerShell that looks at process `pid` once: its top-level windows, the names in its one app
 * window, whether it answers, and whether a running app holds `profile`'s lock file. With `press`,
 * it also presses the first element whose name matches, as UI Automation presses a button. It reads
 * only windows of that process. It prints one line of JSON for `parseLook`.
 */
export function lookScript(pid: number, profile: string, press?: RegExp): string {
  const id = Number(pid);
  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$ae = [Windows.Automation.AutomationElement]
$scope = [Windows.Automation.TreeScope]
$app = Get-Process -Id ${id}
# A running app keeps this file open in its data folder and shares it for reading only.
$lock = Join-Path ${quoted(profile)} 'lockfile'
$held = $false
if (Test-Path -LiteralPath $lock) {
  try { [IO.File]::Open($lock, 'Open', 'ReadWrite', 'ReadWrite, Delete').Dispose() }
  catch {
    $cause = $_.Exception
    while ($cause.InnerException) { $cause = $cause.InnerException }
    # A sharing violation: another process holds it open.
    if ($cause.HResult -eq -2147024864) { $held = $true } else { throw }
  }
}
$own = New-Object Windows.Automation.PropertyCondition($ae::ProcessIdProperty, ${id})
$windows = @($ae::RootElement.FindAll($scope::Children, $own))
$frames = @($windows | Where-Object { $_.Current.ClassName -like 'Chrome_WidgetWin_*' })
$names = New-Object 'Collections.Generic.List[string]'
$press = ${press ? quoted(press.source) : "$null"}
$pressed = $null
if ($frames.Count -eq 1) {
  $all = $frames[0].FindAll($scope::Descendants, [Windows.Automation.Condition]::TrueCondition)
  $count = [Math]::Min($all.Count, ${MAX_ELEMENTS})
  for ($i = 0; $i -lt $count; $i++) {
    # An element can go away between the search and the read.
    try { $name = $all[$i].Current.Name } catch { continue }
    if (-not $name) { continue }
    if ($names.Count -lt ${MAX_NAMES}) { $names.Add($name) }
    if ($null -ne $press -and $null -eq $pressed -and $name -cmatch $press) {
      $pattern = $null
      if ($all[$i].TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
        $pattern.Invoke()
        $pressed = $name
      }
    }
  }
}
ConvertTo-Json -Compress -Depth 4 -InputObject ([pscustomobject]@{
  windows = @($windows | ForEach-Object { [pscustomobject]@{ className = $_.Current.ClassName; name = $_.Current.Name } })
  names = $names.ToArray()
  responding = $app.Responding
  held = $held
  pressed = $pressed
})`;
}

/**
 * A list as PowerShell printed it: it may print a list of one as that one, none as null, and
 * Windows PowerShell 5.1 a list it wrapped as `{"value": [...], "Count": n}`.
 */
export function list(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value;
  const wrapped = value as { value?: unknown; Count?: unknown };
  if (Array.isArray(wrapped.value) && typeof wrapped.Count === "number") return wrapped.value;
  return [value];
}

/** `lookScript`'s output. */
export function parseLook(text: string): Look {
  const raw = JSON.parse(text) as Record<string, unknown>;
  return {
    windows: list(raw.windows).map((each) => {
      const { className, name } = (each ?? {}) as { className?: unknown; name?: unknown };
      return { className: String(className ?? ""), name: String(name ?? "") };
    }),
    names: list(raw.names).map(String),
    responding: raw.responding === true,
    held: raw.held === true,
    pressed: typeof raw.pressed === "string" ? raw.pressed : null,
  };
}

/** What keeps `look` from being the app's one window, answering: null when nothing does. */
export function windowFault(look: Look): string | null {
  const dialogs = look.windows.filter((each) => each.className === "#32770");
  if (dialogs.length > 0)
    return `a dialog is open: ${dialogs.map((each) => JSON.stringify(each.name)).join(", ")}`;
  const frames = look.windows.filter((each) => /^Chrome_WidgetWin_\d+$/.test(each.className));
  if (frames.length !== 1) return `${frames.length} app windows are open, not one`;
  if (frames[0]!.name !== PRODUCT_NAME)
    return `its window is titled ${JSON.stringify(frames[0]!.name)}`;
  if (!look.responding) return "Windows says it is not responding";
  return null;
}

export const shows = (look: Look, name: RegExp): boolean =>
  look.names.some((each) => name.test(each));

export type Failed = { error: string };
const failed = (error: unknown): Failed => ({ error: String(error).slice(0, 1000) });

/** A look as a check's record keeps it: short enough to read. */
export function summary(look: Look | Failed) {
  if ("error" in look) return look;
  return {
    windows: look.windows,
    responding: look.responding,
    held: look.held,
    pressed: look.pressed,
    fault: windowFault(look),
    names: look.names.slice(0, 120).map((name) => name.slice(0, 120)),
  };
}

export interface Seen {
  what: string;
  ok: boolean;
  seen: unknown;
}

/** How often to look, and for tests the clock and the wait between looks. */
export interface Pace {
  pause?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}

/**
 * Looks until `done` holds of what a look sees, or `ms` has passed: the last look either way, or
 * why it failed. A look that fails is looked at again.
 */
export async function lookUntil(
  look: () => Promise<Look>,
  ms: number,
  done: (look: Look) => boolean,
  pace: Pace = {},
): Promise<Look | Failed> {
  const now = pace.now ?? Date.now;
  const deadline = now() + ms;
  for (;;) {
    let last: Look | Failed;
    try {
      last = await look();
    } catch (error) {
      last = failed(error);
    }
    if (!("error" in last) && done(last)) return last;
    if (now() >= deadline) return last;
    await (pace.wait ?? sleep)(pace.pause ?? 2000);
  }
}

/** Whether `look` is the app's one window, answering, on the ordinary data folder. */
export const settled = (look: Look | Failed): look is Look =>
  !("error" in look) && windowFault(look) === null && look.held;

export interface Walk extends Pace {
  /** How the checks name the window, such as "the first window". */
  which: string;
  /** One look at the window; with `press`, pressing the first element whose name matches. */
  look: (press?: RegExp) => Promise<Look>;
  /** The bot made before the update, its second task, and the reply that task holds. */
  bot: string;
  task: string;
  reply: string;
  /** For a busy upgrade: the message whose run was going, and the states the engine may give it. */
  busy: { asked: string; states: RegExp } | null;
  /** How long the window may take to show the bot, and to answer each press, in milliseconds. */
  limits: { show: number; press: number };
}

/**
 * Reads the window as a person would use it: it must be the app's one window, answering, on the
 * data folder the upgrade began with, and show the bot. A press on the bot must show its second
 * task, and a press on that task its messages, and for a busy upgrade the run that was going. Each
 * step is a check with what was seen; the walk ends at the first step that fails. A window that is
 * missing, shows an error or a dialog, or shows another or an empty data folder fails.
 */
export async function walkWindow(walk: Walk): Promise<Seen[]> {
  const seen: Seen[] = [];
  const record = (what: string, ok: boolean, last: Look | Failed) => {
    seen.push({ what: `${walk.which} ${what}`, ok, seen: summary(last) });
    return ok;
  };
  const until = (ms: number, done: (look: Look) => boolean) =>
    lookUntil(() => walk.look(), ms, done, walk);
  /** Presses the first element matching `name`, then looks until `done`. */
  const pressThen = async (name: RegExp, done: (look: Look) => boolean) => {
    let pressed: Look | Failed;
    try {
      pressed = await walk.look(name);
    } catch (error) {
      pressed = failed(error);
    }
    if ("error" in pressed || pressed.pressed === null) return pressed;
    return until(walk.limits.press, done);
  };
  const answers = (look: Look | Failed): look is Look =>
    !("error" in look) && windowFault(look) === null;
  const holds = (look: Look | Failed) => !("error" in look) && look.held;

  const bot = row(walk.bot);
  const task = row(walk.task);
  const shown = await until(
    walk.limits.show,
    (look) => answers(look) && look.held && shows(look, bot),
  );
  const fine = record("is the app's one window, answering", answers(shown), shown);
  const ours = record("is on the data folder the upgrade began with", holds(shown), shown);
  const seeded = record(
    `shows ${walk.bot}, made before the update`,
    answers(shown) && shows(shown, bot),
    shown,
  );
  if (!fine || !ours || !seeded) return seen;

  const tasks = await pressThen(bot, (look) => shows(look, task));
  if (
    !record(
      `answers a press on ${walk.bot} with its task ${walk.task}`,
      answers(tasks) && shows(tasks, task),
      tasks,
    )
  )
    return seen;

  const messages = (look: Look) =>
    look.names.includes(walk.reply) && (walk.busy === null || look.names.includes(walk.busy.asked));
  const state = (look: Look) => walk.busy === null || walk.busy.states.test(look.names.join("\n"));
  const opened = await pressThen(task, (look) => messages(look) && state(look));
  if (
    !record(
      `answers a press on ${walk.task} with its messages`,
      answers(opened) && messages(opened),
      opened,
    )
  )
    return seen;
  if (walk.busy !== null)
    record(
      "shows the run that was going, with a state the engine gives it",
      answers(opened) && state(opened),
      opened,
    );
  return seen;
}
