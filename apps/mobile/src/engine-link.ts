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
  /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*)(?::([1-9]\d{0,4}))?$/;
const LOOPBACK = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])$/;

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
  const host = query.get("host")!.toLowerCase();
  const code = query.get("code")!.toUpperCase();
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

/** What the phone calls the computer at a host: its name or address, without the port. */
export const computerOf = (host: string): string => host.replace(/:\d+$/, "");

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
