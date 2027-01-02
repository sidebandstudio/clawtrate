// Why a routine's run on the engine failed, as the card in its chat says it (#7147): by the kind the
// engine recorded, and in the program's own words only where a person can read them.
import type { RoutineRun, WorkMachine } from "@clawtrate/core";
import { refusedModelReason, type RunModels } from "../bots/words.ts";
import { ranOnComputer } from "../bots/works-on-words.ts";
import {
  failedTurnReason,
  REASON_UNDER_DETAILS,
  shortReason,
  type EngineConnection,
} from "../live.ts";

/** Named in a reason from an engine that doesn't say on which computer the run failed. */
const SOMEWHERE = "the computer this bot worked on";

/** `reason` is null where only `details`, the program's own words, say it. */
export function runFailure(
  run: Pick<
    RoutineRun,
    | "status"
    | "failure"
    | "failureDetail"
    | "failureChoice"
    | "cutOff"
    | "error"
    | "elsewhere"
    | "ranOn"
  >,
  connection: EngineConnection,
  machines: readonly Pick<WorkMachine, "id" | "name">[] | undefined,
  models?: RunModels,
): { reason: string | null; details: string | null } | undefined {
  const { failure: kind, failureDetail: detail } = run;
  // Not started, or ended with its computer: the engine's own sentence, shown as it is.
  if (run.status !== "error" || kind === undefined || run.cutOff) return undefined;
  const message = run.error?.trim() || null;
  if (kind === "model-refused") {
    const reason = refusedModelReason(
      run.failureChoice,
      message,
      models,
      run.elsewhere ? (run.ranOn ?? "") : undefined,
    );
    return { reason, details: detail && detail !== reason ? detail : null };
  }
  const said = failedTurnReason(
    { error: { kind, message: message ?? "", ...(detail !== undefined && { detail }) } },
    message ?? "",
    run.elsewhere
      ? { engine: true, computer: ranOnComputer(machines, run.ranOn ?? "") }
      : run.elsewhere === undefined
        ? { ...connection, computer: SOMEWHERE }
        : connection,
  );
  const reason = said === REASON_UNDER_DETAILS ? shortReason(message) : said;
  const details = detail ?? message;
  return { reason, details: reason === details ? null : details };
}

/** Why a run failed, in the words its row under Runs has after "Failed: "; null where that has none. */
export function failedReason(
  run: RoutineRun,
  connection: EngineConnection,
  machines: Parameters<typeof runFailure>[2],
  models?: RunModels,
): string | null {
  const failure = runFailure(run, connection, machines, models);
  return failure ? failure.reason : (run.error?.split("\n")[0] ?? null);
}
