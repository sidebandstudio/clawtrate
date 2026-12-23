// The link a computer's Clawtrate makes to let another device in, as a QR picture or as text to
// copy: `clawtrate://pair?host=<host>&code=<code>`, the query as the engine's `pairLink` writes it
// (`packages/engine/src/serve.ts`), with `&pin=<pin>` for a code for the local network: the
// engine's own key, which the device pins and checks on every connection there. Any link may name
// that key as `&key=<pin>`, for a device that checks it whatever carries its connection. It is told
// from a gateway's setup code by its form alone.
import type { JoinWait } from "@clawtrate/core";

/** The start every engine link has, and no gateway setup code has. */
const PREFIX = /^clawtrate:\/\/pair\?/i;
/** 20 RFC 4648 base32 characters: the engine's one-time code. */
const CODE = /^[A-Z2-7]{20}$/;
/**
 * A pin: the SHA-256 of the engine key's SubjectPublicKeyInfo DER, base64url without padding, as the
 * engine writes it (`PIN_PATTERN` in `packages/engine/src/lan/key.ts`): 43 characters, the last one
 * of those that end 32 bytes' encoding.
 */
export const PIN_PATTERN = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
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
 * Whether a URL parser reads a host as the very address written, so what is shown is what is
 * dialled. A fixed rule, never this device's own parser, which may rewrite hosts otherwise: a name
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

/** `pin` only for a link for the local network; `key` from an engine that names its key. */
export type EngineLink = {
  host: string;
  code: string;
  url: string;
  loopback: boolean;
  pin?: string;
  key?: string;
};

/**
 * How a device that uses `link` reaches its engine (`JoinWait.way`). The engine gives out no address
 * by itself but its name on Tailscale (under `ts.net`), so any other is its owner's.
 */
export const wayOf = ({ host, loopback, pin }: EngineLink): JoinWait["way"] =>
  loopback
    ? "here"
    : pin !== undefined
      ? "lan"
      : /\.ts\.net$/i.test(computerOf(host))
        ? undefined
        : "own-address";

/** The link for a host and code, a pin and a key when there are, as the engine's `pairLink` writes it. */
export const engineLink = (host: string, code: string, pin?: string, key?: string): string =>
  `clawtrate://pair?host=${encodeURIComponent(host)}&code=${encodeURIComponent(code)}${pin === undefined ? "" : `&pin=${encodeURIComponent(pin)}`}${key === undefined ? "" : `&key=${encodeURIComponent(key)}`}`;

/** A query's values by name, decoded as a form's are; null for a malformed escape. */
function queryOf(query: string): Map<string, string[]> | null {
  const values = new Map<string, string[]>();
  const decode = (part: string) => decodeURIComponent(part.replace(/\+/g, " "));
  try {
    for (const field of query.split("&")) {
      if (field === "") continue;
      const at = field.indexOf("=");
      const name = decode(at === -1 ? field : field.slice(0, at));
      const value = decode(at === -1 ? "" : field.slice(at + 1));
      const prior = values.get(name);
      if (prior) prior.push(value);
      else values.set(name, [value]);
    }
  } catch {
    return null;
  }
  return values;
}

export const isEngineLink = (value: string): boolean => PREFIX.test(value.trim());

/** The start of a link only a newer Clawtrate reads: what follows it is never read here. */
export const NEWER_LINK = "clawtrate://enroll?";
/** Whether a link needs a newer Clawtrate (#4364), by its start alone. */
export const isNewerLink = (value: string): boolean =>
  value.trim().slice(0, NEWER_LINK.length).toLowerCase() === NEWER_LINK;

/**
 * The host and code of an engine link, its pin and key when it has them, and the address it is
 * dialled at: `wss://<host>/ws`, or `ws://` only to loopback. Null for anything else, a link with
 * its code missing, a bad host, or a pin or key given more than once or not as the engine writes one.
 */
export function parseEngineLink(value: string): EngineLink | null {
  const text = value.trim();
  // Nothing between the scheme and the query but `pair`, and no hash.
  if (!PREFIX.test(text) || text.includes("#")) return null;
  const query = queryOf(text.slice(text.indexOf("?") + 1));
  const hosts = query?.get("host") ?? [];
  const codes = query?.get("code") ?? [];
  const pins = query?.get("pin") ?? [];
  const keys = query?.get("key") ?? [];
  if (hosts.length !== 1 || codes.length !== 1 || pins.length > 1 || keys.length > 1) return null;
  // The host as written: a different case is another spelling, not this device.
  const host = hosts[0]!;
  const code = codes[0]!.toUpperCase();
  if (!CODE.test(code) || !hostAsWritten(host)) return null;
  const [pin, key] = [pins[0], keys[0]];
  if ([pin, key].some((each) => each !== undefined && !PIN_PATTERN.test(each))) return null;
  return {
    host,
    code,
    url: engineUrl(host),
    loopback: isLoopback(host),
    ...(pin !== undefined && { pin }),
    ...(key !== undefined && { key }),
  };
}

/**
 * Whether a host is one that may be dialled as written: a name or an address in the form a URL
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
 * no link may give now, or for this device's own address where `loopback` doesn't allow it.
 */
export const savedEngineUrl = (host: string, loopback: boolean): string | null =>
  hostAsWritten(host) && (loopback || !isLoopback(host)) ? engineUrl(host) : null;

/** Whether a host is this device's own address: `127.0.0.1`, `localhost` or `[::1]` exactly. */
export const isLoopback = (host: string): boolean => LOOPBACK.has(computerOf(host));

/** The address a host is dialled at: `wss://<host>/ws`, or `ws://` only to loopback. */
export function engineUrl(host: string): string {
  return `${isLoopback(host) ? "ws" : "wss"}://${host}/ws`;
}

/** What a device calls the computer at a host before it reports a name: its address, no port. */
export const computerOf = (host: string): string => host.replace(/:\d+$/, "");
