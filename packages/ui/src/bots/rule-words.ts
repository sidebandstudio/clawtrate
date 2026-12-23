// The words of a bot's rules (`Bot.rules`), for any screen: the Mac's and the iPhone's Permissions
// section, and the chat's row for a call they blocked. Plain text, no React and no DOM, so the phone
// takes them too. What a rule is about is read from its pattern as the engine reads it
// (`packages/agents/src/rules.ts`), which an app does not import.
import {
  fileName,
  toolUse,
  type AllowedAction,
  type Bot,
  type BotRulesChange,
} from "@clawtrate/core";
import { ENGINE_AGENT_NAMES } from "./words.ts";

type Rules = NonNullable<Bot["rules"]>;
type Kind = "shell" | "web" | "server" | "tool" | "builtin";

export const RULES_LABEL = "Rules";
export const ONLY_FILES_LABEL = "Only these files";
export const NO_RULES = "None";

/** What rules are, apart from the bot's instructions, which only ask. */
export const rulesLead = (name: string) =>
  `Clawtrate stops ${name} from doing these, whatever its instructions say. A blocked call shows in the chat.`;
export const RULES_APART = "Instructions only ask. Rules are enforced.";
/** Under the choices while the engine has no tools of the bot's to offer. */
export const toolsLater = (name: string) => `${name}'s tool servers show here after its next run.`;
/** Under "Only these files". */
export const ONLY_FILES_LINE = "A folder covers what's in it. Nothing chosen: no file changes.";

const kindOf = (pattern: string): Kind => {
  if (pattern === "shell" || pattern === "web") return pattern;
  if (!pattern.startsWith("mcp__")) return "builtin";
  return pattern.slice("mcp__".length).includes("__") ? "tool" : "server";
};

/** A tool server's name and, for one tool, the tool's, with its underscores as spaces. */
function partsOf(pattern: string): { server: string; tool: string | null } {
  const rest = pattern.slice("mcp__".length);
  const at = rest.indexOf("__");
  const server = at === -1 ? rest : rest.slice(0, at);
  return { server, tool: at === -1 ? null : rest.slice(at + 2).replaceAll("_", " ") };
}

/**
 * A rule as a person reads it, by what the bot can't do: "Can't run programs on this computer",
 * "Can't use mail", "Can't use mail to send".
 */
export function ruleTitle(pattern: string): string {
  const kind = kindOf(pattern);
  if (kind === "shell") return "Can't run programs on this computer";
  if (kind === "web") return "Can't browse the web";
  if (kind === "builtin") return `Can't use ${pattern}`;
  const { server, tool } = partsOf(pattern);
  return tool === null ? `Can't use ${server}` : `Can't use ${server} to ${tool}`;
}

/** What a rule's pattern stops, as a line under its title. */
export function ruleDetail(pattern: string): string {
  const kind = kindOf(pattern);
  if (kind === "shell") return "Blocks commands and scripts.";
  if (kind === "web")
    return "Blocks web searches, opening pages and its other tools that go online.";
  if (kind === "builtin") return `Blocks its ${pattern} tool.`;
  const { server, tool } = partsOf(pattern);
  return tool === null ? `Blocks all of ${server}'s tools.` : `Blocks ${server}'s ${tool} tool.`;
}

/**
 * What a denied call would have done: "running programs", "using mail's send". For the web rule it
 * is the engine's `what`: "using the web", or a tool the engine doesn't know, by its name.
 */
function usedWords(pattern: string, what: string): string {
  const kind = kindOf(pattern);
  if (kind === "shell") return "running programs";
  if (kind === "web") return what;
  if (kind === "builtin") return `using ${pattern}`;
  const { server, tool } = partsOf(pattern);
  return tool === null ? `using ${server}` : `using ${server}'s ${tool}`;
}

/** "habits.md, notes" for the files a bot may change; none chosen is no file changes. */
export const onlyFilesValue = (paths: readonly string[]): string =>
  paths.length === 0 ? "No file changes" : paths.join(", ");

/**
 * The chat's row for a blocked call, from the engine's line: what it would have done and the rule,
 * each in plain words. A rule the engine names by pattern ("no mcp__mail__send") is read back into
 * the words the settings show; another (a `writeOnly` one) is the engine's, as it gave it.
 */
export function blockedWords(what: string, rule: string): string {
  const pattern = rule.startsWith("no ") ? rule.slice(3) : null;
  if (pattern !== null && /^[A-Za-z][\w.-]*$/u.test(pattern))
    return `Blocked: ${usedWords(pattern, what)}. Rule: ${ruleTitle(pattern)}.`;
  const named = rule.startsWith("only ") ? `${ONLY_FILES_LABEL}: ${rule.slice(5)}` : rule;
  return `Blocked: ${what}. Rule: ${named.charAt(0).toUpperCase()}${named.slice(1)}.`;
}

/** Claude Code's tools that write a file: denying all of them holds the bot's writes too. */
const FILE_TOOLS = ["Write", "Edit", "MultiEdit", "NotebookEdit"];

export type RuleTone = "ok" | "warn" | "bad";

/** One rule as a screen lists it, with what the rules would be without it. */
export type RuleRow = {
  key: string;
  title: string;
  detail: string;
  statusWord: string;
  tone: RuleTone;
  /** How to make it hold, or what holding it costs; null when it is enforced. */
  hint: string | null;
  /** The rules once it is removed: null for none left. */
  without: BotRulesChange | null;
};

// The agents the engine can hold some rule on: the keys of `RULES_ENFORCED` in
// `packages/agents/src/rules.ts`, which the apps can't import.
export const RULES_AGENTS: readonly string[] = ["claude", "codex"];

/**
 * Whether a bot's settings show its Rules row: on an agent that can hold a rule, or wherever the
 * bot already has rules, which keep it from running there until removed, or actions it may do
 * without asking.
 */
export const rulesOffered = (bot: Pick<Bot, "rules" | "allowed">, agent: string | null): boolean =>
  (agent !== null && RULES_AGENTS.includes(agent)) ||
  bot.rules !== undefined ||
  bot.allowed !== undefined;

const programOf = (agent: string | null) =>
  (agent === null ? undefined : ENGINE_AGENT_NAMES[agent]) ?? "this agent";

/**
 * A rule's status in a word: "Enforced", "Bypassable", or "Not enforced on Codex" for `agent`,
 * the bot's agent program (`claude`, `codex`).
 */
export function statusWord(status: string, agent: string | null): string {
  if (status === "enforced") return "Enforced";
  if (status === "bypassable") return "Bypassable";
  return `Not enforced on ${programOf(agent)}`;
}

const toneOf = (status: string): RuleTone =>
  status === "enforced" ? "ok" : status === "bypassable" ? "warn" : "bad";

/**
 * One line on how to make a bypassable rule hold, steering to "Only these files" and no shell,
 * which is what makes rules hold; for one its program can't hold, that the bot doesn't run.
 */
function hintOf(
  rules: Rules,
  status: string,
  kind: Kind | "files",
  agent: string | null,
  name: string,
) {
  if (status === "enforced") return null;
  if (status !== "bypassable") return `${name} won't run while this rule is set.`;
  // Only Claude Code can be held to the files a bot may change.
  if (agent !== null && agent !== "claude")
    return `${programOf(agent)} can't limit which files ${name} changes, so this can be got around.`;
  const writesHeld =
    rules.writeOnly !== undefined || FILE_TOOLS.every((tool) => rules.deny.includes(tool));
  const shellHeld = rules.deny.includes("shell");
  if (!writesHeld)
    return kind === "shell" || shellHeld
      ? `Holds once ${name} has ${ONLY_FILES_LABEL}.`
      : `Holds once ${name} has ${ONLY_FILES_LABEL} and can't run programs.`;
  return shellHeld ? null : `Holds once ${name} can't run programs too.`;
}

/** The bot's rules as rows, in the order they were set, its files last. */
export function ruleRows(rules: Rules | undefined, agent: string | null, name: string): RuleRow[] {
  if (rules === undefined) return [];
  const rest = (change: BotRulesChange): BotRulesChange | null =>
    change.deny.length === 0 && change.writeOnly === undefined ? null : change;
  const files = rules.writeOnly === undefined ? {} : { writeOnly: [...rules.writeOnly] };
  const rows: RuleRow[] = rules.deny.map((pattern) => {
    const status = rules.status.deny[pattern] ?? "not-enforced";
    return {
      key: pattern,
      title: ruleTitle(pattern),
      detail: ruleDetail(pattern),
      statusWord: statusWord(status, agent),
      tone: toneOf(status),
      hint: hintOf(rules, status, kindOf(pattern), agent, name),
      without: rest({ deny: rules.deny.filter((each) => each !== pattern), ...files }),
    };
  });
  if (rules.writeOnly === undefined) return rows;
  const status = rules.status.writeOnly ?? "not-enforced";
  return [
    ...rows,
    {
      key: "write-only",
      title: ONLY_FILES_LABEL,
      detail: onlyFilesValue(rules.writeOnly),
      statusWord: statusWord(status, agent),
      tone: toneOf(status),
      hint: hintOf(rules, status, "files", agent, name),
      without: rest({ deny: [...rules.deny] }),
    },
  ];
}

export type RuleChoice = { pattern: string; title: string; detail: string };

/** A tool server or tool in the one spelling the engine compares it in (`serverForm`). */
const formOf = (pattern: string): string =>
  pattern.startsWith("mcp__") ? pattern.replace(/[^A-Za-z0-9_]/gu, "_").toLowerCase() : pattern;

/** A rule by what it is about and its one spelling: a server's never stands for a tool's. */
const sameAs = (pattern: string): string => `${kindOf(pattern)} ${formOf(pattern)}`;

/**
 * What a person can add: programs and the web always, then each tool server the bot's agent said
 * it has and each of their tools, servers first; none already set, however it was spelled.
 */
export function ruleChoices(bot: Pick<Bot, "rules" | "tools">): RuleChoice[] {
  const set = new Set((bot.rules?.deny ?? []).map(sameAs));
  const named = (bot.tools ?? []).filter((each) => {
    const kind = kindOf(each);
    return kind === "server" || kind === "tool";
  });
  const servers = [...new Set(named.map((each) => `mcp__${partsOf(each).server}`))].sort();
  const tools = named.filter((each) => kindOf(each) === "tool").sort();
  return ["shell", "web", ...servers, ...tools]
    .filter((pattern) => !set.has(sameAs(pattern)))
    .map((pattern) => ({ pattern, title: ruleTitle(pattern), detail: ruleDetail(pattern) }));
}

/** The rules as the screen shows them, sent with a change so only that change is made. */
export const rulesSeen = (rules: Rules | undefined): BotRulesChange | null =>
  rules === undefined
    ? null
    : { deny: rules.deny, ...(rules.writeOnly && { writeOnly: rules.writeOnly }) };

/** The rules with `pattern` denied too. */
export const withRule = (rules: Rules | undefined, pattern: string): BotRulesChange => ({
  deny: [...(rules?.deny ?? []), pattern],
  ...(rules?.writeOnly === undefined ? {} : { writeOnly: [...rules.writeOnly] }),
});

/** The rules with only `paths` changeable. */
export const withOnlyFiles = (
  rules: Rules | undefined,
  paths: readonly string[],
): BotRulesChange => ({
  deny: [...(rules?.deny ?? [])],
  writeOnly: [...paths],
});

/** The Permissions row's value: "None", or how many rules and whether any can be got around. */
export function rulesSummary(rules: Rules | undefined): string {
  if (rules === undefined) return NO_RULES;
  const statuses = [
    ...Object.values(rules.status.deny),
    ...(rules.status.writeOnly === undefined ? [] : [rules.status.writeOnly]),
  ];
  const count = statuses.length === 1 ? "1 rule" : `${statuses.length} rules`;
  if (statuses.every((each) => each === "enforced")) return `${count}, enforced`;
  return statuses.includes("not-enforced") ? `${count}, not all enforced` : `${count}, bypassable`;
}

/** Under the rules, what the bot does without asking. */
export const ALLOWED_LABEL = "Allowed without asking";
export const allowedLead = (name: string, asks = true) =>
  `You answered Always allow for these. ${asks ? `Remove one and ${name} asks again.` : neverAsks(name)}`;
/** Said once one is removed. */
export const allowedRemoved = (name: string, asks: boolean) =>
  asks ? `${name} asks again next time` : `Removed. ${neverAsks(name)}`;
/** A bot with Ask before changes off, whatever is on its list. */
const neverAsks = (name: string) => `${name} never asks: Ask before changes is off.`;

/** Characters of a command a sentence names; Details and Rules show the whole. */
const SAID_COMMAND_CHARS = 60;

/** What an allowed action has the bot do, after its name: "runs git status", "changes notes.md". */
export function allowedDoes(action: AllowedAction): string {
  if (action.kind === "file_change") return `changes ${fileName(action.path)}`;
  if (action.kind === "tool") return toolUse(action.tool).does;
  const [line = ""] = action.command.split("\n");
  const cut = line.length > SAID_COMMAND_CHARS || line !== action.command;
  return `runs ${cut ? `${line.slice(0, SAID_COMMAND_CHARS).trimEnd()}…` : line}`;
}

/** How far a tool allowed for good goes, under its row's title. */
const TOOL_REACH: Readonly<Record<string, string>> = {
  WebSearch: "Every search.",
  WebFetch: "Every site.",
};

/**
 * An allowed action as Rules lists it: "Run a command" over its text, "Change notes.md" over its
 * path, "Search the web" over how far that goes.
 */
export function allowedRow(action: AllowedAction): { title: string; detail: string } {
  if (action.kind === "command") return { title: "Run a command", detail: action.command };
  if (action.kind === "file_change")
    return { title: `Change ${fileName(action.path)}`, detail: action.path };
  const { always } = toolUse(action.tool);
  return {
    title: `${always.charAt(0).toUpperCase()}${always.slice(1)}`,
    detail: Object.hasOwn(TOOL_REACH, action.tool) ? TOOL_REACH[action.tool]! : "Every use of it.",
  };
}

/** Settings › Allowed without asking, over every bot's: with several computers, of which one. */
export const allowedPageLead = (computer: string | undefined): string =>
  `${computer === undefined ? "" : `On ${computer}: `}Answered with Always allow. Remove one and that bot asks again.`;
export const ALLOWED_NONE = "Nothing yet. When you answer Always allow, it shows here.";

/** Under a bot's rows, for an agent program that may keep an "always" of its own from before. */
export const keptAlwaysLine = (agent: string, name: string): string =>
  `${programOf(agent)} may also keep things you always allowed ${name} in an older Clawtrate. They aren't listed here.`;

/** The row of a bot that may use the computer it is on: "Use this Mac", or only "See this Mac". */
export const macRowTitle = (computer: string, level?: "control" | "view"): string =>
  `${level === "view" ? "See" : "Use"} ${computer}`;

/**
 * The line for bots with Ask before changes off, whose names a screen draws as links: how many are
 * named, what stands before each, and what follows the last. "Pip and Otto never ask: Ask before
 * changes is off for them."
 */
export function neverAskWords(names: readonly string[]): {
  named: number;
  between: string[];
  after: string;
} {
  if (names.length === 1)
    return { named: 1, between: [""], after: " never asks: Ask before changes is off." };
  const named = names.length > 3 ? 2 : names.length;
  const more = names.length - named;
  return {
    named,
    between: names
      .slice(0, named)
      .map((_, at) => (at === 0 ? "" : at === names.length - 1 ? " and " : ", ")),
    after: `${more > 0 ? ` and ${more} more` : ""} never ask: Ask before changes is off for them.`,
  };
}

/** The chat's line after "Always allow". */
export const alwaysAllowedLine = (name: string, action: AllowedAction): string =>
  `Always allowed. ${name} ${allowedDoes(action)} without asking.`;
