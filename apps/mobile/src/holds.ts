// Holds on a task, counted. The app is one viewer of core's bridge session, which keeps a task open
// once however many times it is asked and closes it at the first close. Two screens can now hold
// one task: a chat, and Search reading the task's history to open a message in it
// (screens/Search.tsx). So the app counts its own holds and sends `openSession` for the first and
// `closeSession` for the last; every other command goes through as it came.

import type { BridgeCommand, BridgeResultFor } from "@clawtrate/core";

type Apply = <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;

export function countedHolds(apply: Apply): Apply {
  const holds = new Map<string, number>();
  // Opening and closing a task answer nothing.
  const nothing = <C extends BridgeCommand>() => undefined as BridgeResultFor<C>;
  return async <C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> => {
    if (command.type === "openSession") {
      const count = holds.get(command.key) ?? 0;
      holds.set(command.key, count + 1);
      if (count > 0) return nothing<C>();
      try {
        return await apply(command);
      } catch (error) {
        // Not open after all: the next hold asks again.
        holds.delete(command.key);
        throw error;
      }
    }
    if (command.type === "closeSession") {
      const count = holds.get(command.key) ?? 0;
      if (count > 1) {
        holds.set(command.key, count - 1);
        return nothing<C>();
      }
      holds.delete(command.key);
    }
    return apply(command);
  };
}
