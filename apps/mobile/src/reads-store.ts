// The phone's settings, where what it read is kept (`reads.ts`), and its own arrangement of
// Home (`arrangements.ts`).

import { Settings } from "react-native";
import type { ReadsStore } from "./reads.ts";

export const READS_STORE: ReadsStore = {
  get: (key) => {
    const value: unknown = Settings.get(key);
    return typeof value === "string" ? value : null;
  },
  set: (key, value) => Settings.set({ [key]: value }),
};
