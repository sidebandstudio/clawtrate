// "How to send" while it is open (#7273). What a message can do changes as a run ends or begins, or a
// question comes, and a person may be about to press. So each row stays in its place, as it was when
// the menu opened: one that still does the same goes on, and any other only closes the menu.
import type { MenuEntry } from "./Menu.tsx";

export type SendRow = {
  id: "send" | "new-task" | "hold" | "steer" | "queue";
  /** The question or the run it acts on: one with the same name about another is another row. */
  about?: string | null;
  entry: Extract<MenuEntry, { kind: "item" | "radio" }>;
};
/** What the rows are for (idle, a run, a question, another bot), and the rows. */
export type SendRows = { kind: string; rows: SendRow[] };

/** The rows to draw: `now`'s, or `opened`'s in their places. `over`: what one that is over does. */
export function rowsInPlace(opened: SendRows | null, now: SendRows, over: () => void): MenuEntry[] {
  if (opened === null) return now.rows.map(({ entry }) => entry);
  return opened.rows.map(({ id, about, entry }) => {
    // A new task is the same whatever goes on in this one.
    const still =
      opened.kind === now.kind || id === "new-task"
        ? now.rows.find(
            (row) => row.id === id && row.about === about && row.entry.label === entry.label,
          )
        : undefined;
    return still?.entry ?? { ...entry, over: true, onSelect: over };
  });
}
