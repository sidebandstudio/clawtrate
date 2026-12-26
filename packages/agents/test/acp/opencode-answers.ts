// What a made-up OpenCode answers of a person's settings, as the real one does: its settings
// (`/config`) name the rules it knows first, and its agents (`/agent`) have theirs as written.

import { rulesOf, type OpenCodeRule, type OpenCodeRules } from "../../src/acp/opencode-rules.ts";

export type OpenCodeSettings = {
  permission?: OpenCodeRules | string;
  default_agent?: string | undefined;
  agent?: Record<
    string,
    { name?: string; permission?: OpenCodeRules; mode?: string; disable?: boolean }
  >;
};

/** The names its settings know, in the order it answers them. */
const KNOWN = ["read", "edit", "glob", "grep", "list", "bash", "task", "external_directory"];
KNOWN.push("todowrite", "question", "webfetch", "websearch", "lsp", "doom_loop", "skill");

const knownFirst = (rules: OpenCodeRules | string): OpenCodeRules => {
  const all = typeof rules === "string" ? { "*": rules } : rules;
  const named = KNOWN.filter((name) => name in all).map((name) => [name, all[name]!] as const);
  return { ...Object.fromEntries(named), ...all };
};

/** `/config` for these settings. */
export const configSent = <T extends OpenCodeSettings>(settings: T) => ({
  ...settings,
  ...(settings.permission !== undefined && { permission: knownFirst(settings.permission) }),
  agent: Object.fromEntries(
    Object.entries(settings.agent ?? {}).map(([name, agent]) => [
      name,
      { ...agent, ...(agent.permission && { permission: knownFirst(agent.permission) }) },
    ]),
  ),
});

export const HOME = "/people/otto";
/** The folder it cuts long output into. */
export const CUT = "/people/otto/.local/share/opencode/tool-output/*";
const DEFAULTS = rulesOf({
  "*": "allow",
  doom_loop: "ask",
  external_directory: { "*": "ask", [CUT]: "allow" },
  question: "deny",
  plan_enter: "deny",
  plan_exit: "deny",
  read: { "*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow" },
});
const OWN: Record<string, OpenCodeRule[]> = {
  build: rulesOf({ question: "allow", plan_enter: "allow" }),
  plan: rulesOf({ question: "allow", plan_exit: "allow", edit: { "*": "deny", "x.md": "allow" } }),
};

/** `/agent` for these settings, `build` first. */
export const agentsSent = ({ permission, agent = {} }: OpenCodeSettings) =>
  [...new Set(["build", "plan", ...Object.keys(agent)])].map((key) => {
    const { name = key, mode = "primary", permission: own } = agent[key] ?? {};
    const written = [...rulesOf(permission), ...rulesOf(own)].map((rule) => ({
      ...rule,
      pattern: rule.pattern.replace(/^(~(?=\/|$)|\$HOME)/u, HOME),
    }));
    const rules = [...DEFAULTS, ...(OWN[key] ?? []), ...written];
    const no = { permission: "external_directory", pattern: CUT, action: "deny" };
    const forbidden = rules.some((rule) => JSON.stringify(rule) === JSON.stringify(no));
    return {
      ...{ name, mode },
      permission: [...rules, ...(forbidden ? [] : [{ ...no, action: "allow" }])],
    };
  });
