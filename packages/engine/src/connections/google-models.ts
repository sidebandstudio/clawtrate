// Which bots may use a connected Google account: only those on some models (`mayUseGoogle`). What a
// bot read stays in its chats, its memory and its files and goes to its model with every later
// message, so a bot that may have seen an account keeps a mark for good, and from then on runs only on
// those models. The mark says what it may have seen. It outlives the account and the bot's access.
import type { DatabaseSync } from "node:sqlite";
import {
  closedToGoogle,
  entryFor,
  mayUseGoogle,
  noModelMayUseGoogle,
  type KeptModel,
} from "../agents/models.ts";
import { AGENTS } from "../bots/bot.ts";
import type { BotRow } from "../bots/record.ts";
import { accountsClosedTo } from "../devices/accounts.ts";
import { readMeta, writeMeta } from "../schema.ts";
import type { ToolContext } from "../tools/tool.ts";
import type { Command, StateView, StoredEvent, Turn } from "../types.ts";
import { AGENT_NAMES, isKnown, type ShellBot } from "../wire/frames.ts";

/** What a bot may have seen of a Google account, in the order the words name it. */
const READS = ["mail", "calendar"] as const;
export type GoogleRead = (typeof READS)[number];
export const isGoogleReads = (value: unknown): value is GoogleRead[] =>
  Array.isArray(value) &&
  value.every((each) => READS.includes(each)) &&
  new Set(value).size === value.length;

export const googleReadKey = (botId: string): string => `google-read:${botId}`;
const READ_IN = "google-read-in:";
const readInKey = (id: string): string => READ_IN + id;

function readsAt(db: DatabaseSync, key: string): GoogleRead[] {
  const kept = readMeta(db, key)?.split(",") ?? [];
  return READS.filter((each) => kept.includes(each));
}

/** Adds to a mark, never taking anything off it. */
function addReads(db: DatabaseSync, key: string, read: readonly unknown[]): void {
  const was = readsAt(db, key);
  const now = READS.filter((each) => was.includes(each) || read.includes(each));
  if (now.length > was.length) writeMeta(db, key, now.join(","));
}

export const googleReads = (db: DatabaseSync, botId: string): GoogleRead[] =>
  readsAt(db, googleReadKey(botId));

export const markGoogleRead = (db: DatabaseSync, botId: string, read: readonly unknown[]): void =>
  addReads(db, googleReadKey(botId), read);

/**
 * What was read of a Google account in the chat `id`, or came into it from a chat with that mark. A
 * routine has one too: what had been read in the chat its bot made it in, or gave it new words in, or
 * that a file it keeps is from.
 */
export const googleReadIn = (db: DatabaseSync, id: string): GoogleRead[] =>
  readsAt(db, readInKey(id));

/** Each chat and routine with a mark. */
export const googleReadAll = (db: DatabaseSync): string[] =>
  db
    .prepare("SELECT substr(key, ?) AS id FROM meta WHERE substr(key, 1, ?) = ?")
    .all(READ_IN.length + 1, READ_IN.length, READ_IN)
    .map((row) => String(row.id));

/** Marks the chat or routine for good, and the bot whose it is with it. */
export function markGoogleReadIn(db: DatabaseSync, id: string, read: readonly unknown[]): void {
  if (read.length === 0) return;
  addReads(db, readInKey(id), read);
  const whose = db
    .prepare(
      "SELECT bot_id FROM tasks WHERE id = ?1 UNION SELECT bot_id FROM check_ins WHERE id = ?1",
    )
    .get(id);
  if (whose !== undefined) markGoogleRead(db, String(whose.bot_id), read);
}

/** Something of the chat or routine `from` is now in `to`: what was read there counts as read here. */
export function passGoogleRead(db: DatabaseSync, from: unknown, to: string | null): void {
  if (typeof from === "string" && to !== null && from !== to)
    markGoogleReadIn(db, to, googleReadIn(db, from));
}

/** `passGoogleRead` for each one an event names (`googleFrom`), into `to`, by default its chat. */
export function passNamedReads(
  db: DatabaseSync,
  { taskId, payload }: StoredEvent,
  to: string | null = taskId,
): void {
  for (const from of (payload.googleFrom ?? []) as string[]) passGoogleRead(db, from, to);
}

/** For a chat or routine deleted for good. */
export const forgetGoogleReadIn = (db: DatabaseSync, id: string): void =>
  void db.prepare("DELETE FROM meta WHERE key = ?").run(readInKey(id));

/** For a bot deleted for good: one made later under its id has read nothing. */
export const forgetGoogleRead = (db: DatabaseSync, botId: string): void =>
  void db.prepare("DELETE FROM meta WHERE key = ?").run(googleReadKey(botId));

const CHATS_MARKED = "google-read-chats-marked";

/**
 * At a start: each bot the access log holds a finished read of has the mark, also for one from
 * before there was any. The log names a bot by when it was made too, so never one that had its id.
 * It names no chat, so once, for reads from before chats were marked, each chat of such a bot with a
 * run that used an account is marked, and each routine made in one.
 */
export function markLoggedReads(db: DatabaseSync): void {
  const chatsMarked = readMeta(db, CHATS_MARKED) !== undefined;
  const used = db.prepare(`SELECT DISTINCT turns.task_id FROM turns
    JOIN tasks ON tasks.id = turns.task_id WHERE tasks.bot_id = ? AND turns.used_account = 1`);
  const rows = db
    .prepare(`SELECT DISTINCT l.bot_id, l.capability FROM connection_log l
      JOIN bots b ON b.id = l.bot_id AND b.bot_sequence = l.bot_sequence
      WHERE l.outcome = 'ok' AND l.capability IN ('read', 'calendar-read')`)
    .all();
  for (const row of rows) {
    const read = [row.capability === "read" ? "mail" : "calendar"];
    markGoogleRead(db, String(row.bot_id), read);
    if (chatsMarked) continue;
    for (const { task_id: taskId } of used.all(String(row.bot_id))) {
      markGoogleReadIn(db, String(taskId), read);
    }
  }
  if (chatsMarked) return;
  for (const { id, started_by_task: from } of db
    .prepare("SELECT id, started_by_task FROM check_ins")
    .all()) {
    passGoogleRead(db, from, String(id));
  }
  writeMeta(db, CHATS_MARKED, 1);
}

/** What a bot runs on, or would. */
export type RunsOn = Pick<BotRow, "agent" | "subscription" | "model" | "worksOn">;

/** The list it runs by: its subscription's own, else its agent's; on another computer, the one there. */
function modelsFor(state: StateView, { agent, subscription, worksOn }: RunsOn) {
  if (worksOn !== null) return state.modelsThere(worksOn, agent) ?? null;
  const stored =
    state.subscriptionState(subscription)?.models ?? state.subscriptionState(agent)?.models;
  return stored == null ? null : (JSON.parse(stored) as KeptModel[]);
}

// Most bots may whatever their list says, which is then not read.
export const mayUseGoogleOn = (state: StateView, on: RunsOn): boolean =>
  mayUseGoogle(on.agent, on.model, null) || mayUseGoogle(on.agent, on.model, modelsFor(state, on));

const nameOf = (agent: string): string => (isKnown(agent) ? AGENT_NAMES[agent] : agent);

/** Where a bot can't use an account and why: on its model, or on an agent that is closed as a whole. */
const onWhat = (agent?: string): string =>
  agent !== undefined && closedToGoogle(agent)
    ? `on ${nameOf(agent)}. ${nameOf(agent)} may use chats to improve its AI.`
    : "on this model. Its maker may use chats to improve its AI.";

/** Why access isn't turned on for the bot, on what it runs on. */
export const cantUseGoogle = ({ name, agent }: Pick<BotRow, "name" | "agent">): string =>
  `${name} can't use your Google account ${onWhat(agent)}`;

/** The same to the bot itself, as it calls a tool. It names no account. */
export const botCantUseGoogle = (agent?: string): string =>
  `You can't use a Google account ${onWhat(agent)}`;

/** To the bot, one of whose other chats runs on a model that may not (`runsMayUseGoogle`). */
export const RUNS_ELSEWHERE =
  "Another of your chats is running on a model that can't use a Google account. Try again when it has finished.";

const readWords = (read: readonly GoogleRead[]): string =>
  `your ${read.map((item) => (item === "mail" ? "Gmail" : item)).join(" and ")}`;

/**
 * Why a model that may not use a Google account can't be chosen for the bot, whichever it is: it may
 * have seen one, or its access to one is on. Undefined for every other bot, which may choose any. With
 * `agent`, one that is closed as a whole (`closedToGoogle`), why that agent can't. `closed`: for
 * someone the accounts are closed to, who is told only that it can't, and who can see why.
 */
export function heldToGoogleModels(
  state: StateView,
  { id, name }: Pick<BotRow, "id" | "name">,
  agent?: string,
  closed = false,
): string | undefined {
  const whole = agent === undefined ? undefined : nameOf(agent);
  const read = state.googleReads(id);
  if (closed && (read.length > 0 || state.googleAccessOn(id)))
    return `${name} can't run on ${whole ?? "this model"}. ${state.ownerName() ?? "The owner"} can see why.`;
  if (read.length > 0) {
    const why = `${whole ?? "this model's maker"} may use chats to improve its AI.`;
    const way = `To use ${whole ?? "this model"}, make a new bot.`;
    return `${name} may have seen ${readWords(read)}, and ${why} ${way}`;
  }
  return state.googleAccessOn(id)
    ? `Turn off ${name}'s Google access first. ${whole ?? "This model's maker"} may use chats to improve its AI.`
    : undefined;
}

/**
 * Why the choice `to` is refused for the bot `row`, which now runs on `was`, in words for who sent
 * it; undefined when it is taken. One that changes nothing of what it runs on is always taken, and
 * so is what a bot still landing here comes with: its runs are held as they start.
 */
export function googleChoiceRefused(
  state: StateView,
  { from }: Pick<Command, "from">,
  row: BotRow,
  to: RunsOn,
  was: RunsOn = row,
): string | undefined {
  if (row.arriving) return undefined;
  const same =
    to.agent === was.agent &&
    to.subscription === was.subscription &&
    to.model === was.model &&
    to.worksOn === was.worksOn;
  if (same || mayUseGoogleOn(state, to)) return undefined;
  // With a team, what a bot chooses for itself is read by whoever is in its chat.
  const closed = accountsClosedTo(state, { owner: from?.owner === true });
  return heldToGoogleModels(state, row, closedToGoogle(to.agent) ? to.agent : undefined, closed);
}

/**
 * What the shell says of it for a bot (`ShellBot`): `accounts` for a viewer that sees the accounts,
 * `closed` for one they are closed to.
 */
export function shownGoogle(
  state: StateView,
  bot: RunsOn & Pick<BotRow, "id" | "name">,
  { accounts, closed }: { accounts: boolean; closed: boolean },
): ShellBot["google"] {
  const choice = heldToGoogleModels(state, bot, undefined, closed);
  const access = accounts && !mayUseGoogleOn(state, bot) ? cantUseGoogle(bot) : undefined;
  if (choice === undefined && access === undefined) return undefined;
  const agents = Object.fromEntries(
    AGENTS.filter(closedToGoogle).map((agent) => [
      agent,
      heldToGoogleModels(state, bot, agent, closed)!,
    ]),
  );
  return {
    ...(choice !== undefined && { choice, agents }),
    ...(access !== undefined && { access }),
  };
}

/**
 * Why a run of the bot doesn't start on `model`, `models` being the list it runs by. Everyone who
 * can open the chat reads it: with a team it says nothing of an account.
 */
export function googleRunRefused(
  state: StateView,
  botId: string,
  agent: string,
  model: string | undefined,
  models: readonly KeptModel[] | null,
): string | undefined {
  if (mayUseGoogle(agent, model, models)) return undefined;
  const read = state.googleReads(botId);
  if (read.length === 0) return undefined;
  // Where the agent has models that may, the one it runs on is what to change.
  const named = agent === "opencode" ? (entryFor(models, model)?.name ?? model) : undefined;
  const change = noModelMayUseGoogle(agent, models) ? "subscription" : "model";
  const bot = state.bot(botId)?.name ?? "This bot";
  const why = state.team() ? bot : `${bot} may have seen ${readWords(read)}, so it`;
  return `${why} can't run on ${named ?? nameOf(agent)}. Choose another ${change}.`;
}

/**
 * `googleRunRefused` before there is a run: on what the bot is set to now, in the chat `taskId` where
 * it has one of its own to run in.
 */
export function googleStartRefused(
  state: StateView,
  botId: string,
  taskId: string | null = null,
): string | undefined {
  const row = state.bot(botId);
  if (row === undefined) return undefined;
  const model = (taskId === null ? undefined : state.task(taskId)?.model) ?? row.model;
  return googleRunRefused(state, botId, row.agent, model ?? undefined, modelsFor(state, row));
}

/** What a turn began on, whatever its bot is set to since; undefined for a subscription now gone. */
function beganOn(state: StateView, row: BotRow, turn: Turn): RunsOn | undefined {
  const subscription = turn.subscriptionId ?? row.subscription;
  const agent = state.subscription(subscription)?.agent;
  if (agent === undefined) return undefined;
  return { agent, subscription, model: turn.model ?? null, worksOn: turn.worksOn ?? null };
}

/**
 * Whether every run of the bot under way does, in whichever chat. While one doesn't, the bot reads
 * no account: what it read would be in the files that run can open. None begins there afterwards.
 */
export function runsMayUseGoogle(state: StateView, botId: string): boolean {
  const row = state.bot(botId);
  if (row === undefined) return false;
  return state.runningTurnsOf(botId).every((turn) => {
    const on = beganOn(state, row, turn);
    return on !== undefined && mayUseGoogleOn(state, on);
  });
}

/** The chat of the bot's own that something would go to, and the running turn it would be given to. */
type Into = { taskId?: string | undefined; turnId?: string | undefined };

/**
 * Whether the bot is given nothing read of a Google account now: it runs on a model that may not use
 * one, also where only that chat does, or has a run under way on one (`runsMayUseGoogle`).
 */
function givenNoGoogle(state: StateView, botId: string, { taskId, turnId }: Into): boolean {
  const row = state.bot(botId);
  if (row === undefined) return true;
  const model = (taskId === undefined ? undefined : state.task(taskId)?.model) ?? row.model;
  if (!mayUseGoogleOn(state, { ...row, model })) return true;
  if (turnId !== undefined && googleCallRefused(state, botId, [turnId]) !== undefined) return true;
  return !runsMayUseGoogle(state, botId);
}

const isOf = (state: StateView, id: string, botId: string): boolean =>
  (state.task(id) ?? state.checkIn(id))?.botId === botId;

/**
 * Whether what is in the chat `from` is kept from the bot: the chat may have seen an account
 * and the bot is given nothing of that. A bot's own chats are never kept from it, as a marked bot
 * is held to those models itself.
 */
export const keptFromBot = (state: StateView, from: string, botId: string, into: Into = {}) =>
  state.googleReadIn(from).length > 0 &&
  !isOf(state, from, botId) &&
  givenNoGoogle(state, botId, into);

/** Every chat and routine that is kept from the bot (`keptFromBot`), with what the bot is asked once. */
export function allKeptFrom(state: StateView, botId: string, into: Into): string[] {
  const marked = state.googleReadAll().filter((id) => !isOf(state, id, botId));
  return marked.length > 0 && givenNoGoogle(state, botId, into) ? marked : [];
}

/**
 * The bot whose chat, the first of `chats`, is kept from the call: it would give its turn what is
 * in them. Undefined when the call may.
 */
export function keptFromCall(
  { record, botId, taskId, turnId }: Pick<ToolContext, "record" | "botId" | "taskId" | "turnId">,
  chats: readonly string[],
): string | undefined {
  return record.view((state) => {
    const from = chats.find((id) => keptFromBot(state, id, botId, { taskId, turnId }));
    return from && (state.bot(state.task(from)?.botId ?? "")?.name ?? "That bot");
  });
}

/** Those of the chats and routines with a mark, each once. */
export const googleReadOnly = (state: StateView, ids: readonly string[]): string[] =>
  [...new Set(ids)].filter((id) => state.googleReadIn(id).length > 0);

// What a bot in the middle is told, who tells the person in its own words. With a team another
// person's bot may read it: never whose account, nor what was read.
const MAY_HAVE_SEEN = "This chat may have seen a Google account, ";

export const notSentTo = (name: string): string =>
  `${MAY_HAVE_SEEN}and ${name} runs on a model that can't use one. Nothing was sent.`;

const KEPT = "it may have seen a Google account, and you run on a model that can't use one.";
export const cantPassOn = (name: string): string => `${name} can't pass on its answer: ${KEPT}`;
/**
 * The same as a message in the chat of the bot `to`, which everyone who can open that chat reads:
 * with a team it says nothing of an account.
 */
export const cantPassOnTo = (name: string, to: string, team: boolean): string =>
  `${name} can't pass on its answer to ${to}` +
  (team
    ? "."
    : `: it may have seen a Google account, and ${to} runs on a model that can't use one.`);
export const cantBeGiven = (name: string): string =>
  `${name} wrote something you can't be given: ${KEPT}`;

export const NOT_IN_TEAM = `${MAY_HAVE_SEEN}so nothing from it goes into a bot team. Propose the team in a new chat.`;
export const CANT_MAKE_FROM = `${MAY_HAVE_SEEN}so a bot made from it needs a model that can use one.`;
export const NOT_IN_PROFILE = `${MAY_HAVE_SEEN}so nothing from it goes into what every bot is told about the person.`;
export const NOT_IN_JOB = `${MAY_HAVE_SEEN}so nothing from it goes into what other bots are told about you.`;
export const NOT_IN_T3_CODE = `${MAY_HAVE_SEEN}so nothing from it can be written in T3 Code, whose threads can run on any model.`;

/**
 * Why a call made in `turnIds` can't use a Google account, by the model each of them began on; with
 * none, by what the bot is set to. Undefined when it can.
 */
export function googleCallRefused(
  state: StateView,
  botId: string,
  turnIds: readonly (string | undefined)[],
): string | undefined {
  const row = state.bot(botId);
  if (row === undefined) return botCantUseGoogle();
  const turns = turnIds.flatMap((id) => (id === undefined ? [] : (state.turn(id) ?? [])));
  for (const on of turns.length === 0 ? [row] : turns.map((turn) => beganOn(state, row, turn))) {
    if (on === undefined || !mayUseGoogleOn(state, on)) return botCantUseGoogle(on?.agent);
  }
  return undefined;
}
