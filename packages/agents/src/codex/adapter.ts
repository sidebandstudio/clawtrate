// Codex, driven through its own long-running program, `codex app-server`.

import type {
  AgentAdapter,
  AgentCapabilities,
  AgentSession,
  OpenSessionInput,
} from "../adapter.ts";
import { codexLaunch, type CodexLaunch } from "./launch.ts";
import { CODEX_PERMISSION_MODES, permissionPolicy } from "./permissions.ts";
import { CodexSession } from "./session.ts";
import { spawnCodex, type CodexProcess } from "./transport.ts";

export interface CodexAdapterOptions {
  /** This app's version, as Codex is told it. */
  readonly version: string;
  /** Codex's program, when not the `codex` on the person's PATH. */
  readonly codexPath?: string;
  /** Starts the program; tests give a recording's transport instead. */
  readonly start?: (launch: CodexLaunch) => CodexProcess;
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
    const start = this.#options.start ?? spawnCodex;
    const session = new CodexSession(start(codexLaunch(input, this.#options.codexPath)), input);
    await session.open(this.#options.version);
    return session;
  }
}
