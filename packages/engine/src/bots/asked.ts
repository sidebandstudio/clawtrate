// What a bot does to the person's bots when they ask it to in its chat (#3873), each what the person's
// own button does: a copy of a bot, with `copy_bot`, a delete that keeps the bot's folder, with
// `delete_bot`, and a deleted bot put back, with `put_back_bot`. Only the engine's tool endpoint commits these. Only the original owner's words lead
// to one, in a run a person or a routine began.
import { settingRefusal } from "../setting-refusal.ts";
import { notBegun, runOf, settingNotTheOwner } from "../setting-changes.ts";
import { unseenMessages } from "../tasks/new-messages.ts";
import { personBegan } from "../turns/run-limit.ts";
import { ownersTurn } from "../turns/speaker.ts";
import type { Decider, StateView, Turn } from "../types.ts";
import { BUSY, madeBy, makesNoMore, nameInLine } from "./make.ts";
import {
  duplicateBot,
  putBack,
  removal,
  stoppingRemoval,
  whyNotReady,
  WORKING,
  type DeletedBy,
} from "./record.ts";
import { NOT_ONE_LINE, type Bot } from "./bot.ts";

const NO_SUCH_BOT = "That bot does not exist.";
const ONE_LINE = "A bot's name is one line of text.";
const PLACE = "the bot's settings";
/** Its files are there, so nothing here can copy or move them. */
const elsewhere = (name: string, done: "copied" | "deleted") =>
  `${nameInLine(name)} works on another computer, so it can't be ${done} from here.`;
const ITSELF_NOT_ASKED =
  "You can be deleted only when the person asks for it in a message of their own in this chat. Nothing was deleted.";
const BACK_NOT_ASKED =
  "You can put a bot back only when the person asks for it in a message of their own in this chat. Nothing was changed.";
const ITSELF_BUSY =
  "You have more work going or waiting. Nothing was deleted. Ask the person to stop it or let it finish, then to ask again.";

/** Why the run `turn` puts no bot back: only the owner's own message in the chat may ask for it. */
export function backNotAsked(state: StateView, turn: Turn): { refused: string } | undefined {
  if (!ownersTurn(state, turn.id)) return { refused: settingNotTheOwner(PLACE) };
  return personBegan(state, turn) ? undefined : { refused: BACK_NOT_ASKED };
}

export const ASKED_BOT_DECIDERS: Record<string, Decider> = {
  /**
   * `copy_bot`'s, for the run `turnId` of the task `taskId` of the bot `botId`: what Duplicate does
   * with the bot `sourceId`, under the name `name`, as a bot that bot made. So its line and Undo
   * are a made bot's, and it counts among those made and not used yet. It may copy itself.
   */
  "bot.copy"(state, command, newId) {
    const { sourceId, name } = command.payload;
    const run = runOf(state, command.payload);
    if ("refused" in run) return run;
    const { bot: maker, task, turn } = run;
    if (!ownersTurn(state, turn.id)) return { refused: settingNotTheOwner(PLACE) };
    const unasked = notBegun(state, turn);
    if (unasked !== undefined) return unasked;
    const source = typeof sourceId === "string" ? state.bot(sourceId) : undefined;
    if (source === undefined || source.status === "removed") return { refused: NO_SUCH_BOT };
    if (source.worksOn !== null) return { refused: elsewhere(source.name, "copied") };
    const full = makesNoMore(state, maker.id);
    if (full !== undefined) return { refused: full };
    // Its name goes into a line in the task.
    if (typeof name === "string" && NOT_ONE_LINE.test(name)) return { refused: ONE_LINE };
    const payload = { botId: source.id, name };
    const created = duplicateBot(state, { ...command, payload }, newId, turn.id);
    if ("refused" in created) return created;
    const copy = created.events[0]!.payload.bot as Bot;
    const of = nameInLine(source.name);
    const words = {
      said: `${maker.name} made a copy of ${of}, called ${copy.name}.`,
      failed: `${maker.name} couldn't make a copy of ${of}.`,
      line: { job: `A copy of ${of}`, jobCut: false, copyOf: of },
    };
    const by = { maker, taskId: task.id, turnId: turn.id };
    return madeBy(state, by, created, words, newId);
  },

  /**
   * `delete_bot`'s, for the run `turnId` of the task `taskId` of the bot `botId`, once the person
   * allowed its card: the bot `targetId` goes as Delete in its settings takes it with its folder
   * kept, but never with work of its own under way, nor with a message that came after `seen`, the
   * record's sequence as the card came. Its chat says so once that is done
   * (`deletionLines` in `bots/record.ts`). A bot that failed may have no folder to keep. It may
   * delete itself, in a run the person's own message began, which stops with it.
   */
  "bot.delete"(state, command) {
    const { targetId } = command.payload;
    const run = runOf(state, command.payload);
    if ("refused" in run) return run;
    const { bot, task, turn } = run;
    if (!ownersTurn(state, turn.id)) return { refused: settingNotTheOwner(PLACE) };
    const unasked = notBegun(state, turn);
    if (unasked !== undefined) return unasked;
    const target = typeof targetId === "string" ? state.bot(targetId) : undefined;
    if (target === undefined || target.status === "removed") return { refused: NO_SUCH_BOT };
    const itself = target.id === bot.id;
    if (itself && !personBegan(state, turn)) return { refused: ITSELF_NOT_ASKED };
    if (target.worksOn !== null) return { refused: elsewhere(target.name, "deleted") };
    if (target.status !== "ready") {
      return settingRefusal(`${whyNotReady(target)} Only the person can delete it.`, {
        part: "delete",
        botId: target.id,
      });
    }
    if (itself) {
      if (state.botActiveTurns(bot.id).some((id) => id !== turn.id))
        return { refused: ITSELF_BUSY };
    } else if (state.botTurnRunning(target.id)) return { refused: WORKING };
    // A delete under way already is one: a second would say the bot is still there.
    if (state.botWorkWaiting(target.id)) return { refused: BUSY };
    const unseen = unseenMessages(state, command, { botId: target.id });
    if (unseen !== undefined) return unseen;
    const deletedBy: DeletedBy = { botId: bot.id, taskId: task.id };
    const remove = { requestId: command.id, deletedBy };
    return itself
      ? stoppingRemoval(state, target, command.at, remove)
      : removal(target, command.at, remove);
  },

  /**
   * `put_back_bot`'s, for the run `turnId` of the task `taskId` of the bot `botId`, which the
   * person's own message began: the deleted bot `targetId` comes back as Put back in Settings
   * brings it, and the task says so once it is there.
   */
  "bot.put-back"(state, command) {
    const { targetId } = command.payload;
    const run = runOf(state, command.payload);
    if ("refused" in run) return run;
    const { bot, task, turn } = run;
    const unasked = backNotAsked(state, turn);
    if (unasked !== undefined) return unasked;
    const back = putBack(state, String(targetId), { botId: bot.id, taskId: task.id });
    return "refused" in back ? back : { ...back, made: [String(targetId)] };
  },
};
