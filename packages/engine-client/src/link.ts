// The link a computer's Clawtrate makes to let another device in, as a QR picture or as text to
// copy: `clawtrate://pair?host=<host>&code=<code>`, the query as the engine's `pairLink` writes it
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
  /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*)(?::([1-9]\d{0,4}))?$/;
const LOOPBACK = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])$/;

export type EngineLink = { host: string; code: string; url: string; loopback: boolean };

/** The link for a host and code, as the engine's own `pairLink` writes it. */
export const engineLink = (host: string, code: string): string =>
  `clawtrate://pair?host=${encodeURIComponent(host)}&code=${encodeURIComponent(code)}`;

/** A query's values by name, decoded as a form's are; null for a malformed escape. */
function queryOf(query: string): Map<string, string[]> | null {
  const values = new Map<string, string[]>();
  const decode = (part: string) => decodeURIComponent(part.replace(/\+/g, " "));
  try {
    for (const field of query.split("&")) {
      if (field === "") continue;
      const at = field.indexOf("=");
      const name = decode(at === -1 ? field : field.slice(0, at));
      values.set(name, [...(values.get(name) ?? []), decode(at === -1 ? "" : field.slice(at + 1))]);
    }
  } catch {
    return null;
  }
  return values;
}

export const isEngineLink = (value: string): boolean => PREFIX.test(value.trim());

/**
 * The host and code of an engine link, and the address it is dialled at: `wss://<host>/ws`, or
 * `ws://` only to loopback. Null for anything else, a link with its code missing or a bad host.
 */
export function parseEngineLink(value: string): EngineLink | null {
  const text = value.trim();
  // Nothing between the scheme and the query but `pair`, and no hash.
  if (!PREFIX.test(text) || text.includes("#")) return null;
  const query = queryOf(text.slice(text.indexOf("?") + 1));
  const hosts = query?.get("host") ?? [];
  const codes = query?.get("code") ?? [];
  if (hosts.length !== 1 || codes.length !== 1) return null;
  const host = hosts[0]!.toLowerCase();
  const code = codes[0]!.toUpperCase();
  const match = HOST.exec(host);
  if (!match || !CODE.test(code)) return null;
  const port = match[5];
  if (port === undefined ? isLoopback(host) : Number(port) > 65_535) return null;
  return { host, code, url: engineUrl(host), loopback: isLoopback(host) };
}

/** Whether a host is this device's own address. */
export const isLoopback = (host: string): boolean => LOOPBACK.test(computerOf(host));

/** The address a host is dialled at: `wss://<host>/ws`, or `ws://` only to loopback. */
export function engineUrl(host: string): string {
  return `${isLoopback(host) ? "ws" : "wss"}://${host}/ws`;
}

/** What a device calls the computer at a host before it reports a name: its address, no port. */
export const computerOf = (host: string): string => host.replace(/:\d+$/, "");
