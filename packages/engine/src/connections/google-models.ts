// Which bots may use a connected Google account: only those on some models (`mayUseGoogle`). What a
// bot read stays in its chats, its memory and its files and goes to its model with every later
// message, so a bot that has read an account keeps a mark for good, and from then on runs only on
// those models. The mark says what it read. It outlives the account and the bot's access.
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
import type { Command, StateView, Turn } from "../types.ts";
import { AGENT_NAMES, isKnown, type ShellBot } from "../wire/frames.ts";

/** What a bot has read of a Google account, in the order the words name it. */
const READS = ["mail", "calendar"] as const;
export type GoogleRead = (typeof READS)[number];
export const isGoogleReads = (value: unknown): value is GoogleRead[] =>
  Array.isArray(value) &&
  value.every((each) => READS.includes(each)) &&
  new Set(value).size === value.length;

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

const readWords = (read: readonly GoogleRead[]): string => `your ${read.join(" and ")}`;

/**
 * Why a model that may not use a Google account can't be chosen for the bot, whichever it is: it has
 * read one, or its access to one is on. Undefined for every other bot, which may choose any. With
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
    const way = whole === undefined ? "Make a new bot for it." : `To use ${whole}, make a new bot.`;
    return `${name} has read ${readWords(read)}, and ${why} ${way}`;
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
  const why = state.team() ? bot : `${bot} has read ${readWords(read)}, so it`;
  return `${why} can't run on ${named ?? nameOf(agent)}. Choose another ${change}.`;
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
