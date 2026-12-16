// Tailscale SSH's check: the banner `ssh` prints while Tailscale holds a connection for the person
// to verify in the browser, and the only page the app ever opens from it.

/** The first line of Tailscale SSH's banner while it holds a connection for a check. */
const CHECK_ASKED = "Tailscale SSH requires an additional check.";
/** The banner's line with the check's page, after `CHECK_ASKED`. */
const CHECK_LINK = /^#?[ \t]*To authenticate, visit:[ \t]*(\S+)[ \t]*$/m;

/**
 * The page Tailscale SSH's check banner gives in `ssh`'s `stderr`, when it passes
 * `isTailscaleCheckLink`; else null. Only a link on the line after the banner's own first line is
 * read: any other link in the output never is.
 */
export function tailscaleCheck(stderr: string): string | null {
  // Windows ssh.exe writes CRLF for each LF, even in a banner that already used CRLF.
  if (process.platform === "win32") stderr = stderr.replaceAll("\r\r\n", "\r\n");
  const at = stderr.lastIndexOf(CHECK_ASKED);
  if (at === -1) return null;
  const rest = stderr.slice(at + CHECK_ASKED.length).replace(/^[ \t]*\r?\n/, "");
  // Only a whole line: a link cut between two reads is not read until its line ends.
  const line = /^([^\r\n]*)\r?\n/.exec(rest)?.[1];
  const link = line === undefined ? undefined : CHECK_LINK.exec(line)?.[1];
  return link !== undefined && isTailscaleCheckLink(link) ? link : null;
}

/**
 * A check page on Tailscale's own sign-in site, written as a URL writes itself: `https:`, the host
 * `login.tailscale.com` exactly, no user, password, port, query or fragment, and a path of `/a/`
 * and one id of letters, digits, `_` and `-`. The main process asks this again before it opens one.
 */
export function isTailscaleCheckLink(text: string): boolean {
  if (!URL.canParse(text)) return false;
  const url = new URL(text);
  return (
    url.href === text &&
    url.protocol === "https:" &&
    url.hostname === "login.tailscale.com" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    url.hash === "" &&
    /^\/a\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname)
  );
}
