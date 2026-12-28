// What a command did, for its row in the chat: worked out as an item is sent, from the call its program
// gave and the bot's folder, and kept nowhere. So one from before the engine said so has it too, as far
// as its record goes.
import { commandDoes } from "@clawtrate/core";
import type { StateView } from "../types.ts";
import type { WorkItem } from "../wire/frames.ts";

type View = Pick<StateView, "task" | "botFolder" | "itemInput" | "commandInputs">;
type Shown = Pick<WorkItem, "id" | "turnId" | "kind" | "title">;

const keyOf = ({ turnId, id }: Shown) => `${turnId}\0${id}`;

/** The bot's own words for its command, on one line. Codex gives none. */
const wordsIn = (description: unknown): string | undefined =>
  typeof description === "string"
    ? description.replace(/\s+/gu, " ").trim() || undefined
    : undefined;

function doesOf(command: string, input: unknown, folder: string | undefined) {
  const { description, cwd } = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const said = wordsIn(description);
  // Codex says where it starts. Claude Code doesn't, so a path that isn't whole may be anywhere.
  const start = typeof cwd === "string" && cwd.startsWith("/") ? cwd : undefined;
  return commandDoes(command, {
    ...(said && { said }),
    ...(folder && { folder }),
    ...(start && { start }),
  });
}

/** A task's `items`, each command with what it does (`WorkItem.does`). */
export function withCommands<T extends Shown>(
  state: View,
  taskId: string,
  items: readonly T[],
): T[] {
  const commands = items.filter(({ kind }) => kind === "command");
  if (commands.length === 0) return [...items];
  // A live event is of one, and a turn may have hundreds.
  const only = commands.length === 1 ? commands[0]! : undefined;
  const inputs = only
    ? new Map([[keyOf(only), state.itemInput(only.turnId, only.id)]])
    : state.commandInputs([...new Set(commands.map(({ turnId }) => turnId))]);
  const botId = state.task(taskId)?.botId;
  const folder = botId === undefined ? undefined : state.botFolder(botId);
  return items.map((item) => {
    if (item.kind !== "command") return item;
    const does = doesOf(item.title, inputs.get(keyOf(item)), folder);
    return does === null ? item : { ...item, does };
  });
}
