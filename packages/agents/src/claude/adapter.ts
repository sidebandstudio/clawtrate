// Claude Code, driven through Anthropic's Agent SDK on the person's own installed `claude`.

import { randomUUID } from "node:crypto";
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentLook,
  AgentModel,
  AgentSession,
  LookInput,
  NameTaskInput,
  OpenSessionInput,
  ProgramLaunch,
} from "../adapter.ts";
import { nameOf, runProgram, spawnProgram, withDeadline, type StartProgram } from "../name.ts";
import { readClaudeStatus } from "./status.ts";
import {
  CLAUDE_PERMISSION_MODES,
  CLAUDE_SIGN_IN,
  claudeEnv,
  claudeNameCall,
  claudeNameOf,
  findClaude,
  hasManagedToolServers,
  loadQuery,
  modelsQueryOptions,
  NO_SESSION_PERSISTENCE_REFUSED,
  type RunQuery,
} from "./launch.ts";
import { readClaudeModels } from "./models.ts";
import { ClaudeSession } from "./session.ts";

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
}

const CAPABILITIES: AgentCapabilities = {
  canSteer: true,
  canResumeAfterRestart: true,
  permissionModes: CLAUDE_PERMISSION_MODES,
  hasSpeedOption: true,
};

export class ClaudeAdapter implements AgentAdapter {
  readonly kind = "claude";
  readonly #options: ClaudeAdapterOptions;

  constructor(options: ClaudeAdapterOptions = {}) {
    this.#options = options;
  }

  capabilities(): AgentCapabilities {
    return CAPABILITIES;
  }

  /** Fails when there is no `claude` to start. */
  async openSession(input: OpenSessionInput): Promise<AgentSession> {
    const executable = await findClaude(input.env, this.#options.claudePath);
    const run = this.#options.run ?? (await loadQuery());
    const log = this.#options.log ?? ((line: string) => console.warn(line));
    const newUuid = this.#options.newUuid ?? randomUUID;
    return new ClaudeSession(input, { executable, run, log, newUuid });
  }

  /**
   * `claude --version` and `claude auth status --json` of the `claude` a session would start, then,
   * once signed in, its models, from a query opened only to ask for them.
   */
  async look(input: LookInput): Promise<AgentLook> {
    const executable = await findClaude(input.env, this.#options.claudePath).catch(() => undefined);
    if (executable === undefined) return { found: false };
    const start = this.#options.startProgram ?? spawnProgram;
    const env = claudeEnv(input.env, input.home);
    const status = await readClaudeStatus(executable, async (command, args) => {
      const call = { command, args, cwd: input.cwd, env, stdin: "" };
      const { code, stdout } = await runProgram(start, call, "Claude Code", input.signal);
      return { exitCode: code ?? -1, stdout };
    });
    const models =
      status.signedIn && !input.signal.aborted ? await this.#models(input, executable) : undefined;
    return {
      found: true,
      signedIn: status.signedIn,
      ...(status.plan === undefined ? {} : { plan: status.plan }),
      ...(models === undefined ? {} : { models }),
    };
  }

  /** The models a query of `executable` reports; none when it gives none. */
  async #models(input: LookInput, executable: string): Promise<AgentModel[] | undefined> {
    try {
      const run = this.#options.run ?? (await loadQuery());
      const managed = await hasManagedToolServers(this.#options.managedToolServersPath);
      const options = modelsQueryOptions(input, executable, managed);
      return await readClaudeModels(run, options, input.signal);
    } catch {
      return undefined;
    }
  }

  /** `claude auth login` of the `claude` a session would start. */
  async signInLaunch(input: LookInput): Promise<ProgramLaunch | undefined> {
    const executable = await findClaude(input.env, this.#options.claudePath).catch(() => undefined);
    if (executable === undefined) return undefined;
    const env = claudeEnv(input.env, input.home);
    return { command: executable, args: CLAUDE_SIGN_IN, cwd: input.cwd, env };
  }

  /** Asks the `claude` a session would start, found the same way. */
  async nameTask(input: NameTaskInput): Promise<string> {
    const program = "Claude Code";
    const start = this.#options.startProgram ?? spawnProgram;
    return withDeadline(program, input, async (signal) => {
      const executable = await findClaude(input.env, this.#options.claudePath);
      const managedToolServers = await hasManagedToolServers(this.#options.managedToolServersPath);
      const run = (saveless: boolean) =>
        runProgram(
          start,
          claudeNameCall(input, executable, { managedToolServers, saveless }),
          program,
          signal,
        );
      let result = await run(true);
      if (result.code !== 0 && result.stderr?.includes(NO_SESSION_PERSISTENCE_REFUSED) === true) {
        result = await run(false);
      }
      return nameOf(result, program, claudeNameOf, input.maxChars);
    });
  }
}
