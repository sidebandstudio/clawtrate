import { UPDATE_TO_TRY_AGAIN, type ConnectionState, type WorkMachine } from "@clawtrate/core";
import { useContext } from "react";
import { OpenSettings } from "../settings-close.ts";

/** Where the retry would be. A Member isn't told of computers even on a current engine. */
export function useRetryUpdate(
  connection: ConnectionState | undefined,
  machines: readonly WorkMachine[] | undefined,
) {
  const open = useContext(OpenSettings);
  if (!connection?.engine || connection.retryTargets || machines === undefined) return null;
  return open ? (
    <button type="button" className="link-button" onClick={() => open("updates")}>
      {UPDATE_TO_TRY_AGAIN}
    </button>
  ) : (
    UPDATE_TO_TRY_AGAIN
  );
}
