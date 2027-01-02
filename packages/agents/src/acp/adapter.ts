// An agent that speaks ACP, driven through its own program. The engine has one for OpenCode, one
// for Kiro, one for GitHub Copilot and one for Antigravity, and starts each only for a bot on an
// agent it offers.

import { realpath, stat } from "node:fs/promises";
import {
  asksNotYet,
  COULD_NOT_LOOK,
  type AgentAdapter,
  type AskOnceAnswer,
  type AskOnceInput,
  type TurnFailure,
  type AgentModel,
  type AgentCapabilities,
  type AgentLook,
  type AgentSession,
  type DeviceSignInInput,
  type DeviceSignInStart,
  type LookInput,
  type PermissionMode,
  type OpenSessionInput,
  type SignInAccount,
  type SignInInput,
} from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { SYSTEM_CLOCK } from "../codex/rpc.ts";
import { Secrets } from "../codex/scrub.ts";
import { exitOf, spawnCodex as spawnStdio, type CodexProcess } from "../codex/transport.ts";
import {
  AsksNotYetError,
  ProgramNeedsError,
  programNeedsLine,
  ProgramNotFoundError,
  SignInNeededError,
  type ProgramNeeds,
} from "../find.ts";
import type { ProgramLaunch } from "../adapter.ts";
import { THIS_HOST, type LaunchHost } from "../codex/launch.ts";
import { ASK_DEADLINE_MS, askPrompt } from "../ask.ts";
import { runProgram, spawnProgram, withDeadline, type StartProgram } from "../name.ts";
import { majorOf, refuseUntried, untriedMajor } from "../tried.ts";
import {
  ASKS_HELD,
  notAsked,
  notHeldLine,
  RULES_ENFORCED,
  RulesNotHeldError,
  unenforced,
} from "../rules.ts";
import { withEfforts, type Setting } from "./config.ts";
import { startPrintedSignIn } from "./device-sign-in.ts";
import { lacksKeyStore } from "./key-store.ts";
import { acpLaunch, findAcpProgram, shortRunEnv, type AcpAgent } from "./launch.ts";
import { newLocalAccess, putFile, type LocalAccess } from "./local-access.ts";
import { askLocal } from "./local-status.ts";
import type { OpenCodeRule } from "./opencode-rules.ts";
import { ACP_ERRORS, isFrom } from "./protocol.ts";
import { AcpRpcError } from "./rpc.ts";
import { AcpSession, RETIRED_EXIT_MS, shownId, type StartedProgram } from "./session.ts";

export interface AcpAdapterOptions {
  readonly agent: AcpAgent;
  /** This app's version, as the agent is told it. */
  readonly version: string;
  /** The agent's program, when not the one on the person's PATH. */
  readonly programPath?: string;
  /** Starts the program; tests give a scripted process instead. */
  readonly start?: (launch: ProgramLaunch) => CodexProcess;
  /** Times each request's deadline and a stopped turn's wait; tests give their own. */
  readonly clock?: Clock;
  /** The system the program runs on; tests give their own. */
  readonly host?: LaunchHost;
  /** Asks a started program something of itself; tests give a stand-in. */
  readonly askLocal?: typeof askLocal;
  /** Starts a look's run of the program; tests give a stand-in. */
  readonly startProgram?: StartProgram;
}

/** The program's launch, for a start given `own`; `args` stand for the agent's. */
type LaunchWith = (
  own?: { readonly access: LocalAccess; readonly file?: string | undefined },
  args?: readonly string[],
) => ProgramLaunch;

/** `acpLaunch`, for each start. */
const launchWith =
  (agent: AcpAgent, program: string, input: OpenSessionInput, host: LaunchHost): LaunchWith =>
  (given, before = agent.args) => {
    const own =
      given &&
      agent.ownStart?.({
        access: given.access,
        env: input.env,
        permissionMode: input.permissionMode,
        ...(given.file === undefined ? {} : { file: given.file }),
      });
    return acpLaunch(
      { ...agent, args: [...before, ...(own?.args ?? [])] },
      program,
      { ...input, env: { ...input.env, ...own?.env } },
      host,
    );
  };

/**
 * Refuses to start a program of the agent's program's name that didn't say its version the way
 * that program does (`AcpAgent.ownVersion`): "" from `#versionOf`, or null when it said nothing in
 * time. Undefined, a scripted program's, has none to say.
 */
function refuseNotOwn(version: string | null | undefined, agent: AcpAgent): void {
  if (agent.ownVersion === undefined || version === undefined) return;
  if (version === null)
    throw new ProgramNeedsError(programNeedsLine(agent.name, "version"), "version");
  if (version === "")
    throw new ProgramNotFoundError(
      `The \`${agent.program}\` on the PATH didn't say it is ${agent.name}, so it was not started`,
    );
}

/** What a program of `version` can't open a session for (`AcpAgent.from`); none when it runs any. */
function needsOf(version: string | null, { from }: AcpAgent): ProgramNeeds | undefined {
  if (from === undefined) return undefined;
  if (version === null) return "version";
  if (isFrom(version, from.asks)) return undefined;
  return isFrom(version, from.runs) === false ? "runs" : "asks";
}

/**
 * How much of `ownStart` a program of `version` takes (`AcpAgent.from`): all of it, only what is
 * local, or none when the version can't be read or, null, didn't come in time. Refused when it
 * doesn't run here, too old or not tried yet, or not for a session that asks before changes.
 */
function takesOf(
  version: string | null,
  { permissionMode }: Pick<OpenSessionInput, "permissionMode">,
  agent: AcpAgent,
): "all" | "local" | "none" {
  if (version !== null && agent.majors) refuseUntried(agent.name, version, agent.majors, false);
  const needs = needsOf(version, agent);
  if (needs === undefined) return "all";
  if (needs === "runs" || permissionMode === "ask")
    throw new ProgramNeedsError(programNeedsLine(agent.name, needs), needs);
  return version !== null && isFrom(version, agent.from!.runs) ? "local" : "none";
}

/** What a look says of the program's version (`AgentLook`): too old, too new, or not heard. */
type VersionLook = Pick<Extract<AgentLook, { needs?: unknown }>, "needs" | "tooOld" | "untried">;
const UNHEARD: VersionLook = { needs: "version" };

/**
 * What a session opened with no model says of the model the program runs on then: its `id`, and
 * the session's effort setting, which is of that model.
 */
interface OwnModel {
  readonly id?: string;
  readonly effort?: Setting;
}

/** A version the program said, and of which file (`fileOf`); none when that could not be read. */
interface SaidVersion {
  readonly version: string;
  readonly file: string | undefined;
}

/** The file `launch` starts, as it is now, told apart from what an update puts there. */
async function fileOf({ command, args }: ProgramLaunch): Promise<string | undefined> {
  try {
    const path = await realpath(command);
    const { ino, size, mtimeMs, ctimeMs } = await stat(path);
    return JSON.stringify([path, ino, size, mtimeMs, ctimeMs, args]);
  } catch {
    return undefined;
  }
}

/** How long a start waits to hear the program's version. */
const VERSION_DEADLINE_MS = 30_000;
/** How long a look waits to hear which of the agent's own models are free. */
const PRICES_DEADLINE_MS = 5_000;
/** How long a look that has to ask for the program's version itself waits to hear it. */
export const LOOK_VERSION_DEADLINE_MS = 5_000;
/** What is kept of that answer: a hundred models with all that is known of each is about 90,000. */
const PRICES_KEEP_CHARS = 2_000_000;

export class AcpAdapter implements AgentAdapter {
  readonly kind: string;
  readonly reportsFirstOutput: boolean;
  readonly #options: AcpAdapterOptions;
  /** The last start of the program under way: a session opening, or a look's run. */
  #starting: Promise<void> = Promise.resolve();
  /** The last version the program said, before a start or in a look, and of which file it was. */
  #said: SaidVersion | undefined;
  /**
   * One question, for an agent whose program can be held to no tools at all (`AcpAgent.ask`);
   * none for any other, which is then never asked.
   */
  readonly askOnce?: (input: AskOnceInput) => Promise<AskOnceAnswer>;
  /** Its own sign-in that opens its page here (`AcpAgent.signIn`); none for an agent without one. */
  readonly signInLaunch?: (input: SignInInput) => Promise<ProgramLaunch | undefined>;
  /** Its sign-in by a page and a short code (`AcpAgent.deviceSignIn`); none without one. */
  readonly deviceSignIn?: (input: DeviceSignInInput) => Promise<DeviceSignInStart>;
  /** The kinds of account that sign-in has to be told one of (`PrintedSignIn.accounts`). */
  readonly signInAccounts?: readonly SignInAccount[];
  /** For an agent that keeps its sign-in in the system's key store (`AcpAgent.keepsInKeyStore`). */
  readonly lacksKeyStore?: (input: LookInput) => Promise<boolean>;

  constructor(options: AcpAdapterOptions) {
    this.kind = options.agent.kind;
    this.reportsFirstOutput = options.agent.ask !== undefined;
    this.#options = options;
    if (options.agent.ask !== undefined) this.askOnce = (input) => this.#askOnce(input);
    const { signIn, deviceSignIn } = options.agent;
    if (signIn !== undefined)
      // By a code it is `deviceSignIn`, never this.
      this.signInLaunch = async (input) =>
        input.away === true ? undefined : this.#signInLaunch(signIn, input);
    if (deviceSignIn?.accounts !== undefined)
      this.signInAccounts = Object.keys(deviceSignIn.accounts) as SignInAccount[];
    if (options.agent.keepsInKeyStore === true)
      this.lacksKeyStore = (input) =>
        lacksKeyStore(
          options.startProgram ?? spawnProgram,
          input,
          (options.host ?? THIS_HOST).platform,
        );
    if (deviceSignIn !== undefined)
      this.deviceSignIn = async (input) => {
        const { args, accounts } = deviceSignIn;
        const account = input.account === undefined ? undefined : accounts?.[input.account];
        // Never started on an account nobody chose.
        if (accounts !== undefined && account === undefined) return { failed: "could-not-start" };
        const launch = await this.#signInLaunch([...args, ...(account ?? [])], input);
        if (launch === undefined) return { failed: "not-found" };
        const start = options.startProgram ?? spawnProgram;
        const { name } = options.agent;
        return startPrintedSignIn(start, launch, name, deviceSignIn.host, input.signal);
      };
  }

  /**
   * The permission modes the agent is held to; with none, its own settings say what it asks
   * (`ownPermissions`), and each ask is the person's to answer. No steering and no faster mode:
   * the protocol has neither.
   */
  capabilities(): AgentCapabilities {
    const permissionModes = this.#permissionModes();
    return {
      canSteer: false,
      canResumeAfterRestart: this.#options.agent.canResumeAfterRestart,
      permissionModes,
      hasSpeedOption: false,
      ...(permissionModes.length === 0 ? { ownPermissions: true } : {}),
      // A held agent's process keeps the model it was started on.
      ...(this.#options.agent.bind === undefined ? {} : { modelPerSession: true }),
    };
  }

  /** The permission modes the agent takes on the system its program runs on. */
  #permissionModes(): readonly PermissionMode[] {
    const { permissionModes = [], asksNotOn = [] } = this.#options.agent;
    const { platform } = this.#options.host ?? THIS_HOST;
    return asksNotOn.includes(platform)
      ? permissionModes.filter((mode) => mode !== "ask")
      : permissionModes;
  }

  /**
   * One process a session. Resolves once the conversation is started, loaded or resumed. Fails
   * with `ProgramNotFoundError` when the program is not there to start, and `SignInNeededError`
   * when it refused the conversation for want of a sign-in.
   */
  async openSession(given: OpenSessionInput): Promise<AgentSession> {
    const { agent } = this.#options;
    if (given.permissionMode === "ask" && asksNotYet(this.capabilities()))
      throw new AsksNotYetError(`${agent.name} doesn't ask before changes on this system yet`);
    // Taken once, before anything is awaited: a change to the caller's object later changes nothing.
    const mode = given.permissionMode && agent.sessionModes?.[given.permissionMode];
    const input: OpenSessionInput = {
      ...given,
      env: { ...given.env },
      ...(mode === undefined ? {} : { mode }),
    };
    // No hook here answers a call before it runs: never run with a rule the engine doesn't hold.
    const cannot = [
      ...(input.rules === undefined
        ? []
        : unenforced(input.rules, RULES_ENFORCED[agent.kind] ?? [])),
      ...notAsked(input.askFirst ?? [], ASKS_HELD[agent.kind]),
    ];
    if (cannot.length > 0) throw new RulesNotHeldError(notHeldLine(agent.name, cannot));
    if (
      input.permissionMode !== undefined &&
      !this.#permissionModes().includes(input.permissionMode)
    )
      throw new Error(
        `${agent.name} does not offer the permission mode ${shownId(input.permissionMode)}`,
      );
    const host = this.#options.host ?? THIS_HOST;
    // The model the program is held to, for an agent that is held to one: null when none was
    // chosen, and the process only shows what can be chosen.
    const heldTo = agent.bind === undefined ? undefined : (input.model ?? null);
    if (heldTo === null && input.resumeSessionId !== undefined)
      throw new Error(`${agent.name} cannot open a conversation with no model chosen`);
    // An agent held to the mode by how it starts: its arguments and variables for that mode.
    const held =
      input.permissionMode === undefined ? undefined : agent.modeLaunch?.[input.permissionMode];
    const env = { ...input.env, ...this.#binding(input, host), ...held?.env };
    const scripted = this.#options.start !== undefined;
    const program = scripted
      ? (this.#options.programPath ?? agent.program)
      : await findAcpProgram(agent, env, this.#options.programPath, host);
    if (program === undefined)
      throw new ProgramNotFoundError(
        `${agent.name} is not installed: there is no \`${agent.program}\` on the PATH`,
      );
    const started = held === undefined ? agent : { ...agent, args: [...agent.args, ...held.args] };
    const launch = launchWith(started, program, { ...input, env }, host);
    return this.#oneAtATime(() => this.#open(launch, input, host, heldTo)).catch(
      (error: unknown) => {
        if (error instanceof AcpRpcError && error.code === ACP_ERRORS.authRequired)
          throw new SignInNeededError(error.message);
        throw error;
      },
    );
  }

  /** The session's program started and its conversation opened, while no other is starting. */
  async #open(
    launch: LaunchWith,
    input: OpenSessionInput,
    host: LaunchHost,
    heldTo: string | null | undefined,
    agent: AcpAgent = this.#options.agent,
    signal?: AbortSignal,
    onStart?: () => void,
    known?: string,
  ): Promise<AcpSession> {
    const start = this.#options.start ?? spawnStdio;
    const askProgram = this.#options.askLocal ?? askLocal;
    /** The version the program reported once it ran, when that one takes another start. */
    let other: { readonly version: string; readonly ended: Promise<true> } | undefined;
    /** What the person's own settings forbid, once the program said it: each later start has it. */
    let theirs: readonly OpenCodeRule[] = [];
    /** The next start made ready, with what is its own. */
    const nextStart = async (): Promise<{ secret?: string; run: () => StartedProgram }> => {
      const plain = { run: () => ({ process: start(launch()) }) };
      if (agent.ownStart === undefined && agent.ownVersion === undefined) return plain;
      input.beforeActing?.();
      const version = known ?? (await this.#versionOf(launch, agent, signal));
      refuseNotOwn(version, agent);
      const takes = version === undefined ? "all" : takesOf(version, input, agent);
      // One with nothing of its own to take: its version was all that was read.
      if (agent.ownStart === undefined) return plain;
      const { password: secret, ...local } = await newLocalAccess();
      const access: LocalAccess = takes === "all" ? { ...local, password: secret } : local;
      const { freeLimit: limit, rulesInForce: rules } = agent;
      const asks = takes !== "none" && typeof heldTo === "string" && limit?.of(heldTo) === true;
      const run = (): StartedProgram => {
        // A program too old to ask is still given it for a bot that never asks.
        const has =
          takes === "all" || (takes === "local" && input.permissionMode === "full-access");
        const own = has ? agent.ownFile?.(input, host) : undefined;
        const file = own && putFile(own);
        let held: ProgramLaunch;
        let process: CodexProcess;
        const bound = theirs;
        try {
          held = takes === "none" ? launch() : launch({ access, file: file?.path });
          if (bound.length > 0)
            held = { ...held, env: { ...held.env, ...this.#binding(input, host, bound) } };
          process = start(held);
        } catch (error) {
          file?.drop();
          throw error;
        }
        process.transport.onExit(() => file?.drop());
        /** What it answers once it has loaded, while it is asked: the next turn waits for the same. */
        let loading: Promise<unknown> | undefined;
        /** It can be updated after its version was read: what it reports is held to the same. */
        const reports = (said: string) => {
          if (isFrom(said, "0.0.0") === undefined || takesOf(said, input, agent) === takes) return;
          other = { version: said, ended: exitOf(process) };
          throw new Error(`${agent.name} could not be started`);
        };
        return {
          process,
          ...(takes === "all" ? { secret } : {}),
          ...(version === undefined ? {} : { reports }),
          ...(asks && {
            freeLimit: async (id: string) =>
              limit!.read(await askProgram(access, limit!.path(input.cwd)), id, Date.now()),
          }),
          ...(agent.otherFolder !== undefined &&
            takes !== "none" && {
              otherFolder: async (id: string) => {
                const { path, read } = agent.otherFolder!;
                return read(await askProgram(access, path(input.cwd, id)), input.cwd);
              },
            }),
          ...(agent.gone !== undefined &&
            takes !== "none" && {
              gone: async (id: string) => {
                const { path, read } = agent.gone!;
                return read(await askProgram(access, path(input.cwd, id), undefined, false, 404));
              },
            }),
          ...(agent.openQuestion !== undefined &&
            takes === "all" && {
              openQuestion: async (id: string, callId: string) => {
                const { paths, read, refusal } = agent.openQuestion!;
                const asked = paths(input.cwd).map((path) => askProgram(access, path));
                const { says, refuse } = read(await Promise.all(asked), input.cwd, id, callId);
                if (refuse !== undefined) await askProgram(access, refuse, refusal);
                return says;
              },
            }),
          ...(agent.saysNo !== undefined &&
            takes === "all" && {
              refuse: async (id: string, callId: string) => {
                const { path, read, refusal } = agent.saysNo!;
                const open = await askProgram(access, path(input.cwd));
                const refuse = read(open, input.cwd, id, callId);
                if (refuse !== undefined) await askProgram(access, refuse, refusal);
              },
            }),
          ...(rules !== undefined &&
            input.permissionMode !== undefined &&
            agent.sessionModes?.[input.permissionMode] !== undefined && {
              rulesInForce: async (id, inTime) => {
                loading ??= askProgram(access, rules.loaded(input.cwd), undefined, true).finally(
                  () => (loading = undefined),
                );
                const last = loading;
                const asked = rules.paths(input.cwd, id).map((path) => askProgram(access, path));
                const answers = await Promise.all(asked);
                if (answers.includes(undefined)) return undefined;
                const loaded = await inTime(last);
                if (loaded === undefined) return { stillLoading: true };
                const said = rules.read([...answers, loaded.answer], held, bound);
                if (typeof said !== "object" || "toolTwice" in said) return said;
                if ("without" in said) return said.without;
                theirs = said.theirs;
                return "again";
              },
            }),
        };
      };
      return takes === "all" ? { secret, run } : { run };
    };
    const first = await nextStart();
    if (signal?.aborted) throw new Error(`${agent.name} was stopped`);
    input.beforeActing?.();
    let started: StartedProgram;
    try {
      started = first.run();
    } catch (error) {
      // A spawn error can quote the environment; it reaches the caller only with secrets hidden.
      const secrets = new Secrets([
        input.toolServer?.bearerToken,
        first.secret,
        ...(input.secrets ?? []),
      ]);
      const message = error instanceof Error ? error.message : String(error);
      // eslint-disable-next-line preserve-caught-error -- a cause would carry the text unhidden.
      throw new Error(`${agent.name} could not be started: ${secrets.text(message)}`);
    }
    // A retired process is replaced by the same program, started the same way, after the same
    // look for a setup of its own that could undo the binding.
    const restart = async () => {
      const next = await nextStart();
      return () => {
        input.beforeActing?.();
        this.#override(input, host);
        return next.run();
      };
    };
    const session = new AcpSession(agent, started, input, this.#options.clock, restart, heldTo);
    const stop = () => void session.close();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      onStart?.();
      await session.open(this.#options.version);
      return session;
    } catch (error) {
      // Started once more, as the version it reported takes it, once this one has ended.
      if (other === undefined || known !== undefined) throw error;
      const late = (this.#options.clock ?? SYSTEM_CLOCK).sleep(RETIRED_EXIT_MS).then(() => false);
      if (!(await Promise.race([other.ended, late]))) throw error;
      return this.#open(launch, input, host, heldTo, agent, signal, undefined, other.version);
    } finally {
      signal?.removeEventListener("abort", stop);
    }
  }

  /**
   * The version of the program that would start now, as one short run of it says: "" when that says
   * nothing, or doesn't say it the way the agent's program does (`ownVersion`), whose version alone
   * it is then; null when it didn't end in time; undefined for an agent that needs none read and a
   * scripted program, which has none. One that came is kept for the next look.
   */
  async #versionOf(
    launch: LaunchWith,
    { name, from, ownVersion }: AcpAgent,
    signal: AbortSignal | undefined,
    deadlineMs = VERSION_DEADLINE_MS,
  ): Promise<string | null | undefined> {
    const { start, startProgram = start === undefined ? spawnProgram : undefined } = this.#options;
    if ((from === undefined && ownVersion === undefined) || startProgram === undefined)
      return undefined;
    const limits = { deadlineMs, signal };
    return withDeadline(name, limits, async (within) => {
      const call = { ...launch(undefined, ["--version"]), stdin: "" };
      const file = await fileOf(call);
      const { code, stdout } = await runProgram(startProgram, call, name, within);
      const said = code === 0 ? stdout : "";
      const version = ownVersion === undefined ? said : (ownVersion(said) ?? "");
      this.#said = { version, file };
      return version;
    }).catch(() => null);
  }

  /**
   * One question in a session of its own: the program started as `ask` holds it, with no tool
   * server, no instructions and no question form, one prompt on the chosen model and effort, then
   * the conversation removed where the agent offers that and the program ended. A tool call or a
   * request the agent begins fails the question and ends the program at once: nothing it said is
   * an answer. Errors name only the agent and what went wrong.
   */
  async #askOnce(input: AskOnceInput): Promise<AskOnceAnswer> {
    const { agent } = this.#options;
    const ask = agent.ask!;
    const limits = { deadlineMs: input.deadlineMs ?? ASK_DEADLINE_MS, signal: input.signal };
    return withDeadline(agent.name, limits, async (signal) => {
      const host = this.#options.host ?? THIS_HOST;
      const binding = ask.bind?.(input.model);
      if (ask.bind !== undefined && binding === undefined)
        throw new Error(`${agent.name} cannot be held to the model ${shownId(input.model)}`);
      // The question's own agent: started as `ask` says, and offering no form to ask with.
      const { questionForm: _form, ...rest } = agent;
      const asked: AcpAgent = { ...rest, args: [...agent.args, ...ask.args] };
      const session: OpenSessionInput = {
        cwd: input.cwd,
        instructions: "",
        env: { ...input.env, ...ask.env, ...binding },
        ...(input.home === undefined ? {} : { home: input.home }),
        // Set before the prompt and confirmed, as a turn's is; none leaves the program's own.
        ...(input.effort === undefined ? {} : { effort: input.effort }),
      };
      const scripted = this.#options.start !== undefined;
      const program = scripted
        ? (this.#options.programPath ?? agent.program)
        : await findAcpProgram(asked, session.env, this.#options.programPath, host);
      if (program === undefined) throw new Error(`${agent.name} is not installed`);
      if (signal.aborted) throw new Error(`${agent.name} was stopped`);
      const launch = launchWith(asked, program, session, host);
      try {
        launch();
      } catch {
        // Its own error can name the environment.
        throw new Error(`${agent.name} could not be started`);
      }
      const held = binding === undefined ? undefined : input.model;
      let opened: AcpSession;
      try {
        opened = await this.#oneAtATime(() =>
          this.#open(launch, session, host, held, asked, signal, input.onProgramStart),
        );
      } catch (error) {
        if (error instanceof AcpRpcError && error.code === ACP_ERRORS.authRequired)
          return { failure: { kind: "not_signed_in" } };
        // eslint-disable-next-line preserve-caught-error -- a cause could carry what it printed.
        throw new Error(`${agent.name} could not open a conversation`);
      }
      let answered: AskOnceAnswer;
      try {
        answered = await answerOf(
          opened,
          agent.name,
          signal,
          {
            turnId: "question",
            text: askPrompt(input.prompt, input.schema),
            files: [],
            // A program held to the model by its environment runs on it; any other is set to it.
            ...(held === undefined ? { choice: { model: input.model, fast: false } } : {}),
          },
          input.onFirstOutput,
        );
      } catch (error) {
        // A tool call, a request, the deadline or a stop: the program ends at once, asked nothing more.
        await opened.close();
        throw error;
      }
      // Ended well: out of the person's list of conversations where the agent offers that, then
      // ended; the answer doesn't wait on either.
      void opened
        .remove()
        .catch(() => undefined)
        .finally(() => void opened.close());
      return answered;
    });
  }

  /** The program a session would start, with a sign-in's `args`; undefined when it isn't there. */
  async #signInLaunch(
    args: readonly string[],
    input: LookInput,
  ): Promise<ProgramLaunch | undefined> {
    const { agent, programPath, host = THIS_HOST } = this.#options;
    const program = await findAcpProgram(agent, input.env, programPath, host);
    return program === undefined ? undefined : acpLaunch({ ...agent, args }, program, input, host);
  }

  /**
   * Whether the program a session would start is there; whether it is signed in, from one short
   * run of it (`signInList`); and, when `readModels` says so, the models it lists (`modelList`),
   * with its own default as a session it opens with no model names it, and the levels of that
   * session's effort setting on that default (`withEfforts`). Nothing it gives is read but what
   * those say. Its version comes first (`#lookVersion`): on one not tried here, nothing else of it
   * runs. A program that is there and could not list its models, or a look stopped first, could
   * not be looked at; one whose sign-in can't be read says nothing of it.
   */
  async look(input: LookInput): Promise<AgentLook> {
    const { agent } = this.#options;
    const host = this.#options.host ?? THIS_HOST;
    const program = await findAcpProgram(agent, input.env, this.#options.programPath, host).catch(
      () => undefined,
    );
    if (program === undefined) return { found: false };
    if (input.signal.aborted) return COULD_NOT_LOOK;
    // A folder of its own is only ever given through the agent's own variable.
    if (input.home !== undefined && agent.homeVariable === undefined) return COULD_NOT_LOOK;
    const start = this.#options.startProgram ?? spawnProgram;
    const resultOf = (
      args: readonly string[],
      env: LookInput["env"],
      signal = input.signal,
      more = {},
    ) => {
      const launch = acpLaunch({ ...agent, args }, program, { ...input, env }, host);
      return runProgram(start, { ...launch, stdin: "", ...more }, agent.name, signal);
    };
    let leaves: Promise<boolean> | undefined;
    /**
     * Whether this look's runs leave what the program installs to a bot's start (`shortRun`): only
     * where it says that the person added no plugin. Asked once a run needs it.
     */
    const leavesInstall = () =>
      (leaves ??= (async () => {
        if (agent.shortRun === undefined) return false;
        const { args, none } = agent.shortRun.plugins;
        const { code, stdout } = await resultOf(args, shortRunEnv(agent, input.env, input.cwd));
        return code === 0 && none(stdout);
      })().catch(() => false));
    /** Of a run that would begin to install what the program needs, and end before it is done. */
    const short = async () =>
      (await leavesInstall()) ? shortRunEnv(agent, input.env, input.cwd) : input.env;
    /** One short run of the program with `args`: what it printed, or undefined when it failed. */
    const runOf = async (
      args: readonly string[],
      env?: LookInput["env"],
    ): Promise<string | undefined> => {
      const { code, stdout } = await resultOf(args, env ?? (await short()));
      return code === 0 ? stdout : undefined;
    };
    /** Whether it is signed in, as its own short run says (`signInList`); undefined for neither. */
    const signInSaid = async (): Promise<boolean | undefined> => {
      const list = agent.signInList;
      if (list === undefined) return undefined;
      if ("read" in list) {
        const said = await runOf(list.args, input.env);
        return said === undefined ? undefined : list.read(said);
      }
      // Only how it ended is read: nothing it prints is kept.
      const drop = () => {};
      const { code } = await resultOf(list.args, input.env, input.signal, {
        onStdout: drop,
        onStderr: drop,
      });
      return code === list.exits.signedIn
        ? true
        : code === list.exits.signedOut
          ? false
          : undefined;
    };
    /** Its own models with their prices, a long list: only whole, as one cut names too few. */
    const pricesOf = async (args: readonly string[], signal: AbortSignal) => {
      const kept = { keepChars: PRICES_KEEP_CHARS };
      const { code, stdout, stdoutCut } = await resultOf(args, await short(), signal, kept);
      return code === 0 && !stdoutCut ? stdout : undefined;
    };
    const run = async (): Promise<AgentLook> => {
      try {
        // Before anything else of it runs: on a version not tried here, nothing else does.
        const { version, asked, unheard } = await this.#lookVersion(program, input, host);
        const early = version === undefined ? unheard && UNHEARD : this.#cannot(version);
        if (early?.untried !== undefined) return { found: true, ...early };
        // One that may only have the name runs nothing more until it says its version as the
        // agent's program does, and one that runs here: no program of the agent's is there.
        if (agent.ownVersion !== undefined) {
          if (version === "") return { found: false };
          if (early?.needs === "version" || early?.needs === "runs")
            return { found: true, ...early };
        }
        const before = this.#said;
        /** What its version keeps from it: as a start in this look read it since, if one did. */
        const needed = () => (this.#said === before ? early : this.#cannot(this.#said!.version));
        let signedIn = agent.signInByLoad
          ? await this.#signedInByLoad(program, input, host)
          : await signInSaid();
        if (agent.sessionModels !== undefined)
          return await this.#lookInSession(program, input, host, signedIn, version);
        const listing = agent.modelList;
        /** Its models, listed once a look needs them. */
        let models: readonly AgentModel[] | undefined;
        const listModels = async () => {
          const listed = await runOf(listing!.args);
          return listed === undefined ? undefined : listing!.read(listed);
        };
        // No sign-in listed, and models it can run all the same: usable, not signed out.
        let free: { onlyFree?: true } = {};
        if (signedIn === false && listing !== undefined) {
          models = await listModels();
          if (models !== undefined && models.length > 0) {
            signedIn = undefined;
            if (models.every(({ id }) => listing.free?.of(id) === true)) free = { onlyFree: true };
          }
        }
        const known = signedIn === undefined ? {} : { signedIn };
        if (listing === undefined || input.readModels?.(known) === false)
          return { found: true, ...known, ...needed(), ...free };
        models ??= await listModels();
        if (models === undefined) return COULD_NOT_LOOK;
        const prices = listing.free;
        // The list stands without the prices: they never use up the look's own time.
        const limits = { deadlineMs: PRICES_DEADLINE_MS, signal: input.signal };
        const priced = models.some((model) => prices?.of(model.id))
          ? await withDeadline(agent.name, limits, (signal) =>
              pricesOf(prices!.args, signal),
            ).catch(() => undefined)
          : undefined;
        const isFree = priced === undefined ? undefined : prices!.read(priced);
        // A new install's first list is the one it came with, and the next run's the current one.
        if (isFree !== undefined && isFree.size > 0)
          models = models.filter((model) => !prices!.of(model.id) || isFree.has(model.id));
        // Its own model can come from the person's state folder.
        const env = (await leavesInstall()) ? shortRunEnv(agent, input.env) : input.env;
        const own = await this.#ownModel(program, { ...input, env }, host, runOf, asked).catch(
          (): OwnModel => ({}),
        );
        const listed = models.map((model) => {
          const said = isFree?.get(model.id);
          return {
            ...model,
            isDefault: model.id === own.id,
            ...(said === undefined ? {} : { free: said }),
          };
        });
        return {
          found: true,
          ...known,
          ...needed(),
          ...free,
          models: withEfforts(listed, own.id, own.effort),
        };
      } catch {
        return COULD_NOT_LOOK;
      }
    };
    // Its turn may come after the look is stopped: then it starts nothing.
    const stopped = new Promise<AgentLook>((resolve) =>
      input.signal.addEventListener("abort", () => resolve(COULD_NOT_LOOK), { once: true }),
    );
    const seen = await Promise.race([this.#oneAtATime(run), stopped]);
    return host.platform === "win32" && "needs" in seen ? { ...seen, program } : seen;
  }

  /**
   * The version a look goes by, before it runs anything else of the program: the one kept, when the
   * file is as it was and that version runs every bot; else what the program says now, `asked` too
   * when it can be read. One that can't run every bot is asked again each time, as an update can
   * leave the file that was found as it was. When no answer comes in time, what was kept of the
   * same file stands; with nothing kept, it is `unheard`.
   */
  async #lookVersion(
    program: string,
    { cwd, env, signal }: LookInput,
    host: LaunchHost,
  ): Promise<{ version?: string; asked?: string; unheard?: true }> {
    const { agent } = this.#options;
    if (agent.from === undefined && agent.ownVersion === undefined) return {};
    const launch = launchWith(agent, program, { cwd, env, instructions: "" }, host);
    const file = await fileOf(launch(undefined, ["--version"]));
    const said = this.#said;
    const kept = file === undefined || said?.file !== file ? undefined : said.version;
    if (kept !== undefined && Object.keys(this.#cannot(kept)).length === 0)
      return { version: kept };
    const asked = await this.#versionOf(launch, agent, signal, LOOK_VERSION_DEADLINE_MS);
    if (typeof asked === "string")
      return { version: asked, ...(majorOf(asked) !== undefined && { asked }) };
    if (kept !== undefined) return { version: kept };
    // A scripted program has none to say.
    return asked === undefined ? {} : { unheard: true };
  }

  /** What a program of `version` can't do here, as a look says it (`AgentLook`). */
  #cannot(version: string): VersionLook {
    const { agent } = this.#options;
    const untried = agent.majors && untriedMajor(version, agent.majors);
    if (untried !== undefined) return { untried };
    const needs = needsOf(version, agent);
    return needs === undefined ? {} : { needs, tooOld: version };
  }

  /**
   * The rest of a look at an agent whose models are a session's (`sessionModels`): signed in as
   * its own run said, else as a session it opens says, refused for want of a sign-in or not; then,
   * when `readModels` says so, the models that session lists, its current one marked as its own
   * and given the levels of its effort setting. A session that could not open, or listed nothing
   * usable, could not be looked at. `version`: the one this look goes by, read just now or kept of
   * the same file, not read again.
   */
  async #lookInSession(
    program: string,
    input: LookInput,
    host: LaunchHost,
    said: boolean | undefined,
    version: string | undefined,
  ): Promise<AgentLook> {
    let listed: readonly AgentModel[] | "signed-out" | undefined;
    if (said === false) return { found: true, signedIn: false };
    if (said === undefined) {
      listed = await this.#sessionModels(program, input, host, version);
      if (listed === undefined) return COULD_NOT_LOOK;
      if (listed === "signed-out") return { found: true, signedIn: false };
    }
    if (input.readModels?.({ signedIn: true }) === false) return { found: true, signedIn: true };
    listed ??= await this.#sessionModels(program, input, host, version);
    if (listed === undefined) return COULD_NOT_LOOK;
    if (listed === "signed-out") return { found: true, signedIn: false };
    return { found: true, signedIn: true, models: listed };
  }

  /**
   * Whether the program is signed in, as its answer to loading a conversation that can't exist
   * says (`signInByLoad`); undefined when it could not be started or said neither.
   */
  async #signedInByLoad(
    program: string,
    input: LookInput,
    host: LaunchHost,
  ): Promise<boolean | undefined> {
    if (input.signal.aborted) return undefined;
    const asked: OpenSessionInput = { cwd: input.cwd, instructions: "", env: { ...input.env } };
    const launch = acpLaunch(this.#options.agent, program, asked, host);
    let process: CodexProcess;
    try {
      process = (this.#options.start ?? spawnStdio)(launch);
    } catch {
      return undefined;
    }
    const session = new AcpSession(this.#options.agent, { process }, asked, this.#options.clock);
    return session.signedIn(this.#options.version);
  }

  /**
   * The models a session lists, read by the agent's `sessionModels`, its current one given the
   * levels of its effort setting (`withEfforts`): one opened with no model, given no instructions
   * or tools, sent no prompt, then deleted where the agent offers that and closed. `signed-out`
   * when the agent refused it for want of a sign-in, by the protocol's own code; undefined when it
   * could not open, or listed nothing usable.
   */
  async #sessionModels(
    program: string,
    input: LookInput,
    host: LaunchHost,
    version: string | undefined,
  ): Promise<readonly AgentModel[] | "signed-out" | undefined> {
    const { agent } = this.#options;
    const read = agent.sessionModels;
    if (read === undefined || input.signal.aborted) return undefined;
    const asked: OpenSessionInput = { cwd: input.cwd, instructions: "", env: { ...input.env } };
    let session: AcpSession;
    try {
      const launch = launchWith(agent, program, asked, host);
      session = await this.#open(launch, asked, host, null, agent, undefined, undefined, version);
    } catch (error) {
      const signedOut = error instanceof AcpRpcError && error.code === ACP_ERRORS.authRequired;
      return signedOut ? "signed-out" : undefined;
    }
    try {
      const { model, effort } = session.settings;
      const models = model === undefined ? undefined : read(model.values, model.current, effort);
      return models && withEfforts(models, model?.current, effort);
    } finally {
      // Out of the person's list of conversations, where the agent offers that.
      await session.remove().catch(() => undefined);
      await session.close();
    }
  }

  /**
   * The model the program runs on when none is chosen, as a session it opens with no model names
   * it, and that session's effort setting, which is of that model; each left out when the session
   * has none. That session is given no instructions or tools, sends no prompt and is closed at
   * once, then removed with the program's own command where it has one (`removeConversation`), so
   * the person's list of conversations doesn't keep it.
   */
  async #ownModel(
    program: string,
    input: LookInput,
    host: LaunchHost,
    runOf: (args: readonly string[]) => Promise<string | undefined>,
    version: string | undefined,
  ): Promise<OwnModel> {
    if (input.signal.aborted) return {};
    const { agent } = this.#options;
    const asked: OpenSessionInput = { cwd: input.cwd, instructions: "", env: { ...input.env } };
    const launch = launchWith(agent, program, asked, host);
    // The version this look just asked for isn't asked again.
    const opening = this.#open(launch, asked, host, null, agent, undefined, undefined, version);
    const session = await opening;
    const conversation = session.conversationId;
    try {
      const { model, effort } = session.settings;
      return {
        ...(model?.current === undefined ? {} : { id: model.current }),
        ...(effort && { effort }),
      };
    } finally {
      await session.close();
      const remove =
        conversation === undefined ? undefined : agent.removeConversation?.(conversation);
      if (remove !== undefined) await runOf(remove).catch(() => undefined);
    }
  }

  /**
   * Runs `work` once every start before it has settled. A program that keeps its conversations
   * in one database can find it locked while another copy of it starts, and end: a look's run and
   * each session's start take turns. A session's program runs on once it is open.
   */
  #oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#starting.then(work);
    this.#starting = turn.then(
      () => {},
      () => {},
    );
    return turn;
  }

  /** Refuses to start a held agent whose setup of its own could undo the binding: by its path alone. */
  #override(input: OpenSessionInput, host: LaunchHost): void {
    const { agent } = this.#options;
    const override = agent.bindingOverride?.(input.env, host);
    if (override !== undefined)
      throw new Error(
        `${agent.name} is not started: its setup at ${override} can send a call to another model than the one chosen`,
      );
  }

  /**
   * The environment that binds every model call of the program to the session's model, for an
   * agent that is bound. Without a model nothing is bound, and the session sends no prompt. A
   * model that cannot be bound, or a setup of the program's own that could undo the binding, and
   * the program is not started.
   */
  #binding(
    input: OpenSessionInput,
    host: LaunchHost,
    theirs?: readonly OpenCodeRule[],
  ): Readonly<Record<string, string>> {
    const { agent } = this.#options;
    if (agent.bind === undefined) return {};
    this.#override(input, host);
    if (input.model === undefined) return {};
    const binding = agent.bind(input.model, input.permissionMode, input.engineAsks?.tools, theirs);
    if (binding === undefined) {
      // The id as text shows it, and without a secret the caller gave.
      const secrets = new Secrets([input.toolServer?.bearerToken, ...(input.secrets ?? [])]);
      throw new Error(
        secrets.text(`${agent.name} cannot be held to the model ${shownId(input.model)}`),
      );
    }
    return binding;
  }
}

/** A turn's failure as a question's: its kind alone, never the words the program gave. */
function failureOf(failure: TurnFailure): AskOnceAnswer | undefined {
  switch (failure.kind) {
    case "process_ended":
      return { failure: { kind: "incomplete" } };
    case "usage_limit":
      return {
        failure: {
          kind: "usage_limit",
          ...(failure.resetsAt ? { resetsAt: failure.resetsAt } : {}),
        },
      };
    case "not_signed_in":
    case "auth_required":
      return { failure: { kind: "not_signed_in" } };
    case "model_refused":
      return { failure: { kind: failure.effort ? "effort_refused" : "model_refused" } };
    case "other":
      return failure.requestLimit ? { failure: { kind: "program_limit" } } : undefined;
    default:
      return undefined;
  }
}

/**
 * The answer to `turn` in `session`: the text the agent said, once the turn has finished. A tool
 * call (any work but thinking) or a request it begins fails it at once; so does any other end.
 */
function answerOf(
  session: AcpSession,
  name: string,
  signal: AbortSignal,
  turn: Parameters<AcpSession["startTurn"]>[0],
  first?: () => void,
): Promise<AskOnceAnswer> {
  let unsubscribe = (): void => {};
  let stop = (): void => {};
  return new Promise<AskOnceAnswer>((resolve, reject) => {
    let answer = "";
    let separate = false;
    let tooLong = false;
    const fail = (why: string) => reject(new Error(`${name} ${why}`));
    stop = () => fail("was stopped");
    signal.addEventListener("abort", stop, { once: true });
    unsubscribe = session.subscribe((event) => {
      if (event.type === "work_item") fail("began to use a tool, so its answer is not used");
      else if (event.type === "request") fail("asked for something, so its answer is not used");
      else if (event.type === "turn_ended" && event.turnId === turn.turnId) {
        if (event.outcome === "finished")
          resolve(tooLong ? { failure: { kind: "answer_too_long" } } : { answer });
        else if (event.outcome === "failed") {
          const failed = failureOf(event.failure);
          if (failed === undefined) fail("gave no answer");
          else resolve(failed);
        } else fail("was stopped");
      } else if (event.type === "session" && event.status === "closed") fail("ended");
    });
    if (signal.aborted) return stop();
    session
      .startTurn(turn, (kind, piece) => {
        if (signal.aborted || tooLong) return;
        first?.();
        first = undefined;
        if (kind === "thinking") {
          separate = answer !== "";
          return;
        }
        if (separate) answer += "\n\n";
        separate = false;
        if (answer.length + piece.length > 64 * 1024) tooLong = true;
        else answer += piece;
      })
      .catch(() => fail("could not be asked"));
  }).finally(() => {
    unsubscribe();
    signal.removeEventListener("abort", stop);
  });
}
