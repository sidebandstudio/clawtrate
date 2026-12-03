import { createContext, useState } from "react";
import type { ReadsStore } from "./reads.ts";

export type Detail = "thinking" | "commands";
export const DetailContext = createContext({
  thinking: false,
  commands: false,
  choose: (_detail: Detail, _shown: boolean) => {},
});

/** These switches change what this device draws. They never change gateway reasoning visibility. */
export function useConversationDetails(store: ReadsStore) {
  const read = (detail: Detail) => {
    try {
      return store.get(`clawtrate.${detail}`) === "show";
    } catch {
      return false;
    }
  };
  const [shown, setShown] = useState(() => ({
    thinking: read("thinking"),
    commands: read("commands"),
  }));
  return {
    ...shown,
    choose(detail: Detail, value: boolean) {
      store.set(`clawtrate.${detail}`, value ? "show" : "hide");
      setShown((current) => ({ ...current, [detail]: value }));
    },
  };
}
