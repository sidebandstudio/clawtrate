// Codex, driven through its own long-running program, `codex app-server`.

import type {
  AgentAdapter,
  AgentCapabilities,
  AgentSession,
  NameTaskInput,
  OpenSessionInput,
} from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { ProgramNotFoundError } from "../find.ts";
import { nameOf, runProgram, spawnProgram, withDeadline, type StartProgram } from "../name.ts";
import {
  codexLaunch,
  codexNameCall,
  codexToolServerList,
  CODEX_TOOL_SERVER_LIST_MS,
  enabledToolServers,
  findCodex,
  refuseNul,
  type CodexLaunch,
} from "./launch.ts";
import { CODEX_PERMISSION_MODES, permissionPolicy } from "./permissions.ts";
import { Secrets } from "./scrub.ts";
import { CodexSession } from "./session.ts";
import { spawnCodex, type CodexProcess } from "./transport.ts";

export interface CodexAdapterOptions {
  /** This app's version, as Codex is told it. */
  readonly version: string;
  /** Codex's program, when not the `codex` on the person's PATH. */
  readonly codexPath?: string;
  /** Starts the program; tests give a recording's transport instead. */
  readonly start?: (launch: CodexLaunch) => CodexProcess;
  /** Times each request's deadline; tests give their own. */
  readonly clock?: Clock;
  /** Starts the program a task's name is asked of; tests give a stand-in. */
  readonly startProgram?: StartProgram;
}

const CAPABILITIES: AgentCapabilities = {
  canSteer: true,
  canResumeAfterRestart: true,
  permissionModes: CODEX_PERMISSION_MODES,
  hasSpeedOption: false,
};

export class CodexAdapter implements AgentAdapter {
  readonly kind = "codex";
  readonly #options: CodexAdapterOptions;

  constructor(options: CodexAdapterOptions) {
    this.#options = options;
  }

  capabilities(): AgentCapabilities {
    return CAPABILITIES;
  }

  /**
   * One process a session. Resolves once the conversation is started or resumed. Fails with
   * `ProgramNotFoundError` when there is no `codex` to start.
   */
  async openSession(input: OpenSessionInput): Promise<AgentSession> {
    permissionPolicy(input.permissionMode);
    const launch = codexLaunch(input, this.#options.codexPath);
    refuseNul(launch);
    // A recording's transport stands in for the program, which is then not looked for.
    if (this.#options.start === undefined && !(await findCodex(input.env, this.#options.codexPath)))
      throw new ProgramNotFoundError("Codex is not installed: there is no `codex` on the PATH");
    const start = this.#options.start ?? spawnCodex;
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
    const session = new CodexSession(process, input, this.#options.clock);
    await session.open(this.#options.version);
    return session;
  }

  /**
   * Its last message on stdout is the name. The person's tool servers are listed first, so the
   * call can turn each off; when they cannot be listed, it runs without that list.
   */
  async nameTask(input: NameTaskInput): Promise<string> {
    const program = "Codex";
    const start = this.#options.startProgram ?? spawnProgram;
    const { codexPath } = this.#options;
    return withDeadline(program, input, async (signal) => {
      const toolServers = await withDeadline(
        program,
        { deadlineMs: CODEX_TOOL_SERVER_LIST_MS, signal },
        async (listing) => {
          const call = codexToolServerList(input, codexPath);
          refuseNul(call);
          const listed = await runProgram(start, call, program, listing);
          return listed.code === 0 ? enabledToolServers(listed.stdout) : [];
        },
      ).catch(() => []);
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
}
