// The engine's list of tasks, kept whole while it sends only what changed in it.
import { MARK_CHARS, type ServerFrame, type ShellTask } from "@clawtrate/engine/wire";

type ShellFrame = Extract<ServerFrame, { t: "shell" }>;

/** The list as the engine has it, and how many shells came since the whole one. */
export interface Listed {
  tasks: readonly ShellTask[];
  nth: number;
  /** The engine has tasks it hasn't sent yet. */
  more?: boolean;
}

/** The engine's mark of each row it sent with one. */
const markOf = new WeakMap<ShellTask, string>();

/** What a follow says the client holds of the list; nothing when a row came without a mark. */
export function holdsOf(held: Listed | undefined): string {
  const marks = held?.tasks.map((task) => markOf.get(task)) ?? [];
  return marks.includes(undefined) ? "" : marks.join("");
}

/**
 * The list after `frame`: its own when it is whole, else `held` with what changed. Undefined when
 * a shell was missed, or when they don't make the list the engine says it has: then a whole one
 * has to be asked for.
 */
export function listAfter(
  held: Listed | undefined,
  { tasks, changed, marks, more }: Pick<ShellFrame, "tasks" | "changed" | "marks" | "more">,
): Listed | undefined {
  if (marks?.length === tasks.length * MARK_CHARS)
    for (const [n, task] of tasks.entries())
      markOf.set(task, marks.slice(n * MARK_CHARS, (n + 1) * MARK_CHARS));
  if (changed === undefined) return { tasks, nth: 0, ...(more && { more }) };
  const { nth, at, gone, lost, of } = changed;
  if (held === undefined || nth !== held.nth + 1 || at.length !== tasks.length) return undefined;
  const out = new Set([...gone, ...tasks.map(({ id }) => id)]);
  const left = new Set(lost);
  const stay = held.tasks.filter(({ id }, place) => !left.has(place) && !out.has(id));
  if (stay.length + tasks.length !== of) return undefined;
  const rest = (more ?? held.more) && { more: true };
  if (tasks.length === 0) return { tasks: stay, nth, ...rest };
  const places = new Map(at.map((place, n) => [place, tasks[n]!]));
  const stays = stay.values();
  const all = Array.from({ length: of }, (_, place) => places.get(place) ?? stays.next().value);
  return all.every((task) => task !== undefined) ? { tasks: all, nth, ...rest } : undefined;
}
