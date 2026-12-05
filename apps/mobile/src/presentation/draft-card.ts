import {
  DRAFT_DISCARD_EMOJI,
  draftLength,
  draftLengthWords,
  drawsDraftCard,
  splitDrafts,
  type Draft,
  type MessageReaction,
} from "@clawtrate/core";
import { scrubText } from "./action-details.ts";

/**
 * A message's drafts, split from its scrubbed words (`scrubText`), so the card draws and copies
 * the same text with a credential this device holds left out, even one an address carries escaped.
 */
export function draftParts(
  message: Parameters<typeof drawsDraftCard>[0],
  redact: (text: string) => string,
) {
  return drawsDraftCard(message) ? splitDrafts(scrubText(message.text, redact)) : null;
}

export function reactionBadges(reactions: MessageReaction[], hasDraft: boolean) {
  return hasDraft ? reactions.filter(({ emoji }) => emoji !== DRAFT_DISCARD_EMOJI) : reactions;
}

export function draftCount(draft: Draft): string | null {
  const length = draftLength(draft);
  return length === null ? null : draftLengthWords(length);
}
