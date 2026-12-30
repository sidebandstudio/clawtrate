// The rule follows the chat through handoffs, including a helper's retries. Only the
// lead's own new work needs the stricter session. Replies keep its usual settings.
import { guardMarks, mark } from "@clawtrate/agents";
import type { Message, StateView } from "../types.ts";

export function planChat(state: StateView, taskId: string) {
  const chat = state.botTeamChat(taskId);
  return chat?.planFirst ? chat : undefined;
}

export function planRefusal(state: StateView, taskId: string): string | undefined {
  const chat = planChat(state, taskId);
  if (!chat) return undefined;
  return chat.taskId === taskId
    ? "Show a plan with show_team_plan. Only the person can start the helpers."
    : "Say what you need in your answer. The lead can ask with show_team_plan.";
}

export function planRoutineRefusal(state: StateView, taskId: string): string | undefined {
  return planChat(state, taskId)
    ? "In this chat a routine's runs come here, so the person sees the plan first."
    : undefined;
}

export function planningTurn(state: StateView, turnId: string | undefined): boolean {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  return (
    turn !== undefined &&
    planChat(state, turn.taskId)?.taskId === turn.taskId &&
    state.message(turn.messageId)?.fromTask === undefined
  );
}

/** The receipt for this particular answer, even if another plan has since been started. */
export function planReplyNote(
  messages: readonly Message[],
  fromTask: string | undefined,
): string | undefined {
  // Before the first answer, a new request also needs the person's edits.
  const pending =
    !fromTask && messages.findLast((m) => m.line?.kind === "team-plan" || m.fromTask)?.line;
  if (!fromTask && !pending) return undefined;
  for (const { line } of messages) {
    if (
      line?.kind !== "team-plan" ||
      !line.receipt ||
      (fromTask ? !line.receipt.steps.some((step) => step.taskId === fromTask) : line !== pending)
    )
      continue;
    const { receipt } = line;
    const summary = line.steps.map(({ id, brief }) => {
      const sent = receipt.steps.find((step) => step.id === id);
      return { assignedTo: sent?.name ?? null, brief };
    });
    const { open, close } = mark("clawtrate-note");
    return [
      open,
      "The person started this plan. The record below shows the final assignments. They took out steps with no assignee. Do not do those steps or wait for them.",
      guardMarks(JSON.stringify(summary)),
      close,
    ].join("\n");
  }
  return undefined;
}
