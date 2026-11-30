// Holds on a task, counted. The app is one viewer of core's bridge session, which keeps a task open
// once however many times it is asked and closes it at the first close. Two screens can now hold
// one task: a chat, and Search reading the task's history to open a message in it
// (screens/Search.tsx). So the app counts its own holds and sends `openSession` for the first and
// `closeSession` for the last; every other command goes through as it came. Search hands its hold
// to the chat it opens (`handOver`), so the task stays open, read once, from one to the other.

import type { BridgeCommand, BridgeResultFor } from "@clawtrate/core";

type Apply = <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;

export type Holds = {
  apply: Apply;
  /**
   * Give one hold on `key` to the next screen that opens it: that open sends nothing, and the task
   * stays open between the two. Returns how to take the hold back while no screen has taken it,
   * which lets go of it as a close would; once taken, or if there is none, it does nothing.
   */
  handOver(key: string): () => void;
};

export function countedHolds(apply: Apply): Holds {
  const holds = new Map<string, number>();
  // A hold handed over and not taken yet, by its key: what taking it back checks.
  const handing = new Map<string, object>();
  // Opening and closing a task answer nothing.
  const nothing = <C extends BridgeCommand>() => undefined as unknown as BridgeResultFor<C>;
  const counted = async <C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> => {
    if (command.type === "openSession") {
      // The hold handed over becomes this one's.
      if (handing.delete(command.key)) return nothing<C>();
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
      handing.delete(command.key);
    }
    return apply(command);
  };
  return {
    apply: counted,
    handOver(key) {
      const count = holds.get(key) ?? 0;
      if (count === 0 || handing.has(key)) return () => {};
      // Another screen holds it already: this hold goes now.
      if (count > 1) {
        holds.set(key, count - 1);
        return () => {};
      }
      const token = {};
      handing.set(key, token);
      return () => {
        if (handing.get(key) !== token) return;
        handing.delete(key);
        void counted({ type: "closeSession", key }).catch(() => {});
      };
    },
  };
}
