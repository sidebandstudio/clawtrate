// A delete that takes only what its person saw (#5911): it carries `seen`, the last sequence its app
// had as the question opened, and is refused in its own write once somebody said something after it.
import type { Command, Decision, StateView } from "../types.ts";
import type { SaidIn } from "./said-after.ts";

/**
 * Why a delete that carries `seen` is refused: there are messages its person hasn't seen. Undefined
 * for none, and for a delete that carries no `seen`, as an app from before it sends.
 */
export function unseenMessages(
  state: StateView,
  { payload: { seen } }: Command,
  where: SaidIn,
): Decision | undefined {
  if (seen === undefined) return undefined;
  if (Number.isSafeInteger(seen) && !state.saidAfter(seen as number, where)) return undefined;
  const what = "taskId" in where ? "chat" : "bot";
  return { refused: `This ${what} has new messages.`, refusedKind: "new-messages" };
}
