// What a screen shows where a read or command was refused because the engine doesn't answer it
// yet: one grey line, and no Try again. Any other error keeps the screen's own handling.

/** The engine client's fixed refusal sentence (its `NOT_AVAILABLE`, held equal by its tests). */
export const ENGINE_NOT_AVAILABLE = "This isn't available yet.";

/**
 * The engine client's refusal of a command it doesn't answer: by its class's name where the error
 * arrives whole, else by its fixed sentence inside the message, which is how it arrives over the
 * desktop's IPC (after Electron's "Error invoking remote method …:") and the web host's socket.
 */
export function isNotAvailable(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "NotAvailable" || error.message.includes(ENGINE_NOT_AVAILABLE))
  );
}

/** "<thing> isn't available yet.", or "aren't" for a plural thing: "Check-ins aren't…". */
export const notAvailableWords = (thing: string, plural = false) =>
  `${thing} ${plural ? "aren't" : "isn't"} available yet.`;

/**
 * The line for `error` when it is the engine's refusal, else null, so a screen keeps its own:
 * `notAvailable("The file list", error) ?? <its own error and Try again>`.
 */
export function notAvailable(thing: string, error: unknown) {
  if (!isNotAvailable(error)) return null;
  return (
    <p className="not-available" data-testid="not-available">
      {notAvailableWords(thing)}
    </p>
  );
}
