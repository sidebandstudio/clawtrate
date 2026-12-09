// The composer's "@" menu: the bots the list shows, each inserted as text ("@Ada"), as a gateway's
// "@" lists its bots. Nothing on the engine acts on a check-in's name, so none is listed as a
// routine. "/" is not answered.
import { listedBots, mentionRows } from "@clawtrate/core";
import { NotAvailable } from "../errors.ts";
import { NOT_CONNECTED } from "../requests.ts";
import type { Handlers } from "../session.ts";

export const MENU_COMMANDS = {
  async readComposerMenu(command, { client, mine }) {
    if (command.trigger === "/") throw new NotAvailable();
    if (command.key !== null) mine(command.key);
    // Only the bots of the engine this connection speaks to now.
    if (client.state.connection.status !== "connected") throw new Error(NOT_CONNECTED);
    return mentionRows(listedBots(client.state), null, undefined, command.query);
  },
} satisfies Handlers;
