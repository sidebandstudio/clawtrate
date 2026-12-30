// Holds on a task, counted. The app is one viewer of core's bridge session, which keeps a task open
// once however many times it is asked and closes it at the first close. Two screens can now hold
// one task: a chat, and Search reading the task's history to open a message in it
// (screens/Search.tsx). So the app counts its own holds and sends `openSession` for the first and
// when a preview becomes a chat, and `closeSession` for the last. Search hands its hold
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
  const holds = new Map<string, { count: number; preview: boolean }>();
  // A hold handed over and not taken yet, by its key: what taking it back checks.
  const handing = new Map<string, object>();
  // Opening and closing a task answer nothing.
  const nothing = <C extends BridgeCommand>() => undefined as BridgeResultFor<C>;
  const counted = async <C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> => {
    if (command.type === "openSession") {
      // The hold handed over becomes this one's.
      if (!command.preview && handing.delete(command.key)) return nothing<C>();
      const held = holds.get(command.key);
      if (held) {
        held.count++;
        // The bridge must know when replies in a preview start being read.
        if (!held.preview || command.preview) return nothing<C>();
        held.preview = false;
      } else {
        holds.set(command.key, { count: 1, preview: command.preview === true });
      }
      try {
        return await apply(command);
      } catch (error) {
        if (held) {
          held.count--;
          held.preview = true;
        } else holds.delete(command.key);
        throw error;
      }
    }
    if (command.type === "closeSession") {
      const held = holds.get(command.key);
      if (held && held.count > 1) {
        held.count--;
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
      const held = holds.get(key);
      if (!held || handing.has(key)) return () => {};
      // Another screen holds it already: this hold goes now.
      if (held.count > 1) {
        held.count--;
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
