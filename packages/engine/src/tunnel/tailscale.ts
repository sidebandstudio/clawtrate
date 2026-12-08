// Tailscale's own commands as the engine runs them, and what it reads of their answers. Nothing of
// an answer is kept but the facts below: the version's numbers, the state, this computer's name on
// the tailnet and, for each HTTPS port served, whether it holds exactly one entry and where to.

/**
 * The forms of the commands, by version. Taken from Tailscale's documentation of `tailscale serve`
 * (the form introduced in 1.52, with `--bg` and `--set-path`) and of `status --json` and
 * `serve status --json`. Any other version is not used.
 *
 * | Versions        | Status          | What is served        | Add                                 | Remove                             |
 * | 1.52 and later 1.x | `status --json` | `serve status --json` | `serve --bg --https=<port> <target>` | `serve --https=<port> --set-path=/ off` |
 */
export const TAILSCALE_FORMS = [{ major: 1, fromMinor: 52 }] as const;

export const VERSION_ARGS = ["version"] as const;
export const STATUS_ARGS = ["status", "--json"] as const;
export const SERVE_STATUS_ARGS = ["serve", "status", "--json"] as const;

/** Serves `target` at `httpsPort` of this computer's tailnet name, kept after the command ends. */
export const addArgs = (httpsPort: number, target: string): string[] => [
  "serve",
  "--bg",
  `--https=${httpsPort}`,
  target,
];

/** Removes the entry at the root of `httpsPort`, and nothing else. */
export const removeArgs = (httpsPort: number): string[] => [
  "serve",
  `--https=${httpsPort}`,
  "--set-path=/",
  "off",
];

/** The command a person runs by hand to remove the entry at the root of `httpsPort`. */
export const removeCommand = (httpsPort: number): string =>
  ["tailscale", ...removeArgs(httpsPort)].join(" ");

/** The command a person runs by hand to do what turning the tunnel on does. */
export const addCommand = (httpsPort: number, target: string): string =>
  ["tailscale", ...addArgs(httpsPort, target)].join(" ");

/** Whether the first line of `tailscale version` names a version the engine has the forms of. */
export function supportedVersion(printed: string): boolean | undefined {
  const match = /^(\d{1,4})\.(\d{1,4})\.(\d{1,6})(?:-[\w.-]+)?$/.exec(
    printed.split("\n", 1)[0]!.trim(),
  );
  if (match === null) return undefined;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return TAILSCALE_FORMS.some((form) => form.major === major && minor >= form.fromMinor);
}

export type Status =
  | { state: "running"; name: string | undefined; https: boolean }
  | { state: "not-signed-in" | "not-running" };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    // The parser's message quotes the text: nothing of it goes on.
    return undefined;
  }
};

/** What `status --json` says; undefined for what is not understood. */
export function readStatus(printed: string): Status | undefined {
  const status = parse(printed);
  if (!isObject(status) || typeof status.BackendState !== "string") return undefined;
  switch (status.BackendState) {
    case "NeedsLogin":
    case "NeedsMachineAuth":
    case "NoState":
      return { state: "not-signed-in" };
    case "Stopped":
    case "Starting":
      return { state: "not-running" };
    case "Running":
      break;
    default:
      return undefined;
  }
  const self = status.Self;
  if (!isObject(self)) return undefined;
  const dns = typeof self.DNSName === "string" ? self.DNSName.replace(/\.$/, "").toLowerCase() : "";
  const name = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(dns) && dns.length <= 253 ? dns : undefined;
  // Newer versions list capabilities as a map, older ones as a list; with neither, it is not known.
  const https = isObject(self.CapMap)
    ? Object.hasOwn(self.CapMap, "https")
    : Array.isArray(self.Capabilities)
      ? self.Capabilities.includes("https")
      : true;
  return { state: "running", name, https };
}

/**
 * Each HTTPS port served on this computer, and for each the target of its one entry when it holds
 * exactly one: the root proxied to a target, over HTTPS, not open to the internet. `exact` is
 * undefined for any other port that serves something.
 */
export type Served = ReadonlyMap<number, { exact: string | undefined }>;

const portOf = (text: string): number | undefined =>
  /^[1-9]\d{0,4}$/.test(text) && Number(text) <= 65_535 ? Number(text) : undefined;

/** What `serve status --json` says is served under `name`; undefined for what is not understood. */
export function readServed(printed: string, name: string): Served | undefined {
  const text = printed.trim();
  const config = text === "null" ? {} : parse(text);
  if (!isObject(config)) return undefined;
  const served = new Map<number, { exact: string | undefined }>();
  const taken = (port: number): void => {
    if (!served.has(port)) served.set(port, { exact: undefined });
  };
  /** Every port a configuration holds counts as taken, a session's in the foreground too. */
  const takeAll = (part: Record<string, unknown>): boolean => {
    for (const key of ["TCP", "Web", "AllowFunnel"]) {
      const value = part[key];
      if (value === undefined || value === null) continue;
      if (!isObject(value)) return false;
      for (const entry of Object.keys(value)) {
        const port = portOf(key === "TCP" ? entry : (entry.split(":").at(-1) ?? ""));
        if (port === undefined) return false;
        taken(port);
      }
    }
    return true;
  };
  if (!takeAll(config)) return undefined;
  const foreground = config.Foreground;
  if (foreground !== undefined && foreground !== null) {
    if (!isObject(foreground)) return undefined;
    for (const session of Object.values(foreground)) {
      if (!isObject(session) || !takeAll(session)) return undefined;
    }
  }
  const tcp = isObject(config.TCP) ? config.TCP : {};
  const web = isObject(config.Web) ? config.Web : {};
  const funnel = isObject(config.AllowFunnel) ? config.AllowFunnel : {};
  const inForeground = (port: number): boolean =>
    isObject(foreground) &&
    Object.values(foreground).some(
      (session) =>
        isObject(session) &&
        ((isObject(session.TCP) && Object.hasOwn(session.TCP, String(port))) ||
          (isObject(session.Web) &&
            Object.keys(session.Web).some((key) => key.endsWith(`:${port}`)))),
    );
  for (const port of served.keys()) {
    const key = `${name}:${port}`;
    const listener = tcp[String(port)];
    const site = web[key];
    const sites = Object.keys(web).filter((each) => each.endsWith(`:${port}`));
    if (
      !isObject(listener) ||
      Object.entries(listener).some(([field, value]) =>
        field === "HTTPS" ? value !== true : value !== false && value !== "" && value !== null,
      ) ||
      sites.length !== 1 ||
      !isObject(site) ||
      funnel[key] === true ||
      inForeground(port)
    )
      continue;
    const handlers = site.Handlers;
    if (!isObject(handlers) || Object.keys(handlers).length !== 1) continue;
    const root = handlers["/"];
    if (!isObject(root) || typeof root.Proxy !== "string") continue;
    const others = Object.entries(root).filter(([field]) => field !== "Proxy");
    if (others.some(([, value]) => value !== "" && value !== false && value !== null)) continue;
    served.set(port, { exact: root.Proxy });
  }
  return served;
}
