// A bot's rules: what the system stops it from doing, whatever its instructions or the agent's
// own settings say. A rule only ever denies; it never puts a question to the person. This file
// imports nothing, so an app can read rules and their status without Node; the checks against
// real paths are in `rule-check.ts`.

/**
 * A bot's rules, set by a person with `bot.update` and kept in the engine's record alone.
 * `deny` names what the bot may not use: `shell` (running commands), `web` (searching and fetching
 * pages), `mcp__<server>` (every tool of a tool server), `mcp__<server>__<tool>` (one of them), or
 * one of the agent program's own tools by its name, such as `Write`. `writeOnly`, when given, is
 * the only files the bot may change, as paths in its folder; a folder takes in what is below it.
 */
export interface BotRules {
  readonly deny: readonly string[];
  readonly writeOnly?: readonly string[];
}

/** What a rule is about, as each agent program enforces it or not. */
export type RuleKind = "shell" | "web" | "server" | "tool" | "builtin" | "write-only";

/**
 * `enforced`: the agent program cannot get past it. `bypassable`: enforced, but there is a way
 * around it: the shell is allowed, and a command can reach a site or write a file all the same; or
 * the bot may write any file, and a bot that can change any file can change what its agent program
 * runs next time (its user settings, a shell's startup file). `not-enforced`: this agent program
 * has no way for the engine to hold it, so the bot's turns do not run while it is set.
 */
export type RuleStatus = "enforced" | "bypassable" | "not-enforced";

export interface RuleStatuses {
  /** By each pattern of `deny`. */
  readonly deny: Readonly<Record<string, RuleStatus>>;
  readonly writeOnly?: RuleStatus;
}

const ALL: readonly RuleKind[] = ["shell", "web", "server", "tool", "builtin", "write-only"];

/**
 * What each agent program's adapter enforces. Claude Code: its hook before each tool, which runs
 * in every mode, sub-agents' tools included. Codex: only settings it reads at start, which turn its
 * shell, its web search or a whole tool server off; it has no hook the engine can answer per call.
 */
export const RULES_ENFORCED: Readonly<Record<string, readonly RuleKind[]>> = {
  claude: ALL,
  codex: ["shell", "web", "server"],
};

/** At most this many patterns, and this many `writeOnly` paths, are kept. */
export const RULES_MAX = 64;
/** The longest pattern or path taken. */
export const RULE_MAX_CHARS = 512;

// A server's name holds no `__`, which is where its tool's name starts.
const NAME = "[A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*";
const PATTERN = new RegExp(
  `^(?:mcp__${NAME}(?:__[A-Za-z0-9_.-]+)?|(?!mcp__)[A-Za-z][A-Za-z0-9_]*)$`,
  "u",
);

/** Whether `name` is something `deny` takes: what a tool report is kept to. */
export const isRulePattern = (name: string): boolean =>
  name.length <= RULE_MAX_CHARS && PATTERN.test(name);

/** The most tool names an agent's report keeps for a bot. */
export const TOOLS_MAX = 256;

/** What `pattern` is about. */
export function ruleKind(pattern: string): RuleKind {
  if (pattern === "shell") return "shell";
  if (pattern === "web") return "web";
  if (!pattern.startsWith("mcp__")) return "builtin";
  return pattern.slice("mcp__".length).includes("__") ? "tool" : "server";
}

/** A tool server's name and, for a one-tool rule, the tool's, from an `mcp__` pattern. */
export function serverOf(pattern: string): { server: string; tool?: string } {
  const rest = pattern.slice("mcp__".length);
  const at = rest.indexOf("__");
  return at === -1 ? { server: rest } : { server: rest.slice(0, at), tool: rest.slice(at + 2) };
}

/**
 * `value` as a bot's rules: null when it sets none (null, or nothing denied and no `writeOnly`),
 * or why it is refused. A `writeOnly` path is relative to the bot's folder and never leaves it.
 */
export function checkRules(value: unknown): BotRules | null | { refused: string } {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) return { refused: RULES_SHAPE };
  const { deny = [], writeOnly, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || !isList(deny)) return { refused: RULES_SHAPE };
  if (writeOnly !== undefined && !isList(writeOnly)) return { refused: RULES_SHAPE };
  const bad = deny.find((pattern) => !isRulePattern(pattern));
  if (bad !== undefined) return { refused: `"${bad}" is not a tool a bot can be denied.` };
  const outside = writeOnly?.find((path) => !isInFolder(path));
  if (outside !== undefined) return { refused: `"${outside}" is not a path in the bot's folder.` };
  const denied = [...new Set(deny)];
  if (denied.length === 0 && writeOnly === undefined) return null;
  return {
    deny: denied,
    ...(writeOnly === undefined ? {} : { writeOnly: [...new Set(writeOnly)] }),
  };
}

const RULES_SHAPE = `A bot's rules are { deny, writeOnly }: lists of at most ${RULES_MAX} names.`;

const isList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= RULES_MAX &&
  value.every((each) => typeof each === "string" && each !== "" && each.length <= RULE_MAX_CHARS);

/** Relative, with no `..` part and no control character, on either system's spelling. */
function isInFolder(path: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(path)) return false;
  if (/^[\\/]/u.test(path) || /^[A-Za-z]:/u.test(path)) return false;
  return path.split(/[\\/]/u).every((part) => part !== "..");
}

/** Claude Code's tools that write a file, as `rule-check.ts` reads their paths. */
export const FILE_TOOLS: readonly string[] = ["Write", "Edit", "MultiEdit", "NotebookEdit"];

/**
 * Each rule's status on an agent program that enforces the kinds `enforced`. Nothing is
 * `enforced` while the bot may write any file: neither `writeOnly` nor a denial of every file tool
 * holds its writes, so it could change what its program runs next time, its shell back on included.
 * Past that, only `shell` is `enforced` while the shell is allowed.
 */
export function ruleStatuses(rules: BotRules, enforced: readonly RuleKind[]): RuleStatuses {
  const shellHeld = enforced.includes("shell") && rules.deny.includes("shell");
  const writesHeld =
    (enforced.includes("write-only") && rules.writeOnly !== undefined) ||
    (enforced.includes("builtin") && FILE_TOOLS.every((tool) => rules.deny.includes(tool)));
  const status = (kind: RuleKind): RuleStatus =>
    !enforced.includes(kind)
      ? "not-enforced"
      : writesHeld && (kind === "shell" || shellHeld)
        ? "enforced"
        : "bypassable";
  return {
    deny: Object.fromEntries(rules.deny.map((pattern) => [pattern, status(ruleKind(pattern))])),
    ...(rules.writeOnly === undefined ? {} : { writeOnly: status("write-only") }),
  };
}

/** The rules of `rules` an agent program that enforces `enforced` cannot hold, in plain words. */
export function unenforced(rules: BotRules, enforced: readonly RuleKind[]): string[] {
  const { deny, writeOnly } = ruleStatuses(rules, enforced);
  return [
    ...Object.entries(deny).flatMap(([pattern, status]) =>
      status === "not-enforced" ? [deniedWords(pattern)] : [],
    ),
    ...(writeOnly === "not-enforced" ? ["changing only some files"] : []),
  ];
}

/** What the agent program calls running a command, as Claude Code names its tools. */
export const SHELL_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell", "Monitor"]);
/** What it calls reaching the web. */
export const WEB_TOOLS: ReadonlySet<string> = new Set(["WebFetch", "WebSearch"]);

/** The pattern of `deny` that refuses the tool `tool`, by Claude Code's name for it, or none. */
export function denyingRule(deny: readonly string[], tool: string): string | undefined {
  return deny.find((pattern) => {
    switch (ruleKind(pattern)) {
      case "shell":
        return SHELL_TOOLS.has(tool);
      case "web":
        return WEB_TOOLS.has(tool);
      case "server":
        return tool.startsWith(`${pattern}__`);
      default:
        return tool === pattern;
    }
  });
}

/** What a pattern denies, in plain words: "running commands", "using mail's send". */
export function deniedWords(pattern: string): string {
  const kind = ruleKind(pattern);
  if (kind === "shell") return "running commands";
  if (kind === "web") return "using the web";
  if (kind === "builtin") return `using ${pattern}`;
  const { server, tool } = serverOf(pattern);
  return tool === undefined ? `using ${server}` : `using ${server}'s ${tool}`;
}

/** What the agent is told of a refused call. */
export const refusalText = (words: string): string => `Not allowed for this bot: ${words}.`;

/**
 * A call the rules refused: `what` it would have done, in plain words, and the `rule` that
 * refused it, as the person set it ("no mcp__mail__send", "only habits.md"). The chat's row for it
 * says both; it is never a card and never asks.
 */
export interface Blocked {
  readonly what: string;
  readonly rule: string;
}

/** The rule of a denied pattern, as a row names it. */
export const denyRule = (pattern: string): string => `no ${pattern}`;

/**
 * One action a person answered "Always allow" for, kept by the engine for that bot: a command by
 * its exact text, a change of one file by its exact path, or a built-in tool by name. The engine
 * lets that action through without asking, and no other; the bot's rules still win over it.
 */
export type AllowedAction =
  | { readonly kind: "command"; readonly command: string }
  | { readonly kind: "file_change"; readonly path: string }
  | { readonly kind: "tool"; readonly tool: string };

/** Each agent's option that allows a call once: Claude Code's, Codex's and Codex's older one. */
export const ALLOW_ONCE: ReadonlySet<string> = new Set(["allow_once", "accept", "approved"]);

/** At most this many allowed actions are kept for a bot. */
export const ALLOWED_MAX = 64;
/** The longest command, path or tool name kept. */
export const ALLOWED_MAX_CHARS = 4096;
/** The most the whole list may take as JSON, as a bot's rules do: an app keeps no more. */
export const ALLOWED_LIST_CHARS = 16_384;

/**
 * The action an approval's `action` names, as one to allow for good, or none: only where its
 * agent's adapter marked it `exact`, a change of one file, and the text short enough to keep.
 */
export function allowedOf(
  action:
    | {
        readonly kind: string;
        readonly exact?: true;
        readonly command?: string;
        readonly paths?: readonly string[];
        readonly tool?: string;
      }
    | undefined,
): AllowedAction | undefined {
  // Older adapters marked connector names exact. A name says nothing about the next recipient or message.
  if (action?.exact !== true || action.tool?.startsWith("mcp__")) return undefined;
  const allowed: AllowedAction | undefined =
    action.kind === "command" && action.command
      ? { kind: "command", command: action.command }
      : action.kind === "file_change" && action.paths?.length === 1 && action.paths[0]
        ? { kind: "file_change", path: action.paths[0] }
        : action.kind === "tool" && action.tool
          ? { kind: "tool", tool: action.tool }
          : undefined;
  return allowed !== undefined && allowedText(allowed).length <= ALLOWED_MAX_CHARS
    ? allowed
    : undefined;
}

/** The command, path or tool name of an allowed action. */
export const allowedText = (allowed: AllowedAction): string =>
  allowed.kind === "command"
    ? allowed.command
    : allowed.kind === "file_change"
      ? allowed.path
      : allowed.tool;

export const sameAllowed = (a: AllowedAction, b: AllowedAction): boolean =>
  a.kind === b.kind && allowedText(a) === allowedText(b);

/**
 * Whether the bot's rules hold an allowed action back: a command while the shell is denied, a tool
 * its rules deny, and any file change while its writes are limited or a file tool is denied. A
 * standing answer never gets past a rule.
 */
export function ruledOut(rules: BotRules | null | undefined, allowed: AllowedAction): boolean {
  if (rules == null) return false;
  if (allowed.kind === "command") return denyingRule(rules.deny, "Bash") !== undefined;
  if (allowed.kind === "tool") return denyingRule(rules.deny, allowed.tool) !== undefined;
  return rules.writeOnly !== undefined || FILE_TOOLS.some((tool) => rules.deny.includes(tool));
}

/**
 * `value` as a bot's allowed actions after a person's `bot.update`: only ones `current` holds, as
 * the list only grows by "Always allow"; or why it is refused.
 */
export function checkAllowed(
  value: unknown,
  current: readonly AllowedAction[],
): AllowedAction[] | { refused: string } {
  if (!Array.isArray(value) || value.length > ALLOWED_MAX) return { refused: ALLOWED_SHAPE };
  const kept: AllowedAction[] = [];
  for (const entry of value) {
    const found = current.find(
      (each) =>
        typeof entry === "object" &&
        entry !== null &&
        each.kind === (entry as Record<string, unknown>).kind &&
        allowedText(each) === allowedText(entry as AllowedAction),
    );
    if (found === undefined) return { refused: NOT_ALLOWED_YET };
    if (!kept.some((each) => sameAllowed(each, found))) kept.push(found);
  }
  return kept;
}

const ALLOWED_SHAPE = `A bot's allowed actions are a list of at most ${ALLOWED_MAX}.`;
const NOT_ALLOWED_YET = "Only an action answered with Always allow can be on the list.";
