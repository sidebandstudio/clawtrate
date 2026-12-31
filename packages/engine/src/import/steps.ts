// The ids of a chat's steps. Some programs give one id to several steps of one answer, and the
// record keeps one step an id in a turn, so each gets an id of its own here.
import { hashText } from "../bots/files.ts";
import type { ChatEntry } from "./record.ts";

type Step = Extract<ChatEntry, { type: "call" | "result" }>;

/** The title of a step or a result whose tool the other program doesn't name. */
export const UNNAMED = "Tool";

/** An id this gives a step. One of the other program's own that looks so always gets a number too. */
const NUMBERED = / \(step \d+\)$/;

/** What was read of one id since the person's last message. */
interface Shared {
  steps: number;
  titles: Set<string>;
  /** The steps with no result yet, in order, each with the message that started it. */
  open: { id: string; title: string; message: number }[];
  /** The results read, as hashes. */
  results: Set<string>;
}

/**
 * Names the steps of one chat, given its messages' entries in order from its start. The first step
 * of an id keeps it, and each later one until the person writes again has a number after it, with
 * the id as `given`. The number goes by the steps before it alone, never by where the other
 * program keeps them, so every import finds the same names.
 *
 * A result goes to the open step under its id that has its tool's name, or to the only one open
 * when the name tells nothing; of several started together with one name, to the first. One that
 * could be of steps of different messages, or of none, is a step of its own. Only a copy of a
 * result already read, with no step open for it, is left out.
 */
export function stepNamer(): (entries: ChatEntry[]) => ChatEntry[] {
  const seen = new Map<string, Shared>();
  let message = 0;
  return (entries) => {
    message += 1;
    return entries.flatMap((entry): ChatEntry[] => {
      if (entry.type === "message") {
        if (entry.role === "person") seen.clear();
        return [entry];
      }
      const { id, title } = entry;
      const shared: Shared = seen.get(id) ?? {
        steps: 0,
        titles: new Set(),
        open: [],
        results: new Set(),
      };
      seen.set(id, shared);
      const named = <T extends Step>(step: T): T => {
        shared.steps += 1;
        shared.titles.add(title);
        if (shared.steps === 1 && !NUMBERED.test(id)) return step;
        return { ...step, id: `${id} (step ${shared.steps})`, given: id };
      };
      if (entry.type === "call") {
        const step = named(entry);
        shared.open.push({ id: step.id, title, message });
        return [step];
      }
      const result = hashText(JSON.stringify([title, entry.text, entry.failed]));
      const told = title !== UNNAMED && shared.titles.has(title);
      const may = told ? shared.open.filter((step) => step.title === title) : shared.open;
      const [first] = may;
      if (first === undefined && shared.results.has(result)) return [];
      shared.results.add(result);
      if (
        first === undefined ||
        may.some((step) => step.title !== first.title || step.message !== first.message)
      )
        return [named(entry)];
      shared.open = shared.open.filter((step) => step !== first);
      return [first.id === id ? entry : { ...entry, id: first.id, given: id }];
    });
  };
}
