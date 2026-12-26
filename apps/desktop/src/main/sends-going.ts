// The person's messages and answers on their way, to a bot on any computer: the composer has let go
// of the words, and until an engine has them they are only in this app's memory. Counted from the
// press, so with the reads and uploads that go before the message, until the engine's answer, a
// refusal, or an answer that will never come (`unansweredSend`).
import type { BridgeCommand } from "@clawtrate/core";

const SENDS: ReadonlySet<BridgeCommand["type"]> = new Set<BridgeCommand["type"]>([
  "sendMessage",
  "createTask",
  // A new bot's first request goes once the bot is made, as a command of its own.
  "createBot",
  "sendSpoken",
  "answerQuestion",
  "sendSetupMessage",
  "retryMessage",
]);

export function createSendsGoing() {
  let count = 0;
  return {
    any: () => count > 0,
    /** Follows a window's command to its `answer`, and gives that back. */
    follow<T>({ type }: Pick<BridgeCommand, "type">, answer: Promise<T>): Promise<T> {
      if (!SENDS.has(type)) return answer;
      count += 1;
      return answer.finally(() => (count -= 1));
    },
  };
}
