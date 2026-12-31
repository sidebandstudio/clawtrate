// Claude Code's permission callback: a question to the person (the AskUserQuestion tool) becomes a
// question request, answered as that tool's result; in the asking mode any other tool call becomes
// an approval request, but for a read of a file handed to the task, for a call of one of the
// engine's own tools that reaches only the person or the bot (`OWN_TOOLS`) or that the engine asks
// about itself (`engineAsks`), and for a write to one of the bot's own settings files, which is
// refused without one. Every request can be declined. Outside the asking mode tools just run.
// The engine's tools are decided here, in the callback, not by an allowed-tools list: Claude Code
// reaches the callback for any call no rule allows, and for one a rule says to ask about, so no
// rule or mode of the person's puts a card in front of them; an allow rule only ever loses to a
// rule that asks. A rule of the person's that denies one is theirs and stands.
// In the asking mode the same refusal also runs in a hook before each tool is used (`beforeTool`),
// which Claude Code calls before any permission rule or mode decides, for a sub-agent's tool too:
// a rule the person or "Always allow" added never lets such a write past it. In a session that
// asks every time (`asksEveryTime`), that hook puts every call to the person but those of a short
// list, and refuses what would run later (`#everyTimeSays`). Kept to the bot's folder as well
// (`ownFolderOnly`), it refuses, as the callback does, any tool that is neither one of `KEPT_TOOLS`
// nor the engine's own, puts the web to the person too, refuses what lies outside (`#outside`) and
// any call while no turn goes on, and lets one of the program's own helpers start with no card
// (`startsOwnHelper`): each call of a helper comes through the same hook and callback. A connected
// tool, a command or a call that goes online the bot asks about before each use (`askFirst`) is put
// to the person by the hook and the callback in every mode, with no answer that lasts.
// A bot that asks before changes goes by the person's answers in Clawtrate alone, and by what its
// list there allows. The hook puts each call to the person but those that only look or keep notes:
// in a plain folder (`plain.ts`) a command that only looks is one of these (`#plainSays`, `looks.ts`),
// in any other, and once a skill or helper from elsewhere is at work, no command is (`#strictSays`).
// What the person forbade in Claude Code stands: it is refused there before the callback is asked.
// Where something else could answer Claude Code's question, the hook puts the card up itself, and the
// callback lets that one call through, as it was shown (`#asksFirst`). A call that ended without
// either is told (`ranUnasked`).

import { existsSync, lstatSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type {
  CanUseTool,
  HookInput,
  HookJSONOutput,
  PermissionResult,
  PermissionRuleValue,
  PermissionUpdate,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  AgentEvent,
  AskedPlace,
  RequestAction,
  RequestAnswer,
  RequestEvent,
  RequestOption,
} from "../adapter.ts";
import { ACCESS_BLOCKED, computerOf, otherComputerWords } from "../other-computers.ts";
import {
  homeOf,
  isFileInside,
  isPathInside,
  leadsOut,
  near,
  pathReadings,
  systemPath,
} from "../paths.ts";
import { lookedAtHere, type Reach } from "../there.ts";
import { ruleRefusal, WRITE_TOOLS, writeOnlyRule } from "../rule-check.ts";
import {
  type Blocked,
  type ReadScope,
  type BotRules,
  deniedWords,
  denyingRule,
  denyRule,
  isAboutOffers,
  isForAllServers,
  NAME_A_SERVER,
  offeringServer,
  resourceRule,
  refusalText,
  SOMETIMES_ONLINE,
} from "../rules.ts";
import {
  OWN_SETTINGS_FOLDERS,
  OWN_SETTINGS_REFUSAL,
  WORK_SETTINGS_REFUSAL,
  OwnSettings,
  type Reaching,
  SETTINGS_UNKNOWN,
} from "../settings-files.ts";
import {
  cardDetails,
  engineCard,
  OWN_TASK_TOOLS,
  ownServer,
  runsWithNoCard,
  TOOL_CALL_LIMIT_MS,
  type EngineServer,
} from "../engine-tools.ts";
import { cronDateWords, cronWords } from "../schedule-words.ts";
import {
  APPROVAL_PATH_MAX_CHARS,
  cleanText,
  fromHome,
  isPlainlyShown,
  offerWords,
  oneLine,
  plainly,
  questionChoice,
  questionPrompts,
  shownPath,
  startsIn,
} from "../text.ts";
import { ASK_TOOL } from "./events.ts";
import { onlyLooks, programsOf } from "./looks.ts";
import type { FolderLook } from "./plain.ts";
import type { Theirs } from "./their-hooks.ts";
import { WORKTREES_FROM } from "./version.ts";

type ToolOptions = Parameters<CanUseTool>[2];
/** What the hook is told of a call. */
type Called = Extract<HookInput, { hook_event_name: "PreToolUse" | "PreSkillShellCommand" }>;

export const DECLINE = "decline";
const DECLINE_OPTION: RequestOption = { id: DECLINE, label: "Decline" };
const ALLOW_ONCE: RequestOption = { id: "allow_once", label: "Allow" };
const ALWAYS_ALLOW: RequestOption = { id: "always_allow", label: "Always allow" };

export { APPROVAL_PATH_MAX_CHARS } from "../text.ts";

/** Claude Code's tool that reads one file, by its absolute `file_path`. */
const READ_TOOL = "Read";

type Located = {
  place: AskedPlace;
  scope?: ReadScope | "once";
  readFolders?: string[];
  externalDisk?: true;
};

/** The worker checks the file anew for every request. A folder above another disk cannot
 * speak for it. Keep the id at each depth so a replaced parent stops matching too. */
function scopeForRead(
  at: string,
  home: string,
  bot: string,
  look: ReturnType<typeof near>,
): Omit<Located, "place"> {
  const once = { scope: "once" } as const;
  const entry = look.entry(at);
  if (!entry?.isFile?.() || entry.nlink !== 1n) return once;
  const folder = dirname(at);
  const id = (path: string) => {
    const info = look.entry(path);
    return info && !info.isSymbolicLink() && info.ino > 0n ? `${info.dev}:${info.ino}` : undefined;
  };
  const own = id(systemPath(bot, look));
  if (!own) return once;
  const readFolders: string[] = [];
  let sameDisk = true;
  for (let part = folder; ; part = dirname(part)) {
    const key = id(part);
    if (!key || key === own) return once;
    if (look.entry(part)?.dev !== entry.dev) sameDisk = false;
    if (sameDisk) readFolders.push(key);
    if (part === dirname(part)) break;
  }
  const homeDisk = look.entry(home)?.dev;
  if (homeDisk === undefined) return once;
  if (homeDisk !== entry.dev) return { ...once, externalDisk: true };
  if (!readFolders.length) return once;
  const file = { scope: { kind: "read_file", path: at.split(sep).join("/") } } as const;
  const here = readFolders[0]!;
  if (readFolders.length === 1 || dirname(folder) === folder) return file;
  // Compare identities as well as spellings, including an alternate drive name on Windows.
  for (let part = home; ; part = dirname(part)) {
    const key = id(part);
    if (!key || key === here) return file;
    if (part === dirname(part)) break;
  }
  const directlyHome = id(dirname(folder)) === id(home);
  for (const name of ["Desktop", "Documents", "Downloads", "Library"]) {
    const standard = join(home, name);
    const key = id(systemPath(standard, look));
    if (
      key === here ||
      (directlyHome &&
        ((!key && !look.missing?.(standard)) ||
          basename(folder).toLowerCase() === name.toLowerCase()))
    )
      return file;
  }
  return { scope: { kind: "read_folder", path: folder.split(sep).join("/") }, readFolders };
}

/** What a bot with rules is refused when it changes one of its settings files. */
const OWN_SETTINGS_BLOCKED: Blocked = {
  what: "changing this bot's settings files",
  rule: "a bot with rules can't change its settings files",
};
/** What a bot with rules is refused when a command can't be looked into for its settings files. */
const TOO_LONG_BLOCKED: Blocked = {
  what: "a command too long to check",
  rule: "a bot with rules can't run a command too long to check",
};
/** What a call is refused as when it goes to another computer, which didn't answer in time. */
const NO_ANSWER_BLOCKED: Blocked = {
  what: "a call to another computer that didn't answer",
  rule: "a call to another computer is checked there for this bot's settings files",
};
/** What a call is refused as when its rules could not be checked against it. */
const UNCHECKED_BLOCKED: Blocked = {
  what: "a call its rules could not be checked against",
  rule: "every call is checked against the rules",
};

/**
 * What a row says of a call `rule` refused on another machine, in this engine's own words: `rule`
 * names one of the bot's `rules`, as `ruleRefusal` does, or is one of the four above or of
 * `ACCESS_BLOCKED`. Else none.
 */
export const blockedBy = (rules: BotRules | undefined, rule: unknown): Blocked | undefined =>
  [
    OWN_SETTINGS_BLOCKED,
    TOO_LONG_BLOCKED,
    NO_ANSWER_BLOCKED,
    UNCHECKED_BLOCKED,
    ...Object.values(ACCESS_BLOCKED),
    ...(rules?.deny ?? []).map((each) => ({ what: deniedWords(each), rule: denyRule(each) })),
    ...(rules?.writeOnly ? [{ what: "changing files", rule: writeOnlyRule(rules.writeOnly) }] : []),
  ].find((each) => each.rule === rule);

/** Tools whose rule "Always allow" may hand back when asking: they write no file. */
const READING_TOOLS = new Set(["Read", "Glob", "Grep", "WebFetch", "WebSearch"]);
/** Tools whose rule names a command: handed back only for one exact command. */
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);

/**
 * Told to the bot in a session that asks every time, or before each command: a command in a
 * skill's own text runs as the skill loads, where no card can be put to the person.
 */
export const SKILL_COMMAND_ASKS =
  "Every command asks first here, so a skill can't run one as it loads. Run it yourself instead.";

/** The same for one that would go to another computer, in any session that asks about that. */
export const SKILL_COMMAND_THERE =
  "This command goes to another computer, which needs a yes first, so a skill can't run it as it loads. Run it yourself instead.";

/** Told to the bot when a call that needs a yes can't be put to the person until their next message. */
export const NOT_THIS_RUN =
  "Something in this bot's folder changed while it worked. Nothing that needs a yes can be done in this run. Tell the person what is left to do, and that they can send their message once more.";
/** The same for one call alone, whose look at the bot's folder took too long. */
export const NOT_NOW =
  "This bot's folder couldn't be checked in time. Try this call once more. If that fails too, tell the person what is left to do.";

/**
 * The tools a session that asks every time leaves to Claude Code: they only read or keep the bot's
 * own notes, or start an agent or a skill, whose calls come through the hook themselves. A tool
 * not here asks, so one Claude Code gets later does until it is named.
 */
export const QUIET_TOOLS: ReadonlySet<string> = new Set([
  ...READING_TOOLS,
  "LSP",
  "ToolSearch",
  "Skill",
  ASK_TOOL,
  "TodoWrite",
  "TaskCreate",
  "TaskGet",
  "TaskList",
  "TaskUpdate",
  // What a command that was allowed has printed, in a Claude Code from before Read did that.
  "TaskOutput",
  "BashOutput",
  // What a review found, shown and kept nowhere.
  "ReportFindings",
]);
/**
 * What else a bot that asks before changes does with no card while its folder is plain: it plans,
 * waits, or starts or ends work of its own in this conversation, each call of which asks by itself.
 */
export const PLAIN_QUIET_TOOLS: ReadonlySet<string> = new Set([
  "CronCreate",
  "CronDelete",
  "CronList",
  "EndConversation",
  "EnterPlanMode",
  "KillShell",
  "ListAgents",
  "ScheduleWakeup",
  "SubagentHandback",
  "TaskStop",
  "WaitForMcpServers",
]);
/** Those of them that go online: a session kept to the bot's folder puts them to the person too. */
export const WEB_TOOLS: ReadonlySet<string> = new Set(["WebFetch", "WebSearch"]);
/** Claude Code's tool that starts a helper, an agent beside the bot's own, and its name before. */
export const HELPER_TOOLS: ReadonlySet<string> = new Set(["Agent", "Task"]);
/**
 * The tools of Claude Code's own that a session kept to the bot's folder has, a helper's included.
 * It is started with these alone (`queryOptions`), ended when it says it has another
 * (`startedKept`), and refused any other as it is called.
 */
export const KEPT_TOOLS: ReadonlySet<string> = new Set([
  READ_TOOL,
  "Write",
  "Edit",
  "Glob",
  "Grep",
  ...SHELL_TOOLS,
  ...WEB_TOOLS,
  "ToolSearch",
  ASK_TOOL,
  "Skill",
  ...HELPER_TOOLS,
]);
/** Claude Code's own helpers. Any other is described by a file, which can give it more. */
export const OWN_HELPERS: ReadonlySet<unknown> = new Set([
  "general-purpose",
  "Explore",
  "Plan",
  "web-fetch",
  "claude",
]);
/** What starts a helper that works where the bot does and as it may. Any other argument asks. */
const PLAIN_HELPER = new Set([
  "description",
  "prompt",
  "subagent_type",
  "model",
  "effort",
  "run_in_background",
]);
/** The same for a bot that asks before changes in a plain folder. */
const HELPER_HERE = new Set([...PLAIN_HELPER, "cwd", "max_turns", "name"]);
/**
 * What makes or deletes a working copy, or outlasts the conversation. Its card says which, and a yes
 * is for that one call alone.
 */
const EACH_ALONE: ReadonlyMap<string, (input: Record<string, unknown>) => boolean> = new Map([
  ["EnterWorktree", () => true],
  ["ExitWorktree", () => true],
  ["CronCreate", ({ durable }) => durable !== undefined && durable !== false],
  ...[...HELPER_TOOLS].map(
    (tool) => [tool, ({ isolation }: Record<string, unknown>) => isolation !== undefined] as const,
  ),
]);
/** Those that read files, each by the argument that says where; for some it can be left out. */
const PLACE_READ = new Map([
  [READ_TOOL, "file_path"],
  ["Glob", "path"],
  ["Grep", "path"],
  ["LSP", "filePath"],
]);
const PLACE_OPTIONAL = new Set(["Glob", "Grep"]);
/** Those of them that search the place they are given. */
const SEARCHES = PLACE_OPTIONAL;
/** A pattern for names alone, at any depth: one with a folder in it can lead somewhere else. */
const NAMES_ONLY = /^(?:\*\*\/)?(?!.*\.\.)[^/\\{}[\]~:]+$/u;
/** What ends the part of a pattern that is a path. On Windows `` parts names, as `/` does. */
const WILDCARD = sep === "\\" ? /[*?[{]/u : /[*?[{\\]/u;
/** The whole folders a pattern starts with: behind its last separator may be half a name. */
const FOLDERS = sep === "\\" ? /^.*[\\/]/su : /^.*\//su;
/** The folders above the last name in a path, whether or not a separator ends it. */
const ABOVE = sep === "\\" ? /^.*[\\/](?=[^\\/])/su : /^.*\/(?=[^/])/su;
/**
 * The most groups in braces a pattern may have, the most patterns they may stand for, and the most
 * characters in all of those together, so that a check stays quick.
 */
const BRACES_MAX = { groups: 63, patterns: 1000, length: 100_000 };
/** `pattern` with its plain characters alone: `[.]`, `[.-.]` and `\.` are each a dot. */
const unsigned = (pattern: string): string =>
  (sep === "\\" ? pattern : pattern.replaceAll("\\", ""))
    .replace(/\[(.)-\1\]/gsu, "$1")
    .replace(/[[\]]/gu, "");
/** What such signs hold: a set in brackets, ended or not, or the character behind a ``. */
const HELD = sep === "\\" ? /\[[!^]?\]?[^\]]*/gu : /\\.|\[[!^]?\]?(?:\\.|[^\]\\])*/gsu;
/** A pattern, or a choice in its braces, that starts with a ``: where it leads isn't sure. */
const SIGNED = sep === "\\" ? undefined : /^\\|[{,]\\/u;
/**
 * The patterns that `pattern` stands for, each group in braces spelled out; none for too many, or
 * when a brace or a comma may be a plain character, so that where a group ends isn't sure.
 */
function spelledOut(pattern: string): string[] | undefined {
  if (!pattern.includes("{")) return [pattern];
  let depth = 0;
  for (const char of pattern) {
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    // One with no group open: some programs end a group there, and others an earlier one.
    if (depth < 0) return undefined;
  }
  if (pattern.match(HELD)?.some((held) => /[{},]/u.test(held))) return undefined;
  if (pattern.split("{").length - 1 > BRACES_MAX.groups) return undefined;
  const whole: string[] = [];
  const left = [pattern];
  let { length } = pattern;
  for (let each = left.pop(); each !== undefined; each = left.pop()) {
    const group = /\{([^{}]*)\}/u.exec(each);
    if (group === null) {
      whole.push(each);
      continue;
    }
    const before = each.slice(0, group.index);
    const after = each.slice(group.index + group[0].length);
    const choices = group[1]!.split(",");
    length += choices.length * (before.length + after.length) + group[1]!.length - each.length;
    const patterns = whole.length + left.length + choices.length;
    if (patterns > BRACES_MAX.patterns || length > BRACES_MAX.length) return undefined;
    left.push(...choices.map((one) => before + one + after));
  }
  return whole;
}
/** What a tool that goes online is given to open or look up, as its card shows it. */
const WEB_ASKED = new Map([
  ["WebFetch", "url"],
  ["WebSearch", "query"],
]);
/** Told to the bot of a call that comes while no turn it belongs to goes on. */
const NO_TURN = "No turn is running.";
const DECLINED = "User declined tool execution.";
/** Told to the bot of a call that a hook set up in Claude Code refuses, or makes another. */
const THEIR_HOOK_REFUSED = "A hook set up in Claude Code refused this call.";
const THEIR_HOOKS_CHANGE =
  "Hooks set up in Claude Code change this call, and it can't be told into what. Try it once more, with no other call beside it.";
/** Told to the bot of a call whose check here failed. */
const NOT_ASKED = "This call couldn't be put to the person. Try it once more.";
/** Told to the bot when a session kept to its folder would read elsewhere. */
export const OUTSIDE_FOLDER = "Only files in this bot's own folder can be read here.";
/** The same for a skill or command that isn't in the bot's folder. */
export const NOT_OWN_SKILL = "Only this bot's own skills can be used here.";
/** The same for a tool that is neither one of `KEPT_TOOLS` nor the engine's own. */
export const NOT_KEPT_TOOL = "This tool can't be used here.";
/**
 * Why Claude Code itself stops at a delete, also where it never asks: its target is the home
 * folder, the disk or the like, or may come out as one. An external disk is left to the bot.
 */
const STOPS_AT_DELETE = /^Dangerous rm operation on (?!mounted drive path\b)/u;
/** Told to a bot that works without asking when Claude Code stops at a delete. */
const stoppedDelete = (reason: string): string =>
  `This delete didn't run, and nobody was asked. ${reason}. Write out the exact path of what ` +
  "should go. If that is the one named here, leave it. In your answer, tell the person what you " +
  "didn't delete, and why.";
/** Told to a bot that asks of a helper that would work as a program of its own, or elsewhere. */
export const HELPER_ELSEWHERE =
  "A helper can only be started in this conversation here, on this computer.";
/** Told to a bot that asks before changes of a git worktree, on a Claude Code too old for one. */
export const WORKTREE_NEEDS_NEWER = `Claude Code ${WORKTREES_FROM} or later is needed to work in a git worktree here. Work in this bot's own folder instead, or tell the person that Claude Code has to be updated for it.`;
/** How long before the program ends a wait of its own a card left open is taken as a no. */
const WAIT_ENDS_BEFORE_MS = 60_000;
const NOT_LATER =
  "You can't schedule anything with this tool here. Say in your reply what should run later, so a routine can be set up for it.";
/**
 * The tools a session that asks every time refuses, with what its bot is told: a yes to one is not
 * a yes to what it does later, or in another session.
 */
const REFUSED_TOOLS: ReadonlyMap<string, string> = new Map([
  ["CronCreate", NOT_LATER],
  ["ScheduleWakeup", NOT_LATER],
  // Runs in the cloud, on the owner's account.
  ["RemoteTrigger", NOT_LATER],
  // Starts the bot again at each event of a tool server it named.
  ["McpEvents", NOT_LATER],
  [
    "SendMessage",
    "You can't send a message with this tool here. Use message_bot to ask another bot, or start a new agent.",
  ],
]);

/** What the shared check found for a tool call: a refusal, or a command too much to look into. */
type Found = "refused" | "unchecked" | undefined;

/** The same, with the names of the other computers the call would reach; none of them looked at. */
interface Checked {
  readonly found: Found;
  readonly other: readonly string[];
  /** Those of `other` that a path or a link leads to; the rest are read out of a command's text. */
  readonly sure: readonly string[];
}

interface Waiting {
  readonly event: RequestEvent;
  readonly freeText: boolean;
  readonly settle: (answer: RequestAnswer | null) => void;
}

/** What `Asks` needs to know of a bot that asks, and can do about it; `late` took too long. */
export interface Setup {
  /** What the bot's folder is now, for a call that runs in `cwd`. */
  readonly look: (cwd: string) => Promise<FolderLook | "late">;
  /** The name in the bot's folder of a skill, however its program calls it. */
  readonly skillName: (name: unknown) => unknown;
  /** Whether a skill is the bot folder's own. */
  readonly isOwnSkill: (name: unknown) => Promise<boolean>;
  /** Holds the running program to the person's answers alone; whether it does. */
  readonly hold: () => Promise<boolean | "late">;
  /** Whether the program can be held to them with what the bot's folder sets up now. */
  readonly holds: () => Promise<boolean | "late">;
  /** Whether the program is new enough for the bot to work in a git worktree. */
  readonly worktrees: () => Promise<boolean>;
  /** Whether a call in `cwd` runs in a git worktree, on a program known to be too old for that. */
  readonly needsNewer: (cwd: string) => Promise<boolean>;
  /** Whether anything but the callback may answer the program's question; yes when it isn't known. */
  readonly answeredElsewhere: () => Promise<boolean>;
  /** Whether one of these programs may start another for a look in `cwd`; yes when it isn't known. */
  readonly startsAnother: (programs: ReadonlySet<string>, cwd: string) => Promise<boolean>;
  /** What the hooks set up in the program say of the call that waits; `open` while one still runs. */
  readonly theirs: (signal: AbortSignal) => Promise<Theirs>;
}

/** The call a hook is asked about, as the session knows it. */
interface Asked {
  /** The turn it belongs to; null once that is stopped or over. */
  readonly turnId: string | null;
  /** The call shown that waits for this one, a helper's (`RequestEvent.within`). */
  readonly within?: string | undefined;
  readonly signal: AbortSignal;
}

interface Call {
  readonly tool: string;
  readonly input: Record<string, unknown>;
  /** The folder it runs in, where it is told. */
  readonly cwd?: string;
}

/** What Claude Code says of a call it asks about. */
type Told = Pick<ToolOptions, "title" | "displayName" | "description">;

interface Question {
  readonly entry: object;
  readonly question: string;
  readonly options: readonly RequestOption[];
  readonly several: boolean;
}

export class Asks {
  readonly #emit: (event: AgentEvent) => void;
  readonly #asking: boolean;
  readonly #filesFolder: string | undefined;
  readonly #folder: string | undefined;
  readonly #own: OwnSettings | undefined;
  readonly #working: boolean;
  /** Whether a call that would reach another computer is put to the person. */
  readonly #asksThere: boolean;
  readonly #home: string;
  // Only the hook gives the folder. Keep it for the permission callback and its later answer.
  readonly #toolFolders = new Map<string, string>();
  readonly #engine: EngineServer | undefined;
  readonly #rules: BotRules | undefined;
  readonly #everyTime: boolean;
  readonly #kept: boolean;
  readonly #askFirst: readonly string[];
  readonly #setup: Setup | undefined;
  /** Set once the bot's folder isn't plain: whether its program is held to the person's answers. */
  #strict: Promise<boolean> | undefined;
  #folderAsks = false;
  /** A call was refused because the program can't be held to the person's answers. */
  #unheld = false;
  /** Where the call ran whose look found the bot's folder not plain. */
  #foundAt: string | undefined;
  /** One was refused so in a git worktree, on a program too old for that. */
  #needsNewer = false;
  /** What the rules refused of each call, and by which rule, by its `tool_use_id`, until taken. */
  readonly #blocked = new Map<string, Blocked>();
  /** The calls under way that came by the hook, by their `tool_use_id`, as they were given. */
  readonly #given = new Map<string, Call>();
  /** Whether something else than the callback answers the program's question, at the last look. */
  #elsewhere = false;
  /** What the person said yes to before the program asked, by its `tool_use_id`: the call shown. */
  readonly #answered = new Map<string, Call>();
  /**
   * What is let be but goes by the program's question, by its `tool_use_id`: a hook set up there
   * may still make it another. Answered there with no card while it is the same.
   */
  readonly #letBe = new Map<string, Call>();
  /**
   * How each call came by the hook and the callback, by its `tool_use_id`, until taken: `let` for
   * one that may run, `asked` while the person's answer is still to come.
   */
  readonly #judged = new Map<string, "let" | "asked">();
  /** The turn the listed places were last looked up for. */
  #ownTurn: string | null | undefined;
  /**
   * The running turn's `start_task` and `message_task` calls, let through or asked; a new turn
   * starts again.
   */
  #tasks: { turnId: string; count: number } | undefined;
  readonly #waiting = new Map<string, Waiting>();
  /** The calls whose card waits for a look at the place they read, each with its turn. */
  readonly #placing = new Set<{ readonly turnId: string }>();
  readonly #reach: Reach | undefined;

  /**
   * `filesFolder`: the task's handed files, which a read takes without asking. `folder`: the bot's
   * own, the session's `cwd`, whose settings files it may not change when asking. `engine`: the
   * engine's own tool server, by the name it gave it at launch, when it gave one. `rules`: the
   * bot's, which the hook holds in every mode; with them its settings files are refused in every
   * mode too, as a tool server or hook written there would get around them. `everyTime`: the
   * session asks every time (`OpenSessionInput.asksEveryTime`). `kept`: and is kept to `folder`
   * (`OpenSessionInput.ownFolderOnly`). `askFirst`: the patterns a call is put to the person for in
   * every mode, matched as `denyingRule` matches them (`OpenSessionInput.askFirst`); with any, the
   * bot's settings files are refused as with rules. `setup`: of a bot that asks before changes, or
   * every time; with `strict` it was started as one whose folder isn't plain. `home`: the user's, as
   * the session's commands know it. `reach`: how the place a call reads is looked at (`#placeOf`).
   */
  constructor(
    emit: (event: AgentEvent) => void,
    asking: boolean,
    filesFolder?: string,
    folder?: string,
    engine?: EngineServer,
    rules?: BotRules,
    workSettings?: OwnSettings,
    everyTime = false,
    kept = false,
    askFirst: readonly string[] = [],
    setup?: Setup,
    strict = false,
    home?: string,
    reach?: Reach,
  ) {
    this.#reach = reach;
    this.#emit = emit;
    this.#asking = asking;
    this.#filesFolder = filesFolder;
    this.#folder = folder;
    this.#engine = engine;
    this.#rules = rules;
    this.#working = workSettings !== undefined;
    this.#everyTime = everyTime;
    this.#kept = kept;
    this.#askFirst = askFirst;
    this.#setup = setup;
    if (strict) this.startedStrict();
    const ruled = rules !== undefined || askFirst.length > 0;
    this.#asksThere = asking || ruled;
    this.#home = home ?? homeOf({});
    // The folders listed whole only when asking: with rules alone, the listed files.
    this.#own =
      workSettings ??
      ((asking || ruled) && folder !== undefined
        ? new OwnSettings(folder, undefined, [], home, asking ? OWN_SETTINGS_FOLDERS : [])
        : undefined);
  }

  /** What the bot's rules refused of the call `toolUseId`, and by which rule, once; none if nothing. */
  blocked(toolUseId: string): Blocked | undefined {
    const blocked = this.#blocked.get(toolUseId);
    this.#blocked.delete(toolUseId);
    return blocked;
  }

  /** Whether the bot's folder wasn't plain at some look, as it was started or since. */
  get strict(): boolean {
    return this.#strict !== undefined;
  }

  /** Whether that was for the folder itself, and not for something brought in from elsewhere. */
  get folderAsks(): boolean {
    return this.strict && this.#folderAsks;
  }

  /** The program was started for a folder that isn't plain, as the folder is now. */
  startedStrict(): void {
    this.#strict = Promise.resolve(true);
    this.#folderAsks = true;
    this.#unheld = false;
  }

  /** Whether a call was refused because the program can't be held to the person's answers. */
  get unheld(): boolean {
    return this.#unheld;
  }

  /** Whether one was refused so in a git worktree, on a program too old for that. */
  get needsNewer(): boolean {
    return this.#needsNewer;
  }

  /**
   * Looks at the bot's folder, for a call that runs in `cwd`. No when it isn't plain and the program
   * can't be held to the person's answers.
   */
  async held(cwd: string): Promise<boolean> {
    if (this.#setup !== undefined) await this.#look(this.#setup, cwd);
    return this.#strict ?? true;
  }

  /** Whether the bot's folder is plain, for a call that runs in `cwd`. Once set up, it stays so. */
  async #look(setup: Setup, cwd: string): Promise<boolean> {
    if (this.#strict !== undefined) return false;
    const look = await setup.look(cwd).catch(() => "set-up" as const);
    if (look === "set-up" && !this.strict) {
      this.#folderAsks = true;
      this.#foundAt = cwd;
      void this.#askEach(setup);
    }
    return look === "plain" && !this.strict;
  }

  /** Has each call ask from here on; whether the program can be held to the person's answers. */
  #askEach(setup: Setup): Promise<boolean> {
    return (this.#strict ??= setup
      .hold()
      .catch(() => false)
      .then((held) => {
        // One look that took too long says nothing of the next.
        if (held === "late") this.#strict = undefined;
        return held === true;
      }));
  }

  /**
   * A turn starts with the skill or command `name`: one that isn't the bot's own has the session
   * ask as in a folder that isn't plain. No when the program can't be held to the person's answers.
   */
  async startsWith(name: string): Promise<boolean> {
    const setup = this.#setup;
    if (setup === undefined || (await this.#isOwn(setup, name))) return true;
    return this.#askEach(setup);
  }

  /**
   * Answers the hook Claude Code calls before a tool is used (and before a skill's shell command
   * runs), in the asking mode or for a bot with rules, whatever permission rules or modes would
   * allow the call. First the bot's rules: a call they refuse is denied with `refusalText`, and a
   * call that cannot be checked against them is denied too. Then a write to one of the bot's own
   * settings files, or a command naming one, is denied: with `OWN_SETTINGS_REFUSAL` when asking.
   * When asking, a command too much to look into is put to the person (`ask`) even when a rule
   * allows it; with rules alone it is denied, as rules never ask. In a session that asks every time,
   * `#everyTimeSays` decides, and for a bot that asks before changes `#strictSays` where its folder
   * isn't plain or something from elsewhere was brought in. What a tool server offers to read is put
   * to the person wherever its tools are (`#offers`). A tool the bot asks about before each
   * use is put to the person, as what its server offers to read is, and a skill's command it asks
   * about is refused.
   */
  async beforeTool(
    turnId: string | null,
    input: HookInput,
    asked: Asked = { turnId, signal: new AbortController().signal },
  ): Promise<HookJSONOutput> {
    if (!this.#asking) return this.#judge(turnId, input, asked);
    const event = input.hook_event_name;
    if (event === "PreToolUse")
      this.#given.set(input.tool_use_id, {
        ...{ tool: input.tool_name, input: recordOf(input), cwd: input.cwd },
      });
    // Claude Code goes on with a call whose hook fails.
    const output = await this.#judge(turnId, input, asked).catch((): HookJSONOutput =>
      event === "PreToolUse" || event === "PreSkillShellCommand"
        ? {
            hookSpecificOutput: {
              hookEventName: event,
              permissionDecision: "deny",
              permissionDecisionReason: NOT_ASKED,
            },
          }
        : {},
    );
    if (input.hook_event_name === "PreToolUse") {
      const own = "hookSpecificOutput" in output ? output.hookSpecificOutput : undefined;
      const decided = own?.hookEventName === "PreToolUse" ? own.permissionDecision : undefined;
      const known = [this.#answered, this.#letBe].some((calls) => calls.has(input.tool_use_id));
      const open = decided === "ask" && !known;
      this.#judged.set(input.tool_use_id, open ? "asked" : "let");
    }
    return output;
  }

  /**
   * Whether the call `toolUseId`, which ended well, ran while it had no answer of the person's and
   * wasn't let be: the program didn't ask here, or went on without the answer. Taken once.
   */
  ranUnasked(toolUseId: string): boolean {
    const judged = this.#judged.get(toolUseId);
    this.#judged.delete(toolUseId);
    this.#answered.delete(toolUseId);
    this.#letBe.delete(toolUseId);
    this.#given.delete(toolUseId);
    return this.#asking && judged !== "let";
  }

  /** Whether a call ran as another than the one the person said yes to, or that was let be. */
  ranOther(input: HookInput): boolean {
    if (input.hook_event_name !== "PostToolUse" && input.hook_event_name !== "PostToolUseFailure")
      return false;
    const shown = this.#answered.get(input.tool_use_id) ?? this.#letBe.get(input.tool_use_id);
    if (shown === undefined) return false;
    return approvalPrompt(shown.tool, shown.input) !== approvalPrompt(shown.tool, recordOf(input));
  }

  /**
   * Answers the hook on the program's question, beside any the person set up there. The program asks
   * after a yes given here only where a rule of theirs says to ask, or a hook of theirs still runs, and
   * takes the first answer: that yes, for the call as it was shown. So for one let be. A call that is neither one shown nor one given here has been
   * changed since, and is refused. Every other is left to the callback.
   */
  beforeAsking(input: HookInput): HookJSONOutput {
    if (input.hook_event_name !== "PermissionRequest" || !this.#asking) return {};
    const call = { tool: input.tool_name, input: recordOf(input) };
    const says = (
      decision:
        | { behavior: "allow"; updatedInput: Record<string, unknown> }
        | { behavior: "deny"; message: string },
    ): HookJSONOutput => ({
      hookSpecificOutput: { hookEventName: "PermissionRequest", decision },
    });
    const among = (calls: Iterable<Call>) => [...calls].some((each) => isSame(each, call));
    if (among(this.#answered.values()) || among(this.#letBe.values()))
      return says({ behavior: "allow", updatedInput: call.input });
    if (!this.#elsewhere || among(this.#given.values())) return {};
    return says({ behavior: "deny", message: THEIR_HOOKS_CHANGE });
  }

  /** `changed`: the call is what a hook set up in Claude Code made of it. */
  async #judge(
    turnId: string | null,
    input: HookInput,
    asked: Asked,
    changed = false,
  ): Promise<HookJSONOutput> {
    const event = input.hook_event_name;
    if (event !== "PreToolUse" && event !== "PreSkillShellCommand") return {};
    const given = input.tool_input;
    const toolInput = typeof given === "object" && given !== null ? given : {};
    const deny = (blocked: Blocked, reason = refusalText(blocked.what)): HookJSONOutput => {
      // A skill's command is no call in the conversation: it has no item to mark.
      if (event === "PreToolUse" && (this.#rules !== undefined || this.#askFirst.length > 0)) {
        this.#blocked.set(input.tool_use_id, blocked);
      }
      return {
        hookSpecificOutput: {
          hookEventName: event,
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      };
    };
    if (this.#rules !== undefined && this.#folder !== undefined) {
      let blocked: Blocked | undefined;
      try {
        blocked = ruleRefusal(
          this.#rules,
          this.#folder,
          input.tool_name,
          toolInput as Record<string, unknown>,
          input.cwd,
        );
      } catch {
        blocked = UNCHECKED_BLOCKED;
      }
      if (blocked !== undefined) {
        const all = isForAllServers(input.tool_name, toolInput as Record<string, unknown>);
        const text = refusalText(blocked.what);
        return deny(blocked, all ? `${text} ${NAME_A_SERVER}` : text);
      }
    }
    if (this.#asksOfAll(input.tool_name, toolInput)) {
      return {
        hookSpecificOutput: {
          hookEventName: event,
          permissionDecision: "deny",
          permissionDecisionReason: NAME_A_SERVER,
        },
      };
    }
    let checked: Checked;
    try {
      const given = toolInput as Record<string, unknown>;
      checked = this.#refusal(turnId, input.tool_name, given, input.cwd);
    } catch {
      if (!this.#asking && !this.#working) return deny(UNCHECKED_BLOCKED);
      checked = { found: "unchecked", other: [], sure: [] };
    }
    const { found } = checked;
    const there = checked.other.length > 0 && !isProgramFile(input);
    if (found === "refused" || (found === "unchecked" && this.#working)) {
      if (this.#working) return deny(OWN_SETTINGS_BLOCKED, WORK_SETTINGS_REFUSAL);
      return this.#asking
        ? deny(OWN_SETTINGS_BLOCKED, OWN_SETTINGS_REFUSAL)
        : deny(OWN_SETTINGS_BLOCKED);
    }
    if (
      found === "unchecked" &&
      !this.#asking &&
      !this.#ruleAsks(input.tool_name, toolInput as Record<string, unknown>)
    )
      return deny(TOO_LONG_BLOCKED, `${refusalText(TOO_LONG_BLOCKED.what)} Split it up.`);
    if (this.#own !== undefined && event === "PreToolUse" && input.cwd !== this.#folder)
      this.#toolFolders.set(input.tool_use_id, input.cwd);
    const says: { deny: string } | "ask" | "leave" =
      this.#asking && startsElsewhere(input.tool_name, toolInput)
        ? { deny: HELPER_ELSEWHERE }
        : this.#asking && this.#everyTime
          ? await this.#everyTimeHeld(this.#everyTimeSays(turnId, input), input.cwd, there)
          : await this.#changeSays(input).catch((error: unknown) => {
              // A check that throws asks.
              if (this.#setup === undefined) throw error;
              return event === "PreSkillShellCommand" ? { deny: SKILL_COMMAND_ASKS } : "ask";
            });
    const no =
      typeof says === "object"
        ? says.deny
        : event !== "PreToolUse" && there
          ? SKILL_COMMAND_THERE
          : undefined;
    if (no !== undefined) {
      return {
        hookSpecificOutput: {
          hookEventName: event,
          permissionDecision: "deny",
          permissionDecisionReason: no,
        },
      };
    }
    if (event !== "PreToolUse") return {};
    const asks =
      says === "ask" ||
      there ||
      (found === "unchecked" && this.#asking) ||
      this.#offers(input.tool_name, toolInput) !== undefined ||
      this.#ruleAsks(input.tool_name, toolInput);
    const updatedInput = this.#waitsForHelper(input.tool_name, toolInput);
    const setup = this.#everyTime ? undefined : this.#setup;
    if (!asks && this.#asking && setup !== undefined) {
      // What is let be here is so as it runs: a hook set up in Claude Code can make it another.
      const theirs = await setup.theirs(asked.signal);
      if (theirs === "unclear") return refusedAs(THEIR_HOOKS_CHANGE);
      if (theirs !== "refused" && theirs.input !== undefined && !changed) {
        const now = { ...input, tool_input: theirs.input };
        this.#given.set(input.tool_use_id, {
          ...{ tool: input.tool_name, input: theirs.input, cwd: input.cwd },
        });
        return this.#judge(turnId, now, asked, true);
      }
      // One still runs. Claude Code waits for each that has a say, and then asks about what it is.
      if (theirs !== "refused" && theirs.open && input.tool_name !== ASK_TOOL) {
        const call = { tool: input.tool_name, input: toolInput as Record<string, unknown> };
        this.#letBe.set(input.tool_use_id, call);
        this.#elsewhere = await setup.answeredElsewhere().catch(() => true);
        return {
          hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask" },
        };
      }
    }
    if (!asks && updatedInput === undefined) return {};
    if (asks && setup !== undefined && !this.strict) {
      this.#elsewhere = await setup.answeredElsewhere().catch(() => true);
      if (this.#elsewhere) {
        const given = (updatedInput ?? toolInput) as Record<string, unknown>;
        return this.#asksFirst(input, given, found === "unchecked", asked);
      }
    }
    return {
      hookSpecificOutput: {
        hookEventName: event,
        ...(asks && { permissionDecision: "ask" }),
        ...(updatedInput && { updatedInput }),
      },
    };
  }

  /**
   * Puts a call to the person before the program asks, and waits for the answer. The hooks they set
   * up there run beside this one: a call one of them refuses has no card, and one they change is
   * shown as changed, or refused where it can't be told into what. After a yes that call goes on as
   * it was shown, and the program still goes by the rules that forbid it there; what it asks then is
   * answered by that yes (`beforeAsking`, `decide`). It is made to ask while one of theirs still runs,
   * so what that one makes of the call is seen. A wait the program ends, or is about to, is a no.
   */
  async #asksFirst(
    call: Extract<Called, { hook_event_name: "PreToolUse" }>,
    input: Record<string, unknown>,
    unchecked: boolean,
    { turnId, within, signal }: Asked,
  ): Promise<HookJSONOutput> {
    if (turnId === null) return refusedAs(NO_TURN);
    const ending = new AbortController();
    const limit = setTimeout(() => ending.abort(), TOOL_CALL_LIMIT_MS - WAIT_ENDS_BEFORE_MS);
    const waits = AbortSignal.any([signal, ending.signal]);
    const { tool_name: tool, tool_use_id: toolUseID, mcp_server: mcpServer } = call;
    try {
      // Looked at again after a yes: one of theirs may have said so only then.
      for (let shown: Call | undefined, cards = 0; ; cards++) {
        const theirs = (await this.#setup?.theirs(waits)) ?? "unclear";
        if (theirs === "refused") return refusedAs(THEIR_HOOK_REFUSED);
        if (theirs === "unclear") return refusedAs(waits.aborted ? DECLINED : THEIR_HOOKS_CHANGE);
        const now = { tool, input: theirs.input ?? input };
        if (shown !== undefined && isSame(shown, now)) {
          this.#answered.set(toolUseID, shown);
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: theirs.open ? "ask" : "allow",
              updatedInput: shown.input,
            },
          };
        }
        if (cards > 1) return refusedAs(THEIR_HOOKS_CHANGE);
        const forbidden = theirs.input && this.#forbids(turnId, now, call.cwd);
        if (forbidden !== undefined) return refusedAs(forbidden);
        const said = await this.#ask(turnId, tool, now.input, {
          toolUseID,
          id: cards === 0 ? toolUseID : `${toolUseID}/changed`,
          signal: waits,
          unchecked,
          reached: this.#refusal(turnId, tool, now.input, call.cwd),
          within,
          ...(mcpServer && { mcpServer }),
        });
        if (said === "no") return refusedAs(DECLINED);
        if (typeof said === "object") return refusedAs(said.refused);
        shown = now;
      }
    } finally {
      clearTimeout(limit);
    }
  }

  /** What a call that a hook changed is refused as, by the bot's rules or for its settings files. */
  #forbids(turnId: string, { tool, input }: Call, cwd: string): string | undefined {
    const folder = this.#folder;
    const ruled =
      this.#rules && folder !== undefined
        ? ruleRefusal(this.#rules, folder, tool, input, cwd)
        : undefined;
    if (ruled !== undefined) return refusalText(ruled.what);
    const { found } = this.#refusal(turnId, tool, input, cwd);
    return found === "refused" ? OWN_SETTINGS_REFUSAL : undefined;
  }

  /**
   * For a bot that asks about a connected tool: the input that starts a helper in the foreground,
   * so the turn goes on while the helper's card waits. None for any other call.
   */
  #waitsForHelper(tool: string, given: object): Record<string, unknown> | undefined {
    if (this.#askFirst.length === 0 || !HELPER_TOOLS.has(tool)) return undefined;
    if ("run_in_background" in given && given.run_in_background === false) return undefined;
    return { ...given, run_in_background: false };
  }

  /**
   * What a session that asks every time says of a call: some tools are refused, the engine's own are
   * left to the callback, those of `QUIET_TOOLS` to Claude Code, and every other call, of a tool not
   * known here too, is put to the person. One kept to the bot's folder first refuses any call with
   * no turn and any tool it doesn't have (`#notKept`). It also puts the web to the person, refuses
   * what `#outside` does, and leaves a helper of the program's own to start.
   */
  #everyTimeSays(turnId: string | null, call: Called): { deny: string } | "ask" | "leave" {
    if (this.#kept && turnId === null) return { deny: NO_TURN };
    if (call.hook_event_name === "PreSkillShellCommand") return { deny: SKILL_COMMAND_ASKS };
    const tool = call.tool_name;
    const mcpServer = call.mcp_server;
    const from = mcpServer && { mcpServer };
    if (this.#notKept(tool, from)) return { deny: NOT_KEPT_TOOL };
    const refused = REFUSED_TOOLS.get(tool);
    if (refused !== undefined) return { deny: refused };
    if (this.#engineTool(tool, from) !== undefined || this.#isOwnOffer(tool, call.tool_input))
      return "leave";
    if (this.#kept && WEB_TOOLS.has(tool)) return "ask";
    const outside = this.#outside(tool, call.tool_input, call.cwd);
    if (outside !== undefined) return { deny: outside };
    if (this.#kept && startsOwnHelper(this.#folder, tool, call.tool_input)) return "leave";
    return QUIET_TOOLS.has(tool) ? "leave" : "ask";
  }

  /**
   * The same, once the bot's folder is looked at for a call that is put to the person. `there`: it
   * would reach another computer, which is asked about for a tool that is let be otherwise too.
   */
  async #everyTimeHeld(said: { deny: string } | "ask" | "leave", cwd: string, there: boolean) {
    const says = there && said === "leave" ? "ask" : said;
    if (says !== "ask" || this.#setup === undefined) return says;
    const refused = await this.#notHeld(cwd);
    return refused === undefined ? says : { deny: refused };
  }

  /** What a session that doesn't ask every time says of a call. */
  async #changeSays(call: Called): Promise<{ deny: string } | "ask" | "leave"> {
    if (this.#asking && startsInWorktree(call.tool_name, call.tool_input)) {
      const can = await this.#setup?.worktrees().catch(() => false);
      if (can === false) return { deny: WORKTREE_NEEDS_NEWER };
    }
    const each = await this.#asksEach(call);
    if (typeof each === "object") return each;
    if (each) return this.#strictSays(call);
    if (this.#asking && this.#setup !== undefined) return this.#plainSays(call);
    const loads = call.hook_event_name === "PreSkillShellCommand";
    return loads && this.#ruleAsks(call.tool_name, (call.tool_input ?? {}) as object)
      ? { deny: SKILL_COMMAND_ASKS }
      : "leave";
  }

  /**
   * Whether each call that isn't a read is put to the person: the bot's folder isn't plain, or a
   * skill or helper that is neither the bot's own nor the program's is at work. From the call that
   * brings one in on, which is refused where the program can't be held to the person's answers.
   */
  async #asksEach(call: Called): Promise<boolean | { deny: string }> {
    const setup = this.#setup;
    if (setup === undefined) return false;
    const plain = await this.#look(setup, call.cwd);
    if (this.strict) return true;
    const refused = await this.#bringsIn(setup, call);
    if (refused !== undefined) return (await this.#hold(setup)) || { deny: refused };
    if (call.agent_id !== undefined && !OWN_HELPERS.has(call.agent_type)) void this.#askEach(setup);
    return this.strict || !plain;
  }

  #isOwn(setup: Setup, name: unknown): Promise<boolean> {
    return setup.isOwnSkill(setup.skillName(name)).catch(() => false);
  }

  /** Has each call ask from here on, for what a call brings in; no when the program can't be held to it. */
  async #hold(setup: Setup): Promise<boolean> {
    if (!this.strict && (await setup.hold().catch(() => false)) !== true) return false;
    this.#strict ??= Promise.resolve(true);
    return true;
  }

  /** What a call is refused as that brings in a skill or helper from elsewhere; none for any other. */
  async #bringsIn(setup: Setup, call: Called): Promise<string | undefined> {
    const given = (call.tool_input ?? {}) as { skill?: unknown; subagent_type?: unknown };
    const loads = call.hook_event_name === "PreSkillShellCommand";
    if (loads || call.tool_name === "Skill") {
      const own = await this.#isOwn(setup, loads ? call.command_name : given.skill);
      return own ? undefined : loads ? SKILL_COMMAND_ASKS : NOT_OWN_SKILL;
    }
    const type = HELPER_TOOLS.has(call.tool_name) ? given.subagent_type : undefined;
    return type === undefined || OWN_HELPERS.has(type) ? undefined : NOT_KEPT_TOOL;
  }

  /**
   * What a bot whose folder isn't plain says of a call: a skill's command, which runs where no card
   * can be put, is refused; the engine's own tools are left to the callback, and one of the
   * program's own helpers and `QUIET_TOOLS` to Claude Code, but for the web and what lies outside
   * the bot's folder, which Claude Code asks about too; every other call is put to the person, or
   * refused while the program can't be held to their answer.
   */
  async #strictSays(call: Called): Promise<{ deny: string } | "ask" | "leave"> {
    if (call.hook_event_name === "PreSkillShellCommand") return { deny: SKILL_COMMAND_ASKS };
    const tool = call.tool_name;
    const from = call.mcp_server && { mcpServer: call.mcp_server };
    if (this.#engineTool(tool, from) !== undefined || this.#isOwnOffer(tool, call.tool_input))
      return "leave";
    const far = WEB_TOOLS.has(tool) || this.#leadsOutside(tool, call.tool_input, call.cwd);
    if (QUIET_TOOLS.has(tool) && !far) return "leave";
    const refused = await this.#notHeld(call.cwd);
    if (refused !== undefined) return { deny: refused };
    return startsOwnHelper(this.#folder, tool, call.tool_input) ? "leave" : "ask";
  }

  /**
   * What a bot in a plain folder says of a call: one that only looks at what is in the bot's folder,
   * keeps notes, or starts or ends work of its own is left to Claude Code, and the engine's own tools
   * to the callback. Every other call is put to the person, of a tool not known here too. A command in
   * a skill's text runs where no card can be put, so there only a look runs.
   */
  async #plainSays(call: Called): Promise<{ deny: string } | "ask" | "leave"> {
    const tool = call.tool_name;
    const input = (call.tool_input ?? {}) as Record<string, unknown>;
    const folder = this.#folder;
    const looks = async () =>
      folder !== undefined &&
      onlyLooks(input.command, folder, call.cwd) &&
      (await this.#setup?.startsAnother(programsOf(input.command), call.cwd)) === false;
    if (call.hook_event_name === "PreSkillShellCommand")
      return tool === "Bash" && !this.#ruleAsks(tool, input) && (await looks())
        ? "leave"
        : { deny: SKILL_COMMAND_ASKS };
    const from = call.mcp_server && { mcpServer: call.mcp_server };
    if (this.#engineTool(tool, from) !== undefined || this.#isOwnOffer(tool, input)) return "leave";
    if (tool === "Bash") return (await looks()) ? "leave" : "ask";
    if (HELPER_TOOLS.has(tool))
      return Object.keys(input).every((field) => HELPER_HERE.has(field)) ? "leave" : "ask";
    const places = programPlaces(call);
    const field = WRITE_TOOLS.get(tool);
    if (field !== undefined) return isIn(places.notes, input[field]) ? "leave" : "ask";
    if (EACH_ALONE.get(tool)?.(input)) return "ask";
    if (PLAIN_QUIET_TOOLS.has(tool)) return "leave";
    if (!QUIET_TOOLS.has(tool) || WEB_TOOLS.has(tool)) return "ask";
    if (!this.#leadsOutside(tool, input, call.cwd)) return "leave";
    return tool === READ_TOOL &&
      [places.notes, ...places.outputs].some((at) => isIn(at, input.file_path))
      ? "leave"
      : "ask";
  }

  /** What a call in `cwd` that needs a yes is refused as, while the program can't be held to it. */
  async #notHeld(cwd: string): Promise<string | undefined> {
    const strict = this.#strict;
    const holds = await this.#setup?.holds().catch(() => false);
    const held = await (strict ?? true);
    if (holds === true && held) return undefined;
    if (holds === "late" || (holds === true && this.#strict === undefined)) return NOT_NOW;
    this.#unheld = true;
    const older = await this.#setup?.needsNewer(this.#foundAt ?? cwd).catch(() => false);
    if (older !== true) return NOT_THIS_RUN;
    this.#needsNewer = true;
    return WORKTREE_NEEDS_NEWER;
  }

  /** Whether a session kept to the bot's folder doesn't have `tool`: not on its list, nor the engine's. */
  #notKept(tool: string, options?: Pick<ToolOptions, "mcpServer">): boolean {
    return this.#kept && !KEPT_TOOLS.has(tool) && this.#engineTool(tool, options) === undefined;
  }

  /**
   * What a session kept to the bot's folder tells the bot of a read outside it; none for any other
   * call. A path goes by where it leads, links followed, with a `..` taken before a link or after
   * it; a pattern by its part before the first wildcard, and by the last whole folder in that part,
   * which the program may look from. Paths are taken as Claude Code takes them: trimmed, from
   * `cwd`. One file handed to the task isn't outside.
   */
  #outside(tool: string, given: unknown, cwd?: string): string | undefined {
    if (!this.#kept) return undefined;
    if (tool === "Skill") {
      const { skill } = (given ?? {}) as { skill?: unknown };
      const name = this.#setup?.skillName(skill) ?? skill;
      const own = this.#folder !== undefined && isOwnSkill(this.#folder, name);
      return own ? undefined : NOT_OWN_SKILL;
    }
    return this.#leadsOutside(tool, given, cwd) ? OUTSIDE_FOLDER : undefined;
  }

  /** Whether a call that reads may read outside the bot's folder. */
  #leadsOutside(tool: string, given: unknown, cwd?: string): boolean {
    const reads = this.#placesRead(tool, given, cwd);
    if (reads === undefined) return false;
    const folder = this.#folder;
    if (folder === undefined || reads.unclear) return true;
    return reads.places.some(([from, path]) => leadsOut(folder, from, path));
  }

  /** The other computers that a call which reads would reach, by name; none of them looked at. */
  #readsThere(tool: string, given: unknown, cwd?: string): string[] {
    const reads = this.#placesRead(tool, given, cwd);
    if (reads === undefined || this.#folder === undefined) return [];
    const look = near(this.#folder);
    const others = ([from, path]: [string, string]) =>
      [path, path.replace(/^~(?=[\\/]|$)/u, () => this.#home)]
        .map((each) => pathReadings(each, from))
        .flatMap(look.others);
    // A pattern is read from the place before it, so on another computer that one says it all.
    const [first, ...rest] = reads.places;
    const found = first === undefined ? [] : others(first);
    return [...new Set(found.length > 0 ? found : rest.flatMap(others))];
  }

  /**
   * The places a call that reads looks from, each with the folder it is read from, and whether what
   * else it may read isn't sure; undefined for a call that reads none.
   */
  #placesRead(
    tool: string,
    given: unknown,
    cwd: string | undefined,
  ): { places: [from: string, path: string][]; unclear: boolean } | undefined {
    const input = (typeof given === "object" && given !== null ? given : {}) as Record<
      string,
      unknown
    >;
    const field = PLACE_READ.get(tool);
    if (field === undefined) return undefined;
    const folder = this.#folder;
    const place = input[field] === undefined && PLACE_OPTIONAL.has(tool) ? "" : input[field];
    if (folder === undefined || typeof place !== "string") return { places: [], unclear: true };
    const path = place.trim();
    const handed = this.#filesFolder !== undefined && isFileInside(this.#filesFolder, path);
    // A pattern leads on from any path, so for one a handed file is a place like any other.
    if (handed && tool !== "Glob") return undefined;
    const from = cwd ?? folder;
    const places: [string, string][] = [[from, path]];
    if (tool !== "Glob") return { places, unclear: false };
    const pattern = typeof input.pattern === "string" ? input.pattern.trim() : "";
    const base = resolve(from, path);
    const all = SIGNED?.test(pattern) ? undefined : spelledOut(pattern);
    if (all === undefined) {
      const named = pattern.split(/[{},]/u).filter((each) => computerOf(each) !== undefined);
      return {
        places: [...places, ...named.map((each) => [base, each] as [string, string])],
        unclear: true,
      };
    }
    // As written too: a program may look from the last folder before the braces. And each without
    // its brackets and escapes, as a program may take what they hold for plain characters.
    const starts = new Set<string>();
    let unclear = false;
    for (const each of [pattern, ...all].flatMap((one) => [one, unsigned(one)])) {
      unclear ||= each.includes("..");
      const start = each.split(WILDCARD, 1)[0]!;
      starts.add(start).add((start === each ? ABOVE : FOLDERS).exec(start)?.[0] ?? "");
    }
    for (const start of starts) places.push([base, start]);
    return { places, unclear };
  }

  /**
   * The one place a call reads or searches, for its card: where that really is, links followed. None
   * where every way to read the path doesn't lead to one place on this computer, where it names no
   * path or its pattern may lead on from it, or where the place can't be shown whole as it is. Only
   * a path worth it is looked at, beside everything else, and one that takes too long has none.
   */
  #placeOf(
    tool: string,
    input: Record<string, unknown>,
    cwd: string | undefined,
  ): Promise<Located | undefined> | undefined {
    const folder = this.#folder;
    const search = SEARCHES.has(tool);
    const path = search ? input.path : input.file_path;
    if (folder === undefined || (!search && tool !== READ_TOOL)) return undefined;
    if (typeof path !== "string" || path.trim() === "" || path.trim().startsWith("~"))
      return undefined;
    if (cwd === undefined && !isAbsolute(path)) return undefined;
    if (tool === "Glob" && !(typeof input.pattern === "string" && NAMES_ONLY.test(input.pattern)))
      return undefined;
    const readings = pathReadings(path, cwd ?? folder);
    const found = lookedAtHere((disk): Located | undefined => {
      const look = near(folder, disk);
      if (look.others(readings).length > 0) return undefined;
      const [at, ...more] = new Set(readings.map((each) => systemPath(each, look)));
      if (at === undefined || more.length > 0) return undefined;
      const name = basename(at);
      const home = systemPath(this.#home, look);
      const folderIn = fromHome(dirname(at), home);
      // The top of a disk has no name, and the user's own folder has theirs: it is said only as "~",
      // so neither is one below it that is spelled in another case.
      const rest = at.slice(home.length);
      const own = at.slice(0, home.length).toLowerCase() === home.toLowerCase();
      if (name === "" || (own && rest === "")) return undefined;
      if (own && /^[\\/]/u.test(rest) && folderIn === dirname(at)) return undefined;
      if (at.length > APPROVAL_PATH_MAX_CHARS || !isPlainlyShown(at)) return undefined;
      const asGiven = at === path;
      return {
        place: { name, folder: folderIn, ...(search && { search }), ...(asGiven && { asGiven }) },
        ...(!search &&
          (asGiven ? scopeForRead(at, home, folder, look) : { scope: "once" as const })),
      };
    }, this.#reach);
    return found.then(
      (place) => (place === "silent" ? undefined : place),
      () => undefined,
    );
  }

  /** The pattern this call of `tool` is put to the person for, whatever the mode, or none. */
  #askRule(tool: string, given: object): string | undefined {
    const input = given as Record<string, unknown>;
    return denyingRule(this.#askFirst, tool, input) ?? resourceRule(this.#askFirst, tool, input);
  }

  /** Whether this call of `tool` is put to the person, whatever the mode. */
  #ruleAsks(tool: string, input: object): boolean {
    return this.#askRule(tool, input) !== undefined;
  }

  /** Whether a call is for what the engine's own tool server offers to read: nothing, and no card. */
  #isOwnOffer(tool: string, given: unknown): boolean {
    const own = ownServer(this.#engine)?.name;
    return (
      own !== undefined && isAboutOffers(tool) && (given as { server?: unknown })?.server === own
    );
  }

  /**
   * The tool server a call asks for what it offers to read, where the bot asks before changes: it
   * asks as the server's own tools do. None for the engine's own, and for any other call.
   */
  #offers(tool: string, input: object): string | undefined {
    if (!this.#asking || this.#isOwnOffer(tool, input)) return undefined;
    return offeringServer(tool, input as Record<string, unknown>);
  }

  /** Whether a call names no tool server while the bot would ask about it: no card could say which. */
  #asksOfAll(tool: string, given: object): boolean {
    const input = given as Record<string, unknown>;
    if (!isForAllServers(tool, input)) return false;
    // One that every such session refuses is refused in its own words.
    const refused = this.#kept || (this.#everyTime && REFUSED_TOOLS.has(tool));
    return (this.#asking && !refused) || resourceRule(this.#askFirst, tool, input) !== undefined;
  }

  /** Answers Claude Code's permission callback for a tool call of the turn `turnId`. */
  async decide(
    turnId: string | null,
    toolName: string,
    input: Record<string, unknown>,
    options: ToolOptions,
    /** The call shown that waits for this one, a helper's (`RequestEvent.within`). */
    within?: string,
  ): Promise<PermissionResult> {
    const result = await this.#decide(turnId, toolName, input, options, within);
    if (result.behavior === "allow" && this.#judged.has(options.toolUseID))
      this.#judged.set(options.toolUseID, "let");
    return result;
  }

  async #decide(
    turnId: string | null,
    toolName: string,
    input: Record<string, unknown>,
    options: ToolOptions,
    within: string | undefined,
  ): Promise<PermissionResult> {
    const toolUseID = options.toolUseID;
    if (turnId === null) return { behavior: "deny", message: NO_TURN, toolUseID };
    if (this.#notKept(toolName, options))
      return { behavior: "deny", message: NOT_KEPT_TOOL, toolUseID };
    const ruleAsked = this.#ruleAsks(toolName, input);
    const reason = options.decisionReason;
    if (!this.#asking && !ruleAsked && reason !== undefined && STOPS_AT_DELETE.test(reason))
      return { behavior: "deny", message: stoppedDelete(reason), toolUseID };
    const letBe = this.#letBe.get(toolUseID);
    if (letBe !== undefined) {
      if (isSame(letBe, { tool: toolName, input }))
        return { behavior: "allow", updatedInput: input, toolUseID };
      this.#letBe.delete(toolUseID);
      this.#judged.set(toolUseID, "asked");
    }
    // The program asks about a skill only when it brings more than words: another of the same name.
    const setup = this.#everyTime ? undefined : this.#setup;
    if (toolName === "Skill" && setup !== undefined && !(await this.#hold(setup)))
      return { behavior: "deny", message: NOT_OWN_SKILL, toolUseID };
    if (toolName === ASK_TOOL) {
      const questions = readQuestions(input);
      const single = questions.length === 1;
      const answers = await Promise.all(
        questions.map((question, index) => {
          const id = single ? toolUseID : `${toolUseID}/${index + 1}`;
          const offered = [...question.options, DECLINE_OPTION];
          const several = question.several ? { several: true as const } : {};
          const event = request(turnId, id, "question", question.question, offered, several);
          return this.#wait(event, true, options.signal);
        }),
      );
      // Cancelling withdraws the whole call. Decline belongs to just the question it answered.
      if (!answers.every((answer) => answer !== null) || answers.every(declined)) {
        return { behavior: "deny", message: "User declined to answer.", toolUseID };
      }
      const given = questions.map((question, index) => {
        const answer = answers[index]!;
        if (declined(answer)) return [question.question, "User skipped this question."];
        const words =
          "text" in answer
            ? answer.text
            : question.options.find(({ id }) => id === answer.optionId)?.label;
        return [question.question, words ?? ""];
      });
      const updatedInput = {
        questions: questions.map(({ entry }) => entry),
        answers: Object.fromEntries(given),
      };
      return { behavior: "allow", updatedInput, toolUseID };
    }
    if (this.#asksOfAll(toolName, input))
      return { behavior: "deny", message: NAME_A_SERVER, toolUseID };
    const held = this.#asking || this.#working || ruleAsked;
    if ((!held && !this.#asksThere) || this.#readsHanded(toolName, input)) {
      return { behavior: "allow", updatedInput: input, toolUseID };
    }
    const cwd = this.#toolFolders.get(toolUseID);
    this.#toolFolders.delete(toolUseID);
    const outside = this.#outside(toolName, input, cwd);
    if (outside !== undefined) return { behavior: "deny", message: outside, toolUseID };
    const reached = this.#refusal(turnId, toolName, input, cwd);
    const { found, other } = reached;
    if (!held && other.length === 0) return { behavior: "allow", updatedInput: input, toolUseID };
    if (found === "refused" || (found === "unchecked" && this.#working)) {
      return {
        behavior: "deny",
        message: this.#working ? WORK_SETTINGS_REFUSAL : OWN_SETTINGS_REFUSAL,
        toolUseID,
      };
    }
    const asks = ruleAsked || other.length > 0;
    if ((!this.#asking || this.#isOwnOffer(toolName, input)) && !asks)
      return { behavior: "allow", updatedInput: input, toolUseID };
    const unchecked = found === "unchecked";
    const engineTool = this.#engineTool(toolName, options);
    const count =
      engineTool !== undefined && OWN_TASK_TOOLS.has(engineTool)
        ? this.#startedTask(turnId)
        : undefined;
    // The engine asks about the tools it named itself, as the call comes to it.
    if (
      engineTool !== undefined &&
      (this.#engine?.asks?.tools.includes(engineTool) || runsWithNoCard(engineTool, count))
    ) {
      return { behavior: "allow", updatedInput: input, toolUseID };
    }
    // Said yes to before the program asked (`#asksFirst`). Another input is another question.
    const answered = this.#answered.get(toolUseID);
    this.#answered.delete(toolUseID);
    if (answered !== undefined && isSame(answered, { tool: toolName, input }))
      return {
        behavior: "allow",
        updatedInput: input,
        toolUseID,
        decisionClassification: "user_temporary",
      };
    // A yes to another computer is for this one call.
    const lasting = other.length > 0 ? [] : this.#lasting(turnId, options.suggestions ?? []);
    const said = await this.#ask(turnId, toolName, input, {
      ...options,
      id: answered === undefined ? toolUseID : `${toolUseID}/changed`,
      lasts: lasting.length > 0 && !options.suppressAlwaysAllowRule,
      unchecked,
      reached,
      cwd,
      within,
    });
    if (typeof said === "object") return { behavior: "deny", message: said.refused, toolUseID };
    if (this.#working && this.#refusal(turnId, toolName, input, cwd).found !== undefined)
      return { behavior: "deny", message: WORK_SETTINGS_REFUSAL, toolUseID };
    if (said === "once") {
      return {
        behavior: "allow",
        updatedInput: input,
        toolUseID,
        decisionClassification: "user_temporary",
      };
    }
    if (said === "always") {
      return {
        behavior: "allow",
        updatedInput: input,
        updatedPermissions: lasting,
        toolUseID,
        decisionClassification: "user_permanent",
      };
    }
    return {
      behavior: "deny",
      message: DECLINED,
      toolUseID,
      decisionClassification: "user_reject",
    };
  }

  /**
   * Puts one call to the person and gives their answer. `lasts`: whether Claude Code has a rule to
   * keep for an "Always allow"; not known where it wasn't asked yet, and the action's own `exact` says
   * then whether the bot's list can hold it. `reached`: the other computers it would reach, which the
   * card names. A yes to that is for this one call, and lets its check for the bot's settings files
   * look there (`#there`).
   */
  async #ask(
    turnId: string,
    toolName: string,
    input: Record<string, unknown>,
    {
      toolUseID,
      id,
      signal,
      unchecked,
      reached: { other, sure },
      cwd: from,
      lasts,
      within,
      mcpServer,
      ...told
    }: Told & {
      readonly toolUseID: string;
      readonly id: string;
      readonly signal: AbortSignal;
      readonly unchecked: boolean;
      readonly reached: Pick<Checked, "other" | "sure">;
      readonly cwd?: string | undefined;
      readonly lasts?: boolean;
      readonly within: string | undefined;
      readonly mcpServer?: ToolOptions["mcpServer"];
    },
  ): Promise<"once" | "always" | "no" | { readonly refused: string }> {
    const ruleAsked = this.#ruleAsks(toolName, input);
    const engineTool = this.#engineTool(toolName, mcpServer && { mcpServer });
    const { exact, botReason, ...does } = approvalAction(toolName, input, this.#folder, unchecked);
    const cwd = from ?? this.#given.get(toolUseID)?.cwd;
    const there = other.length > 0;
    const looks = there ? undefined : this.#placeOf(toolName, input, cwd);
    const asked = { turnId };
    this.#placing.add(asked);
    // Any other call's card is up at once.
    const { place, scope, readFolders, externalDisk } = (looks && (await looks)) ?? {};
    // Its turn ended meanwhile: no card is left for anyone to answer.
    if (!this.#placing.delete(asked)) return "no";
    // The bot's own words for a command could take back what this says.
    const reason = otherComputerWords(other, sure);
    const said = reason !== undefined ? { reason } : botReason && { botReason };
    const always =
      !this.#kept &&
      !there &&
      !ruleAsked &&
      !toolName.startsWith("mcp__") &&
      toolName !== READ_TOOL &&
      (lasts ?? exact === true);
    const choices = always
      ? [ALLOW_ONCE, ALWAYS_ALLOW, DECLINE_OPTION]
      : [ALLOW_ONCE, DECLINE_OPTION];
    // What a server offers to read goes by the server, as the bot's list has it where it does.
    const server = resourceRule(this.#askFirst, toolName, input) ?? this.#offers(toolName, input);
    const event =
      engineTool === undefined
        ? request(
            turnId,
            id,
            "approval",
            (server && offerPrompt(toolName, input, server)) ??
              approvalPrompt(toolName, input, told, cwd === this.#folder ? undefined : cwd),
            choices,
            {
              // Kept to the bot's folder, or asked by its list, nothing can be allowed for good, by
              // the app either. Nor can what a server offers, as its tools can't.
              action: {
                ...does,
                ...said,
                ...startsIn({ ...does, ...said }, this.#folder, cwd),
                ...(server !== undefined && { tool: server }),
                ...(place !== undefined && { place }),
                ...(exact &&
                  !this.#kept &&
                  !there &&
                  server === undefined &&
                  !ruleAsked &&
                  (toolName === READ_TOOL
                    ? {
                        readScope: scope ?? "once",
                        ...(readFolders && { readFolders }),
                        ...(externalDisk && { externalDisk }),
                      }
                    : { exact })),
              },
              itemId: toolUseID,
              ...(within !== undefined && { within }),
              ...(ruleAsked && { ruleAsked }),
            },
          )
        : request(turnId, id, "approval", engineCard(this.#engine!, engineTool, input), choices, {
            itemId: toolUseID,
            ...(within !== undefined && { within }),
            ...cardDetails(engineTool, input),
          });
    const answer = await this.#wait(event, false, signal);
    const choice = answer && "optionId" in answer ? answer.optionId : DECLINE;
    if (there && choice === ALLOW_ONCE.id) {
      const refused = await this.#there(toolName, input, cwd, other);
      // Stopped meanwhile: no yes goes out any more.
      if (signal.aborted) return "no";
      if (refused === undefined) return "once";
      if (this.#rules !== undefined || this.#askFirst.length > 0) {
        const silent = refused === SETTINGS_UNKNOWN;
        this.#blocked.set(toolUseID, silent ? NO_ANSWER_BLOCKED : OWN_SETTINGS_BLOCKED);
      }
      return { refused };
    }
    return choice === ALLOW_ONCE.id ? "once" : choice === ALWAYS_ALLOW.id ? "always" : "no";
  }

  /**
   * The engine's tool a call is of, by its server's name as the engine gave it at launch: a tool of
   * any other server, whatever it is called, is none.
   */
  #engineTool(toolName: string, options: Pick<ToolOptions, "mcpServer"> = {}): string | undefined {
    const server = ownServer(this.#engine)?.name;
    const prefix = `mcp__${server}__`;
    if (server === undefined || !toolName.startsWith(prefix)) return undefined;
    if (options.mcpServer !== undefined && options.mcpServer.name !== server) return undefined;
    return toolName.slice(prefix.length);
  }

  /** Counts one more call of `OWN_TASK_TOOLS` in the turn `turnId`; the count with it. */
  #startedTask(turnId: string): number {
    if (this.#tasks?.turnId !== turnId) this.#tasks = { turnId, count: 0 };
    return ++this.#tasks.count;
  }

  /**
   * A read of one file handed to the task: Claude Code's read tool, its path a plain file below
   * the task's files folder with no link on the way. A write, an edit or a command there is asked.
   */
  #readsHanded(toolName: string, input: Record<string, unknown>): boolean {
    const folder = this.#filesFolder;
    const path = input.file_path;
    return (
      toolName === READ_TOOL &&
      folder !== undefined &&
      typeof path === "string" &&
      isFileInside(folder, path)
    );
  }

  /**
   * The one check of the callback and the hook, when asking or with rules: a write by a file-writing tool to one
   * of the bot's own settings files, or a command whose text names one, is refused. A relative path
   * is read from the bot's folder and from `cwd`, the folder Claude Code says it is in. The listed
   * places are looked up again at a turn's first check. With it, the other computers that the call,
   * or one that reads, would reach: nothing there is looked at.
   */
  #refusal(
    turnId: string | null,
    toolName: string,
    input: Record<string, unknown>,
    cwd?: string,
  ): Checked {
    const own = this.#own;
    if (own === undefined || this.#folder === undefined)
      return { found: undefined, other: [], sure: [] };
    if (turnId !== this.#ownTurn) {
      this.#ownTurn = turnId;
      this.#toolFolders.clear();
      own.refresh();
    }
    const what = this.#reaching(toolName, input, cwd);
    if (what === undefined) {
      const read = this.#asksThere ? this.#readsThere(toolName, input, cwd) : [];
      return { found: undefined, other: read, sure: read };
    }
    const { found, ...reached } = own.check(what);
    // With nobody asked, nothing there is looked at: a name of its settings files is enough.
    const names = !this.#asksThere && reached.other.length > 0 && own.namesThere(what);
    // What a connected tool does with a text isn't known here.
    const asks = this.#asksThere && !toolName.startsWith("mcp__");
    return {
      found:
        found === "named" || names ? "refused" : found === "unchecked" ? "unchecked" : undefined,
      ...(asks ? reached : { other: [], sure: [] }),
    };
  }

  /** What a call writes to or runs, and the folders that is read from; none for any other call. */
  #reaching(tool: string, input: Record<string, unknown>, cwd?: string): Reaching | undefined {
    const folder = this.#folder!;
    const cwds = cwd === undefined || cwd === folder ? [folder] : [folder, cwd];
    const path = input[WRITE_TOOLS.get(tool) ?? ""];
    if (typeof path === "string") return { path, cwds };
    return typeof input.command === "string" ? { command: input.command, cwds } : undefined;
  }

  /**
   * What a call that writes or runs a command is refused as once the computers named in `other` may
   * be looked at: it reaches one of the bot's settings files there, or it couldn't be told.
   */
  async #there(
    tool: string,
    input: Record<string, unknown>,
    cwd: string | undefined,
    other: readonly string[],
  ): Promise<string | undefined> {
    const what = this.#reaching(tool, input, cwd);
    const found = what && (await this.#own?.checkThere(what, other));
    if (found === "silent") return SETTINGS_UNKNOWN;
    if (found !== "named" && !(found === "unchecked" && this.#working)) return undefined;
    if (this.#working) return WORK_SETTINGS_REFUSAL;
    return this.#asking ? OWN_SETTINGS_REFUSAL : refusalText(OWN_SETTINGS_BLOCKED.what);
  }

  /**
   * What "Always allow" hands back: Claude Code's suggestions as they are, but when asking only
   * those that add rules, each one unable to allow a write to a settings file or a command naming
   * one. A change of mode (accepting edits, bypassing), a removal or replacement of rules, and a
   * rule for a tool that writes or runs anything wider are never handed back; when nothing is
   * left, "Always allow" is not offered.
   */
  #lasting(turnId: string | null, suggestions: readonly PermissionUpdate[]): PermissionUpdate[] {
    if (!this.#asking) return [...suggestions];
    return suggestions.filter(
      (update) =>
        update.type === "addRules" &&
        (update.behavior !== "allow" || update.rules.every((rule) => this.#safeRule(turnId, rule))),
    );
  }

  /** A rule that allows a reading tool, or one exact command (no wildcard) that names no listed place. */
  #safeRule(turnId: string | null, rule: PermissionRuleValue): boolean {
    if (READING_TOOLS.has(rule.toolName)) return true;
    const content = rule.ruleContent?.trim() ?? "";
    return (
      SHELL_TOOLS.has(rule.toolName) &&
      content !== "" &&
      !content.includes("*") &&
      isFree(this.#refusal(turnId, rule.toolName, { command: content }))
    );
  }

  /** Emits the answered request; Claude Code gets its result once every part is answered. */
  answer(requestId: string, answer: RequestAnswer): void {
    const waiting = this.#waiting.get(requestId);
    if (!waiting) throw new Error(`no open request ${requestId}`);
    const fits =
      "optionId" in answer
        ? waiting.event.options.some((option) => option.id === answer.optionId)
        : waiting.freeText;
    if (!fits) throw new Error(`request ${requestId} does not take that answer`);
    this.#waiting.delete(requestId);
    this.#emit({ ...waiting.event, status: "answered" });
    waiting.settle(answer);
  }

  /** Declines what a turn left waiting. Its events are settled with the turn's other open work. */
  forget(turnId: string): void {
    for (const each of this.#placing) if (each.turnId === turnId) this.#placing.delete(each);
    this.#answered.clear();
    this.#letBe.clear();
    this.#given.clear();
    for (const [id, waiting] of this.#waiting) {
      if (waiting.event.turnId !== turnId) continue;
      this.#waiting.delete(id);
      waiting.settle(null);
    }
  }

  #wait(
    event: RequestEvent,
    freeText: boolean,
    signal: AbortSignal,
  ): Promise<RequestAnswer | null> {
    return new Promise((resolve) => {
      const withdrawn = () => {
        if (!this.#waiting.delete(event.id)) return;
        this.#emit({ ...event, status: "dismissed" });
        resolve(null);
      };
      this.#waiting.set(event.id, { event, freeText, settle: resolve });
      signal.addEventListener("abort", withdrawn, { once: true });
      this.#emit(event);
      if (signal.aborted) withdrawn();
    });
  }
}

/** Whether the check found nothing against a call, on this computer or by going to another. */
const isFree = ({ found, other }: Pick<Checked, "found" | "other">) =>
  found === undefined && other.length === 0;

/** What the hook before a tool says to have a call not run, with what its bot is told. */
const refusedAs = (reason: string): HookJSONOutput => ({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: reason,
  },
});

/** What a call was given, as a hook is told. */
const recordOf = ({ tool_input: given }: { readonly tool_input: unknown }) =>
  (typeof given === "object" && given !== null ? given : {}) as Record<string, unknown>;

/** Whether two calls are one: the same tool, given the same. */
function isSame(one: Call, other: Call): boolean {
  const sorted = (_key: string, value: unknown) =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)))
      : value;
  return (
    one.tool === other.tool &&
    JSON.stringify(one.input, sorted) === JSON.stringify(other.input, sorted)
  );
}

/** Whether a call starts a helper in the cloud, or for a team: a program of its own. */
function startsElsewhere(tool: string, given: object): boolean {
  if (!HELPER_TOOLS.has(tool)) return false;
  const { isolation, team_name: team } = given as { isolation?: unknown; team_name?: unknown };
  return team !== undefined || (isolation !== undefined && isolation !== "worktree");
}

/** Whether a call takes the bot into a git worktree, or starts a helper in one. */
function startsInWorktree(tool: string, given: unknown): boolean {
  if (tool === "EnterWorktree") return true;
  return (
    HELPER_TOOLS.has(tool) && (given as { isolation?: unknown } | null)?.isolation === "worktree"
  );
}

/**
 * Where Claude Code itself keeps something for this conversation: the bot's `notes`, and the
 * `outputs` of its calls, too long to be shown at once or still being written. By the path it gives
 * for the conversation; nothing there is opened.
 */
function programPlaces(call: Called): { notes?: string; outputs: string[] } {
  const { transcript_path: transcript, session_id: session } = call;
  if (!session || basename(transcript ?? "") !== `${session}.jsonl`) return { outputs: [] };
  const project = dirname(transcript);
  const user = process.getuid?.();
  const passing = join(
    user === undefined ? "claude" : `claude-${user}`,
    basename(project),
    session,
  );
  return {
    notes: join(project, "memory"),
    outputs: [join(project, session), join("/tmp", passing), join(tmpdir(), passing)],
  };
}

/** Whether `path` is a whole path that leads into `place`; one on a share, by its spelling. */
const isIn = (place: string | undefined, path: unknown): boolean =>
  place !== undefined &&
  typeof path === "string" &&
  isAbsolute(path) &&
  !leadsOut(place, place, path);

/** Whether a call reads or writes only what Claude Code keeps for this conversation. */
function isProgramFile(call: Called): boolean {
  const { notes, outputs } = programPlaces(call);
  const { file_path: path } = recordOf(call);
  const reads = call.tool_name === READ_TOOL;
  if (!reads && !WRITE_TOOLS.has(call.tool_name)) return false;
  return [notes, ...(reads ? outputs : [])].some((place) => isIn(place, path));
}

const skillFile = (name: string) => join(".claude", "skills", name, "SKILL.md");

/**
 * Whether `name` is a skill or command in the bot's folder, and its file is really there. A skill
 * of a folder above goes before a command of the same name, so such a command isn't the bot's.
 */
function isOwnSkill(folder: string, name: unknown): boolean {
  if (typeof name !== "string") return false;
  const own = name.trim().replace(/^\//u, "");
  if (own === "" || /^\.|[/\\]/u.test(own)) return false;
  const has = (file: string) => !leadsOut(folder, folder, file) && existsSync(join(folder, file));
  const { leads } = near(folder);
  // One that a link takes to another computer counts as there, and isn't looked for.
  const above = (file: string) => leads(file) !== undefined || existsSync(file);
  return (
    has(skillFile(own)) ||
    (has(join(".claude", "commands", `${own}.md`)) &&
      !foldersAbove(folder).some((at) => above(join(at, skillFile(own)))))
  );
}

/** Where Claude Code finds agents: its folder of them, or by way of a git repository's settings. */
const AGENT_PLACES = [join(".claude", "agents"), ".git"];

/**
 * Whether a call starts one of Claude Code's own helpers and asks for nothing more. Not while the
 * bot's folder or one above has a folder of agents or is a git repository, as a file found that way
 * can describe one of the same name anew: each is only looked for, never opened, and one that can't
 * be looked for counts.
 */
function startsOwnHelper(folder: string | undefined, tool: string, given: unknown): boolean {
  if (folder === undefined || !HELPER_TOOLS.has(tool)) return false;
  if (typeof given !== "object" || given === null) return false;
  if (!Object.keys(given).every((field) => PLAIN_HELPER.has(field))) return false;
  if ("subagent_type" in given && !OWN_HELPERS.has(given.subagent_type)) return false;
  try {
    const { leads } = near(folder);
    return [folder, ...foldersAbove(folder)].every((at) =>
      AGENT_PLACES.every(
        (place) =>
          leads(join(at, place)) === undefined &&
          lstatSync(join(at, place), { throwIfNoEntry: false }) === undefined,
      ),
    );
  } catch {
    return false;
  }
}

/** Every folder `folder` is in, by its path as given and by where it leads. */
export function foldersAbove(folder: string): string[] {
  const above = new Set<string>();
  for (const start of [folder, systemPath(folder)])
    for (let at = start; dirname(at) !== at;) above.add((at = dirname(at)));
  return [...above];
}

/** The names of the bot's own skills and commands: all that a session kept to its folder is given. */
export function ownSkills(folder: string): string[] {
  const listed = (kind: string) => {
    try {
      return readdirSync(join(folder, ".claude", kind));
    } catch {
      return [];
    }
  };
  const commands = listed("commands").filter((file) => file.endsWith(".md"));
  const names = [...listed("skills"), ...commands.map((file) => basename(file, ".md"))];
  // One name the SDK doesn't take would keep the session from opening.
  return [...new Set(names)].filter(
    (name) => /^[\p{L}\p{N}_-]+(?:[ .][\p{L}\p{N}_-]+)*$/u.test(name) && isOwnSkill(folder, name),
  );
}

const declined = (answer: RequestAnswer) => "optionId" in answer && answer.optionId === DECLINE;

function request(
  turnId: string,
  id: string,
  kind: "question" | "approval",
  prompt: string,
  options: readonly RequestOption[],
  extra: Pick<
    RequestEvent,
    "action" | "itemId" | "within" | "text" | "textCut" | "ownerOnly" | "ruleAsked" | "several"
  > = {},
): RequestEvent {
  return { type: "request", turnId, id, kind, prompt, options, status: "open", ...extra };
}

function readQuestions(input: Record<string, unknown>): Question[] {
  const questions = Array.isArray(input.questions) ? input.questions : [];
  const parts = questions.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const { question, header, options, multiSelect } = entry as Record<string, unknown>;
    if (typeof question !== "string") return [];
    const choices = (Array.isArray(options) ? options : [])
      .map((option: { label?: unknown; description?: unknown } | null) => option ?? {})
      .flatMap(({ label, description }) =>
        typeof label === "string" ? [{ label, description }] : [],
      )
      .map(({ label, description }, at) => questionChoice(String(at + 1), label, description));
    return [{ entry, question, header, options: choices, several: multiSelect === true }];
  });
  const prompts = questionPrompts(parts);
  // Claude Code keys answers by question text, so send back the same words the cards show.
  return parts.map(({ entry, question, options, several }, index) => {
    const prompt = prompts[index]!;
    return {
      entry: prompt === question ? entry : { ...entry, question: prompt },
      question: prompt,
      options,
      several,
    };
  });
}

/**
 * The command itself when there is one, the tool and the file's full path for one that reads,
 * writes or edits a file (see `shownPath`), and the tool and the whole address or search for one
 * that goes online: the person approves what runs or what is opened, not a summary of it. In words
 * what makes or deletes a working copy or outlasts the conversation (`aloneWords`). Claude Code's own
 * title when the input names none of them, or a path it cannot show. `cwd`: the folder it runs in.
 */
function approvalPrompt(
  toolName: string,
  input: Record<string, unknown>,
  options: Told = {},
  cwd?: string,
): string {
  if (typeof input.command === "string" && input.command.trim() !== "") return input.command;
  const path = shownPath(input.file_path);
  if (path !== undefined) return `${toolName}: ${path}`;
  const web = input[WEB_ASKED.get(toolName) ?? ""];
  if (typeof web === "string" && web.trim() !== "") return `${toolName}: ${web}`;
  if (EACH_ALONE.get(toolName)?.(input)) return aloneWords(toolName, input, cwd);
  if (options.title) return options.title;
  const named = [options.displayName, options.description].filter(Boolean).join(": ");
  return named || toolName;
}

/** When a task set for later runs, in a routine's words where they can say it, else as it is given. */
function cronSaid(cron: string, once: boolean): string {
  if (cron === "") return "not said";
  const date = once ? cronDateWords(cron) : null;
  if (once) return date === null ? `Once (${cron})` : `Once, ${date}`;
  const words = cronWords(cron);
  return words === null ? cron : `${words[0]!.toUpperCase()}${words.slice(1)}`;
}

/** What a call of `EACH_ALONE` does, for its card: which working copy, and what is lost with it. */
function aloneWords(tool: string, input: Record<string, unknown>, cwd: string | undefined): string {
  const copy = "separate copy of the project";
  const inGit = (name: unknown) => `(git worktree ${plainly(name) ?? ""}`.trimEnd() + ")";
  if (tool === "EnterWorktree") {
    const path = plainly(input.path);
    if (path !== undefined) {
      const short = fromHome(String(input.path), homedir());
      // Only a `~` put there here stands bare: one the call gave stays in quotes, as it is.
      const at = short === input.path ? path : plainly(short, /^[\p{L}\p{N}_./@~ -]+$/u);
      return `Work in the ${copy} at ${at}`;
    }
    return `Make a ${copy} and work in it ${inGit(input.name)}`;
  }
  if (tool === "ExitWorktree") {
    const which = /[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/u.exec(cwd ?? "")?.[1] ?? cwd;
    const leaves = `Leave the ${copy} ${inGit(which)}`;
    if (input.action === "keep") return `${leaves} and keep it`;
    const lost = "Changes in it that aren't committed or merged are lost.";
    return `${leaves} and delete it${input.discard_changes ? `. ${lost}` : ""}`;
  }
  /** The bot's own words, in one line, so that none of them can stand as a line of the card's. */
  const said = (words: unknown) =>
    typeof words === "string" ? cleanText(words, words.length) : "";
  const saying = (does: string, words: unknown) =>
    said(words) === "" ? does : `${does}: ${said(words)}`;
  if (tool !== "CronCreate") return saying(`Start a helper in a ${copy}`, input.description);
  const later = saying("Do this later, also once this chat has ended", input.prompt);
  return `${later}\nWhen: ${cronSaid(said(input.cron), input.recurring === false)}`;
}

/**
 * What a call reads or lists of what the tool server `server` offers, by the name its card has;
 * none for a read that names no address, and for its events.
 */
function offerPrompt(toolName: string, { uri }: Record<string, unknown>, server: string) {
  const name = server.replace(/^mcp__/u, "");
  if (toolName === "ListMcpResourcesTool") return offerWords(name);
  const reads = toolName === "ReadMcpResourceTool" || toolName === "ReadMcpResourceDirTool";
  return reads && typeof uri === "string" ? offerWords(name, uri) : undefined;
}

/**
 * What the call does, for the app's plain words: the command it runs, with the description Claude
 * Code wrote for it, the file it writes, or the tool by its own name. `exact` where that tells the
 * call apart: not a command too much to look into (`unchecked`), nor a path cut short or outside
 * the bot's `folder`, nor a call that goes online of a tool whose others don't, nor one of
 * `EACH_ALONE`.
 */
function approvalAction(
  toolName: string,
  input: Record<string, unknown>,
  folder: string | undefined,
  unchecked: boolean,
): RequestAction {
  // A connector's command argument is part of its input. It cannot inherit a saved shell approval.
  if (toolName.startsWith("mcp__")) return { kind: "tool", tool: toolName };
  const exact = { exact: true } as const;
  if (toolName === READ_TOOL) return { kind: "tool", tool: toolName, ...exact };
  if (typeof input.command === "string" && input.command.trim() !== "") {
    const reason = typeof input.description === "string" ? oneLine(input.description) : "";
    return {
      kind: "command",
      command: input.command,
      ...(reason !== "" && { reason, botReason: true as const }),
      ...(unchecked ? {} : exact),
    };
  }
  const field = WRITE_TOOLS.get(toolName);
  if (field === undefined) {
    const apart = !SOMETIMES_ONLINE.get(toolName)?.(input) && !EACH_ALONE.get(toolName)?.(input);
    return { kind: "tool", tool: toolName, ...(apart ? exact : {}) };
  }
  const path = shownPath(input[field]);
  if (path === undefined) return { kind: "file_change" };
  const whole = path === input[field] && folder !== undefined && isPathInside(folder, path);
  return { kind: "file_change", paths: [path], ...(whole ? exact : {}) };
}
