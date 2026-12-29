// What a screen shows where a read or command was refused because the engine doesn't answer it
// yet: one grey line, and no Try again. Any other error keeps the screen's own handling.

import { isNotAvailable, notAvailableWords } from "./not-available.ts";

export { ENGINE_NOT_AVAILABLE, isNotAvailable, notAvailableWords } from "./not-available.ts";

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
