// The link a computer's Clawtrate makes to let another device in, as a QR picture or as text to
// copy: `clawtrate://pair?host=<host>&code=<code>`, the query as the engine's `pairLink` writes it
// (`packages/engine/src/serve.ts`), with `&pin=<pin>` for a code for the local network: the
// engine's own key, which the device pins and checks on every connection there. Any link may name
// that key as `&key=<pin>`, for a device that checks it whatever carries its connection. It is told
// from a gateway's setup code by its form alone.
import {
  computerOf,
  engineUrl,
  hostAsWritten,
  isLoopback,
  PIN_PATTERN,
  type JoinWait,
} from "@clawtrate/core";
export { computerOf, engineUrl, isLoopback, PIN_PATTERN, savedEngineUrl } from "@clawtrate/core";

/** The start every engine link has, and no gateway setup code has. */
const PREFIX = /^clawtrate:\/\/pair\?/i;
/** 20 RFC 4648 base32 characters: the engine's one-time code. */
const CODE = /^[A-Z2-7]{20}$/;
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
