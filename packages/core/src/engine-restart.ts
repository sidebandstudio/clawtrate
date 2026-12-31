// How long the engine's restart on its own update may take, and what is said of a long one. The apps
// count by the same two waits, so what is said never differs from what is waited.

/**
 * How long a restarting engine has to welcome the app again; then it is said not to run. Past the
 * longest its update waits for a start that changes a long history (`UPDATE_WAITS.start`).
 */
export const RESTART_WAIT_MS = 25 * 60_000;
/** How long a restart goes on before it is said to take longer than usual. */
export const LONG_RESTART_MS = 5 * 60_000;

/** The wait in a sentence. */
const minutes = (wait: number) => `${Math.round(wait / 60_000)} minutes`;

/** Below the title of a restart that has gone on for `LONG_RESTART_MS`. */
export const longRestartLine = (wait = RESTART_WAIT_MS): string =>
  `This is taking longer than usual. With a long chat history it can take up to ${minutes(wait)}. Your chats are safe.`;

/** Once the wait is over: `who` is the engine, or Clawtrate on another computer. */
export const notBackLine = (who: string, wait = RESTART_WAIT_MS): string =>
  `${who} hasn't come back after ${minutes(wait)}.`;
