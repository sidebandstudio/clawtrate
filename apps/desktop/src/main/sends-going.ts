// The person's messages and answers on their way, to a bot on any computer: the composer has let go
// of the words, and until an engine has them they are only here and, for a message, on this Mac's
// disk. Counted from the press, so with the reads and uploads that go before the message, until the
// engine's answer, a refusal, or an answer that will never come (`unansweredSend`). One the page
// keeps on the disk counts for as long as it is tried again by itself: later it holds back nothing.
import type { BridgeCommand } from "@clawtrate/core";
import { SENDS_ITSELF_MS } from "@clawtrate/engine-client";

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

/** `quits`: whether the app is about to end. */
export function createSendsGoing(quits: () => boolean = () => false) {
  /** When each was pressed. */
  const going = new Set<{ at: number; kept: boolean }>();
  /** Holds each answer that never comes: Electron answers one that nothing holds with an error. */
  const untold: ((never: never) => void)[] = [];
  return {
    any: () => [...going].some(({ at, kept }) => !kept || Date.now() - at < SENDS_ITSELF_MS),
    /** Follows a window's command to its `answer`, and gives that back. */
    follow<T>(command: Pick<BridgeCommand, "type"> & { kept?: true }, answer: Promise<T>) {
      const { type, kept } = command;
      if (!SENDS.has(type)) return answer;
      const send = { at: Date.now(), kept: kept === true };
      going.add(send);
      return answer
        .finally(() => going.delete(send))
        .catch((error: unknown) => {
          // Cut off by the app's own end: a page that keeps the words isn't told, and the next start
          // asks the engine what became of them and says so. Any other is, as ever.
          if (quits() && kept) return new Promise<never>((resolve) => void untold.push(resolve));
          throw error;
        });
    },
  };
}
