// How a gateway on another computer gets a secure address through Tailscale Serve: the words
// Connect a phone (F-506) and a plain ws:// address (F-002) share.

/**
 * OpenClaw refuses Serve unless the gateway listens on loopback: `config set` declines
 * `gateway.tailscale.mode serve` while `gateway.bind` is `lan` or `tailnet`, and the gateway
 * won't start that way (OpenClaw 2026.10.6, `validation-core` and `server-runtime-config`). So
 * the bind is set first; on a gateway already on loopback it changes nothing.
 */
export const TAILSCALE_COMMAND =
  "openclaw config set gateway.bind loopback && openclaw config set gateway.tailscale.mode serve && openclaw gateway restart";
export const PROFILE_LINE =
  "Add --profile <name> after openclaw if the gateway doesn't use the default profile.";

/** Whether a host name is a Tailscale one: an address in 100.64.0.0/10, or a `.ts.net` name. */
export function tailscaleHost(hostname: string): boolean {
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
