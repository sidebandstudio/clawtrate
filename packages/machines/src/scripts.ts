// The scripts the package runs on a box, each a constant. A script is run as
// `sh -c '<script>' sh <arg> …`: its values come after it as positional arguments, each checked
// against its pattern and quoted by `shellQuote`; no value is ever put into a script's text. Each
// script is one line with no `'`, so `shellQuote` leaves it whole and any shell a person signs in
// with hands it to `sh` unchanged.
import { NO_PROGRAM, shellQuote } from "./checks.ts";
import { ENGINE_PROGRAM } from "./look.ts";

/** The command for `script` with its checked `args`: `sh -c '<script>' sh '<arg>' …`. */
export function scriptCommand(script: string, args: readonly string[]): string {
  return ["sh -c", shellQuote(script), "sh", ...args.map(shellQuote)].join(" ");
}

/** Prints one `key=length:value` line, as the look's script does. */
const PUT = `put() { printf "%s=%s:%s\\n" "$1" "\${#2}" "$2"; }`;
/** Leaves with a `result` line of a fixed word, and an `at` line when one is given. */
const FIN_PLAIN = `fin() { put result "$1"; if [ -n "$2" ]; then put at "$2"; fi; exit 0; }`;
/** Refuses root, and a home that is not an absolute path. */
const HOME_GUARD = [
  `if [ "$(id -u)" = 0 ]; then fin "$fail" root; fi`,
  `case $HOME in /?*) ;; *) fin "$fail" home;; esac`,
];
/** Renames a new link over an old one: `mv -h` on macOS, `mv -T` elsewhere, so a link to a folder is replaced, never moved into. */
const MV_LINK = `mvlink() { if [ "$(uname -s)" = Darwin ]; then mv -h -f "$1" "$2"; else mv -T -f "$1" "$2"; fi; }`;

/** The most bytes of the unpacked program's `--version --json` answer the install script keeps. */
export const VERSION_ANSWER_LIMIT = 4096;

/** A lock older than this many minutes is a gone run's, and is taken over: past the install's own time limit. */
export const INSTALL_LOCK_STALE_MINUTES = 30;

/**
 * Install. Arguments: `$1` version, `$2` URL, `$3` size, `$4` SHA-256, `$5` target (one of the
 * package's four constant words) and `$6` the look's home. Tools: `sh` and its built-ins (`printf`,
 * `test`, `command`, `trap`, `umask`, `case`), `id`, `uname`, `mkdir`, `rmdir`, `mktemp`, `find`, `grep`,
 * `curl` or `wget`, `head`, `wc`, `cat`, `shasum` or `sha256sum`, `tar` (with gzip), `ls`,
 * `readlink`, `rm`, `mv`, `ln`. It trusts no tool's output but what it asked for with a fixed
 * argument list, and signals nothing.
 * 1. Refuses root, and runs only in the look's home.
 * 2. Makes `~/.clawtrate-engine/program` (0700, as `umask 077` makes everything it creates). Where
 *    it, the lock or the temporary folder can't be made because `mkdir` or `mktemp`, in the C
 *    locale, says "No space left on device", the install fails at `space` (`cant`).
 * 3. One install at a time: makes the folder `program/.install-lock` with `mkdir`, which only one
 *    run can do; a second run answers `busy`. A lock older than `INSTALL_LOCK_STALE_MINUTES`
 *    (`find -mmin`) was left by a run that is gone, and is taken over the same way, by one run only.
 *    A lock that can't be made with no younger one there is `folder`: no wait would help.
 *    The lock is removed on every way out, a signal's included.
 * 4. Refuses a `current` that is there but is not a link (`current`): it is never moved into.
 * 5. Makes a temporary folder in `program/` with `mktemp -d`, removed on every way out. Every name
 *    it makes on the way, the new links included, is inside it, so nothing of one run is another's.
 * 6. Downloads with `curl` (https only, redirects to https only, at most 5, 15 minutes), else
 *    `wget` (5 redirects, a minute's silence at most; it can't hold a redirect to https, so the size
 *    and hash are what guard it), through `head -c` one byte past the size, keeping the tool's exit
 *    code: too many bytes or a wrong size is `checksum-mismatch`, a tool that failed or none is
 *    `no-download`. The download is written by `head`, the pipeline's last program: when it fails,
 *    the file could not be written (a full disk, or a quota), and the install fails at `space`.
 * 7. Checks the SHA-256 (`shasum -a 256`, else `sha256sum`; neither: nothing is installed).
 * 8. Unpacks with `tar` into the temporary folder (`space` when `tar`, in the C locale, says "No
 *    space left on device", as GNU's does; another `tar` that does not say so is `unpack`), and requires the one top folder
 *    `clawtrate-engine-<version>-<target>` to be whole (`whole`): it, `bin` and `lib` folders and no
 *    links, and `bin/clawtrate-engine`, `lib/node` and `lib/engine.mjs` plain files.
 * 9. Runs the unpacked program's `--version --json`, its first `VERSION_ANSWER_LIMIT` bytes into a
 *    file in the temporary folder (`head -c`, which ends a program that prints on), and its exit
 *    status into another, as the download keeps its tool's. A status other than 0 is `start`: the
 *    program did not run, or did not finish its answer (126 or 127 when the system cannot run it or
 *    a library is missing, a signal's status when it crashed or was ended for printing on). Status 0
 *    is the version check's own: the file's first line must start `{"version":"<version>",`, else
 *    `version`. Nothing the program printed leaves the box.
 * 10. Puts it at `program/<version>`. A folder of that name that `current` names and that is whole
 *    is kept. Any other, the one `current` names included when it is not whole, is renamed into the
 *    temporary folder (removed with it) and the checked copy renamed into its place: two renames in
 *    one folder, so `current` points at nothing only between them. An engine running from the old
 *    copy keeps the files it has open and runs on; the next step's `service install` starts it again
 *    on the new one.
 * 11. Points `current` at it: a new link, made in the temporary folder, renamed over the old
 *    (`mvlink`).
 * 12. Makes `~/.local/bin` if needed (it and `~/.local` with the usual 0755, as other programs of
 *    the person share them; `~/.clawtrate-engine` and all under it stay 0700) and its
 *    `clawtrate-engine` link to `program/current/bin/clawtrate-engine` the same way; a file there that is not a link is left
 *    and the install fails at `bin-link`.
 * 13. Checks what it claims (`check`): `current` is a link to `<version>`, `program/<version>` is
 *    whole, and the `~/.local/bin` link leads to `current`'s program. Only then `installed`.
 * It prints `key=length:value` lines: one `result` (`installed`, `no-download`,
 * `checksum-mismatch` or `install-failed`) and, for `install-failed`, one `at`.
 */
export const INSTALL_SCRIPT = [
  PUT,
  `v=$1; u=$2; n=$3; s=$4; t=$5; h=$6; tmp=; locked=; fail=install-failed`,
  `fin() { if [ -n "$tmp" ]; then rm -rf "$tmp"; fi; if [ -n "$locked" ]; then rmdir "$locked"; fi; put result "$1"; if [ -n "$2" ]; then put at "$2"; fi; exit 0; }`,
  `trap "fin install-failed stopped" HUP INT TERM`,
  `umask 077`,
  ...HOME_GUARD,
  `if [ "$h" = "$HOME" ]; then :; else fin install-failed home; fi`,
  MV_LINK,
  `whole() { for x in "" /bin /lib /bin/clawtrate-engine /lib/node /lib/engine.mjs; do if [ -L "$1$x" ]; then return 1; fi; done; if [ -d "$1/bin" ] && [ -d "$1/lib" ]; then :; else return 1; fi; for x in bin/clawtrate-engine lib/node lib/engine.mjs; do if [ -f "$1/$x" ]; then :; else return 1; fi; done; return 0; }`,
  `p="$h/.clawtrate-engine/program"`,
  `if [ -L "$h/.clawtrate-engine" ] || [ -L "$p" ]; then fin install-failed folder; fi`,
  `cant() { case $why in *": No space left on device") fin install-failed space;; esac; fin install-failed "$1"; }`,
  `why=$(LC_ALL=C mkdir -p "$p" 2>&1) || cant folder`,
  `l="$p/.install-lock"`,
  `held() { find "$l" -maxdepth 0 -type d "$@" 2>/dev/null; }`,
  `if why=$(LC_ALL=C mkdir "$l" 2>&1); then locked=$l; elif [ -n "$(held -mmin +${INSTALL_LOCK_STALE_MINUTES})" ] && rmdir "$l" 2>/dev/null && mkdir "$l" 2>/dev/null; then locked=$l; elif [ -n "$(held)" ] && [ -z "$(held -mmin +${INSTALL_LOCK_STALE_MINUTES})" ]; then fin install-failed busy; fi`,
  `if [ -z "$locked" ]; then cant folder; fi`,
  `if [ -L "$p/current" ]; then :; elif [ -e "$p/current" ]; then fin install-failed current; fi`,
  `if why=$(LC_ALL=C mktemp -d "$p/.install-XXXXXX" 2>&1); then tmp=$why; else cant temp; fi`,
  `f="$tmp/package.tar.gz"`,
  `if command -v curl >/dev/null 2>&1; then dl=curl; elif command -v wget >/dev/null 2>&1; then dl=wget; else fin no-download; fi`,
  `fetch() { if [ "$dl" = curl ]; then curl --proto =https --proto-redir =https --location --max-redirs 5 --fail --silent --max-time 900 -- "$u" 2>/dev/null; else wget --quiet --max-redirect=5 --timeout=60 --tries=1 -O - -- "$u" 2>/dev/null; fi; echo "$?" > "$tmp/code"; }`,
  `if fetch | head -c "$((n + 1))" > "$f"; then :; else fin install-failed space; fi`,
  `got=$(( $(wc -c < "$f") + 0 ))`,
  `if [ "$got" -gt "$n" ]; then fin checksum-mismatch; fi`,
  `if [ "$(cat "$tmp/code" 2>/dev/null)" = 0 ]; then :; else fin no-download; fi`,
  `if [ "$got" -eq "$n" ]; then :; else fin checksum-mismatch; fi`,
  `if command -v shasum >/dev/null 2>&1; then sum=$(shasum -a 256 "$f"); elif command -v sha256sum >/dev/null 2>&1; then sum=$(sha256sum "$f"); else fin install-failed no-hash-tool; fi`,
  `sum=\${sum%% *}`,
  `if [ "$sum" = "$s" ]; then :; else fin checksum-mismatch; fi`,
  `mkdir "$tmp/unpacked" || fin install-failed unpack`,
  `if LC_ALL=C tar -xzf "$f" -C "$tmp/unpacked" >/dev/null 2>"$tmp/tar-error"; then :; elif grep -q "No space left on device" "$tmp/tar-error" 2>/dev/null; then fin install-failed space; else fin install-failed unpack; fi`,
  `top="clawtrate-engine-$v-$t"`,
  `if [ "$(ls -A "$tmp/unpacked")" = "$top" ]; then :; else fin install-failed contents; fi`,
  `d="$tmp/unpacked/$top"`,
  `whole "$d" || fin install-failed contents`,
  `ver() { "$d/bin/clawtrate-engine" --version --json 2>/dev/null; echo "$?" > "$tmp/version-code"; }`,
  `ver | head -c ${VERSION_ANSWER_LIMIT} > "$tmp/version"`,
  `if [ "$(cat "$tmp/version-code" 2>/dev/null)" = 0 ]; then :; else fin install-failed start; fi`,
  `a=$(head -n 1 "$tmp/version")`,
  `case $a in "{\\"version\\":\\"$v\\","*) ;; *) fin install-failed version;; esac`,
  `dest="$p/$v"`,
  `cur=$(readlink "$p/current" 2>/dev/null)`,
  `if { [ "$cur" = "$v" ] || [ "$cur" = "$dest" ]; } && whole "$dest"; then :; else if [ -e "$dest" ] || [ -L "$dest" ]; then mv "$dest" "$tmp/old" || fin install-failed move; fi; mv "$d" "$dest" || fin install-failed move; fi`,
  `ln -s "$v" "$tmp/current" && mvlink "$tmp/current" "$p/current" || fin install-failed link`,
  `b="$h/.local/bin"`,
  `(umask 022 && mkdir -p "$b") || fin install-failed bin-link`,
  `if [ -L "$b/clawtrate-engine" ]; then :; elif [ -e "$b/clawtrate-engine" ]; then fin install-failed bin-link; fi`,
  `ln -s "$p/current/bin/clawtrate-engine" "$tmp/bin-link" && mvlink "$tmp/bin-link" "$b/clawtrate-engine" || fin install-failed bin-link`,
  `if [ -L "$p/current" ] && [ "$(readlink "$p/current")" = "$v" ] && whole "$dest" && [ "$(readlink "$b/clawtrate-engine")" = "$p/current/bin/clawtrate-engine" ]; then :; else fin install-failed check; fi`,
  `fin installed`,
].join("; ");

/** The engine's installed program, as the scripts name it. */
const PROGRAM = `"$HOME/${ENGINE_PROGRAM}"`;
/**
 * Runs the program in the script's place. Where there is none the script itself says so: `exec`
 * then ends with 127 in most shells, but with 126 in macOS's `sh`.
 */
const program = (words: string) =>
  `[ -e ${PROGRAM} ] || exit ${NO_PROGRAM}; exec ${PROGRAM} ${words}`;

/** The login shell's one word: the program and its arguments, `$` kept for it to expand `HOME`. */
const SERVICE_INSTALL_WORD = `"\\$HOME/${ENGINE_PROGRAM} service install --json"`;

/**
 * `service install --json` through the person's own shell, so the service's `PATH` is the one their
 * sessions have and finds the agent programs they have. The outer `sh` hands that shell one
 * constant word, `$HOME/<program> service install --json`, its `$` kept by `\$` so the shell expands
 * `HOME` itself; the word holds no quote, so every shell reads it alike. bash, zsh, sh, dash, ksh
 * and fish are started as login shells (`-lc`); csh and tcsh take `-l` only alone, so they are
 * started with `-c`, which reads `~/.cshrc`, where their `PATH` is set. No arguments.
 */
export const SERVICE_INSTALL_SCRIPT = `case \${SHELL:-/bin/sh} in */csh|*/tcsh) exec "$SHELL" -c ${SERVICE_INSTALL_WORD};; *) exec "\${SHELL:-/bin/sh}" -lc ${SERVICE_INSTALL_WORD};; esac`;

/** `tunnel on --json`: the engine's own entry on Tailscale. No arguments. */
export const TUNNEL_ON_SCRIPT = program("tunnel on --json");
/** `tunnel off`: it takes no `--json`; only its exit code is read. No arguments. */
export const TUNNEL_OFF_SCRIPT = program("tunnel off");
/** `status --json`. No arguments. */
export const STATUS_SCRIPT = program("status --json");
/** Reserved exit for a removal that couldn't confirm the installation on this SSH call. */
export const UNVERIFIED = 125;
/** The stopped engine has a journal that only a normal SQLite open can read. */
export const UNSETTLED = 124;

/**
 * The node shipped beside the engine can read its id even with an older, stopped program.
 * Read only meta.engine_id. An ordinary read-only open can still create SQLite's WAL and SHM
 * files. Before changing anything, refuse pending journals that an immutable open would ignore.
 * Only after uninstall, read normally so a killed engine's last committed writes count.
 * With no arguments, report status to connect. With an expected id, fail this same shell before
 * it changes anything. A running engine must already have passed the app's live check.
 */
const identity = (afterService: boolean) =>
  [
    'const fs = require("node:fs");',
    'const status = JSON.parse(fs.readFileSync(0, "utf8"));',
    "const [expected, allowed] = process.argv.slice(1);",
    'if (status.starting === true || status.held || status.lastUpdate?.result === "running") process.exit(1);',
    "if (status.running === false && status.engineId === undefined) {",
    'const home = process.env.HOME + "/.clawtrate-engine";',
    "if ([home, undefined].includes(status.home) === false) process.exit(1);",
    'const file = home + "/record.sqlite";',
    "if (fs.lstatSync(home).isDirectory() === false || fs.lstatSync(file).isFile() === false) process.exit(1);",
    'for (const suffix of ["-wal", "-journal", "-shm"]) {',
    "const part = fs.lstatSync(file + suffix, { throwIfNoEntry: false });",
    "if (part && part.isFile() === false) process.exit(1);",
    afterService
      ? ""
      : `if (suffix === "-shm") continue; if (part?.size > 0) process.exit(expected === undefined ? ${UNSETTLED} : 1);`,
    "}",
    afterService
      ? "const uri = file;"
      : 'const uri = require("node:url").pathToFileURL(file).href + "?mode=ro&immutable=1";',
    'const db = new (require("node:sqlite").DatabaseSync)(uri, { readOnly: true });',
    'status.engineId = db.prepare("SELECT value FROM meta WHERE key = ?").get("engine_id")?.value;',
    "db.close();",
    "}",
    "if (expected === undefined) console.log(JSON.stringify(status));",
    'else if (status.engineId === expected && (status.running === false || (allowed === "running" && status.running === true))) process.exit(0);',
    "else process.exit(1);",
  ].join(" ");

const removalStatus = (afterService: boolean) =>
  [
    `[ -e ${PROGRAM} ] || exit ${NO_PROGRAM}`,
    `${PROGRAM} status --json | "$HOME/.clawtrate-engine/program/current/lib/node" -e ${JSON.stringify(identity(afterService))} "$@" 2>/dev/null || case $? in ${UNSETTLED}) exit ${UNSETTLED};; *) exit ${UNVERIFIED};; esac`,
  ].join("; ");

export const REMOVAL_STATUS_SCRIPT = removalStatus(false);

/** `pair --here --json`: a code for the box itself, redeemed through the forward. No arguments. */
export const PAIR_SCRIPT = program("pair --here --json");
/**
 * `pair --tailscale --json`: a code for the address the engine's own Tailscale entry serves it at,
 * the one `keepRunning` turned on (the engine adds its own entry when it has none, as `tunnel on`
 * does). Never a host kept from an earlier `pair --host`: with `--tailscale` the engine reads and
 * writes no `serve.json`, and asks nothing. No arguments.
 */
export const PHONE_PAIR_SCRIPT = program("pair --tailscale --json");
/** Renew only on the installation named by $1. An older program refuses the option. */
export const ENGINE_KEY_SCRIPT = program('pair --renew-for "$1" >/dev/null');
/** An update's first line: this connection got there, and the update begins. */
export const UPDATE_BEGUN = "clawtrate-update-begun";
/** `update --now --json`: the engine's own update, which stops the turns at work. No arguments. */
export const UPDATE_NOW_SCRIPT = `echo ${UPDATE_BEGUN}; ${program("update --now --json")}`;
/** The same without `--now`: an engine that knows the word waits for its turns, one from before it doesn't. No arguments. */
export const UPDATE_SCRIPT = `echo ${UPDATE_BEGUN}; ${program("update --json")}`;
/** `service uninstall --json`. No arguments. */
export const SERVICE_UNINSTALL_SCRIPT = program("service uninstall --json");

/** The engine's record of what it added on Tailscale, in its home: the engine's `TUNNEL_RECORD`. */
export const TUNNEL_RECORD = "tunnel.json";
/** The most bytes of the engine's Tailscale record the package reads. */
export const TUNNEL_RECORD_LIMIT = 4096;

/**
 * Remove. No arguments. Tools: `sh` and its built-ins, `id`, `uname`, `readlink`, `rm`, `head`,
 * `tr`, and `loginctl` on Linux. Removes the `~/.local/bin/clawtrate-engine` link only when it points into
 * `~/.clawtrate-engine/program/`, then that folder; never anything else under `~/.clawtrate-engine`.
 * Refuses root, a home that is not an absolute path, and a program folder (or the folder above it)
 * that is a link. Then, on Linux only, reads whether lingering is on for the user
 * (`loginctl show-user --property=Linger` for the user's id, the property alone): `linger` is `on`
 * for `Linger=yes`, `off` for `Linger=no`, `unknown` for any other answer or none; and `user` is
 * `id -un`, for the package to check and build its line from. It never changes lingering. Then,
 * with the engine stopped, its record of what it added on Tailscale (`~/.clawtrate-engine/tunnel.json`)
 * as `tunnel`, its line breaks made spaces so it stays one line, at most `TUNNEL_RECORD_LIMIT` bytes
 * and one more for the package to refuse, only when it is a plain file and not a link, as the engine
 * reads it; never changed. Prints one `result`
 * (`removed` or `remove-failed`) and, for `remove-failed`, one `at`.
 */
export const REMOVE_SCRIPT = [
  PUT,
  FIN_PLAIN,
  `fail=remove-failed`,
  ...HOME_GUARD,
  `p="$HOME/.clawtrate-engine/program"`,
  `l="$HOME/.local/bin/clawtrate-engine"`,
  `if [ -L "$l" ]; then case $(readlink "$l") in "$p"/*) rm -f "$l" || fin remove-failed link;; esac; fi`,
  `if [ -L "$HOME/.clawtrate-engine" ] || [ -L "$p" ]; then fin remove-failed program; fi`,
  `if [ -d "$p" ]; then rm -rf "$p" || fin remove-failed program; fi`,
  `t="$HOME/.clawtrate-engine/${TUNNEL_RECORD}"`,
  `if [ -L "$t" ]; then :; elif [ -f "$t" ]; then put tunnel "$(head -c ${TUNNEL_RECORD_LIMIT + 1} "$t" | tr "\\n\\r" "  ")"; fi`,
  `if [ "$(uname -s)" = Linux ]; then put user "$(id -un)"; case $(loginctl show-user --property=Linger -- "$(id -u)" 2>/dev/null) in Linger=yes) put linger on;; Linger=no) put linger off;; *) put linger unknown;; esac; fi`,
  `fin removed`,
].join("; ");

/** Each step may open a fresh SSH connection. Check on that connection before changing the box. */
const checked = (step: string, status = REMOVAL_STATUS_SCRIPT) =>
  `${status}; [ -n "$1" ] || exit ${UNVERIFIED}; ${step}`;
export const CHECKED_PAIR = checked(PAIR_SCRIPT);
export const CHECKED_TUNNEL_OFF = checked(TUNNEL_OFF_SCRIPT);
export const CHECKED_UNINSTALL = checked(SERVICE_UNINSTALL_SCRIPT);
export const CHECKED_REMOVE = checked(REMOVE_SCRIPT, removalStatus(true));

/** Every script the package runs with `scriptCommand`. */
export const SCRIPTS = [
  INSTALL_SCRIPT,
  SERVICE_INSTALL_SCRIPT,
  TUNNEL_ON_SCRIPT,
  CHECKED_PAIR,
  CHECKED_TUNNEL_OFF,
  REMOVAL_STATUS_SCRIPT,
  STATUS_SCRIPT,
  PAIR_SCRIPT,
  PHONE_PAIR_SCRIPT,
  ENGINE_KEY_SCRIPT,
  UPDATE_NOW_SCRIPT,
  UPDATE_SCRIPT,
  CHECKED_UNINSTALL,
  CHECKED_REMOVE,
] as const;

/** The most characters of an engine's JSON answer the package parses. */
export const JSON_ANSWER_LIMIT = 4096;

/**
 * The last line of `text` that is not empty, as a JSON object; null when it is not one or is longer
 * than `JSON_ANSWER_LIMIT`. A login shell's own lines before it are not read.
 */
export function lastJsonObject(text: string): Record<string, unknown> | null {
  const line = text
    .split("\n")
    .map((each) => each.trimEnd())
    .filter((each) => each !== "")
    .at(-1);
  if (line === undefined || line.length > JSON_ANSWER_LIMIT) return null;
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
