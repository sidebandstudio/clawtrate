// Codex, driven through its own long-running program, `codex app-server`.

import type {
  AgentAdapter,
  AgentCapabilities,
  AgentSession,
  NameTaskInput,
  OpenSessionInput,
} from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { runNameCall, spawnProgram, type StartProgram } from "../name.ts";
import { codexLaunch, codexNameCall, refuseNul, type CodexLaunch } from "./launch.ts";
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

  /** One process a session. Resolves once the conversation is started or resumed. */
  async openSession(input: OpenSessionInput): Promise<AgentSession> {
    permissionPolicy(input.permissionMode);
    const launch = codexLaunch(input, this.#options.codexPath);
    refuseNul(launch);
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

  /** Its last message on stdout is the name. */
  async nameTask(input: NameTaskInput): Promise<string> {
    const call = codexNameCall(input, this.#options.codexPath);
    refuseNul(call);
    return runNameCall(this.#options.startProgram ?? spawnProgram, call, {
      program: "Codex",
      deadlineMs: input.deadlineMs,
      read: (stdout) => stdout,
    });
  }
}
