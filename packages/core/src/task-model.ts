import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { readCatalog, type CatalogModel } from "./accounts.ts";
import { asRecord, rowBotOf, sessionRowKey, type RawRecord } from "./mapping.ts";
import { answerLost } from "./task-actions.ts";

export type TaskModelTarget = { key: string; botId: string; sessionId: string | null };
/** `fastMode`: the task's fast mode switch, written as pressed, `true` or `false`. */
export type TaskModelPatch = {
  model?: string | null;
  thinkingLevel?: string | null;
  fastMode?: boolean;
};
export type TaskModelReceipt = { at: number; patch: TaskModelPatch; previousEffort: string | null };
export type TaskModels = { status: "ready"; models: CatalogModel[] } | { status: "unsupported" };

/** A task's model change whose fresh read couldn't tell whether a turn runs: nothing was written. */
export const TASK_TURN_UNREAD =
  "Couldn't read whether this task's turn has ended. Nothing was changed.";

type Request = (method: string, params: unknown) => Promise<unknown>;

export function isTaskModelRow(row: RawRecord | undefined, target: TaskModelTarget): boolean {
  return (
    !!row &&
    sessionRowKey(row) === target.key &&
    rowBotOf(target.key, row) === target.botId &&
    (row.sessionId ?? null) === target.sessionId &&
    row.archived !== true
  );
}

/** A refusal from an older gateway can use INVALID_REQUEST for a missing method. */
export function missingTaskModelMethod(error: unknown): boolean {
  return (
    error instanceof GatewayProtocolRequestError &&
    (/unknown method|method not found/i.test(error.message) || error.code === "UNKNOWN_METHOD")
  );
}

export async function readTaskModels(request: Request, botId: string): Promise<TaskModels> {
  try {
    const answer = await request("models.list", { agentId: botId, includeDetails: true });
    if (!Array.isArray(asRecord(answer)?.models)) throw new Error("The model list was unreadable.");
    return { status: "ready", models: readCatalog(answer) };
  } catch (error) {
    if (missingTaskModelMethod(error)) return { status: "unsupported" };
    throw error;
  }
}

/** Send only the session's write-scope fields, including explicit nulls to inherit again. */
export async function writeTaskModel(
  request: Request,
  target: TaskModelTarget,
  patch: TaskModelPatch,
): Promise<"saved" | "unconfirmed"> {
  const { model, thinkingLevel, fastMode } = patch;
  try {
    const answer = asRecord(
      await request("sessions.patch", {
        key: target.key,
        ...(target.sessionId === null ? {} : { expectedSessionId: target.sessionId }),
        ...(model === undefined ? {} : { model }),
        ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
        ...(fastMode === undefined ? {} : { fastMode }),
      }),
    );
    return answer?.ok === true ? "saved" : "unconfirmed";
  } catch (error) {
    if (answerLost(error)) return "unconfirmed";
    throw error;
  }
}
