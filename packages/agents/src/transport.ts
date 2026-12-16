/** How the agent's program exited. */
export interface ProgramExit {
  readonly status: "success" | "error" | "cancelled";
  readonly error?: unknown;
  /** It sent a line longer than the engine reads, and was ended for it. */
  readonly lineTooLong?: true;
}

/** Why `agent`'s program ended with an error, in words for the person. */
export const programEndedWords = (agent: string, exit: ProgramExit): string =>
  exit.lineTooLong
    ? `${agent} sent more than the engine will read in one line, and was stopped`
    : `${agent} stopped unexpectedly`;

/** The frames between an adapter and its agent's program: JSON values, one per message. */
export interface AgentTransport {
  send(frame: unknown): void;
  /** Returns the unsubscribe. */
  onFrame(listener: (frame: unknown) => void): () => void;
  onExit(listener: (exit: ProgramExit) => void): () => void;
}
