// What removing a paired device and turning sharing off mean, in the words their confirmations in
// Settings and the cards of a bot's `remove_device` and `turn_sharing_off` share, so the two can't
// come to say different things. `computer` is the engine's computer as a sentence names it.
export const PAIRED_LINES = {
  removeTitle: (name: string) => `Remove ${name}?`,
  /** `which` tells it from another, or is its `name` alone. */
  removeLine: (which: string, name: string, computer: string) =>
    `${which}${which === name ? "" : ","} will no longer open the bots on ${computer}. To use it again, pair it with a new code.`,
  /** Removing the last other device, where only another one or the administrator lets this app in. */
  removeLastOther: (computer: string) =>
    `This is the last device that could let this app back in. Without it, only the administrator's command on ${computer} can.`,
  empty: (computer: string) => `No phones or computers are paired with ${computer}.`,
  sharingOffTitle: "Turn off sharing?",
  sharingOffLine: (computer: string) =>
    `Every phone and other app is removed, and ${computer} can no longer be reached from them. Each needs a new setup code afterwards.`,
} as const;
