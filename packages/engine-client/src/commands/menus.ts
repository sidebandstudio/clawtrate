// The composer's menus. "@": the bots the list shows, each inserted as text ("@Ada"), as a
// gateway's "@" lists its bots; in a task, all but its own bot, and of one that works on another
// computer only those there (`reachesComputer`). Nothing on the engine acts on a check-in's name,
// so none is listed as a routine. In a task, then the files of its bot's folder
// (`fileMentionRows`), to a caller who may open that folder. "/": the task's bot's own skills, then
// its agent's skills, then its commands, as its agent reported them (`bot.commands`); each runs as
// `/name` at the start of the message.
import {
  gatewayStamp,
  listedBots,
  matchesMenuQuery,
  MAX_MENU_ROWS,
  mentionRows,
  sameStamp,
  type GatewayStamp,
  type MenuRow,
} from "@clawtrate/core";
import { reachesComputer, type BotCommands } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import { NOT_CONNECTED } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";
import { fileMentionRows } from "./work-files.ts";

/** Each bot's rows as last read, and the `commandsRev` they were read at, for one connection. */
type Held = { stamp: GatewayStamp; bots: Map<string, { rev: number; rows: Promise<MenuRow[]> }> };
const held = new WeakMap<EngineClient, Held>();

/**
 * The "/" order: the bot's own skills, then the agent's skills, then commands, each in the order
 * the engine gives, each row saying whose it is.
 */
function slashRows({ commands }: BotCommands): MenuRow[] {
  const row = ({ name, kind, description, source }: BotCommands["commands"][number]): MenuRow => ({
    kind,
    name,
    description: description ?? null,
    insert: `/${name}`,
    source,
  });
  const skills = commands.filter((each) => each.kind === "skill");
  return [
    ...skills.filter((each) => each.source === "bot").map(row),
    ...skills.filter((each) => each.source !== "bot").map(row),
    ...commands.filter((each) => each.kind === "command").map(row),
  ];
}

/** The bot's rows, read again only when its `commandsRev` has moved or the connection changed. */
function botRows(client: EngineClient, botId: string, rev: number): Promise<MenuRow[]> {
  const stamp = gatewayStamp(client.state.connection);
  let mine = held.get(client);
  if (mine === undefined || !sameStamp(mine.stamp, stamp)) {
    mine = { stamp, bots: new Map() };
    held.set(client, mine);
  }
  const kept = mine.bots.get(botId);
  if (kept?.rev === rev) return kept.rows;
  const rows = (client.read("bot.commands", { botId }) as Promise<BotCommands>).then(slashRows);
  const entry = { rev, rows };
  mine.bots.set(botId, entry);
  // A read that failed is asked again next time.
  rows.catch(() => {
    if (mine.bots.get(botId) === entry) mine.bots.delete(botId);
  });
  return rows;
}

export const MENU_COMMANDS = {
  async readComposerMenu(command, { client, mine }) {
    const key = command.key === null ? null : mine(command.key);
    // Only the bots of the engine this connection speaks to now.
    if (client.state.connection.status !== "connected") throw new Error(NOT_CONNECTED);
    const botId =
      key === null
        ? undefined
        : Object.entries(client.state.tasksByBot).find(([, tasks]) =>
            tasks.some((task) => task.key === key),
          )?.[0];
    if (command.trigger === "@") {
      const own = client.state.bots.find((bot) => bot.id === botId);
      const others = listedBots(client.state).filter(
        (bot) => bot.id !== botId && reachesComputer(own?.worksOn, bot.worksOn),
      );
      const bots = mentionRows(others, null, undefined, command.query);
      if (key === null || botId === undefined) return bots;
      if (!client.state.connection.scopes?.includes("operate")) return bots;
      const room = MAX_MENU_ROWS - bots.length;
      const stamp = gatewayStamp(client.state.connection);
      try {
        return [...bots, ...(await fileMentionRows(client, key, botId, command.query ?? "", room))];
      } catch {
        // A file read that failed, however it failed, leaves the bots listed with no files. Only a
        // connection that changed under the reads refuses the whole answer.
        heldTo(client, stamp);
        return bots;
      }
    }
    // A task not made yet has no bot's list to read.
    if (key === null) throw new NotAvailable();
    const bot = botId === undefined ? undefined : client.bot(botId);
    if (bot === undefined) return [];
    const rows = await botRows(client, bot.id, bot.commandsRev);
    const query = command.query ?? "";
    return rows.filter((row) => matchesMenuQuery(row, query)).slice(0, MAX_MENU_ROWS);
  },
} satisfies Handlers;
