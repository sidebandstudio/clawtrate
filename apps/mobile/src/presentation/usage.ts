// Usage's words that are the phone's own.

import type { EngineAgent, ProviderLimits } from "@clawtrate/core";
import { asOf, NO_LIMITS, quietAgents } from "../../../../packages/ui/src/usage/words.ts";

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

/**
 * The limits Usage lists, and on the engine (`agents`) the agents that never report theirs, which
 * leave the list: as on the desktop, one line names those installed on its computer, and one not
 * there is not mentioned.
 */
export function limitsShown(limits: ProviderLimits, agents: readonly EngineAgent[] | null) {
  if (agents === null) return { providers: limits.providers, never: [] };
  return {
    providers: limits.providers.filter((each) => !NO_LIMITS.includes(each.provider)),
    never: quietAgents(limits.providers, agents),
  };
}
