// The rule follows the chat through handoffs, including a helper's retries. Only the
// lead's own new work needs the stricter session. Replies keep its usual settings.
import { guardMarks, mark } from "@clawtrate/agents";
import type { StateView } from "../types.ts";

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
  state: StateView,
  chatId: string,
  fromTask: string | undefined,
): string | undefined {
  const id = state.planInChat(chatId, fromTask);
  const line = id === undefined ? undefined : state.message(id)?.line;
  if (line?.kind !== "team-plan" || !line.receipt) return undefined;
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
