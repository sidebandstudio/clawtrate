// The Mac's question (`DecidesItselfConfirm`) before a bot that asks first changes to an agent that
// decides by itself when it asks, as the system's alert. The engine takes such a change only with
// that yes (`withoutAsking`); without it, it says why and changes nothing.

import type { Bot, ClawtrateState } from "@clawtrate/core";
import { Alert } from "react-native";
import { DECIDES_WORDS, needsYes } from "../../../packages/ui/src/bots/decides-itself.ts";
import { agentWord } from "../../../packages/ui/src/bots/works-on-words.ts";
import { useRuntime } from "./runtime.ts";
import { useTheme } from "./theme/index.ts";

/**
 * Changes `bot` to `agent` with `change`: at once, or, where it needs the person's yes
 * (`needsYes`), once they give it, with the agent to send as `withoutAsking`. `subscription` is
 * what the yes's button calls where it goes.
 */
export function useYesToChange() {
  const { redact } = useRuntime();
  const { scheme } = useTheme();
  return (
    state: ClawtrateState,
    bot: Bot | undefined,
    agent: string,
    subscription: string,
    change: (withoutAsking?: string) => void,
  ) => {
    if (!bot || !needsYes(state, bot, agent)) return change();
    Alert.alert(
      redact(DECIDES_WORDS.title(bot.name, agentWord(agent))),
      DECIDES_WORDS.text(agentWord(agent)),
      [
        { text: "Cancel", style: "cancel" },
        { text: redact(DECIDES_WORDS.change(subscription)), onPress: () => change(agent) },
      ],
      { userInterfaceStyle: scheme },
    );
  };
}
