// Whether a list is all there is, for what goes with a bot or chat that isn't on it: words typed for
// it, sheets, offers and files. The engine sends every bot and chat, however many. Any other list
// may be cut: a saved one, one of an earlier connection, or one at the core state's bound.
import {
  MAX_BOTS,
  MAX_LISTED_TASKS,
  waitsForMark,
  type BotHome,
  type ClawtrateState,
} from "@clawtrate/core";
import { botListStamp } from "./stamp.ts";

type Read = Pick<ClawtrateState, "connection" | "discovery">;

/** Whether the lists are the engine's own, read on this connection. */
export function listsRead({ connection, discovery }: Read): boolean {
  const { status, saved, gatewayId, connectedAt, target } = connection;
  const read = discovery.tasksRead;
  return (
    status === "connected" &&
    saved === undefined &&
    read?.gatewayId === gatewayId &&
    read.connectedAt === connectedAt &&
    read.target === target
  );
}

/** One that waits to be marked is let in and sent empty lists: they say nothing of what is there. */
const cut = ({ connection, discovery }: Read, count: number, bound: number): boolean =>
  waitsForMark(connection) ||
  discovery.partial ||
  (count >= bound && !(connection.engine === true && discovery.status === "ready"));

/** Whether a bot that isn't among `bots` is gone. */
export const allBotsListed = (state: Read & Pick<ClawtrateState, "bots">): boolean =>
  botListStamp(state.connection, state.discovery) !== null &&
  !cut(state, state.bots.length, MAX_BOTS);

const chatsIn = (tasksByBot: ClawtrateState["tasksByBot"]) =>
  Object.values(tasksByBot).reduce((sum, each) => sum + each.length, 0);
/** Whether a chat that isn't in `tasksByBot` is gone or archived. */
export const allChatsListed = (state: Read & Pick<ClawtrateState, "tasksByBot">): boolean =>
  listsRead(state) && !cut(state, chatsIn(state.tasksByBot), MAX_LISTED_TASKS);

/**
 * The same for a computer in the list, always an engine's. It doesn't say that this device waits to
 * be marked there: one that is shown no bot and may make none can be.
 */
export const allChatsOf = (
  home: Pick<BotHome, "connected" | "bots" | "cantMakeBots"> & { tasksRead?: boolean },
): boolean =>
  home.connected &&
  home.tasksRead === true &&
  !(home.cantMakeBots === true && home.bots.length === 0);
