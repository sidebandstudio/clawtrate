// One build choice for the desktop host. No environment or launch override.
export const CHAT_UPDATES = false;

/** Optional work must never interrupt the ordinary updater, even if its module can't load. */
export async function observeUpdates<T>(
  enabled: boolean,
  load: () => Promise<T>,
): Promise<T | undefined> {
  if (!enabled) return;
  try {
    return await load();
  } catch {
    return;
  }
}
