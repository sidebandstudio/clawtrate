import type { ConnectionState } from "@clawtrate/core";

/**
 * May this person change what the engine's computer runs: its programs, subscriptions, updates,
 * codes and devices? With several people on the engine it says who may not (`cantRunComputer`), and
 * a device nobody marked only reads. What they can't press is left out for them. With one person
 * neither is ever said.
 */
export const runsComputer = (
  connection: Pick<ConnectionState, "cantRunComputer" | "onlyReads">,
): boolean => connection.cantRunComputer !== true && connection.onlyReads !== true;

/** Said beside what only an owner may do on the engine's computer (`cantRunComputer`). */
export const OWNER_DOES = "Only the owner can do this.";

/** Said in place of updates to a person the engine keeps from its computer (`cantRunComputer`). */
export const OWNER_UPDATES = "Only the owner can install updates.";

/**
 * May this person make a code for a phone? With several people on the engine such a code is for its
 * original owner's own devices (`ownersAlone`): another Owner adds theirs beside their name.
 */
export const letsPhonesIn = (
  connection: Pick<ConnectionState, "cantRunComputer" | "onlyReads" | "ownersAlone">,
): boolean => runsComputer(connection) && connection.ownersAlone !== true;

/**
 * Is About you this person's to see and change? With several people on the engine it is about its
 * original owner, whose alone it is (`ownersAlone`).
 */
export const seesProfile = (connection: Pick<ConnectionState, "ownersAlone">): boolean =>
  connection.ownersAlone !== true;

/**
 * Is this a Member's app? An Owner adds another device for them, and no page of theirs lists the
 * people, so the computer's own says so.
 */
export const isMembers = (
  connection: Pick<ConnectionState, "cantRunComputer" | "onlyReads" | "canManage" | "canOperate">,
): boolean =>
  connection.cantRunComputer === true &&
  connection.onlyReads !== true &&
  connection.canOperate &&
  !connection.canManage;

/**
 * May this connection operate: send, stop, answer, create? It decides the
 * composer's form, Stop and every "New" control (conversation.md, section 3).
 * The engine grants it as `operate`. While the connection is down, the
 * `operate` its last welcome granted decides, until the engine refuses this
 * device, so the composer keeps its place in its offline form instead of the
 * access bar. A gateway's tier is `operator.write`; offline there, the scopes
 * this device asks for decide.
 */
export function canOperate(connection: ConnectionState): boolean {
  if (connection.status === "connected") return connection.canOperate;
  if (connection.engine === true) return !connection.error && connection.scopes.includes("operate");
  return connection.gatewayRequestedScopes.includes("operator.write");
}
