// The machines a person may pick: named by their SSH settings or by Tailscale. Listed only, never
// reached: this asks the transport for nothing but the two texts.
import { callOptions, isHost } from "./checks.ts";
import {
  PEERS_LIMIT_BYTES,
  type FoundFrom,
  type FoundMachine,
  type SettingsFile,
  type StopSignal,
  type Transport,
} from "./transport.ts";

/** The most machines listed. */
export const FOUND_LIMIT = 64;
/** A settings file longer than this many characters is not parsed. */
export const SETTINGS_TEXT_LIMIT = 256 * 1024;
/** The most names read from the settings; they are grouped into at most `FOUND_LIMIT` rows. */
export const SETTINGS_NAMES_LIMIT = 256;
/**
 * Tailscale's status longer than this many characters is not parsed: the transport's own bound
 * (`PEERS_LIMIT_BYTES`), since a text of that many bytes has no more characters.
 */
export const PEERS_TEXT_LIMIT = PEERS_LIMIT_BYTES;
/** How long each of the two texts may take. */
export const FOUND_TIMEOUT_MS = 5_000;

/** Code hosts: a name for one of these is not a machine, nor is one whose `User` is `git`. */
export const CODE_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "ssh.github.com",
  "gitlab.com",
  "bitbucket.org",
  "codeberg.org",
  "git.sr.ht",
  "ssh.dev.azure.com",
]);

/** Tailscale's systems for phones and tablets: never a machine here. */
const HANDHELD = new Set(["ios", "android", "tvos"]);

/**
 * One row a machine and `User`, not a name; no `User` is the transport's `localUser`, when it gives
 * one. Names lead to the same machine when their targets (`HostName`, else the name) are the same,
 * are the same Tailscale device (its full name, an address, or its short name when it is on your
 * own tailnet), or are a short name and that name on your tailnet (`‹short›.‹suffix›`, known only
 * from Tailscale). A row shows the first name the settings write for it that opens no forward of
 * its own, else their first, else Tailscale's short name, or its full name for a device from
 * another tailnet. Left out: code hosts, phones and tablets, and this computer (Tailscale's `Self`,
 * or a machine one of whose names is `here`, this computer's host name). Online first, then not
 * known, then offline.
 */
export async function foundMachines(
  transport: Transport<unknown>,
  options: { signal?: StopSignal; here?: string } = {},
): Promise<FoundMachine[]> {
  const call = callOptions(FOUND_TIMEOUT_MS, options.signal);
  const [files, peersText] = await Promise.all([
    transport.settingsText(call),
    transport.peersText(call),
  ]);
  const settings = readSettings(files);
  const tailnet = peersText === null ? null : tailscalePeers(peersText);
  const peers = tailnet?.peers ?? [];
  const suffix = tailnet?.suffix ?? null;
  // A device shared in from another tailnet can have the same short name as one of your own.
  const ownShort = (peer: TailscalePeer) =>
    suffix !== null && peer.full === `${peer.short}.${suffix}`;
  const peerOf = new Map<string, TailscalePeer>();
  for (const peer of peers) {
    for (const key of [...(ownShort(peer) ? [peer.short] : []), peer.full, ...peer.addresses]) {
      if (!peerOf.has(key)) peerOf.set(key, peer);
    }
  }

  type Group = {
    names: string[];
    plain: string | null;
    targets: string[];
    peer: TailscalePeer | null;
  };
  const groups = new Map<string, Group>();
  // Each settings name's group, by the name in lower case.
  const owner = new Map<string, Group>();
  for (const name of settings.names) {
    const lower = name.toLowerCase();
    if (owner.has(lower)) continue;
    if (owner.size >= SETTINGS_NAMES_LIMIT) break;
    const { target, user, port, proxied, forwards } = settings.of(name);
    if (user === "git" || CODE_HOSTS.has(bare(name)) || (target && CODE_HOSTS.has(target))) {
      continue;
    }
    // A name that only shares a short name with a device, while its HostName leads elsewhere,
    // is not that device: only the target is looked up. Another port on it (a forward, a box
    // behind it) is another machine, not the device itself, and so is a name reached through a
    // jump host or a proxy command: each keeps a row of its own.
    const direct = target !== null && port === SSH_PORT && !proxied;
    const peer = direct ? (peerOf.get(target) ?? null) : null;
    const machine = peer
      ? `peer:${peer.full}`
      : target !== null && !proxied
        ? `to:${onTailnet(target, suffix)}:${port}`
        : `name:${lower}`;
    // Another User is another account on the machine: a row of its own. No User is this account.
    const key = `${machine} as:${user ?? transport.localUser ?? ""}`;
    let group = groups.get(key);
    if (group === undefined)
      groups.set(key, (group = { names: [], plain: null, targets: [], peer }));
    group.names.push(name);
    // The app's held forward can't clear the settings' own forwards, and ends when one can't open.
    if (!forwards) group.plain ??= name;
    // Only a target reached directly on ssh's own port is a name of the machine.
    if (direct) group.targets.push(target);
    owner.set(lower, group);
  }
  // A device the settings name, under any User, already has its rows.
  const named = new Set([...groups.values()].map((group) => group.peer?.full));
  for (const peer of peers) {
    const key = `peer:${peer.full}`;
    if (!named.has(peer.full) && !groups.has(key)) {
      groups.set(key, { names: [], plain: null, targets: [], peer });
    }
  }

  const here = options.here?.toLowerCase();
  const machines: FoundMachine[] = [];
  for (const group of groups.values()) {
    const { peer } = group;
    // A device's short name is left to the settings when they give it to another machine.
    const short =
      peer && ownShort(peer) && (owner.get(peer.short) ?? group) === group ? [peer.short] : [];
    const names = unique([
      ...(group.plain === null ? [] : [group.plain]),
      ...group.names,
      ...group.targets,
      ...(peer ? [...short, peer.full, ...peer.addresses] : []),
    ]);
    // This computer: Tailscale's Self for a device it lists, else this computer's own host name
    // (which another computer may share: Tailscale names them apart).
    if (peer ? peer.self : names.some((each) => each.toLowerCase() === here)) continue;
    const from: FoundFrom[] = [];
    if (group.names.length > 0) from.push("ssh");
    if (peer) from.push("tailscale");
    machines.push({
      name: names[0]!,
      names,
      from,
      windows: peer?.windows ?? false,
      online: peer?.online ?? null,
    });
  }
  const rank = ({ online }: FoundMachine) => (online === true ? 0 : online === null ? 1 : 2);
  // The bound first, so the settings' machines are kept before a large tailnet's; then a stable
  // sort: within each state, the settings' order, then Tailscale's.
  return machines.slice(0, FOUND_LIMIT).sort((a, b) => rank(a) - rank(b));
}

/** The port `ssh` uses when the settings name none. */
const SSH_PORT = "22";

/** Lower case, without a trailing dot: how two hosts are compared. */
const bare = (host: string) => host.toLowerCase().replace(/\.$/, "");

/** Each name once, compared without case, in order. */
function unique(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.filter((name) => {
    const key = name.toLowerCase();
    return !seen.has(key) && Boolean(seen.add(key));
  });
}

/**
 * A target's short name when it is that name on your tailnet (`‹short›.‹suffix›`). With no word
 * from Tailscale the tailnet isn't known, so the full name is compared.
 */
function onTailnet(target: string, suffix: string | null): string {
  if (suffix === null) return target;
  const short = target.endsWith(`.${suffix}`) ? target.slice(0, -suffix.length - 1) : null;
  return short && !short.includes(".") ? short : target;
}

type Setting = "hostName" | "user" | "port" | "proxy" | "forwards";

/** The settings a row needs, by the keyword that gives each. */
const KEYWORDS = new Map<string, Setting>([
  ["hostname", "hostName"],
  ["user", "user"],
  ["port", "port"],
  ["proxyjump", "proxy"],
  ["proxycommand", "proxy"],
  ["localforward", "forwards"],
  ["remoteforward", "forwards"],
  ["dynamicforward", "forwards"],
]);

/**
 * A run of lines that apply to a name together: the `Host` lines' patterns it sits under, each of
 * which must match (the `Include` lines' that brought its file in among them), and the first value
 * of each setting it gives.
 */
type Block = { when: readonly (readonly string[])[]; first: Partial<Record<Setting, string>> };

/**
 * The settings read once, in `ssh`'s order: the files with no `from` in the order given, and each
 * included file where its `Include` line sits, under that line's `Host` patterns. `names` is every
 * plain name on a `Host` line, in that order; a name in double quotes is read without them, and a
 * pattern (`*`, `?`, `!`) or anything else that is not a host (`HOST_PATTERN`) is left out.
 * `of(name)` is what they say of a name: the first `HostName`, `User` and `Port` of any block that
 * applies to it, `Host *` among them; whether it is reached through a `ProxyJump` or
 * `ProxyCommand` (not `none`); and whether it opens a forward of its own (`LocalForward`,
 * `RemoteForward`, `DynamicForward`). The target is the `HostName` (`%h` in it is the name), else
 * the name, in lower case without a trailing dot; null when the `HostName` holds another `%`
 * token. The port is 22 when none is given. A `Match` block's conditions can't be read without
 * `ssh`: its lines, an `Include` among them, apply to no name, though their `Host` names are listed.
 */
function readSettings(files: readonly SettingsFile[]) {
  const tops: number[] = [];
  // The files each `Include` line names, by `file:line`. Only an earlier file includes one, so a
  // walk down them ends, and reads each file once.
  const included = new Map<string, number[]>();
  for (const [index, { from }] of files.entries()) {
    if (from === undefined) tops.push(index);
    else if (from.file < index) {
      const at = `${from.file}:${from.line}`;
      included.set(at, [...(included.get(at) ?? []), index]);
    }
  }
  const names: string[] = [];
  const blocks: Block[] = [];
  // `outer` is null under a `Match`: nothing there applies.
  const read = (index: number, outer: Block["when"] | null) => {
    const { text } = files[index]!;
    if (text.length > SETTINGS_TEXT_LIMIT) return;
    const start = (when: Block["when"] | null) => {
      const block: Block | null = when && { when, first: {} };
      if (block) blocks.push(block);
      return block;
    };
    let block = start(outer);
    for (const [at, raw] of text.split("\n").entries()) {
      const line = splitLine(raw);
      if (line === null) continue;
      const value = words(line.value);
      const setting = KEYWORDS.get(line.keyword);
      if (line.keyword === "host") {
        names.push(...value.filter(isHost));
        block = start(outer && [...outer, value]);
      } else if (line.keyword === "match") block = null;
      else if (line.keyword === "include") {
        const when = block?.when ?? null;
        for (const file of included.get(`${index}:${at}`) ?? []) read(file, when);
        // What follows the Include comes after the included file's lines.
        block = start(when);
      } else if (block && setting !== undefined && value[0] !== undefined)
        block.first[setting] ??= value[0];
    }
  };
  for (const index of tops) read(index, []);
  const of = (name: string) => {
    let first: Block["first"] = {};
    for (const block of blocks) {
      // The first value of each setting wins.
      if (block.when.every((patterns) => hostLineMatches(patterns, name)))
        first = { ...block.first, ...first };
    }
    const { hostName, user, port = SSH_PORT, proxy, forwards } = first;
    const to = {
      user,
      port,
      proxied: proxy !== undefined && proxy.toLowerCase() !== "none",
      forwards: forwards !== undefined,
    };
    if (hostName === undefined) return { target: bare(name), ...to };
    const target = hostName.replaceAll("%h", name);
    return { target: target.includes("%") ? null : bare(target), ...to };
  };
  return { names, of };
}

/** A value's words, one in double quotes read without them, up to a comment. */
function words(value: string): string[] {
  const found: string[] = [];
  for (const [word, quoted, plain] of value.matchAll(/"([^"]*)"|(\S+)/g)) {
    if (word.startsWith("#")) break;
    found.push(quoted ?? plain ?? "");
  }
  return found;
}

// `splitLine`, `hostLineMatches` and `globMatch` were ported from the desktop app's SSH settings
// reader (`apps/desktop/src/main/ssh/person-config.ts`, since removed). Here an unreadable line is
// passed over rather than refused.

/** One line as keyword and value, or null for a blank line, a comment or an unreadable line. */
function splitLine(raw: string): { keyword: string; value: string } | null {
  const line = raw.replace(/\r$/, "").trim();
  if (line === "" || line.startsWith("#")) return null;
  const match = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.*)$/.exec(line);
  return match ? { keyword: match[1]!.toLowerCase(), value: match[2]!.trim() } : null;
}

/** Whether a `Host` line's patterns apply to `name`: one positive match and no negated one. */
function hostLineMatches(patterns: readonly string[], name: string): boolean {
  let matched = false;
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) {
      if (globMatch(pattern.slice(1), name)) return false;
    } else if (globMatch(pattern, name)) {
      matched = true;
    }
  }
  return matched;
}

/**
 * OpenSSH's host pattern: `*` and `?`, compared without case. It walks the name once, going back
 * only to just after the last `*` it passed, so its work is at most the pattern's length times the
 * name's, whatever the wildcards.
 */
function globMatch(pattern: string, value: string): boolean {
  const p = pattern.toLowerCase();
  const v = value.toLowerCase();
  let i = 0;
  let j = 0;
  let star = -1;
  let resume = 0;
  while (j < v.length) {
    if (i < p.length && p[i] !== "*" && (p[i] === "?" || p[i] === v[j])) {
      i++;
      j++;
    } else if (i < p.length && p[i] === "*") {
      star = i++;
      resume = j;
    } else if (star !== -1) {
      i = star + 1;
      j = ++resume;
    } else {
      return false;
    }
  }
  while (i < p.length && p[i] === "*") i++;
  return i === p.length;
}

/** A device on the tailnet, as `tailscale status --json` says it. */
export interface TailscalePeer {
  /** The first label of its `DNSName`, in lower case; with no `DNSName`, its first address. */
  readonly short: string;
  /** Its `DNSName` in lower case, without the trailing dot; with no `DNSName`, its first address. */
  readonly full: string;
  /** Its `TailscaleIPs`, in lower case. */
  readonly addresses: readonly string[];
  readonly windows: boolean;
  readonly online: boolean | null;
  /** It is this computer (`Self`). */
  readonly self: boolean;
}

/**
 * The devices in `tailscale status --json`'s text, `Self` first and then each value of `Peer` by
 * short name, and the tailnet's `MagicDNSSuffix` (else what follows `Self`'s short name). Of each it reads `DNSName`, `TailscaleIPs`, `OS`
 * and `Online`. A device with an empty `DNSName` is named by its first `TailscaleIPs` address. A
 * phone or tablet (`OS` `iOS`, `android` or `tvOS`) and one whose short name is not a host
 * (`HOST_PATTERN`) are left out; a text that is not that shape gives null.
 */
export function tailscalePeers(
  text: string,
): { peers: TailscalePeer[]; suffix: string | null } | null {
  if (text.length > PEERS_TEXT_LIMIT) return null;
  let status: unknown;
  try {
    status = JSON.parse(text);
  } catch {
    return null;
  }
  // `Peer` is null on a tailnet of one.
  if (!isRecord(status) || !(status.Peer === null || isRecord(status.Peer))) return null;
  const others = Object.values(status.Peer ?? {})
    .map((value) => device(value, false))
    .filter((peer) => peer !== null)
    .sort((a, b) => (a.short < b.short ? -1 : a.short > b.short ? 1 : 0));
  const self = device(status.Self, true);
  // This computer's own name is on the tailnet's suffix, for a status that doesn't give it.
  const suffix =
    typeof status.MagicDNSSuffix === "string" && status.MagicDNSSuffix !== ""
      ? bare(status.MagicDNSSuffix)
      : (self?.full.slice(self.short.length + 1) ?? "");
  return { peers: self ? [self, ...others] : others, suffix: suffix || null };
}

function device(value: unknown, self: boolean): TailscalePeer | null {
  if (!isRecord(value) || typeof value.DNSName !== "string") return null;
  if (typeof value.OS === "string" && HANDHELD.has(value.OS.toLowerCase())) return null;
  const ips: unknown[] = Array.isArray(value.TailscaleIPs) ? value.TailscaleIPs : [];
  const addresses = ips.filter((ip) => typeof ip === "string").map((ip) => ip.toLowerCase());
  // A device without a MagicDNS name is known by its first address.
  const full = bare(value.DNSName) || (addresses[0] ?? "");
  const short = value.DNSName === "" ? full : (full.split(".")[0] ?? "");
  if (!isHost(short)) return null;
  return {
    short,
    full,
    addresses,
    windows: value.OS === "windows",
    online: typeof value.Online === "boolean" ? value.Online : null,
    self,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
