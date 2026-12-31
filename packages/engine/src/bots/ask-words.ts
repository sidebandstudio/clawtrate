// What a bot's Rules page says of its Ask first list (`packages/ui/src/bots/rule-words.ts`) and a bot
// says too when it adds to its own (`tools/access-settings.ts`), once for both; so too why a bot
// can't go to a computer whose Clawtrate can't ask yet, what its chat says once it has moved here from
// one, and what its first chat says it does by itself. It imports nothing, so an app reads it
// without Node.

import type { BotAgent } from "../wire/frames.ts";

/** Shared with the approval that opens this bot's Rules when the list is full. */
export const allowedFull = (name: string) =>
  `${name}'s list of what it does without asking is full.`;

export interface OwnTool {
  readonly tools: readonly string[];
  readonly title: string;
  readonly detail: string;
  /** "Codex can't ask before …" */
  readonly doing: string;
}
/** How a bot's rules and its Ask first list name the engine's own tools. */
export const OWN = "mcp__clawtrate__";
const COMMANDS_APART = "Only Clawtrate's own tool for it, not commands.";
/** The engine's own tools, as a person says them; the routines' six are one. */
export const OWN_TOOLS: readonly OwnTool[] = [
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
export const ownOf = (pattern: string): OwnTool | undefined =>
  pattern.startsWith(OWN)
    ? OWN_TOOLS.find((each) => each.tools.includes(pattern.slice(OWN.length)))
    : undefined;

/** A tool server's name and, for one tool, the tool's, with its underscores as spaces. */
export function partsOf(pattern: string): { server: string; tool: string | null } {
  const rest = pattern.slice("mcp__".length);
  const at = rest.indexOf("__");
  const server = at === -1 ? rest : rest.slice(0, at);
  return { server, tool: at === -1 ? null : rest.slice(at + 2).replaceAll("_", " ") };
}

/** Programs and the web in a line on asking before them, in the words of the chat's rows. */
export const ASKED_BEFORE: Readonly<Record<string, string>> = {
  shell: "running programs",
  web: "using the web",
};
/** What a line on why `pattern` can't be asked about names: "can't ask before running programs". */
const askedBefore = (pattern: string): string =>
  ASKED_BEFORE[pattern] ?? "each use of a connected tool";

/** What a bot asks before, in full: "messaging another bot", "using mail", "using mail to send". */
export function askedDoing(pattern: string): string {
  const known = ownOf(pattern)?.doing ?? ASKED_BEFORE[pattern];
  if (known !== undefined) return known;
  const { server, tool } = partsOf(pattern);
  return tool === null ? `using ${server}` : `using ${server} to ${tool}`;
}

/** What to update before `pattern` can be asked about; `there`, on the computer `name` works on. */
export function updateFirst(
  pattern: string,
  now: "needs-update" | "needs-update-there",
  program: string,
  there: boolean,
  name: string,
): string {
  const on = ` on the computer ${name} works on`;
  const what = now === "needs-update-there" ? `Clawtrate${on}` : `${program}${there ? on : ""}`;
  return `To be asked before ${askedBefore(pattern)}, update ${what}.`;
}

/** Why the bot `name` can't be asked about `pattern`, which its program asks about. */
export function cantAskWhy(
  pattern: string,
  now: false | "needs-update" | "needs-update-there",
  program: string,
  there: boolean,
  name: string,
): string {
  if (now !== false) return updateFirst(pattern, now, program, there, name);
  const cant = `${program} can't ask before ${askedBefore(pattern)}.`;
  // Codex asks before commands only all at once, as it asks before changes.
  return pattern === "shell" && program === "Codex"
    ? `${cant} With Ask before changes on, it asks before a command that changes something.`
    : cant;
}

/**
 * Why the bot `name` can't work on `computer` yet: Clawtrate there can't ask about `patterns` of its
 * Ask first list, which its program would. Up to two are named.
 */
export function tooOldToAskLine(
  computer: string,
  patterns: readonly string[],
  name: string,
): string {
  const what =
    patterns.length > 2 ? `everything on ${name}'s list` : patterns.map(askedDoing).join(" and ");
  return `Clawtrate on ${computer} is too old to ask first about ${what}. Update it there, then choose it.`;
}

/** That `program` can't hold a bot to asking first where it runs yet: so far one, on Windows alone. */
export const asksNotYetFact = (program: string): string =>
  `Asking before changes doesn't work with ${program} on Windows yet.`;

/** Why the bot `name`, which asks before changes, doesn't run on `program` there, and the ways on. */
export const asksNotYetLine = (program: string, name = "this bot"): string =>
  `${asksNotYetFact(program)} Choose another agent, or give ${name} full access.`;

/** The same where the computer it works on doesn't let a bot have full access: one way on is left. */
export const fullNotAllowedLine = (program: string, name = "this bot"): string =>
  `${asksNotYetFact(program)} This computer doesn't allow full access, so choose another agent for ${name}.`;

/**
 * Whether a bot on `agent` can't ask before changes where it works yet: on the computer `worksOn`, as
 * that last said, or on this engine's (null). "limited": that one doesn't allow full access either.
 */
export type CantAskYet = (agent: BotAgent, worksOn: string | null) => boolean | "limited";

/** What `CantAskYet` says of `agent` on a machine, by what is kept of that one. */
export const notYetThere = (
  said: { readonly agents: readonly string[]; readonly limited?: true } | undefined,
  agent: string,
): boolean | "limited" =>
  said?.agents.includes(agent) === true && (said.limited ? "limited" : true);

/** Either line, by what `CantAskYet` says. */
export const notYetLine = (cant: true | "limited", program: string, name?: string): string =>
  (cant === "limited" ? fullNotAllowedLine : asksNotYetLine)(program, name);

/** Whom someone asks who can't change the bot `name` themselves, and for what. */
const othersChoose = (name: string, limited: boolean): string =>
  `Ask a Manager or the owner to choose another agent for ${name}${limited ? "" : `, or to give ${name} full access`}.`;

/** Either line, whole, with the bot's name in it. */
const NOT_YET =
  /^(Asking before changes doesn't work with .+? on Windows yet\.) (?:Choose another agent, or give (.+) full access|This computer doesn't allow full access, so choose another agent for (.+))\.$/s;

/** Why a run didn't start, as someone reads it who can't change the bot: any other line unchanged. */
export function forOthers(line: string): string {
  const [, fact, free, limited] = NOT_YET.exec(line) ?? [];
  return fact === undefined
    ? line
    : `${fact} ${othersChoose((free ?? limited)!, free === undefined)}`;
}

/** A computer, to whoever isn't told its name. */
export const ANOTHER_COMPUTER = "another computer";

/**
 * What the main chat of the bot `name` says once it has moved here from the computer `from`, where
 * that has a name: whether it asks before changes, or that its program (`decides`) decides that;
 * whether it has rules, and how many of its routines are on. `notYet`: its agent, where the bot's
 * runs don't start yet, with what to do; `limited`: that computer doesn't allow full access.
 * `others`: it is read by someone who can't change the bot. `everybody`: by any of them, so it says
 * no way on, as that differs.
 */
export function botMovedLine(
  name: string,
  {
    from,
    permissions,
    decides,
    rules,
    routines,
    notYet,
    limited,
    others,
    everybody,
  }: {
    from?: string;
    permissions: "full" | "ask";
    decides?: string;
    rules?: true;
    routines: number;
    notYet?: string;
    limited?: true;
    others?: true;
    everybody?: true;
  },
): string {
  const moved = from === undefined ? "." : ` from ${from}, and keeps working there.`;
  const on =
    routines === 0
      ? null
      : routines === 1
        ? "one of its routines is on"
        : `${routines} of its routines are on`;
  const has = rules ? "has rules of its own" : null;
  if (decides !== undefined) {
    const more = [has && `${name} ${has}`, on?.replace("its", `${name}'s`)].filter(Boolean);
    const said = more.join(", and ");
    const rest = said === "" ? "" : ` ${said.charAt(0).toUpperCase()}${said.slice(1)}.`;
    return `${name} moved here${moved} ${decides} decides by itself when it asks.${rest}`;
  }
  const asks = permissions === "ask" ? "It asks before changes" : "It works without asking";
  const rest =
    on === null ? (has === null ? "" : ` and ${has}`) : `, ${has ? `${has}, ` : ""}and ${on}`;
  const ways = others
    ? othersChoose(name, limited === true)
    : `Choose another agent for ${name}${limited ? "" : `, or give ${name} full access`}.`;
  const waits =
    notYet === undefined
      ? ""
      : ` ${name}'s runs don't start yet, because asking before changes doesn't work with ${notYet} on Windows.${everybody ? "" : ` ${ways}`}`;
  return `${name} moved here${moved} ${asks}${rest}.${waits}`;
}

/**
 * Whether a bot on `agent` that asks before changes asks before every command, also one that changes
 * nothing. OpenCode does, and nothing can be allowed for good there.
 */
export const asksEveryCommand = (agent: string | undefined): boolean => agent === "opencode";

/**
 * Which commands a bot that asks before changes asks about, by its agent, after "asks before it
 * changes …, or": in its first chat, beside its switch and where it is made a team's lead. `isNew`:
 * the bot isn't made yet, so nothing was allowed.
 */
export const asksAboutCommands = (agent: string, isNew = false): string => {
  if (asksEveryCommand(agent)) return "runs a command";
  return `runs a command that changes something${isNew ? "" : ", unless that was already allowed"}`;
};

/**
 * What the first chat with the bot `name` says it does by itself and when it asks, as it is set: by
 * its setting, what its agent asks about and its rules. For a bot held to its setting alone, never
 * for one on an agent that decides by itself when it asks. `kept`: the line stays in the chat as it
 * is, so what it says of asking holds only with the setting on, which it names.
 */
export function doesByItself(
  name: string,
  {
    permissions,
    agent,
    rules,
    askFirst = [],
    kept,
  }: {
    permissions: "full" | "ask";
    agent: string;
    rules?: { readonly deny: readonly string[]; readonly writeOnly?: readonly string[] } | null;
    askFirst?: readonly string[];
    kept?: true;
  },
): string {
  const deny = rules?.deny ?? [];
  const ruled = deny.length > 0 || rules?.writeOnly !== undefined || askFirst.length > 0;
  if (permissions === "full") {
    const does = ruled
      ? "works without asking, but its rules can still stop it or make it ask"
      : "can read and change files and run commands without asking";
    return `${name} ${does}. Some things, such as deleting a bot, still need a yes.`;
  }
  // OpenCode allows external directories and Codex's read-only sandbox allows reads outside
  // the folder. Some files still ask, so never promise all of them.
  let does = "can answer by itself";
  if (!deny.includes("Read")) {
    does =
      agent === "opencode" || agent === "codex"
        ? "can answer by itself and read most files on the computer it runs on"
        : "can answer and read most files in its folder by itself";
  }
  const asks = `before it changes files or ${asksAboutCommands(agent)}.${ruled ? " Its rules can also stop it or make it ask." : ""}`;
  return kept
    ? `With Ask before changes on, ${name} ${does}, and asks ${asks}`
    : `${name} ${does}. It asks ${asks}`;
}

/** Claude Code's tools that write a file: denying all of them holds the bot's writes too. */
export const FILE_TOOLS = ["Write", "Edit", "MultiEdit", "NotebookEdit"];
export const ONLY_FILES_LABEL = "Only these files";

type Rules = { readonly deny: readonly string[]; readonly writeOnly?: unknown } | null | undefined;

/**
 * What something on the list still needs to hold on Claude Code (`askStatuses` in
 * `packages/agents/src/rules.ts`): Only these files, asking before programs, or both. Null with both.
 * `asksPrograms`: whether the bot is asked before running programs, not only set to be.
 */
function stillNeeds(
  pattern: string,
  rules: Rules,
  asksPrograms: boolean,
): "files" | "programs" | "files-and-programs" | null {
  const deny = rules?.deny ?? [];
  const writesHeld =
    rules?.writeOnly !== undefined || FILE_TOOLS.every((tool) => deny.includes(tool));
  const shellHeld = pattern === "shell" || deny.includes("shell") || asksPrograms;
  if (writesHeld) return shellHeld ? null : "programs";
  return shellHeld ? "files" : "files-and-programs";
}

/** What `stillNeeds` answers, as the Rules page says it under the entry. */
export function holdsOnce(
  pattern: string,
  rules: Rules,
  asksPrograms: boolean,
  name: string,
): string | null {
  const needs = stillNeeds(pattern, rules, asksPrograms);
  if (needs === null) return null;
  if (needs === "programs") return `Holds once ${name} asks before running programs.`;
  return `Holds once ${name} has ${ONLY_FILES_LABEL}${needs === "files" ? "" : " and asks before running programs"}.`;
}

/** The same under a line in the chat, which has no page around it: so it says where to go. */
export function setToHold(
  pattern: string,
  rules: Rules,
  asksPrograms: boolean,
  name: string,
): string | null {
  const needs = stillNeeds(pattern, rules, asksPrograms);
  if (needs === null) return null;
  if (needs === "programs") return `For this to hold, have ${name} ask before running programs.`;
  return `For this to hold, set ${ONLY_FILES_LABEL} in ${name}'s Rules${needs === "files" ? "" : ", and have it ask before running programs"}.`;
}

/** What a bot on Claude Code loses while its program asks about something on the list. */
export const hooksOffLine = (name: string): string =>
  `Hooks you set up in Claude Code don't run for ${name} while it asks first, so only you can answer.`;
