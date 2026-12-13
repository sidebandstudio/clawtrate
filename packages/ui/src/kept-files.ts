// A draft's files while its composer is away (Settings, Routines, another task, a reconnect): kept
// in this window's memory only, and only for a draft keyed by a known engine's id. A gateway's
// draft, one keyed by an address alone and one with no scope let their files go as the composer
// leaves, as before. Never written anywhere.

const kept = new Map<string, readonly unknown[]>();

/** Whether a draft scope keeps its files while the composer is away: `engine:<id>` only. */
export const keepsFilesAway = (scope: string | null | undefined): boolean =>
  typeof scope === "string" && scope.startsWith("engine:") && scope.length > "engine:".length;

/** The files kept for the draft of `taskKey` in `scope`; none outside an engine's scope. */
export function keptFilesOf<T>(scope: string | null | undefined, taskKey: string): T[] {
  if (!keepsFilesAway(scope)) return [];
  return [...((kept.get(`${scope}|${taskKey}`) as readonly T[] | undefined) ?? [])];
}

/** Keeps `files` for the draft of `taskKey` in `scope`, or lets them go when none are left. */
export function keepFiles(
  scope: string | null | undefined,
  taskKey: string,
  files: readonly unknown[],
): void {
  const key = `${scope ?? ""}|${taskKey}`;
  if (keepsFilesAway(scope) && files.length > 0) kept.set(key, files);
  else kept.delete(key);
}
