// A chat asks the engine for its task's record when it opens, and iOS starts sliding it in at
// once: the record came a few frames into the push, so the chat slid in on its loading view and
// its messages then replaced it (#3220). A row that opens a chat asks for the record as it is
// touched instead, so the record is in by the time the chat is drawn.

import { botMainConversationKey } from "@clawtrate/core";
import type { Runtime } from "./runtime.ts";

/** Long enough for a tap's chat to open and follow the task itself. */
const PREPARE_MS = 1_000;

/**
 * Follows the task a touched row opens, its bot's main one without a key, only to watch it as a
 * waiting task's follow does: a reply there is left unread unless its chat opens (#4268). A touch
 * that opened nothing lets go of it.
 */
export function prepareChat(
  { work, client }: Pick<Runtime, "work" | "client">,
  target: { botId: string; key?: string },
) {
  if (!work) return;
  const key =
    target.key ?? botMainConversationKey(target.botId, client.state.tasksByBot[target.botId]);
  work.follow(key, true);
  setTimeout(() => work.unfollow(key, true), PREPARE_MS);
}
