// The turn a bot changed something of itself in, kept on the line that says so (`MadeInTurn`): its
// job, instructions, Ask before changes, effort, fast mode, limits, View only and skills. An app
// draws a run's changes as one line, and never guesses from their words or place which run it was.
import type { Command, NewEvent, Payload, StateView } from "../types.ts";

/** Where a message has such a line (`keptLine` in `state.ts`). */
const HELD_IN = ["line", "limitLowered", "weekLowered"] as const;
const OWN_CHANGES: ReadonlySet<unknown> = new Set([
  "bot-setting-changed",
  "run-setting-changed",
  "mac-view-only",
  "run-limit-lowered",
  "week-limit-lowered",
  "skill-learned",
]);

/** `event` with the turn on its line, when it says a bot changed something of itself in one. */
export function inItsTurn(state: StateView, command: Command, event: NewEvent): NewEvent {
  if (event.kind !== "message.sent") return event;
  const at = HELD_IN.find((key) =>
    OWN_CHANGES.has((event.payload[key] as Payload | null | undefined)?.kind),
  );
  if (at === undefined) return event;
  const line = event.payload[at] as Payload;
  // A skill's is found at its turn's end, and names the turn itself.
  const turnId = command.turnId ?? line.turnId;
  const turn = typeof turnId === "string" ? state.turn(turnId) : undefined;
  if (turn === undefined || turn.taskId !== event.taskId) return event;
  const setup = state.asksSetup(turn.messageId) && { setup: true };
  return { ...event, payload: { ...event.payload, [at]: { ...line, turnId: turn.id, ...setup } } };
}
