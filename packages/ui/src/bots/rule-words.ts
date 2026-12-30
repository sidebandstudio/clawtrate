// The words of a bot's rules (`Bot.rules`), for any screen: the Mac's and the iPhone's Permissions
// section, and the chat's row for a call they blocked. Plain text, no React and no DOM, so the phone
// takes them too. The same rule check decides which saved answers the engine blocks.
import {
  fileName,
  shownExactly,
  toolUse,
  toolWords,
  type AllowedAction,
  type Bot,
  type BotRulesChange,
  type ConnectionState,
} from "@clawtrate/core";
import {
  ASKED_BEFORE,
  cantAskWhy,
  FILE_TOOLS,
  holdsOnce,
  hooksOffLine,
  ONLY_FILES_LABEL,
  OWN,
  OWN_TOOLS,
  ownOf,
  partsOf,
  tooOldToAskLine,
  updateFirst,
} from "@clawtrate/engine/ask-words";
import { ruledOut } from "@clawtrate/engine/wire";
import { ENGINE_AGENT_NAMES } from "./words.ts";

type Rules = NonNullable<Bot["rules"]>;
type Kind = "shell" | "web" | "server" | "tool" | "builtin";

export const RULES_LABEL = "Rules";
export { ONLY_FILES_LABEL };
export const NO_RULES = "None";

/** What rules are, apart from the bot's instructions, which only ask. */
export const rulesLead = (name: string) =>
  `Clawtrate stops ${name} from doing these, whatever its instructions say. A blocked call shows in the chat.`;
export const RULES_APART = "Instructions only ask. Each rule says how well it holds.";
/** Under the choices while the engine has no tools of the bot's to offer. */
export const toolsLater = (name: string) => `${name}'s tool servers show here after its next run.`;
/** Under "Only these files". */
export const ONLY_FILES_LINE = "A folder covers what's in it. Nothing chosen: no file changes.";
/** Why a folder couldn't be read, where the app or the engine says it in words for a person. */
const UNREAD_WHY = ["Not connected to the engine.", "Another folder is still being read."];
/**
 * In place of the files to choose from, where the bot's folder couldn't be read. Any other reason
 * is left out: the engine's can be "Bot moss: EACCES.", which names a folder and the system's code.
 */
export const folderUnread = (name: string, reason: string): string => {
  const why = UNREAD_WHY.find((each) => reason.endsWith(each));
  return `Couldn't read ${name}'s folder, so there is nothing to choose from.${why ? ` ${why}` : ""}`;
};
export const folderEmpty = (name: string): string =>
  `${name}'s folder has nothing in it to choose from.`;

const kindOf = (pattern: string): Kind => {
  if (pattern === "shell" || pattern === "web") return pattern;
  if (!pattern.startsWith("mcp__")) return "builtin";
  return pattern.slice("mcp__".length).includes("__") ? "tool" : "server";
};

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

const wontRun = (name: string) => `${name} won't run while this rule is set.`;
/** Only Claude Code can be held to the files a bot may change, which is what makes a rule hold. */
const cantLimitFiles = (agent: string | null) => agent !== null && agent !== "claude";
const gotAround = (agent: string | null, name: string) =>
  `${programOf(agent)} can't limit which files ${name} changes, so this can be got around.`;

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
  if (status !== "bypassable") return wontRun(name);
  if (cantLimitFiles(agent)) return gotAround(agent, name);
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
/** Removing one read permission can leave another, and a blocking rule still applies. */
export const mayNotAskAgain = (action: AllowedAction, rules: Bot["rules"]) =>
  ruledOut(rules, action) ||
  action.kind === "read_file" ||
  action.kind === "read_folder" ||
  (action.kind === "tool" && action.tool === "Read");

export const allowedLead = (
  name: string,
  asks = true,
  decides?: string,
  ruled = false,
  uncertain = false,
) =>
  uncertain && asks && decides === undefined
    ? "Answered with Always allow. Each permission can be removed separately."
    : `Answered with Always allow. ${decides !== undefined ? allowedDecides(decides) : asks ? `Remove one and ${name} asks again.` : neverAsks(name, ruled)}`;
/** Said once one is removed. `ruled`: the bot has a rule to ask (`hasAskRule`). */
export const allowedRemoved = (
  name: string,
  asks: boolean,
  decides?: string,
  ruled = false,
  action?: AllowedAction,
  rules?: Bot["rules"],
) =>
  decides !== undefined || (action && mayNotAskAgain(action, rules))
    ? "Removed"
    : asks
      ? `${name} asks again next time`
      : `Removed. ${neverAsks(name, ruled)}`;
/** For a bot on `agent`, which decides by itself when it asks: what is allowed here doesn't count there. */
export const allowedDecides = (agent: string) =>
  `${programOf(agent)} decides by itself when it asks, whatever is on this list.`;
/** A bot with Ask before changes off, whatever is on its list. With a rule to ask, it may still ask. */
const neverAsks = (name: string, ruled: boolean) =>
  ruled
    ? `Ask before changes is off for ${name}. A rule can still make it ask.`
    : `${name} never asks: Ask before changes is off.`;
/** Whether the bot asks before each use of something, also with Ask before changes off. */
export const hasAskRule = ({ askFirst }: Pick<Bot, "askFirst">): boolean =>
  askFirst !== undefined && askFirst.length > 0;

/** Characters of a command a sentence names; Details and Rules show the whole. */
const SAID_COMMAND_CHARS = 60;

/** What an allowed action has the bot do, after its name: "runs git status", "changes notes.md". */
export function allowedDoes(action: AllowedAction): string {
  if (action.kind === "read_folder")
    return `reads files in ${shownExactly(action.path)} and its subfolders`;
  if (action.kind === "read_file") return `reads ${shownExactly(action.path)}`;
  if (action.kind === "tool" && action.tool === "Read") return "reads any file";
  if (action.kind === "file_change") return `changes ${fileName(action.path)}`;
  if (action.kind === "tool") return toolUse(action.tool).does;
  return `runs ${saidCommand(action.command)}`;
}

/** The same after "to": "run git status", "change notes.md". */
function allowedTo(action: AllowedAction): string {
  if (action.kind === "read_folder")
    return `read files in ${shownExactly(action.path)} and its subfolders`;
  if (action.kind === "read_file") return `read ${shownExactly(action.path)}`;
  if (action.kind === "tool" && action.tool === "Read") return "read any file";
  if (action.kind === "file_change") return `change ${fileName(action.path)}`;
  if (action.kind === "tool") return toolUse(action.tool).always;
  return `run ${saidCommand(action.command)}`;
}

function saidCommand(command: string): string {
  const [line = ""] = command.split("\n");
  const cut = line.length > SAID_COMMAND_CHARS || line !== command;
  return cut ? `${line.slice(0, SAID_COMMAND_CHARS).trimEnd()}…` : line;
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
  if (action.kind === "read_file")
    return { title: "Read this file only", detail: shownExactly(action.path) };
  if (action.kind === "read_folder")
    return {
      title: "Read files in this folder and its subfolders",
      detail: shownExactly(action.path),
    };
  if (action.tool === "Read") return { title: "Read any file", detail: "Every file." };
  const { always } = toolUse(action.tool);
  return {
    title: `${always.charAt(0).toUpperCase()}${always.slice(1)}`,
    detail: Object.hasOwn(TOOL_REACH, action.tool) ? TOOL_REACH[action.tool]! : "Every use of it.",
  };
}

export function allowedFileNote(rules: Bot["rules"], action: AllowedAction): string | null {
  if (action.kind !== "file_change" || !ruledOut(rules, action)) return null;
  return rules?.writeOnly !== undefined
    ? "This answer doesn’t apply while Only these files is on."
    : "This answer doesn’t apply while a file tool is turned off.";
}

/** A saved answer counts only on its original computer, even after the bot moves. */
export const allowedOnlyOn = (computer: string | undefined): string =>
  `Only on ${computer ?? "another computer"}`;

/**
 * Settings › Allowed without asking, over every bot's: with several computers, of which one, and
 * what Remove does where a row has it. With `kept`, the page also lists what a program kept, where
 * another rule may still allow the same, so it says which ones it is about. `ruled`: a bot listed has
 * Ask before changes off and a rule to ask, so whether it asks again isn't said.
 */
export const allowedPageLead = (
  computer: string | undefined,
  {
    kept = false,
    removes = true,
    ruled = false,
  }: { kept?: boolean; removes?: boolean; ruled?: boolean } = {},
): string =>
  `${computer === undefined ? "" : `On ${computer}: `}Answered with Always allow${kept ? " in Clawtrate" : ""}.${removes ? (ruled ? " Remove one to take back that answer." : " Remove one and that bot asks again.") : ""}`;
export const ALLOWED_NONE = "Nothing yet. When you answer Always allow, it shows here.";

/** Under a bot's rows, for an agent program that may keep an "always" of its own from before. */
export const keptAlwaysLine = (agent: string, name: string): string =>
  `${programOf(agent)} may also keep things you always allowed ${name} in an older Clawtrate. They aren't listed here.`;

/** Over the entries of a bot's settings file that its program kept, which are listed. */
export const keptRulesLead = (agent: string, name: string): string =>
  `Kept by ${programOf(agent)} in ${name}'s folder, from an older Clawtrate or written there by hand.`;
/** Under it, for a bot that asks before changes: only what is allowed in Clawtrate counts there. */
export const keptRulesRest = (name: string): string =>
  `These no longer count while ${name} asks before changes.`;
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
 * changes is off for them." `ruled`: they have a rule to ask, which is never said away.
 */
export function neverAskWords(
  names: readonly string[],
  ruled = false,
): {
  named: number;
  between: string[];
  after: string;
} {
  const one = names.length === 1;
  if (one && !ruled)
    return { named: 1, between: [""], after: " never asks: Ask before changes is off." };
  const named = names.length > 3 ? 2 : names.length;
  const more = names.length - named;
  return {
    named,
    between: names
      .slice(0, named)
      .map((_, at) =>
        at === 0
          ? ruled
            ? "Ask before changes is off for "
            : ""
          : at === names.length - 1
            ? " and "
            : ", ",
      ),
    after: `${more > 0 ? ` and ${more} more` : ""}${ruled ? `. A rule can still make ${one ? "it" : "them"} ask.` : " never ask: Ask before changes is off for them."}`,
  };
}

/** The iPhone's line after "Always allow"; with the computer it counts on, when that is another. */
export const alwaysAllowedLine = (
  name: string,
  action: AllowedAction,
  computer?: string,
): string => {
  const there = action.on === undefined ? "" : `On ${computer ?? "that computer"}, `;
  return `Always allowed. ${there}${name} ${allowedDoes(action)} without asking.`;
};

/**
 * The Mac's line after "Always allow", with the computer it was given on when that is another. It
 * stays in the chat after Rules takes the action back, so it says what was allowed then, never what
 * the bot may do now.
 */
export const wasAllowedLine = (name: string, action: AllowedAction, computer?: string): string => {
  const there = action.on === undefined ? "" : `On ${computer ?? "another computer"}, `;
  return `${there}${name} was allowed to ${allowedTo(action)} without asking.`;
};

// "Ask first" (`Bot.askFirst`): the tools a bot asks about before each use, beside its rules.

export const ASK_FIRST_GROUP = "Ask first";
/** The two things a tool on the Rules page can be; one that isn't listed works as usual. */
export const RULE_KINDS = {
  deny: { label: "Can't use", note: "It's turned off for this bot." },
  ask: { label: "Ask first", note: "You're asked before each use." },
} as const;
export type RuleChoiceKind = keyof typeof RULE_KINDS;

/** Where a bot asks the person something, for one that has routines. */
export const ROUTINE_WAITS = "A routine waits until you answer.";
export const askFirstLead = (name: string): string =>
  `${name} asks each time, and your yes is for that one use. ${ROUTINE_WAITS}`;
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
    hooksOff && hooksOffLine(name),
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

/** What the bot's rules make of messaging another bot, if anything: off, or asked about each time. */
export const messagingRule = ({ rules, askFirst }: Pick<Bot, "rules" | "askFirst">) => {
  const message = `${OWN}message_bot`;
  if (covers(rules?.deny ?? [], message)) return "off";
  return covers(askFirst ?? [], message) ? "asks" : null;
};

/** Whether the bot changes its apps' entries with no card, however it asks: no rule says otherwise. */
export const changesAppsUnasked = ({ rules, askFirst }: Pick<Bot, "rules" | "askFirst">): boolean =>
  !covers([...(rules?.deny ?? []), ...(askFirst ?? [])], `${OWN}change_app_records`);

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
  return `${updateFirst(pattern, now, programOf(agent), bot.worksOn !== undefined, name)} ${name} won't run until you do, or remove this rule.`;
}

/** Where the engine hasn't said how well an Ask first row holds, or is from before it says. */
export const NOT_KNOWN_YET = "Not known yet";

/**
 * How well an Ask first row holds, as the engine says it (`Bot.askStatus`), in the words of a rule's
 * status, and the line under it: what makes it hold, that nothing does, or what keeps the bot from
 * running. A row the bot can't run with has that line alone when the engine gives no status.
 */
export function askHolds(
  row: ToolLine,
  agent: string | null,
  bot: Pick<Bot, "rules" | "askStatus" | "worksOn">,
  offer: AskOffer,
  name: string,
): { word: string | null; tone: RuleTone | null; line: string | null } {
  const stops = stopsLine(row, agent, bot, offer, name);
  // The routines' tools are one row, and one that is turned off has no status.
  const status = row.patterns.map((each) => bot.askStatus?.[each]).find(Boolean);
  if (status === "not-enforced")
    return { word: statusWord(status, agent), tone: "bad", line: stops ?? wontRun(name) };
  if (stops !== null) return { word: null, tone: "bad", line: stops };
  if (status === "enforced") return { word: statusWord(status, agent), tone: "ok", line: null };
  if (status !== "bypassable") return { word: NOT_KNOWN_YET, tone: null, line: null };
  // Programs on the list count only once the engine says that asking before them works.
  const asksPrograms = ["enforced", "bypassable"].includes(bot.askStatus?.shell ?? "");
  const line = cantLimitFiles(agent)
    ? gotAround(agent, name)
    : holdsOnce(row.patterns[0]!, bot.rules, asksPrograms, name);
  return { word: statusWord(status, agent), tone: "warn", line };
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
  const why = cantAskWhy(pattern, now, programOf(agent), bot.worksOn !== undefined, name);
  // For Codex's commands it says what else asks.
  if (now === false && pattern === "shell") return why;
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
 * Why the bot can't be moved onto an agent on `computer` yet, whose Clawtrate is too old to ask about
 * the kinds `tooOld` (`WorkMachine.agents`); null when none of its Ask first list is of those.
 */
export function tooOldLine(
  { askFirst, rules, name }: Partial<Pick<Bot, "askFirst" | "rules">> & Pick<Bot, "name">,
  tooOld: readonly string[],
  computer: string,
): string | null {
  const patterns = askRows(askFirst ?? [], rules?.deny)
    .map((row) => row.patterns[0]!)
    .filter((pattern) => tooOld.includes(askKind(pattern)));
  return patterns.length === 0 ? null : tooOldToAskLine(computer, patterns, name);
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
