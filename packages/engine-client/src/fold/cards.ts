// An agent's open requests as the cards a task shows: a question card, or an approval card.
import type {
  ApprovalCard,
  ApprovalDecision,
  ApprovalStatus,
  QuestionCard,
  QuestionStatus,
} from "@clawtrate/core";
import type { AgentRequest } from "@clawtrate/engine/wire";

/** The option id the agents take as declining a request (the engine's own). */
export const DECLINE = "decline";
/** A question card's one question: what its answer is sent under. */
export const ANSWER = "answer";

/** A card's id: a request's id is the agent's, unique only within its turn. */
export const cardId = (request: Pick<AgentRequest, "turnId" | "id">): string =>
  `${request.turnId}:${request.id}`;

const QUESTION_STATUS: Record<string, QuestionStatus> = {
  open: "pending",
  answered: "answered",
  skipped: "dismissed",
};

/** The option chosen, or the text typed, as the engine stored it. */
function answerWords(request: AgentRequest): string | null {
  const answer = request.answer as { optionId?: unknown; text?: unknown } | null;
  if (typeof answer?.text === "string") return answer.text;
  const chosen = request.options.find((option) => option.id === answer?.optionId);
  return chosen?.label ?? null;
}

export function questionCard(request: AgentRequest): QuestionCard {
  const words = request.status === "answered" ? answerWords(request) : null;
  return {
    id: cardId(request),
    runId: request.turnId,
    status: QUESTION_STATUS[request.status] ?? "closed",
    questions: [
      {
        id: ANSWER,
        header: "",
        question: request.prompt,
        options: request.options.map((option, index) => ({
          index,
          label: option.label,
          description: null,
          value: option.id,
        })),
        optionsOmitted: 0,
        multiSelect: false,
        allowsOther: true,
      },
    ],
    createdAt: request.createdAt,
    expiresAt: null,
    answers: words === null ? null : { [ANSWER]: [words] },
    submitting: false,
    error: null,
    raw: request,
    ordinary: true,
    sent: null,
    settledBy: [],
  };
}

/** The options that allow, in the agent's order: the first allows once, the second always. */
const allows = (request: AgentRequest) =>
  request.options.filter((option) => option.id !== DECLINE).slice(0, 2);

/** The agent's option for a decision, or undefined when the request offers none. */
export function optionFor(request: AgentRequest, decision: ApprovalDecision): string | undefined {
  if (decision === "deny") return DECLINE;
  return allows(request)[decision === "allow-once" ? 0 : 1]?.id;
}

function approvalStatus(request: AgentRequest): ApprovalStatus {
  if (request.status === "open") return "pending";
  if (request.status === "skipped") return "denied";
  if (request.status !== "answered") return "closed";
  return (request.answer as { optionId?: unknown } | null)?.optionId === DECLINE
    ? "denied"
    : "allowed";
}

export function approvalCard(request: AgentRequest, botId: string | null): ApprovalCard {
  const decisions: ApprovalDecision[] = ["allow-once", "allow-always"];
  return {
    id: cardId(request),
    kind: "plugin",
    status: approvalStatus(request),
    decision: null,
    reason: null,
    sessionKey: request.taskId,
    agentId: botId,
    runId: request.turnId,
    toolCallId: null,
    stepId: null,
    runEnded: false,
    createdAt: request.createdAt,
    expiresAt: null,
    resolvedAt: null,
    resolvedBy: null,
    resolver: null,
    inferred: false,
    outcomeUnknown: false,
    applicationStatus: null,
    allowedDecisions: [...decisions.slice(0, allows(request).length), "deny"],
    unavailableDecisions: [],
    parentSessionKey: null,
    relation: null,
    exec: null,
    plugin: {
      title: request.prompt,
      description: null,
      detail: null,
      severity: null,
      pluginId: null,
      toolName: null,
    },
    systemAgent: null,
    scope: null,
    decisionDigest: "",
    decisionCut: false,
    submitting: false,
    submittingDecision: null,
    attempt: 0,
    inFlight: [],
    unknownAt: null,
    unknownDeny: false,
    readingAt: null,
    sent: [],
    settledBy: [],
    error: null,
    decisionError: null,
    stillOpen: false,
    raw: request,
  };
}
