// Opening Bring your bots over from elsewhere: a machine's page in Settings. The shell takes it.

let handler: (() => void) | null = null;

/** How the shell takes a request to open the sheet; returns the way to forget it. */
export function setBringOverHandler(take: () => void): () => void {
  handler = take;
  return () => {
    if (handler === take) handler = null;
  };
}

/** Opens the sheet at its sources; false when no shell takes it. */
export function requestBringOver(): boolean {
  if (!handler) return false;
  handler();
  return true;
}
