// pi, driven through its own program in its RPC mode (`pi --mode rpc`). The engine knows it and
// doesn't offer it yet: only a check or a development build that offers every known kind runs it.
//
// - A session is one process of pi in the bot's folder, on the conversation of an id the adapter
//   gives it (`--session-id`): a new one's, or the one to go on with.
// - pi asks nothing before it acts, and a bot on it can't be held to a permission mode: it runs as
//   its own settings say (`ownPermissions`).
// - The bot's instructions are added to pi's own, and the engine's tools come through an extension
//   of the adapter's own, for that start alone (`start.ts`). The folder's own pi settings,
//   extensions, tool servers, skills and prompts are off (`--no-approve`), and so are the
//   `AGENTS.md` and `CLAUDE.md` files pi would read itself (`--no-context-files`).
// - pi signs in to each provider of models on its own: the person does that in a terminal, with
//   `pi auth login <provider>`. pi with no provider signed in can run no model, and won't start.

import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import {
  COULD_NOT_LOOK,
  type AgentAdapter,
  type AgentCapabilities,
  type AgentLook,
  type AgentModel,
  type AgentSession,
  type LookInput,
  type OpenSessionInput,
  type ProgramLaunch,
} from "../adapter.ts";
import { isRecord, text } from "../acp/protocol.ts";
import { shownId } from "../acp/session.ts";
import type { Clock } from "../clock.ts";
import { THIS_HOST, type LaunchHost } from "../codex/launch.ts";
import { SYSTEM_CLOCK } from "../codex/rpc.ts";
import { Secrets } from "../codex/scrub.ts";
import { spawnCodex as spawnStdio, type CodexProcess } from "../codex/transport.ts";
import {
  CantAnswerOnlyError,
  CantAskEveryTimeError,
  ProgramNeedsError,
  programNeedsLine,
  ProgramNotFoundError,
  SignInNeededError,
  THESE_FILES,
  type WindowsFiles,
} from "../find.ts";
import { runProgram, spawnProgram, withDeadline, type StartProgram } from "../name.ts";
import {
  ASKS_HELD,
  notAsked,
  notHeldLine,
  RULES_ENFORCED,
  RulesNotHeldError,
  unenforced,
} from "../rules.ts";
import { refuseUntried, untriedMajor } from "../tried.ts";
import {
  findPi,
  isPiSessionId,
  listsNoModels,
  PI_LIST_ARGS,
  PI_LOOK_ARGS,
  PI_MAJORS,
  PI_NAME,
  PI_PROGRAM,
  PI_THINKING_LEVELS,
  piAuthCheckArgs,
  piCannot,
  piLaunch,
  piSessionArgs,
  signedOutBy,
  type PiProgram,
} from "./launch.ts";
import { PiCommandError, PiEndedError, PiRpc } from "./rpc.ts";
import { OPEN_DEADLINE_MS, PiSession } from "./session.ts";
import { startFiles, toolServerEnv, type StartFiles } from "./start.ts";

/** The adapter's kind. */
export const PI_KIND = "pi";

/** How long a start waits to hear pi's version. */
export const PI_VERSION_DEADLINE_MS = 30_000;
/** How long a look that has to ask for pi's version itself waits to hear it. */
export const PI_LOOK_VERSION_DEADLINE_MS = 5_000;
/** How long pi's own list of its models, or its check of a sign-in, has to answer. */
export const PI_CHECK_DEADLINE_MS = 30_000;
/**
 * The most models a look keeps from pi's list, as many as the engine keeps (`MODELS_MAX` in its
 * `wire/frames.ts`); a list past it is cut there, with the model pi starts on kept first.
 */
export const PI_MODELS_MAX = 50;

export interface PiAdapterOptions {
  /** pi's program, when not the one on the person's PATH. */
  readonly programPath?: string;
  /** Starts a session's program; tests give a scripted one instead. */
  readonly start?: (launch: ProgramLaunch) => CodexProcess;
  /**
   * Runs pi once for a short answer: its version, its list of models, its check of a sign-in.
   * Tests give a stand-in. Not given with `start`: a scripted program says no version.
   */
  readonly startProgram?: StartProgram;
  /** Times each command's deadline and a stopped turn's wait; tests give their own. */
  readonly clock?: Clock;
  /** The system pi runs on; tests give their own. */
  readonly host?: LaunchHost;
  /** What a look for pi on Windows reads of the files; tests give made-up ones. */
  readonly files?: WindowsFiles;
  /** Makes a new conversation's id; tests give their own. */
  readonly newId?: () => string;
}

/** A version pi said, and of which file; none when that could not be read. */
interface SaidVersion {
  readonly version: string;
  readonly file: string | undefined;
}

/** The files `program` starts, as they are now, told apart from what an update puts there. */
async function fileOf(program: PiProgram): Promise<string | undefined> {
  try {
    const paths = [program.path, ...(program.script === undefined ? [] : [program.script])];
    const seen = await Promise.all(
      paths.map(async (path) => {
        const real = await realpath(path);
        const { ino, size, mtimeMs, ctimeMs } = await stat(real);
        return [real, ino, size, mtimeMs, ctimeMs];
      }),
    );
    return JSON.stringify(seen);
  } catch {
    return undefined;
  }
}

/** pi's levels for a model, as efforts: none when it offers only to think not at all. */
const effortsOf = (levels: unknown): string[] => {
  const known = Array.isArray(levels)
    ? levels.filter((level): level is string => PI_THINKING_LEVELS.includes(String(level)))
    : [];
  return known.length === 1 && known[0] === "off" ? [] : [...new Set(known)];
};

export class PiAdapter implements AgentAdapter {
  readonly kind = PI_KIND;
  readonly #options: PiAdapterOptions;
  /** The last start of pi under way: a session opening, or a look's run. */
  #starting: Promise<void> = Promise.resolve();
  /** The last version pi said, before a start or in a look, and of which files. */
  #said: SaidVersion | undefined;

  constructor(options: PiAdapterOptions = {}) {
    this.#options = options;
  }

  /**
   * pi takes words into a running turn and goes on with a conversation after it restarts. It has
   * no permission mode a bot could be held to, and no faster mode.
   */
  capabilities(): AgentCapabilities {
    return {
      canSteer: true,
      canResumeAfterRestart: true,
      permissionModes: [],
      hasSpeedOption: false,
      ownPermissions: true,
    };
  }

  /**
   * One process a session. Resolves once pi has answered for its conversation. Fails with
   * `ProgramNotFoundError` when pi is not there to start, `ProgramNeedsError` or
   * `UntriedVersionError` for a version a bot doesn't run on, and `SignInNeededError` when it
   * ended before it started because no provider of models is signed in.
   */
  async openSession(given: OpenSessionInput): Promise<AgentSession> {
    // Taken once, before anything is awaited: a change to the caller's object later changes nothing.
    const input: OpenSessionInput = { ...given, env: { ...given.env } };
    if (input.permissionMode !== undefined)
      throw new Error(
        `${PI_NAME} does not offer the permission mode ${shownId(input.permissionMode)}`,
      );
    if (input.answersOnly === true)
      throw new CantAnswerOnlyError(
        `${PI_NAME} can't be held to answering from what it is given alone`,
      );
    if (input.asksEveryTime === true || input.ownFolderOnly === true)
      throw new CantAskEveryTimeError(`${PI_NAME} can't be held to asking before every change`);
    // Nothing here answers a call before it runs: never run with a rule the engine doesn't hold.
    const cannot = [
      ...(input.rules === undefined ? [] : unenforced(input.rules, RULES_ENFORCED[PI_KIND] ?? [])),
      ...notAsked(input.askFirst ?? [], ASKS_HELD[PI_KIND]),
    ];
    if (cannot.length > 0) throw new RulesNotHeldError(notHeldLine(PI_NAME, cannot));
    const host = this.#options.host ?? THIS_HOST;
    const program = await this.#find(input.env, host);
    if (program === undefined)
      throw new ProgramNotFoundError(
        `${PI_NAME} is not installed: there is no \`${PI_PROGRAM}\` on the PATH`,
      );
    return this.#oneAtATime(() => this.#open(program, input, host));
  }

  /** The pi a start would run. A scripted program is not looked for: it is what `start` starts. */
  async #find(
    env: Readonly<Record<string, string>>,
    host: LaunchHost,
  ): Promise<PiProgram | undefined> {
    const { programPath, start, files = THESE_FILES } = this.#options;
    if (start !== undefined) return { path: programPath ?? PI_PROGRAM };
    return findPi(env, programPath, host, files);
  }

  /**
   * What runs pi once for a short answer; none for a scripted program given no stand-in for it,
   * which is then never run.
   */
  #shortRuns(): StartProgram | undefined {
    const { start, startProgram } = this.#options;
    return startProgram ?? (start === undefined ? spawnProgram : undefined);
  }

  /** The session's program started on its conversation, while no other start of pi is under way. */
  async #open(program: PiProgram, input: OpenSessionInput, host: LaunchHost): Promise<PiSession> {
    const version = await this.#versionOf(program, input, host, input.signal);
    if (input.signal?.aborted) throw new Error(`${PI_NAME} was stopped`);
    if (version === null)
      throw new ProgramNeedsError(programNeedsLine(PI_NAME, "version"), "version");
    if (version !== undefined) {
      refuseUntried(PI_NAME, version, PI_MAJORS, false);
      const cannot = piCannot(version);
      if (cannot !== undefined) throw new ProgramNeedsError(cannot.line, cannot.needs);
    }
    const { resumeSessionId } = input;
    const asked =
      resumeSessionId === undefined ? "new" : isPiSessionId(resumeSessionId) ? "resume" : "gone";
    const sessionId = asked === "resume" ? resumeSessionId! : (this.#options.newId ?? randomUUID)();
    // From here to the start nothing is awaited.
    input.beforeActing?.();
    const secrets = new Secrets([input.toolServer?.bearerToken, ...(input.secrets ?? [])]);
    let files: StartFiles;
    try {
      files = startFiles(input.instructions, input.toolServer !== undefined);
    } catch {
      // eslint-disable-next-line preserve-caught-error -- a cause could carry a path of the person's.
      throw new Error(`${PI_NAME} could not be started: no folder of its own could be made for it`);
    }
    let process: CodexProcess;
    try {
      const args = piSessionArgs({
        sessionId,
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.effort === undefined ? {} : { effort: input.effort }),
        ...(files.instructions === undefined ? {} : { instructions: files.instructions }),
        ...(files.tools === undefined ? {} : { tools: files.tools }),
      });
      const env = { ...input.env, ...(input.toolServer && toolServerEnv(input.toolServer)) };
      const launch = piLaunch(program, args, { ...input, env }, host);
      process = (this.#options.start ?? spawnStdio)(launch);
    } catch (error) {
      files.drop();
      // A start's error can quote the environment; it reaches the caller only with secrets hidden.
      const message = error instanceof Error ? error.message : String(error);
      // eslint-disable-next-line preserve-caught-error -- a cause would carry the text unhidden.
      throw new Error(`${PI_NAME} could not be started: ${secrets.text(message)}`);
    }
    process.transport.onExit(() => files.drop());
    const session = new PiSession(
      {
        process,
        sessionId,
        asked,
        ...(files.tools === undefined ? {} : { tools: files.tools }),
        signedOut: (provider) => this.#signedOut(program, input, host, provider),
      },
      input,
      this.#options.clock,
    );
    const stop = () => void session.close();
    input.signal?.addEventListener("abort", stop, { once: true });
    try {
      await session.open();
      return session;
    } catch (error) {
      // pi that ended before it said anything can have no model to run, and its own list says so.
      if (!session.heard && !input.signal?.aborted) {
        const none = await this.#listsNone(program, input, host, input.signal);
        if (none === true)
          throw new SignInNeededError(
            `${PI_NAME} isn't signed in to any provider of models. Sign in with \`pi auth login <provider>\` in a terminal.`,
          );
      }
      throw error;
    } finally {
      input.signal?.removeEventListener("abort", stop);
    }
  }

  /**
   * The version of the pi that would start now, as `pi --version` says it: "" when that says
   * nothing, null when it didn't end in time, undefined for a scripted program, which has none.
   * One that came is kept for the next look. Throws when pi can't be started at all.
   */
  async #versionOf(
    program: PiProgram,
    input: Pick<OpenSessionInput, "cwd" | "env" | "home">,
    host: LaunchHost,
    signal: AbortSignal | undefined,
    deadlineMs = PI_VERSION_DEADLINE_MS,
  ): Promise<string | null | undefined> {
    const startProgram = this.#shortRuns();
    if (startProgram === undefined) return undefined;
    // Outside the deadline: a start that can't be made says why, not that no version came.
    const launch = piLaunch(program, ["--version"], input, host);
    return withDeadline(PI_NAME, { deadlineMs, signal }, async (within) => {
      const file = await fileOf(program);
      const { code, stdout } = await runProgram(
        startProgram,
        { ...launch, stdin: "" },
        PI_NAME,
        within,
      );
      const version = code === 0 ? stdout.trim() : "";
      this.#said = { version, file };
      return version;
    }).catch(() => null);
  }

  /** Whether pi's own list says it can run no model; undefined when it said nothing usable. */
  async #listsNone(
    program: PiProgram,
    input: Pick<OpenSessionInput, "cwd" | "env" | "home">,
    host: LaunchHost,
    signal?: AbortSignal,
  ): Promise<boolean | undefined> {
    const start = this.#shortRuns();
    if (start === undefined) return undefined;
    const limits = { deadlineMs: PI_CHECK_DEADLINE_MS, signal };
    return withDeadline(PI_NAME, limits, async (within) => {
      const launch = piLaunch(program, PI_LIST_ARGS, input, host);
      const { code, stdout } = await runProgram(start, { ...launch, stdin: "" }, PI_NAME, within);
      return code === 0 ? listsNoModels(stdout) : undefined;
    }).catch(() => undefined);
  }

  /**
   * Whether `provider` has no sign-in, by pi's own check, which renews none and prints none;
   * undefined when the check said nothing usable.
   */
  async #signedOut(
    program: PiProgram,
    input: Pick<OpenSessionInput, "cwd" | "env" | "home">,
    host: LaunchHost,
    provider: string,
  ): Promise<boolean | undefined> {
    const start = this.#shortRuns();
    if (start === undefined) return undefined;
    return withDeadline(PI_NAME, { deadlineMs: PI_CHECK_DEADLINE_MS }, async (within) => {
      const launch = piLaunch(program, piAuthCheckArgs(provider), input, host);
      const { stdout } = await runProgram(start, { ...launch, stdin: "" }, PI_NAME, within);
      return signedOutBy(stdout);
    }).catch(() => undefined);
  }

  /**
   * Whether pi is here, which version it is, whether it is signed in and, when `readModels` says
   * so, the models it can run, each with the thinking levels it offers. Its version comes first: on
   * one a bot doesn't run on, nothing else of it runs. The rest comes from one run of pi over RPC
   * that saves nothing: no model it can run is no sign-in. A pi that ended before it said anything
   * is signed out only where its own list says it has no model. Nothing else it printed is read.
   */
  async look(input: LookInput): Promise<AgentLook> {
    const host = this.#options.host ?? THIS_HOST;
    const program = await this.#find(input.env, host).catch(() => undefined);
    if (program === undefined) return { found: false };
    if (input.signal.aborted) return COULD_NOT_LOOK;
    const run = async (): Promise<AgentLook> => {
      // Its turn came after the look was stopped: it starts nothing.
      if (input.signal.aborted) return COULD_NOT_LOOK;
      try {
        const { version, unheard } = await this.#lookVersion(program, input, host);
        if (version === undefined && unheard) return { found: true, needs: "version" };
        if (version !== undefined) {
          const untried = untriedMajor(version, PI_MAJORS);
          if (untried !== undefined) return { found: true, untried };
          const cannot = piCannot(version);
          if (cannot?.needs === "version") return { found: true, needs: "version" };
          if (cannot !== undefined) return { found: true, needs: cannot.needs, tooOld: version };
        }
        return await this.#lookInRpc(program, input, host, version);
      } catch {
        return COULD_NOT_LOOK;
      }
    };
    let stop = () => {};
    const stopped = new Promise<AgentLook>((resolve) => {
      stop = () => resolve(COULD_NOT_LOOK);
      input.signal.addEventListener("abort", stop, { once: true });
    });
    try {
      return await Promise.race([this.#oneAtATime(run), stopped]);
    } finally {
      input.signal.removeEventListener("abort", stop);
    }
  }

  /**
   * The version a look goes by, before it runs anything else of pi: the one kept, when the files are
   * as they were and that version runs every bot; else what pi says now. When no answer comes in
   * time, what was kept of the same files stands; with nothing kept, it is `unheard`.
   */
  async #lookVersion(
    program: PiProgram,
    input: LookInput,
    host: LaunchHost,
  ): Promise<{ version?: string; unheard?: true }> {
    const file = await fileOf(program);
    const said = this.#said;
    const kept = file === undefined || said?.file !== file ? undefined : said.version;
    const runs = (version: string) =>
      untriedMajor(version, PI_MAJORS) === undefined && piCannot(version) === undefined;
    if (kept !== undefined && runs(kept)) return { version: kept };
    const asked = await this.#versionOf(
      program,
      input,
      host,
      input.signal,
      PI_LOOK_VERSION_DEADLINE_MS,
    );
    if (typeof asked === "string") return { version: asked };
    if (kept !== undefined) return { version: kept };
    // A scripted program has none to say.
    return asked === undefined ? {} : { unheard: true };
  }

  /**
   * One run of pi over RPC that saves nothing and starts none of the person's tool servers: its
   * models, and for each that thinks, the levels it offers and the one it starts on, as pi says them
   * once it is set to it. A model or a level set over RPC is the run's alone: pi saves it to the
   * person's settings only when asked to keep it, which RPC never asks, and with `--no-session`
   * there is no conversation to write it to. A model pi lists but won't be set to now is kept, with
   * no level to choose. Ended once it has answered.
   */
  async #lookInRpc(
    program: PiProgram,
    input: LookInput,
    host: LaunchHost,
    version: string | undefined,
  ): Promise<AgentLook> {
    if (input.signal.aborted) return COULD_NOT_LOOK;
    let process: CodexProcess;
    try {
      process = (this.#options.start ?? spawnStdio)(piLaunch(program, PI_LOOK_ARGS, input, host));
    } catch {
      return COULD_NOT_LOOK;
    }
    const clock = this.#options.clock ?? SYSTEM_CLOCK;
    const rpc = new PiRpc(PI_NAME, process.transport, { event: () => {}, exit: () => {} }, clock);
    const stop = () => process.stop();
    input.signal.addEventListener("abort", stop, { once: true });
    try {
      const state = await rpc.request<unknown>("get_state", {}, OPEN_DEADLINE_MS);
      const listed = await rpc.request<unknown>("get_available_models");
      const models = isRecord(listed) && Array.isArray(listed.models) ? listed.models : undefined;
      if (models === undefined) return COULD_NOT_LOOK;
      if (models.length === 0) return { found: true, signedIn: false };
      const seen = { ...(version === undefined ? {} : { version }), signedIn: true };
      if (input.readModels?.(seen) === false) return { found: true, signedIn: true };
      const current = isRecord(state) && isRecord(state.model) ? state.model : undefined;
      const ownProvider = text(current?.provider);
      const ownId = text(current?.id);
      const own = ownProvider && ownId ? `${ownProvider}/${ownId}` : undefined;
      // Each model once, in pi's order but for the one it starts on, first: a list cut past it
      // would start a new bot on another model, maybe of another provider and its bill.
      const kept = new Map<
        string,
        { provider: string; id: string; model: Record<string, unknown> }
      >();
      for (const model of models) {
        if (!isRecord(model)) continue;
        const provider = text(model.provider);
        const id = text(model.id);
        if (!provider || !id || kept.has(`${provider}/${id}`)) continue;
        kept.set(`${provider}/${id}`, { provider, id, model });
      }
      const mine = own === undefined ? undefined : kept.get(own);
      const cut = [
        ...(mine === undefined ? [] : [mine]),
        ...[...kept.values()].filter((each) => each !== mine),
      ].slice(0, PI_MODELS_MAX);
      const read: AgentModel[] = [];
      // Only those kept are set, to ask the levels they think at.
      for (const { provider, id, model } of cut) {
        if (input.signal.aborted) return COULD_NOT_LOOK;
        const named = `${provider}/${id}`;
        let efforts: string[] = [];
        let defaultEffort: string | undefined;
        if (model.reasoning === true) {
          try {
            await rpc.request("set_model", { provider, modelId: id });
            const levels = await rpc.request<unknown>("get_available_thinking_levels");
            const now = await rpc.request<unknown>("get_state");
            efforts = effortsOf(isRecord(levels) ? levels.levels : undefined);
            const level = isRecord(now) ? text(now.thinkingLevel) : undefined;
            if (level !== undefined && efforts.includes(level)) defaultEffort = level;
          } catch (error) {
            // Refused: the model stays on the list, with no level to choose.
            if (!(error instanceof PiCommandError)) throw error;
          }
        }
        read.push({
          id: named,
          name: text(model.name)?.trim() || id,
          isDefault: named === own,
          efforts,
          ...(defaultEffort === undefined ? {} : { defaultEffort }),
          fast: false,
        });
      }
      return { found: true, signedIn: true, models: read };
    } catch (error) {
      // Ended before it said anything: with no model to run it won't start, and its list says so.
      if (error instanceof PiEndedError && !rpc.heard && !input.signal.aborted) {
        const none = await this.#listsNone(program, input, host, input.signal);
        if (none === true) return { found: true, signedIn: false };
      }
      return COULD_NOT_LOOK;
    } finally {
      input.signal.removeEventListener("abort", stop);
      rpc.detach();
      // Its input closes, and it ends by itself; one still there is ended.
      if (process.leave) process.leave();
      else process.stop();
    }
  }

  /**
   * Runs `work` once every start before it has settled: a session's start and a look's run take
   * turns, so two starts never take up a conversation at once. A session's program runs on once
   * it is open.
   */
  #oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#starting.then(work);
    this.#starting = turn.then(
      () => {},
      () => {},
    );
    return turn;
  }
}
