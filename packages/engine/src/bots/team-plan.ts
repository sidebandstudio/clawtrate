// A plan is a system line until a person presses Start. Only that write makes
// handoffs, using the exact words shown and the choices in this one press.
import { CARD_TEXT_MAX_CHARS, denyingRule, TOOL_SERVER_NAME } from "@clawtrate/agents";
import type { Decider, NewEvent, NewEffect, StateView } from "../types.ts";
import { hasForbiddenControlCharacter, type TaskLine } from "../wire/frames.ts";
import { nextOrdinal, whyCommandRefused } from "../turns/commands.ts";
import { firstMessageOf, MAX_TASKS_PER_MESSAGE, MESSAGE_FULL } from "../turns/first-message.ts";
import { startTaskFrom } from "../tools/record.ts";
import { planChat } from "./plan-gate.ts";
import { isNewest } from "./team-proposal.ts";
import { visibleText } from "./teams.ts";

type Plan = Extract<TaskLine, { kind: "team-plan" }>;
type Receipt = NonNullable<Plan["receipt"]>;
const GONE = "This chat no longer takes plans. Ask the lead for a new plan.";
const CHOOSE = "Choose a helper from this chat for each step.";
const STEPS = "Choose between one and five steps from this plan.";
const NO_FILES = "Files can't go with a plan yet.";

function leadRefusal(state: StateView, botId: string) {
  const lead = state.bot(botId);
  if (lead?.status !== "ready") return "The lead isn't ready.";
  if (denyingRule(lead.rules?.deny ?? [], `mcp__${TOOL_SERVER_NAME}__message_bot`) !== undefined)
    return "The lead's rules don't allow messages to other bots.";
  return undefined;
}

export const TEAM_PLAN_DECIDERS: Record<string, Decider> = {
  "botTeam.plan"(state, { payload }, newId) {
    const { taskId, turnId, botId, steps } = payload;
    if (typeof taskId !== "string") return { refused: GONE };
    const chat = planChat(state, taskId);
    const turn = state.runningTurn(taskId);
    if (
      chat?.taskId !== taskId ||
      chat.leadBotId !== botId ||
      !turn ||
      turn.id !== turnId ||
      turn.stopRequested ||
      state.task(taskId)?.archivedAt !== null
    )
      return {
        refused: "Only the lead can show a plan in a team chat with Show me the plan first on.",
      };
    const why = leadRefusal(state, chat.leadBotId);
    if (why) return { refused: why };
    if (payload.files !== undefined) return { refused: NO_FILES };
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > 5) return { refused: STEPS };
    const kept: Plan["steps"] = [];
    for (const step of steps) {
      if (step?.files !== undefined) return { refused: NO_FILES };
      const helper = typeof step?.botId === "string" ? state.bot(step.botId) : undefined;
      if (!helper || helper.id === botId || !chat.members.some((m) => m.botId === helper.id))
        return { refused: CHOOSE };
      const brief = typeof step.brief === "string" ? visibleText(step.brief).trim() : "";
      if (!brief || !brief.isWellFormed() || hasForbiddenControlCharacter(brief))
        return { refused: "Write what each helper should do." };
      const refused = whyCommandRefused(state, helper.id, brief);
      if (refused) return { refused };
      kept.push({ id: newId(), botId: helper.id, name: helper.name, brief });
    }
    if (kept.map((s) => s.brief).join("\n\n").length > CARD_TEXT_MAX_CHARS)
      return { refused: "Shorten the plan so the person can read it all on one card." };
    const line: Plan = {
      kind: "team-plan",
      botId: chat.leadBotId,
      teamId: chat.teamId,
      turnId: turn.id,
      open: chat.open === true,
      planId: newId(),
      steps: kept,
      receipt: null,
    };
    return {
      events: [
        {
          kind: "message.sent",
          taskId,
          payload: {
            messageId: newId(),
            role: "system",
            text: "The lead proposed a plan.",
            status: "whole",
            ordinal: nextOrdinal(state, taskId),
            line,
          },
        },
      ],
      effects: [],
    };
  },
  "botTeam.plan.start"(state, command, newId) {
    const { messageId, planId, steps } = command.payload;
    const message = typeof messageId === "string" ? state.message(messageId) : undefined;
    const line = message?.line;
    if (!message || line?.kind !== "team-plan" || line.planId !== planId) return { refused: GONE };
    if (line.receipt) return { refused: "This plan was already started." };
    if (!isNewest(state, message))
      return { refused: "There’s a newer plan in this chat. Review that one." };
    const { taskId } = message;
    const chat = planChat(state, taskId);
    const source = state.turn(line.turnId);
    if (
      chat?.taskId !== taskId ||
      chat.teamId !== line.teamId ||
      chat.leadBotId !== line.botId ||
      state.task(taskId)?.archivedAt !== null ||
      source?.taskId !== taskId
    )
      return { refused: GONE };
    const why = leadRefusal(state, line.botId);
    if (why) return { refused: why };
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > line.steps.length)
      return { refused: STEPS };
    const chosen = new Map<string, string>();
    for (const step of steps) {
      if (
        !step ||
        Object.keys(step).some((key) => key !== "id" && key !== "botId") ||
        chosen.has(step.id) ||
        !line.steps.some((s) => s.id === step.id)
      )
        return { refused: STEPS };
      if (step.botId === line.botId || !chat.members.some((m) => m.botId === step.botId))
        return { refused: CHOOSE };
      chosen.set(step.id, step.botId);
    }
    const groups = new Map<string, string[]>();
    for (const step of line.steps) {
      const botId = chosen.get(step.id);
      if (!botId) continue;
      const briefs = groups.get(botId) ?? [];
      briefs.push(step.brief);
      groups.set(botId, briefs);
    }
    if (state.tasksStarted(firstMessageOf(state, source)) + groups.size > MAX_TASKS_PER_MESSAGE)
      return { refused: MESSAGE_FULL };
    const events: NewEvent[] = [];
    const effects: NewEffect[] = [];
    const sent = new Map<string, { name: string; taskId: string }>();
    let chatOrdinal = nextOrdinal(state, taskId);
    for (const [botId, briefs] of groups) {
      const startedBy = { taskId, botId: line.botId, turnId: line.turnId, tool: "message_bot" };
      const payload = { botId, text: briefs.join("\n\n"), startedBy };
      const result = startTaskFrom(state, { ...command, payload }, newId, { chatOrdinal });
      if ("refused" in result) return result;
      const created = result.events.find((e) => e.kind === "task.created")!;
      sent.set(botId, { name: state.bot(botId)!.name, taskId: created.taskId! });
      chatOrdinal += result.events.filter(
        (e) => e.taskId === taskId && e.kind === "message.sent",
      ).length;
      events.push(...result.events);
      effects.push(...result.effects);
    }
    const receipt: Receipt = { steps: [], leftOut: [] };
    for (const { id } of line.steps) {
      const botId = chosen.get(id);
      if (botId) receipt.steps.push({ id, botId, ...sent.get(botId)! });
      else receipt.leftOut.push(id);
    }
    events.push({ kind: "botTeam.plan.receipt", taskId, payload: { messageId, receipt } });
    return { events, effects };
  },
};
