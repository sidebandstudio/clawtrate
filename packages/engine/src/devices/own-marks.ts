// What each connection is told, with a team, of what is unread and who reacted: its own person's
// marks and reactions in the fields every app reads, and everyone's reactions by name beside them.
import { emojiOf, giverOf, type KeptReaction, marksOf } from "../tasks/marks.ts";
import type { Payload, StateView, Task } from "../types.ts";
import type { MessageReactions, PersonShown } from "../wire/frames.ts";
import { shown, theOwner, type Viewer } from "./people.ts";
import { isTheirs } from "./writes.ts";

/**
 * A chat's marks as `viewer` has them, for each of many. The chat itself has the original owner's. A
 * device that is nobody's has nothing unread.
 */
export function marksFor(state: StateView, viewer: Viewer): <T extends Task>(task: T) => T {
  if (viewer.owner) return (task) => task;
  const theirs = viewer.person === null ? undefined : state.unreadOf(viewer.person);
  return (task) => {
    const { markedUnreadAt: _, ...rest } = task;
    const at = theirs?.get(task.id);
    const marks = { unread: at !== undefined, ...(at != null && { markedUnreadAt: at }) };
    return { ...rest, ...marks } as typeof task;
  };
}

/** Whether a `task.marked` event is of `viewer`'s marks: one from before the team is the owner's. */
export const isTheirMark = ({ speaker }: Payload, viewer: Viewer): boolean =>
  isTheirs(viewer, marksOf(true, speaker) ?? null);

/** A message's reactions as `viewer` is told them: their own, and everyone's by name. */
export function reactionsFor(
  state: StateView,
  kept: readonly KeptReaction[],
  viewer: Viewer,
): { reactions: string[]; reactedBy: MessageReactions[] } {
  const by = new Map<string, PersonShown[]>();
  for (const each of kept) {
    const person = giverOf(each);
    const name = person === null ? theOwner(state, viewer) : shown(state, person, viewer);
    by.set(emojiOf(each), [...(by.get(emojiOf(each)) ?? []), name ?? {}]);
  }
  return {
    reactions: kept.filter((each) => isTheirs(viewer, giverOf(each))).map(emojiOf),
    reactedBy: [...by].map(([emoji, people]) => ({ emoji, by: people })),
  };
}
