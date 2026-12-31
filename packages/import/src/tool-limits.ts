// Reduce settings to what the person should know before bringing a bot over. Never retain a
// provider, a tool name or a value we didn't understand, even in the intermediate policy.
type Limit =
  | "read"
  | "allowed"
  | "denied"
  | "sandbox"
  | "someChats"
  | "folderOnly"
  | "included"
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

const included = (value: unknown) =>
  value !== null && typeof value === "object" && Object.hasOwn(value, "$include");

const commands = new Set(["exec", "bash", "group:runtime", "*"]);
function toolList(list: unknown, allow: boolean, provider = false): Limit[] | undefined {
  if (list === undefined || included(list)) return undefined;
  if (!Array.isArray(list) || !list.every((item) => typeof item === "string" && item.trim()))
    return ["unknown"];
  if (!list.length) return [];
  if (allow) {
    if (list.includes("*")) return [];
    return [!provider && list.every((tool) => tool === "read") ? "read" : "allowed"];
  }
  if (provider || !list.some((tool) => commands.has(tool))) return ["denied"];
  return list.some((tool) => !commands.has(tool)) ? ["noCommands", "denied"] : ["noCommands"];
}

// Only look for the directive in the settings already read. Never follow it.
function includesFile(...pending: unknown[]) {
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    if (included(value)) return true;
    for (const child of Object.values(value)) pending.push(child);
  }
  return false;
}

/** A missing setting inherits. An explicit unrestricted value clears the default. */
export function policyOf(tools: unknown, sandbox: unknown, ...parents: Settings[]) {
  const limits = new Set<Limit>();
  if (parents.some(included) || includesFile(tools, sandbox)) limits.add("included");
  const fields = (value: unknown): Settings => {
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Settings;
    if (value !== undefined) limits.add("unknown");
    return {};
  };
  const setting = (
    value: unknown,
    choices: Record<string, Limit | null>,
  ): Limit | null | undefined =>
    value === undefined || included(value)
      ? undefined
      : typeof value === "string" && Object.hasOwn(choices, value)
        ? choices[value]
        : "unknown";

  const addTools = ({ allow, deny }: Settings, provider = false) => {
    for (const kind of toolList(allow, true, provider) ?? []) limits.add(kind);
    for (const kind of toolList(deny, false, provider) ?? []) limits.add(kind);
  };
  const all = fields(tools);
  addTools(all);
  if (Object.hasOwn(all, "gatewayPolicy")) limits.add("unknown");
  for (const [key, value] of Object.entries(fields(all.byProvider))) {
    if (key === "$include") continue;
    const policy = fields(value);
    if (policy.exec !== undefined) {
      if (!included(policy.exec) && fields(policy.exec).mode !== "full") limits.add("unknown");
    } else if (
      !["allow", "deny", "profile", "alsoAllow", "$include"].some((name) =>
        Object.hasOwn(policy, name),
      )
    ) {
      limits.add("unknown");
    }
    const kind = profile(policy.profile);
    if (kind) limits.add(kind);
    addTools(policy, true);
  }
  const inside = fields(fields(all.sandbox).tools);
  const box = fields(sandbox);
  const folder = fields(all.fs).workspaceOnly;
  let folderOnly: Limit | null | undefined;
  if (typeof folder === "boolean") folderOnly = folder ? "folderOnly" : null;
  else if (folder !== undefined && !included(folder)) folderOnly = "unknown";
  const exec = fields(all.exec);
  // A saved mode sets both fields. A bot may then replace just one of them.
  const mode = included(exec.mode) ? undefined : exec.mode;
  const checks = mode === "ask" || mode === "auto";
  const security = mode === undefined ? exec.security : checks ? "allowlist" : mode;
  const ask = mode === undefined ? exec.ask : checks ? "on-miss" : "off";
  // Code written into a command is asked about whatever the mode says.
  const strict = exec.strictInlineEval;
  let inline: Limit | null | undefined;
  if (typeof strict === "boolean") inline = strict ? "askSome" : null;
  else if (strict !== undefined && !included(strict)) inline = "unknown";
  return {
    limits,
    profile: profile(all.profile),
    folder: folderOnly,
    allow: toolList(inside.allow, true),
    deny: toolList(inside.deny, false),
    sandbox: setting(box.mode, { off: null, all: "sandbox", "non-main": "someChats" }),
    access: setting(box.workspaceAccess, { rw: null, ro: "readOnly", none: "noWorkspace" }),
    host: setting(exec.host, { auto: null, gateway: null, node: null, sandbox: "sandbox" }),
    ask: setting(ask, { off: null, always: "ask", "on-miss": "askSome" }),
    security: setting(security, { full: null, deny: "noCommands", allowlist: "commands" }),
    inline,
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
  const value = (key: Exclude<keyof Policy, "limits" | "allow" | "deny">) =>
    own?.[key] === undefined ? defaults?.[key] : own[key];
  take(value("profile"));
  take(value("folder"));
  const sandbox = value("sandbox");
  const host = value("host");
  take(sandbox);
  take(host);
  if (sandbox || host === "sandbox") {
    const access = value("access");
    take(access === undefined && sandbox !== "unknown" ? "noWorkspace" : access);
    for (const kind of own?.allow ?? defaults?.allow ?? []) take(kind);
    for (const kind of own?.deny ?? defaults?.deny ?? []) take(kind);
  }
  const security = value("security");
  const ask = value("ask");
  // On a miss only matters with a list. A command outside the list can then be approved.
  if (security === "commands" && (ask === "askSome" || ask === "ask")) take(ask);
  else {
    take(security);
    if (ask !== "askSome") take(ask);
  }
  take(value("inline"));
  if (limits.has("ask")) limits.delete("askSome");
  if (limits.has("read")) limits.delete("allowed");
  if (limits.has("noCommands")) {
    limits.delete("commands");
    limits.delete("ask");
    limits.delete("askSome");
  }
  return [...limits];
}
