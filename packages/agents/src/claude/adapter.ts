// Claude Code, driven through Anthropic's Agent SDK on the person's own installed `claude`.

import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { randomUUID } from "node:crypto";
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentLimits,
  AgentLook,
  AgentModel,
  AgentSession,
  AskOnceAnswer,
  AskOnceInput,
  LookInput,
  NameTaskInput,
  OpenSessionInput,
  ProgramInput,
  ProgramLaunch,
  SignInInput,
} from "../adapter.ts";
import { COULD_NOT_LOOK, doesntStart } from "../adapter.ts";
import { ASK_DEADLINE_MS, askPrompt, fieldsOf, questionLines } from "../ask.ts";
import type { Clock } from "../clock.ts";
import { SYSTEM_CLOCK } from "../codex/rpc.ts";
import {
  CantAnswerOnlyError,
  CantAskEveryTimeError,
  notingLauncher,
  ProgramNeedsError,
  programNeedsLine,
  THESE_FILES,
  type WindowsFiles,
} from "../find.ts";
import { MODELS_READ_MS } from "../models.ts";
import {
  nameOf,
  runProgram,
  spawnProgram,
  withDeadline,
  type ProgramCall,
  type ProgramResult,
  type StartProgram,
} from "../name.ts";
import { readClaudeStatus, versionIn } from "./status.ts";
import {
  CLAUDE_ENGINE_TICKETS,
  CLAUDE_PERMISSION_MODES,
  CLAUDE_SIGN_IN,
  CLAUDE_SIGN_IN_AWAY,
  claudeAskCall,
  claudeAskOf,
  claudeEnv,
  claudeNameCall,
  claudeNameOf,
  connectedAsks,
  findClaude,
  hasManagedToolServers,
  limitedQueryOptions,
  startedLimited,
  loadQuery,
  modelsQueryOptions,
  NO_SESSION_PERSISTENCE_REFUSED,
  refusedOption,
  startsByVersion,
  SIGN_IN_BROWSER,
  type QueryLike,
  type RunQuery,
} from "./launch.ts";
import { notAsked, notHeldLine, RulesNotHeldError } from "../rules.ts";
import { AsyncQueue } from "./queue.ts";
import { readClaudeLimits } from "./limits.ts";
import { readClaudeModels } from "./models.ts";
import { folderLook, FolderSettingsError, type FolderSetup, heldFolder } from "./plain.ts";
import { asksBeforeChanges, asksForAll, ClaudeSession, LOOK_MS } from "./session.ts";
import {
  ANSWERS_ONLY_FROM,
  answersOnlyOn,
  askingOn,
  asksEveryTimeOn,
  goodFor,
  stampOf,
  VERSION_READ_MS,
} from "./version.ts";

/** What a person reads when Claude Code didn't say its version in time, and never had before. */
const VERSION_NOT_SAID = "Couldn't check Claude Code's version. Try again.";

/** What a newer version is needed for, by what the one there is good for. */
const NEEDS = { nothing: "runs", "full access": "asks", asking: undefined } as const;

/** Fails on a version known to be too old for any bot; gives any other back. */
function notTooOld(version: string | undefined): string | undefined {
  if (goodFor(version) !== "nothing") return version;
  throw new ProgramNeedsError(programNeedsLine("Claude Code", "runs"), "runs");
}

export interface ClaudeAdapterOptions {
  /** Claude Code's program, when not the `claude` on the session's PATH. */
  readonly claudePath?: string;
  /** Stands in for the SDK's `query`; tests give a recording's. */
  readonly run?: RunQuery;
  /** Where a tool server Claude Code could not reach is reported, by name only. */
  readonly log?: (line: string) => void;
  /** Makes each user message's uuid; tests give a recording's. */
  readonly newUuid?: () => string;
  /** Starts the program a task's name is asked of, and a look's checks; tests give a stand-in. */
  readonly startProgram?: StartProgram;
  /** Where an administrator's tool-server file would be; tests give their own. */
  readonly managedToolServersPath?: string;
  /** Times the look's wait for the models and a session's changes; tests give their own. */
  readonly clock?: Clock;
  /** Gives each call of the engine's tool its ticket; `CLAUDE_ENGINE_TICKETS` when not given. */
  readonly engineTickets?: boolean;
  /** The system the look's checks run on; tests give their own. */
  readonly platform?: NodeJS.Platform;
  /** What the look reads of the files on Windows; tests give made-up ones. */
  readonly files?: WindowsFiles;
}

/** Only content from the model counts. Setup, block headers and empty deltas do not. */
function carriesOutput(message: Record<string, unknown>): boolean {
  if (message.type !== "stream_event") return false;
  const event = fieldsOf(message.event);
  if (event.type !== "content_block_delta") return false;
  const delta = fieldsOf(event.delta);
  if (delta.type === "text_delta") return typeof delta.text === "string" && delta.text !== "";
  return (
    delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking !== ""
  );
}

const CAPABILITIES: AgentCapabilities = {
  canSteer: true,
  canResumeAfterRestart: true,
  permissionModes: CLAUDE_PERMISSION_MODES,
  hasSpeedOption: true,
  answersOnly: true,
  ownFolderOnly: true,
  askFirst: true,
  asksShellAndWeb: true,
};

export class ClaudeAdapter implements AgentAdapter {
  readonly kind = "claude";
  readonly reportsFirstOutput = true;
  readonly acceptsAskImages = true;
  readonly readsLimits = true;
  readonly #options: ClaudeAdapterOptions;
  /** The version last read, with the program it is of and what told that file from another. */
  #seen: { readonly path: string; readonly stamp: string; readonly version: string } | undefined;
  /** Reads of a version for `asksEveryTimeNow`, by program and where it runs, shared meanwhile. */
  readonly #reading = new Map<string, Promise<boolean>>();

  constructor(options: ClaudeAdapterOptions = {}) {
    this.#options = options;
  }

  capabilities(): AgentCapabilities {
    const seen = this.#seen;
    const known = seen !== undefined && seen.stamp === stampOf(seen.path);
    return {
      ...CAPABILITIES,
      ...((this.#options.engineTickets ?? CLAUDE_ENGINE_TICKETS) && { engineTickets: true }),
      asksEveryTime: known ? askingOn(seen.version) : "unknown",
    };
  }

  async asksEveryTimeNow(input: ProgramInput): Promise<boolean> {
    const executable = await findClaude(input.env, this.#options.claudePath).catch(() => undefined);
    if (executable === undefined) return false;
    if (this.#asks(executable)) return true;
    const key = JSON.stringify([executable, input.cwd, input.home]);
    let reading = this.#reading.get(key);
    if (reading === undefined) {
      reading = this.#readAsks(executable, input).finally(() => this.#reading.delete(key));
      this.#reading.set(key, reading);
    }
    return reading;
  }

  /** Whether the version last read is of `executable` as it is now, and late enough. */
  #asks(executable: string): boolean {
    const seen = this.#seen;
    return (
      seen?.path === executable &&
      asksEveryTimeOn(seen.version) &&
      seen.stamp === stampOf(executable)
    );
  }

  /** Keeps the version `executable` said, unless the file there changed since `stamp`. */
  #keepVersion(executable: string, stamp: string | undefined, version: string | undefined): void {
    if (version === undefined || stamp === undefined || stamp !== stampOf(executable)) return;
    this.#seen = { path: executable, stamp, version };
  }

  /**
   * Asks `executable` its version now; none when it says none, or its file changed meanwhile. Rejects
   * once `signal` aborts.
   */
  async #readVersion(
    executable: string,
    input: ProgramInput,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const cut = new AbortController();
    const stop = (): void => cut.abort();
    void (this.#options.clock ?? SYSTEM_CLOCK).sleep(VERSION_READ_MS).then(stop);
    const stamp = stampOf(executable);
    const call = {
      command: executable,
      args: ["--version"],
      cwd: input.cwd,
      env: claudeEnv(input.env, input.home),
      stdin: "",
    };
    const start = this.#options.startProgram ?? spawnProgram;
    const ends = signal ? AbortSignal.any([cut.signal, signal]) : cut.signal;
    const said = await runProgram(start, call, "Claude Code", ends).catch(() => undefined);
    signal?.throwIfAborted();
    const version = said?.code === 0 ? versionIn(said.stdout) : undefined;
    this.#keepVersion(executable, stamp, version);
    return stamp !== undefined && stamp === stampOf(executable) ? version : undefined;
  }

  /** Whether the version `executable` says now is late enough; no when it says none. */
  async #readAsks(executable: string, input: ProgramInput): Promise<boolean> {
    // What this call was told: `#seen` may already be of another folder asked meanwhile.
    return asksEveryTimeOn(await this.#readVersion(executable, input));
  }

  /**
   * Whether `executable`, which `said` its version now, is late enough for a bot that asks before
   * changes, in a folder that is plain or not (`setUp`): in a plain one, when it said nothing, by
   * what the same file said last. Undefined when no version is known.
   */
  #asksFirst(executable: string, said: string | undefined, setUp: boolean): boolean | undefined {
    if (setUp) return said === undefined ? undefined : asksEveryTimeOn(said);
    const seen = this.#seen;
    const same = seen?.path === executable && seen.stamp === stampOf(executable);
    const version = notTooOld(said ?? (same ? seen.version : undefined));
    return version === undefined ? undefined : goodFor(version) === "asking";
  }

  /** Whether the bot's folder is set up (`plain.ts`); yes when the look takes too long. */
  async #isSetUp(input: OpenSessionInput): Promise<boolean> {
    const late = (this.#options.clock ?? SYSTEM_CLOCK).sleep(LOOK_MS).then(() => "set-up");
    return (await Promise.race([folderLook(input.cwd, input.env), late])) === "set-up";
  }

  /**
   * How Claude Code is started in the bot's folder so the person's answers count. Fails with
   * `FolderSettingsError` when that can't be told, or the look takes too long.
   */
  async #heldFolder(input: OpenSessionInput): Promise<FolderSetup> {
    const late = (this.#options.clock ?? SYSTEM_CLOCK).sleep(LOOK_MS).then(() => undefined);
    const looked = heldFolder(input.cwd, input.env, input.ownFolderOnly === true);
    const setup = await Promise.race([looked, late]);
    if (setup === undefined) throw new FolderSettingsError("unchecked");
    return setup;
  }

  /**
   * Fails when there is no `claude` to start, or none that can be held to `answersOnly`,
   * `asksEveryTime`, `ownFolderOnly`, a connected tool of `askFirst`, or to ask before changes.
   * So it does on one known to be too old for any bot. A bot held to nothing of the kind starts
   * without its version being asked (`ClaudeSession` asks it when the program ends at once).
   */
  async openSession(input: OpenSessionInput): Promise<AgentSession> {
    const executable = await findClaude(input.env, this.#options.claudePath);
    const readVersion = () => this.#readVersion(executable, input);
    // Of the program itself for each start, and never as last known: it updates itself. Asked once,
    // whatever of it a start goes by.
    let asked: Promise<string | undefined> | undefined;
    // Only this read ends with the opening: the session's own reads come after it has opened.
    const version = () => (asked ??= this.#readVersion(executable, input, input.signal));
    const goodVersion = async () => notTooOld(await version());
    if (input.answersOnly === true) {
      input.beforeActing?.();
      // An administrator's tool servers start in every session, whatever it is started with.
      if (await hasManagedToolServers(this.#options.managedToolServersPath))
        throw new CantAnswerOnlyError({ managed: true });
      const seen = await version();
      if (!answersOnlyOn(seen))
        throw new CantAnswerOnlyError(
          goodFor(seen) === undefined ? undefined : { needs: ANSWERS_ONLY_FROM },
        );
    }
    if (input.ownFolderOnly === true) {
      const held = input.asksEveryTime === true && input.permissionMode === "ask";
      // An administrator's tool servers start in every session, whatever it is started with.
      if (!held || (await hasManagedToolServers(this.#options.managedToolServersPath)))
        throw new CantAskEveryTimeError();
    }
    if (input.asksEveryTime === true) {
      // Asked of the program each time: one started through another file may be another version
      // while that file stays the same.
      input.beforeActing?.();
      if (!asksEveryTimeOn(await version())) throw new CantAskEveryTimeError();
    }
    const connected = connectedAsks(input);
    if (connected.length > 0) {
      input.beforeActing?.();
      if (!asksEveryTimeOn(await goodVersion()))
        throw new RulesNotHeldError(
          notHeldLine("this version of Claude Code", notAsked(connected)),
        );
    }
    let strict: FolderSetup | undefined;
    if (asksBeforeChanges(input)) {
      const setUp = await this.#isSetUp(input);
      input.beforeActing?.();
      const can = this.#asksFirst(executable, await goodVersion(), setUp);
      if (can === undefined) throw new Error(VERSION_NOT_SAID);
      if (!can) throw new CantAskEveryTimeError();
      if (setUp) strict = await this.#heldFolder(input);
    } else if (asksForAll(input)) strict = await this.#heldFolder(input);
    const run = this.#options.run ?? (await loadQuery());
    const log = this.#options.log ?? ((line: string) => console.warn(line));
    const newUuid = this.#options.newUuid ?? randomUUID;
    const clock = this.#options.clock ?? SYSTEM_CLOCK;
    const engineTickets = this.#options.engineTickets;
    if (startsByVersion(input)) {
      input.beforeActing?.();
      await goodVersion();
    }
    const said = asked && { said: await asked };
    // The session starts the program as it is made: not for a turn stopped during the waits above.
    input.signal?.throwIfAborted();
    return new ClaudeSession(input, {
      executable,
      run,
      log,
      newUuid,
      clock,
      ...(strict && { strict }),
      readVersion,
      ...(said && { version: said }),
      heldFolder: () => this.#heldFolder(input),
      ...(engineTickets === undefined ? {} : { engineTickets }),
    });
  }

  /**
   * `claude --version` and `claude auth status --json` of the `claude` a session would start, then,
   * once signed in and when `readModels` says so, its models, from a query opened only to ask for
   * them: a program the look would not otherwise start. The same query is asked for the plan's
   * limits when `readLimits` says so. Signed out on macOS, the keychain list too.
   */
  async look(input: LookInput): Promise<AgentLook> {
    const { claudePath, platform = process.platform, files } = this.#options;
    const noted = notingLauncher("claude", files ?? THESE_FILES);
    const executable = await findClaude(input.env, claudePath, platform, noted.files).catch(
      () => undefined,
    );
    if (executable === undefined)
      return { found: false, ...(noted.met() && { launcherRefused: true }) };
    const start = this.#options.startProgram ?? spawnProgram;
    const env = claudeEnv(input.env, input.home);
    const stamp = stampOf(executable);
    const status = await readClaudeStatus(
      executable,
      async (command, args, waitMs) => {
        const call = { command, args, cwd: input.cwd, env, stdin: "" };
        // A command with a wait of its own is ended at it, or when the look is.
        const cut = new AbortController();
        const stop = (): void => cut.abort();
        input.signal.addEventListener("abort", stop, { once: true });
        if (input.signal.aborted) stop();
        if (waitMs !== undefined)
          void (this.#options.clock ?? SYSTEM_CLOCK).sleep(waitMs).then(stop);
        try {
          const ended = await runProgram(start, call, "Claude Code", cut.signal);
          const { code, signal, stdout } = ended;
          return { exitCode: code ?? -1, ...(signal && { signal }), stdout };
        } finally {
          input.signal.removeEventListener("abort", stop);
        }
      },
      platform,
    );
    this.#keepVersion(executable, stamp, status.version);
    if (status.doesntStart !== undefined)
      return doesntStart(platform === "win32" && status.doesntStart === "refused", stamp);
    if (status.signedIn === null) return COULD_NOT_LOOK;
    const seen = {
      ...(status.version === undefined ? {} : { version: status.version }),
      signedIn: status.signedIn,
      ...(status.plan === undefined ? {} : { plan: status.plan }),
    };
    const wanted = input.readModels?.(seen) ?? true;
    const read =
      wanted && status.signedIn && !input.signal.aborted
        ? await this.#models(input, executable)
        : undefined;
    const needs = NEEDS[goodFor(status.version) ?? "asking"];
    return {
      found: true,
      ...(needs && { needs }),
      signedIn: status.signedIn,
      ...(status.signedOutBecause === undefined
        ? {}
        : { signedOutBecause: status.signedOutBecause }),
      ...(status.plan === undefined ? {} : { plan: status.plan }),
      ...(status.noPlanNamed && { noPlanNamed: true }),
      ...(status.byKeyHelper && { byKeyHelper: true }),
      ...(read === undefined ? {} : { models: read.models }),
      ...(read?.limits === undefined ? {} : { limits: read.limits }),
    };
  }

  /**
   * The models a query of `executable` reports; none when it gives none, or none within
   * `MODELS_READ_MS`, when its query is closed. With them, the plan's limits when they are asked for.
   */
  async #models(
    input: LookInput,
    executable: string,
  ): Promise<{ models: AgentModel[]; limits: AgentLimits | undefined } | undefined> {
    const clock = this.#options.clock ?? SYSTEM_CLOCK;
    const limit = new AbortController();
    const stop = () => limit.abort();
    input.signal.addEventListener("abort", stop, { once: true });
    void clock.sleep(MODELS_READ_MS).then(stop);
    try {
      const run = this.#options.run ?? (await loadQuery());
      const managed = await hasManagedToolServers(this.#options.managedToolServersPath);
      const options = modelsQueryOptions(input, executable, managed);
      const readLimits =
        !limit.signal.aborted && input.readLimits?.() === true
          ? (query: QueryLike) => readClaudeLimits(query, clock)
          : undefined;
      return await readClaudeModels(run, options, limit.signal, readLimits);
    } catch {
      return undefined;
    } finally {
      input.signal.removeEventListener("abort", stop);
      stop();
    }
  }

  /**
   * `claude auth login` of the `claude` a session would start; with `away`, its subscription's
   * sign-in with `BROWSER` a program that does nothing.
   */
  async signInLaunch(input: SignInInput): Promise<ProgramLaunch | undefined> {
    const executable = await findClaude(input.env, this.#options.claudePath).catch(() => undefined);
    if (executable === undefined) return undefined;
    const env = claudeEnv(input.env, input.home);
    if (input.away !== true)
      return { command: executable, args: CLAUDE_SIGN_IN, cwd: input.cwd, env };
    const away = { ...env, BROWSER: SIGN_IN_BROWSER };
    return { command: executable, args: CLAUDE_SIGN_IN_AWAY, cwd: input.cwd, env: away };
  }

  /** Asks the `claude` a session would start, found the same way. */
  async nameTask(input: NameTaskInput): Promise<string | undefined> {
    const program = "Claude Code";
    return withDeadline(program, input, async (signal) => {
      const result = await this.#print(input, signal, (executable, options) =>
        claudeNameCall(input, executable, options),
      );
      return nameOf(result, program, claudeNameOf, input.maxChars);
    });
  }

  /** Asks the same `claude` a question, as a name is asked; its JSON says how it ended. */
  async askOnce(input: AskOnceInput): Promise<AskOnceAnswer> {
    const program = "Claude Code";
    const limits = { deadlineMs: input.deadlineMs ?? ASK_DEADLINE_MS, signal: input.signal };
    return withDeadline(program, limits, async (signal) => {
      if (input.skillSample) return this.#sample(input, signal);
      let first = input.onFirstOutput;
      let ended: AskOnceAnswer | undefined;
      let cut = false;
      const read = (message: Record<string, unknown>) => {
        if (ended) return;
        if (message.type === "result") {
          ended = claudeAskOf(message);
          if ("answer" in ended && ended.answer) first?.();
          first = undefined;
        } else if (first && carriesOutput(message)) {
          first();
          first = undefined;
        }
      };
      let lines: ReturnType<typeof questionLines> | undefined;
      const result = await this.#print(
        input,
        signal,
        (executable, options) => {
          // A retry gets a fresh reader. Neither its start nor its output restarts a clock.
          ended = undefined;
          cut = false;
          lines = questionLines(signal, read, () => {
            cut = true;
          });
          return { ...claudeAskCall(input, executable, options), onStdout: lines.onStdout };
        },
        input.onProgramStart,
      );
      lines?.finish();
      if (
        input.effort !== undefined &&
        result.code !== 0 &&
        refusedOption(result.stderr ?? "") === "effort"
      )
        return { failure: { kind: "effort_refused" } };
      if (ended === undefined && cut) return { failure: { kind: "output_cut" } };
      if (ended === undefined && result.code !== 0) throw new Error(`${program} gave no answer`);
      return ended ?? { failure: { kind: "incomplete" } };
    });
  }

  // Only the skill page needs this start. The designer keeps its print-mode call.
  async #sample(input: AskOnceInput, signal: AbortSignal): Promise<AskOnceAnswer> {
    let refused: AskOnceAnswer = { failure: { kind: "other", notLimited: true } };
    const prompt = new AsyncQueue<SDKUserMessage>();
    let query: QueryLike | undefined;
    const stop = Promise.withResolvers<undefined>();
    const cancel = () => stop.resolve(undefined);
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, 5000);
    try {
      if (await hasManagedToolServers(this.#options.managedToolServersPath)) return refused;
      const executable = await findClaude(input.env, this.#options.claudePath);
      const run = this.#options.run ?? (await loadQuery());
      if (signal.aborted) return refused;
      const options = limitedQueryOptions(
        { ...input, instructions: "Answer only from the question." },
        executable,
        () => {},
      );
      query = run({ prompt, options });
      // system/init can come with the first turn. Before giving the SDK even one word,
      // check this process through control requests alone. An early turn is unexpected.
      const messages = query[Symbol.asyncIterator]();
      const first = messages.next();
      const checked = await Promise.race([
        stop.promise,
        first.then(() => undefined),
        Promise.all([
          query.initializationResult?.(),
          query.mcpServerStatus?.(),
          query.getContextUsage?.({ detail: "summary" }),
          query.getHooksListing?.(),
        ]),
      ]);
      if (!checked || signal.aborted) return refused;
      const [init, servers, context, listing] = checked;
      const none = (items: unknown) => Array.isArray(items) && items.length === 0;
      if (
        !init ||
        !answersOnlyOn(init.claude_code_version) ||
        !Array.isArray(init.commands) ||
        !init.commands.every((row) => row.builtin === true && typeof row.name === "string") ||
        !none(servers) ||
        !context ||
        !none(context.memoryFiles) ||
        !none(context.agents) ||
        !none(context.mcpTools) ||
        !none(context.systemTools) ||
        (context.deferredBuiltinTools !== undefined && !none(context.deferredBuiltinTools)) ||
        (context.mcpInstructions !== undefined && !none(context.mcpInstructions)) ||
        // Managed hooks can run without appearing in the list, even with disableAllHooks.
        !none(listing?.hooks) ||
        listing?.policy?.policyHookCount !== 0 ||
        listing.policy.managedOnly !== false ||
        listing.policy.policyUnreadable !== undefined ||
        (context.skills !== undefined &&
          (context.skills.totalSkills !== 0 || !none(context.skills.skillFrontmatter)))
      )
        return refused;
      clearTimeout(timer);
      prompt.push({
        type: "user",
        parent_tool_use_id: null,
        client_composed: true,
        message: { role: "user", content: askPrompt(input.prompt, input.schema) },
      });
      // From here the program may have received the sample. Never say it was withheld.
      refused = { failure: { kind: "other" } };
      const frame = await Promise.race([first, stop.promise]);
      if (
        !frame ||
        frame.done ||
        frame.value.type !== "system" ||
        frame.value.subtype !== "init" ||
        !startedLimited(frame.value, init.commands)
      )
        return refused;
      while (!signal.aborted) {
        const next = await Promise.race([messages.next(), stop.promise]);
        if (!next || next.done) break;
        const message = next.value;
        if (message.type === "result") return claudeAskOf(fieldsOf(message));
        if (message.type === "rate_limit_event") continue;
        if (message.type === "system") {
          // A retry or thinking update can precede the answer. A second start or action cannot.
          if (
            /^(init$|hook_|task_|background_tasks_|local_command_|plugin_|memory_|files_|elicitation_|permission_)/.test(
              message.subtype,
            )
          )
            return refused;
          continue;
        }
        if (
          message.type !== "assistant" ||
          message.message.content.some((block) => block.type.endsWith("tool_use"))
        )
          return refused;
      }
      return refused;
    } catch {
      return refused;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      prompt.end();
      query?.close();
    }
  }

  /**
   * One print-mode call of the `claude` a session would start, asked once more without
   * `--no-session-persistence` when its version refuses that flag. Never save a picture.
   */
  async #print(
    input: Pick<NameTaskInput, "env"> & { images?: readonly string[] },
    signal: AbortSignal,
    call: (
      executable: string,
      options: { readonly managedToolServers: boolean; readonly saveless: boolean },
    ) => ProgramCall,
    onStart?: () => void,
  ): Promise<ProgramResult> {
    const program = "Claude Code";
    const start = this.#options.startProgram ?? spawnProgram;
    const executable = await findClaude(input.env, this.#options.claudePath);
    const managedToolServers = await hasManagedToolServers(this.#options.managedToolServersPath);
    const run = (saveless: boolean) =>
      runProgram(
        start,
        call(executable, { managedToolServers, saveless }),
        program,
        signal,
        saveless ? onStart : undefined,
      );
    const result = await run(true);
    if (
      !input.images &&
      result.code !== 0 &&
      result.stderr?.includes(NO_SESSION_PERSISTENCE_REFUSED) === true
    ) {
      return run(false);
    }
    return result;
  }
}
