// The machines a person may pick: named by their SSH settings or by Tailscale. Listed only, never
// reached: this asks the transport for nothing but the two texts.
import { callOptions, isHost } from "./checks.ts";
import {
  PEERS_LIMIT_BYTES,
  type FoundFrom,
  type FoundMachine,
  type StopSignal,
  type Transport,
} from "./transport.ts";

/** The most machines listed. */
export const FOUND_LIMIT = 64;
/** A settings file longer than this many characters is not parsed. */
export const SETTINGS_TEXT_LIMIT = 256 * 1024;
/**
 * Tailscale's status longer than this many characters is not parsed: the transport's own bound
 * (`PEERS_LIMIT_BYTES`), since a text of that many bytes has no more characters.
 */
export const PEERS_TEXT_LIMIT = PEERS_LIMIT_BYTES;
/** How long each of the two texts may take. */
export const FOUND_TIMEOUT_MS = 5_000;

export async function foundMachines(
  transport: Transport,
  options: { signal?: StopSignal } = {},
): Promise<FoundMachine[]> {
  const call = callOptions(FOUND_TIMEOUT_MS, options.signal);
  const [texts, peers] = await Promise.all([
    transport.settingsText(call),
    transport.peersText(call),
  ]);
  const found = new Map<
    string,
    { name: string; from: FoundFrom[]; windows: boolean; online: boolean | null }
  >();
  for (const name of texts.flatMap((file) => settingsHosts(file.text))) {
    const key = name.toLowerCase();
    if (!found.has(key)) found.set(key, { name, from: ["ssh"], windows: false, online: null });
  }
  const tailscaleOnly: FoundMachine[] = [];
  for (const peer of peers === null ? [] : tailscalePeers(peers)) {
    const same = found.get(peer.name.toLowerCase());
    if (same === undefined) {
      tailscaleOnly.push({ ...peer, from: ["tailscale"] });
    } else if (!same.from.includes("tailscale")) {
      // A tailnet device that only shares a short name with an alias may not be that box: what
      // Tailscale says of it is not carried onto the alias. The look says what the box is.
      same.from.push("tailscale");
    }
  }
  return [...found.values(), ...tailscaleOnly].slice(0, FOUND_LIMIT);
}

/**
 * Every plain name on a `Host` line of one settings text, in the order written; a name in double
 * quotes is read without them. A pattern (`*`, `?`, `!`) or anything else that is not a host
 * (`HOST_PATTERN`) is left out; `Match` lines give none. `Include` lines are the transport's: it hands each included file as a text of its own.
 */
export function settingsHosts(text: string): string[] {
  if (text.length > SETTINGS_TEXT_LIMIT) return [];
  const names: string[] = [];
  for (const raw of text.split("\n")) {
    const line = /^\s*([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/.exec(raw.trimEnd());
    if (line === null || line[1]?.toLowerCase() !== "host") continue;
    for (const [word, quoted, plain] of (line[2] ?? "").matchAll(/"([^"]*)"|(\S+)/g)) {
      if (word.startsWith("#")) break;
      const name = quoted ?? plain ?? "";
      if (isHost(name)) names.push(name);
    }
  }
  return names;
}

/**
 * The peers in `tailscale status --json`'s text, this computer left out. For each value of `Peer`
 * it reads `DNSName` (the short name is its first label), `Online` and `OS`; of `Self`, only
 * `DNSName`. A peer whose short name is not a host (`HOST_PATTERN`) is left out; a text that is
 * not that shape gives none. Past `FOUND_LIMIT`, the first by name are kept, not the text's order.
 */
export function tailscalePeers(text: string): Omit<FoundMachine, "from">[] {
  if (text.length > PEERS_TEXT_LIMIT) return [];
  let status: unknown;
  try {
    status = JSON.parse(text);
  } catch {
    return [];
  }
  if (!isRecord(status) || !isRecord(status.Peer)) return [];
  const self = isRecord(status.Self) ? shortName(status.Self.DNSName) : null;
  const peers: Omit<FoundMachine, "from">[] = [];
  for (const peer of Object.values(status.Peer)) {
    if (!isRecord(peer)) continue;
    const name = shortName(peer.DNSName);
    if (name === null || name === self) continue;
    peers.push({
      name,
      windows: peer.OS === "windows",
      online: typeof peer.Online === "boolean" ? peer.Online : null,
    });
  }
  return peers
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, FOUND_LIMIT);
}

function shortName(dnsName: unknown): string | null {
  if (typeof dnsName !== "string") return null;
  const name = dnsName.split(".")[0] ?? "";
  return isHost(name) ? name : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
