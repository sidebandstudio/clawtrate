// Reaching the machine a person picked: their own SSH settings, their own known hosts, and one
// do-nothing command. Each step stops at its first failure, with a fixed state.
import { boxNamed } from "./box.ts";
import { callOptions, HOST_NAME_PATTERN, isWhole, portOf, USER_PATTERN } from "./checks.ts";
import type { ReachFailure, ReachResult, StopSignal, Transport } from "./transport.ts";

/** The command that proves the sign-in: it does nothing. */
export const TRUE_COMMAND = "true";

export const RESOLVE_TIMEOUT_MS = 10_000;
export const KNOWN_TIMEOUT_MS = 10_000;
/** The transport's `ConnectTimeout` is 15 seconds of it. */
export const TRUE_TIMEOUT_MS = 30_000;

/** ssh's own exit code for its own failures. */
export const SSH_FAILED = 255;

/**
 * The only words of `ssh` the package reads, to tell a refused sign-in from a box it could not
 * reach. Each is a phrase of OpenSSH's own, matched as it is written; the first listed that
 * `stderr` holds decides.
 */
export const SSH_PHRASES: readonly {
  readonly phrase: string;
  readonly state: "sign-in-failed" | "unreachable";
}[] = [
  // "Permission denied (publickey,…)": the box refused every way of signing in that was tried.
  { phrase: "Permission denied", state: "sign-in-failed" },
  // "Received disconnect … Too many authentication failures": the box hung up after refused keys.
  { phrase: "Too many authentication failures", state: "sign-in-failed" },
  // "connect to host … port …: Connection refused": nothing listens on that port.
  { phrase: "Connection refused", state: "unreachable" },
  // "connect to host … port …: Connection timed out" (Linux): no answer in time.
  { phrase: "Connection timed out", state: "unreachable" },
  // "connect to host … port …: Operation timed out" (macOS): the same, in macOS's words.
  { phrase: "Operation timed out", state: "unreachable" },
  // "connect to host … port …: No route to host": the network has no way to the box.
  { phrase: "No route to host", state: "unreachable" },
  // "connect to host … port …: Network is unreachable": this computer has no network to it.
  { phrase: "Network is unreachable", state: "unreachable" },
  // "Could not resolve hostname …": the name has no address.
  { phrase: "Could not resolve hostname", state: "unreachable" },
];

/** The line a person runs once in a terminal to add an unknown host: `ssh <name>`. */
export function runOnceLine(name: string): string {
  return `ssh ${name}`;
}

export async function reach(
  transport: Transport,
  name: string,
  options: { signal?: StopSignal } = {},
): Promise<ReachResult> {
  const { signal } = options;
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };

  const resolved = await box.resolve(callOptions(RESOLVE_TIMEOUT_MS, signal));
  if (!isWhole(resolved) || resolved.code !== 0) return { state: "ssh-failed" };
  const settings = readResolved(resolved.stdout);
  if (settings === null) return { state: "ssh-failed" };
  const { user, hostName, port, hostKeyAlias } = settings;
  if (user === "root") return { state: "root" };

  // With a host key alias, ssh looks the alias up alone, without the port.
  const known = await box.known(
    hostKeyAlias ?? hostName,
    hostKeyAlias === null ? port : 22,
    callOptions(KNOWN_TIMEOUT_MS, signal),
  );
  if (!isWhole(known)) return { state: "ssh-failed" };
  if (known.code === 1) return { state: "host-unknown", runOnce: runOnceLine(box.name) };
  if (known.code !== 0) return { state: "ssh-failed" };

  const proof = await box.run(TRUE_COMMAND, callOptions(TRUE_TIMEOUT_MS, signal));
  if (proof.timedOut) return { state: "unreachable" };
  if (!isWhole(proof)) return { state: "ssh-failed" };
  // Any code but ssh's own is the box's: the sign-in worked. A box whose shell has no `true`
  // (a Windows box) answers with another code; `look` says what it is.
  if (proof.code === SSH_FAILED) return sshFailure(proof.stderr);
  return { state: "reached", user, hostName, port };
}

/** ssh's own failure, told by the first of its listed phrases in `stderr`, else `ssh-failed`. */
export function sshFailure(stderr: string): ReachFailure {
  const found = SSH_PHRASES.find(({ phrase }) => stderr.includes(phrase));
  return { state: found?.state ?? "ssh-failed" };
}

/**
 * `hostname`, `user`, `port` and `hostkeyalias` of `ssh -G`'s `key value` lines, each the first
 * of its key, each checked against its pattern; null when one needed is missing or fails.
 */
export function readResolved(
  text: string,
): { user: string; hostName: string; port: number; hostKeyAlias: string | null } | null {
  const values = new Map<string, string>();
  for (const line of text.split("\n")) {
    const pair = /^([a-z]+) (.*)$/.exec(line.trimEnd());
    if (pair?.[1] !== undefined && pair[2] !== undefined && !values.has(pair[1])) {
      values.set(pair[1], pair[2]);
    }
  }
  const user = values.get("user") ?? "";
  const hostName = values.get("hostname") ?? "";
  const port = portOf(values.get("port") ?? "");
  const alias = values.get("hostkeyalias");
  if (!USER_PATTERN.test(user) || !HOST_NAME_PATTERN.test(hostName) || port === null) return null;
  if (alias === undefined || alias === "none") return { user, hostName, port, hostKeyAlias: null };
  return HOST_NAME_PATTERN.test(alias) ? { user, hostName, port, hostKeyAlias: alias } : null;
}
