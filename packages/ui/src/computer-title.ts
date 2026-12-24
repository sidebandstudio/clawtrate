// The Mac app's name for the computer a screen is titled by. The iPhone app has its own
// (`gatewayTitle`), and names a computer in full.
import { WHILE_OPEN, type BotHome, type ConnectionState } from "@clawtrate/core";
import { shownComputer } from "@clawtrate/engine/computer-name";
import { atStart, gatewayTitle } from "./format.ts";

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

/**
 * A computer's name as it is drawn beside a bot's, under it in the sidebar and in the chat's title:
 * the name, and apart from it until when the app's own bots work, which is never cut.
 */
export function homeName(name: string): { name: string; until?: string } {
  const end = `, ${WHILE_OPEN}`;
  return name.endsWith(end)
    ? { name: atStart(name.slice(0, -end.length)), until: WHILE_OPEN }
    : { name: atStart(name) };
}

/**
 * Whether the sidebar and the chat's title say which computer a bot is on. Not where the app's own
 * engine has no bots beside this Mac's background engine and nothing else is listed: there is no
 * other computer to tell it from.
 */
export function namesHomes(homes: readonly BotHome[] | undefined): boolean {
  if (homes === undefined) return false;
  const emptyOwn =
    homes.some((home) => home.thisMac) &&
    homes.some((home) => home.kind === "here" && home.bots.length === 0);
  return !(emptyOwn && homes.length === 2);
}
