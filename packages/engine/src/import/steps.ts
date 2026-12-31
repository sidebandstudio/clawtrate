// The ids of a chat's steps. Some programs give one id to several steps of one answer, and the
// record keeps one step an id in a turn, so each gets an id of its own here.
import type { ChatEntry } from "./record.ts";

type Step = Extract<ChatEntry, { type: "call" | "result" }>;

/** What was read of one id since the person's last message. */
interface Shared {
  /** The message that last started steps under it, and those of them with no result yet, in order. */
  message: number;
  waiting: string[];
  /** The last result that came with no call. */
  alone?: string;
}

/**
 * Names the steps of one chat, given its messages' entries in order from its start. The first step
 * of an id keeps it, and each later one until the person writes again has a number after it, with
 * the id as `given`. The number goes by the steps before it alone, never by where the other
 * program keeps them, so every import finds the same names. A result goes to the first step
 * waiting for one, of the last message that started any under its id; one more to a step that has
 * its result, or a copy of one that came with no call, is left out.
 */
export function stepNamer(): (entries: ChatEntry[]) => ChatEntry[] {
  const seen = new Map<string, Shared>();
  const names = new Set<string>();
  let message = 0;
  const named = <T extends Step>(entry: T): T => {
    let name = entry.id;
    for (let count = 2; names.has(name); count++) name = `${entry.id}~${count}`;
    names.add(name);
    return name === entry.id ? entry : { ...entry, id: name, given: entry.id };
  };
  return (entries) => {
    message += 1;
    return entries.flatMap((entry): ChatEntry[] => {
      if (entry.type === "message") {
        if (entry.role === "person") {
          seen.clear();
          names.clear();
        }
        return [entry];
      }
      const shared = seen.get(entry.id);
      if (entry.type === "call") {
        const step = named(entry);
        // One an earlier message started, with no result by now, never gets one.
        if (shared?.message === message) shared.waiting.push(step.id);
        else seen.set(entry.id, { message, waiting: [step.id] });
        return [step];
      }
      const { id, title, text, failed } = entry;
      const name = shared?.waiting.shift();
      if (name !== undefined) return [name === id ? entry : { ...entry, id: name, given: id }];
      const alone = JSON.stringify([title, text, failed]);
      if (shared !== undefined && (shared.alone === undefined || shared.alone === alone)) return [];
      seen.set(id, { message, waiting: [], alone });
      return [named(entry)];
    });
  };
}
