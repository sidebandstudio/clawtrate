// A bot making a bot at the person's word, with `make_bot`, and the person taking it back. Only the
// engine's tool endpoint commits `bot.make` (it is not in the scope table); `bot.make.undo` is a
// client's. Whether the person asked is read from the record, never from what the message says.
import type { DatabaseSync } from "node:sqlite";
import { cleanText } from "@clawtrate/agents";
import { MAX_BOT_JOB_CHARS, type BotTeamPress } from "@clawtrate/core";
import type {
  Command,
  Decider,
  Decision,
  NewEvent,
  Payload,
  Projector,
  StateView,
  StoredEvent,
} from "../types.ts";
import {
  CANT_MAKE_FROM,
  googleReadIn,
  markGoogleRead,
  mayUseGoogleOn,
} from "../connections/google-models.ts";
import { settingWritten } from "../setting-written.ts";
import { commandScope } from "../wire/scopes.ts";
import { chatOfTurn } from "../turns/speaker.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { NOT_ONE_LINE, type Bot } from "./bot.ts";
import { botProposed, suggestedIn } from "./bot-proposal.ts";
import { deletedBy } from "./deleted.ts";
import { BOT_DECIDERS, createBot, stoppingRemoval, type BotRow } from "./record.ts";
import { ownSkillKey } from "./skill-changes.ts";
import { receiptProjector } from "./team-proposal.ts";
import type { TaskLine } from "../wire/frames.ts";

/**
 * A bot a person made is at depth 0, and a bot made by a bot is one deeper than its maker. A bot
 * at this depth makes no bot: a bot made by a bot made by a bot is never made.
 */
export const MAX_MADE_CHAIN = 2;
/** A bot has at most this many bots it made that are not removed and no person has used yet. */
export const MAX_UNUSED_MADE = 3;
/** A name in a line is cut to this many characters, as many as a name holds. */
const LINE_NAME_CHARS = 80;
/** The line saying a bot made a bot shows the job it was given cut to this many characters. */
export const LINE_JOB_CHARS = 300;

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

/** What a make says in its maker's task once its bot is made (`said`, with `line`), or fails. */
export interface MadeLine {
  said: string;
  failed: string;
  line: Payload;
}

/** A suggestion's card, with the bot made from it. */
type Suggestion = BotTeamPress & {
  taskId: string;
  receipt: NonNullable<Extract<TaskLine, { kind: "bot-proposed" }>["receipt"]>;
};

export interface MakeView {
  botMake(id: string): BotMake | undefined;
  /** The make of `botId` and the line it has yet to say, until it says it. */
  unsaidMake(botId: string): (BotMake & { said: MadeLine }) | undefined;
  /** Whether a bot was made in the turn, with `make_bot`: a copy isn't one. */
  madeInTurn(turnId: string): boolean;
  /** The card of the suggestion a person made this very bot from (`bot-proposal.ts`). */
  suggestionOf(bot: Pick<Bot, "id" | "createdAt">): Suggestion | undefined;
  /** How far down a chain of bots made by bots the bot is: 0 for one no bot made. */
  madeDepth(botId: string): number;
  /** The bots `makerId` made that are not removed and that no person has used. */
  unusedMade(makerId: string): number;
  /** Whether a person has used the bot a bot made: what `markClientUse` and a file write note. */
  usedByPerson(botId: string): boolean;
  /** The ids of the bot's turns queued or running, across its tasks. */
  botActiveTurns(botId: string): string[];
}

export function makeView(db: DatabaseSync): MakeView {
  const makeOf = (row: Record<string, unknown>): BotMake => ({
    id: String(row.id),
    botId: String(row.bot_id),
    makerId: String(row.maker_id),
    taskId: String(row.task_id),
    turnId: String(row.turn_id),
    messageId: String(row.message_id),
    depth: Number(row.depth),
  });
  return {
    botMake(id) {
      const row = db.prepare("SELECT * FROM bot_makes WHERE id = ?").get(id);
      return row === undefined ? undefined : makeOf(row);
    },
    unsaidMake(botId) {
      const row = db
        .prepare(
          `SELECT * FROM bot_makes WHERE bot_id = ? AND line_json IS NOT NULL
             AND message_id NOT IN (SELECT id FROM messages)`,
        )
        .get(botId);
      if (row === undefined) return undefined;
      return { ...makeOf(row), said: JSON.parse(String(row.line_json)) as MadeLine };
    },
    madeInTurn: (turnId) =>
      db
        .prepare(
          `SELECT 1 FROM bot_makes
           WHERE turn_id = ? AND json_extract(line_json, '$.line.copyOf') IS NULL`,
        )
        .get(turnId) !== undefined,
    suggestionOf({ id, createdAt }) {
      const row = db
        .prepare(
          `SELECT id, task_id, line_json FROM messages
           WHERE json_extract(line_json, '$.kind') = 'bot-proposed'
             AND json_extract(line_json, '$.receipt.botId') = ?
             AND json_extract(line_json, '$.receipt.createdAt') = ?`,
        )
        .get(id, createdAt);
      if (row === undefined) return undefined;
      const { proposalId, receipt } = JSON.parse(String(row.line_json)) as Suggestion;
      return { messageId: String(row.id), taskId: String(row.task_id), proposalId, receipt };
    },
    madeDepth: (botId) =>
      Number(db.prepare("SELECT depth FROM bot_makes WHERE bot_id = ?").get(botId)?.depth ?? 0),
    unusedMade(makerId) {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS n FROM bot_makes JOIN bots ON bots.id = bot_makes.bot_id
           WHERE bot_makes.maker_id = ? AND bots.status <> 'removed' AND bots.client_changed = 0`,
        )
        .get(makerId);
      return Number(row?.n ?? 0);
    },
    usedByPerson: (botId) =>
      db.prepare("SELECT client_changed FROM bots WHERE id = ?").get(botId)?.client_changed === 1,
    botActiveTurns: (botId) =>
      db
        .prepare(
          `SELECT turns.id FROM turns JOIN tasks ON tasks.id = turns.task_id
           WHERE tasks.bot_id = ? AND turns.status IN ('queued', 'running') ORDER BY turns.rowid`,
        )
        .all(botId)
        .map((row) => String(row.id)),
  };
}

/**
 * Inside the write of every accepted command a client sent (one the scope table has, under an id
 * that is not the engine's): each bot a bot made that the command names, or whose task or check-in
 * it names, or that its events touch, is from then on used by a person. Undo and grant changes
 * never count as use, so grants cannot affect what a paired device can undo.
 */
export function markClientUse(db: DatabaseSync, command: Command, events: StoredEvent[]): void {
  if (command.id.startsWith(REPORT_ID_PREFIX) || commandScope(command.kind) === undefined) return;
  if (
    command.kind === "bot.make.undo" ||
    command.kind === "grant.set" ||
    command.kind === "grant.remove"
  )
    return;
  const bots: unknown[] = [command.payload.botId];
  const tasks: unknown[] = [command.payload.taskId];
  const checkIns: unknown[] = [command.payload.checkInId];
  for (const event of events) {
    tasks.push(event.taskId);
    bots.push(event.payload.botId);
  }
  const ids = (list: unknown[]) => JSON.stringify(list.filter((id) => typeof id === "string"));
  db.prepare(
    `UPDATE bots SET client_changed = 1 WHERE client_changed = 0
       AND id IN (SELECT bot_id FROM bot_makes)
       AND (id IN (SELECT value FROM json_each(?))
         OR id IN (SELECT bot_id FROM tasks WHERE id IN (SELECT value FROM json_each(?)))
         OR id IN (SELECT bot_id FROM check_ins WHERE id IN (SELECT value FROM json_each(?))))`,
  ).run(ids(bots), ids(tasks), ids(checkIns));
}

/** Shown to the person on the failed card too, so it names the maker rather than addressing it. */
const notMain = (name: string): string =>
  `${name} makes new bots only from its main chat. To get there, choose ${name} in the sidebar, ` +
  `above its tasks, or ${name}'s row on Home on the iPhone, then ask there.`;
const NOT_ASKED =
  "You can make a bot only in a turn the person's own new message started. Tell them: " +
  '"Ask me again in a new message."';
const SETTLING = "Your own settings are being changed; try again in a moment.";
const ONE_A_TURN = "You have already made a bot in this turn; one turn makes at most one.";
export const ONE_SUGGESTED =
  "You have already suggested a bot in this turn; one turn suggests at most one. Its card is in this chat.";
const CHAIN_FULL =
  `You were made by a bot, down a chain of ${MAX_MADE_CHAIN} bots each made by the one ` +
  "before, the most there may be: you cannot make another.";
const TOO_MANY =
  `You have made ${MAX_UNUSED_MADE} bots that the person has not used yet, the most a bot may. ` +
  "The person can remove one or talk to it first.";
const NO_JOB = "A new bot needs a job: say what it is for.";
/** New bot's own limit: what is suggested opens there whole, never cut. */
const JOB_TOO_LONG = `The person reads the job before they make the bot: say it in at most ${MAX_BOT_JOB_CHARS} characters.`;
const NOTHING_TO_UNDO = "That bot has been removed already, so there is nothing to undo.";
/** A bot's name as a line shows it: one line, cut to a name's length. */
export const nameInLine = (name: string): string => cleanText(name, LINE_NAME_CHARS);
/** Why the undo of a make is refused once a person has used the bot, named as it is now. */
const usedRefusal = (name: string): string =>
  `${nameInLine(name)} has been used since it was made, so this can't be undone. Remove it instead.`;
export const BUSY = "That bot is being changed or removed. Try again in a moment.";

/** Why the bot `makerId` makes no more bots now: how deep it is, or how many wait to be used. */
export function makesNoMore(state: StateView, makerId: string): string | undefined {
  if (state.madeDepth(makerId) >= MAX_MADE_CHAIN) return CHAIN_FULL;
  return state.unusedMade(makerId) >= MAX_UNUSED_MADE ? TOO_MANY : undefined;
}

/**
 * What makes the bot of `created` one the bot `maker` made in the turn `turnId` of the task `taskId`:
 * its main chat is from the person whose words asked for it, and its line in that task, with
 * `line`'s words, is said once its folder is made or failed: never that a bot was made that wasn't.
 * What was read of a Google account in that task counts as read by the new bot.
 */
export function madeBy(
  state: StateView,
  { maker, taskId, turnId }: { maker: BotRow; taskId: string; turnId: string },
  created: Exclude<Decision, { refused: string }>,
  { line, ...words }: MadeLine,
  newId: () => string,
): Decision {
  const bot = created.events[0]?.payload.bot as Bot | undefined;
  if (bot === undefined) throw new Error("A new bot is reserved first.");
  const subscription = created.events[0]?.payload.subscription ?? bot.agent;
  const on = { ...bot, subscription: String(subscription), worksOn: null };
  if (state.googleReadIn(taskId).length > 0 && !mayUseGoogleOn(state, on)) {
    return { refused: CANT_MAKE_FROM };
  }
  const makeId = newId();
  const shown = { kind: "bot-made", botId: bot.id, name: bot.name, makeId, ...line, undone: false };
  const said: MadeLine = { ...words, line: shown };
  const made = { makeId, botId: bot.id, makerId: maker.id, taskId, turnId, messageId: newId() };
  const depth = state.madeDepth(maker.id) + 1;
  return {
    ...created,
    events: [
      ...created.events.map((event) =>
        event.kind === "task.created"
          ? { ...event, payload: { ...event.payload, ...chatOfTurn(state, turnId) } }
          : event,
      ),
      { kind: "bot.made", payload: { ...made, depth, said } },
    ],
  };
}

export const MAKE_DECIDERS: Record<string, Decider> = {
  /**
   * The tool's: a new bot with the maker's agent, model, effort, speed, permissions and rules, on the
   * subscription its agent's new bots start on when the person chose one and the maker's
   * otherwise, and the job given, with a line in the maker's task. Only from the maker's main
   * task, in a turn a client's message started, one a turn, within the chain and the ceiling.
   * `asks`: the run still asks after its maker's Ask before changes was turned off for the next one
   * (`stop-asking.ts`), and so does what it makes. In a chat that read a Google account it makes
   * nothing: it suggests the bot, by the same limits (`bot-proposal.ts`).
   */
  "bot.make"(state, command, newId) {
    const { botId, taskId, name, job } = command.payload;
    const maker = typeof botId === "string" ? state.bot(botId) : undefined;
    const task = typeof taskId === "string" ? state.task(taskId) : undefined;
    if (maker === undefined || task === undefined || task.botId !== maker.id) {
      return { refused: "That task is not yours." };
    }
    if (state.mainTask(maker.id)?.id !== task.id)
      return { refused: notMain(nameInLine(maker.name)) };
    const turn = state.runningTurn(task.id);
    if (turn === undefined || !state.sentByClient(turn.messageId)) return { refused: NOT_ASKED };
    // The settings it copies are the settled ones, never one side of a change still being made.
    if (maker.pending > 0) return { refused: SETTLING };
    if (state.madeInTurn(turn.id)) return { refused: ONE_A_TURN };
    if (suggestedIn(state, turn)) return { refused: ONE_SUGGESTED };
    const full = makesNoMore(state, maker.id);
    if (full !== undefined) return { refused: full };
    if (typeof job !== "string" || job.trim() === "") return { refused: NO_JOB };
    // Its name goes into a line in the task.
    if (typeof name === "string" && NOT_ONE_LINE.test(name)) {
      return { refused: "A bot's name is one line of text." };
    }
    // Every setting is the maker's, so no default (permissions' "ask" among them) applies; only
    // a subscription the person chose for new bots comes before the maker's.
    const { agent, model, effort, fast } = maker;
    const permissions = command.payload.asks === true ? "ask" : maker.permissions;
    const subscription = state.newBotSubscription(agent) ?? maker.subscription;
    const payload = { name, job, agent, subscription, model, effort, fast, permissions };
    // Every other bot is told a bot's job, whatever it runs on, so from such a chat it is only
    // suggested, and a person makes it. New bot is where they hear that its name is taken.
    const suggests = state.googleReadIn(task.id).length > 0;
    const create = BOT_DECIDERS["bot.create"] as Decider;
    const made$ = suggests
      ? createBot(state, { ...command, payload }, newId, true)
      : create(state, { ...command, payload }, newId);
    if ("refused" in made$) return made$;
    // Its model is the maker's, so its choice is the maker's as kept, not one made now.
    const [reserved, ...others] = made$.events;
    if (reserved === undefined) throw new Error("A new bot is reserved first.");
    const bot = reserved.payload.bot as Bot;
    if (suggests) {
      const words = cleanText(job, Infinity);
      if (words === "") return { refused: NO_JOB };
      if ([...words].length > MAX_BOT_JOB_CHARS) return { refused: JOB_TOO_LONG };
      const event = botProposed(state, task, { name: bot.name, job: words }, newId);
      return { events: [event], effects: [] };
    }
    const created = {
      ...made$,
      events: [
        {
          ...reserved,
          // Its rules, its limit, its use of the profile and View only of the Mac are the maker's:
          // a bot can't make one that may do more than it may.
          payload: {
            ...reserved.payload,
            modelSubscription: maker.modelSubscription,
            ...(maker.rules === null ? {} : { rules: maker.rules }),
            ...(maker.askFirst.length > 0 && { askFirst: maker.askFirst }),
            ...(maker.runsADay === null ? {} : { runsADay: maker.runsADay }),
            ...(maker.weekLimit === null ? {} : { weekLimit: maker.weekLimit }),
            ...(maker.usesProfile ? {} : { usesProfile: false }),
            ...(maker.macViewOnly && { macViewOnly: true }),
          },
        },
        ...others,
      ],
    };
    // What the new bot was told, for the person to see: data, never followed.
    const shown = cleanText(job, LINE_JOB_CHARS);
    const jobCut = shown !== cleanText(job, Infinity);
    const words = {
      said: `${maker.name} made ${bot.name}.`,
      failed: `${maker.name} couldn't make ${bot.name}.`,
      line: { job: shown, jobCut },
    };
    return madeBy(state, { maker, taskId: task.id, turnId: turn.id }, created, words, newId);
  },

  /**
   * Removes the bot the make `makeId` made, as `bot.remove` does, after stopping its turns; only
   * while no person has used it. Its line is marked undone when the removal is done.
   */
  "bot.make.undo"(state, command) {
    const { makeId } = command.payload;
    const make = typeof makeId === "string" ? state.botMake(makeId) : undefined;
    const row = make === undefined ? undefined : state.bot(make.botId);
    const line = make === undefined ? undefined : state.message(make.messageId)?.line;
    const undone = line?.kind === "bot-made" && line.undone;
    if (make === undefined || row === undefined || row.status === "removed" || undone) {
      return { refused: NOTHING_TO_UNDO };
    }
    if (state.usedByPerson(row.id)) return { refused: usedRefusal(row.name) };
    if (row.pending > 0 || state.botWorkWaiting(row.id)) return { refused: BUSY };
    // A turn another bot's message or its own check-in started is stopped.
    const by = deletedBy(state, command);
    return stoppingRemoval(state, row, command.at, { makeId: make.id, ...by });
  },

  /**
   * The engine's, after a client wrote one of the bot's files: a bot a bot made notes it. `skill`: the
   * one added, changed or put back from the bot's archive, whose lines lose their Undo.
   * `instructions`: it was the bot's job or instructions, which an open view reads again.
   */
  "bot.file.written"(state, command) {
    const { botId, skill, instructions } = command.payload;
    if (typeof botId !== "string") return { events: [], effects: [] };
    return {
      events: [
        ...(typeof skill === "string"
          ? settingWritten(state, ownSkillKey(botId, skill), command.id)
          : []),
        ...(state.madeDepth(botId) === 0 ? [] : [{ kind: "bot.touched", payload: { botId } }]),
        ...(instructions === true
          ? [{ kind: "bot.instructions.written", payload: { botId } }]
          : []),
      ],
      effects: [],
    };
  },
};

/**
 * The line of the make that made `botId`, as its creation settles `ready` or failed, after the
 * messages `before` in the same write; nothing for a bot no bot made, or once it said it was made.
 * A failure says so in a message of its own, so a bot found made later still gets its line.
 */
export function madeLine(
  state: StateView,
  botId: string,
  ready: boolean,
  newId: () => string,
  before: NewEvent[] = [],
): NewEvent[] {
  const make = state.unsaidMake(botId);
  if (make === undefined || state.task(make.taskId) === undefined) return [];
  const { taskId, said } = make;
  const messageId = ready ? make.messageId : newId();
  const ordinals = before
    .filter((event) => event.kind === "message.sent" && event.taskId === taskId)
    .map((event) => Number(event.payload.ordinal));
  const ordinal = Math.max(state.messages(taskId).at(-1)?.ordinal ?? 0, ...ordinals) + 1;
  const text = ready ? said.said : said.failed;
  const payload = { messageId, role: "system", text, status: "whole", ordinal };
  return [
    {
      kind: "message.sent",
      taskId,
      payload: ready ? { ...payload, line: said.line } : payload,
    },
  ];
}

export const MAKE_PROJECTORS: Record<string, Projector> = {
  "bot.made"(db, event) {
    const { makeId, botId, makerId, taskId, turnId, messageId, depth, said } = event.payload;
    markGoogleRead(db, String(botId), googleReadIn(db, String(taskId)));
    db.prepare(
      `INSERT INTO bot_makes (id, bot_id, maker_id, task_id, turn_id, message_id, depth, line_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      String(makeId),
      String(botId),
      String(makerId),
      String(taskId),
      String(turnId),
      String(messageId),
      Number(depth),
      JSON.stringify(said),
    );
  },
  "bot.make.undone"(db, event) {
    db.prepare(
      `UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true'))
       WHERE id = (SELECT message_id FROM bot_makes WHERE id = ?)`,
    ).run(String(event.payload.makeId));
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
  "bot.proposal.receipt": receiptProjector,
  "bot.touched"(db, event) {
    db.prepare("UPDATE bots SET client_changed = 1 WHERE id = ?").run(String(event.payload.botId));
  },
  "bot.instructions.written"(db, event) {
    db.prepare("UPDATE bots SET instructions_rev = instructions_rev + 1 WHERE id = ?").run(
      String(event.payload.botId),
    );
  },
};
