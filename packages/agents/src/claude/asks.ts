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
// a rule the person or "Always allow" added never lets such a write past it.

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
import { isFileInside, isPathInside } from "../paths.ts";
import { ruleRefusal, WRITE_TOOLS } from "../rule-check.ts";
import { type Blocked, type BotRules, refusalText, SOMETIMES_ONLINE } from "../rules.ts";
import {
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

/** Tools whose rule "Always allow" may hand back when asking: they write no file. */
const READING_TOOLS = new Set(["Read", "Glob", "Grep", "WebFetch", "WebSearch"]);
/** Tools whose rule names a command: handed back only for one exact command. */
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);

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
   * mode too, as a tool server or hook written there would get around them.
   */
  constructor(
    emit: (event: AgentEvent) => void,
    asking: boolean,
    filesFolder?: string,
    folder?: string,
    engine?: EngineServer,
    rules?: BotRules,
    workSettings?: OwnSettings,
  ) {
    this.#emit = emit;
    this.#asking = asking;
    this.#filesFolder = filesFolder;
    this.#folder = folder;
    this.#engine = engine;
    this.#rules = rules;
    this.#working = workSettings !== undefined;
    // The folders listed whole only when asking: with rules alone, the listed files.
    this.#own =
      workSettings ??
      ((asking || rules !== undefined) && folder !== undefined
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
   * allows it; with rules alone it is not, as rules never ask.
   */
  async beforeTool(turnId: string | null, input: HookInput): Promise<HookJSONOutput> {
    const event = input.hook_event_name;
    if (event !== "PreToolUse" && event !== "PreSkillShellCommand") return {};
    const given = input.tool_input;
    const toolInput = typeof given === "object" && given !== null ? given : {};
    const deny = (blocked: Blocked, reason = refusalText(blocked.what)): HookJSONOutput => {
      // A skill's command is no call in the conversation: it has no item to mark.
      if (event === "PreToolUse" && this.#rules !== undefined) {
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
    if (this.#working && this.#asking && event === "PreToolUse" && input.cwd !== this.#folder)
      this.#toolFolders.set(input.tool_use_id, input.cwd);
    if (found === "unchecked" && event === "PreToolUse" && this.#asking) {
      return { hookSpecificOutput: { hookEventName: event, permissionDecision: "ask" } };
    }
    return {};
  }

  /** Answers Claude Code's permission callback for a tool call of the turn `turnId`. */
  async decide(
    turnId: string | null,
    toolName: string,
    input: Record<string, unknown>,
    options: ToolOptions,
  ): Promise<PermissionResult> {
    const toolUseID = options.toolUseID;
    if (turnId === null) return { behavior: "deny", message: "No turn is running.", toolUseID };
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
    if ((!this.#asking && !this.#working) || this.#readsHanded(toolName, input)) {
      return { behavior: "allow", updatedInput: input, toolUseID };
    }
    const cwd = this.#toolFolders.get(toolUseID);
    this.#toolFolders.delete(toolUseID);
    const found = this.#refusal(turnId, toolName, input, cwd);
    if (found === "refused" || (found === "unchecked" && this.#working)) {
      return {
        behavior: "deny",
        message: this.#working ? WORK_SETTINGS_REFUSAL : OWN_SETTINGS_REFUSAL,
        toolUseID,
      };
    }
    if (!this.#asking) return { behavior: "allow", updatedInput: input, toolUseID };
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
      !toolName.startsWith("mcp__") && lasting.length > 0 && !options.suppressAlwaysAllowRule;
    const choices = always
      ? [ALLOW_ONCE, ALWAYS_ALLOW, DECLINE_OPTION]
      : [ALLOW_ONCE, DECLINE_OPTION];
    const event =
      engineTool === undefined
        ? request(
            turnId,
            toolUseID,
            "approval",
            approvalPrompt(toolName, input, options),
            choices,
            {
              action: approvalAction(toolName, input, this.#folder, unchecked),
              itemId: toolUseID,
            },
          )
        : request(
            turnId,
            toolUseID,
            "approval",
            engineCard(this.#engine!, engineTool, input),
            choices,
            { itemId: toolUseID, ...cardDetails(engineTool, input) },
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
  #engineTool(toolName: string, options: ToolOptions): string | undefined {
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

const declined = (answer: RequestAnswer) => "optionId" in answer && answer.optionId === DECLINE;

function request(
  turnId: string,
  id: string,
  kind: "question" | "approval",
  prompt: string,
  options: readonly RequestOption[],
  extra: Pick<RequestEvent, "action" | "itemId" | "text" | "textCut" | "ownerOnly"> = {},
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
 * The command itself when there is one, and the tool and the file's full path for one that reads,
 * writes or edits a file (see `shownPath`): the person approves what runs or what is opened, not a
 * summary of it. Claude Code's own title when the input names neither, or a path it cannot show.
 */
function approvalPrompt(
  toolName: string,
  input: Record<string, unknown>,
  options: ToolOptions,
): string {
  if (typeof input.command === "string" && input.command.trim() !== "") return input.command;
  const path = shownPath(input.file_path);
  if (path !== undefined) return `${toolName}: ${path}`;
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
