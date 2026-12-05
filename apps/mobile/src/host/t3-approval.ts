import { loopbackHost } from "@clawtrate/core";

// T3 Connect's hosted approval page (DEFAULT_HOSTED_APP_URL in T3 Code).
const HOSTED_APPROVAL_ORIGIN = "https://app.t3.codes";

/** The sheet can open only HTTPS origins reachable off this phone. */
export function t3ApprovalOrigin(address: string): string | null {
  // React Native's URL parser doesn't canonicalize IPv4 aliases. Require a plain authority
  // and, for an IPv4 address, all four decimal octets without leading zeroes.
  const authority = /^https:\/\/([a-z\d.-]+|\[[a-f\d:.]+\])(?::(\d{1,5}))?(?=[/?#]|$)/i.exec(
    address,
  );
  if (!authority || address.includes("\\")) return null;
  const rawHost = authority[1]!.toLowerCase();
  const last = rawHost.replace(/\.$/, "").split(".").at(-1)!;
  if (
    /^(?:\d+|0x[\da-f]+)$/.test(last) &&
    !/^(?:(?:0|[1-9]\d{0,2})\.){3}(?:0|[1-9]\d{0,2})$/.test(rawHost)
  )
    return null;
  try {
    const url = new URL(`https://${rawHost}`);
    const host = url.hostname.toLowerCase();
    // A platform parser that can't read an IPv6 host must fail closed.
    if (!host || (rawHost.startsWith("[") && !host.endsWith("]")) || loopbackHost(host))
      return null;
    const port = authority[2] ? Number(authority[2]) : 443;
    if (port < 1 || port > 65_535) return null;
    return `https://${host}${port === 443 ? "" : `:${port}`}`;
  } catch {
    return null;
  }
}

/** Start at the gateway's selected server. Only then may approval move to T3 Connect. */
export function t3ApprovalOrigins(link: string, address: string): readonly string[] | null {
  const configured = t3ApprovalOrigin(address);
  return configured && configured === t3ApprovalOrigin(link)
    ? [configured, HOSTED_APPROVAL_ORIGIN]
    : null;
}
