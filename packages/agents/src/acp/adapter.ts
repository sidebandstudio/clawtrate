// An agent that speaks ACP, driven through its own program. Not in the engine's list of agents:
// it is reached only by constructing it.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentAdapter,
  AgentCapabilities,
  AgentChoices,
  AgentSession,
  DiscoverInput,
  OpenSessionInput,
} from "../adapter.ts";
import type { Clock } from "../clock.ts";
import { Secrets } from "../codex/scrub.ts";
import { spawnCodex as spawnStdio, type CodexProcess } from "../codex/transport.ts";
import { ProgramNotFoundError } from "../find.ts";
import type { ProgramLaunch } from "../adapter.ts";
import { THIS_HOST, type LaunchHost } from "../codex/launch.ts";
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
  /** The system the program runs on; tests give their own. */
  readonly host?: LaunchHost;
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
   * What can be chosen, from a new and empty conversation: in a folder of its own that holds
   * nothing, with no model held to, so no tools, no instructions and no prompt. The program and
   * its folder are gone when it answers.
   */
  async discover(input: DiscoverInput): Promise<AgentChoices> {
    const folder = await mkdtemp(join(tmpdir(), "clawtrate-choices-"));
    try {
      const session = (await this.openSession({
        cwd: folder,
        instructions: "",
        env: input.env,
        ...(input.home === undefined ? {} : { home: input.home }),
      })) as AcpSession;
      try {
        return session.choices;
      } finally {
        await session.close();
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  /**
   * One process a session. Resolves once the conversation is started, loaded or resumed. Fails
   * with `ProgramNotFoundError` when the program is not there to start.
   */
  async openSession(given: OpenSessionInput): Promise<AgentSession> {
    const { agent } = this.#options;
    // Taken once, before anything is awaited: a change to the caller's object later changes nothing.
    const input: OpenSessionInput = { ...given, env: { ...given.env } };
    if (input.permissionMode !== undefined)
      throw new Error(`${agent.name} does not offer the permission mode "${input.permissionMode}"`);
    const host = this.#options.host ?? THIS_HOST;
    // The model the program is held to, for an agent that is held to one: null when none was
    // chosen, and the process only shows what can be chosen.
    const heldTo = agent.bind === undefined ? undefined : (input.model ?? null);
    if (heldTo === null && input.resumeSessionId !== undefined)
      throw new Error(`${agent.name} cannot open a conversation with no model chosen`);
    const env = { ...input.env, ...this.#binding(input, host) };
    const scripted = this.#options.start !== undefined;
    const program = scripted
      ? (this.#options.programPath ?? agent.program)
      : await findAcpProgram(agent, env, this.#options.programPath, host);
    if (program === undefined)
      throw new ProgramNotFoundError(
        `${agent.name} is not installed: there is no \`${agent.program}\` on the PATH`,
      );
    const launch = acpLaunch(agent, program, { ...input, env }, host);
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
    const start = this.#options.start ?? spawnStdio;
    // A retired process is replaced by the same program, started the same way, after the same
    // look for a setup of its own that could undo the binding.
    const restart = () => {
      this.#override(input, host);
      return start(launch);
    };
    const session = new AcpSession(agent, process, input, this.#options.clock, restart, heldTo);
    await session.open(this.#options.version);
    return session;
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
  #binding(input: OpenSessionInput, host: LaunchHost): Readonly<Record<string, string>> {
    const { agent } = this.#options;
    if (agent.bind === undefined) return {};
    this.#override(input, host);
    if (input.model === undefined) return {};
    const binding = agent.bind(input.model);
    if (binding === undefined)
      throw new Error(`${agent.name} cannot be held to the model "${input.model}"`);
    return binding;
  }
}
