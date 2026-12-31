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
import { COULD_NOT_LOOK, doesntStart } from "../adapter.ts";
import { ASK_DEADLINE_MS, fieldsOf, questionLines } from "../ask.ts";
import type { Clock } from "../clock.ts";
import {
  isRefusedFile,
  nameOf,
  type ProgramCall,
  runProgram,
  spawnProgram,
  withDeadline,
  type StartProgram,
} from "../name.ts";
import { stampOf } from "../claude/version.ts";
import { hasRefusedLauncher } from "../find.ts";
import {
  codexAskCall,
  imageLaunch,
  imageEnvironment,
  previewName,
  codexLaunch,
  codexNameCall,
  codexToolServerList,
  codexToolServerSettings,
  codexToStart,
  CODEX_FIND_MS,
  CODEX_PLANS,
  CODEX_SIGN_IN,
  CODEX_TOOL_SERVER_LIST_MS,
  codexProgramLaunch,
  disabledTools,
  enabledToolServers,
  findCodexProgram,
  isToolServerList,
  refuseNul,
  THIS_CODEX_HOST,
  type CodexHost,
  type CodexLaunch,
} from "./launch.ts";
import { codexLimits } from "./failure.ts";
import { illustrate } from "./illustrate.ts";
import { readCodexAccount, startCodexDeviceSignIn } from "./account.ts";
import { TOOL_SERVER_NAME } from "../engine-tools.ts";
import { CODEX_ENGINE_RECEIPTS } from "./items.ts";
import { CODEX_PERMISSION_MODES, permissionPolicy } from "./permissions.ts";
import {
  ASKS_HELD,
  type BotRules,
  canTurnOff,
  canTurnOffTool,
  deniedWords,
  heldByEngine,
  isAboutServer,
  notAsked,
  notCheckedLine,
  notHeldLine,
  RULES_ENFORCED,
  ruleKind,
  RulesNotHeldError,
  toolOn,
  unenforced,
} from "../rules.ts";
import { Secrets } from "./scrub.ts";
import {
  type AskPlan,
  AskPlanError,
  CODEX_ASKS_FROM,
  FIRST_PLAN,
  hooksNotTaken,
} from "./ask-plan.ts";
import { Asking } from "./asking.ts";
import { AskingSession } from "./asking-session.ts";
import { markFor, newMarkWord } from "./command-mark.ts";
import { isFrom, SYSTEM_CLOCK } from "./rpc.ts";
import { CodexSession } from "./session.ts";
import { spawnCodex, type CodexProcess } from "./transport.ts";
import type { CodexProgram } from "./windows.ts";

export interface CodexAdapterOptions {
  /** This app's version, as Codex is told it. */
  readonly version: string;
  /** Codex's program, when not the `codex` on the person's PATH. */
  readonly codexPath?: string;
  /**
   * A made-up computer to look for Codex on, in tests: then it is looked for also where a stand-in
   * starts it. `THIS_CODEX_HOST` when not given.
   */
  readonly host?: CodexHost;
  /** Starts the program, a look's `codex app-server` too; tests give a recording's transport instead. */
  readonly start?: (launch: CodexLaunch) => CodexProcess;
  /** Times each request's deadline; tests give their own. */
  readonly clock?: Clock;
  /** Starts the program a task's name is asked of; tests give a stand-in. */
  readonly startProgram?: StartProgram;
  /** Gives back the engine's receipt on each done call of its tool; `CODEX_ENGINE_RECEIPTS` when not given. */
  readonly engineReceipts?: boolean;
  /** Makes the word a start's commands are marked with (`command-mark.ts`); tests give a fixed one. */
  readonly markWord?: () => string;
}

/** How often a session is started again to have Codex ask, before it is given up. */
const ASK_STARTS = 4;

/** What a session with a rule about a tool server or its tools starts with. */
interface Held {
  /** The person's enabled tool servers. */
  readonly own: readonly string[];
  /** For each server with a tool to turn off, the tools the person's settings turn off. */
  readonly theirs: ReadonlyMap<string, readonly string[]>;
  /** For each of those servers, the tool each rule turns off, by the tool's own name. */
  readonly ours: ReadonlyMap<string, Map<string, string>>;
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
  /** What each Codex was last started with to ask, by its path and home: usually right again. */
  readonly #askPlans = new Map<string, AskPlan>();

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
   * the bot's rules cannot all be held (`codexRuleArgs`, `#held`). A rule can spell a tool another
   * way than its server does, which is known only once that server runs: then Codex is started again
   * with the tool's own name, once for each such server, when the program before it has ended. So it
   * is for a bot that asks before changes, until Codex has our hooks (`ask-plan.ts`), and when that
   * changes between its messages (`asking-session.ts`).
   */
  async openSession(input: OpenSessionInput): Promise<AgentSession> {
    permissionPolicy(input.permissionMode);
    const rules = input.rules;
    const cannot = [
      ...(rules === undefined ? [] : unenforced(rules, RULES_ENFORCED.codex ?? [])),
      ...notAsked(input.askFirst ?? [], ASKS_HELD.codex),
    ];
    if (cannot.length > 0) throw new RulesNotHeldError(notHeldLine("Codex", cannot));
    // Found once: every start of this session, and what it asks Codex before one, is of this one.
    const codex = await this.#codex(input.env, this.#options.start, input.signal);
    const session = await this.#open(input, codex);
    if (input.permissionMode !== "ask") return session;
    return new AskingSession(session, input.resumeSessionId, (resume, signal) => {
      // Not the opening's signal: that one is of the first message, and a Stop of it may have come.
      const { resumeSessionId: _before, ...same } = input;
      return this.#open(
        { ...same, ...(resume !== undefined && { resumeSessionId: resume }), signal },
        codex,
      );
    });
  }

  /** Starts `codex` as often as it takes (`openSession`). */
  async #open(input: OpenSessionInput, codex: CodexProgram): Promise<CodexSession> {
    input.beforeActing?.();
    const held = await this.#held(input, codex, input.rules);
    const named = new Set<string>();
    const stopped = Promise.withResolvers<void>();
    const place = `${codex.path}\0${input.home ?? ""}`;
    const word = (this.#options.markWord ?? newMarkWord)();
    const mark = markFor(word, process.platform, input.env);
    for (let starts = 1; ; starts += 1) {
      input.signal?.throwIfAborted();
      const asking =
        input.permissionMode === "ask"
          ? await Asking.start(
              this.#askPlans.get(place) ?? FIRST_PLAN,
              mark,
              this.#options.clock ?? SYSTEM_CLOCK,
            )
          : undefined;
      let session: CodexSession;
      try {
        // A Stop can come while that server starts.
        input.signal?.throwIfAborted();
        session = this.#start(input, codex, held, asking);
      } catch (error) {
        asking?.close();
        throw error;
      }
      const stop = () => {
        stopped.resolve();
        void session.close();
      };
      input.signal?.addEventListener("abort", stop);
      try {
        await session.open(this.#options.version);
        return session;
      } catch (error) {
        if (error instanceof AskPlanError) {
          this.#askPlans.set(place, error.plan);
          if (starts >= ASK_STARTS) throw hooksNotTaken();
          await Promise.race([session.ended(), stopped.promise]);
          continue;
        }
        if (asking && asking.plan !== FIRST_PLAN && session.endedItself) {
          // The plan was made for settings the person has changed since, or another Codex.
          if (this.#askPlans.get(place) === asking.plan) this.#askPlans.delete(place);
          if (starts === 1) {
            await Promise.race([session.ended(), stopped.promise]);
            continue;
          }
        }
        const again = session.otherNames.filter(({ pattern }) => !named.has(pattern));
        if (again.length === 0 || again.length < session.otherNames.length) throw error;
        for (const { pattern, server, tool } of again) {
          named.add(pattern);
          held?.ours.get(server)?.set(pattern, tool);
        }
        // A server of its own may hold a port the next one's needs.
        await Promise.race([session.ended(), stopped.promise]);
      } finally {
        input.signal?.removeEventListener("abort", stop);
      }
    }
  }

  /**
   * The `codex` a start of `stand` starts (`codexToStart`). A stand-in for the program, such as a
   * recording's transport, is given its name alone: the program is not looked for. `signal` ends
   * the look.
   */
  async #codex(
    env: Readonly<Record<string, string>>,
    stand: unknown,
    signal: AbortSignal | undefined,
  ): Promise<CodexProgram> {
    const { codexPath, host } = this.#options;
    return stand === undefined || host !== undefined
      ? codexToStart(env, codexPath, host, signal)
      : { path: codexPath ?? "codex" };
  }

  /** The `codex` of the person's own a look or a sign-in starts, until `signal` aborts. */
  #find(env: Readonly<Record<string, string>>, signal: AbortSignal) {
    return findCodexProgram(env, this.#options.codexPath, this.#options.host, signal);
  }

  #start(
    input: OpenSessionInput,
    codex: CodexProgram,
    held: Held | undefined,
    asking: Asking | undefined,
  ): CodexSession {
    const toolsOff = new Map(
      [...(held?.ours ?? [])].map(([name, tools]) => [
        name,
        [...new Set([...(held?.theirs.get(name) ?? []), ...tools.values()])],
      ]),
    );
    const launch = codexLaunch(input, codex, held?.own, toolsOff, asking);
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
    return new CodexSession(
      process,
      input,
      this.#options.clock,
      this.#receipts,
      held?.own,
      [...toolsOff.keys()],
      asking,
    );
  }

  /**
   * The account and the models of the `codex` a session would start, read over one short-lived
   * `codex app-server`. The models ride on the program the look starts anyway, so they are read
   * at every look and `readModels` is not asked. Its limits are asked for when `readLimits` says so.
   * A Codex older than one a bot that asks before changes runs on is said to be (`needs`).
   */
  async look(input: LookInput): Promise<AgentLook> {
    const codex = await this.#find(input.env, input.signal).catch(() => null);
    if (codex === null || input.signal.aborted) return COULD_NOT_LOOK;
    if (codex === undefined) {
      const { codexPath, host = THIS_CODEX_HOST } = this.#options;
      const refused =
        host.platform === "win32" &&
        codexPath === undefined &&
        (await hasRefusedLauncher("codex", input.env, host.files, input.signal));
      return { found: false, ...(refused && { launcherRefused: true }) };
    }
    const start = this.#options.start ?? spawnCodex;
    let process: CodexProcess;
    try {
      process = start(codexProgramLaunch(codex, ["app-server"], input));
    } catch (error) {
      const { platform } = this.#options.host ?? THIS_CODEX_HOST;
      return platform === "win32" && isRefusedFile(error, platform)
        ? doesntStart(true, stampOf(codex.path))
        : COULD_NOT_LOOK;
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
      const said = account.version;
      const old = said !== undefined && !isFrom(CODEX_ASKS_FROM, account.userAgent);
      return {
        found: true,
        ...(old && { needs: "asks" as const, tooOld: said }),
        signedIn: account.signedIn,
        ...(account.version === undefined ? {} : { version: account.version }),
        ...(plan === undefined ? {} : { plan }),
        ...(account.models === null ? {} : { models: account.models }),
        ...(limits === undefined ? {} : { limits }),
      };
    } finally {
      process.stop();
    }
  }

  /** `codex login` of the `codex` a session would start; it rejects once `signal` aborts. */
  async signInLaunch(input: LookInput): Promise<ProgramLaunch | undefined> {
    const codex = await this.#find(input.env, input.signal);
    return codex === undefined ? undefined : codexProgramLaunch(codex, CODEX_SIGN_IN, input);
  }

  /**
   * The device way, over its own `codex app-server` of the `codex` a session would start: the
   * short code and the page to hand over; the program runs until the login ends or is stopped.
   * The look for it has `CODEX_FIND_MS`.
   */
  async deviceSignIn(input: LookInput): Promise<DeviceSignInStart> {
    const limits = { deadlineMs: CODEX_FIND_MS, signal: input.signal };
    const codex = await withDeadline("Codex", limits, (signal) =>
      this.#find(input.env, signal),
    ).catch(() => null);
    if (codex === null) return { failed: input.signal.aborted ? "could-not-start" : "find-late" };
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
    return withDeadline(program, input, async (signal) => {
      const codex = await this.#codex(input.env, this.#options.startProgram, signal);
      const toolServers = await this.#toolServers(input, codex, signal, true);
      const call = codexNameCall(input, toolServers, codex);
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
        const codex = await this.#codex(safe.env, options.start, signal);
        const tools = await this.#toolServers(safe, codex, signal, true);
        signal.throwIfAborted();
        step = "program launch";
        const launch = imageLaunch(safe, tools, codex);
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
    const limits = { deadlineMs: input.deadlineMs ?? ASK_DEADLINE_MS, signal: input.signal };
    return withDeadline(program, limits, async (signal) => {
      const codex = await this.#codex(input.env, this.#options.startProgram, signal);
      const toolServers = await this.#toolServers(input, codex, signal, input.skillSample === true);
      // Only Codex needs files. The engine owns cleanup, including after Stop or a restart.
      for (const [index, data] of (input.images ?? []).entries()) {
        await writeFile(join(input.cwd, previewName(index)), Buffer.from(data, "base64"), {
          flag: "wx",
          mode: 0o600,
          signal,
        });
      }
      const call = codexAskCall(input, toolServers, codex);
      refuseNul(call);
      let first = input.onFirstOutput;
      let answer: AskOnceAnswer | undefined;
      let completed = false;
      let failed = false;
      const lines = questionLines(
        signal,
        (event) => {
          const item = fieldsOf(event.item);
          if (
            input.skillSample &&
            typeof event.type === "string" &&
            event.type.startsWith("item.") &&
            item.type !== "agent_message" &&
            item.type !== "reasoning" &&
            item.type !== "todo_list" &&
            item.type !== "error"
          )
            failed = true;
          if (completed || failed) return;
          // Exec can stay silent from the start of the turn until the final answer.
          if (event.type === "turn.started") {
            first?.();
            first = undefined;
          }
          if (event.type === "turn.completed") completed = true;
          if (event.type === "turn.failed") failed = true;
          if (event.type !== "item.completed") return;
          if (item.type === "agent_message" && typeof item.text === "string") {
            // Older exec versions have no phase. A progress message alone is never a result.
            answer =
              item.phase === undefined || item.phase === "final_answer"
                ? { answer: item.text }
                : undefined;
          }
        },
        () => {
          // A skipped item could have reported a tool.
          if (input.skillSample) failed = true;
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
   * The person's enabled tool servers, when a rule denies one or a tool of one: the ones Codex takes
   * a setting for, read with the list of every server Codex has. A rule about one of those that Codex
   * can't turn off, or about two alike, can't be held, so nothing is started; one about none that is
   * on has nothing to hold. While a list can't be read, nothing is started either. None of it is for a
   * rule about the engine's own tools, which the engine holds.
   */
  async #held(
    input: OpenSessionInput,
    codex: CodexProgram,
    rules: BotRules | undefined,
  ): Promise<Held | undefined> {
    const denied =
      rules?.deny.filter(
        (pattern) => ["server", "tool"].includes(ruleKind(pattern)) && !heldByEngine(pattern),
      ) ?? [];
    if (denied.length === 0) return undefined;
    const notChecked = (patterns: readonly string[]) => () => {
      throw new RulesNotHeldError(notCheckedLine("Codex", patterns.map(deniedWords)));
    };
    const signal = input.signal ?? new AbortController().signal;
    const list = (every: boolean) =>
      this.#toolServers(input, codex, signal, true, every).catch(notChecked(denied));
    const own = await list(false);
    input.beforeActing?.();
    const every = await list(true);
    const settable = [...own, ...(input.toolServer === undefined ? [] : [TOOL_SERVER_NAME])];
    const servers = [...new Set([...settable, ...every])];
    // The engine holds its own tools, and a server that is off as a whole has none to turn off.
    const withTools = servers.filter(
      (name) =>
        !(name === TOOL_SERVER_NAME && input.toolServer !== undefined) &&
        !denied.some((pattern) => isAboutServer(pattern, name)),
    );
    const cannot = denied.filter(
      (pattern) =>
        servers.some(
          (name) =>
            isAboutServer(pattern, name) && !(settable.includes(name) && canTurnOff(name, servers)),
        ) ||
        withTools.some(
          (name) =>
            toolOn(pattern, name) !== undefined &&
            !(own.includes(name) && canTurnOffTool(pattern, name, servers)),
        ),
    );
    if (cannot.length > 0)
      throw new RulesNotHeldError(notHeldLine("Codex", cannot.map(deniedWords)), cannot);
    const ours = new Map<string, Map<string, string>>();
    const theirs = new Map<string, readonly string[]>();
    for (const name of withTools) {
      const tools = denied.flatMap((pattern) => {
        const tool = toolOn(pattern, name);
        return tool === undefined ? [] : [[pattern, tool] as const];
      });
      if (tools.length === 0) continue;
      input.beforeActing?.();
      const call = codexToolServerSettings(input, name, codex);
      const read = this.#read(call, signal).then(disabledTools);
      theirs.set(name, await read.catch(notChecked(tools.map(([pattern]) => pattern))));
      ours.set(name, new Map(tools));
    }
    return { own, theirs, ours };
  }

  /**
   * The person's enabled tool servers, so a one-call program can turn each off, or with `every`
   * each one Codex has; none if unread.
   */
  async #toolServers(
    input: Pick<NameTaskInput, "env" | "home" | "cwd" | "rules">,
    codex: CodexProgram,
    signal: AbortSignal,
    required = false,
    every = false,
  ): Promise<string[]> {
    try {
      const call = codexToolServerList(input, codex, every);
      const listed = await this.#read(call, signal);
      if (required && !isToolServerList(listed)) throw new Error("Could not check tool servers");
      return enabledToolServers(listed);
    } catch (error) {
      if (required) throw error;
      return [];
    }
  }

  /** What `codex mcp` says, within `CODEX_TOOL_SERVER_LIST_MS`; it throws when it fails. */
  #read(call: ProgramCall, signal: AbortSignal): Promise<string> {
    const start = this.#options.startProgram ?? spawnProgram;
    const limits = { deadlineMs: CODEX_TOOL_SERVER_LIST_MS, signal };
    return withDeadline("Codex", limits, async (reading) => {
      refuseNul(call);
      const { code, stdout, stdoutCut } = await runProgram(start, call, "Codex", reading);
      if (code !== 0 || stdoutCut) throw new Error("Could not read Codex's tool servers");
      return stdout;
    });
  }
}
