/** Whether a host name is a Tailscale one: an address in 100.64/10, or a `.ts.net` name. */
function tailscaleHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.endsWith(".ts.net")) return true;
  const quad = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  return quad !== null && quad[1] === "100" && Number(quad[2]) >= 64 && Number(quad[2]) <= 127;
}

/** Whether an address's host is a Tailscale one (`tailscaleHost`); false for one that won't parse. */
export function tailscaleAddress(raw: string): boolean {
  try {
    return tailscaleHost(new URL(raw.trim()).hostname);
  } catch {
    return false;
  }
}
