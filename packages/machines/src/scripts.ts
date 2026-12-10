// The scripts the package runs on a box, each a constant. A script is run as
// `sh -c '<script>' sh <arg> …`: its values come after it as positional arguments, each checked
// against its pattern and quoted by `shellQuote`; no value is ever put into a script's text. Each
// script is one line with no `'`, so `shellQuote` leaves it whole and any shell a person signs in
// with hands it to `sh` unchanged.
import { shellQuote } from "./checks.ts";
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

/**
 * Install. Arguments: `$1` version, `$2` URL, `$3` size, `$4` SHA-256, `$5` target (one of the
 * package's four constant words) and `$6` the look's home. Tools: `sh` and its built-ins (`printf`,
 * `test`, `command`, `trap`, `umask`, `case`), `id`, `uname`, `mkdir`, `mktemp`, `curl` or `wget`,
 * `head`, `wc`, `cat`, `shasum` or `sha256sum`, `tar` (with gzip), `ls`, `readlink`, `rm`, `mv`,
 * `ln`. It trusts no tool's output but what it asked for with a fixed argument list.
 * 1. Refuses root, and runs only in the look's home.
 * 2. Makes `~/.clawtrate-engine/program` (0700, as `umask 077` makes everything it creates) and a
 *    temporary folder in it with `mktemp -d`, removed on every way out, a signal's included.
 * 3. Downloads with `curl` (https only, redirects to https only, at most 5, 15 minutes), else
 *    `wget` (5 redirects, a minute's silence at most), through `head -c` one byte past the size,
 *    keeping the tool's exit code: too many bytes or a wrong size is `checksum-mismatch`, a tool
 *    that failed or none is `no-download`.
 * 4. Checks the SHA-256 (`shasum -a 256`, else `sha256sum`; neither: nothing is installed).
 * 5. Unpacks with `tar` into the temporary folder; requires the one top folder
 *    `clawtrate-engine-<version>-<target>`, with `bin`, `lib`, `bin/clawtrate-engine`, `lib/node`
 *    and `lib/engine.mjs` there and none a link, the three files plain files.
 * 6. Runs the unpacked program's `--version --json`, whose first line must start
 *    `{"version":"<version>",`.
 * 7. Moves the folder to `program/<version>`: a folder of that name that `current` does not name is
 *    replaced; one it names is left as it is.
 * 8. Points `current` at it: a new link renamed over the old (`mvlink`).
 * 9. Makes `~/.local/bin` if needed and its `clawtrate-engine` link to
 *    `program/current/bin/clawtrate-engine` the same way; a file there that is not a link is left
 *    and the install fails at `bin-link`.
 * It prints `key=length:value` lines: one `result` (`installed`, `no-download`,
 * `checksum-mismatch` or `install-failed`) and, for `install-failed`, one `at`.
 */
export const INSTALL_SCRIPT = [
  PUT,
  `v=$1; u=$2; n=$3; s=$4; t=$5; h=$6; tmp=; fail=install-failed`,
  `fin() { if [ -n "$tmp" ]; then rm -rf "$tmp"; fi; put result "$1"; if [ -n "$2" ]; then put at "$2"; fi; exit 0; }`,
  `trap "fin install-failed stopped" HUP INT TERM`,
  `umask 077`,
  ...HOME_GUARD,
  `if [ "$h" = "$HOME" ]; then :; else fin install-failed home; fi`,
  MV_LINK,
  `p="$h/.clawtrate-engine/program"`,
  `if [ -L "$h/.clawtrate-engine" ] || [ -L "$p" ]; then fin install-failed folder; fi`,
  `mkdir -p "$p" || fin install-failed folder`,
  `tmp=$(mktemp -d "$p/.install-XXXXXX") || fin install-failed temp`,
  `f="$tmp/package.tar.gz"`,
  `if command -v curl >/dev/null 2>&1; then { curl --proto =https --proto-redir =https --location --max-redirs 5 --fail --silent --max-time 900 -- "$u" 2>/dev/null; echo "$?" > "$tmp/code"; } | head -c "$((n + 1))" > "$f"; elif command -v wget >/dev/null 2>&1; then { wget --quiet --max-redirect=5 --timeout=60 --tries=1 -O - -- "$u" 2>/dev/null; echo "$?" > "$tmp/code"; } | head -c "$((n + 1))" > "$f"; else fin no-download; fi`,
  `got=$(( $(wc -c < "$f") + 0 ))`,
  `if [ "$got" -gt "$n" ]; then fin checksum-mismatch; fi`,
  `if [ "$(cat "$tmp/code" 2>/dev/null)" = 0 ]; then :; else fin no-download; fi`,
  `if [ "$got" -eq "$n" ]; then :; else fin checksum-mismatch; fi`,
  `if command -v shasum >/dev/null 2>&1; then sum=$(shasum -a 256 "$f"); elif command -v sha256sum >/dev/null 2>&1; then sum=$(sha256sum "$f"); else fin install-failed no-hash-tool; fi`,
  `sum=\${sum%% *}`,
  `if [ "$sum" = "$s" ]; then :; else fin checksum-mismatch; fi`,
  `mkdir "$tmp/unpacked" && tar -xzf "$f" -C "$tmp/unpacked" >/dev/null 2>&1 || fin install-failed unpack`,
  `top="clawtrate-engine-$v-$t"`,
  `if [ "$(ls -A "$tmp/unpacked")" = "$top" ]; then :; else fin install-failed contents; fi`,
  `d="$tmp/unpacked/$top"`,
  `for x in "" /bin /lib /bin/clawtrate-engine /lib/node /lib/engine.mjs; do if [ -L "$d$x" ]; then fin install-failed contents; fi; done`,
  `for x in bin/clawtrate-engine lib/node lib/engine.mjs; do if [ -f "$d/$x" ]; then :; else fin install-failed contents; fi; done`,
  `a=$("$d/bin/clawtrate-engine" --version --json 2>/dev/null | head -n 1)`,
  `case $a in "{\\"version\\":\\"$v\\","*) ;; *) fin install-failed version;; esac`,
  `dest="$p/$v"`,
  `cur=$(readlink "$p/current" 2>/dev/null)`,
  `if { [ "$cur" = "$v" ] || [ "$cur" = "$dest" ]; } && [ -d "$dest" ]; then :; else rm -rf "$dest" && mv "$d" "$dest" || fin install-failed move; fi`,
  `rm -f "$p/.current-new"`,
  `ln -s "$v" "$p/.current-new" && mvlink "$p/.current-new" "$p/current" || fin install-failed link`,
  `b="$h/.local/bin"`,
  `mkdir -p "$b" || fin install-failed bin-link`,
  `if [ -L "$b/clawtrate-engine" ]; then :; elif [ -e "$b/clawtrate-engine" ]; then fin install-failed bin-link; fi`,
  `rm -f "$b/.clawtrate-engine-new"`,
  `ln -s "$p/current/bin/clawtrate-engine" "$b/.clawtrate-engine-new" && mvlink "$b/.clawtrate-engine-new" "$b/clawtrate-engine" || fin install-failed bin-link`,
  `fin installed`,
].join("; ");

/** The engine's installed program, as the scripts name it. */
const PROGRAM = `"$HOME/${ENGINE_PROGRAM}"`;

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
export const TUNNEL_ON_SCRIPT = `exec ${PROGRAM} tunnel on --json`;
/** `tunnel off`: it takes no `--json`; only its exit code is read. No arguments. */
export const TUNNEL_OFF_SCRIPT = `exec ${PROGRAM} tunnel off`;
/** `status --json`. No arguments. */
export const STATUS_SCRIPT = `exec ${PROGRAM} status --json`;
/** `pair --here --json`: a code for the box itself, redeemed through the forward. No arguments. */
export const PAIR_SCRIPT = `exec ${PROGRAM} pair --here --json`;
/** `service uninstall --json`. No arguments. */
export const SERVICE_UNINSTALL_SCRIPT = `exec ${PROGRAM} service uninstall --json`;

/**
 * Remove. No arguments. Tools: `sh` and its built-ins, `id`, `readlink`, `rm`. Removes the
 * `~/.local/bin/clawtrate-engine` link only when it points into `~/.clawtrate-engine/program/`, then
 * that folder; never anything else under `~/.clawtrate-engine`. Refuses root, a home that is not an
 * absolute path, and a program folder (or the folder above it) that is a link. Prints one `result`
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
  `fin removed`,
].join("; ");

/** Every script the package runs with `scriptCommand`. */
export const SCRIPTS = [
  INSTALL_SCRIPT,
  SERVICE_INSTALL_SCRIPT,
  TUNNEL_ON_SCRIPT,
  TUNNEL_OFF_SCRIPT,
  STATUS_SCRIPT,
  PAIR_SCRIPT,
  SERVICE_UNINSTALL_SCRIPT,
  REMOVE_SCRIPT,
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
