// A bot making a bot at the person's word, with `make_bot`, and the person taking it back. Only the
// engine's tool endpoint commits `bot.make` (it is not in the scope table); `bot.make.undo` is a
// client's. Whether the person asked is read from the record, never from what the message says.
import type { DatabaseSync } from "node:sqlite";
import type { Decider, NewEvent, Projector } from "../types.ts";
import { NOT_ONE_LINE, type Bot } from "./bot.ts";
import { BOT_DECIDERS } from "./record.ts";

/**
 * A bot a person made is at depth 0, and a bot made by a bot is one deeper than its maker. A bot
 * at this depth makes no bot: a bot made by a bot made by a bot is never made.
 */
export const MAX_MADE_CHAIN = 2;
/** A bot has at most this many bots it made that are not removed and no person has used yet. */
export const MAX_UNUSED_MADE = 3;

export interface BotMake {
  id: string;
  botId: string;
  makerId: string;
  taskId: string;
  turnId: string;
  /** Its line in the maker's task. */
  messageId: string;
  depth: number;
}

export interface MakeView {
  botMake(id: string): BotMake | undefined;
  /** Whether a bot was made in the turn. */
  madeInTurn(turnId: string): boolean;
  /** How far down a chain of bots made by bots the bot is: 0 for one no bot made. */
  madeDepth(botId: string): number;
  /** The bots `makerId` made that are not removed and that no person has written to. */
  unusedMade(makerId: string): number;
  /**
   * Whether anyone has written to the bot: a client sent a message in one of its tasks, a client
   * changed its settings, picture, name or files, or a turn of one of its tasks has started.
   */
  writtenTo(botId: string): boolean;
}

/** Whether a person has written to the bot `bots.id`: a client's message or change. */
const PERSON_WROTE = `(bots.client_changed = 1 OR EXISTS (SELECT 1 FROM messages
  JOIN tasks ON tasks.id = messages.task_id WHERE tasks.bot_id = bots.id AND messages.by_client = 1))`;

export function makeView(db: DatabaseSync): MakeView {
  return {
    botMake(id) {
      const row = db.prepare("SELECT * FROM bot_makes WHERE id = ?").get(id);
      if (row === undefined) return undefined;
      return {
        id: String(row.id),
        botId: String(row.bot_id),
        makerId: String(row.maker_id),
        taskId: String(row.task_id),
        turnId: String(row.turn_id),
        messageId: String(row.message_id),
        depth: Number(row.depth),
      };
    },
    madeInTurn: (turnId) =>
      db.prepare("SELECT 1 FROM bot_makes WHERE turn_id = ?").get(turnId) !== undefined,
    madeDepth: (botId) =>
      Number(db.prepare("SELECT depth FROM bot_makes WHERE bot_id = ?").get(botId)?.depth ?? 0),
    unusedMade(makerId) {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS n FROM bot_makes JOIN bots ON bots.id = bot_makes.bot_id
           WHERE bot_makes.maker_id = ? AND bots.status <> 'removed' AND NOT ${PERSON_WROTE}`,
        )
        .get(makerId);
      return Number(row?.n ?? 0);
    },
    writtenTo(botId) {
      const row = db
        .prepare(
          `SELECT 1 FROM bots WHERE bots.id = ? AND (${PERSON_WROTE} OR EXISTS (SELECT 1 FROM turns
             JOIN tasks ON tasks.id = turns.task_id
             WHERE tasks.bot_id = bots.id AND turns.started_at IS NOT NULL))`,
        )
        .get(botId);
      return row !== undefined;
    },
  };
}

const NOT_MAIN = "You can make a bot only from your main conversation.";
const NOT_ASKED = "You can make a bot only when the person's own message asks you to.";
const ONE_A_TURN = "You have already made a bot in this turn; one turn makes at most one.";
const CHAIN_FULL =
  `You were made by a bot, down a chain of ${MAX_MADE_CHAIN} bots each made by the one ` +
  "before, the most there may be: you cannot make another.";
const TOO_MANY =
  `You have made ${MAX_UNUSED_MADE} bots that the person has not used yet, the most a bot may. ` +
  "The person can remove one or talk to it first.";
const NO_JOB = "A new bot needs a job: say what it is for.";
const NOTHING_TO_UNDO = "That bot has been removed already, so there is nothing to undo.";
const USED =
  "Someone has used that bot since it was made, so it cannot be undone. Remove it instead.";

export const MAKE_DECIDERS: Record<string, Decider> = {
  /**
   * The tool's: a new bot with the maker's agent, subscription, model, effort, speed and
   * permissions, and the job given, with a line in the maker's task. Only from the maker's main
   * task, in a turn a client's message started, one a turn, within the chain and the ceiling.
   */
  "bot.make"(state, command, newId) {
    const { botId, taskId, name, job } = command.payload;
    const maker = typeof botId === "string" ? state.bot(botId) : undefined;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (maker === undefined || task === undefined || task.botId !== maker.id) {
      return { refused: "That task is not yours." };
    }
    if (state.mainTask(maker.id)?.id !== task.id) return { refused: NOT_MAIN };
    const turn = state.runningTurn(task.id);
    if (turn === undefined || !state.sentByClient(turn.messageId)) return { refused: NOT_ASKED };
    if (state.madeInTurn(turn.id)) return { refused: ONE_A_TURN };
    const depth = state.madeDepth(maker.id) + 1;
    if (depth > MAX_MADE_CHAIN) return { refused: CHAIN_FULL };
    if (state.unusedMade(maker.id) >= MAX_UNUSED_MADE) return { refused: TOO_MANY };
    if (typeof job !== "string" || job.trim() === "") return { refused: NO_JOB };
    // Its name goes into a line in the task.
    if (typeof name === "string" && NOT_ONE_LINE.test(name)) {
      return { refused: "A bot's name is one line of text." };
    }
    // Every setting is the maker's, so no default (permissions' "full" among them) applies.
    const { agent, subscription, model, effort, fast, permissions } = maker;
    const payload = { name, job, agent, subscription, model, effort, fast, permissions };
    const create = BOT_DECIDERS["bot.create"] as Decider;
    const created = create(state, { ...command, payload }, newId);
    if ("refused" in created) return created;
    const bot = created.events[0]?.payload.bot as Bot;
    const makeId = newId();
    const messageId = newId();
    const made = { makeId, botId: bot.id, makerId: maker.id, taskId: task.id, turnId: turn.id };
    const ordinal = (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1;
    const line = { kind: "bot-made", botId: bot.id, name: bot.name, makeId, undone: false };
    const events: NewEvent[] = [
      ...created.events,
      { kind: "bot.made", payload: { ...made, messageId, depth } },
      {
        kind: "message.sent",
        taskId: task.id,
        payload: {
          messageId,
          role: "system",
          text: `${maker.name} made ${bot.name}.`,
          status: "whole",
          ordinal,
          line,
        },
      },
    ];
    return { ...created, events };
  },

  /**
   * Removes the bot the make `makeId` made, as `bot.remove` does, and marks its line undone; only
   * while nobody has written to it.
   */
  "bot.make.undo"(state, command, newId) {
    const { makeId } = command.payload;
    const make = typeof makeId === "string" ? state.botMake(makeId) : undefined;
    const row = make === undefined ? undefined : state.bot(make.botId);
    const line = make === undefined ? undefined : state.message(make.messageId)?.line;
    const undone = line?.kind === "bot-made" && line.undone;
    if (make === undefined || row === undefined || row.status === "removed" || undone) {
      return { refused: NOTHING_TO_UNDO };
    }
    if (state.writtenTo(row.id)) return { refused: USED };
    const remove = BOT_DECIDERS["bot.remove"] as Decider;
    const removed = remove(state, { ...command, payload: { botId: row.id } }, newId);
    if ("refused" in removed || line === undefined) return removed;
    const marked = {
      kind: "bot.make.undone",
      taskId: make.taskId,
      payload: { makeId: make.id, messageId: make.messageId },
    };
    return { ...removed, events: [...removed.events, marked] };
  },

  /** The engine's, after a client wrote one of the bot's files: a bot a bot made notes it. */
  "bot.file.written"(state, command) {
    const { botId } = command.payload;
    if (typeof botId !== "string" || state.madeDepth(botId) === 0) {
      return { events: [], effects: [] };
    }
    return { events: [{ kind: "bot.touched", payload: { botId } }], effects: [] };
  },
};

export const MAKE_PROJECTORS: Record<string, Projector> = {
  "bot.made"(db, event) {
    const { makeId, botId, makerId, taskId, turnId, messageId, depth } = event.payload;
    db.prepare(
      `INSERT INTO bot_makes (id, bot_id, maker_id, task_id, turn_id, message_id, depth)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      String(makeId),
      String(botId),
      String(makerId),
      String(taskId),
      String(turnId),
      String(messageId),
      Number(depth),
    );
  },
  "bot.make.undone"(db, event) {
    db.prepare(
      "UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true')) WHERE id = ?",
    ).run(String(event.payload.messageId));
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
  "bot.touched"(db, event) {
    db.prepare("UPDATE bots SET client_changed = 1 WHERE id = ?").run(String(event.payload.botId));
  },
};
