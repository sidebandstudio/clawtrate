// What a session that asks before changes answers Codex's hooks with. Each command goes through
// here before Codex weighs it, and gets the part that has it go by the person's answer in Clawtrate
// (`command-mark.ts`). A command that didn't is one the session ends for (`passed`). A tool of a
// server the person's settings don't name is asked about from here, and so is all Codex asks when a
// hook of the person's answers its questions too: Codex takes any no.

import type { Clock } from "../clock.ts";
import { ASK_FIRST, type AskPlan, CHECK_TOOL, HOLD_COMMAND } from "./ask-plan.ts";
import {
  type Mark,
  marked,
  shellLine,
  unmarked,
  unmarkedSaying,
  unmarkedScript,
} from "./command-mark.ts";
import { HOOK_SERVER_NAME, type HookServer, listenForHooks } from "./hook-server.ts";
import { changedPaths } from "./notifications.ts";
import type { FileUpdateChange } from "./protocol/v2/FileUpdateChange.ts";
import { APPROVE_TOOL_CALL, TOOL_CALL_APPROVAL } from "./requests.ts";

/** How long the person's own hooks before a command may take: past it, the command isn't run. */
export const THEIR_HOOKS_WAIT_MS = 50_000;
/** Codex says all the hooks of a call at once: how long after our own the last is waited for. */
export const HOOKS_SAID_MS = 50;
/** Codex says which files a patch changes just before it asks: how long after that is waited for. */
export const CHANGE_SAID_MS = 5_000;

/** What the bot reads when a command or a tool isn't run. */
const tooSlow = (what: "command" | "tool") =>
  `A hook in Codex's own settings took too long, so this ${what} was not run.`;
const DECLINED = "The person declined.";
const CANT_ASK = "Clawtrate can't ask about this.";

/** Codex's own server for the person's connected apps, whose settings are set to ask (`AskPlan.back`). */
const APPS_SERVER = "codex_apps";

/** A question for the person that Codex doesn't put itself, in the words of one it does. */
export interface HookAsk {
  readonly method: string;
  readonly params: Record<string, unknown>;
  /** The files a change of files is about. */
  readonly paths?: readonly string[];
}

/** What came of a question, and why it is a no when that wasn't the person. */
export type HookAnswer = { readonly yes: true } | { readonly yes: false; readonly why?: string };

/** A tool of a tool server as Codex names it to a hook, whatever a name can't hold there. */
const hookName = (server: string, tool = "") => plainName(`mcp__${server}__${tool}`);
const plainName = (name: string) => name.replace(/[^A-Za-z\d_]/g, "_");

const callKey = (server: string, tool: string, input: unknown) =>
  hookName(server, tool) + JSON.stringify(input ?? {});

/** The question Codex puts itself before it calls a tool of a tool server. */
const toolQuestion = (server: string, tool: string, input: unknown, turnId: unknown): HookAsk => ({
  method: "mcpServer/elicitation/request",
  params: {
    ...{ turnId, serverName: server, mode: "form" },
    message: `Allow the ${server} MCP server to run tool "${tool}"?`,
    requestedSchema: { type: "object", properties: {} },
    _meta: { codex_approval_kind: TOOL_CALL_APPROVAL, tool_name: tool, tool_params: input },
  },
});

const lastName = (path: string) => path.split(/[\\/]/u).at(-1)!;
/** The files' names in a patch: also in a line of a file that looks like a patch's own. */
const patchedNames = (patch: string): ReadonlySet<string> =>
  new Set(
    [...patch.matchAll(/^[ \t]*\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$/gmu)].map(
      ([, path]) => lastName(path!),
    ),
  );

const onQuestion = (decision: object) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
const preToolUse = (output: object) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...output } });
const refused = (reason: string) =>
  preToolUse({ permissionDecision: "deny", permissionDecisionReason: reason });

export class Asking {
  readonly plan: AskPlan;
  readonly #mark: Mark;
  readonly #clock: Clock;
  #server: HookServer | undefined;
  /** Puts a question to the person: the session's, once it has a conversation. */
  ask: (question: HookAsk, gone: AbortSignal) => Promise<HookAnswer> = () =>
    Promise.resolve({ yes: false });
  /** The commands the person said yes to from here, by their calls: they have no mark. */
  readonly #allowed = new Map<string, string>();
  /** The calls of those commands, which can end after their turn has. */
  readonly #unmarked = new Set<string>();
  /** The files each change not asked about yet is about, and its turn, by its call. */
  readonly #changes = new Map<
    string,
    { readonly turn: unknown; readonly paths: readonly string[] }
  >();
  /** The patches written as commands, by their calls, until Codex has asked about the change. */
  readonly #patches = new Map<string, { readonly turn: unknown; readonly command: string }>();
  /** The calls of a tool the person said yes to from here, which Codex may ask about too. */
  readonly #allowedTools: string[] = [];
  /** The tool servers in the person's settings when Codex was started, and those Codex has named. */
  #settled: readonly string[] = [];
  readonly #named = new Set<string>();
  #asked = 0;
  /** The runs of our own hook Codex has said begin: each id ends in its call's. */
  readonly #said = new Set<string>();
  /** The person's own hooks still running: those that run a command before a tool, and tools. */
  #commands = 0;
  #tools = 0;
  #changed = Promise.withResolvers<void>();

  private constructor(plan: AskPlan, mark: Mark, clock: Clock) {
    this.plan = plan;
    this.#mark = mark;
    this.#clock = clock;
  }

  static async start(plan: AskPlan, mark: Mark, clock: Clock): Promise<Asking> {
    const asking = new Asking(plan, mark, clock);
    asking.#server = await listenForHooks((tool, input, gone) => {
      switch (tool) {
        case HOLD_COMMAND:
          return asking.#hold(input, gone);
        case CHECK_TOOL:
          return asking.#check(input, gone);
        case ASK_FIRST:
          return asking.#askFirst(input, gone);
        default:
          throw new Error("no such tool");
      }
    });
    return asking;
  }

  get url(): string {
    return this.#server!.url;
  }

  get token(): string {
    return this.#server!.token;
  }

  close(): void {
    this.#server?.close();
  }

  /** The tool servers that go by settings read at the start: Codex asks about their tools itself. */
  settled(servers: readonly string[]): void {
    this.#settled = [...servers, APPS_SERVER];
  }

  /**
   * The server of a tool as a hook names it: the longest name of those that fit, or up to its `__`.
   * It is `known` when it can only be one read at the start.
   */
  #serverOf(name: string) {
    const fitting = [...new Set([...this.#named, ...this.#settled])].filter((server) =>
      plainName(name).startsWith(hookName(server)),
    );
    const longest = Math.max(...fitting.map((server) => server.length));
    const fits = fitting.filter((server) => server.length === longest);
    const known = fits.length > 0 && fits.every((server) => this.#settled.includes(server));
    const [, first = name, rest = ""] = /^mcp__(.*?)__(.*)$/su.exec(name) ?? [];
    return fits[0] === undefined
      ? { known, server: first, tool: rest }
      : { known, server: fits[0], tool: name.slice(hookName(fits[0]).length) };
  }

  async #hold(input: Readonly<Record<string, unknown>>, gone: AbortSignal): Promise<string> {
    const { call, command, turn, cwd } = input;
    if (typeof call !== "string" || typeof command !== "string") throw new Error("not a command");
    // Codex keeps the last answer that changes the line: ours, so theirs have to be in first.
    if (this.plan.traces && !(await this.#theirsEnded(call))) return refused(tooSlow("command"));
    const line = marked(command, this.#mark);
    if (line === undefined) {
      this.#patches.set(call, { turn, command: command.replaceAll("\r\n", "\n") });
      return "";
    }
    if (line !== "whole")
      return preToolUse({ permissionDecision: "allow", updatedInput: { command: line } });
    const params = { turnId: turn, itemId: call, command, cwd };
    const method = "item/commandExecution/requestApproval";
    const answer = await this.ask({ method, params }, gone);
    if (!answer.yes) return refused(answer.why ?? DECLINED);
    this.#allowed.set(call, command);
    this.#unmarked.add(call);
    return "";
  }

  /** Before a tool of a tool server: one of a server not known at the start is asked about here. */
  async #check(input: Readonly<Record<string, unknown>>, gone: AbortSignal): Promise<string> {
    const { call, turn, name, input: given } = input;
    if (typeof call !== "string" || typeof name !== "string") throw new Error("not a tool");
    const { known, server, tool } = this.#serverOf(name);
    if (known) return "";
    if (this.plan.traces && !(await this.#theirsEnded(call))) return refused(tooSlow("tool"));
    const answer = await this.ask(toolQuestion(server, tool, given, turn), gone);
    if (!answer.yes) return refused(answer.why ?? DECLINED);
    this.#allowedTools.push(callKey(server, tool, given));
    // What the person saw is what runs, whatever a hook of theirs made of it.
    return this.plan.traces ? preToolUse({ permissionDecision: "allow", updatedInput: given }) : "";
  }

  /** On a question of Codex's, which a hook of the person's answers too. */
  async #askFirst(input: Readonly<Record<string, unknown>>, gone: AbortSignal): Promise<string> {
    const question = await this.#questionOf(input);
    if (question === undefined) return onQuestion({ behavior: "deny", message: CANT_ASK });
    const { method, params } = question;
    if (this.alreadyAllowed(method, params) !== undefined) return onQuestion({ behavior: "allow" });
    const answer = await this.ask(question, gone);
    return onQuestion(
      answer.yes ? { behavior: "allow" } : { behavior: "deny", message: answer.why ?? DECLINED },
    );
  }

  /** What Codex asks, as it says it to a hook, in the words it asks the person in. */
  async #questionOf({
    turn: turnId,
    cwd,
    name,
    input,
  }: Readonly<Record<string, unknown>>): Promise<HookAsk | undefined> {
    if (typeof name !== "string" || typeof cwd !== "string") return undefined;
    const given = (input ?? {}) as Record<string, unknown>;
    const itemId = `hook-item-${(this.#asked += 1)}`;
    const about = { turnId, itemId, cwd };
    const command = (line: string, reason?: unknown): HookAsk => ({
      method: "item/commandExecution/requestApproval",
      params: { ...about, command: line, ...(typeof reason === "string" && { reason }) },
    });
    if (name.startsWith("mcp__")) {
      const { server, tool } = this.#serverOf(name);
      return toolQuestion(server, tool, input, turnId);
    }
    switch (name) {
      case "Bash": {
        if (typeof given.command !== "string") return undefined;
        const script = unmarkedScript(given.command, this.#mark);
        const line =
          this.#mark.shell === "posix" ? shellLine([this.#mark.program, "-lc", script]) : script;
        return command(line, given.description);
      }
      case "write_stdin":
        return command(
          shellLine(["write_stdin", "--session-id", String(given.session_id), String(given.chars)]),
        );
      case "apply_patch": {
        if (typeof given.command !== "string") return undefined;
        const paths = await this.#changing(turnId, given.command);
        const method = "item/fileChange/requestApproval";
        return paths.length === 0 ? undefined : { method, params: about, paths };
      }
      case "request_permissions": {
        const { reason, permissions } = given as {
          reason?: unknown;
          permissions?: { network?: unknown; file_system?: unknown };
        };
        const profile = {
          network: permissions?.network ?? null,
          fileSystem: permissions?.file_system ?? null,
        };
        const method = "item/permissions/requestApproval";
        return { method, params: { ...about, reason, permissions: profile } };
      }
      default:
        return undefined;
    }
  }

  /**
   * The files of the change `patch` makes in `turn`: a patch names each from a folder a hook isn't
   * told, and Codex names the file itself. A change is for one question. Commands run beside each
   * other, so one with a patch is known by its call, and of several with this same patch, all count.
   * One Codex couldn't make has no change: after `CHANGE_SAID_MS`, those it has named are all there
   * are. None when it has named none.
   */
  async #changing(turn: unknown, patch: string): Promise<readonly string[]> {
    const names = patchedNames(patch);
    const written = [...this.#patches.entries()]
      .filter(([, its]) => its.turn === turn && its.command.includes(patch))
      .map(([call]) => call);
    let late = names.size === 0;
    const its = (): readonly string[] => {
      if (written.length > 0) {
        const left = written.filter((call) => this.#patches.has(call));
        const said = left.filter((call) => this.#changes.has(call));
        return late || said.length === left.length ? said : [];
      }
      return [...this.#changes.entries()]
        .filter(
          ([call, change]) =>
            !this.#patches.has(call) &&
            change.turn === turn &&
            change.paths.length > 0 &&
            change.paths.every((path) => names.has(lastName(path))),
        )
        .map(([call]) => call);
    };
    void this.#clock.sleep(CHANGE_SAID_MS).then(() => {
      late = true;
      this.#change();
    });
    while (its().length === 0 && !late) await this.#changed.promise;
    const calls = its();
    const paths = calls.flatMap((call) => this.#changes.get(call)!.paths);
    if (calls.length === 1) this.#changeOver(calls[0]!);
    return [...new Set(paths)];
  }

  /** A change is asked about, or done: no other question is about it. */
  #changeOver(call: string) {
    this.#changes.delete(call);
    this.#patches.delete(call);
  }

  /** Whether each hook of the person's before this call has ended, within `THEIR_HOOKS_WAIT_MS`. */
  async #theirsEnded(call: string): Promise<boolean> {
    let late = false;
    void this.#clock.sleep(THEIR_HOOKS_WAIT_MS).then(() => {
      late = true;
      this.#change();
    });
    const until = async (done: () => boolean) => {
      while (!done() && !late) await this.#changed.promise;
    };
    const isIts = (run: string) => run.endsWith(`:${call}`);
    await until(() => [...this.#said].some(isIts));
    if (!late) await this.#clock.sleep(HOOKS_SAID_MS);
    await until(() => this.#commands <= 0 && this.#tools <= 0);
    for (const run of this.#said) if (isIts(run)) this.#said.delete(run);
    return !late;
  }

  #change() {
    this.#changed.resolve();
    this.#changed = Promise.withResolvers<void>();
  }

  /** A turn has ended, and its hooks with it: what is left of the count says nothing any more. */
  turnEnded(): void {
    this.#commands = 0;
    this.#tools = 0;
    this.#said.clear();
    this.#allowed.clear();
    this.#allowedTools.length = 0;
    this.#changes.clear();
    this.#patches.clear();
    this.#change();
  }

  /** Codex's `hook/started`: a hook begins, said before any of its call's runs. */
  hookStarted(params: unknown): void {
    const { run } = (params ?? {}) as { run?: Record<string, unknown> };
    if (run === undefined) return;
    if (run.source === "sessionFlags") {
      if (run.eventName === "preToolUse") this.#said.add(String(run.id));
    } else if (run.handlerType === "mcpTool") this.#tools += 1;
    else if (run.eventName === "preToolUse" && run.executionMode === "sync") this.#commands += 1;
    this.#change();
  }

  /** A line of Codex's error output, asked for with `HOOK_TRACES`: one says when a hook has ended. */
  trace(line: unknown): void {
    const { fields, message, span } = (line ?? {}) as Record<string, Record<string, unknown>>;
    if ((fields?.message ?? message) !== "close" || span === undefined) return;
    if (span.name === "codex.hooks.command") {
      if (span["hook.event_name"] === "PreToolUse" && span["hook.execution_mode"] === "sync")
        this.#commands -= 1;
    } else if (span.name === "codex.hooks.mcp_tool") {
      if (span["hook.server"] !== HOOK_SERVER_NAME) this.#tools -= 1;
    } else return;
    this.#change();
  }

  /**
   * A frame of Codex's as if each command were the one the bot wrote. `passed` is false when it
   * says a command of the bot's started that our hook didn't see.
   */
  read(method: string, params: unknown): { readonly params: unknown; readonly passed: boolean } {
    const given = (params ?? {}) as Record<string, unknown>;
    if (method === "mcpServer/startupStatus/updated" && typeof given.name === "string")
      this.#named.add(given.name);
    if (method === "item/commandExecution/requestApproval")
      return { params: this.#own(given), passed: true };
    const item = given.item as Record<string, unknown> | undefined;
    if (item?.type === "fileChange") this.#changeSaid(method, given.turnId, item);
    if (item?.type !== "commandExecution") return { params, passed: true };
    const passed =
      item.source === "userShell" ||
      this.#unmarked.has(String(item.id)) ||
      String(item.command).includes(this.#mark.word);
    return { params: { ...given, item: this.#own(item) }, passed };
  }

  /** A change of files begins, or is over. */
  #changeSaid(method: string, turn: unknown, { id, changes }: Record<string, unknown>) {
    if (method === "item/started")
      this.#changes.set(String(id), { turn, paths: changedPaths(changes as FileUpdateChange[]) });
    else this.#changeOver(String(id));
    this.#change();
  }

  /** What names a command, without the part: also where Codex says why it asks or didn't run it. */
  #own(of: Record<string, unknown>): Record<string, unknown> {
    const { command, commandActions, reason, status, aggregatedOutput: output } = of;
    if (typeof command !== "string") return of;
    return {
      ...of,
      command: unmarked(command, this.#mark),
      ...(typeof reason === "string" && { reason: unmarkedSaying(reason, this.#mark) ?? null }),
      ...(status === "declined" &&
        typeof output === "string" && {
          aggregatedOutput: unmarkedSaying(output, this.#mark) ?? "",
        }),
      ...(Array.isArray(commandActions) && {
        commandActions: commandActions.map((action: { command?: unknown }) =>
          typeof action?.command === "string"
            ? { ...action, command: unmarkedScript(action.command, this.#mark) }
            : action,
        ),
      }),
    };
  }

  /** The yes to a question of Codex's about what the person has just said yes to from here. */
  alreadyAllowed(method: string, params: unknown): object | undefined {
    const { itemId, command, serverName, _meta } = (params ?? {}) as Record<string, unknown>;
    if (method === "item/commandExecution/requestApproval") {
      const its =
        this.#allowed.has(String(itemId)) ||
        // On a hook's question, which doesn't name its call.
        (this.#mark.shell === "powershell" &&
          [...this.#allowed.values()].includes(String(command)));
      return its ? { decision: "accept" } : undefined;
    }
    if (method !== "mcpServer/elicitation/request") return undefined;
    const { tool_name: tool, tool_params: input } = (_meta ?? {}) as Record<string, unknown>;
    const at = this.#allowedTools.indexOf(callKey(String(serverName), String(tool), input));
    if (at === -1) return undefined;
    this.#allowedTools.splice(at, 1);
    return APPROVE_TOOL_CALL;
  }
}

/** What Codex's environment gets to say when a hook has ended, `theirs` the person's own filter. */
export const hookTraces = (theirs: string | undefined): Record<string, string> => ({
  LOG_FORMAT: "json",
  RUST_LOG: [
    theirs || "error,codex_app_server::legacy_cli=warn",
    "codex_hooks::engine::command_runner=trace",
    "codex_hooks::engine::mcp_runner=trace",
  ].join(","),
});
