// What happened between both ends in one test, in order and with its time (#4187). Only a test that
// fails tells it: one that ran out of its time says nothing else of where it stood. Every word in it
// is a stand-in's.
import { onTestFailed, onTestFinished, vi } from "vitest";

interface Note {
  at: number;
  what: string;
}
/** How something stood when the test was over. */
export const last = (what: string): Note => ({ at: Infinity, what });

export function createJournal() {
  const began = performance.now();
  const notes: Note[] = [];
  const more: (() => Note[])[] = [];
  const note = (what: string, at = performance.now()): void => void notes.push({ at, what });

  // Every request between the ends, and of a person's to the service.
  const real = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    const what = `${init?.method ?? "GET"} ${pathname}`;
    note(what);
    try {
      const response = await real(input, init);
      note(`${what}: ${response.status}`);
      return response;
    } catch (error) {
      note(`${what}: ${String(error)}, ${String((error as Error).cause)}`);
      throw error;
    }
  });
  onTestFinished(() => void spy.mockRestore());
  onTestFailed(() => {
    const all = [...notes, ...more.flatMap((tell) => tell())];
    all.sort((a, b) => (a.at === b.at ? 0 : a.at - b.at));
    const lines = all.map(({ at, what }) =>
      at === Infinity ? `at the end: ${what}` : `${Math.round(at - began)} ms: ${what}`,
    );
    console.error(["What happened:", ...lines].join("\n"));
  });

  return {
    note,
    /** Something that keeps its own list, read once the test failed. */
    also: (tell: () => Note[]) => void more.push(tell),
    /** The same thing, with each of its steps noted as it begins and ends. */
    follow<T extends object>(it: T): T {
      return new Proxy(it, {
        get(target, name) {
          const value: unknown = Reflect.get(target, name);
          // Asked again and again while a test waits, so it is no step.
          if (typeof value !== "function" || name === "chats") return value;
          return (...given: unknown[]) => {
            const at = performance.now();
            const result: unknown = value.apply(target, given);
            if (!(result instanceof Promise)) return result;
            const words = given.filter((one) => typeof one === "string").join(", ");
            const step = `${String(name)}(${words})`;
            note(step, at);
            result.then(
              () => note(`${step} is done`),
              () => note(`${step} failed`),
            );
            return result;
          };
        },
      });
    },
  };
}
