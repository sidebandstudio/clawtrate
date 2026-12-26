// The engine's list of tasks, kept whole while it sends only what changed in it.
import type { ServerFrame, ShellTask } from "@clawtrate/engine/wire";

type ShellFrame = Extract<ServerFrame, { t: "shell" }>;

/** The list as the engine has it, and how many shells came since the whole one. */
export interface Listed {
  tasks: readonly ShellTask[];
  nth: number;
}

/**
 * The list after `frame`: its own when it is whole, else `held` with what changed. Undefined when
 * a shell was missed, or when they don't make the list the engine says it has: then a whole one
 * has to be asked for.
 */
export function listAfter(
  held: Listed | undefined,
  { tasks, changed }: Pick<ShellFrame, "tasks" | "changed">,
): Listed | undefined {
  if (changed === undefined) return { tasks, nth: 0 };
  const { nth, at, gone, of } = changed;
  if (held === undefined || nth !== held.nth + 1 || at.length !== tasks.length) return undefined;
  const out = new Set([...gone, ...tasks.map(({ id }) => id)]);
  const stay = held.tasks.filter(({ id }) => !out.has(id));
  if (stay.length + tasks.length !== of) return undefined;
  if (tasks.length === 0) return { tasks: stay, nth };
  const places = new Map(at.map((place, n) => [place, tasks[n]!]));
  const stays = stay.values();
  const all = Array.from({ length: of }, (_, place) => places.get(place) ?? stays.next().value);
  return all.every((task) => task !== undefined) ? { tasks: all, nth } : undefined;
}
