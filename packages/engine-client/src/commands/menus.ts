// The composer's "@" menu: the bots the list shows, then the engine's check-ins as routines, each
// inserted as text ("@Ada"), as a gateway's "@" lists its bots and routines. "/" is not answered.
import { gatewayStamp, listedBots, MAX_MENU_ROWS, mentionRows } from "@clawtrate/core";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import { NOT_CONNECTED } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

/** Pages of check-ins one menu reads at most. */
const CHECK_IN_PAGES = 5;

type CheckInPage = { checkIns: { name: string; enabled: boolean }[]; next: unknown };

/** The check-ins, oldest first, as a gateway's `cron.list` names its routines. */
async function checkIns(client: EngineClient) {
  const jobs: { name: string; enabled: boolean }[] = [];
  let after: unknown = null;
  for (let page = 0; page < CHECK_IN_PAGES; page += 1) {
    const { checkIns, next } = (await client.read("checkins.list", {
      limit: MAX_MENU_ROWS,
      ...(after === null ? {} : { after }),
    })) as CheckInPage;
    jobs.push(...checkIns.map(({ name, enabled }) => ({ name, enabled })));
    if (next === null) break;
    after = next;
  }
  return jobs;
}

export const MENU_COMMANDS = {
  async readComposerMenu(command, { client, mine }) {
    if (command.trigger === "/") throw new NotAvailable();
    if (command.key !== null) mine(command.key);
    if (client.state.connection.status !== "connected") throw new Error(NOT_CONNECTED);
    const read = gatewayStamp(client.state.connection);
    const jobs = await checkIns(client).catch(() => []);
    // The bots are read now: from the engine the check-ins came from, or not at all.
    heldTo(client, read);
    return mentionRows(listedBots(client.state), { jobs }, undefined, command.query);
  },
} satisfies Handlers;
