// An agent that speaks ACP, driven through its own program. Not in the engine's list of agents:
// it is reached only by constructing it.

import type {
  AgentAdapter,
  AgentCapabilities,
  AgentSession,
  OpenSessionInput,
} from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { Secrets } from "../codex/scrub.ts";
import { spawnCodex as spawnStdio, type CodexProcess } from "../codex/transport.ts";
import { ProgramNotFoundError } from "../find.ts";
import type { ProgramLaunch } from "../adapter.ts";
import { acpLaunch, findAcpProgram, type AcpAgent } from "./launch.ts";
import { AcpSession } from "./session.ts";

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
}

export class AcpAdapter implements AgentAdapter {
  readonly kind: string;
  readonly #options: AcpAdapterOptions;

  constructor(options: AcpAdapterOptions) {
    this.kind = options.agent.kind;
    this.#options = options;
  }

  /**
   * No permission mode: the agent's own settings say what it asks, and each ask is the person's
   * to answer. No steering and no faster mode: the protocol has neither.
   */
  capabilities(): AgentCapabilities {
    return {
      canSteer: false,
      canResumeAfterRestart: this.#options.agent.canResumeAfterRestart,
      permissionModes: [],
      hasSpeedOption: false,
    };
  }

  /**
   * One process a session. Resolves once the conversation is started, loaded or resumed. Fails
   * with `ProgramNotFoundError` when the program is not there to start.
   */
  async openSession(input: OpenSessionInput): Promise<AgentSession> {
    const { agent } = this.#options;
    if (input.permissionMode !== undefined)
      throw new Error(`${agent.name} does not offer the permission mode "${input.permissionMode}"`);
    const scripted = this.#options.start !== undefined;
    const program = scripted
      ? (this.#options.programPath ?? agent.program)
      : await findAcpProgram(agent, input.env, this.#options.programPath);
    if (program === undefined)
      throw new ProgramNotFoundError(
        `${agent.name} is not installed: there is no \`${agent.program}\` on the PATH`,
      );
    const launch = acpLaunch(agent, program, input);
    let process: CodexProcess;
    try {
      process = (this.#options.start ?? spawnStdio)(launch);
    } catch (error) {
      // A spawn error can quote the environment; it reaches the caller only with secrets hidden.
      const secrets = new Secrets([input.toolServer?.bearerToken, ...(input.secrets ?? [])]);
      const message = error instanceof Error ? error.message : String(error);
      // eslint-disable-next-line preserve-caught-error -- a cause would carry the text unhidden.
      throw new Error(`${agent.name} could not be started: ${secrets.text(message)}`);
    }
    const session = new AcpSession(agent, process, input, this.#options.clock);
    await session.open(this.#options.version);
    return session;
  }
}
