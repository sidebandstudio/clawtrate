// Usage's words that are the phone's own.

import { asOf } from "../../../../packages/ui/src/usage/words.ts";

/** Names as one list: "A", "A and B", "A, B and C". Not `Intl.ListFormat`, which Hermes may lack. */
export function listNames(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The subscriptions that report no limit, in one grey line (desk, 12-09). With no limit shown, it
 * says when they were read, as "No limits reported" does, so an old read doesn't look current.
 */
export const noLimitsFor = (names: readonly string[], updatedAt: number | null = null) =>
  `No limits reported for ${listNames(names)}${updatedAt === null ? "" : `, ${asOf(updatedAt)}`}.`;
