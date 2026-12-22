// The Mac app's name for the computer a screen is titled by. The iPhone app has its own
// (`gatewayTitle`), and names a computer in full.
import type { ConnectionState } from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { gatewayTitle } from "./format.ts";

/**
 * On the engine, its computer as the app's other screens call it, and to its owner by its own name
 * as shown; else the gateway's name or address.
 */
export function computerTitle(
  connection: Pick<ConnectionState, "gatewayUrl" | "gatewayName" | "engine" | "computer">,
): string {
  const { engine, computer, gatewayName } = connection;
  if (!engine || gatewayName === null) return gatewayTitle(connection);
  return computer === undefined || computer.startsWith("this ")
    ? shownComputer(gatewayName)
    : computer;
}
