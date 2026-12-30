import type { Transcript, TranscriptItem } from "@clawtrate/core";

type Page = Pick<
  Transcript,
  "sessionKey" | "status" | "hasMore" | "earlierLimit" | "startsInRun"
> & {
  items: readonly Pick<TranscriptItem, "id" | "role">[];
};

/** A negative result is conclusive only once the start of this chat has arrived. */
export function findHistory(key: string, page: Page | undefined, current: boolean) {
  if (!current || !page || page.sessionKey !== key || page.status !== "ready") return "unavailable";
  if (page.startsInRun || page.earlierLimit) return "limited";
  if (page.hasMore) return "searching";
  // #5905 can page past a large message or run. Its system line stays between the two pages.
  return page.items.some(
    ({ role, id }) =>
      role === "system" &&
      (id.startsWith("too-large-messages:") || id.startsWith("too-large-steps:")),
  )
    ? "limited"
    : "complete";
}
