// The link the computer's Clawtrate shows to let this phone in: `clawtrate://pair?host=<host>#code=<code>`,
// as a QR picture or as text to copy. The code is in the hash, so the query names only where it
// goes (as T3 Code's phone pairing link keeps its token, `apps/mobile-nitro/src/features/settings/pairing.ts`).
// It is told from a gateway's setup code by its form alone.

/** The start every engine link has, and no gateway setup code has. */
const PREFIX = /^clawtrate:\/\/pair\?/i;
/** 20 RFC 4648 base32 characters: the engine's one-time code. */
const CODE = /^[A-Z2-7]{20}$/;
/** A name, an IPv4 address or a bracketed IPv6 address, and always a port. */
const HOST =
  /^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*):([1-9]\d{0,4})$/;
const LOOPBACK = /^(127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])$/;

/** The most characters of a device's name the engine takes. */
const NAME_MAX = 60;

export type EngineLink = { host: string; code: string; url: string; loopback: boolean };

export const isEngineLink = (value: string): boolean => PREFIX.test(value.trim());

/**
 * The host and code of an engine link, and the address the phone dials: `wss://<host>/ws`, or
 * `ws://` only to loopback. Null for anything else, a link with its code missing or a bad host.
 */
export function parseEngineLink(value: string): EngineLink | null {
  const text = value.trim();
  if (!PREFIX.test(text)) return null;
  const hash = text.indexOf("#");
  if (hash < 0) return null;
  let query: URLSearchParams;
  let fragment: URLSearchParams;
  try {
    query = new URLSearchParams(text.slice(text.indexOf("?") + 1, hash));
    fragment = new URLSearchParams(text.slice(hash + 1));
  } catch {
    // React Native's URLSearchParams can throw on a malformed escape.
    return null;
  }
  const host = query.get("host")?.toLowerCase() ?? "";
  const code = fragment.get("code")?.toUpperCase() ?? "";
  const match = HOST.exec(host);
  if (!match || Number(match[5]) > 65_535 || !CODE.test(code)) return null;
  if (query.getAll("host").length !== 1 || fragment.getAll("code").length !== 1) return null;
  return { host, code, url: engineUrl(host), loopback: LOOPBACK.test(match[1]!) };
}

/** The address a host is dialled at: `wss://<host>/ws`, or `ws://` only to loopback. */
export function engineUrl(host: string): string {
  return `${LOOPBACK.test(computerOf(host)) ? "ws" : "wss"}://${host}/ws`;
}

/** What the phone calls the computer at a host: its name or address, without the port. */
export const computerOf = (host: string): string => host.replace(/:\d+$/, "");

/** What breaks a line or hides itself, as the engine's `isDeviceName` reads a name. */
const NOT_ONE_LINE = /[\p{Cc}\p{Zl}\p{Zp}]|(?!\u200d)\p{Cf}/gu;
const VISIBLE = /[^\s\p{M}\p{C}\p{Z}]/u;

/** The name this phone gives the engine: iOS's own for it, on one line and cut to fit. */
export function deviceNameFor(given: string | null | undefined): string {
  const line = (given ?? "").replace(NOT_ONE_LINE, " ").trim();
  const cut = [...line].slice(0, NAME_MAX).join("").trim();
  return VISIBLE.test(cut) ? cut : "iPhone";
}
