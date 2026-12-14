/** How the agent's program exited. */
export interface ProgramExit {
  readonly status: "success" | "error" | "cancelled";
  readonly error?: unknown;
}

/** The frames between an adapter and its agent's program: JSON values, one per message. */
export interface AgentTransport {
  send(frame: unknown): void;
  /** Returns the unsubscribe. */
  onFrame(listener: (frame: unknown) => void): () => void;
  onExit(listener: (exit: ProgramExit) => void): () => void;
}
