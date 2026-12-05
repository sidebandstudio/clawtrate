import {
  DRAFT_DISCARD_EMOJI,
  draftLength,
  draftLengthWords,
  drawsDraftCard,
  splitDrafts,
  type Draft,
  type MessageReaction,
} from "@clawtrate/core";

export function draftParts(message: Parameters<typeof drawsDraftCard>[0]) {
  return drawsDraftCard(message) ? splitDrafts(message.text) : null;
}

export function reactionBadges(reactions: MessageReaction[], hasDraft: boolean) {
  return hasDraft ? reactions.filter(({ emoji }) => emoji !== DRAFT_DISCARD_EMOJI) : reactions;
}

export function draftCount(draft: Draft): string | null {
  const length = draftLength(draft);
  return length === null ? null : draftLengthWords(length);
}
