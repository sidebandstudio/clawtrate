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

import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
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
  RequestAction,
  RequestAnswer,
  RequestEvent,
  RequestOption,
} from "../adapter.ts";
import { isFileInside, isPathInside, systemPath } from "../paths.ts";
import { ruleRefusal, WRITE_TOOLS, writeOnlyRule } from "../rule-check.ts";
import {
  type Blocked,
  type BotRules,
  deniedWords,
  denyingRule,
  denyRule,
  refusalText,
  SOMETIMES_ONLINE,
} from "../rules.ts";
import {
  fromFolder,
  OWN_SETTINGS_FOLDERS,
  OWN_SETTINGS_REFUSAL,
  WORK_SETTINGS_REFUSAL,
  OwnSettings,
} from "../settings-files.ts";
import {
  cardDetails,
  engineCard,
  OWN_TASK_TOOLS,
  ownServer,
  runsWithNoCard,
  type EngineServer,
} from "../engine-tools.ts";
import { shownPath } from "../text.ts";
import { ASK_TOOL } from "./events.ts";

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

/** What a bot with rules is refused when it changes one of its settings files. */
const OWN_SETTINGS_BLOCKED: Blocked = {
  what: "changing this bot's settings files",
  rule: "a bot with rules can't change its settings files",
};
/** What a call is refused as when its rules could not be checked against it. */
const UNCHECKED_BLOCKED: Blocked = {
  what: "a call its rules could not be checked against",
  rule: "every call is checked against the rules",
};

/**
 * What a row says of a call `rule` refused on another machine, in this engine's own words: `rule`
 * names one of the bot's `rules`, as `ruleRefusal` does, or is one of the two above. Else none.
 */
export const blockedBy = (rules: BotRules | undefined, rule: unknown): Blocked | undefined =>
  [
    OWN_SETTINGS_BLOCKED,
    UNCHECKED_BLOCKED,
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
/** Those that read files, each by the argument that says where; for some it can be left out. */
const PLACE_READ = new Map([
  [READ_TOOL, "file_path"],
  ["Glob", "path"],
  ["Grep", "path"],
]);
const PLACE_OPTIONAL = new Set(["Glob", "Grep"]);
/** What a tool that goes online is given to open or look up, as its card shows it. */
const WEB_ASKED = new Map([
  ["WebFetch", "url"],
  ["WebSearch", "query"],
]);
/** Told to the bot of a call that comes while no turn it belongs to goes on. */
const NO_TURN = "No turn is running.";
/** Told to the bot when a session kept to its folder would read elsewhere. */
export const OUTSIDE_FOLDER = "Only files in this bot's own folder can be read here.";
/** The same for a skill or command that isn't in the bot's folder. */
export const NOT_OWN_SKILL = "Only this bot's own skills can be used here.";
/** The same for a tool that is neither one of `KEPT_TOOLS` nor the engine's own. */
export const NOT_KEPT_TOOL = "This tool can't be used here.";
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

interface Waiting {
  readonly event: RequestEvent;
  readonly freeText: boolean;
  readonly settle: (answer: RequestAnswer | null) => void;
}

interface Question {
  readonly question: string;
  readonly labels: readonly string[];
}

export class Asks {
  readonly #emit: (event: AgentEvent) => void;
  readonly #asking: boolean;
  readonly #filesFolder: string | undefined;
  readonly #folder: string | undefined;
  readonly #own: OwnSettings | undefined;
  readonly #working: boolean;
  // Only the hook gives the folder. Keep it for the permission callback and its later answer.
  readonly #toolFolders = new Map<string, string>();
  readonly #engine: EngineServer | undefined;
  readonly #rules: BotRules | undefined;
  readonly #everyTime: boolean;
  readonly #kept: boolean;
  readonly #askFirst: readonly string[];
  /** What the rules refused of each call, and by which rule, by its `tool_use_id`, until taken. */
  readonly #blocked = new Map<string, Blocked>();
  /** The turn the listed places were last looked up for. */
  #ownTurn: string | null | undefined;
  /**
   * The running turn's `start_task` and `message_task` calls, let through or asked; a new turn
   * starts again.
   */
  #tasks: { turnId: string; count: number } | undefined;
  readonly #waiting = new Map<string, Waiting>();

  /**
   * `filesFolder`: the task's handed files, which a read takes without asking. `folder`: the bot's
   * own, the session's `cwd`, whose settings files it may not change when asking. `engine`: the
   * engine's own tool server, by the name it gave it at launch, when it gave one. `rules`: the
   * bot's, which the hook holds in every mode; with them its settings files are refused in every
   * mode too, as a tool server or hook written there would get around them. `everyTime`: the
   * session asks every time (`OpenSessionInput.asksEveryTime`). `kept`: and is kept to `folder`
   * (`OpenSessionInput.ownFolderOnly`). `askFirst`: the patterns a call is put to the person for in
   * every mode, matched as `denyingRule` matches them (`OpenSessionInput.askFirst`); with any, the
   * bot's settings files are refused as with rules.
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
  ) {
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
    const ruled = rules !== undefined || askFirst.length > 0;
    // The folders listed whole only when asking: with rules alone, the listed files.
    this.#own =
      workSettings ??
      ((asking || ruled) && folder !== undefined
        ? new OwnSettings(folder, undefined, [], undefined, asking ? OWN_SETTINGS_FOLDERS : [])
        : undefined);
  }

  /** What the bot's rules refused of the call `toolUseId`, and by which rule, once; none if nothing. */
  blocked(toolUseId: string): Blocked | undefined {
    const blocked = this.#blocked.get(toolUseId);
    this.#blocked.delete(toolUseId);
    return blocked;
  }

  /**
   * Answers the hook Claude Code calls before a tool is used (and before a skill's shell command
   * runs), in the asking mode or for a bot with rules, whatever permission rules or modes would
   * allow the call. First the bot's rules: a call they refuse is denied with `refusalText`, and a
   * call that cannot be checked against them is denied too. Then a write to one of the bot's own
   * settings files, or a command naming one, is denied: with `OWN_SETTINGS_REFUSAL` when asking.
   * When asking, a command too much to look into is put to the person (`ask`) even when a rule
   * allows it; with rules alone it is not, as rules never ask. In a session that asks every time,
   * `#everyTimeSays` decides. A tool the bot asks about before each use is put to the person, and
   * a skill's command it asks about is refused.
   */
  async beforeTool(turnId: string | null, input: HookInput): Promise<HookJSONOutput> {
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
      if (blocked !== undefined) return deny(blocked);
    }
    let found: Found;
    try {
      found = this.#refusal(
        turnId,
        input.tool_name,
        toolInput as Record<string, unknown>,
        input.cwd,
      );
    } catch {
      found = "unchecked";
    }
    if (found === "refused" || (found === "unchecked" && this.#working)) {
      if (this.#working) return deny(OWN_SETTINGS_BLOCKED, WORK_SETTINGS_REFUSAL);
      return this.#asking
        ? deny(OWN_SETTINGS_BLOCKED, OWN_SETTINGS_REFUSAL)
        : deny(OWN_SETTINGS_BLOCKED);
    }
    const relative = this.#working || this.#kept;
    if (relative && this.#asking && event === "PreToolUse" && input.cwd !== this.#folder)
      this.#toolFolders.set(input.tool_use_id, input.cwd);
    const says =
      this.#asking && this.#everyTime
        ? this.#everyTimeSays(turnId, input)
        : event === "PreSkillShellCommand" && this.#ruleAsks(input.tool_name, toolInput)
          ? { deny: SKILL_COMMAND_ASKS }
          : "leave";
    if (typeof says === "object") {
      return {
        hookSpecificOutput: {
          hookEventName: event,
          permissionDecision: "deny",
          permissionDecisionReason: says.deny,
        },
      };
    }
    if (event !== "PreToolUse") return {};
    const asks =
      says === "ask" ||
      (found === "unchecked" && this.#asking) ||
      this.#ruleAsks(input.tool_name, toolInput);
    const updatedInput = this.#waitsForHelper(input.tool_name, toolInput);
    if (!asks && updatedInput === undefined) return {};
    return {
      hookSpecificOutput: {
        hookEventName: event,
        ...(asks && { permissionDecision: "ask" }),
        ...(updatedInput && { updatedInput }),
      },
    };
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
    if (this.#engineTool(tool, from) !== undefined) return "leave";
    if (this.#kept && WEB_TOOLS.has(tool)) return "ask";
    const outside = this.#outside(tool, call.tool_input, call.cwd);
    if (outside !== undefined) return { deny: outside };
    if (this.#kept && startsOwnHelper(this.#folder, tool, call.tool_input)) return "leave";
    return QUIET_TOOLS.has(tool) ? "leave" : "ask";
  }

  /** Whether a session kept to the bot's folder doesn't have `tool`: not on its list, nor the engine's. */
  #notKept(tool: string, options?: Pick<ToolOptions, "mcpServer">): boolean {
    return this.#kept && !KEPT_TOOLS.has(tool) && this.#engineTool(tool, options) === undefined;
  }

  /**
   * What a session kept to the bot's folder tells the bot of a read outside it; none for any other
   * call. A path goes by where it leads, links followed, with a `..` taken before a link or after
   * it; a pattern by its part before the first wildcard. Paths are taken as Claude Code takes them:
   * trimmed, from `cwd`. One file handed to the task isn't outside.
   */
  #outside(tool: string, given: unknown, cwd?: string): string | undefined {
    if (!this.#kept) return undefined;
    const input = (typeof given === "object" && given !== null ? given : {}) as Record<
      string,
      unknown
    >;
    if (tool === "Skill") {
      const own = this.#folder !== undefined && isOwnSkill(this.#folder, input.skill);
      return own ? undefined : NOT_OWN_SKILL;
    }
    const field = PLACE_READ.get(tool);
    if (field === undefined) return undefined;
    const folder = this.#folder;
    const place = input[field] === undefined && PLACE_OPTIONAL.has(tool) ? "" : input[field];
    if (folder === undefined || typeof place !== "string") return OUTSIDE_FOLDER;
    const path = place.trim();
    const handed = this.#filesFolder !== undefined && isFileInside(this.#filesFolder, path);
    // A pattern leads on from any path, so for one a handed file is a place like any other.
    if (handed && tool !== "Glob") return undefined;
    const from = cwd ?? folder;
    if (leadsOut(folder, from, path)) return OUTSIDE_FOLDER;
    if (tool !== "Glob") return undefined;
    const pattern = typeof input.pattern === "string" ? input.pattern.trim() : "";
    const start = pattern.split(/[*?[{\\]/u, 1)[0]!;
    return pattern.includes("..") || leadsOut(folder, resolve(from, path), start)
      ? OUTSIDE_FOLDER
      : undefined;
  }

  /** Whether this call of `tool` is put to the person, whatever the mode. */
  #ruleAsks(tool: string, input: object): boolean {
    return denyingRule(this.#askFirst, tool, input as Record<string, unknown>) !== undefined;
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
    const toolUseID = options.toolUseID;
    if (turnId === null) return { behavior: "deny", message: NO_TURN, toolUseID };
    if (this.#notKept(toolName, options))
      return { behavior: "deny", message: NOT_KEPT_TOOL, toolUseID };
    if (toolName === ASK_TOOL) {
      const questions = readQuestions(input);
      const single = questions.length === 1;
      const answers = await Promise.all(
        questions.map((question, index) => {
          const id = single ? toolUseID : `${toolUseID}/${index + 1}`;
          const choices = question.labels.map((label, at) => ({ id: String(at + 1), label }));
          const event = request(turnId, id, "question", question.question, [
            ...choices,
            DECLINE_OPTION,
          ]);
          return this.#wait(event, true, options.signal);
        }),
      );
      if (answers.length === 0 || answers.some((answer) => answer === null || declined(answer))) {
        return { behavior: "deny", message: "User declined to answer.", toolUseID };
      }
      const given = questions.map((question, index) => {
        const answer = answers[index]!;
        const label = "text" in answer ? answer.text : question.labels[Number(answer.optionId) - 1];
        return [question.question, label ?? ""];
      });
      const updatedInput = { questions: input.questions, answers: Object.fromEntries(given) };
      return { behavior: "allow", updatedInput, toolUseID };
    }
    const ruleAsked = this.#ruleAsks(toolName, input);
    if ((!this.#asking && !this.#working && !ruleAsked) || this.#readsHanded(toolName, input)) {
      return { behavior: "allow", updatedInput: input, toolUseID };
    }
    const cwd = this.#toolFolders.get(toolUseID);
    this.#toolFolders.delete(toolUseID);
    const outside = this.#outside(toolName, input, cwd);
    if (outside !== undefined) return { behavior: "deny", message: outside, toolUseID };
    const found = this.#refusal(turnId, toolName, input, cwd);
    if (found === "refused" || (found === "unchecked" && this.#working)) {
      return {
        behavior: "deny",
        message: this.#working ? WORK_SETTINGS_REFUSAL : OWN_SETTINGS_REFUSAL,
        toolUseID,
      };
    }
    if (!this.#asking && !ruleAsked) return { behavior: "allow", updatedInput: input, toolUseID };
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
    const lasting = this.#lasting(turnId, options.suggestions ?? []);
    const always =
      !this.#kept &&
      !ruleAsked &&
      !toolName.startsWith("mcp__") &&
      lasting.length > 0 &&
      !options.suppressAlwaysAllowRule;
    const choices = always
      ? [ALLOW_ONCE, ALWAYS_ALLOW, DECLINE_OPTION]
      : [ALLOW_ONCE, DECLINE_OPTION];
    const { exact, ...does } = approvalAction(toolName, input, this.#folder, unchecked);
    const event =
      engineTool === undefined
        ? request(
            turnId,
            toolUseID,
            "approval",
            approvalPrompt(toolName, input, options),
            choices,
            {
              // Kept to the bot's folder, or asked by its list, nothing can be allowed for good, by
              // the app either.
              action: { ...does, ...(exact && !this.#kept && !ruleAsked && { exact }) },
              itemId: toolUseID,
              ...(within !== undefined && { within }),
              ...(ruleAsked && { ruleAsked }),
            },
          )
        : request(
            turnId,
            toolUseID,
            "approval",
            engineCard(this.#engine!, engineTool, input),
            choices,
            {
              itemId: toolUseID,
              ...(within !== undefined && { within }),
              ...cardDetails(engineTool, input),
            },
          );
    const answer = await this.#wait(event, false, options.signal);
    if (this.#working && this.#refusal(turnId, toolName, input, cwd) !== undefined)
      return { behavior: "deny", message: WORK_SETTINGS_REFUSAL, toolUseID };
    const choice = answer && "optionId" in answer ? answer.optionId : DECLINE;
    if (choice === ALLOW_ONCE.id) {
      return {
        behavior: "allow",
        updatedInput: input,
        toolUseID,
        decisionClassification: "user_temporary",
      };
    }
    if (choice === ALWAYS_ALLOW.id) {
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
      message: "User declined tool execution.",
      toolUseID,
      decisionClassification: "user_reject",
    };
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
   * places are looked up again at a turn's first check.
   */
  #refusal(
    turnId: string | null,
    toolName: string,
    input: Record<string, unknown>,
    cwd?: string,
  ): Found {
    const own = this.#own;
    const folder = this.#folder;
    if (own === undefined || folder === undefined) return undefined;
    if (turnId !== this.#ownTurn) {
      this.#ownTurn = turnId;
      this.#toolFolders.clear();
      own.refresh();
    }
    const cwds = cwd === undefined || cwd === folder ? [folder] : [folder, cwd];
    const field = WRITE_TOOLS.get(toolName);
    const path = field === undefined ? undefined : input[field];
    if (typeof path === "string" && cwds.some((at) => own.path(path, at))) {
      return "refused";
    }
    const { command } = input;
    if (typeof command !== "string") return undefined;
    const found = own.command(command, cwds);
    return found === "named" ? "refused" : found === "unchecked" ? "unchecked" : undefined;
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
      this.#refusal(turnId, rule.toolName, { command: content }) === undefined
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

/** Whether `path`, read from `from`, may lead out of `folder`. */
function leadsOut(folder: string, from: string, path: string): boolean {
  const root = systemPath(folder);
  return (
    path.startsWith("~") ||
    [resolve(from, path), fromFolder(from, path)].some((each) => {
      const to = systemPath(each);
      return to !== root && !isPathInside(root, to);
    })
  );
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
  return (
    has(skillFile(own)) ||
    (has(join(".claude", "commands", `${own}.md`)) &&
      !foldersAbove(folder).some((above) => existsSync(join(above, skillFile(own)))))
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
    return [folder, ...foldersAbove(folder)].every((at) =>
      AGENT_PLACES.every(
        (place) => lstatSync(join(at, place), { throwIfNoEntry: false }) === undefined,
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
    "action" | "itemId" | "within" | "text" | "textCut" | "ownerOnly" | "ruleAsked"
  > = {},
): RequestEvent {
  return { type: "request", turnId, id, kind, prompt, options, status: "open", ...extra };
}

function readQuestions(input: Record<string, unknown>): Question[] {
  const questions = Array.isArray(input.questions) ? input.questions : [];
  return questions.flatMap((entry: unknown) => {
    const question = typeof entry === "object" && entry ? Reflect.get(entry, "question") : null;
    if (typeof question !== "string") return [];
    const options: unknown = Reflect.get(entry as object, "options");
    const labels = (Array.isArray(options) ? options : [])
      .map((option: unknown) =>
        typeof option === "object" && option ? Reflect.get(option, "label") : null,
      )
      .filter((label): label is string => typeof label === "string");
    return [{ question, labels }];
  });
}

/**
 * The command itself when there is one, the tool and the file's full path for one that reads,
 * writes or edits a file (see `shownPath`), and the tool and the whole address or search for one
 * that goes online: the person approves what runs or what is opened, not a summary of it. Claude
 * Code's own title when the input names none of them, or a path it cannot show.
 */
function approvalPrompt(
  toolName: string,
  input: Record<string, unknown>,
  options: ToolOptions,
): string {
  if (typeof input.command === "string" && input.command.trim() !== "") return input.command;
  const path = shownPath(input.file_path);
  if (path !== undefined) return `${toolName}: ${path}`;
  const web = input[WEB_ASKED.get(toolName) ?? ""];
  if (typeof web === "string" && web.trim() !== "") return `${toolName}: ${web}`;
  if (options.title) return options.title;
  const named = [options.displayName, options.description].filter(Boolean).join(": ");
  return named || toolName;
}

/**
 * What the call does, for the app's plain words: the command it runs, with the description Claude
 * Code wrote for it, the file it writes, or the tool by its own name. `exact` where that tells the
 * call apart: not a command too much to look into (`unchecked`), nor a path cut short or outside
 * the bot's `folder`, nor a call that goes online of a tool whose others don't.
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
  if (typeof input.command === "string" && input.command.trim() !== "") {
    const { description } = input;
    return {
      kind: "command",
      command: input.command,
      ...(typeof description === "string" && description.trim() !== ""
        ? { reason: description.trim() }
        : {}),
      ...(unchecked ? {} : exact),
    };
  }
  const field = WRITE_TOOLS.get(toolName);
  if (field === undefined) {
    const apart = !SOMETIMES_ONLINE.get(toolName)?.(input);
    return { kind: "tool", tool: toolName, ...(apart ? exact : {}) };
  }
  const path = shownPath(input[field]);
  if (path === undefined) return { kind: "file_change" };
  const whole = path === input[field] && folder !== undefined && isPathInside(folder, path);
  return { kind: "file_change", paths: [path], ...(whole ? exact : {}) };
}
