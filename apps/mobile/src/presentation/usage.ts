// Usage's words that are the phone's own.

/** Names as one list: "A", "A and B", "A, B and C". Not `Intl.ListFormat`, which Hermes may lack. */
export function listNames(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The subscriptions that report no limit, in one grey line (desk, 12-09). */
export const noLimitsFor = (names: readonly string[]) =>
  `No limits reported for ${listNames(names)}.`;
