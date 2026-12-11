// The link the computer's Clawtrate shows to let this phone in, as a QR picture or as text to copy:
// `clawtrate://pair?host=<host>&code=<code>`, the query as the engine's `pairLink` writes it
// (`packages/engine/src/serve.ts`). It is told from a gateway's setup code by its form alone.

/** The start every engine link has, and no gateway setup code has. */
const PREFIX = /^clawtrate:\/\/pair\?/i;
/** 20 RFC 4648 base32 characters: the engine's one-time code. */
const CODE = /^[A-Z2-7]{20}$/;
/**
 * A name, an IPv4 address or a bracketed IPv6 address, and a port, except that the engine leaves
 * out 443, as a Tailscale address has none. Loopback always has its port.
 */
const HOST =
  /^(\[[0-9a-f:]+\]|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*)(?::([1-9]\d{0,4}))?$/i;
/** This device's own address, in these spellings alone: any other is another computer's. */
const LOOPBACK: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** An IPv4 address as a URL parser writes one: four parts of 0 to 255, with no leading zero. */
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** An IPv6 address as a URL parser writes it: lower case, no leading zero, the longest run of
 * two or more zero groups (the first of equals) as `::`; null for one that isn't an address. */
function ipv6AsWritten(text: string): string | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groups = halves.map((half) => (half === "" ? [] : half.split(":")));
  const given = groups.flat();
  if (given.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null;
  if (halves.length === 1 ? given.length !== 8 : given.length > 7) return null;
  const all =
    halves.length === 1
      ? given
      : [...groups[0]!, ...Array<string>(8 - given.length).fill("0"), ...groups[1]!];
  const parts = all.map((group) => parseInt(group, 16).toString(16));
  let start = -1;
  let length = 0;
  for (let at = 0; at < 8;) {
    let end = at;
    while (end < 8 && parts[end] === "0") end += 1;
    if (end - at > length) [start, length] = [at, end - at];
    at = end === at ? at + 1 : end;
  }
  if (length < 2) return parts.join(":");
  return `${parts.slice(0, start).join(":")}::${parts.slice(start + length).join(":")}`;
}

/**
 * Whether a URL parser reads a host as the very address written, so what the phone shows is what
 * it dials. A fixed rule, never the phone's own parser, which may rewrite hosts otherwise: a name
 * whose last label is all digits or starts with `0x` is read as an IPv4 address (`0x7f.1`,
 * `2130706433`, `127.1`), so it must be one in the form a parser writes; an IPv6 address must be
 * in that form too. A name whose last label has a letter is read as written.
 */
function readAsWritten(computer: string): boolean {
  if (computer.startsWith("["))
    return ipv6AsWritten(computer.slice(1, -1)) === computer.slice(1, -1);
  const last = computer.slice(computer.lastIndexOf(".") + 1);
  return !/^(?:\d+|0x.*)$/i.test(last) || IPV4.test(computer);
}

export type EngineLink = { host: string; code: string; url: string; loopback: boolean };

export const isEngineLink = (value: string): boolean => PREFIX.test(value.trim());

/**
 * The host and code of an engine link, and the address the phone dials: `wss://<host>/ws`, or
 * `ws://` only to loopback. Null for anything else, a link with its code missing or a bad host.
 */
export function parseEngineLink(value: string): EngineLink | null {
  const text = value.trim();
  // Nothing between the scheme and the query but `pair`, and no hash.
  if (!PREFIX.test(text) || text.includes("#")) return null;
  let query: URLSearchParams;
  try {
    query = new URLSearchParams(text.slice(text.indexOf("?") + 1));
  } catch {
    // React Native's URLSearchParams can throw on a malformed escape.
    return null;
  }
  if (query.getAll("host").length !== 1 || query.getAll("code").length !== 1) return null;
  // The host as written: a different case is another spelling, not this device.
  const host = query.get("host")!;
  const code = query.get("code")!.toUpperCase();
  if (!CODE.test(code) || !hostAsWritten(host)) return null;
  return { host, code, url: engineUrl(host), loopback: isLoopback(host) };
}

/**
 * Whether a host is one the phone may dial as written: a name or an address in the form a URL
 * parser keeps, with a port that can be one. This device's own address always has its port.
 */
function hostAsWritten(host: string): boolean {
  const match = HOST.exec(host);
  if (!match || !readAsWritten(computerOf(host))) return false;
  const port = match[5];
  return port === undefined ? !isLoopback(host) : Number(port) <= 65_535;
}

/**
 * The address a saved engine is dialled at, its host checked as a new link's is: null for a host
 * no link may give now, or for this device's own address anywhere but the Simulator.
 */
export const savedEngineUrl = (host: string, simulator: boolean): string | null =>
  hostAsWritten(host) && (simulator || !isLoopback(host)) ? engineUrl(host) : null;

/** Whether a host is this device's own address: `127.0.0.1`, `localhost` or `[::1]` exactly. */
export const isLoopback = (host: string): boolean => LOOPBACK.has(computerOf(host));

/**
 * Whether a gateway's address, as a URL parser gave it, is this device's: any `127.x.x.x` or
 * `[::1]`. A gateway's setup code is read by core, and its review says so as it did.
 */
export const gatewayLoopback = (host: string): boolean =>
  /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])$/.test(computerOf(host));

/** The address a host is dialled at: `wss://<host>/ws`, or `ws://` only to loopback. */
export function engineUrl(host: string): string {
  return `${isLoopback(host) ? "ws" : "wss"}://${host}/ws`;
}

/** What the phone calls the computer at a host: its name or address, without the port. */
export const computerOf = (host: string): string => host.replace(/:\d+$/, "");

/**
 * The machine at a host, as the phone names it before its hello: a Tailscale name by its first
 * part, as the Mac's machine list names it; any other host or address as written, with no port.
 */
export function machineOf(host: string): string {
  const computer = computerOf(host);
  return /\.ts\.net$/i.test(computer) ? computer.slice(0, computer.indexOf(".")) : computer;
}

/** iPhone models by machine identifier, as Apple names them. */
const MODELS: Readonly<Record<string, string>> = {
  "iPhone12,8": "iPhone SE",
  "iPhone13,1": "iPhone 12 mini",
  "iPhone13,2": "iPhone 12",
  "iPhone13,3": "iPhone 12 Pro",
  "iPhone13,4": "iPhone 12 Pro Max",
  "iPhone14,2": "iPhone 13 Pro",
  "iPhone14,3": "iPhone 13 Pro Max",
  "iPhone14,4": "iPhone 13 mini",
  "iPhone14,5": "iPhone 13",
  "iPhone14,6": "iPhone SE",
  "iPhone14,7": "iPhone 14",
  "iPhone14,8": "iPhone 14 Plus",
  "iPhone15,2": "iPhone 14 Pro",
  "iPhone15,3": "iPhone 14 Pro Max",
  "iPhone15,4": "iPhone 15",
  "iPhone15,5": "iPhone 15 Plus",
  "iPhone16,1": "iPhone 15 Pro",
  "iPhone16,2": "iPhone 15 Pro Max",
  "iPhone17,1": "iPhone 16 Pro",
  "iPhone17,2": "iPhone 16 Pro Max",
  "iPhone17,3": "iPhone 16",
  "iPhone17,4": "iPhone 16 Plus",
  "iPhone17,5": "iPhone 16e",
  "iPhone18,1": "iPhone 17 Pro",
  "iPhone18,2": "iPhone 17 Pro Max",
  "iPhone18,3": "iPhone 17",
  "iPhone18,4": "iPhone Air",
};

/**
 * The name this phone gives the engine: its model's name, such as "iPhone 17 Pro", from the
 * machine identifier iOS gives (`modules/clawtrate-fetch`), and "iPhone" for any it doesn't know.
 */
export function deviceNameFor(identifier: string | null | undefined): string {
  return (identifier && Object.hasOwn(MODELS, identifier) && MODELS[identifier]) || "iPhone";
}
