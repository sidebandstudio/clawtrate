// Why a command of the `clawtrate-engine` program refused, as the fixed word `--json` prints in
// `{ "refused": "<reason>" }`; the person reads the error's own sentence.

export type RefusalReason =
  /** An argument the command can't take. */
  | "usage"
  /** The command is not available on this system. */
  | "platform"
  /** Run as root. */
  | "root"
  /** No engine answers in the home. */
  | "no-engine"
  /** The engine is busy with other requests. */
  | "busy"
  /** `pair` has no address a device could reach the engine at. */
  | "no-address"
  /** `pair --tailscale`: Tailscale can't serve the engine. */
  | "tunnel"
  /** The tunnel took too long to answer; no code was made. */
  | "slow"
  /** The home's settings file can't be read or understood. */
  | "settings"
  /** A link, a folder or a file the engine did not write is at the service's unit's path. */
  | "unit-not-ours"
  /** An engine the service does not run holds the home. */
  | "engine-running"
  /** A path or a PATH a service's unit can't carry. */
  | "unit-value"
  /** A Mac with nobody logged in at its screen, so the service has no session to load into. */
  | "no-session"
  /** Anything else. */
  | "failed";

export class Refusal extends Error {
  readonly reason: RefusalReason;
  constructor(message: string, reason: RefusalReason, options?: ErrorOptions) {
    super(message, options);
    this.name = "Refusal";
    this.reason = reason;
  }
}

/** The reason for `error`: its own, `usage` for arguments Node's parser refused, else `failed`. */
export const refusalOf = (error: unknown): RefusalReason => {
  if (error instanceof Refusal) return error.reason;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("ERR_PARSE_ARGS_") ? "usage" : "failed";
};

/** What `--json` prints for a refusal: one line of JSON. */
export const refusalJson = (error: unknown): string =>
  `${JSON.stringify({ refused: refusalOf(error) })}\n`;
