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

/** The two reasons that name a computer, from an engine that doesn't say on which one it failed. */
const SOMEWHERE = {
  "not-found": "The agent program isn't on the computer this bot worked on.",
  "not-signed-in": "The agent program isn't signed in on the computer this bot worked on.",
};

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
      : connection,
  );
  const reason =
    run.elsewhere === undefined && (kind === "not-found" || kind === "not-signed-in")
      ? SOMEWHERE[kind]
      : said === REASON_UNDER_DETAILS
        ? shortReason(message)
        : said;
  const details = detail ?? message;
  return { reason, details: reason === details ? null : details };
}
