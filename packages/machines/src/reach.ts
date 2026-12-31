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
import type { Answer, ReachFailure, ReachResult, StopSignal, Transport } from "./transport.ts";
import { type NewKey, readNewKey } from "./trust.ts";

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
  // The same two, in the words of Windows' own `ssh`.
  { phrase: "Host is unreachable", state: "unreachable" },
  { phrase: "Network unreachable", state: "unreachable" },
  // "Could not resolve hostname …": the name has no address.
  { phrase: SSH_RESOLVE_FAILED, state: "unreachable" },
];

/**
 * `ssh` refused the host's key. Read only for a host that is among the person's known hosts: the
 * key it gives now isn't the one kept, or can't be checked against it.
 */
const SSH_KEY_REFUSED = "Host key verification failed.";

/** `ssh`'s own words for a host none of its known hosts name, whichever file or program holds them. */
const SSH_HOST_UNKNOWN =
  /^No \S+ host key is known for .+ and you have requested strict checking\.$/m;
/** The host a refused key was for, in `ssh`'s words for each: the one on the way says its own. */
const SSH_KEY_OF =
  /host key (?:is known )?for (\S+) (?:has changed |was revoked )?and you have requested strict checking\.$/im;
/** And for a key that isn't the one kept, or was taken back: that is no new computer. */
const SSH_KEY_CHANGED = /has changed|revoked/i;

/** The lookup's code when a known-hosts file that is there couldn't be read. */
const KEYS_UNREAD = 255;

/** What the person's SSH settings resolve the box's name to; null when `ssh` can't say. */
export async function settingsOf(
  box: Box,
  signal: StopSignal | undefined,
): Promise<Resolved | null> {
  return settingsIn(await box.resolve(callOptions(RESOLVE_TIMEOUT_MS, signal)), box);
}

const settingsIn = (resolved: Answer, box: Box): Resolved | null =>
  isWhole(resolved) && resolved.code === 0 ? readResolved(resolved.stdout, box.home) : null;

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
  options: {
    signal?: StopSignal;
    onCheck?: (link: string | null) => void;
    /** Only a person adding a computer here can copy a local public key. */
    forAdd?: boolean;
    /** Asks for the key of a host that isn't known, and is given what `keepKey` keeps of it. */
    onNewKey?: (key: NewKey) => void;
  } = {},
): Promise<ReachResult> {
  const { signal, onCheck, onNewKey } = options;
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };

  const resolved = await box.resolve(callOptions(RESOLVE_TIMEOUT_MS, signal));
  if (resolved.missing) return { state: "ssh-failed", why: "no-ssh" };
  const settings = settingsIn(resolved, box);
  if (settings === null) return { state: "ssh-failed" };
  const { user, hostName, port } = settings;
  if (user === "root") return { state: "root" };

  // Add needs the order of actual offers, including keys held by the agent. Ask on the
  // sign-in itself so a refusal never costs another connection.
  const call = callOptions(TRUE_TIMEOUT_MS, signal, onCheck);
  const detailed = options.forAdd ? box.triedKeys(TRUE_COMMAND, call) : null;
  const proof = await (detailed ?? box.run(TRUE_COMMAND, call));
  answered(proof, onCheck);
  if (proof.timedOut) return { state: "unreachable" };
  if (!isWhole(proof)) return { state: "ssh-failed" };
  // Any code but ssh's own is the box's: the sign-in worked. A box whose shell has no `true`
  // (a Windows box) answers with another code; `look` says what it is.
  if (proof.code !== SSH_FAILED) return { state: "reached", user, hostName, port };

  // ssh itself failed: a name that does not resolve first, then an unknown host, then its own
  // words. The lookup never gates the dial: strict host-key checking is what refuses a key, and a
  // host ssh accepts in a way a lookup cannot see is never refused here.
  const said = sshLines(proof.stderr);
  if (said.includes(SSH_RESOLVE_FAILED)) return { state: "unreachable" };
  const known = await lookUp(box, settings, signal);
  if (!isWhole(known) || ![0, 1, KEYS_UNREAD].includes(known.code ?? -1)) {
    // A sign-in banner can mention a network error. Only take one from ssh's connection line.
    if (known.missing && !said.includes(SSH_KEY_REFUSED)) {
      const reason = /^ssh: connect to host \S+ port \d+: (.+)$/m.exec(said)?.[1];
      const failure = SSH_PHRASES.find(({ phrase, state }) =>
        state === "sign-in-failed" ? said.includes(phrase) : reason === phrase,
      );
      if (failure?.state === "unreachable") return { state: "unreachable" };
    }
    return { state: "ssh-failed" };
  }
  const changed = SSH_KEY_CHANGED.test(said);
  const revoked = /revoked/i.test(said) ? ({ revoked: true } as const) : null;
  const refused = said.includes(SSH_KEY_REFUSED) && !changed;
  const unknown = SSH_HOST_UNKNOWN.test(said);
  // A computer on the way is checked by an `ssh` of its own, by the person's settings, which may
  // say only that it failed. Its key is never taken for this one's.
  if (
    said.includes(SSH_KEY_REFUSED) &&
    (settings.proxyJump || settings.proxyCommand) &&
    SSH_KEY_OF.exec(said)?.[1]?.toLowerCase() !== keyName(settings)
  ) {
    const on = { why: "jump", ...(settings.via !== null && { via: settings.via }) } as const;
    return changed
      ? { state: "ssh-failed", hostKey: true, ...on, ...revoked }
      : { state: "host-unknown", ...on };
  }
  if (!refused || known.code === 0) {
    const failure = sshFailure(proof.stderr);
    if (failure.state === "sign-in-failed") {
      // An agent or a security key may have asked the person, who said no or wasn't there. Another
      // try would ask again.
      if (said.includes(SIGNING_FAILED)) return failure;
      const tried = options.forAdd
        ? proof
        : await box.triedKeys(TRUE_COMMAND, callOptions(TRUE_TIMEOUT_MS, signal));
      const locked =
        (!options.forAdd || detailed !== null) &&
        tried !== null &&
        isWhole(tried) &&
        tried.code === SSH_FAILED &&
        keyLocked(tried.stderr);
      if (locked) return { state: "sign-in-failed", why: "passphrase" };
      if (!options.forAdd || said.includes(KEY_ACCEPTED) || said.includes(SSH_KEY_REFUSED))
        return failure;
      return addRefusal(transport, settings, resolved.stdout, said, detailed !== null, signal);
    }
    if (failure.state !== "ssh-failed" || !failure.hostKey) return failure;
    if (revoked) return { ...failure, ...revoked };
    const forget = await forgetLine(box, settings, signal);
    return { ...failure, ...(forget !== null && { forget }) };
  }
  // A key it has may be in the file that couldn't be read, which `ssh` passes over in silence.
  if (known.code === KEYS_UNREAD) return { state: "host-unknown", why: "settings" };
  if (keepsNoKey(settings)) return { state: "key-not-kept" };
  if (onNewKey === undefined) return { state: "host-unknown" };
  // Both have to say so, ssh and the lookup: a host that only one of them knows is a known one.
  if (!unknown || !settings.plainKeys) return { state: "host-unknown", why: "settings" };
  const key = await readNewKey(box, settings, signal);
  if (key === null) return { state: "host-unknown", why: "unread" };
  onNewKey(key);
  return { state: "host-unknown", key: { type: key.type, fingerprint: key.fingerprint } };
}

/** Only the final refusal for the resolved account. Never take a user or file from a banner. */
async function addRefusal(
  transport: Transport,
  settings: Resolved,
  config: string,
  said: string,
  detailed: boolean,
  signal?: StopSignal,
): Promise<ReachFailure> {
  const failure = { state: "sign-in-failed" } as const;
  const { user, hostName } = settings;
  const last = said.trimEnd().split("\n").at(-1) ?? "";
  const denied =
    /^(?:([^@ ]+)@([^ ]+): )?Permission denied \(([a-z0-9@.-]+(?:,[a-z0-9@.-]+)*)\)\.?$/.exec(last);
  if (!denied) return failure;
  if (
    denied[1] === undefined
      ? settings.proxyJump || settings.proxyCommand
      : denied[1] !== user || denied[2]?.toLowerCase() !== hostName.toLowerCase()
  )
    return failure;
  const methods = denied[3]?.split(",") ?? [];
  if (!methods.includes("publickey")) return failure;
  if (methods.length > 1) return { ...failure, why: "other-methods" };

  const stopped = { ...failure, why: "keys-only" } as const;
  const start = said.lastIndexOf("debug1: Next authentication method: publickey");
  if (!detailed || start < 0) return { ...stopped, identity: "unavailable" };
  const attempts = said.slice(start);
  const offered = /^debug1: Offering public key: (.+)$/m.exec(attempts)?.[1];
  if (!offered) {
    const none =
      attempts.includes("debug1: No more authentication methods to try.") &&
      !/debug1: Offering |Load key |sign_and_send_pubkey:/.test(attempts);
    return { ...stopped, identity: none ? "none" : "unavailable" };
  }
  const fingerprint =
    / (SHA256:[A-Za-z0-9+/]{43})(?: (?:explicit|agent|authenticator|token))*$/.exec(offered)?.[1];
  const key =
    fingerprint && transport.publicIdentity
      ? await transport.publicIdentity(
          config,
          fingerprint,
          callOptions(5_000, signal),
          offered.endsWith(" agent"),
        )
      : null;
  // Only the instructions beside a verified key need to name the account.
  return key ? { ...stopped, identity: key, user } : { ...stopped, identity: "unavailable" };
}

/** What `ssh` looks a host up by: with a host key alias, the alias alone, without the port. */
export const lookedUpAs = ({ hostKeyAlias, hostName, port }: Resolved) =>
  hostKeyAlias === null ? { host: hostName, port } : { host: hostKeyAlias, port: 22 };

/** The host as `ssh` writes it in the known hosts, and says it when it refuses its key. */
export function keyName(settings: Resolved): string {
  const { host, port } = lookedUpAs(settings);
  return (port === 22 ? host : `[${host}]:${port}`).toLowerCase();
}

const BARE_WORD = /^[A-Za-z0-9._~/-]+$/;

/**
 * The line that forgets the host's key in the file `ssh` adds keys to, for a person who knows why it
 * changed; null when it isn't there, or the file's path can't be typed as it is.
 */
async function forgetLine(
  box: Box,
  settings: Resolved,
  signal: StopSignal | undefined,
): Promise<string | null> {
  const file = settings.userKnownHostsFile;
  if (file === null || !settings.plainKeys) return null;
  // `ssh-keygen` works on `ssh`'s own file when told none.
  const own = settings.ownKeys;
  if (!own && !BARE_WORD.test(file)) return null;
  const { host, port } = lookedUpAs(settings);
  const held = await box.known(host, port, [file], callOptions(KNOWN_TIMEOUT_MS, signal));
  if (!isWhole(held) || held.code !== 0) return null;
  const name = keyName(settings);
  const typed = BARE_WORD.test(name) ? name : `'${name}'`;
  return `ssh-keygen -R ${typed}${own ? "" : ` -f ${file}`}`;
}

/** The host's entries among the person's known hosts. */
export function lookUp(box: Box, settings: Resolved, signal: StopSignal | undefined) {
  const { host, port } = lookedUpAs(settings);
  return box.known(host, port, settings.knownHostsFiles, callOptions(KNOWN_TIMEOUT_MS, signal));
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
  if (found?.state === "sign-in-failed") return { state: "sign-in-failed" };
  if (found?.state === "unreachable") return { state: "unreachable" };
  return { state: "ssh-failed", ...(lines.includes(SSH_KEY_REFUSED) && { hostKey: true }) };
}

/** `ssh`'s own words for a key it had, when the agent or the security key didn't sign with it. */
const SIGNING_FAILED = "sign_and_send_pubkey: signing failed";
const KEY_ACCEPTED = "debug1: Server accepts key: ";
/** `ssh` going on to its next key, or its next way of signing in, with nothing sent for the last. */
const NEXT_TRY =
  /^debug1: (?:Offering public key: |Trying private key: |Next authentication method: |No more authentication methods to try\.)/;
/** What a Mac's `ssh` prints of its look in the keychain, when `UseKeychain` is on: several lines. */
const KEYCHAIN_QUERY = /^debug3: Search for item with query: \{\r?\n(?: [^\n]*\n)*\}\r?\n/gm;
/** The key's file isn't there. */
const KEY_GONE = /no such identity: |Load key "/;

/**
 * Whether the box takes a key that `ssh` couldn't open for want of its passphrase, by what `ssh` says
 * at `SSH_KEYS_OPTIONS`. It has no words for that: with `BatchMode` it goes on to the next key in
 * silence, where every other reason not to use a key the box takes has a line of its own.
 */
function keyLocked(stderr: string): boolean {
  const lines = sshLines(stderr).replace(KEYCHAIN_QUERY, "").split(/\r*\n/);
  return lines.some((line, at) => {
    if (!line.startsWith(KEY_ACCEPTED)) return false;
    const after = lines.slice(at + 1);
    const next = after.findIndex((each) => !/^debug[23]: /.test(each));
    return (
      NEXT_TRY.test(after[next] ?? "") && !after.slice(0, next).some((each) => KEY_GONE.test(each))
    );
  });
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
  /** The person's files are the two `ssh` has by itself. */
  readonly ownKeys: boolean;
  /** The person's own `nohostauthenticationforlocalhost` is `yes`. */
  readonly noHostAuthenticationForLocalhost: boolean;
  /** A `proxyjump` line is there and is not `none`. */
  readonly proxyJump: boolean;
  /** The one computer `proxyjump` goes through, by its name; null for none, several, or no plain name. */
  readonly via: string | null;
  /** A `proxycommand` line is there and is not `none`. */
  readonly proxyCommand: boolean;
  /**
   * Every known host is in a file the lookup reads as `ssh` does: no `knownhostscommand` gives more,
   * and each path is whole and plain, none left out, split at a space of its own, or with a part
   * `ssh` fills in (`%h`, `${HOME}`).
   */
  readonly plainKeys: boolean;
}

/**
 * A path under the home or from the root, with nothing in it that `ssh` fills in or unquotes; or one
 * on Windows, where a `\` parts folders and `__PROGRAMDATA__` is the folder of every account's
 * programs.
 */
const PLAIN_PATH = /^(?:(?:~\/|\/)[^%$"'\\]*|(?:[A-Za-z]:|__PROGRAMDATA__)[\\/][^%$"']*)$/;

/** The paths of a files line, which `ssh` parts at a space and prints unquoted. */
const pathsIn = (value: string) => value.split(" ").filter((path) => path !== "");

/**
 * `ssh`'s own two files, where the line names just those: by `home` as the system says it, which on
 * Windows may hold a space. Any other path with one can't be told from two paths.
 */
function ownFilesIn(value: string, home: string | undefined): string[] | null {
  for (const at of ["~", ...(home === undefined ? [] : [home])]) {
    const [first, second] = [`${at}/.ssh/known_hosts`, `${at}/.ssh/known_hosts2`];
    if (value === `${first} ${second}`) return [first, second];
  }
  return null;
}

/**
 * `hostname`, `user`, `port`, `hostkeyalias`, `userknownhostsfile`, `globalknownhostsfile` and
 * `nohostauthenticationforlocalhost` of `ssh -G`'s `key value` lines, each the first of its key.
 * The first four are checked against their patterns, and null is given when one needed is missing
 * or fails. The two files lines are each a list of paths split at spaces, kept as given: at most
 * `KNOWN_HOSTS_FILES_LIMIT`, none longer than 1024 characters or holding a control character.
 * The last is true only for `yes`. `proxyjump` and `proxycommand` are read only for whether they
 * are set: a line there that is not `none`. `home` is this account's, by which `ssh` names its own
 * files.
 */
export function readResolved(text: string, home?: string): Resolved | null {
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
  const own = ownFilesIn(values.get("userknownhostsfile") ?? "", home);
  const pathsOf = (key: string) =>
    (key === "userknownhostsfile" ? own : null) ?? pathsIn(values.get(key) ?? "");
  const paths = (key: string) =>
    pathsOf(key).filter(
      (path) =>
        path.length <= KNOWN_HOSTS_PATH_LIMIT &&
        [...path].every((character) => character >= " " && character !== "\u007f"),
    );
  const userFiles = paths("userknownhostsfile");
  const named = ["userknownhostsfile", "globalknownhostsfile"].flatMap(pathsOf);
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
    ownKeys: own !== null,
    noHostAuthenticationForLocalhost: values.get("nohostauthenticationforlocalhost") === "yes",
    proxyJump: isSet(values.get("proxyjump")),
    proxyCommand: isSet(values.get("proxycommand")),
    via: viaOf(values.get("proxyjump")),
    plainKeys:
      !isSet(values.get("knownhostscommand")) &&
      named.length === knownHostsFiles.length &&
      named.every((path) => PLAIN_PATH.test(path) || NO_KEY_FILES.includes(path)),
  };
}

/** The host of a single `proxyjump` hop, `[user@]host[:port]`. */
function viaOf(jump: string | undefined): string | null {
  const host = /^(?:[^@,\s]+@)?([^@,:\s]+)(?::\d+)?$/.exec(jump ?? "")?.[1];
  return host !== undefined && host !== "none" && HOST_NAME_PATTERN.test(host) ? host : null;
}

/** A setting `ssh -G` printed with a value other than `none`. */
function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "none";
}
