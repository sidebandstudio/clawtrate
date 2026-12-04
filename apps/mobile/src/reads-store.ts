// The phone's settings, where what it read is kept (`reads.ts`), its arrangement of Home
// (`arrangements.ts`) and the color of its sent messages.

import { Settings } from "react-native";
import type { ReadsStore } from "./reads.ts";

export const READS_STORE: ReadsStore = {
  get: (key) => {
    const value: unknown = Settings.get(key);
    return typeof value === "string" ? value : null;
  },
  set: (key, value) => Settings.set({ [key]: value }),
};

/** These settings belonged to the switches replaced by run activity on iPhone. */
export function removeLegacyConversationSettings(): void {
  const keys = ["clawtrate.thinking", "clawtrate.commands"];
  const obsolete = keys.filter((key) => Settings.get(key) != null);
  // iOS Settings removes the UserDefaults key when its value is null.
  if (obsolete.length > 0) Settings.set(Object.fromEntries(obsolete.map((key) => [key, null])));
}
