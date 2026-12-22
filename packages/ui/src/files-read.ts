// What the line under an answer says of the files the person gave the bot that it read (#3867), and
// how it asks the engine how they stand now. The lines on screen ask together: one read for a bot,
// naming only the files those answers read, never the rest of what the bot was given.
import {
  fileReadState,
  MAX_FILES_READ_PER_RUN,
  type ClawtrateBridge,
  type ReferenceNow,
  type ReferenceRead,
} from "@clawtrate/core";

/** Files still there that a line names before "and N more". */
export const FILES_READ_SHOWN = 3;
/** Files gone or changed that one sentence names; past them it says how many more. */
const FILES_NAMED = 5;

const named = (names: readonly string[]) => {
  const words = names.slice(0, FILES_NAMED);
  if (names.length > FILES_NAMED) words.push(`${names.length - FILES_NAMED} more`);
  return words.length === 1 ? words[0]! : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
};
const they = (names: readonly string[]) => (names.length === 1 ? "It has" : "They have");

export const FILES_READ_WORDS = {
  read: "Read",
  open: (name: string) => `Open ${name}`,
  more: (count: number) => `and ${count} more`,
  removed: (names: readonly string[]) => `Read ${named(names)}. ${they(names)} since been removed.`,
  changed: (names: readonly string[]) => `Read ${named(names)}. ${they(names)} changed since.`,
};

/** How each file asked about stands, by its name: null for one the person has not given now. */
export type Known = ReadonlyMap<string, ReferenceNow | null>;

/**
 * What the line says of the files an answer read, each part in the order read. `there` are those to
 * name and open: the ones still there as they were read, then any the engine can't tell of.
 */
export function filesReadLine(files: readonly ReferenceRead[], known: Known) {
  const states = files.map((file) => ({
    name: file.name,
    state: fileReadState(file, known.get(file.name)),
  }));
  const names = (state: string) =>
    states.filter((each) => each.state === state).map((each) => each.name);
  return {
    there: [
      ...states.filter(({ state }) => state === "here"),
      ...states.filter(({ state }) => state === "unknown"),
    ],
    removed: names("removed"),
    changed: names("changed"),
  };
}

type Ask = { names: Set<string>; files: Promise<ReferenceNow[]> };
/** What is to be asked at the end of this turn of the page's work, by bot. */
const asking = new WeakMap<ClawtrateBridge, Map<string, Ask>>();

/** How `names` stand now. Asked for by several lines at once, they go in one read. */
export function checkFilesRead(
  bridge: ClawtrateBridge,
  botId: string,
  names: readonly string[],
): Promise<ReferenceNow[]> {
  let bots = asking.get(bridge);
  if (bots === undefined) asking.set(bridge, (bots = new Map()));
  let ask = bots.get(botId);
  if (ask === undefined || new Set([...ask.names, ...names]).size > MAX_FILES_READ_PER_RUN) {
    const mine = new Set<string>();
    const gathered = bots;
    const made: Ask = {
      names: mine,
      files: Promise.resolve().then(async () => {
        if (gathered.get(botId) === made) gathered.delete(botId);
        // One read names at most `MAX_FILES_READ_PER_RUN` files: more go in groups that size.
        const all = [...mine];
        const groups = [];
        for (let at = 0; at < all.length; at += MAX_FILES_READ_PER_RUN)
          groups.push(all.slice(at, at + MAX_FILES_READ_PER_RUN));
        const answers = await Promise.all(
          groups.map((names) => bridge.invoke({ type: "checkBotReferences", botId, names })),
        );
        return answers.flatMap((answer) => answer.files);
      }),
    };
    ask = made;
    bots.set(botId, ask);
  }
  for (const name of names) ask.names.add(name);
  return ask.files;
}

let changes = 0;
const listeners = new Set<() => void>();
/** The Knowledge page gave the bot something or took it back: the lines on screen ask again. */
export function noteFilesChanged(): void {
  changes += 1;
  for (const listener of listeners) listener();
}
export const filesChanged = (): number => changes;
export function onFilesChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
