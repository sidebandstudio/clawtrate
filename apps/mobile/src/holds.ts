// The bridge closes a task at the first close. Count the screens holding it here, so Search
// and Memory can read a message and hand the loaded history to the chat that opens there.

import type { BridgeCommand, BridgeResultFor } from "@clawtrate/core";

type Apply = <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;

export type Holds = {
  apply: Apply;
  /**
   * Give one hold on `key` to the next screen that opens it without another read. The task
   * stays open between the two. Returns how to take the hold back while no screen has taken it,
   * which lets go of it as a close would; once taken, or if there is none, it does nothing.
   */
  handOver(key: string): () => void;
};

export function countedHolds(apply: Apply): Holds {
  const holds = new Map<string, { count: number; opened: Promise<unknown>; handing?: object }>();
  // Opening and closing a task answer nothing.
  const nothing = <C extends BridgeCommand>() => undefined as BridgeResultFor<C>;
  const counted = async <C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> => {
    if (command.type === "openSession") {
      const { key } = command;
      const hold = holds.get(key);
      if (hold) {
        if (hold.handing) delete hold.handing;
        else hold.count++;
        await hold.opened;
        return nothing<C>();
      }
      const opened = apply(command);
      holds.set(key, { count: 1, opened });
      try {
        return await opened;
      } catch (error) {
        if (holds.get(key)?.opened === opened) holds.delete(key);
        throw error;
      }
    }
    if (command.type === "closeSession") {
      const hold = holds.get(command.key);
      if (hold && --hold.count > 0) return nothing<C>();
      holds.delete(command.key);
    }
    return apply(command);
  };
  return {
    apply: counted,
    handOver(key) {
      const hold = holds.get(key);
      if (!hold || hold.handing) return () => {};
      // Another screen holds it already: this hold goes now.
      if (hold.count > 1) {
        hold.count--;
        return () => {};
      }
      const token = (hold.handing = {});
      return () => {
        if (holds.get(key)?.handing !== token) return;
        void counted({ type: "closeSession", key }).catch(() => {});
      };
    },
  };
}
