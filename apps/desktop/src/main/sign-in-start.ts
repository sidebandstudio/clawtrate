// Clawtrate opens as its person signs in to Windows (#5665), with no window, beside the clock, so
// their bots work and their notifications arrive. It does so while bots live on this PC and "Keep
// running when the window closes" is on, by an entry in Windows' own startup list for the account:
//
//   HKCU\Software\Microsoft\Windows\CurrentVersion\Run
//     dev.clawtrate.desktop = "<the folder it is installed in>\Clawtrate.exe" --at-login
//
// Whether the person has that entry off in Windows is kept elsewhere, in a value of the same name
// under Explorer\StartupApproved\Run. Clawtrate only reads that one and never writes or deletes it,
// so off stays off through everything Clawtrate does to its entry. Electron's own
// `setLoginItemSettings` deletes it, both as it adds an entry and as it removes one (45.7,
// shell/browser/browser_win.cc), so it isn't used here. docs/decisions.md has the reasons.
//
// The installer and the uninstaller take the entry away too (packaging/installer.nsh).

import type { ClawtrateState, SignInStart } from "@clawtrate/core";
import { existsSync, realpathSync } from "node:fs";
import { win32 } from "node:path";
import { APP_ID, PRODUCT_NAME } from "./identity.ts";
import { botsHere, type AddedOnce } from "./login-item.ts";
import { runUpdatePowerShell } from "./private-update-directory.ts";
import { INSTALL_KEY, type RunScript } from "./windows-install.ts";

/** The switch the entry starts Clawtrate with. The installer has the same words. */
export const SIGN_IN_SWITCH = "at-login";
/** The file in the data folder that says Clawtrate added its entry. The installer deletes it. */
export const SIGN_IN_MARK = "sign-in-start";
/** The longest command Windows runs from its startup list, in characters. */
const LONGEST_COMMAND = 260;
/** PowerShell's first start on a PC can take most of a minute while the person signs in. */
const POWERSHELL_MS = 60_000;

/** A person's own installed Windows app, which nothing automates: the only one that has an entry. */
export const personsOwnWindowsApp = (platform: string, packaged: boolean, kind: string): boolean =>
  platform === "win32" && packaged && kind === "production";

/** Whether bots live on this PC's own engine. Null until the engine has said which bots it has. */
export function botsLiveHere(state: ClawtrateState | null): boolean | null {
  if (state?.connection.status !== "connected" || !state.discovery.botsRead) return null;
  return botsHere(state);
}

/** What the registry held at one look. */
export type StartupLook = {
  /** The value under Clawtrate's name; `text` is null for one that is no plain string. */
  entry: { text: string | null } | null;
  /** The person's choice in Windows. Off too when it is there and can't be read. */
  windows: "on" | "off" | "unreadable";
  /** The folder the installer registered for this account alone, and the one for everyone. */
  forOne: string | null;
  forEveryone: string | null;
  /** Whether this call changed the entry. */
  did: boolean;
};

/** Windows' startup list, by the three things Clawtrate does with it. */
export type StartupList = {
  look(): Promise<StartupLook>;
  /** Puts `command` under Clawtrate's name, only while `before` is what is there. */
  write(before: string | null, command: string): Promise<StartupLook>;
  /** Deletes the value under Clawtrate's name, only while `before` is what is there. */
  remove(before: string): Promise<StartupLook>;
};

const VERSION = "Software\\Microsoft\\Windows\\CurrentVersion";
export const STARTUP_KEYS = {
  run: `${VERSION}\\Run`,
  approved: `${VERSION}\\Explorer\\StartupApproved\\Run`,
  install: INSTALL_KEY,
};

// Every key is opened to read, except Run for a write or a removal. A text is answered in base64, as
// Windows PowerShell writes other letters of a folder's name in the console's own code page. No
// cmdlet is used: one started from a newer PowerShell's window finds that one's modules, not its own.
const script = `
$ErrorActionPreference='Stop'
$name=$env:CLAWTRATE_SIGN_IN_NAME
$run=$env:CLAWTRATE_SIGN_IN_RUN
$user=[Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser','Registry64')
$machine=[Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine','Registry64')
function Read-Value($root,$path,$name) {
  $key=$root.OpenSubKey($path)
  if ($null -eq $key) { return $null }
  try {
    $value=$key.GetValue($name,$null,'DoNotExpandEnvironmentNames')
    if ($null -eq $value) { return $null }
    $kind=[string]$key.GetValueKind($name)
    if ($kind -eq 'String') { $text=[string]$value } else { $text=$null }
    if ($kind -eq 'Binary' -and $value.Length -gt 0) { $first=[int]$value[0] } else { $first=$null }
    return @{ text=$text; first=$first }
  } finally { $key.Dispose() }
}
$entry=Read-Value $user $run $name
$did=$false
$what=$env:CLAWTRATE_SIGN_IN_DO
if ($what) {
  $before=$env:CLAWTRATE_SIGN_IN_BEFORE
  if ($before) { $same=$null -ne $entry -and $entry.text -ceq $before } else { $same=$null -eq $entry }
  if ($same) {
    if ($what -eq 'write') {
      $key=$user.CreateSubKey($run)
      try { $key.SetValue($name,$env:CLAWTRATE_SIGN_IN_COMMAND,'String') } finally { $key.Dispose() }
    } else {
      $key=$user.OpenSubKey($run,$true)
      try { $key.DeleteValue($name) } finally { $key.Dispose() }
    }
    $did=$true
    $entry=Read-Value $user $run $name
  }
}
$windows='unreadable'
try {
  $choice=Read-Value $user $env:CLAWTRATE_SIGN_IN_APPROVED $name
  if ($null -eq $choice) { $windows='on' }
  elseif ($choice.first -eq 2 -or $choice.first -eq 6) { $windows='on' }
  elseif ($null -ne $choice.first -and $choice.first % 2 -eq 1) { $windows='off' }
} catch {}
$one=Read-Value $user $env:CLAWTRATE_SIGN_IN_INSTALL 'InstallLocation'
$all=Read-Value $machine $env:CLAWTRATE_SIGN_IN_INSTALL 'InstallLocation'
function Say($value) {
  if ($null -eq $value) { return 'none' }
  if ($null -eq $value.text) { return 'other' }
  return 'text ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($value.text))
}
[Console]::Out.Write((@((Say $entry),$windows,(Say $one),(Say $all),[string]$did) -join '|'))
`;

/** A plain string as the script says it; null for none and for a value of another kind. */
const textOf = (said: string | undefined): string | null =>
  said?.startsWith("text ") ? Buffer.from(said.slice(5), "base64").toString("utf8") : null;

/** The account's own startup list. Tests name keys of their own, and run the script their way. */
export function windowsStartupList(
  keys: typeof STARTUP_KEYS = STARTUP_KEYS,
  run: RunScript = runUpdatePowerShell,
): StartupList {
  const ask = async (values: Record<string, string>): Promise<StartupLook> => {
    const { stdout } = await run(
      script,
      {
        CLAWTRATE_SIGN_IN_NAME: APP_ID,
        CLAWTRATE_SIGN_IN_RUN: keys.run,
        CLAWTRATE_SIGN_IN_APPROVED: keys.approved,
        CLAWTRATE_SIGN_IN_INSTALL: keys.install,
        CLAWTRATE_SIGN_IN_DO: "",
        CLAWTRATE_SIGN_IN_BEFORE: "",
        CLAWTRATE_SIGN_IN_COMMAND: "",
        ...values,
      },
      POWERSHELL_MS,
    );
    const [entry, windows, forOne, forEveryone, did, ...more] = stdout.trim().split("|");
    if (did === undefined || more.length > 0) throw new Error("The startup list gave no answer.");
    return {
      entry: entry === "none" ? null : { text: textOf(entry) },
      windows: windows === "on" || windows === "off" ? windows : "unreadable",
      forOne: textOf(forOne),
      forEveryone: textOf(forEveryone),
      did: did === "True",
    };
  };
  return {
    look: () => ask({}),
    write: (before, command) =>
      ask({
        CLAWTRATE_SIGN_IN_DO: "write",
        CLAWTRATE_SIGN_IN_BEFORE: before ?? "",
        CLAWTRATE_SIGN_IN_COMMAND: command,
      }),
    remove: (before) => ask({ CLAWTRATE_SIGN_IN_DO: "remove", CLAWTRATE_SIGN_IN_BEFORE: before }),
  };
}

const EXE = `${PRODUCT_NAME}.exe`;
/** The entry for the app in `folder`, spelled as the installer spells it to take it away. */
export const signInCommand = (folder: string) => `"${folder}\\${EXE}" --${SIGN_IN_SWITCH}`;
/** The folder of the app an entry of Clawtrate's starts, or null for any other command. */
function folderOf(text: string | null): string | null {
  const folder = /^"([^"]+)\\[^"\\]+" /.exec(text ?? "")?.[1];
  return folder && same(text!, signInCommand(folder)) ? folder : null;
}
/** As Windows compares paths. */
const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

/** Whether two paths name one folder: by their words, else by what they lead to. */
function sameFolder(one: string, other: string): boolean {
  if (same(one, other)) return true;
  try {
    return same(realpathSync.native(one), realpathSync.native(other));
  } catch {
    return false;
  }
}

/**
 * Keeps the entry as the setting, the bots and Windows have it, at each `settle`, and answers what
 * Settings says of it. A person who turned it off in Windows, or deleted it, has said no: neither
 * is ever undone. `once` is kept from before the entry is written until Clawtrate itself takes it
 * away, so an entry that is missing with it kept was deleted by the person.
 */
export function signInStart({
  list,
  app,
  keepsRunning,
  bots,
  once,
  exists = existsSync,
  isSame = sameFolder,
}: {
  list: StartupList;
  /** The running program. */
  app: string;
  keepsRunning(): boolean;
  bots(): boolean | null;
  once: AddedOnce;
  exists?: (path: string) => boolean;
  isSame?: (one: string, other: string) => boolean;
}): { settle(): Promise<SignInStart> } {
  const inUse = win32.dirname(app);
  const here = (folder: string | null): folder is string =>
    folder !== null && isSame(folder, inUse);

  async function now(): Promise<SignInStart> {
    const look = await list.look();
    const everyone = here(look.forEveryone);
    // A copy the installer doesn't know, as one that was only unpacked, has no entry.
    if (!everyone && !here(look.forOne)) return "none";
    const text = look.entry?.text ?? null;
    const folder = folderOf(text);
    // Clawtrate's own: this install's, or one whose app is no longer there.
    const own =
      text !== null && folder !== null && (here(folder) || !exists(win32.join(folder, EXE)))
        ? text
        : null;
    const keeps = keepsRunning();
    const live = bots();
    if (everyone || !keeps || live === false) {
      if (own !== null) await remove(own);
      return everyone && keeps && (own !== null || !look.entry) ? "everyone" : "none";
    }
    const state = (now: StartupLook) => (now.windows === "on" ? "on" : "off-in-windows");
    const command = signInCommand(look.forOne!);
    if (own !== null && same(own, command)) {
      if (!once.added()) once.mark();
      return state(look);
    }
    if (live === null || command.length > LONGEST_COMMAND) return "none";
    if (own !== null) {
      // An older place of this install. One that Windows has off is left as it is.
      if (look.windows !== "on") return "off-in-windows";
      const after = await list.write(own, command);
      return after.entry?.text === command ? state(after) : "none";
    }
    // Under Clawtrate's name, but another copy's or changed by hand.
    if (look.entry) return "none";
    if (once.added()) return "removed";
    // Off, as far as anyone can tell. Added with it off, it is listed in Windows to be turned on.
    if (look.windows === "unreadable") return "off-in-windows";
    if (!once.mark()) return "none";
    const after = await list.write(null, command).catch(() => null);
    if (after?.entry?.text === command) return state(after);
    once.unmark();
    return "none";
  }

  // The mark goes first: an entry without one is taken as Clawtrate's own at the next look.
  async function remove(text: string): Promise<void> {
    once.unmark();
    const after = await list.remove(text).catch(() => null);
    // Gone meanwhile by the person's hand, or still there.
    if (!after?.did) once.mark();
  }

  // One at a time, and one that waits its turn answers everyone who asks meanwhile.
  let last: Promise<unknown> = Promise.resolve();
  let next: Promise<SignInStart> | null = null;
  return {
    settle() {
      if (next) return next;
      const turn = last.then(() => {
        next = null;
        // A look that fails changes nothing, and nothing is said.
        return now().catch((): SignInStart => "none");
      });
      next = turn;
      last = turn;
      return turn;
    },
  };
}
