// Reaching the machine a person picked: their own SSH settings, their own known hosts, and one
// do-nothing command. Each step stops at its first failure, with a fixed state.
import { type Box, boxNamed } from "./box.ts";
import {
  answered,
  callOptions,
  HOST_NAME_PATTERN,
  isWhole,
  portOf,
  USER_PATTERN,
} from "./checks.ts";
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
 * "ssh: Could not resolve hostname …: …": the name has no address. Read before the known hosts are
 * looked up: a name that does not exist is `unreachable`, never a key to add.
 */
export const SSH_RESOLVE_FAILED = "Could not resolve hostname";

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
  // "connect to host … port …: Host is down" (macOS and the BSDs): the box does not answer on its network.
  { phrase: "Host is down", state: "unreachable" },
  // "connect to host … port …: Network is unreachable": this computer has no network to it.
  { phrase: "Network is unreachable", state: "unreachable" },
  // "Could not resolve hostname …": the name has no address.
  { phrase: SSH_RESOLVE_FAILED, state: "unreachable" },
];

/**
 * `ssh` refused the host's key. Read only for a host that is among the person's known hosts: the
 * key it gives now isn't the one kept, or can't be checked against it.
 */
const SSH_KEY_REFUSED = "Host key verification failed.";

/** The line a person runs once in a terminal to add an unknown host: `ssh <name>`. */
export function runOnceLine(name: string): string {
  return `ssh ${name}`;
}

/** What the person's SSH settings resolve the box's name to; null when `ssh` can't say. */
async function settingsOf(box: Box, signal: StopSignal | undefined): Promise<Resolved | null> {
  const resolved = await box.resolve(callOptions(RESOLVE_TIMEOUT_MS, signal));
  return isWhole(resolved) && resolved.code === 0 ? readResolved(resolved.stdout) : null;
}

/** Where `ssh` goes for a name, as the person's settings have it. */
export type SshPlace = Pick<Resolved, "user" | "hostName" | "port">;

/** Where `ssh <name>` would go, without going there: null when `ssh` can't say. */
export async function placeOf(transport: Transport, name: string): Promise<SshPlace | null> {
  const box = boxNamed(transport, name);
  const settings = box && (await settingsOf(box, undefined));
  return settings && { user: settings.user, hostName: settings.hostName, port: settings.port };
}

export async function reach(
  transport: Transport,
  name: string,
  options: { signal?: StopSignal; onCheck?: (link: string | null) => void } = {},
): Promise<ReachResult> {
  const { signal, onCheck } = options;
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };

  const settings = await settingsOf(box, signal);
  if (settings === null) return { state: "ssh-failed" };
  const { user, hostName, port, hostKeyAlias, knownHostsFiles } = settings;
  if (user === "root") return { state: "root" };

  const proof = await box.run(TRUE_COMMAND, callOptions(TRUE_TIMEOUT_MS, signal, onCheck));
  answered(proof, onCheck);
  if (proof.timedOut) return { state: "unreachable" };
  if (!isWhole(proof)) return { state: "ssh-failed" };
  // Any code but ssh's own is the box's: the sign-in worked. A box whose shell has no `true`
  // (a Windows box) answers with another code; `look` says what it is.
  if (proof.code !== SSH_FAILED) return { state: "reached", user, hostName, port };

  // ssh itself failed: a name that does not resolve first, then an unknown host, then its own
  // words. The lookup never gates the dial: strict host-key checking is what refuses a key, and a
  // host ssh accepts in a way a lookup cannot see is never refused here. With a host key alias, ssh
  // looks the alias up alone, without the port.
  if (sshLines(proof.stderr).includes(SSH_RESOLVE_FAILED)) return { state: "unreachable" };
  const known = await box.known(
    hostKeyAlias ?? hostName,
    hostKeyAlias === null ? port : 22,
    knownHostsFiles,
    callOptions(KNOWN_TIMEOUT_MS, signal),
  );
  if (!isWhole(known) || (known.code !== 0 && known.code !== 1)) return { state: "ssh-failed" };
  if (known.code === 1) {
    return keepsNoKey(settings)
      ? { state: "key-not-kept" }
      : { state: "host-unknown", runOnce: runOnceLine(box.name) };
  }
  return sshFailure(proof.stderr);
}

/** The known-hosts paths that can hold no key: `ssh` reads and writes nothing there. */
const NO_KEY_FILES: readonly string[] = ["/dev/null", "none"];

/** `localhost`, an IPv4 loopback address (any of 127/8) or the IPv6 one, as a host name. */
const LOOPBACK_PATTERN = /^(?:localhost|127(?:\.\d{1,3}){3}|(?:0{0,4}:){2,7}0{0,3}1)$/i;

/**
 * Whether the machine's own settings keep no host key, so that running `ssh` once cannot help:
 * - the file `ssh` adds an accepted key to, the first its `userknownhostsfile` names, is
 *   `/dev/null` or `none`; or
 * - the host is `localhost` or a loopback address, no host key alias is set, and the person's own
 *   settings say `NoHostAuthenticationForLocalhost yes`, with which `ssh` never checks, and so never
 *   keeps, a key for such a host (the package's runs force it off to check it). `ssh` tests the
 *   address it connects to, so this holds only when it dials the host itself: with a `ProxyJump` or
 *   `ProxyCommand` it connects through them and checks the key after all.
 */
export function keepsNoKey(settings: Resolved): boolean {
  const keyFile = settings.userKnownHostsFile;
  if (keyFile !== null && NO_KEY_FILES.includes(keyFile)) return true;
  return (
    settings.noHostAuthenticationForLocalhost &&
    settings.hostKeyAlias === null &&
    !settings.proxyJump &&
    !settings.proxyCommand &&
    LOOPBACK_PATTERN.test(settings.hostName)
  );
}

/** ssh's own failure at a known host, told by the first of its listed phrases in `stderr`, else `ssh-failed`. */
export function sshFailure(stderr: string): ReachFailure {
  const lines = sshLines(stderr);
  const found = SSH_PHRASES.find(({ phrase }) => lines.includes(phrase));
  if (found) return { state: found.state };
  return { state: "ssh-failed", ...(lines.includes(SSH_KEY_REFUSED) && { hostKey: true }) };
}

/**
 * `stderr` without Tailscale SSH's banner, whose lines start with `#`: a call that watches for its
 * check runs at `LogLevel=INFO`, where `ssh` prints a server's banner there too.
 */
function sshLines(stderr: string): string {
  return stderr
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .join("\n");
}

/** The most known-hosts files passed on, and the longest path. */
export const KNOWN_HOSTS_FILES_LIMIT = 16;
const KNOWN_HOSTS_PATH_LIMIT = 1024;

export interface Resolved {
  readonly user: string;
  readonly hostName: string;
  readonly port: number;
  readonly hostKeyAlias: string | null;
  /** The paths `userknownhostsfile` and `globalknownhostsfile` name, as given. */
  readonly knownHostsFiles: readonly string[];
  /** The first path `userknownhostsfile` names: where `ssh` adds a key it accepts. */
  readonly userKnownHostsFile: string | null;
  /** The person's own `nohostauthenticationforlocalhost` is `yes`. */
  readonly noHostAuthenticationForLocalhost: boolean;
  /** A `proxyjump` line is there and is not `none`. */
  readonly proxyJump: boolean;
  /** A `proxycommand` line is there and is not `none`. */
  readonly proxyCommand: boolean;
}

/**
 * `hostname`, `user`, `port`, `hostkeyalias`, `userknownhostsfile`, `globalknownhostsfile` and
 * `nohostauthenticationforlocalhost` of `ssh -G`'s `key value` lines, each the first of its key.
 * The first four are checked against their patterns, and null is given when one needed is missing
 * or fails. The two files lines are each a list of paths split at spaces, kept as given: at most
 * `KNOWN_HOSTS_FILES_LIMIT`, none longer than 1024 characters or holding a control character.
 * The last is true only for `yes`. `proxyjump` and `proxycommand` are read only for whether they
 * are set: a line there that is not `none`.
 */
export function readResolved(text: string): Resolved | null {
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
  const hostKeyAlias = alias === undefined || alias === "none" ? null : alias;
  if (hostKeyAlias !== null && !HOST_NAME_PATTERN.test(hostKeyAlias)) return null;
  const paths = (key: string) =>
    (values.get(key) ?? "")
      .split(" ")
      .filter(
        (path) =>
          path !== "" &&
          path.length <= KNOWN_HOSTS_PATH_LIMIT &&
          [...path].every((character) => character >= " " && character !== "\u007f"),
      );
  const userFiles = paths("userknownhostsfile");
  const knownHostsFiles = [...userFiles, ...paths("globalknownhostsfile")].slice(
    0,
    KNOWN_HOSTS_FILES_LIMIT,
  );
  return {
    user,
    hostName,
    port,
    hostKeyAlias,
    knownHostsFiles,
    userKnownHostsFile: userFiles[0] ?? null,
    noHostAuthenticationForLocalhost: values.get("nohostauthenticationforlocalhost") === "yes",
    proxyJump: isSet(values.get("proxyjump")),
    proxyCommand: isSet(values.get("proxycommand")),
  };
}

/** A setting `ssh -G` printed with a value other than `none`. */
function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "none";
}
