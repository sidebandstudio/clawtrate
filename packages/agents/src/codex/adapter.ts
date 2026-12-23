// Codex, driven through its own long-running program, `codex app-server`.

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentLook,
  AgentSession,
  AskOnceAnswer,
  AskOnceInput,
  DeviceSignInStart,
  Illustration,
  LookInput,
  NameTaskInput,
  OpenSessionInput,
  ProgramLaunch,
} from "../adapter.ts";
import { COULD_NOT_LOOK } from "../adapter.ts";
import { ASK_DEADLINE_MS, fieldsOf, questionLines } from "../ask.ts";
import type { Clock } from "../clock.ts";
import { ProgramNotFoundError } from "../find.ts";
import { nameOf, runProgram, spawnProgram, withDeadline, type StartProgram } from "../name.ts";
import {
  codexAskCall,
  imageLaunch,
  imageEnvironment,
  previewName,
  codexLaunch,
  codexNameCall,
  codexToolServerList,
  CODEX_PLANS,
  CODEX_SIGN_IN,
  CODEX_TOOL_SERVER_LIST_MS,
  codexProgramLaunch,
  enabledToolServers,
  findCodex,
  isToolServerList,
  refuseNul,
  THIS_HOST,
  type CodexLaunch,
} from "./launch.ts";
import { codexLimits } from "./failure.ts";
import { illustrate } from "./illustrate.ts";
import { readCodexAccount, startCodexDeviceSignIn } from "./account.ts";
import { TOOL_SERVER_NAME } from "../engine-tools.ts";
import { CODEX_ENGINE_RECEIPTS } from "./items.ts";
import { CODEX_PERMISSION_MODES, permissionPolicy } from "./permissions.ts";
import {
  type BotRules,
  canTurnOff,
  deniedWords,
  heldByEngine,
  isAboutServer,
  notCheckedLine,
  notHeldLine,
  RULES_ENFORCED,
  ruleKind,
  RulesNotHeldError,
  unenforced,
} from "../rules.ts";
import { Secrets } from "./scrub.ts";
import { CodexSession } from "./session.ts";
import { spawnCodex, type CodexProcess } from "./transport.ts";

export interface CodexAdapterOptions {
  /** This app's version, as Codex is told it. */
  readonly version: string;
  /** Codex's program, when not the `codex` on the person's PATH. */
  readonly codexPath?: string;
  /** Starts the program, a look's `codex app-server` too; tests give a recording's transport instead. */
  readonly start?: (launch: CodexLaunch) => CodexProcess;
  /** Times each request's deadline; tests give their own. */
  readonly clock?: Clock;
  /** Starts the program a task's name is asked of; tests give a stand-in. */
  readonly startProgram?: StartProgram;
  /** Gives back the engine's receipt on each done call of its tool; `CODEX_ENGINE_RECEIPTS` when not given. */
  readonly engineReceipts?: boolean;
}

const CAPABILITIES: AgentCapabilities = {
  canSteer: true,
  canResumeAfterRestart: true,
  permissionModes: CODEX_PERMISSION_MODES,
  hasSpeedOption: true,
};

/** The sign-ins `account/read` names that have no ChatGPT plan, so Codex gives no limits for them. */
const NO_PLAN: readonly string[] = ["apiKey", "amazonBedrock", "gcp"];

export class CodexAdapter implements AgentAdapter {
  readonly kind = "codex";
  readonly reportsFirstOutput = true;
  readonly acceptsAskImages = true;
  readonly readsLimits = true;
  readonly #options: CodexAdapterOptions;

  constructor(options: CodexAdapterOptions) {
    this.#options = options;
  }

  capabilities(): AgentCapabilities {
    return this.#receipts ? { ...CAPABILITIES, engineReceipts: true } : CAPABILITIES;
  }

  get #receipts(): boolean {
    return this.#options.engineReceipts ?? CODEX_ENGINE_RECEIPTS;
  }

  /**
   * One process a session. Resolves once the conversation is started or resumed. Fails with
   * `ProgramNotFoundError` when there is no `codex` to start, and before starting anything when
   * the bot's rules cannot all be held (`codexRuleArgs`, `#ownServers`).
   */
  async openSession(input: OpenSessionInput): Promise<AgentSession> {
    permissionPolicy(input.permissionMode);
    const rules = input.rules;
    const cannot = rules === undefined ? [] : unenforced(rules, RULES_ENFORCED.codex ?? []);
    if (cannot.length > 0) throw new RulesNotHeldError(notHeldLine("Codex", cannot));
    // A recording's transport stands in for the program, which is then not looked for.
    if (this.#options.start === undefined && !(await findCodex(input.env, this.#options.codexPath)))
      throw new ProgramNotFoundError("Codex is not installed: there is no `codex` on the PATH");
    input.beforeActing?.();
    const own = await this.#ownServers(input, rules);
    const launch = codexLaunch(input, this.#options.codexPath, THIS_HOST, own);
    refuseNul(launch);
    const start = this.#options.start ?? spawnCodex;
    input.beforeActing?.();
    let process: CodexProcess;
    try {
      process = start(launch);
    } catch (error) {
      // A spawn error can quote the environment; it reaches the caller only with secrets hidden.
      const secrets = new Secrets([input.toolServer?.bearerToken, ...(input.secrets ?? [])]);
      const message = error instanceof Error ? error.message : String(error);
      // eslint-disable-next-line preserve-caught-error -- a cause would carry the text unhidden.
      throw new Error(`Codex could not be started: ${secrets.text(message)}`);
    }
    const session = new CodexSession(process, input, this.#options.clock, this.#receipts, own);
    await session.open(this.#options.version);
    return session;
  }

  /**
   * The account and the models of the `codex` a session would start, read over one short-lived
   * `codex app-server`. The models ride on the program the look starts anyway, so they are read
   * at every look and `readModels` is not asked. Its limits are asked for when `readLimits` says so.
   */
  async look(input: LookInput): Promise<AgentLook> {
    const codex = await findCodex(input.env, this.#options.codexPath);
    if (codex === undefined) return { found: false };
    if (input.signal.aborted) return COULD_NOT_LOOK;
    const start = this.#options.start ?? spawnCodex;
    let process: CodexProcess;
    try {
      process = start(codexProgramLaunch(codex, ["app-server"], input));
    } catch {
      return COULD_NOT_LOOK;
    }
    const stopped = new Promise<null>((resolve) =>
      input.signal.addEventListener("abort", () => resolve(null), { once: true }),
    );
    let asked = false;
    try {
      const account = await Promise.race([
        readCodexAccount(
          process.transport,
          this.#options.version,
          this.#options.clock,
          () => (asked = input.readLimits?.() === true),
        ).catch(() => null),
        stopped,
      ]);
      // It did not start, ended, answered what it does not document, or was stopped.
      if (account === null) return COULD_NOT_LOOK;
      const given: unknown =
        account.account?.type === "chatgpt" ? account.account.planType : undefined;
      // A name from the protocol's own list, or none: never an object, never other text.
      const plan = typeof given === "string" && CODEX_PLANS.includes(given) ? given : undefined;
      const read = account.limits === null ? undefined : codexLimits(account.limits);
      const none = asked && NO_PLAN.includes(account.account?.type ?? "");
      const limits = read ?? (none ? { windows: [], none: true as const } : undefined);
      return {
        found: true,
        signedIn: account.signedIn,
        ...(plan === undefined ? {} : { plan }),
        ...(account.models === null ? {} : { models: account.models }),
        ...(limits === undefined ? {} : { limits }),
      };
    } finally {
      process.stop();
    }
  }

  /** `codex login` of the `codex` a session would start. */
  async signInLaunch(input: LookInput): Promise<ProgramLaunch | undefined> {
    const codex = await findCodex(input.env, this.#options.codexPath);
    return codex === undefined ? undefined : codexProgramLaunch(codex, CODEX_SIGN_IN, input);
  }

  /**
   * The device way, over its own `codex app-server` of the `codex` a session would start: the
   * short code and the page to hand over; the program runs until the login ends or is stopped.
   */
  async deviceSignIn(input: LookInput): Promise<DeviceSignInStart> {
    const codex = await findCodex(input.env, this.#options.codexPath);
    if (codex === undefined) return { failed: "not-found" };
    if (input.signal.aborted) return { failed: "could-not-start" };
    const start = this.#options.start ?? spawnCodex;
    let process: CodexProcess;
    try {
      process = start(codexProgramLaunch(codex, ["app-server"], input));
    } catch {
      return { failed: "could-not-start" };
    }
    return startCodexDeviceSignIn(
      process,
      this.#options.version,
      this.#options.clock,
      input.signal,
    );
  }

  /**
   * Its last message on stdout is the name. The person's tool servers are listed first, so the
   * call can turn each off; when they cannot be listed, it is not made.
   */
  async nameTask(input: NameTaskInput): Promise<string | undefined> {
    const program = "Codex";
    const start = this.#options.startProgram ?? spawnProgram;
    const { codexPath } = this.#options;
    return withDeadline(program, input, async (signal) => {
      const toolServers = await this.#toolServers(input, signal, true);
      const call = codexNameCall(input, toolServers, codexPath);
      refuseNul(call);
      return nameOf(
        await runProgram(start, call, program, signal),
        program,
        (out) => out,
        input.maxChars,
      );
    });
  }

  async illustrate(input: AskOnceInput): Promise<Illustration> {
    const safe = { ...input, env: imageEnvironment(input.env) };
    const options = this.#options;
    const limit = { deadlineMs: input.deadlineMs ?? ASK_DEADLINE_MS, signal: input.signal };
    return withDeadline("Codex", limit, async (signal) => {
      let process: CodexProcess;
      let step = "tool server discovery";
      try {
        const tools = await this.#toolServers(safe, signal, true);
        signal.throwIfAborted();
        step = "program launch";
        const launch = imageLaunch(safe, tools, options.codexPath);
        refuseNul(launch);
        process = (options.start ?? spawnCodex)(launch);
      } catch {
        signal.throwIfAborted();
        input.onIllustrationIssue?.(step);
        return { kind: "image-setup" } as const;
      }
      return illustrate(process, safe, options.version, signal, options.clock);
    });
  }

  /** Only a completed turn's last completed message is an answer. */
  async askOnce(input: AskOnceInput): Promise<AskOnceAnswer> {
    const program = "Codex";
    const start = this.#options.startProgram ?? spawnProgram;
    const { codexPath } = this.#options;
    const limits = { deadlineMs: input.deadlineMs ?? ASK_DEADLINE_MS, signal: input.signal };
    return withDeadline(program, limits, async (signal) => {
      const toolServers = await this.#toolServers(input, signal);
      // Only Codex needs files. The engine owns cleanup, including after Stop or a restart.
      for (const [index, data] of (input.images ?? []).entries()) {
        await writeFile(join(input.cwd, previewName(index)), Buffer.from(data, "base64"), {
          flag: "wx",
          mode: 0o600,
          signal,
        });
      }
      const call = codexAskCall(input, toolServers, codexPath);
      refuseNul(call);
      let first = input.onFirstOutput;
      let answer: AskOnceAnswer | undefined;
      let completed = false;
      let failed = false;
      const lines = questionLines(
        signal,
        (event) => {
          if (completed || failed) return;
          // Exec can stay silent from the start of the turn until the final answer.
          if (event.type === "turn.started") {
            first?.();
            first = undefined;
          }
          if (event.type === "turn.completed") completed = true;
          if (event.type === "turn.failed") failed = true;
          if (event.type !== "item.completed") return;
          const item = fieldsOf(event.item);
          if (item.type === "agent_message" && typeof item.text === "string") {
            // Older exec versions have no phase. A progress message alone is never a result.
            answer =
              item.phase === undefined || item.phase === "final_answer"
                ? { answer: item.text }
                : undefined;
          }
        },
        () => {
          if (!completed) answer = { failure: { kind: "answer_too_long" } };
        },
      );
      const result = await runProgram(
        start,
        { ...call, onStdout: lines.onStdout },
        program,
        signal,
        input.onProgramStart,
      );
      lines.finish();
      if (result.code !== 0) throw new Error(`${program} ended with code ${String(result.code)}`);
      if (failed) return { failure: { kind: "other" } };
      if (!completed || !answer) return { failure: { kind: "incomplete" } };
      return answer;
    });
  }

  /**
   * The person's enabled tool servers, when a rule denies one: the ones Codex takes a setting for,
   * read with the list of every server Codex has. A rule about one of those that Codex can't turn
   * off, or about two alike, can't be held, so nothing is started; one about none that is on has
   * nothing to hold. While a list can't be read, nothing is started either. None of it is for a rule
   * about the engine's own tools, which the engine holds.
   */
  async #ownServers(
    input: OpenSessionInput,
    rules: BotRules | undefined,
  ): Promise<string[] | undefined> {
    const denied =
      rules?.deny.filter((pattern) => ruleKind(pattern) === "server" && !heldByEngine(pattern)) ??
      [];
    if (denied.length === 0) return undefined;
    const list = (every: boolean) =>
      this.#toolServers(input, new AbortController().signal, true, every).catch(() => {
        throw new RulesNotHeldError(notCheckedLine("Codex", denied.map(deniedWords)));
      });
    const own = await list(false);
    input.beforeActing?.();
    const every = await list(true);
    const settable = [...own, ...(input.toolServer === undefined ? [] : [TOOL_SERVER_NAME])];
    const servers = [...new Set([...settable, ...every])];
    const cannot = denied.filter((pattern) =>
      servers.some(
        (name) =>
          isAboutServer(pattern, name) && !(settable.includes(name) && canTurnOff(name, servers)),
      ),
    );
    if (cannot.length > 0)
      throw new RulesNotHeldError(notHeldLine("Codex", cannot.map(deniedWords)), cannot);
    return own;
  }

  /**
   * The person's enabled tool servers, so a one-call program can turn each off, or with `every`
   * each one Codex has; none if unread.
   */
  async #toolServers(
    input: Pick<NameTaskInput, "env" | "home" | "cwd" | "rules">,
    signal: AbortSignal,
    required = false,
    every = false,
  ): Promise<string[]> {
    const start = this.#options.startProgram ?? spawnProgram;
    return withDeadline(
      "Codex",
      { deadlineMs: CODEX_TOOL_SERVER_LIST_MS, signal },
      async (listing) => {
        const call = codexToolServerList(input, this.#options.codexPath, THIS_HOST, every);
        refuseNul(call);
        const listed = await runProgram(start, call, "Codex", listing);
        if (required && (listed.code !== 0 || !isToolServerList(listed.stdout)))
          throw new Error("Could not check tool servers");
        return listed.code === 0 ? enabledToolServers(listed.stdout) : [];
      },
    ).catch((error) => {
      if (required) throw error;
      return [];
    });
  }
}
