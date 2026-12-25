import type { ConnectionState, ConnectionStatus } from "@clawtrate/core";
import { backgroundFoot, onBackground } from "./background-engine.ts";
import type { WaitStage } from "./OtherComputer.tsx";

/**
 * The dot beside the connection's words, at the foot of the sidebar and in Settings: grey while the
 * app tries by itself (`busy`), which asks nothing of the person; amber while this device waits to
 * be let in; red once it stopped trying, or this Mac's engine stopped responding.
 */
export function connectionDot(
  connection: ConnectionState,
  stage: WaitStage,
): ConnectionStatus | "busy" {
  if (backgroundFoot(connection) !== null) return "error";
  const { status, wait } = connection;
  if (status !== "connecting" && status !== "reconnecting") return status;
  // This Mac's background engine is looked for however long it is away: only the clock says
  // `unreached` there.
  const stopped =
    stage === "stopped" ||
    (stage === "unreached" && (wait !== undefined || !onBackground(connection)));
  return connection.engine && stopped ? "error" : "busy";
}
