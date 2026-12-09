// The composer's "@" menu: the bots the list shows, each inserted as text ("@Ada"), as a gateway's
// "@" lists its bots. Nothing on the engine acts on a check-in's name, so none is listed as a
// routine. In a task, then the files of its bot's folder (`fileMentionRows`), to a caller who may
// open that folder. "/" is not answered.
import { listedBots, MAX_MENU_ROWS, mentionRows } from "@clawtrate/core";
import { NotAvailable } from "../errors.ts";
import { EngineRefusal, NOT_CONNECTED } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { fileMentionRows } from "./work-files.ts";

export const MENU_COMMANDS = {
  async readComposerMenu(command, { client, mine }) {
    if (command.trigger === "/") throw new NotAvailable();
    if (command.key !== null) mine(command.key);
    // Only the bots of the engine this connection speaks to now.
    if (client.state.connection.status !== "connected") throw new Error(NOT_CONNECTED);
    const bots = mentionRows(listedBots(client.state), null, undefined, command.query);
    const botId = Object.values(client.state.tasksByBot)
      .flat()
      .find((task) => task.key === command.key)?.botId;
    if (botId === undefined || !client.state.connection.scopes?.includes("operate")) return bots;
    const room = MAX_MENU_ROWS - bots.length;
    try {
      return [
        ...bots,
        ...(await fileMentionRows(client, command.key!, botId, command.query ?? "", room)),
      ];
    } catch (error) {
      // The engine refused a file read (its bot was removed): the bots are still listed. A read
      // the connection changed under is refused whole.
      if (error instanceof EngineRefusal) return bots;
      throw error;
    }
  },
} satisfies Handlers;
