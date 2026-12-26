import type { BridgeCommand } from "@clawtrate/core";
import { OutcomeUnknownError } from "@clawtrate/engine-client";

/**
 * `send`, with its Creates answered as the engine answers them (`record.ts`), the first answer
 * lost: a try under an id it has made a bot for is answered with that bot, by `answer`; another
 * with a name it made a bot with is refused. Every other command goes to `answer`.
 */
export function engineCreates<T>(answer: (command: BridgeCommand) => Promise<T>) {
  const made = new Map<string | undefined, string>();
  return async (command: BridgeCommand): Promise<T> => {
    if (command.type !== "createBot") return answer(command);
    const { commandId, name } = command;
    if (commandId !== undefined && made.has(commandId)) return answer(command);
    if ([...made.values()].includes(name))
      throw new Error(`Another bot is already called ${name}.`);
    const lost = made.size === 0;
    made.set(commandId, name);
    if (lost) throw new OutcomeUnknownError();
    return answer(command);
  };
}

/** The Creates `send` was given, in order. */
export const creates = (send: { mock: { calls: [BridgeCommand][] } }) =>
  send.mock.calls.flatMap(([command]) => (command.type === "createBot" ? [command] : []));
