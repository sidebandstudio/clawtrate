// Reduce settings to what the person should know before bringing a bot over. Never retain a
// provider, a tool name or a value we didn't understand, even in the intermediate policy.
type Limit =
  | "read"
  | "allowed"
  | "denied"
  | "sandbox"
  | "readOnly"
  | "noWorkspace"
  | "ask"
  | "askSome"
  | "commands"
  | "noCommands"
  | "unknown";

type Settings = Record<string, unknown>;
const profile = (value: unknown): Limit | null | undefined => {
  switch (value) {
    case undefined:
      return undefined;
    case "full":
      return null;
    case "minimal":
    case "coding":
    case "messaging":
      return "allowed";
    default:
      return "unknown";
  }
};

function toolsOf({ allow, deny }: Settings, limits: Set<Limit>, provider = false) {
  for (const [key, list] of Object.entries({ allow, deny })) {
    if (list === undefined) continue;
    if (!Array.isArray(list) || !list.every((item) => typeof item === "string" && item.trim())) {
      limits.add("unknown");
      continue;
    }
    if (!list.length) continue;
    if (key === "allow") {
      if (!list.includes("*"))
        limits.add(!provider && list.every((tool) => tool === "read") ? "read" : "allowed");
    } else {
      if (!provider && list.includes("exec")) limits.add("noCommands");
      if (provider || list.some((tool) => tool !== "exec")) limits.add("denied");
    }
  }
}

/** A missing setting inherits. An explicit unrestricted value clears the default. */
export function policyOf(tools: unknown, sandbox: unknown) {
  const limits = new Set<Limit>();
  const fields = (value: unknown): Settings => {
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Settings;
    if (value !== undefined) limits.add("unknown");
    return {};
  };
  const setting = (
    value: unknown,
    choices: Record<string, Limit | null>,
  ): Limit | null | undefined =>
    value === undefined
      ? undefined
      : typeof value === "string" && Object.hasOwn(choices, value)
        ? choices[value]
        : "unknown";

  const all = fields(tools);
  toolsOf(all, limits);
  for (const value of Object.values(fields(all.byProvider))) {
    const policy = fields(value);
    if (!("allow" in policy || "deny" in policy || "profile" in policy || "alsoAllow" in policy))
      limits.add("unknown");
    const kind = profile(policy.profile);
    if (kind) limits.add(kind);
    toolsOf(policy, limits, true);
  }
  const inside = fields(all.sandbox).tools;
  const confined = new Set<Limit>();
  toolsOf(fields(inside), confined);
  const box = fields(sandbox);
  const exec = fields(all.exec);
  return {
    limits,
    profile: profile(all.profile),
    confined: inside === undefined ? undefined : confined,
    sandbox: setting(box.mode, { off: null, all: "sandbox", "non-main": "sandbox" }),
    access: setting(box.workspaceAccess, { rw: null, ro: "readOnly", none: "noWorkspace" }),
    host: setting(exec.host, { auto: null, gateway: null, node: null, sandbox: "sandbox" }),
    mode: setting(exec.mode, {
      full: null,
      deny: "noCommands",
      allowlist: "commands",
      ask: "askSome",
      auto: "commands",
    }),
    ask: setting(exec.ask, { off: null, always: "ask", "on-miss": "askSome" }),
    security: setting(exec.security, { full: null, deny: "noCommands", allowlist: "commands" }),
  };
}

export type Policy = ReturnType<typeof policyOf>;

export function limitsOf(defaults?: Policy, own?: Policy): Limit[] {
  // Global and per-bot tool lists both apply. Profiles and sandbox settings can be replaced.
  const limits = new Set<Limit>(defaults?.limits);
  for (const kind of own?.limits ?? []) limits.add(kind);
  const take = (kind: Limit | null | undefined) => {
    if (kind) limits.add(kind);
  };
  const value = (key: Exclude<keyof Policy, "limits" | "confined">) =>
    own?.[key] === undefined ? defaults?.[key] : own[key];
  take(value("profile"));
  const sandbox = value("sandbox");
  take(sandbox);
  take(value("host"));
  if (sandbox !== null || value("host") === "sandbox") {
    take(value("access"));
    for (const kind of own?.confined ?? defaults?.confined ?? []) take(kind);
  }
  // An agent's saved mode replaces the older pair of command settings, and vice versa.
  if (own?.mode !== undefined) take(own.mode);
  else if (own?.ask !== undefined || own?.security !== undefined || defaults?.mode === undefined) {
    take(value("security"));
    take(value("ask"));
  } else take(defaults.mode);
  if (limits.has("read")) limits.delete("allowed");
  if (limits.has("noCommands")) {
    limits.delete("commands");
    limits.delete("ask");
    limits.delete("askSome");
  }
  return [...limits];
}
