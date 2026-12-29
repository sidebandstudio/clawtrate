// The words of the receipt a bot's `replace_memory` leaves in its conversation (#3736): what the
// item was and is, where it applies, who sees it, and what Undo can still do. Plain functions with
// no React, read from the engine's answer (`MemoryChange`) and the bots the app lists.

import type { MemoryChange } from "@clawtrate/core";
import { daysAgo, shortDay } from "../format.ts";
import type { MemoryNames } from "./memory-groups.ts";

/** What the bot changed, by the scope the item is in. */
export function receiptTitle(change: Pick<MemoryChange, "scope">, bot: string): string {
  if (change.scope === "task") return `${bot} updated its notes for this conversation.`;
  if (change.scope === "bot") return `${bot} updated what it remembers.`;
  return `${bot} updated your profile.`;
}

/** "Pip", "Pip and June", "Pip, June and Otto", "Pip, June and 3 more". */
export function botList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}

/**
 * The receipt's one grey sentence: who gets the item and from when while the change stands, or
 * why Undo is no longer offered. `profileBots` are the bots that use the person's profile now.
 */
export function receiptLine(
  change: MemoryChange,
  bot: string,
  profileBots: readonly string[],
): string {
  const { state } = change;
  if (state === "gone") return "It's been removed since, so there's nothing to undo.";
  if (state === "changed") return `It's been changed since. It now says “${change.current}”.`;
  if (state === "undone") return "Undone. It's back to what it was.";
  if (change.scope === "personal" && !profileBots.includes(bot))
    return `${bot} no longer uses your profile, so its next run won't get this.`;
  // As the engine builds the next run: an item the size limit leaves out is not said to reach it.
  if (!change.reaches) return `Saved, but ${bot}'s next run leaves it out to fit the size limit.`;
  if (change.scope === "task")
    return `Only ${bot} gets this, in this conversation, from its next run.`;
  if (change.scope === "bot") return `Only ${bot} gets this, from its next run.`;
  return profileBots.length === 1
    ? `${bot} uses your profile, and gets this from its next run.`
    : `${botList(profileBots)} use your profile, and get this from their next runs.`;
}

/**
 * Under a change that kept the item's words, while it stands as the bot left it: what changed
 * instead, never a link's address. Null otherwise: undone, changed since or gone, the receipt's
 * own line says where it stands.
 */
export function differsLine(change: Pick<MemoryChange, "state" | "differs">): string | null {
  if (change.state !== "done") return null;
  if (change.differs === "link") return "Only its link changed.";
  if (change.differs === "formatting") return "Only its formatting changed.";
  if (change.differs === "both") return "Only its link and formatting changed.";
  return null;
}

/**
 * Who saved what the item was, and when, said under it: "A person saved this today.", "Pip saved this
 * yesterday.", "Pip saved this on Dec 18.". Null for an item from earlier, or a bot no longer
 * listed (`botName` gives null).
 */
export function savedLine(
  was: MemoryChange["was"],
  botName: (botId: string) => string | null,
  now = Date.now(),
  person?: MemoryNames["person"],
): string | null {
  const { source, updatedAt } = was;
  const who =
    source.by === "person"
      ? (person?.(source) ?? "You")
      : source.by === "bot"
        ? botName(source.botId)
        : null;
  if (who === null) return null;
  const days = daysAgo(updatedAt, now);
  const when = days <= 0 ? "today" : days === 1 ? "yesterday" : `on ${shortDay(updatedAt)}`;
  return `${who} saved this ${when}.`;
}
