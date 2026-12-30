// The linked tasks of a draft that keep it from going, and what the person does about them. The
// engine refuses a message whole for one task it can't link, so each such chip is marked and one
// line says to take it off. Nothing is ever chosen in its place: another task may have its name.
import { rowsReadOn, type RefusedLinkState, type Task } from "@clawtrate/core";
import { useClawtrateSelector } from "./bridge.tsx";

/**
 * The tasks of `keys` that can't go with the message: those the engine refused as archived or gone,
 * and those `tasksByBot` doesn't hold. That is null while the list is still arriving or the
 * connection is away: a task isn't known to be missing then, and a send says to try again.
 */
export function goneLinks(
  keys: readonly string[],
  refused: Readonly<Record<string, { state: RefusedLinkState | null }>>,
  tasksByBot: Readonly<Record<string, readonly Pick<Task, "key">[]>> | null,
): string[] {
  if (keys.length === 0) return [];
  const tasks = tasksByBot && Object.values(tasksByBot).flat();
  const listed = (key: string) => tasks === null || tasks.some((task) => task.key === key);
  return keys.filter((key) => refused[key]?.state || !listed(key));
}

/** `goneLinks`, by the engine's list as this connection read it. */
export function useGoneLinks(
  keys: readonly string[],
  refused: Readonly<Record<string, { state: RefusedLinkState | null }>>,
): string[] {
  const read = useClawtrateSelector((state) =>
    state.connection.engine === true && rowsReadOn(state) !== null ? state.tasksByBot : null,
  );
  return goneLinks(keys, refused, read);
}

/** What to do about them, by the titles their chips show; null with none. */
export function goneLinksNote(titles: readonly (string | undefined)[]): string | null {
  if (titles.length === 0) return null;
  if (titles.length > 1)
    return "Remove the unavailable links to send. To link other chats, type @.";
  const named = titles[0] ? ` “${titles[0]}”` : "";
  return `Remove the unavailable link${named} to send. To link another chat, type @.`;
}
