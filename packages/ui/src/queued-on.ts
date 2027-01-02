// What a message that waits in its chat waits for, as its row says it. Only from what the engine
// recorded: a run that waits for a yes this person can give, a run whose agent program stopped by
// itself, or other chats that take every place. A message whose own run is slow to start says nothing
// new: nothing is ahead of it.
import { takesAnswer, type ClawtrateState, type Transcript } from "@clawtrate/core";
import { RUN_WAIT_WORDS } from "./bots/works-on-words.ts";
import { useClawtrateSelector } from "./bridge.tsx";
import { currentRun } from "./live.ts";
import { useNowUntil } from "./usage/limit-clock.ts";

/** How many chats work at once (the engine's `MAX_LANES`). One that waits for a person takes no place. */
export const PLACES = 8;
/** How long after its agent program stopped by itself a chat's next run is tried (`recovery.ts`). */
const STARTS_AGAIN_MS = 60_000;
const STARTS_AGAIN = "Starts again in a moment";

/** Whether the chat's run waits for a yes, which a person who can answer here can give. */
function waitsForYes(transcript: Transcript): boolean {
  const run = currentRun(transcript);
  return (
    run !== undefined &&
    run.pendingCards.some(({ id, kind }) => {
      const card =
        kind === "approval" && transcript.approvals.find((approval) => approval.id === id);
      return card && takesAnswer(card);
    })
  );
}

const sameKeys = (a: string[], b: string[]) => a.join("\n") === b.join("\n");

/**
 * The chats at work that this person sees, once they are enough to take every place; else none. One
 * that waits for somebody else is told as running (`Task.waitsForOthers`), and takes no place either.
 */
function chatsAtWork({ tasksByBot }: Pick<ClawtrateState, "tasksByBot">): string[] {
  const keys: string[] = [];
  for (const botId in tasksByBot)
    for (const { key, status, waitsForOthers } of tasksByBot[botId]!)
      if (status === "running" && !waitsForOthers) keys.push(key);
  return keys.length < PLACES ? [] : keys;
}

/**
 * The words under a waiting message where the record says what it waits for, else null. `away`: what
 * the chat shows may be old, or it is a bot team's, where the run may be another bot's. A gateway
 * says none of it, nor an engine that runs nothing until its update is over.
 */
export function useWaitsFor(transcript: Transcript | undefined, away: boolean): string | null {
  const connection = useClawtrateSelector((state) => state.connection);
  const runsHeld = useClawtrateSelector((state) => state.runsHeld === true);
  const working = useClawtrateSelector(chatsAtWork, sameKeys);
  const chat = transcript && !away && !runsHeld && connection.engine === true ? transcript : null;
  const idle = chat !== null && currentRun(chat) === undefined;
  const last = chat?.runs.findLast((run) => run.state !== "queued");
  const again =
    idle && last?.error?.kind === "process-ended" && last.endedAt !== null
      ? last.endedAt + STARTS_AGAIN_MS
      : null;
  const now = useNowUntil([again]);
  if (chat === null) return null;
  if (connection.canAnswer && waitsForYes(chat)) return RUN_WAIT_WORDS.approval;
  if (again !== null && again > now) return STARTS_AGAIN;
  const ahead = idle ? working.filter((key) => key !== chat.sessionKey) : [];
  return ahead.length >= PLACES ? RUN_WAIT_WORDS.place : null;
}
