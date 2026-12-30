// The bridge closes a task at the first close. Count the screens holding it here, so Search
// and Memory can read a message and hand the loaded history to the chat that opens there.

import type { BridgeCommand, BridgeResultFor } from "@clawtrate/core";

type Apply = <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;

export type Holds = {
  apply: Apply;
  /**
   * Give one hold on `key` to the next screen that opens it: a preview becomes a read, and the task
   * stays open between the two. Returns how to take the hold back while no screen has taken it,
   * which lets go of it as a close would; once taken, or if there is none, it does nothing.
   */
  handOver(key: string): () => void;
};

export function countedHolds(apply: Apply): Holds {
  const holds = new Map<string, number>();
  const previews = new Set<string>();
  // A hold handed over and not taken yet, by its key: what taking it back checks.
  const handing = new Map<string, object>();
  // Opening and closing a task answer nothing.
  const nothing = <C extends BridgeCommand>() => undefined as BridgeResultFor<C>;
  const counted = async <C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> => {
    if (command.type === "openSession") {
      // The hold handed over becomes this one's.
      const count = holds.get(command.key) ?? 0;
      if (!handing.delete(command.key)) holds.set(command.key, count + 1);
      if (count > 0) {
        // A memory lookup leaves replies unread until someone opens the chat.
        if (!command.preview && previews.delete(command.key)) return apply(command);
        return nothing<C>();
      }
      if (command.preview) previews.add(command.key);
      try {
        return await apply(command);
      } catch (error) {
        // Not open after all: the next hold asks again.
        previews.delete(command.key);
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
      previews.delete(command.key);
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
