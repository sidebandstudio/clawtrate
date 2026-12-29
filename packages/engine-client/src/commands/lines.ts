// Undo on a line the engine wrote in a task: a bot a bot made, removed (`bot.make.undo`), a bot's
// own rename, put back (`bot.rename.undo`), a skill it learned, archived (`bot.skill.undo`), what a
// bot runs on, put back (`bot.runs-on.undo`), a change to its own settings, put back
// (`bot.setting.undo`), its own change to its effort or fast mode, put back
// (`bot.run-setting.undo`), its own change to View only of its Mac, put back
// (`computer.level.undo`), its own change to a routine, put back (`checkin.line.undo`), and a
// named subscription it added, removed (`subscription.add.undo`).
// The first two resolve once their line says it is undone, or once the work failed, when the line
// keeps its Undo; a skill's resolves once the engine has archived it. A refusal is the engine's,
// in its words; a skill's, a setting's and a deleted bot's carry `undo-unfinished` when pressing Undo
// again may work.
import type { EngineLine } from "@clawtrate/core";
import { FAULT_UNKNOWN, SETTING_UNDO_UNFINISHED, type ShellBot } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable } from "../errors.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { whyNotBack } from "./bot-admin.ts";
import { heldTo, untilBot } from "./bots.ts";

/** The line `match` finds in a task this client shows; undefined when none shows it. */
function shownLine(
  client: EngineClient,
  match: (line: EngineLine) => boolean,
): EngineLine | undefined {
  for (const transcript of Object.values(client.state.transcripts)) {
    const found = transcript.items.find((item) => item.engineLine && match(item.engineLine));
    if (found) return found.engineLine;
  }
  return undefined;
}

/** Undoes a change on the engine; what failed and may work next time is thrown as `undo-unfinished`. */
async function undoCall(client: EngineClient, kind: string, payload: Record<string, string>) {
  try {
    await client.call(kind, payload);
  } catch (error) {
    const kind = "undo-unfinished";
    // An engine that has no such kind for it says only that it failed when its record or a file did.
    if (error instanceof EngineRefusal && error.reason === FAULT_UNKNOWN) {
      throw new EngineRefusal(SETTING_UNDO_UNFINISHED, undefined, undefined, kind);
    }
    if (error instanceof EngineRefusal || error instanceof NotAvailable) throw error;
    // It never went, or its answer never came: if nothing was undone, pressing it again may work.
    throw Object.assign(error as Error, { kind });
  }
}

const undoneOrUnseen = (line: EngineLine | undefined) =>
  line === undefined || ("undone" in line && line.undone);

/**
 * Sends the undo; a refusal is thrown. Then waits on the bot until `done` or its work fails. An
 * outcome not known resolves too: the line still offers Undo, so it can be pressed again.
 */
async function undo(
  client: EngineClient,
  kind: string,
  payload: Record<string, string>,
  botId: string | undefined,
  done: (bot: ShellBot | undefined) => boolean,
): Promise<void> {
  const before = botId === undefined ? null : (client.bot(botId)?.failure ?? null);
  try {
    await client.command(kind, payload);
    if (botId === undefined) return;
    await untilBot(
      client,
      botId,
      (bot) => (bot !== undefined && bot.failure !== null && bot.failure !== before) || done(bot),
    );
  } catch (error) {
    if (error instanceof EngineRefusal) throw error;
  }
}

export const LINE_COMMANDS = {
  async undoNewBot(command, { client }) {
    heldTo(client, command.stamp);
    const makeId = command.run;
    const made = (line: EngineLine) => line.kind === "bot-made" && line.makeId === makeId;
    const line = shownLine(client, made);
    const botId = line?.kind === "bot-made" ? line.botId : undefined;
    await undo(
      client,
      "bot.make.undo",
      { makeId },
      botId,
      (bot) =>
        (bot === undefined || bot.status === "removed") && undoneOrUnseen(shownLine(client, made)),
    );
  },
  async undoBotName(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, run: renameId } = command;
    const renamed = (line: EngineLine) => line.kind === "bot-renamed" && line.renameId === renameId;
    await undo(
      client,
      "bot.rename.undo",
      { botId, renameId },
      botId,
      (bot) =>
        bot === undefined ||
        (bot.renameId !== renameId && undoneOrUnseen(shownLine(client, renamed))),
    );
  },
  async undoLearnedSkill(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, changeId } = command;
    await undoCall(client, "bot.skill.undo", { botId, changeId });
  },
  // One write in the engine: what the bot runs on is the record's from that commit, and its line
  // says it is undone in the same one.
  async undoRunsOn(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, changeId, withoutAsking } = command;
    await client.command("bot.runs-on.undo", {
      ...{ botId, changeId },
      ...(withoutAsking !== undefined && { withoutAsking }),
    });
  },
  // One write in the engine, as Settings' Remove: the subscription is gone from that commit, and
  // its line says it is undone in the same one.
  async undoSubscriptionAdd(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("subscription.add.undo", { addId: command.addId });
  },
  async undoBotSetting(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, changeId } = command;
    await undoCall(client, "bot.setting.undo", { botId, changeId });
  },
  async undoMacLevel(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, changeId } = command;
    await undoCall(client, "computer.level.undo", { botId, changeId });
  },
  // One write in the engine, as a move's: the effort, fast mode or limit is the record's from that
  // commit, and its line says it is undone in the same one.
  async undoRunSetting(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, changeId } = command;
    await client.command("bot.run-setting.undo", { botId, changeId });
  },
  // One write in the engine: the setting is the record's from that commit, and its line says it is
  // undone in the same one. A bot a bot deleted is named instead, as the engine puts its folder back
  // first: this resolves once it is back, and throws why when it isn't.
  async undoSetting(command, { client }) {
    heldTo(client, command.stamp);
    const { made } = await client.command("setting.undo", { changeId: command.changeId });
    const botId = made[0];
    // Any other change's Undo names no bot.
    if (botId === undefined || client.bot(botId) === undefined) return;
    const bot = await untilBot(
      client,
      botId,
      (now) => now?.status !== "removed" || now.failure !== null,
    );
    if (bot !== undefined && bot.status !== "removed") return;
    const { message, again } = whyNotBack(bot);
    throw new EngineRefusal(message, undefined, undefined, again ? "undo-unfinished" : undefined);
  },
  // Resolves once the engine has put the routine back; its line says so as the record does.
  async undoRoutineChange(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("checkin.line.undo", { messageId: command.messageId });
  },
} satisfies Handlers;
