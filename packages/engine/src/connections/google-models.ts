// Which bots may use a connected Google account: only those on some models (`mayUseGoogle`). What a
// bot read stays in its chats, its memory and its files and goes to its model with every later
// message, so a bot that has read an account keeps a mark for good, and from then on runs only on
// those models. The mark says what it read. It outlives the account and the bot's access.
import type { DatabaseSync } from "node:sqlite";
import { entryFor, mayUseGoogle, type KeptModel } from "../agents/models.ts";
import type { BotRow } from "../bots/record.ts";
import { readMeta, writeMeta } from "../schema.ts";
import type { StateView } from "../types.ts";
import { AGENT_NAMES, isKnown, type ShellBot } from "../wire/frames.ts";

/** What a bot has read of a Google account, in the order the words name it. */
const READS = ["mail", "calendar"] as const;
export type GoogleRead = (typeof READS)[number];

export const googleReadKey = (botId: string): string => `google-read:${botId}`;

export function googleReads(db: DatabaseSync, botId: string): GoogleRead[] {
  const kept = readMeta(db, googleReadKey(botId))?.split(",") ?? [];
  return READS.filter((each) => kept.includes(each));
}

/** Adds to the bot's mark, never taking anything off it. */
export function markGoogleRead(db: DatabaseSync, botId: string, read: readonly unknown[]): void {
  const was = googleReads(db, botId);
  const now = READS.filter((each) => was.includes(each) || read.includes(each));
  if (now.length > was.length) writeMeta(db, googleReadKey(botId), now.join(","));
}

/** For a bot deleted for good: one made later under its id has read nothing. */
export const forgetGoogleRead = (db: DatabaseSync, botId: string): void =>
  void db.prepare("DELETE FROM meta WHERE key = ?").run(googleReadKey(botId));

/**
 * At a start: each bot the access log holds a finished read of has the mark, also for one from
 * before there was any. The log names a bot by when it was made too, so never one that had its id.
 */
export function markLoggedReads(db: DatabaseSync): void {
  const rows = db
    .prepare(`SELECT DISTINCT l.bot_id, l.capability FROM connection_log l
      JOIN bots b ON b.id = l.bot_id AND b.bot_sequence = l.bot_sequence
      WHERE l.outcome = 'ok' AND l.capability IN ('read', 'calendar-read')`)
    .all();
  for (const row of rows) {
    markGoogleRead(db, String(row.bot_id), [row.capability === "read" ? "mail" : "calendar"]);
  }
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

/** Why access isn't turned on for the bot `name` on its model. */
export const cantUseGoogle = (name: string): string =>
  `${name} can't use your Google account on this model. Its maker may use chats to improve its AI.`;

/** The same to the bot itself, as it calls a tool. It names no account. */
export const CANT_USE_GOOGLE =
  "You can't use a Google account on this model. Its maker may use chats to improve its AI.";

const readWords = (read: readonly GoogleRead[]): string => `your ${read.join(" and ")}`;

/**
 * Why a model that may not use a Google account can't be chosen for the bot, whichever it is: it has
 * read one, or its access to one is on. Undefined for every other bot, which may choose any.
 */
export function heldToGoogleModels(
  state: StateView,
  { id, name }: Pick<BotRow, "id" | "name">,
): string | undefined {
  const read = state.googleReads(id);
  if (read.length > 0)
    return `${name} has read ${readWords(read)}, and this model's maker may use chats to improve its AI. Make a new bot for it.`;
  return state.googleAccessOn(id)
    ? `Turn off ${name}'s Google access first. This model's maker may use chats to improve its AI.`
    : undefined;
}

/**
 * Why the choice `to` is refused for the bot `row`, which now runs on `was`; undefined when it is
 * taken. One that changes nothing of what it runs on is always taken, and so is what a bot still
 * landing here comes with: its runs are held as they start.
 */
export function googleChoiceRefused(
  state: StateView,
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
  return same || mayUseGoogleOn(state, to) ? undefined : heldToGoogleModels(state, row);
}

/** What the shell says of it for a bot, `accounts` for a viewer that sees the accounts (`ShellBot`). */
export function shownGoogle(
  state: StateView,
  bot: RunsOn & Pick<BotRow, "id" | "name">,
  accounts: boolean,
): ShellBot["google"] {
  const choice = heldToGoogleModels(state, bot);
  const access = accounts && !mayUseGoogleOn(state, bot) ? cantUseGoogle(bot.name) : undefined;
  if (choice === undefined && access === undefined) return undefined;
  return { ...(choice !== undefined && { choice }), ...(access !== undefined && { access }) };
}

/** Why a run of the bot doesn't start on `model`, `models` being the list it runs by. */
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
  const on = named ?? (isKnown(agent) ? AGENT_NAMES[agent] : agent);
  const bot = state.bot(botId)?.name ?? "This bot";
  return `${bot} has read ${readWords(read)}, so it can't run on ${on}. Choose another model.`;
}

/**
 * Whether every turn of `turnIds` runs on a model that may use a Google account, by what each began
 * on and never by what its bot is set to since. With none, by what the bot is set to.
 */
export function turnsMayUseGoogle(
  state: StateView,
  botId: string,
  turnIds: readonly (string | undefined)[],
): boolean {
  const row = state.bot(botId);
  if (row === undefined) return false;
  const turns = turnIds.flatMap((id) => (id === undefined ? [] : (state.turn(id) ?? [])));
  if (turns.length === 0) return mayUseGoogleOn(state, row);
  return turns.every((turn) => {
    const subscription = turn.subscriptionId ?? row.subscription;
    const agent = state.subscription(subscription)?.agent;
    if (agent === undefined) return false;
    const model = turn.model ?? null;
    return mayUseGoogleOn(state, { agent, subscription, model, worksOn: turn.worksOn ?? null });
  });
}
