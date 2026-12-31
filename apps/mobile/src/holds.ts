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

type Kind = "reading" | "previews";
type Hold = Record<Kind, number> & {
  /** What the holds of each kind waited for. */
  opened: Partial<Record<Kind, Promise<unknown>>>;
  handing?: object;
};

export function countedHolds(apply: Apply): Holds {
  const holds = new Map<string, Hold>();
  // Opening and closing a task answer nothing.
  const nothing = <C extends BridgeCommand>() => undefined as BridgeResultFor<C>;
  const counted = async <C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> => {
    if (command.type === "openSession") {
      const { key } = command;
      const kind: Kind = command.preview ? "previews" : "reading";
      const hold: Hold = holds.get(key) ?? { reading: 0, previews: 0, opened: {} };
      holds.set(key, hold);
      const overPreview = kind === "reading" && hold.previews > 0;
      if (kind === "reading" && hold.handing) delete hold.handing;
      else hold[kind]++;
      // Nobody reads a task only a preview holds (#4268), so a chat over one is opened again.
      const opened = (hold.opened[kind] ??= hold.opened.reading ?? apply(command));
      try {
        await opened;
        return nothing<C>();
      } catch (error) {
        for (const each of ["reading", "previews"] as const)
          if (hold.opened[each] === opened) {
            hold[each] = 0;
            delete hold.opened[each];
          }
        if (holds.get(key) === hold && !hold.reading && !hold.previews) {
          holds.delete(key);
          // The preview under it had opened the task, and left meanwhile.
          if (overPreview) void apply({ type: "closeSession", key }).catch(() => {});
        }
        throw error;
      }
    }
    if (command.type === "closeSession") {
      const { key } = command;
      const kind: Kind = command.preview ? "previews" : "reading";
      const hold = holds.get(key);
      if (hold) {
        // Its open failed: what is held is another screen's.
        if (!hold[kind] || --hold[kind] > 0) return nothing<C>();
        delete hold.opened[kind];
        if (kind === "reading") delete hold.handing;
        if (hold.reading) return nothing<C>();
        if (hold.previews) {
          await apply({ type: "openSession", key, preview: true });
          return nothing<C>();
        }
        holds.delete(key);
      }
    }
    return apply(command);
  };
  return {
    apply: counted,
    handOver(key) {
      const hold = holds.get(key);
      if (!hold?.reading || hold.handing) return () => {};
      // Another screen holds it already: this hold goes now.
      if (hold.reading > 1) {
        hold.reading--;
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
