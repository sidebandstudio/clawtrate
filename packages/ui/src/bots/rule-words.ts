// The words of a bot's rules (`Bot.rules`), for any screen: the Mac's and the iPhone's Permissions
// section, and the chat's row for a call they blocked. Plain text, no React and no DOM, so the phone
// takes them too. What a rule is about is read from its pattern as the engine reads it
// (`packages/agents/src/rules.ts`), which an app does not import.
import {
  fileName,
  toolUse,
  toolWords,
  type AllowedAction,
  type Bot,
  type BotRulesChange,
  type ConnectionState,
} from "@clawtrate/core";
import { ASK_FIRST_LABEL, ENGINE_AGENT_NAMES } from "./words.ts";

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
 * "Can't use mail", "Can't use mail to send", "Can't message another bot".
 */
export function ruleTitle(pattern: string): string {
  const own = ownOf(pattern);
  if (own) return `Can't ${decapital(own.title)}`;
  const kind = kindOf(pattern);
  if (kind === "shell") return "Can't run programs on this computer";
  if (kind === "web") return "Can't browse the web";
  if (kind === "builtin") return `Can't use ${pattern}`;
  const { server, tool } = partsOf(pattern);
  return tool === null ? `Can't use ${server}` : `Can't use ${server} to ${tool}`;
}

/** What a rule's pattern stops, as a line under its title. */
export function ruleDetail(pattern: string): string {
  const own = ownOf(pattern);
  if (own) return own.detail;
  const kind = kindOf(pattern);
  if (kind === "shell") return "Blocks commands and scripts.";
  if (kind === "web")
    return "Blocks web searches, opening pages and its other tools that go online.";
  if (kind === "builtin") return `Blocks its ${pattern} tool.`;
  const { server, tool } = partsOf(pattern);
  return tool === null ? `Blocks all of ${server}'s tools.` : `Blocks ${server}'s ${tool} tool.`;
}

/**
 * What a denied call would have done: "running programs", "using mail's send", "messaging another
 * bot". For the web rule it is the engine's `what`: "using the web", or a tool by its name, as for
 * one the engine doesn't know under either rule.
 */
function usedWords(pattern: string, what: string): string {
  const own = ownOf(pattern);
  if (own) return own.doing;
  const kind = kindOf(pattern);
  if (kind === "shell") return what.startsWith("using ") ? what : "running programs";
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
  const rows: RuleRow[] = rules.deny.flatMap((pattern) => {
    // The routines' tools are one row, removed together.
    const own = ownOf(pattern);
    const together = own ? rules.deny.filter((each) => ownOf(each) === own) : [pattern];
    if (together[0] !== pattern) return [];
    const status = rules.status.deny[pattern] ?? "not-enforced";
    return {
      key: pattern,
      title: ruleTitle(pattern),
      detail: ruleDetail(pattern),
      statusWord: statusWord(status, agent),
      tone: toneOf(status),
      hint: hintOf(rules, status, kindOf(pattern), agent, name),
      without: rest({ deny: rules.deny.filter((each) => !together.includes(each)), ...files }),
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
 * it has and each of their tools, servers first; none already set, however it was spelled. A name
 * another one goes on from is a server with two underscores in its own, and no tool.
 */
export function ruleChoices(bot: Pick<Bot, "rules" | "tools">): RuleChoice[] {
  const set = new Set((bot.rules?.deny ?? []).map(sameAs));
  const named = (bot.tools ?? []).filter((each) => {
    const kind = kindOf(each);
    return kind === "server" || kind === "tool";
  });
  const servers = [...new Set(named.map((each) => `mcp__${partsOf(each).server}`))].sort();
  const tools = named
    .filter((each) => kindOf(each) === "tool")
    .filter((each) => !named.some((other) => other.startsWith(`${each}__`)))
    .sort();
  return ["shell", "web", ...servers, ...tools]
    .filter((pattern) => !set.has(sameAs(pattern)))
    .map((pattern) => ({ pattern, title: ruleTitle(pattern), detail: ruleDetail(pattern) }));
}

/** The rules as the screen shows them, sent with a change so only that change is made. */
export const rulesSeen = (rules: Rules | undefined): BotRulesChange | null =>
  rules === undefined
    ? null
    : { deny: rules.deny, ...(rules.writeOnly && { writeOnly: rules.writeOnly }) };

/** The rules with `patterns` denied too. */
export const withRule = (rules: Rules | undefined, ...patterns: string[]): BotRulesChange => ({
  deny: [...(rules?.deny ?? []), ...patterns],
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
  // The routines' tools count once, as they are listed.
  const deny = new Map(
    Object.entries(rules.status.deny).map(([each, status]) => [ownOf(each)?.title ?? each, status]),
  );
  const statuses = [
    ...deny.values(),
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

/** Under each action of a bot allowed something on another computer: each counts only where it was. */
export const allowedOnlyOn = (computer: string | undefined): string =>
  `Only on ${computer ?? "another computer"}`;

/**
 * Settings › Allowed without asking, over every bot's: with several computers, of which one. With
 * `kept`, the page also lists what a program kept, where another rule may still allow the same, so
 * it says which ones it is about.
 */
export const allowedPageLead = (computer: string | undefined, kept = false): string =>
  `${computer === undefined ? "" : `On ${computer}: `}Answered with Always allow${kept ? " in Clawtrate" : ""}. Remove one and that bot asks again.`;
export const ALLOWED_NONE = "Nothing yet. When you answer Always allow, it shows here.";

/** Under a bot's rows, for an agent program that may keep an "always" of its own from before. */
export const keptAlwaysLine = (agent: string, name: string): string =>
  `${programOf(agent)} may also keep things you always allowed ${name} in an older Clawtrate. They aren't listed here.`;

/** Over the entries of a bot's settings file that its program kept, which are listed. */
export const keptRulesLead = (agent: string, name: string): string =>
  `Kept by ${programOf(agent)} in ${name}'s folder, from an older Clawtrate or written there by hand.`;
/** Said once one is removed. */
export const keptRuleRemoved = (name: string): string => `Removed from ${name}'s folder`;

/**
 * An entry of Claude Code's settings file as a row: in words for the kinds an older app had it keep,
 * and any other by its exact text, as what it allows would be a guess.
 */
export function keptRuleRow(rule: string): { title: string; detail: string } {
  const [, tool = "", of] = /^(\w+)(?:\((.*)\))?$/su.exec(rule) ?? [];
  // With an escape or a wildcard in it, it says more than its words would. A path is shown as written.
  const plain = of === undefined || (of.trim() !== "" && !/[*\\]/u.test(of));
  if ((tool === "Bash" || tool === "PowerShell") && of !== undefined && plain)
    return allowedRow({ kind: "command", command: of });
  if (tool === "WebSearch" && of === undefined) return allowedRow({ kind: "tool", tool });
  if (tool === "WebFetch") {
    const site = of?.startsWith("domain:") && plain ? of.slice("domain:".length).trim() : "";
    const row = allowedRow({ kind: "tool", tool });
    if (of === undefined) return row;
    if (site !== "") return { ...row, detail: `Only on ${site}.` };
  }
  if ((tool === "Read" || tool === "Glob" || tool === "Grep") && of?.trim() !== "")
    return { title: "Read files", detail: of ?? "Every file." };
  return { title: "Another rule", detail: rule };
}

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

/** The chat's line after "Always allow"; with the computer it counts on, when that is another. */
export const alwaysAllowedLine = (
  name: string,
  action: AllowedAction,
  computer?: string,
): string => {
  const there = action.on === undefined ? "" : `On ${computer ?? "that computer"}, `;
  return `Always allowed. ${there}${name} ${allowedDoes(action)} without asking.`;
};

// "Ask first" (`Bot.askFirst`): the tools a bot asks about before each use, beside its rules.

export const ASK_FIRST_GROUP = "Ask first";
/** The two things a tool on the Rules page can be; one that isn't listed works as usual. */
export const RULE_KINDS = {
  deny: { label: "Can't use", note: "It's turned off for this bot." },
  ask: { label: "Ask first", note: "You're asked before each use." },
} as const;
export type RuleChoiceKind = keyof typeof RULE_KINDS;

export const askFirstLead = (name: string): string =>
  `${name} asks each time, and your yes is for that one use. A routine waits until you answer.`;
/**
 * Behind the group's "i": that only the person answers on Claude Code, where its own hooks don't
 * run while the bot asks first about a tool it asks about, and what asking doesn't cover. Null for
 * neither.
 */
export function askFirstAround(
  { rules, askFirst = [] }: Pick<Bot, "rules" | "askFirst">,
  agent: string | null,
  name: string,
): string | null {
  const deny = rules?.deny ?? [];
  const hooksOff =
    agent === "claude" &&
    askRows(askFirst, deny).some(({ patterns }) => askKind(patterns[0]!) !== "own");
  const lines = [
    hooksOff &&
      `Hooks you set up in Claude Code don't run for ${name} while it asks first, so only you can answer.`,
    deny.includes("shell")
      ? null
      : askFirst.includes("shell")
        ? "A connected tool that runs programs has a row of its own."
        : `If ${name} can run programs on this computer, it may do the same thing another way.`,
  ].filter((line) => typeof line === "string");
  return lines.length === 0 ? null : lines.join(" ");
}
/** On a card that was asked because its tool is on the list. */
export const askedByRule = (name: string): string => `${name} asks before each use of this.`;

/** What a bot can be made to ask about now: the engine's own tools by name, and connected ones. */
export type AskOffer = {
  tools: readonly string[];
  connected: NonNullable<Bot["canAsk"]>["connected"];
  shellAndWeb?: NonNullable<Bot["canAsk"]>["shellAndWeb"];
  /** What its program can be asked about (`AskKind`): the engine's own tools, connected ones, … */
  held: readonly string[];
};
/**
 * The engine's own tools (`all`) but those the bot can't be asked about. A list with no word on what
 * can go on it, as for a viewer that can't change it, is only shown. Undefined where there is neither.
 */
export function askOffer(
  { askFirst, canAsk }: Pick<Bot, "askFirst" | "canAsk">,
  agent: string | null,
  all: ConnectionState["askFirst"],
): AskOffer | undefined {
  const held = all === undefined || agent === null ? EITHER : (all.on[agent] ?? []);
  if (canAsk === undefined) return askFirst && { tools: [], connected: false, held };
  const { without = [], ...rest } = canAsk;
  return { tools: (all?.tools ?? []).filter((tool) => !without.includes(tool)), ...rest, held };
}
/**
 * A tool a bot asks about is the engine's own, or one its program asks about: a connected one,
 * running programs or the web (`ConnectionState.askFirst`).
 */
const EITHER = ["own", "connected"];
const askKind = (pattern: string) =>
  pattern.startsWith(OWN)
    ? "own"
    : pattern === "shell" || pattern === "web"
      ? pattern
      : "connected";
/** Whether `pattern`, which its program asks about, can go on the list now. */
function canNow(
  pattern: string,
  { connected, shellAndWeb, held }: AskOffer,
): AskOffer["connected"] {
  const kind = askKind(pattern);
  if (connected !== true || kind === "connected") return connected;
  // shortcut: an engine from before them is taken as the one the bot works on, which it is unless
  // the bot works on yet another computer; tell the two apart if that comes up.
  return held.includes(kind) ? (shellAndWeb ?? true) : "needs-update-there";
}
/** Programs and the web in a line on asking before them, in the words of the chat's rows. */
const ASKED_BEFORE: Readonly<Record<string, string>> = {
  shell: "running programs",
  web: "using the web",
};
/** What a line on why `pattern` can't be asked about names: "can't ask before running programs". */
const askedBefore = (pattern: string): string =>
  ASKED_BEFORE[pattern] ?? "each use of a connected tool";

type OwnTool = {
  tools: readonly string[];
  title: string;
  detail: string;
  /** "Codex can't ask before …" */
  doing: string;
};
const OWN = "mcp__clawtrate__";
const COMMANDS_APART = "Only Clawtrate's own tool for it, not commands.";
/** The engine's own tools, as a person says them; the routines' six are one. */
const OWN_TOOLS: readonly OwnTool[] = [
  {
    tools: ["message_bot"],
    title: "Message another bot",
    detail: "Starts a task with that bot.",
    doing: "messaging another bot",
  },
  {
    tools: ["start_task"],
    title: "Start a task",
    detail: "A new task of its own.",
    doing: "starting a task",
  },
  {
    tools: ["make_bot"],
    title: "Make a bot",
    detail: "A new bot with a job of its own.",
    doing: "making a bot",
  },
  {
    tools: [
      "schedule_check_in",
      "pause_routine",
      "resume_routine",
      "change_routine_schedule",
      "change_routine_message",
      "remove_routine",
    ],
    title: "Change routines",
    detail: "Makes, changes, pauses, resumes or removes one.",
    doing: "changing routines",
  },
  {
    tools: ["send_file"],
    title: "Send you a file",
    detail: "A file from its folder, in the chat.",
    doing: "sending you a file",
  },
  {
    tools: ["send_to_t3_thread"],
    title: "Send to a T3 Code thread",
    detail: COMMANDS_APART,
    doing: "sending to a T3 Code thread",
  },
  {
    tools: ["start_t3_thread"],
    title: "Start a T3 Code thread",
    detail: COMMANDS_APART,
    doing: "starting a T3 Code thread",
  },
];

/** The engine's own tool `pattern` is one of, or undefined for any other. */
const ownOf = (pattern: string): OwnTool | undefined =>
  pattern.startsWith(OWN)
    ? OWN_TOOLS.find((each) => each.tools.includes(pattern.slice(OWN.length)))
    : undefined;

const decapital = (text: string) => `${text.charAt(0).toLowerCase()}${text.slice(1)}`;

/** What one line of the page is about: a tool, a whole server, or the routines' tools together. */
export type ToolLine = {
  key: string;
  title: string;
  /** Null where the title says it all. */
  detail: string | null;
  patterns: string[];
  /** Whether this bot can be asked about it. */
  asks: boolean;
};

/**
 * Whether `list` has `pattern` or the whole server it is on, however either is spelled: a server
 * takes in each of its tools.
 */
const covers = (list: readonly string[], pattern: string): boolean =>
  list.some(
    (each) =>
      sameAs(each) === sameAs(pattern) ||
      (kindOf(pattern) === "tool" && sameAs(each) === sameAs(`mcp__${partsOf(pattern).server}`)),
  );

/** A tool by what it does: "Message another bot", "Use mail to send"; `deny` is what is off. */
function toolLine(pattern: string, deny: readonly string[]): Omit<ToolLine, "patterns" | "asks"> {
  const own = ownOf(pattern);
  if (own) return { key: own.title, title: own.title, detail: own.detail };
  const kind = kindOf(pattern);
  if (kind === "shell")
    return {
      key: pattern,
      title: "Run programs on this computer",
      detail: "Commands and scripts.",
    };
  if (kind === "web")
    return {
      key: pattern,
      title: "Browse the web",
      detail: "Searches, pages and other online tools.",
    };
  if (kind === "builtin") return { key: pattern, title: `Use ${pattern}`, detail: null };
  const { server, tool } = partsOf(pattern);
  if (tool !== null) return { key: pattern, title: `Use ${server} to ${tool}`, detail: null };
  // One that is off is no part of it.
  const rest = deny.some((each) => kindOf(each) === "tool" && covers([pattern], each));
  return {
    key: pattern,
    title: `Use ${server}`,
    detail: `${rest ? `${server}'s other` : `All of ${server}'s`} tools, new ones too.`,
  };
}

/**
 * The bot's Ask first list as lines, in the order it was set. What its rules turn off isn't in it:
 * the engine goes by them first. The routines' tools are one line, there while any of them is left,
 * and it takes them all off the list. One a program held to `held` can't be asked about says so in
 * `asks`.
 */
export function askRows(
  askFirst: readonly string[],
  deny: readonly string[] = [],
  held: readonly string[] = EITHER,
): ToolLine[] {
  const rows = new Map<string, ToolLine>();
  for (const pattern of askFirst) {
    if (covers(deny, pattern)) continue;
    const line = toolLine(pattern, deny);
    if (rows.has(line.key)) continue;
    const own = ownOf(pattern);
    const patterns = own ? askFirst.filter((each) => ownOf(each) === own) : [pattern];
    rows.set(line.key, { ...line, patterns, asks: held.includes(askKind(pattern)) });
  }
  return [...rows.values()];
}

/** Under a row of the list the bot's program can't be asked about, which keeps the bot from running. */
export function stopsLine(
  { asks, patterns }: ToolLine,
  agent: string | null,
  bot: Pick<Bot, "worksOn">,
  offer: AskOffer,
  name: string,
): string | null {
  if (!asks)
    return `${programOf(agent)} can't ask before this. ${name} won't run until you remove it.`;
  const pattern = patterns[0]!;
  const now = askKind(pattern) === "own" || canNow(pattern, offer);
  if (typeof now === "boolean") return null;
  return `${updateFirst(pattern, now, agent, bot, name)} ${name} won't run until you do, or remove this rule.`;
}

/**
 * Under an Ask first row its program asks about, while the bot may change any file: what makes it
 * hold, as `hintOf` says of a rule. Null once it holds, and for Clawtrate's own tools.
 */
export function askHoldsLine(
  { patterns }: ToolLine,
  { rules, askFirst = [] }: Pick<Bot, "rules" | "askFirst">,
  name: string,
): string | null {
  const pattern = patterns[0]!;
  const deny = rules?.deny ?? [];
  const writesHeld =
    rules?.writeOnly !== undefined || FILE_TOOLS.every((tool) => deny.includes(tool));
  if (askKind(pattern) === "own" || writesHeld) return null;
  const shellHeld = pattern === "shell" || deny.includes("shell") || askFirst.includes("shell");
  return `Holds once ${name} has ${ONLY_FILES_LABEL}${shellHeld ? "" : " and asks before running programs"}.`;
}

/** What to update before `pattern` can be asked about, and where. */
function updateFirst(
  pattern: string,
  connected: "needs-update" | "needs-update-there",
  agent: string | null,
  bot: Pick<Bot, "worksOn">,
  name: string,
): string {
  const there = ` on the computer ${name} works on`;
  const what =
    connected === "needs-update-there"
      ? `Clawtrate${there}`
      : `${programOf(agent)}${bot.worksOn === undefined ? "" : there}`;
  return `To be asked before ${askedBefore(pattern)}, update ${what}.`;
}

/**
 * What a person can put on the page: what `ruleChoices` offers on a program that can be held to
 * rules, and the engine's own tools the bot is given; each with whether it can be asked about.
 * Nothing that is on either list, by itself or with its whole server.
 */
export function toolChoices(
  bot: Pick<Bot, "rules" | "tools" | "askFirst">,
  agent: string | null,
  offer: AskOffer,
  t3Code: boolean,
): ToolLine[] {
  const deny = bot.rules?.deny ?? [];
  const listed = [...deny, ...(bot.askFirst ?? [])];
  const own = OWN_TOOLS.flatMap((each) => {
    const patterns = each.tools
      .filter((tool) => offer.tools.includes(tool) && (t3Code || !tool.includes("_t3_")))
      .map((tool) => `${OWN}${tool}`);
    if (patterns.length === 0 || patterns.some((pattern) => covers(listed, pattern))) return [];
    return [{ ...toolLine(patterns[0]!, deny), patterns, asks: true }];
  });
  const rest =
    agent !== null && RULES_AGENTS.includes(agent)
      ? ruleChoices(bot)
          .filter(({ pattern }) => !covers(listed, pattern))
          .map(({ pattern }) => ({
            ...toolLine(pattern, deny),
            patterns: [pattern],
            asks:
              canNow(pattern, offer) === true &&
              (!pattern.startsWith("mcp__") || nameable(pattern, bot.tools ?? [])),
          }))
      : [];
  const connected = rest.filter((each) => each.key.startsWith("mcp__"));
  return [...rest.filter((each) => !connected.includes(each)), ...own, ...connected];
}

/**
 * Whether a connected tool, or its whole server, can be named to ask about. A server is known only
 * by its tools' names, cut at the first two underscores: one with two in its own name can't be.
 */
const nameable = (pattern: string, tools: readonly string[]): boolean =>
  kindOf(pattern) === "tool" ||
  !tools.some(
    (each) =>
      each.startsWith(`${pattern}__`) && each.slice(pattern.length + "__".length).includes("__"),
  );

/**
 * What of the bot's Ask first list `line` takes in: taken off it as the line is added to either
 * list, so no tool is on both, or twice.
 */
export const takenIn = (line: ToolLine, askFirst: readonly string[]): string[] =>
  askFirst.filter((each) => covers(line.patterns, each));

/** Under the choice, why a connected tool, programs or the web can only be turned off for this bot. */
export function cantAskNote(
  line: ToolLine | undefined,
  agent: string | null,
  bot: Pick<Bot, "worksOn">,
  offer: AskOffer,
  name: string,
): string | null {
  const pattern = line?.patterns[0];
  if (!line || line.asks || pattern === undefined) return null;
  const now = canNow(pattern, offer);
  if (now === true) return null;
  const cant = `${programOf(agent)} can't ask before ${askedBefore(pattern)}.`;
  // Codex asks before commands only all at once, as it asks before changes.
  if (now === false && pattern === "shell")
    return `${cant} With ${ASK_FIRST_LABEL} on, it asks before a command that changes something.`;
  const why = now === false ? cant : updateFirst(pattern, now, agent, bot, name);
  const kind = kindOf(pattern);
  const what = kind === "tool" ? "the tool" : kind === "server" ? "its whole server" : "it";
  return `${why} You can turn ${what} off instead.`;
}

/**
 * Before a bot moves to `agent`, that it can't be held to the bot's list; null when it can. `on` is
 * what each program can be asked about (`ConnectionState.askFirst`). What the bot's rules turn off
 * stops nothing.
 */
export function moveLine(
  { askFirst, rules }: Pick<Bot, "askFirst" | "rules">,
  agent: string | null,
  on: Readonly<Record<string, readonly string[]>>,
  name: string,
): string | null {
  const held = (agent !== null && on[agent]) || [];
  const lost = askRows(askFirst ?? [], rules?.deny, held).filter(({ asks }) => !asks);
  if (lost.length === 0) return null;
  const words = lost.map(
    ({ patterns }) =>
      ownOf(patterns[0]!)?.doing ?? ASKED_BEFORE[patterns[0]!] ?? toolWords(patterns[0]!),
  );
  const what =
    words.length > 2 ? `${words.length} of ${name}'s Ask first tools` : words.join(" or ");
  return `${programOf(agent)} can't ask before ${what}. ${name} won't run until you change that in ${RULES_LABEL}.`;
}

/**
 * Under the bot's Always allow list, while running programs or the web is on its Ask first list:
 * that wins, and what is on this one is kept for once it's off. Null where neither takes any in.
 */
export function allowedAskedLine(
  { askFirst, allowed = [], rules }: Pick<Bot, "askFirst" | "allowed" | "rules">,
  name: string,
): string | null {
  const rows = askRows(askFirst ?? [], rules?.deny);
  const takes = (key: string, what: string, taken: (action: AllowedAction) => boolean) => {
    const row = rows.find((each) => each.key === key);
    return row && allowed.some(taken)
      ? `While ${row.title} is on ${ASK_FIRST_GROUP}, ${name} asks before the ${what} here too. Remove that rule and they're allowed again.`
      : [];
  };
  const lines = [
    takes("shell", "commands", ({ kind }) => kind === "command"),
    // shortcut: only searches and pages count, not another tool that goes online; have the engine
    // mark those once one is allowed for good.
    takes(
      "web",
      "web searches and pages",
      (action) => action.kind === "tool" && Object.hasOwn(TOOL_REACH, action.tool),
    ),
  ].flat();
  return lines.length === 0 ? null : lines.join(" ");
}

/** The Permissions row's value with the list counted too: "2 rules, enforced · 3 ask first". */
export function pageSummary(
  { rules, askFirst }: Pick<Bot, "rules" | "askFirst">,
  held?: readonly string[],
): string {
  const asks = askRows(askFirst ?? [], rules?.deny, held).length;
  if (asks === 0) return rulesSummary(rules);
  return `${rules === undefined ? "" : `${rulesSummary(rules)} · `}${asks} ask first`;
}
