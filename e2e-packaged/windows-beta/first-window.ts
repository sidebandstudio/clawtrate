// The window the Windows installer opens after an upgrade, as the upgrade trial (trial.ts) reads
// it. The installer reopens the app as a person's own start: `--updated` alone, with no data folder
// and no debugging port. Such a start keeps the account's ordinary data folder, so the trial seeds
// that folder on its disposable runner and reads the window from outside, through Windows and UI
// Automation, by the app's own process ID. Nothing here attaches to the app or changes it.
//
// A person's own start is not scripted: its engine gets the account's real agents. So the trial
// only reads such a window and presses the rows of the bot and its task, and sends nothing there.

import { win32 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PRODUCT_NAME } from "../../apps/desktop/src/main/identity.ts";
import { isNewer, parseVersion } from "../../apps/desktop/src/main/update/version.ts";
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

/**
 * The switches of the trial's own on `commandLine`: none for a person's own start. Windows takes a
 * switch after `--`, `-` or `/`, in any case.
 */
export function trialSwitches(commandLine: string): string[] {
  return TRIAL_SWITCHES.filter((name) =>
    new RegExp(`(?:^|[\\s"])(?:--|-|/)${name}(?:[=\\s"]|$)`, "i").test(commandLine),
  );
}

/**
 * Whether `commandLine` is the installer's start of `exe` after an update: that executable, quoted
 * or not, then `--updated` and nothing else (apps/desktop/src/main/windows-install.ts). A blank
 * line, which Windows gives for a process it can't read, is not.
 */
export function installerStart(commandLine: string, exe: string): boolean {
  const line = commandLine.trim();
  const lower = line.toLowerCase();
  const path = exe.toLowerCase();
  const rest = !path
    ? null
    : lower.startsWith(`"${path}"`)
      ? line.slice(path.length + 2)
      : lower.startsWith(path)
        ? line.slice(path.length)
        : null;
  return rest !== null && /^\s+--updated$/.test(rest);
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A row in the window named `name`, alone or followed by its state, as the rail names its rows. */
export function row(name: string): RegExp {
  return new RegExp(`^${escaped(name)}(,|$)`);
}

/**
 * What a task shows of a run that was going when the app restarted, once the restart ended it: it
 * couldn't continue, or it stopped (packages/ui/src/live.ts, `restartNoteOf`, and the line an
 * earlier engine's restart stop draws). Not the run's own last words, which were there before the
 * update.
 */
export const restartEndings = (bot: string): string[] => [
  `${bot} couldn't continue after the engine restarted.`,
  `${bot} stopped when Clawtrate restarted.`,
];

/** The line of a run its agent took up again after a restart. */
const resumed = (bot: string) => `${bot} picked up where it left off after the engine restarted.`;

/** Any of `restartEndings(bot)`, for `Walk.busy.states`. */
export const restartStates = (bot: string): RegExp =>
  new RegExp(restartEndings(bot).map(escaped).join("|"));

/**
 * Which ending of a run the restart stopped `text` shows. `resumed` is a run an agent took up
 * again, which on a person's own start would be a real agent's work, so it never passes. A caller
 * passes only what follows the message whose run was going: an ending before it is another run's.
 */
export function runState(
  text: string,
  bot: string,
): "unable-to-continue" | "stopped" | "resumed" | "none" {
  const [unable, stopped] = restartEndings(bot);
  if (text.includes(resumed(bot))) return "resumed";
  if (text.includes(unable!)) return "unable-to-continue";
  if (text.includes(stopped!)) return "stopped";
  return "none";
}

/** What one look at the app's window saw. */
export interface Look {
  /** The app process's top-level windows, as UI Automation lists them. */
  windows: { className: string; name: string }[];
  /**
   * Dialogs in its one window: a window it owns, such as a message box, which UI Automation puts
   * under its owner (`window`, or `other` with no name when another process made it), or a dialog
   * in the page (`page`). `parseLook` always gives it.
   */
  dialogs?: { kind: string; name: string }[];
  /** The names in its window's accessibility tree, in tree order. */
  names: string[];
  /** Whether Windows says the process answers its window's messages. */
  responding: boolean;
  /** Whether this process, and no other, holds the ordinary data folder's lock file. */
  held: boolean;
  /** The processes the Restart Manager says hold that lock file. `parseLook` always gives it. */
  holders?: number[];
  /** The name of the element pressed, when a press was asked for and one matched. */
  pressed: string | null;
}

const MAX_ELEMENTS = 4000;
const MAX_NAMES = 2000;
const MAX_DIALOGS = 10;
const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** Lists the processes that have a file open, through Windows' Restart Manager. */
const LOCK_HOLDERS = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class LockHolders {
  [StructLayout(LayoutKind.Sequential)]
  struct UniqueProcess { public int Id; public int StartLow; public int StartHigh; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct ProcessInfo {
    public UniqueProcess Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string App;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
    public int Type;
    public int Status;
    public int Session;
    [MarshalAs(UnmanagedType.Bool)] public bool Restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmStartSession(out uint session, int flags, StringBuilder key);
  [DllImport("rstrtmgr.dll")]
  static extern int RmEndSession(uint session);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmRegisterResources(uint session, uint fileCount, string[] files, uint appCount,
    IntPtr apps, uint serviceCount, string[] services);
  [DllImport("rstrtmgr.dll")]
  static extern int RmGetList(uint session, out uint needed, ref uint count,
    [In, Out] ProcessInfo[] infos, out uint reasons);
  public static int[] Of(string path) {
    uint session;
    if (RmStartSession(out session, 0, new StringBuilder(64)) != 0)
      throw new InvalidOperationException("RmStartSession");
    try {
      if (RmRegisterResources(session, 1, new string[] { path }, 0, IntPtr.Zero, 0, null) != 0)
        throw new InvalidOperationException("RmRegisterResources");
      // 234, more data: the list grew between the count and the read.
      for (int attempt = 0; attempt < 3; attempt++) {
        uint needed, reasons, count = 0;
        int said = RmGetList(session, out needed, ref count, null, out reasons);
        if (said == 0) return new int[0];
        if (said != 234) throw new InvalidOperationException("RmGetList");
        ProcessInfo[] infos = new ProcessInfo[needed];
        count = needed;
        said = RmGetList(session, out needed, ref count, infos, out reasons);
        if (said == 234) continue;
        if (said != 0) throw new InvalidOperationException("RmGetList");
        int[] ids = new int[count];
        for (int i = 0; i < count; i++) ids[i] = infos[i].Process.Id;
        return ids;
      }
      throw new InvalidOperationException("RmGetList");
    } finally {
      RmEndSession(session);
    }
  }
}
'@`;

/**
 * The PowerShell that looks at process `pid` once: its top-level windows, the names and dialogs in
 * its one app window, whether it answers, and which processes hold `profile`'s lock file. With
 * `press`, it also presses the first element whose name matches, as UI Automation presses a button.
 * It reads only elements of that process, at most a fixed number of them, and looks for the
 * windows the app window owns and the dialogs in its page apart from that walk, so a long page
 * can't hide one. It prints one line of JSON for `parseLook`.
 */
export function lookScript(pid: number, profile: string, press?: RegExp): string {
  const id = Number(pid);
  return `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
${LOCK_HOLDERS}
$ae = [Windows.Automation.AutomationElement]
$scope = [Windows.Automation.TreeScope]
$app = Get-Process -Id ${id}
# A running app keeps this file open in its data folder: it must be this process alone.
$lock = Join-Path ${quoted(profile)} 'lockfile'
$holders = @()
if (Test-Path -LiteralPath $lock) { $holders = @([LockHolders]::Of($lock)) }
$held = $holders.Count -eq 1 -and $holders[0] -eq ${id}
# Only this process's elements: its own windows, and what they hold.
$own = New-Object Windows.Automation.PropertyCondition($ae::ProcessIdProperty, ${id})
$windows = @($ae::RootElement.FindAll($scope::Children, $own))
$frames = @($windows | Where-Object { $_.Current.ClassName -like 'Chrome_WidgetWin_*' })
$names = New-Object 'Collections.Generic.List[string]'
$dialogs = New-Object 'Collections.Generic.List[object]'
$press = ${press ? quoted(press.source) : "$null"}
$pressed = $null
if ($frames.Count -eq 1) {
  $frame = $frames[0]
  # A window the app window owns, such as a message box: UI Automation puts it under its owner.
  # One another process made counts too, but nothing of it is read.
  $window = New-Object Windows.Automation.PropertyCondition($ae::ControlTypeProperty, [Windows.Automation.ControlType]::Window)
  foreach ($each in @($frame.FindAll($scope::Children, $window))) {
    if ($dialogs.Count -ge ${MAX_DIALOGS}) { break }
    $kind = 'other'
    $name = ''
    try {
      if ($each.Current.ProcessId -eq ${id}) { $kind = 'window'; $name = [string]$each.Current.Name }
    } catch {}
    $dialogs.Add([pscustomobject]@{ kind = $kind; name = $name })
  }
  # A dialog in the page. Chromium gives the dialog and alertdialog roles the Window control type,
  # in any language, and no other element it draws (ui/accessibility/platform/ax_platform_node_win.cc).
  # An element of the page has no window handle of its own; a window the app window owns does, and
  # was looked at above.
  $inPage = [Windows.Automation.AndCondition]::new([Windows.Automation.Condition[]]@($own, $window))
  foreach ($each in @($frame.FindAll($scope::Descendants, $inPage))) {
    if ($dialogs.Count -ge ${MAX_DIALOGS}) { break }
    $name = ''
    try {
      # A read that fails gives no handle, so the element still counts.
      if ([int]$each.Current.NativeWindowHandle -ne 0) { continue }
      $name = [string]$each.Current.Name
    } catch {}
    $dialogs.Add([pscustomobject]@{ kind = 'page'; name = $name })
  }
  $all = $frame.FindAll($scope::Descendants, $own)
  $count = [Math]::Min($all.Count, ${MAX_ELEMENTS})
  for ($i = 0; $i -lt $count; $i++) {
    # An element can go away between the search and the read.
    try { $name = $all[$i].Current.Name } catch { continue }
    if (-not $name) { continue }
    if ($names.Count -lt ${MAX_NAMES}) { $names.Add($name) }
    if ($null -ne $press -and $null -eq $pressed -and $name -cmatch $press) {
      # A button that also opens a menu, as the rail's rows do (aria-haspopup), offers Expand
      # instead of Invoke; Chromium answers either with the button's own action. A press that
      # fails leaves it unpressed.
      $pattern = $null
      try {
        if ($all[$i].TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
          $pattern.Invoke()
          $pressed = $name
        } elseif ($all[$i].TryGetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern) -and
          $pattern.Current.ExpandCollapseState -ne [Windows.Automation.ExpandCollapseState]::Expanded) {
          $pattern.Expand()
          $pressed = $name
        }
      } catch {}
    }
  }
}
ConvertTo-Json -Compress -Depth 4 -InputObject ([pscustomobject]@{
  windows = @($windows | ForEach-Object { [pscustomobject]@{ className = $_.Current.ClassName; name = $_.Current.Name } })
  dialogs = $dialogs.ToArray()
  names = $names.ToArray()
  responding = $app.Responding
  held = $held
  holders = @($holders)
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
    dialogs: list(raw.dialogs).map((each) => {
      const { kind, name } = (each ?? {}) as { kind?: unknown; name?: unknown };
      return { kind: String(kind ?? ""), name: String(name ?? "") };
    }),
    names: list(raw.names).map(String),
    responding: raw.responding === true,
    held: raw.held === true,
    holders: list(raw.holders).filter((each): each is number => Number.isInteger(each)),
    pressed: typeof raw.pressed === "string" ? raw.pressed : null,
  };
}

/** What keeps `look` from being the app's one window, answering, in fixed words: null when nothing does. */
export function windowFault(look: Look): string | null {
  const dialogs = look.windows.filter((each) => each.className === "#32770");
  if (dialogs.length > 0 || (look.dialogs?.length ?? 0) > 0) return "a dialog is open";
  const frames = look.windows.filter((each) => /^Chrome_WidgetWin_\d+$/.test(each.className));
  if (frames.length !== 1) return `${frames.length} app windows are open, not one`;
  if (frames[0]!.name !== PRODUCT_NAME) return "its window has another title";
  if (!look.responding) return "Windows says it is not responding";
  return null;
}

/**
 * The first Windows Beta that puts its window away on a close (#5498), or null until it is tagged.
 * Set it in the change that tags that Beta (docs/development/releases.md). From it on, the trial
 * requires a close to put the window away: a build older than it quits.
 */
export const STAYS_OPEN_SINCE: string | null = null;

/**
 * Whether a build at `version` must put its window away on a close: it is `STAYS_OPEN_SINCE` or
 * later. A build before it may still do so when it has an icon in the notification area, which no
 * build before #5498 has (`closeWatch`).
 */
export function putsWindowAway(version: string, since: string | null = STAYS_OPEN_SINCE): boolean {
  const first = parseVersion(since);
  const build = parseVersion(version);
  if (first === null || build === null) return false;
  return !isNewer(first, build);
}

/**
 * How long the app must run on, answering, with no window of its own showing and its icon in the
 * notification area, before a close counts as putting the window away (#5498).
 */
export const AWAY_MS = 3_000;

/**
 * Follows one close, look by look: `quit` once the process has gone, and `away` once it has run on
 * for `AWAY_MS`, answering, with no window of its own showing and Electron's host window of its
 * icon in the notification area there (`host`). Null while neither is sure: a look that failed,
 * any window that shows, a process that doesn't answer and no icon host start the wait again. A
 * build from before #5498 has no icon and quits; a later one puts its window away and keeps
 * running, with the icon.
 */
export function closeWatch(now: () => number = Date.now) {
  let since: number | null = null;
  return (
    running: boolean,
    look: Look | Failed | null,
    host: boolean | null,
  ): "quit" | "away" | null => {
    if (!running) return "quit";
    const away =
      look !== null && !("error" in look) && look.responding && look.windows.length === 0;
    if (!away || host !== true) {
      since = null;
      return null;
    }
    since ??= now();
    return now() - since >= AWAY_MS ? "away" : null;
  };
}

export const shows = (look: Look, name: RegExp): boolean =>
  look.names.some((each) => name.test(each));

export type Failed = { error: string };

/** A look that failed, in fixed words: what PowerShell said can hold the script and its paths. */
const failed = (error: unknown): Failed => ({
  error: /Cannot find a process with the process identifier/.test(String(error))
    ? "the process is gone"
    : "the look failed",
});

/** At most this many of a window's texts go in a check's record, each cut to this length. */
const KEPT_TEXTS = 60;
const KEPT_LENGTH = 80;

/**
 * A text from the window as a check's record keeps it, cut short: null for one that could be a
 * path, an address, an e-mail address or a command line's switch, which stay off the record.
 */
export function kept(text: string): string | null {
  if (/[\\/@]|^[a-z]:|--/i.test(text)) return null;
  return text.slice(0, KEPT_LENGTH);
}

const keptAll = (texts: string[]) => texts.flatMap((text) => kept(text) ?? []).slice(0, KEPT_TEXTS);

/**
 * A look as a check's record keeps it: short, and none of its text that could be private. Of the
 * lock's holders it keeps only how many there were: another holder's ID says nothing of the app.
 */
export function summary(look: Look | Failed) {
  if ("error" in look) return look;
  return {
    windows: look.windows
      .slice(0, MAX_DIALOGS)
      .map((each) => ({ className: kept(each.className) ?? "", name: kept(each.name) ?? "" })),
    dialogs: (look.dialogs ?? [])
      .slice(0, MAX_DIALOGS)
      .map((each) => ({ kind: kept(each.kind) ?? "", name: kept(each.name) ?? "" })),
    responding: look.responding,
    held: look.held,
    holders: (look.holders ?? []).length,
    pressed: look.pressed === null ? null : kept(look.pressed),
    fault: windowFault(look),
    names: keptAll(look.names),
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
  /** For a busy upgrade: the message whose run was going, and how the restart may have ended it. */
  busy: { asked: string; states: RegExp } | null;
  /** How long the window may take to show the bot, and to answer each press, in milliseconds. */
  limits: { show: number; press: number };
}

/**
 * Reads the window as a person would use it: it must be the app's one window, answering, on the
 * data folder the upgrade began with, and show the bot. A press on the bot must show its second
 * task, and a press on that task its messages, and for a busy upgrade how the restart ended the run
 * that was going. Each step is a check with what was seen; the walk ends at the first step that
 * fails. A window that is missing, shows an error or a dialog, or shows another or an empty data
 * folder fails, and so does a step with nothing to press, even when what it should show is there.
 * A dialog fails the step in which any look saw it, even when a later look of that step is clean.
 */
export async function walkWindow(walk: Walk): Promise<Seen[]> {
  const seen: Seen[] = [];
  /** The first look that saw a dialog, which fails the step it came in and so ends the walk. */
  let dialog: Look | null = null;
  const look = async (press?: RegExp) => {
    const last = await walk.look(press);
    if (dialog === null && windowFault(last) === "a dialog is open") dialog = last;
    return last;
  };
  const record = (what: string, ok: boolean, last: Look | Failed) => {
    seen.push({ what: `${walk.which} ${what}`, ok, seen: summary(last) });
    return ok;
  };
  const until = (ms: number, done: (look: Look) => boolean) =>
    lookUntil(() => look(), ms, done, walk);
  /** Presses the first element matching `name`, then looks until `done`. Only a press counts. */
  const pressThen = async (name: RegExp, done: (look: Look) => boolean) => {
    let pressed: Look | Failed;
    try {
      pressed = await look(name);
    } catch (error) {
      pressed = failed(error);
    }
    if ("error" in pressed) return pressed;
    if (pressed.pressed === null || !name.test(pressed.pressed))
      return { error: "nothing it names could be pressed" };
    return until(walk.limits.press, done);
  };
  /** The step's last look, or the look of a dialog it saw on the way, which then fails it. */
  const step = (last: Look | Failed): Look | Failed => dialog ?? last;
  const answers = (look: Look | Failed): look is Look =>
    !("error" in look) && windowFault(look) === null;
  const holds = (look: Look | Failed) => !("error" in look) && look.held;

  const bot = row(walk.bot);
  const task = row(walk.task);
  const shown = await until(
    walk.limits.show,
    (look) => answers(look) && look.held && shows(look, bot),
  );
  const fine = record(
    "is the app's one window, answering",
    dialog === null && answers(shown),
    step(shown),
  );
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
      dialog === null && answers(tasks) && shows(tasks, task),
      step(tasks),
    )
  )
    return seen;

  const messages = (look: Look) =>
    look.names.includes(walk.reply) && (walk.busy === null || look.names.includes(walk.busy.asked));
  const state = (look: Look) => {
    if (walk.busy === null) return true;
    // Only what follows the message whose run was going: an ending before it is another run's.
    const at = look.names.indexOf(walk.busy.asked);
    const after = at < 0 ? "" : look.names.slice(at + 1).join("\n");
    return walk.busy.states.test(after) && runState(look.names.join("\n"), walk.bot) !== "resumed";
  };
  const opened = await pressThen(task, (look) => messages(look) && state(look));
  if (
    !record(
      `answers a press on ${walk.task} with its messages`,
      dialog === null && answers(opened) && messages(opened),
      step(opened),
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
