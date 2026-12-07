// Codex's requests to the person: what each asks, and the reply each answer becomes. Every one can
// be declined. An approval's option ids are Codex's own decisions, passed through unchanged.

import type { RequestAnswer, RequestOption } from "../adapter.ts";
import type { ApplyPatchApprovalParams } from "./protocol/ApplyPatchApprovalParams.ts";
import type { ExecCommandApprovalParams } from "./protocol/ExecCommandApprovalParams.ts";
import type { CommandExecutionRequestApprovalParams } from "./protocol/v2/CommandExecutionRequestApprovalParams.ts";
import type { FileChangeRequestApprovalParams } from "./protocol/v2/FileChangeRequestApprovalParams.ts";
import type { McpServerElicitationRequestParams } from "./protocol/v2/McpServerElicitationRequestParams.ts";
import type { PermissionsRequestApprovalParams } from "./protocol/v2/PermissionsRequestApprovalParams.ts";
import type { PermissionsRequestApprovalResponse } from "./protocol/v2/PermissionsRequestApprovalResponse.ts";
import type { ToolRequestUserInputParams } from "./protocol/v2/ToolRequestUserInputParams.ts";
import type { ToolRequestUserInputResponse } from "./protocol/v2/ToolRequestUserInputResponse.ts";

/** One thing to answer. A request asking several questions has one part a question. */
export interface AskPart {
  readonly kind: "question" | "approval";
  readonly prompt: string;
  readonly options: readonly RequestOption[];
  /** A typed answer is taken, not only an option. */
  readonly freeText: boolean;
}

export interface CodexAsk {
  /** Codex's turn, when the request names it. */
  readonly codexTurnId: string | null;
  readonly parts: readonly AskPart[];
  /** Codex's reply, from one answer a part; null declines that part. */
  reply(answers: readonly (RequestAnswer | null)[]): unknown;
}

export const DECLINE = "decline";

const APPROVAL_OPTIONS: RequestOption[] = [
  { id: "accept", label: "Allow" },
  { id: "acceptForSession", label: "Allow for this session" },
  { id: DECLINE, label: "Decline" },
  { id: "cancel", label: "Decline and stop" },
];
const LEGACY_OPTIONS: RequestOption[] = [
  { id: "approved", label: "Allow" },
  { id: "approved_for_session", label: "Allow for this session" },
  { id: "denied", label: "Decline" },
  { id: "abort", label: "Decline and stop" },
];

const chosen = (answer: RequestAnswer | null | undefined, declined: string) =>
  answer && "optionId" in answer ? answer.optionId : declined;
const lines = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join("\n");
const approval = (prompt: string, options: RequestOption[]): AskPart => ({
  kind: "approval",
  prompt,
  options,
  freeText: false,
});

/** What a request from Codex asks, or null for a method this adapter does not answer. */
export function describeAsk(method: string, params: unknown): CodexAsk | null {
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval": {
      const p = params as CommandExecutionRequestApprovalParams & FileChangeRequestApprovalParams;
      const what = method === "item/fileChange/requestApproval" ? "Change files" : p.command;
      return {
        codexTurnId: p.turnId,
        parts: [approval(lines(p.reason, what) || "Run a command", APPROVAL_OPTIONS)],
        reply: ([answer]) => ({ decision: chosen(answer, DECLINE) }),
      };
    }
    case "item/permissions/requestApproval": {
      const p = params as PermissionsRequestApprovalParams;
      const options = APPROVAL_OPTIONS.slice(0, 3);
      return {
        codexTurnId: p.turnId,
        parts: [approval(p.reason || "Allow more access", options)],
        reply: ([answer]): PermissionsRequestApprovalResponse => {
          const decision = chosen(answer, DECLINE);
          if (decision === DECLINE) return { permissions: {}, scope: "turn" };
          const scope = decision === "acceptForSession" ? "session" : "turn";
          return {
            permissions: p.permissions as PermissionsRequestApprovalResponse["permissions"],
            scope,
          };
        },
      };
    }
    case "item/tool/requestUserInput": {
      const p = params as ToolRequestUserInputParams;
      return {
        codexTurnId: p.turnId,
        parts: p.questions.map((question) => ({
          kind: "question",
          prompt: question.question,
          options: [
            ...(question.options ?? []).map(({ label }) => ({ id: label, label })),
            { id: DECLINE, label: "Skip" },
          ],
          freeText: question.isOther || !question.options?.length,
        })),
        reply: (answers): ToolRequestUserInputResponse => ({
          answers: Object.fromEntries(
            p.questions.map((question, index) => {
              const answer = answers[index];
              const labels = (question.options ?? []).map(({ label }) => label);
              const given = !answer
                ? []
                : "text" in answer
                  ? [answer.text]
                  : answer.optionId !== DECLINE || labels.includes(DECLINE)
                    ? [answer.optionId]
                    : [];
              return [question.id, { answers: given }];
            }),
          ),
        }),
      };
    }
    case "mcpServer/elicitation/request": {
      const p = params as McpServerElicitationRequestParams;
      // A form with fields cannot be filled in here, so it can only be declined.
      const fields = p.mode === "form" ? Object.keys(p.requestedSchema.properties ?? {}).length : 0;
      const options: RequestOption[] = [
        ...(fields === 0 ? [{ id: "accept", label: "Allow" }] : []),
        { id: DECLINE, label: "Decline" },
        { id: "cancel", label: "Cancel" },
      ];
      return {
        codexTurnId: p.turnId,
        parts: [approval(lines(p.message, p.mode === "url" ? p.url : null), options)],
        reply: ([answer]) => {
          const action = chosen(answer, DECLINE);
          const content = action === "accept" && p.mode !== "url" ? {} : null;
          return { action, content, _meta: null };
        },
      };
    }
    case "execCommandApproval":
    case "applyPatchApproval": {
      const p = params as ExecCommandApprovalParams & ApplyPatchApprovalParams;
      const what =
        method === "execCommandApproval"
          ? p.command.join(" ")
          : Object.keys(p.fileChanges).join(", ");
      return {
        codexTurnId: null,
        parts: [approval(lines(p.reason, what) || "Allow this", LEGACY_OPTIONS)],
        reply: ([answer]) => {
          const decision = chosen(answer, "denied");
          if (decision !== "denied") return { decision };
          return { decision: { denied: { rejection: "The person declined." } } };
        },
      };
    }
    default:
      return null;
  }
}
