// A bot's rules: what the system stops it from doing, whatever its instructions or the agent's
// own settings say. A rule only ever denies; the tools a bot asks about first are a list of their
// own beside the rules (`checkAskFirst`), which only ever adds a question. This file
// imports nothing, so an app can read rules and their status without Node; the checks against
// real paths are in `rule-check.ts`.

/**
 * A bot's rules, set by a person with `bot.update` and kept in the engine's record alone.
 * `deny` names what the bot may not use: `shell` (running commands), `web` (its agent program's own
 * tools that go online), `mcp__<server>` (every tool of a tool server), `mcp__<server>__<tool>`
 * (one of them), or one of the agent program's own tools by its name, such as `Write`. `writeOnly`,
 * when given, is the only files the bot may change, as paths in its folder; a folder takes in what
 * is below it.
 */
export interface BotRules {
  readonly deny: readonly string[];
  readonly writeOnly?: readonly string[];
}

/** The name each program knows the engine's own tool server by. */
export const TOOL_SERVER_NAME = "clawtrate";

/** What a rule is about, as each agent program enforces it or not. */
export type RuleKind = "shell" | "web" | "server" | "tool" | "builtin" | "write-only";

/**
 * `enforced`: the agent program cannot get past it. `bypassable`: enforced, but there is a way
 * around it: the shell is allowed, and a command can reach a site or write a file all the same; or
 * the bot may write any file, and a bot that can change any file can change what its agent program
 * runs next time (its user settings, a shell's startup file). `not-enforced`: this agent program
 * has no way for the engine to hold it, and the engine doesn't hold it itself (`heldByEngine`), so
 * the bot's turns do not run while it is set.
 */
export type RuleStatus = "enforced" | "bypassable" | "not-enforced";

export interface RuleStatuses {
  /** By each pattern of `deny`. */
  readonly deny: Readonly<Record<string, RuleStatus>>;
  readonly writeOnly?: RuleStatus;
}

/** Of a tool a bot asks about first; `unknown` while its program hasn't said whether it asks. */
export type AskStatus = RuleStatus | "unknown";
/** By each pattern of the bot's `askFirst` that its rules leave it to use. */
export type AskStatuses = Readonly<Record<string, AskStatus>>;

const ALL: readonly RuleKind[] = ["shell", "web", "server", "tool", "builtin", "write-only"];

/**
 * What each agent program's adapter enforces. Claude Code: its hook before each tool, which runs
 * in every mode, sub-agents' tools included. Codex: only settings it reads at start, which turn its
 * shell, its web search, a whole tool server or one of its tools off; the hook it calls for a bot that
 * asks before changes holds no rule.
 * A rule about the engine's own tools is held on every program, listed here or not (`heldByEngine`).
 */
export const RULES_ENFORCED: Readonly<Record<string, readonly RuleKind[]>> = {
  claude: ALL,
  codex: ["shell", "web", "server", "tool"],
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
 * Whether the engine itself holds the rule `pattern`, whatever program the bot runs on: it is about
 * the engine's own tools, each call of which the engine checks before it does anything. Only by the
 * engine's server's exact name: spelled another way, it can be about another server too, which only
 * the program could hold it for.
 */
export const heldByEngine = (pattern: string): boolean =>
  pattern.startsWith("mcp__") && serverOf(pattern).server === TOOL_SERVER_NAME;

/** The engine's own tools a bot can be made to ask about before each use. */
export const ASK_FIRST_TOOLS: readonly string[] = [
  "message_bot",
  "start_task",
  "send_to_t3_thread",
  "start_t3_thread",
  "make_bot",
  "send_file",
  "schedule_check_in",
  "pause_routine",
  "resume_routine",
  "change_routine_schedule",
  "change_routine_message",
  "remove_routine",
];

/**
 * A tool a bot asks about first: one of `ASK_FIRST_TOOLS`, or one its agent program asks about: a
 * connected server or its tool (`connected`), running commands (`shell`) or going online (`web`).
 */
export type AskKind = "own" | "connected" | "shell" | "web";

/**
 * Which of them a bot on each agent program can be held to ask about. The engine asks about its own
 * tools as a call comes to it, on a program that waits for the answer. Of the rest only Claude
 * Code's are asked about, by the hook it calls before each tool is used. Codex calls one only for a
 * bot that asks before changes. Its approval policy decides by itself which commands and tool calls
 * ask, and its web search never does, so it can only turn them off.
 */
export const ASKS_HELD: Readonly<Record<string, readonly AskKind[]>> = {
  claude: ["own", "connected", "shell", "web"],
  codex: ["own"],
  opencode: ["own"],
};

/**
 * The same, with what its adapter says where the bot works (`AgentCapabilities.askFirst`): all but
 * the engine's own are asked about by the adapter, so only by one that says it does. One on an
 * engine from before commands and the web could go on the list asks about connected tools alone.
 */
export const asksHeld = (
  agent: string,
  says: { readonly askFirst?: boolean; readonly asksShellAndWeb?: boolean } = {
    askFirst: true,
    asksShellAndWeb: true,
  },
): AskKind[] =>
  (ASKS_HELD[agent] ?? []).filter(
    (kind) =>
      kind === "own" ||
      (says.askFirst === true && (kind === "connected" || says.asksShellAndWeb === true)),
  );

/** Which kind `pattern` of a bot's Ask first list is. */
export const askKindOf = (pattern: string): AskKind =>
  heldByEngine(pattern) ? "own" : pattern === "shell" || pattern === "web" ? pattern : "connected";

/**
 * `value` as the tools a bot asks about before each use, none for null, or why it is refused: each
 * `mcp__clawtrate__<tool>` for one of `ASK_FIRST_TOOLS`, `mcp__<server>` or
 * `mcp__<server>__<tool>` for a connected one, `shell` or `web`.
 */
export function checkAskFirst(value: unknown): string[] | { refused: string } {
  if (value === null) return [];
  if (!isList(value))
    return { refused: `The tools a bot asks about are a list of at most ${RULES_MAX} names.` };
  const bad = value.find((pattern) => {
    if (pattern === "shell" || pattern === "web") return false;
    if (!isRulePattern(pattern) || !pattern.startsWith("mcp__")) return true;
    const { server, tool = "" } = serverOf(pattern);
    // Its server's name spelled another way could be about another server too.
    return heldByEngine(pattern)
      ? !ASK_FIRST_TOOLS.includes(tool)
      : serverForm(server) === serverForm(TOOL_SERVER_NAME);
  });
  return bad === undefined
    ? [...new Set(value)]
    : { refused: `"${bad}" is not a tool a bot can ask about before each use.` };
}

/** Those of `askFirst` that aren't of the kinds `held`, in plain words: "asking before using mail". */
export const notAsked = (askFirst: readonly string[], held: readonly AskKind[] = []): string[] =>
  askFirst
    .filter((pattern) => !held.includes(askKindOf(pattern)))
    .map((pattern) => `asking before ${deniedWords(pattern)}`);

/**
 * Whether the program of a bot on `agent` runs with the person's own settings alone, and none of the
 * bot's folder: Codex, with any rule the engine doesn't hold itself or while the bot `asks` before
 * changes. Codex then doesn't load the folder's `AGENTS.md` either, so the engine gives the bot its
 * text.
 */
export const ownSettingsOnly = (
  agent: string,
  rules: BotRules | undefined,
  asks: boolean,
): boolean =>
  agent === "codex" && (asks || rules?.deny.some((pattern) => !heldByEngine(pattern)) === true);

/**
 * The one form a tool server's name, a rule about one or a tool of one is compared in: as Codex
 * starts the names of its tools, with each character but a letter, a digit or `_` as `_`, and in
 * one case.
 */
export const serverForm = (name: string): string =>
  `mcp__${name
    .replace(/^mcp__/u, "")
    .replace(/[^A-Za-z0-9_]/gu, "_")
    .toLowerCase()}`;

/** Whether `name` is a tool server as `ToolsEvent.unheld` names one, whether or not `deny` takes it. */
export const isServerForm = (name: string): boolean =>
  name.length <= RULE_MAX_CHARS && /^mcp__[A-Za-z0-9_-]+$/u.test(name);

/**
 * Whether the rule `pattern` is about the tool server `name` on Codex, however either is spelled:
 * its tools' names start as the rule does, so `mcp__my` is about `my__docs` too.
 */
export const isAboutServer = (pattern: string, name: string): boolean =>
  ruleKind(pattern) === "server" && `${serverForm(name)}__`.startsWith(`${serverForm(pattern)}__`);

/**
 * Whether a program that turns off a whole server by its name can be held to a rule for `name`:
 * the rule can be written, and is about no other of `servers`.
 */
export function canTurnOff(name: string, servers: readonly string[]): boolean {
  const pattern = `mcp__${name}`;
  return (
    isRulePattern(pattern) &&
    ruleKind(pattern) === "server" &&
    servers.every((each) => each === name || !isAboutServer(pattern, each))
  );
}

/**
 * What the one-tool rule `pattern` calls its tool, if that is one of the tool server `name`,
 * however either is spelled: `mcp__my__docs__read` can be `docs__read` on `my` or `read` on
 * `my__docs`.
 */
export function toolOn(pattern: string, name: string): string | undefined {
  const start = `${serverForm(name)}__`;
  const isOn = ruleKind(pattern) === "tool" && serverForm(pattern).startsWith(start);
  return isOn && pattern.length > start.length ? pattern.slice(start.length) : undefined;
}

/** Whether the one-tool rule `pattern` is about the tool `tool` of the tool server `name`. */
export const isAboutTool = (pattern: string, name: string, tool: string): boolean =>
  ruleKind(pattern) === "tool" &&
  serverForm(pattern) === serverForm(`${serverForm(name)}__${tool}`);

/** `canTurnOff` for one tool of `name`: the server is one a rule can name, and the only one meant. */
export const canTurnOffTool = (
  pattern: string,
  name: string,
  servers: readonly string[],
): boolean =>
  canTurnOff(name, servers) &&
  servers.every((each) => each === name || toolOn(pattern, each) === undefined);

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

/** Whether `rules` keep the shell off, and the bot to files it was given, on such a program. */
const limitsHeld = (rules: BotRules, enforced: readonly RuleKind[]) => ({
  shellHeld: enforced.includes("shell") && rules.deny.includes("shell"),
  writesHeld:
    (enforced.includes("write-only") && rules.writeOnly !== undefined) ||
    (enforced.includes("builtin") && FILE_TOOLS.every((tool) => rules.deny.includes(tool))),
});

/**
 * Each rule's status on an agent program that enforces the kinds `enforced`, less the tool servers
 * `unheld` and the tools `unheldTools` (`ToolsEvent`); one the engine holds itself is held on each.
 * Nothing is `enforced` while the bot may write any file: neither `writeOnly` nor a denial of every
 * file tool holds its writes, so it could change what its program runs next time, its shell back on
 * included. Past that, only `shell` is `enforced` while the shell is allowed.
 */
export function ruleStatuses(
  rules: BotRules,
  enforced: readonly RuleKind[],
  unheld: readonly string[] = [],
  unheldTools: readonly string[] = [],
): RuleStatuses {
  const { shellHeld, writesHeld } = limitsHeld(rules, enforced);
  const status = (kind: RuleKind, own = false): RuleStatus =>
    !own && !enforced.includes(kind)
      ? "not-enforced"
      : writesHeld && (kind === "shell" || shellHeld)
        ? "enforced"
        : "bypassable";
  const isUnheld = (pattern: string) =>
    unheld.some((each) => isAboutServer(pattern, each)) ||
    (ruleKind(pattern) === "tool" &&
      !heldByEngine(pattern) &&
      (unheldTools.includes(serverForm(pattern)) ||
        unheld.some((each) => toolOn(pattern, each) !== undefined)));
  return {
    deny: Object.fromEntries(
      rules.deny.map((pattern) => [
        pattern,
        isUnheld(pattern) ? "not-enforced" : status(ruleKind(pattern), heldByEngine(pattern)),
      ]),
    ),
    ...(rules.writeOnly === undefined ? {} : { writeOnly: status("write-only") }),
  };
}

/**
 * How well asking before each tool of `askFirst` holds, by the measure of `ruleStatuses`: with the
 * bot's writes held, and the shell denied or asked about too. `asks` says whether each kind is
 * asked about where the bot works, "unknown" while that hasn't been said.
 */
export function askStatuses(
  askFirst: readonly string[],
  rules: BotRules | null | undefined,
  enforced: readonly RuleKind[],
  asks: (kind: AskKind) => boolean | "unknown",
): AskStatuses {
  const { shellHeld, writesHeld } = limitsHeld(rules ?? { deny: [] }, enforced);
  const left = leftToAsk(askFirst, rules?.deny ?? []);
  const shell = shellHeld || (left.includes("shell") && asks("shell"));
  const status = (kind: AskKind): AskStatus => {
    const asked = asks(kind);
    if (asked === "unknown") return asked;
    if (!asked) return "not-enforced";
    if (!writesHeld) return "bypassable";
    if (kind === "shell" || shell === true) return "enforced";
    return shell === "unknown" ? shell : "bypassable";
  };
  return Object.fromEntries(left.map((pattern) => [pattern, status(askKindOf(pattern))]));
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

/** Why a bot does not run: `program` can't hold the rules `cannot` names, in plain words. */
export const notHeldLine = (program: string, cannot: readonly string[]): string =>
  `This bot's rules are not enforced on ${program}: ${cannot.join(", ")}. ` +
  "Change its rules or what it runs on.";

/** The same, when `program` could not be asked whether it can hold them. */
export const notCheckedLine = (program: string, rules: readonly string[]): string =>
  `This bot's rules can't be checked on ${program}: ${rules.join(", ")}. ` +
  "Try again, or change its rules or what it runs on.";

/**
 * The agent's program can't be held to the bot's rules, found as its session opened or ran. Its
 * message is the line for the person; `unheld` has the patterns the program can't hold, none when
 * it could not be asked.
 */
export class RulesNotHeldError extends Error {
  override readonly name = "RulesNotHeldError";
  readonly unheld: readonly string[];

  constructor(line: string, unheld: readonly string[] = []) {
    super(line);
    this.unheld = unheld;
  }
}

/** What the agent program calls running a command, as Claude Code names its tools. */
export const SHELL_TOOLS: ReadonlySet<string> = new Set(["Bash", "PowerShell", "Monitor"]);
/**
 * Its tools that go online, whatever they are asked: to a site, or to a service that keeps, shares
 * or runs something for the person. First the ones the SDK's `BUILTIN_TOOL_NAMES` lists, then the
 * ones only the program and its tools reference name. `Workflow` and `REPL` run a script that can
 * start or call something the hook doesn't see, and `Config` can connect the session to the service.
 */
export const WEB_TOOLS: ReadonlySet<string> = new Set([
  "Artifact",
  "ClaudeDesign",
  "ListAgents",
  "Projects",
  "PushNotification",
  "ReadNotifications",
  "RemoteTrigger",
  "SendUserFile",
  "ShareOnboardingGuide",
  "WebFetch",
  "WebSearch",
  "Workflow",
  "propose_skills",
  "ArtifactCheck",
  "ArtifactComments",
  "ArtifactData",
  "CodeHost",
  "Config",
  "DesignSync",
  "ListConnectors",
  "ListPlugins",
  "ListSkills",
  "REPL",
  "SavePlugin",
  "SearchMcpRegistry",
  "SearchPlugins",
  "SearchSkills",
  "SendFile",
  "SendToProject",
  "SendToProjectContext",
  "SuggestConnectors",
  "SuggestPluginInstall",
  "SuggestSkills",
]);
/** What the names of its browser's tools, and of its cloud sessions' tools, start with. */
const ONLINE_SERVERS = ["mcp__claude-in-chrome__", "mcp__claude-code-remote__"];

type ToolInput = Readonly<Record<string, unknown>>;

/** A helper runs on this machine, in its folder or a worktree; anywhere else is online. */
const startsElsewhere = ({ isolation }: ToolInput) => isolation != null && isolation !== "worktree";
/** The bot's own conversation and its helpers' ids. A name may be another session's, anywhere. */
const OWN_HELPER = /^(?:main|a[0-9a-f]{16})$/u;

/** Its tools that go online only for some calls, by whether one with this input does. */
export const SOMETIMES_ONLINE: ReadonlyMap<string, (input: ToolInput) => boolean> = new Map([
  ["Agent", startsElsewhere],
  // What `Agent` was called before.
  ["Task", startsElsewhere],
  ["Monitor", ({ ws }: ToolInput) => ws != null],
  ["SendMessage", ({ to }: ToolInput) => typeof to !== "string" || !OWN_HELPER.test(to)],
  // Its files are uploaded, for the person to open on another device. `Brief` was its name before.
  ["SendUserMessage", ({ attachments }: ToolInput) => attachments != null],
  ["Brief", ({ attachments }: ToolInput) => attachments != null],
]);

/**
 * Its tools that stay on the machine. `Bash` and `PowerShell` are the shell's rule instead. The
 * tools that read a tool server's resources sit here, as only that server's rule is about them
 * (`resourceRule`). Making a worktree may fetch from the repository's own remote, as a command can.
 */
export const LOCAL_TOOLS: ReadonlySet<string> = new Set([
  "AgentOutputTool",
  "AskUserQuestion",
  "Bash",
  "BashOutputTool",
  "CronCreate",
  "CronDelete",
  "CronList",
  "DeferredToolPlaceholder",
  "Edit",
  "EndConversation",
  "EnterPlanMode",
  "EnterWorktree",
  "ExitPlanMode",
  "ExitWorktree",
  "Glob",
  "Grep",
  "KillShell",
  "LSP",
  "ListMcpResourcesTool",
  "McpEvents",
  "MultiEdit",
  "NotebookEdit",
  "OfferChromeSetup",
  "PowerShell",
  "ProposeGoal",
  "Read",
  "ReadMcpResourceDirTool",
  "ReadMcpResourceTool",
  "RefreshMcpTools",
  "ReportFindings",
  "ScheduleWakeup",
  "SendFeedback",
  "SetGoal",
  "ShowOnboardingRolePicker",
  "Skill",
  "StructuredOutput",
  "SubagentHandback",
  "TaskCreate",
  "TaskGet",
  "TaskList",
  "TaskOutput",
  "TaskStop",
  "TaskUpdate",
  "TeamCreate",
  "TeamDelete",
  "TodoWrite",
  "ToolSearch",
  "WaitForMcpServers",
  "Write",
]);

/** Whether a call of `tool` with `input` goes online; without `input`, whether every call does. */
export function goesOnline(tool: string, input?: ToolInput): boolean {
  const sometimes = SOMETIMES_ONLINE.get(tool);
  if (sometimes !== undefined) return input !== undefined && sometimes(input);
  return WEB_TOOLS.has(tool) || ONLINE_SERVERS.some((server) => tool.startsWith(server));
}

/** Whether `tool` is one of the agent program's own that none of the lists above has. */
const isUnknown = (tool: string): boolean =>
  !tool.startsWith("mcp__") &&
  !WEB_TOOLS.has(tool) &&
  !SOMETIMES_ONLINE.has(tool) &&
  !LOCAL_TOOLS.has(tool);

/**
 * The pattern of `deny` that refuses a call of `tool`, by Claude Code's name for it, with `input`;
 * or none. `shell` and `web` each refuse a tool of the program's own that the engine doesn't know,
 * too. A tool server and its tools are matched however either is spelled (`serverForm`).
 */
export function denyingRule(
  deny: readonly string[],
  tool: string,
  input?: ToolInput,
): string | undefined {
  return deny.find((pattern) => {
    switch (ruleKind(pattern)) {
      case "shell":
        return SHELL_TOOLS.has(tool) || isUnknown(tool);
      case "web":
        return goesOnline(tool, input) || isUnknown(tool);
      case "server":
        return tool.startsWith("mcp__") && serverForm(tool).startsWith(`${serverForm(pattern)}__`);
      case "tool":
        return tool.startsWith("mcp__") && serverForm(tool) === serverForm(pattern);
      default:
        return tool === pattern;
    }
  });
}

/** Claude Code's tools for what a tool server offers beside its tools; `server` says which one's. */
const RESOURCE_TOOLS: ReadonlySet<string> = new Set([
  "ListMcpResourcesTool",
  "McpEvents",
  "ReadMcpResourceDirTool",
  "ReadMcpResourceTool",
]);

/** Whether `tool` is about what tool servers offer beside their tools. */
export const isAboutOffers = (tool: string): boolean => RESOURCE_TOOLS.has(tool);

/**
 * The server a call of `tool` with `input` asks for what it offers, as its tools' names start, or
 * none. Its name is one word there, so it never reads as one of a server's tools.
 */
export const offeringServer = (tool: string, input: ToolInput): string | undefined =>
  RESOURCE_TOOLS.has(tool) && !isForAllServers(tool, input)
    ? `mcp__${String(input.server)
        .trim()
        .replace(/[^A-Za-z0-9-]+/gu, "_")
        .slice(0, RULE_MAX_CHARS)}`
    : undefined;

/** Whether a call of `tool` with `input` is about what every tool server offers so at once. */
export const isForAllServers = (tool: string, { server }: ToolInput): boolean =>
  RESOURCE_TOOLS.has(tool) && (typeof server !== "string" || server.trim() === "");

/** The patterns of `patterns` that are each about a whole tool server. */
const wholeServers = (patterns: readonly string[]): string[] =>
  patterns.filter((pattern) => ruleKind(pattern) === "server");

/** Whether `deny` turns off the server whose prompt is run by the name `command`. */
export const isPromptOff = (deny: readonly string[], command: string): boolean =>
  denyingRule(wholeServers(deny), command) !== undefined;

/**
 * The whole-server pattern of `patterns` a call of `tool` for a server's resources falls under, or
 * none: the one about the server `input` names or, when it names none, any. A server is matched as
 * its tools' names are, and also with runs of `_` as one: Claude Code names some servers' tools so.
 */
export function resourceRule(
  patterns: readonly string[],
  tool: string,
  input: ToolInput,
): string | undefined {
  if (!RESOURCE_TOOLS.has(tool)) return undefined;
  const rules = wholeServers(patterns);
  if (isForAllServers(tool, input)) return rules[0];
  const named = `mcp__${String(input.server)}`;
  const short = (name: string) => serverForm(name).replace(/_+/gu, "_").replace(/_$/u, "");
  return rules.find((each) => isAboutServer(each, named) || short(each) === short(named));
}

/**
 * Those of `askFirst` that `deny` leaves the bot to use. One it turns off, by itself or with its
 * whole server, is refused and never asked about; a server with only some of its tools off stays.
 * A server and another one's tool can have one spelling, as `my--docs` and `docs` on `my` do:
 * neither stands for the other.
 */
export const leftToAsk = (askFirst: readonly string[], deny: readonly string[]): string[] =>
  askFirst.filter(
    (pattern) =>
      !deny.some((each) =>
        ruleKind(each) === ruleKind(pattern)
          ? serverForm(each) === serverForm(pattern)
          : ruleKind(each) === "server" && serverForm(pattern).startsWith(`${serverForm(each)}__`),
      ),
  );

/** What a pattern denies, in plain words: "running commands", "using mail's send". */
export function deniedWords(pattern: string): string {
  const kind = ruleKind(pattern);
  if (kind === "shell") return "running commands";
  if (kind === "web") return "using the web";
  if (kind === "builtin") return `using ${pattern}`;
  const { server, tool } = serverOf(pattern);
  return tool === undefined ? `using ${server}` : `using ${server}'s ${tool}`;
}

/**
 * The program's own tools the web rule blocks not because a call of theirs went online, but because
 * the engine can't see what they start or connect (`Workflow` and `REPL` run a script, `Config` can
 * connect the session). Their row names the tool, as an unknown one's does, since "the web" isn't
 * what happened.
 */
export const OPAQUE_ONLINE: ReadonlySet<string> = new Set(["Workflow", "REPL", "Config"]);

/**
 * What a call of `tool` that `pattern` refuses would have done: a tool the engine doesn't know, or
 * one the web rule blocks for what it can't see (`OPAQUE_ONLINE`), goes by its name.
 */
export const refusedWords = (pattern: string, tool: string): string =>
  ((pattern === "shell" || pattern === "web") && isUnknown(tool)) ||
  (pattern === "web" && OPAQUE_ONLINE.has(tool))
    ? `using ${tool}`
    : deniedWords(pattern);

/** What the agent is told of a refused call. */
export const refusalText = (words: string): string => `Not allowed for this bot: ${words}.`;

/** Told to the agent for a refused call `isForAllServers`: one server's may still be allowed. */
export const NAME_A_SERVER = "Name one server.";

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

/** The resolved file or folder on the computer that asked. Separators are always slashes. */
export type ReadScope =
  | { readonly kind: "read_file"; readonly path: string }
  | { readonly kind: "read_folder"; readonly path: string };

/**
 * One action a person answered "Always allow" for, kept by the engine for that bot: a command by
 * its exact text, a change of one file by its exact path, or a built-in tool by name. The engine
 * lets that action through without asking, and no other; the bot's rules still win over it. It
 * counts only on the computer where it was given: `on` is that machine's id, and one without `on`
 * was given on the engine's own.
 */
export type AllowedAction = AllowedCall & { readonly on?: string };
type AllowedCall =
  | (ReadScope & { readonly folderId?: string })
  | { readonly kind: "command"; readonly command: string }
  | { readonly kind: "file_change"; readonly path: string }
  | { readonly kind: "tool"; readonly tool: string };
/** One an app names to take it away: `on` is null for one given on the engine's own computer. */
export type NamedAllowed = AllowedCall & { readonly on?: string | null };

/** Each agent's option that allows a call once: Claude Code's, Codex's and Codex's older one. */
export const ALLOW_ONCE: ReadonlySet<string> = new Set(["allow_once", "accept", "approved"]);
/** Each agent's options that decline a call, or decline it and stop. */
export const DECLINES: ReadonlySet<string> = new Set([
  "decline",
  "cancel",
  "denied",
  "abort",
  "reject",
  "reject_once",
]);
/** Each agent's options that its program goes on allowing by itself, past the one call. */
export const ALLOW_ON: ReadonlySet<string> = new Set([
  "always_allow",
  "acceptForSession",
  "approved_for_session",
  "always",
]);

/** Claude Code's option that allows for good. */
export const ALLOW_ALWAYS = "always_allow";

/**
 * Each agent's option that has it keep an allowance of its own: Claude Code's for good, and Codex's
 * two for as long as its session.
 */
export const ALLOW_LASTING: ReadonlySet<string> = new Set([
  ALLOW_ALWAYS,
  "acceptForSession",
  "approved_for_session",
]);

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
export const allowedText = (allowed: NamedAllowed): string =>
  allowed.kind === "command"
    ? allowed.command
    : allowed.kind === "tool"
      ? allowed.tool
      : allowed.path;

export const sameAllowed = (a: AllowedAction, b: AllowedAction): boolean =>
  a.kind === b.kind && allowedText(a) === allowedText(b) && a.on === b.on;

/**
 * The ones of `list` a person's app means by `value`: that one, where it was given. An app from
 * before `on` names no computer at all: the one given on the engine's own then, else those given on
 * others.
 */
export function allowedNamed(list: readonly AllowedAction[], value: unknown): AllowedAction[] {
  if (typeof value !== "object" || value === null) return [];
  const named = value as NamedAllowed;
  const { kind, on } = named;
  const alike = list.filter(
    (each) => each.kind === kind && allowedText(each) === allowedText(named),
  );
  const exact = alike.filter((each) => each.on === (on ?? undefined));
  return exact.length > 0 || on !== undefined ? exact : alike;
}

/**
 * Whether the bot's rules hold an allowed action back: a command while the shell is denied, a tool
 * its rules deny, and any file change while its writes are limited or a file tool is denied. A
 * standing answer never gets past a rule. One for a tool of `SOMETIMES_ONLINE` covers only its calls
 * that stay on the machine (`approvalAction`), so the web rule leaves it be.
 */
export function ruledOut(rules: BotRules | null | undefined, allowed: AllowedAction): boolean {
  if (rules == null) return false;
  if (allowed.kind === "command") return denyingRule(rules.deny, "Bash") !== undefined;
  if (allowed.kind === "tool") return denyingRule(rules.deny, allowed.tool) !== undefined;
  if (allowed.kind === "read_file" || allowed.kind === "read_folder")
    return denyingRule(rules.deny, "Read") !== undefined;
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
    const found = allowedNamed(current, entry);
    if (found.length === 0) return { refused: NOT_ALLOWED_YET };
    kept.push(...found.filter((each) => !kept.some((one) => sameAllowed(one, each))));
  }
  return kept;
}

const ALLOWED_SHAPE = `A bot's allowed actions are a list of at most ${ALLOWED_MAX}.`;
const NOT_ALLOWED_YET = "Only an action answered with Always allow can be on the list.";
