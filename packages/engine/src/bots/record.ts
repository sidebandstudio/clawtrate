// The list of bots in the record. A command changes a row in its transaction and queues the file
// work; the work's report (`bot.settle`) settles the row. The row holds the bot's settings: a
// command that names one sets it in its own commit, and the write of `bot.json` that follows only
// catches the file up, writing the bot as the row has it when it runs; a failed write never changes
// the row. A new bot is `creating` until its folder is made, a new name or picture shows once it is
// written, and a change to `bot.json` is counted in `pending` until it is written.
import { settingRefusal } from "../setting-refusal.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  type AllowedAction,
  type ReadScope,
  askKindOf,
  ASKS_HELD,
  isAboutOffers,
  type BotRules,
  checkAllowed,
  checkAskFirst,
  checkRules,
  freeModelLine,
  fromHome,
  isRulePattern,
  isServerForm,
  leftToAsk,
  notAsked,
  RULES_ENFORCED,
  ruleStatuses,
  sameAllowed,
  TOOLS_MAX,
} from "@clawtrate/agents";
import { PICTURE_REFUSED } from "@clawtrate/core";
import { forgetBotChat, keepOthersFiles } from "../chat/tables.ts";
import { botChanged, endRoutineLanding } from "../checkins/state.ts";
import { forgetCommandsOf } from "./agent-commands.ts";
import { deletedBy, forgetDeleted, forgetEnded, keepEnded } from "./deleted.ts";
import { forgetFolderHeld, keepFolderHeld } from "./folder-held.ts";
import { closedByChange } from "./stop-asking.ts";
import { unsaidApps } from "./unsaid-apps.ts";
import { leaveBotApps } from "../apps/apps.ts";
import { leaveBotTeams } from "./teams.ts";
import { type CantAskYet, notYetLine, tooOldToAskLine } from "./ask-words.ts";
import { askRefused, type AskingBot } from "./can-ask.ts";
import { withEdit } from "./edit.ts";
import { cancelTaskEffects } from "../effects.ts";
import { SETTING_CHANGE_CHANGED_SINCE, settingKey, settingWritten } from "../setting-written.ts";
import { asksFirstWritten } from "./ask-first.ts";
import { readMeta, writeMeta } from "../schema.ts";
import { stmt } from "../statements.ts";
import { firstBot } from "../tasks/first-suggestions.ts";
import { mainTaskCreated } from "../tasks/main.ts";
import { unseenMessages } from "../tasks/new-messages.ts";
import type {
  Command,
  Decider,
  Decision,
  NewEffect,
  NewEvent,
  Payload,
  Projector,
  StateView,
  StoredEvent,
} from "../types.ts";
import {
  AGENTS,
  botJson,
  checkClosedTo,
  checkFast,
  checkLabel,
  checkName,
  NOT_ONE_LINE,
  checkOneOf,
  checkPicture,
  checkSetting,
  folderFor,
  numberedName,
  parseBot,
  BOT_CREATE_CONTENT_MAX_BYTES,
  PERMISSIONS,
  PICTURE_MAX_BASE64,
  REMOTE_TURNS_OFF,
  type Bot,
  type BotAgent,
  type BotClosedTo,
  type BotPermissions,
  type BotPicture,
  type PictureInput,
  withClosedTo,
  withLabel,
} from "./bot.ts";
import {
  BOT_CONTENT_TOO_LARGE,
  BOT_EFFORT_CHANGED,
  BOT_REPLACED,
  BOT_LABEL_CHANGED,
  BOT_NAME_CHANGED,
  BOT_REMOVED,
  NO_SUCH_BOT,
  missingFolderWords,
  CHOICE_REQUIRED,
  isKnown,
  isOffered,
  AGENT_NAMES,
  NOT_OFFERED_LINE,
  RUNS_A_DAY_MAX,
  WEEK_TOKENS_MAX,
  WEEK_TOKENS_MIN,
  type WeekLimitAsked,
  type BotFailure,
  type BotPurged,
  type BotStatus,
  type CanAsk,
  type RunsOnLine,
  type ShellBot,
  type SettingChange,
} from "../wire/frames.ts";
import { asMessage, BotError, isDeviceName } from "./files.ts";
import { checkInstructions, checkSoul, SOUL_IS_JOB } from "./index.ts";
import { REPORT_ID_PREFIX } from "../worker.ts";
import { shownList, type KeptModel } from "../agents/models.ts";
import { effortRefused, EFFORT_NOT_OFFERED } from "./effort.ts";
import { importChoice, isHere } from "./reviewed.ts";
import {
  forgetGoogleRead,
  forgetGoogleReadIn,
  googleChoiceRefused,
  googleReads,
  markGoogleRead,
} from "../connections/google-models.ts";
import { ownPartOf, subscriptionName } from "../subscriptions/record.ts";
import { botProposalReceipt, botProposalSettled, botProposalUnfit } from "./bot-proposal.ts";
import { madeLine, nameInLine } from "./make.ts";
import type { GivenReference } from "./references.ts";
import type { FolderGone } from "./trash.ts";
import {
  asksWithoutText,
  goneHandoffs,
  needsSubscription,
  STILL_ARRIVING,
  stopTeamWorkOnDelete,
  neverBegan,
  stopTurn,
} from "../turns/commands.ts";
import { cancelRetriesForMove } from "../turns/retry.ts";
import { isRunsADay } from "../turns/run-limit.ts";
import { dropHeldIn } from "../turns/state.ts";
import {
  countsTokens,
  isWeekLimitAsked,
  shownWeekLimit,
  WEEK_LIMIT_NOT_HELD,
  weekLimitKept,
  WEEK_OVER,
  type KeptWeekLimit,
} from "../turns/week-limit.ts";
import { forgetRunsBot } from "../turns/use.ts";
import { forgetLibraryBot } from "../library/forget.ts";

export type { BotFailure, BotStatus, ShellBot };

export interface BotRow {
  botSequence: number;
  id: string;
  name: string;
  /** The line under its name; null when it has none. */
  label: string | null;
  picture: BotPicture | null;
  agent: BotAgent;
  model: string | null;
  /** The subscription `model` was chosen under; null with no model, or one chosen before it was kept. */
  modelSubscription: string | null;
  effort: string | null;
  fast: boolean;
  permissions: BotPermissions;
  canUseMac: boolean;
  /** It may only look at this Mac (`bots/mac-level.ts`). */
  macViewOnly: boolean;
  /** The bot's own change to View only that its Undo can still put back. */
  macLevelChange: string | null;
  /** Whether the person's profile goes into its turns. */
  usesProfile: boolean;
  /** The other bots it takes no new task from; null when everyone may message it. */
  closedTo: BotClosedTo | null;
  /** How many runs it may have in a day (`turns/run-limit.ts`); null for no limit. */
  runsADay: number | null;
  /** Its weekly limit in tokens as kept (`turns/week-limit.ts`); null for none. */
  weekLimit: KeptWeekLimit | null;
  /**
   * When its main chat was last told it reached its weekly limit and at what number, the same for
   * a repeating routine skipped there, and when that a run of it wasn't counted: each is said once
   * a week.
   */
  weekTold: {
    at: number | null;
    tokens: number | null;
    skippedAt: number | null;
    skippedTokens: number | null;
    uncountedAt: number | null;
  };
  /** What the engine stops it from doing; null when it has no rules. */
  rules: BotRules | null;
  /** The tools it asks about before each use (`checkAskFirst`); none for most. */
  askFirst: string[];
  /** What it does without asking, as a person answered "Always allow"; the rules still win. */
  allowed: AllowedAction[];
  /** When each of `allowed` was allowed, in its order; null where the record can't say. */
  allowedAt: (number | null)[];
  /** The agent programs told "always" themselves, by an app from before; none for most. */
  keptAlways: string[];
  /** The tools a session of its agent last said it has, under that agent; null before any said. */
  tools: BotTools | null;
  /** The subscription it runs on; its agent's default unless one is named. */
  subscription: string;
  createdAt: number;
  status: BotStatus;
  /** A missing folder stays missing until a check or a write confirms its return. */
  failure: BotFailure | null;
  /** Where its missing folder should be, as it is shown (`fromHome`): never a path to open. */
  missingFolder?: string;
  /** The bot's entry in `.removed` while it is removed; null when it had no folder to move. */
  removedEntry: string | null;
  /** Changes to `bot.json` asked for whose file work has not settled yet. */
  pending: number;
  /** Who gave the bot its name by its last rename: a person, or the bot itself; null before one. */
  nameBy: "person" | "bot" | null;
  /** The name before the last rename, while `bot.rename.undo` can put it back. */
  previousName: string | null;
  /** The command id of the last rename: what `bot.rename.undo` names. */
  renameId: string | null;
  /** Goes up each time the list of what its agent offers by name changes. */
  commandsRev: number;
  /** Goes up each time its picture changes. */
  pictureRev: number;
  /** Goes up each time it changes its own job or instructions from its chat, or that is undone. */
  instructionsRev: number;
  /** The machine bots work on that it works on, by its session's id; null for this engine's own. */
  worksOn: string | null;
  /**
   * Whether the person chose what it runs on here: false only for one that came here from a machine,
   * or a copy of one, which starts no work until one is chosen.
   */
  subscriptionChosen: boolean;
  /** Dropped here by a move whose home hasn't confirmed it arrived: moving it again finishes it. */
  arrivalUnconfirmed: boolean;
  /** Made to arrive here by a machine's move: that machine sends nothing more of it. */
  arrived: boolean;
  /** Made here by a machine's move that can still end: it starts no work until it arrives. */
  arriving: boolean;
  /**
   * The join a move of it went to: kept once the home holds some of it, and with its drop. Null for
   * one never moved and an older drop with no join kept, empty when no join can confirm that drop.
   */
  arrivalJoin: string | null;
}

/** A folder found at startup holds its id until the record accepts or rejects it. */
type FolderChecks = Map<string, { id: string; name: string; done: Promise<void | "unchecked"> }>;
const starting = new WeakMap<DatabaseSync, FolderChecks>();

export interface BotView {
  folderChecks: FolderChecks;
  bot(id: string): BotRow | undefined;
  bots(): BotRow[];
  /** The bot's own folder on this computer; undefined where the record isn't told where they are. */
  botFolder(id: string): string | undefined;
  wasPurged(id: string): boolean;
  /** The machine a bot still arriving comes from, by its session's id; undefined for any other. */
  arrivingFrom(id: string): string | undefined;
  /** Whether file work queued for the bot has not settled yet. */
  botWorkWaiting(id: string, kind?: string): boolean;
  /** The bots whose file work under way gives them a name: one put back, and one renamed. */
  botNamesComing(): { id: string; name: string }[];
  /** Whether a turn of one of the bot's tasks is queued or running. */
  botTurnRunning(id: string): boolean;
  /** The bot's agent's list as kept, as JSON, and what it was reported under; nulls before one. */
  keptCommands(id: string): { commands: string | null; under: string | null } | undefined;
  /** The message whose line is the bot's own rename `renameId`, and its task. */
  renameLine(renameId: string): { messageId: string; taskId: string } | undefined;
  /**
   * The message whose line is a bot's own change `changeId` of what a bot runs on, and the
   * sequence that change was recorded at.
   */
  runsOnLine(changeId: string): { messageId: string; sequence: number } | undefined;
  /**
   * The message whose line is a bot's own change `changeId` of its effort or fast mode, and the
   * sequence that change was recorded at.
   */
  runSettingLine(changeId: string): { messageId: string; sequence: number } | undefined;
}

type Row = Record<string, unknown>;

/**
 * Why no message goes to a bot that is not ready, as the bot that asks and the person both read it:
 * a bot's `message_bot`, and a person's message handed to it (`task.handTo`).
 */
export function whyNotReady(target: BotRow): string {
  if (target.status === "removed") return `${target.name} was removed.`;
  if (target.status === "creating") return `${target.name} is still being set up.`;
  return target.failure === "missing"
    ? `${target.name}'s folder is missing.`
    : `${target.name} couldn't be set up.`;
}

export function missingFolderLine(bot: BotRow | undefined): string | undefined {
  if (bot?.failure !== "missing") return undefined;
  if (bot.missingFolder === undefined) return "That bot is not ready.";
  const { title, reason } = missingFolderWords(bot.name, bot.missingFolder);
  return `${title} ${reason}`;
}

/**
 * What the row says the bot was allowed for good, and when. Reading what tool servers offer is
 * never among it: its tool's name says nothing of the server.
 */
function allowedIn(row: Row): Pick<BotRow, "allowed" | "allowedAt"> {
  const listOf = <T>(json: unknown): T[] => (json == null ? [] : (JSON.parse(String(json)) as T[]));
  const at = listOf<number | null>(row.allowed_at_json);
  const kept = listOf<AllowedAction>(row.allowed_json).flatMap((action, n) =>
    action.kind === "tool" && isAboutOffers(action.tool) ? [] : [{ action, at: at[n] ?? null }],
  );
  for (const item of listOf<{ action: AllowedAction; at: number | null }>(row.reads_json))
    if (scopedRead(item.action)) kept.push(item);
  return { allowed: kept.map(({ action }) => action), allowedAt: kept.map((each) => each.at) };
}

const toBot = (row: Row, botsRoot?: string): BotRow => ({
  ...(row.failure === "missing" &&
    botsRoot !== undefined && {
      missingFolder: fromHome(join(botsRoot, String(row.id)), homedir()),
    }),
  id: String(row.id),
  botSequence: Number(row.bot_sequence),
  name: String(row.name),
  label: row.label == null ? null : String(row.label),
  picture: JSON.parse(String(row.picture_json)) as BotPicture | null,
  agent: String(row.agent) as BotAgent,
  model: row.model === null ? null : String(row.model),
  modelSubscription: row.model_subscription == null ? null : String(row.model_subscription),
  effort: row.effort === null ? null : String(row.effort),
  fast: row.fast === 1,
  canUseMac: Number(row.can_use_mac) > 0,
  macViewOnly: row.mac_view_only === 1,
  macLevelChange: row.mac_level_change == null ? null : String(row.mac_level_change),
  usesProfile: row.uses_profile !== 0,
  permissions: String(row.permissions) as BotPermissions,
  closedTo:
    row.closed_to_json == null ? null : (JSON.parse(String(row.closed_to_json)) as BotClosedTo),
  runsADay: row.runs_a_day == null ? null : Number(row.runs_a_day),
  weekLimit:
    row.week_tokens == null
      ? null
      : {
          tokens: Number(row.week_tokens),
          pause: row.week_pause !== 0,
          until: row.week_until == null ? null : Number(row.week_until),
        },
  weekTold: {
    at: row.week_told_at == null ? null : Number(row.week_told_at),
    tokens: row.week_told_tokens == null ? null : Number(row.week_told_tokens),
    skippedAt: row.week_skipped_at == null ? null : Number(row.week_skipped_at),
    skippedTokens: row.week_skipped_tokens == null ? null : Number(row.week_skipped_tokens),
    uncountedAt: row.week_uncounted_at == null ? null : Number(row.week_uncounted_at),
  },
  rules: row.rules_json == null ? null : (JSON.parse(String(row.rules_json)) as BotRules),
  askFirst: row.ask_first_json == null ? [] : (JSON.parse(String(row.ask_first_json)) as string[]),
  ...allowedIn(row),
  keptAlways:
    row.kept_always_json == null ? [] : (JSON.parse(String(row.kept_always_json)) as string[]),
  tools: row.tools_json == null ? null : (JSON.parse(String(row.tools_json)) as BotTools),
  subscription: row.subscription == null ? String(row.agent) : String(row.subscription),
  createdAt: Number(row.created_at),
  status: String(row.status) as BotStatus,
  failure: row.failure === null ? null : (String(row.failure) as BotFailure),
  removedEntry: row.removed_entry === null ? null : String(row.removed_entry),
  pending: Number(row.pending),
  nameBy: row.name_by === "person" || row.name_by === "bot" ? row.name_by : null,
  previousName: row.previous_name == null ? null : String(row.previous_name),
  renameId: row.rename_id == null ? null : String(row.rename_id),
  commandsRev: Number(row.commands_rev ?? 0),
  pictureRev: Number(row.picture_rev ?? 0),
  instructionsRev: Number(row.instructions_rev ?? 0),
  worksOn: row.works_on == null ? null : String(row.works_on),
  subscriptionChosen: row.subscription_chosen !== 0,
  arrivalUnconfirmed: row.arrival_unconfirmed === 1,
  arrived: row.arrived === 1,
  arriving: row.arriving === 1,
  arrivalJoin: row.arrival_join == null ? null : String(row.arrival_join),
});

/** How the source of a bot that came from a machine starts (`moveLander`). */
export const MACHINE_SOURCE = "machine:";

/** Only when an unfinished copy gives up its source for good. */
export function forgetLandingRoutineRemovals(db: DatabaseSync, id: string): void {
  const source = db
    .prepare("SELECT source FROM bots WHERE id = ? AND status = 'removed' AND arrived IS NOT 1")
    .get(id)?.source;
  if (typeof source === "string" && source.startsWith(MACHINE_SOURCE))
    endRoutineLanding(db, id, source);
}

/** Whether a bot is one a move here can still finish: its machine's session hasn't ended. */
const ARRIVING = `(arrived IS NOT 1 AND source LIKE '${MACHINE_SOURCE}%' AND NOT EXISTS (
  SELECT 1 FROM machines_ended AS ended
  WHERE bots.source LIKE '${MACHINE_SOURCE}' || ended.id || ':%')) AS arriving`;

// Keep scoped grants out of the list a previous engine displays and rewrites.
const READ_KEY =
  "'allowed-reads:' || bots.bot_sequence || ':' || bots.created_at || ':' || bots.id";

/** A bot's usual columns. Reads that need its agent's list ask for it separately. */
const BOT_COLUMNS = `id, bot_sequence, name, label, picture_json, agent, model, model_subscription, effort, fast, permissions, can_use_mac, mac_view_only, mac_level_change,
  uses_profile, closed_to_json, rules_json, ask_first_json, allowed_json, allowed_at_json, kept_always_json, tools_json, subscription, created_at, status, failure, removed_entry, pending, name_by,
  previous_name, rename_id, commands_rev, picture_rev, instructions_rev, works_on, subscription_chosen, arrival_unconfirmed, arrived, ${ARRIVING}, runs_a_day, arrival_join,
  week_tokens, week_pause, week_until, week_told_at, week_told_tokens, week_skipped_at, week_skipped_tokens,
  week_uncounted_at, (SELECT value FROM meta WHERE key = ${READ_KEY}) AS reads_json`;

/** A tool report, as `tools_json` keeps it. */
export interface BotTools {
  agent: string;
  tools: string[];
  /** The tool servers its agent's program can't hold a rule for (`ToolsEvent.unheld`). */
  unheld?: string[];
  /** Tools of the others it can't hold a rule for (`ToolsEvent.unheldTools`). */
  unheldTools?: string[];
}

/**
 * What a session's report of its tools changes: the tools to keep, sorted, only names `deny` takes
 * (of `unheld`, each name a rule can be about) and at most `TOOLS_MAX`, or nothing when the bot
 * keeps that list under that agent already, or the report comes from a session of an agent the bot
 * no longer runs on.
 */
export function toolsReported(
  state: { bot(id: string): BotRow | undefined },
  report: Payload,
): { botId: string; tools: BotTools } | undefined {
  const { botId, agent, tools, unheld, unheldTools } = report;
  const bot = typeof botId === "string" ? state.bot(botId) : undefined;
  if (bot === undefined || bot.agent !== agent || !Array.isArray(tools)) return undefined;
  const named = (names: readonly unknown[], fits = isRulePattern) =>
    [...new Set(names.filter((name): name is string => typeof name === "string" && fits(name)))]
      .sort()
      .slice(0, TOOLS_MAX);
  const kept: BotTools = {
    agent: bot.agent,
    tools: named(tools),
    ...(Array.isArray(unheld) ? { unheld: named(unheld, isServerForm) } : {}),
    ...(Array.isArray(unheldTools) ? { unheldTools: named(unheldTools, isServerForm) } : {}),
  };
  if (JSON.stringify(bot.tools) === JSON.stringify(kept)) return undefined;
  return { botId: bot.id, tools: kept };
}

/**
 * Each bot with what it works without while it asks first (`ShellBot.asksWithout`): as its program
 * said last in a chat, and before any did what each bot on its agent does without.
 */
export function withAsksWithout(db: DatabaseSync, bots: ShellBot[]): ShellBot[] {
  return bots.map((bot) => {
    if (bot.agent !== "opencode" || bot.permissions !== "ask") return bot;
    const parts = readMeta(db, saidWithoutOf(bot.id)) ?? "helpers";
    return { ...bot, asksWithout: asksWithoutText(parts) };
  });
}

/** Every bot, oldest first. */
export function listBotRows(db: DatabaseSync, botsRoot?: string): BotRow[] {
  return stmt(db, `SELECT ${BOT_COLUMNS} FROM bots ORDER BY created_at, id`)
    .all()
    .map((row) => toBot(row, botsRoot));
}

const scopedRead = (
  action: AllowedAction,
): action is ReadScope & { on?: string; folderId?: string } =>
  action.kind === "read_folder" || action.kind === "read_file";

export const toShellBot = (row: BotRow): ShellBot => {
  const allowed = row.allowed.filter((action) => !scopedRead(action));
  const reads = row.allowed.flatMap((action, i) =>
    scopedRead(action)
      ? [
          {
            kind: action.kind,
            path: action.path,
            ...(action.on !== undefined && { on: action.on }),
            at: row.allowedAt[i] ?? null,
          },
        ]
      : [],
  );
  const { id, name, label, picture, agent, model, effort, fast, permissions, subscription } = row;
  const { createdAt, status, failure, nameBy, previousName, renameId, commandsRev, pictureRev } =
    row;
  // Another agent's report is not this program's.
  const reported = row.tools?.agent === agent ? row.tools : undefined;
  return {
    id,
    botSequence: row.botSequence,
    name,
    label,
    picture,
    agent,
    model,
    ...(row.modelSubscription === null ? {} : { modelSubscription: row.modelSubscription }),
    effort,
    fast,
    permissions,
    usesProfile: row.usesProfile,
    ...withClosedTo(row.closedTo),
    runsADay: row.runsADay,
    weekLimit: shownWeekLimit(row),
    ...(row.rules === null
      ? {}
      : {
          rules: row.rules,
          ruleStatus: ruleStatuses(
            row.rules,
            RULES_ENFORCED[agent] ?? [],
            reported?.unheld,
            reported?.unheldTools,
          ),
        }),
    ...(row.askFirst.length > 0 && { askFirst: row.askFirst }),
    ...(reads.length > 0 && { allowedReads: reads }),
    ...(allowed.length === 0
      ? {}
      : {
          allowed: allowed.map(({ on: _, ...action }) => action),
          allowedAt: row.allowed.flatMap((each, at) =>
            scopedRead(each) ? [] : [row.allowedAt[at] ?? null],
          ),
          ...(allowed.some(({ on }) => on !== undefined) && {
            allowedOn: allowed.map(({ on }) => on ?? null),
          }),
        }),
    ...(row.keptAlways.length === 0 ? {} : { keptAlways: row.keptAlways }),
    // Codex can hold a rule for some servers only, which its report has to say.
    ...(reported === undefined || (agent === "codex" && reported.unheld === undefined)
      ? {}
      : { tools: reported.tools }),
    subscription,
    createdAt,
    status,
    failure,
    ...(row.missingFolder !== undefined && { missingFolder: row.missingFolder }),
    nameBy,
    previousName,
    renameId,
    commandsRev,
    pictureRev,
    ...(row.instructionsRev === 0 ? {} : { instructionsRev: row.instructionsRev }),
    ...(row.worksOn === null ? {} : { worksOn: row.worksOn }),
    ...(needsSubscription(row) && { needsSubscription: true as const }),
    ...(row.arriving && { arriving: true as const }),
  };
};

export function botView(db: DatabaseSync, botsRoot?: string): BotView {
  let folderChecks = starting.get(db);
  if (!folderChecks) {
    folderChecks = new Map();
    starting.set(db, folderChecks);
  }
  /** The message whose line of `kind` is the change `changeId`, and when it was recorded. */
  const changeLine = (kind: string, changeId: string) => {
    // The change's own receipt says when it was recorded: receipts outlive pruned events.
    const row = db
      .prepare(
        `SELECT m.id, r.result_sequence FROM messages m
           JOIN receipts r ON r.command_id = ?
         WHERE m.line_json IS NOT NULL
           AND json_extract(m.line_json, '$.kind') = ?
           AND json_extract(m.line_json, '$.changeId') = ?`,
      )
      .get(changeId, kind, changeId);
    return row === undefined
      ? undefined
      : { messageId: String(row.id), sequence: Number(row.result_sequence) };
  };
  return {
    folderChecks,
    bot(id) {
      const row = db.prepare(`SELECT ${BOT_COLUMNS} FROM bots WHERE id = ?`).get(id);
      return row === undefined ? undefined : toBot(row, botsRoot);
    },
    bots: () => listBotRows(db, botsRoot),
    botFolder: (id) => (botsRoot === undefined ? undefined : join(botsRoot, id)),
    wasPurged: (id) =>
      db.prepare("SELECT 1 FROM purged_picture_revs WHERE bot_id = ?").get(id) !== undefined,
    arrivingFrom(id) {
      const row = db.prepare(`SELECT source, ${ARRIVING} FROM bots WHERE id = ?`).get(id);
      if (row?.arriving !== 1) return undefined;
      return String(row.source).slice(MACHINE_SOURCE.length).split(":")[0];
    },
    botWorkWaiting: (id, kind = "bot.%") =>
      db.prepare(`SELECT ${botWorkWaitingSql("?", "?")} AS waiting`).get(kind, id)?.waiting === 1,
    botNamesComing: () =>
      db
        .prepare(
          `SELECT bots.id, COALESCE(json_extract(payload_json, '$.name'), bots.name) AS name
           FROM effects JOIN bots ON bots.id = json_extract(payload_json, '$.botId')
           WHERE effects.status IN ('pending', 'running') AND (effects.kind = 'bot.restore'
             OR (effects.kind = 'bot.change' AND json_extract(payload_json, '$.name') IS NOT NULL))`,
        )
        .all()
        .map((row) => ({ id: String(row.id), name: String(row.name) })),
    botTurnRunning(id) {
      const row = db
        .prepare(
          `SELECT 1 FROM turns JOIN tasks ON tasks.id = turns.task_id
           WHERE turns.status IN ('queued', 'running') AND tasks.bot_id = ?`,
        )
        .get(id);
      return row !== undefined;
    },
    renameLine(renameId) {
      const row = db
        .prepare(
          `SELECT id, task_id FROM messages WHERE line_json IS NOT NULL
             AND json_extract(line_json, '$.kind') = 'bot-renamed'
             AND json_extract(line_json, '$.renameId') = ?`,
        )
        .get(renameId);
      return row === undefined
        ? undefined
        : { messageId: String(row.id), taskId: String(row.task_id) };
    },
    runsOnLine(changeId) {
      return changeLine("runs-on-changed", changeId);
    },
    runSettingLine(changeId) {
      return (
        changeLine("run-setting-changed", changeId) ??
        changeLine("run-limit-lowered", changeId) ??
        changeLine("week-limit-lowered", changeId)
      );
    },
    keptCommands(id) {
      const row = db.prepare("SELECT commands_json, commands_under FROM bots WHERE id = ?").get(id);
      if (row === undefined) return undefined;
      const text = (value: unknown) => (value == null ? null : String(value));
      return { commands: text(row.commands_json), under: text(row.commands_under) };
    },
  };
}

/** The bot as its row holds it: what a write of its `bot.json` writes. */
export const heldBot = (row: BotRow): Bot => ({
  id: row.id,
  name: row.name,
  ...withLabel(row.label),
  picture: row.picture,
  agent: row.agent,
  model: row.model,
  effort: row.effort,
  fast: row.fast,
  permissions: row.permissions,
  ...withClosedTo(row.closedTo),
  createdAt: row.createdAt,
});

/** The work a bot's effect does; its report names it. */
export type BotWork = "create" | "change" | "remove" | "restore" | "purge";

/** The longest job a new bot is given, in bytes: the first `SOUL.md`. */
export const JOB_MAX_BYTES = 64 * 1024;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const isObject = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A picture as a command or an effect carries it: `{ bytes }` in base64, a description, or null. */
export function pictureInput(value: unknown): PictureInput | null {
  if (value === null || value === undefined) return null;
  if (isObject(value) && "bytes" in value) {
    const { bytes } = value;
    if (typeof bytes !== "string" || !BASE64.test(bytes) || Object.keys(value).length !== 1) {
      throw new BotError("invalid", "a picture's bytes are base64");
    }
    // Checked before the bytes are decoded or stored.
    if (bytes.length > PICTURE_MAX_BASE64) {
      throw new BotError("too-large", "the picture is too large");
    }
    return { bytes: new Uint8Array(Buffer.from(bytes, "base64")) };
  }
  if (isObject(value)) return { creature: value.creature, colour: value.colour } as PictureInput;
  throw new BotError("invalid", "a picture is bytes or a description");
}

/** A picture checked whole (size, and type from the bytes), as an effect stores it: nothing extra. */
function storedPicture(value: unknown): { picture: BotPicture | null; stored: Payload | null } {
  const input = pictureInput(value);
  if (input === null) return { picture: null, stored: null };
  const { picture } = checkPicture(input);
  if ("bytes" in input) return { picture, stored: { bytes: (value as Payload).bytes } };
  return { picture, stored: { creature: input.creature, colour: input.colour } };
}

/** A BotError's message as a sentence for a person. */
export const sentence = (message: string): string =>
  `${message.charAt(0).toUpperCase()}${message.slice(1)}.`;

const NOTHING: Decision = { events: [], effects: [] };

function decide(run: () => Decision): Decision {
  try {
    return run();
  } catch (error) {
    if (error instanceof BotError) return { refused: sentence(error.message) };
    throw error;
  }
}

const botIdOf = (command: Command): string => {
  const { botId } = command.payload;
  if (typeof botId !== "string") throw new BotError("invalid", "a bot is named by its id");
  return botId;
};

/**
 * Whether a new bot may not take `id`: a bot has it, or a bot's `closedTo` names it (its bot was
 * deleted), so a bot made later is on no one's list.
 */
const idTaken = (state: StateView, id: string): boolean =>
  state.folderChecks.has(id) ||
  state.bot(id) !== undefined ||
  state.bots().some(({ closedTo }) => Array.isArray(closedTo) && closedTo.includes(id));

/**
 * Whether two bots' names are one name: another case of the same letters is the same, as
 * `message_bot` finds a bot by its name.
 */
export const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** SQL for whether file work queued for the bot whose id is the SQL `id` has not settled yet. */
export const botWorkWaitingSql = (id: string, kind = "'bot.%'"): string =>
  `EXISTS (SELECT 1 FROM effects WHERE status IN ('pending', 'running') AND kind LIKE ${kind}
     AND json_extract(payload_json, '$.botId') = ${id})`;

/**
 * Whether the bot was never made: its folder couldn't be, or the engine stopped before it was. One
 * whose folder went later is `missing`, and one that comes from another computer is there.
 */
export const neverMade = (bot: {
  readonly status?: string;
  readonly failure?: string | null;
  readonly arrivalJoin?: string | null;
}): boolean =>
  bot.status === "failed" && bot.failure !== "missing" && (bot.arrivalJoin ?? null) === null;

/**
 * A bot other than `self` that has `name` or is about to; the name of a removed bot is free, and so
 * is that of one that was never made.
 */
export const namedOther = (state: StateView, name: string, self?: string) =>
  [
    ...state.bots().filter((row) => row.status !== "removed" && !neverMade(row)),
    ...state.botNamesComing(),
    ...state.folderChecks.values(),
  ].find((each) => each.id !== self && sameName(each.name, name));

/**
 * Whether another bot took the removed bot's name since it was removed, by a new bot or a rename. Two
 * that had one name before, as an import can bring them, both keep it.
 */
function nameTakenSince(state: StateView, { id, name, removedEntry }: BotRow): boolean {
  const removedAt = Number(removedEntry?.split("-").at(-1));
  const took = (each: { id: string; name: string }) => each.id !== id && sameName(each.name, name);
  const there = state.bots().filter((row) => row.status !== "removed");
  return (
    there.some(
      (row) => took(row) && (row.createdAt >= removedAt || (row.previousName ?? name) !== name),
    ) || state.botNamesComing().some((row) => took(row) && there.some(({ id }) => id === row.id))
  );
}

/** Why a bot may not take a name another bot has, naming it as that bot has it. */
const nameTaken = (other: { name: string }): string =>
  `Another bot is already called ${other.name}.`;

/** The first id from `base` that `taken` does not hold. */
function freeId(taken: (id: string) => boolean, base: string): string {
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!isDeviceName(id) && !taken(id)) return id;
  }
}

/**
 * The bot of that name that was never made whose place a person's new one takes: under its id, with
 * its chat, where an app keeps what was typed to it and never sent, and so that one who tries again
 * has one bot listed. Undefined for a bot's own make, which can be undone, where a folder is in the
 * way, while it is being deleted, and with a team, where its chat is the person's who asked for it:
 * the new one then stands beside it.
 */
const placeOf = (state: StateView, name: string, command: Command): BotRow | undefined =>
  command.id.startsWith(REPORT_ID_PREFIX) || state.team()
    ? undefined
    : state
        .bots()
        .find(
          (row) =>
            neverMade(row) &&
            sameName(row.name, name) &&
            row.failure !== "exists" &&
            !state.botWorkWaiting(row.id),
        );

/** A change to a bot in the state given: its effect, and for `bot.json` a `bot.requested`. */
function request(
  row: BotRow | undefined,
  statuses: readonly BotStatus[],
  effect: (row: BotRow) => NewEffect,
): Decision {
  if (row === undefined) return { refused: NO_SUCH_BOT };
  if (!statuses.includes(row.status))
    return { refused: row.status === "removed" ? BOT_REMOVED : `That bot is ${row.status}.` };
  return {
    events: [{ kind: "bot.requested", payload: { botId: row.id } }],
    effects: [effect(row)],
  };
}

/**
 * `request`, for work that writes the bot's `bot.json` or moves its folder: refused, before anything
 * is kept, for a bot a newer build made on an agent this one doesn't offer, whose files this build
 * never changes. Its row, tasks and folder stay as they are, and it stays shown and readable.
 */
function requestWrite(
  row: BotRow | undefined,
  statuses: readonly BotStatus[],
  effect: (row: BotRow) => NewEffect,
): Decision {
  if (row !== undefined && !isOffered(row.agent)) return { refused: NOT_OFFERED_LINE };
  return request(row, statuses, effect);
}

/** A ready or failed bot's removal at `at`: its folder moves into the removed bots' place. */
export function removal(row: BotRow | undefined, at: number, extra: Payload = {}): Decision {
  // Its folder is never moved by this build: it opens only a bot it can write.
  return requestWrite(row, ["ready", "failed"], (bot) => ({
    kind: "bot.remove",
    payload: { botId: bot.id, at, failed: bot.status === "failed", ...extra },
  }));
}

/**
 * `removal`, with the bot's own queued and running turns stopped first, each as `stopTurn` stops
 * one: never a run its `message_bot` calls started, which is another bot's. Their sessions close
 * before the folder moves, as for any removal.
 */
export function stoppingRemoval(
  state: StateView,
  row: BotRow | undefined,
  at: number,
  extra: Payload = {},
): Decision {
  const removed = removal(row, at, extra);
  if ("refused" in removed) return removed;
  const events: NewEvent[] = [];
  const effects: NewEffect[] = [];
  for (const turnId of state.botActiveTurns(row!.id)) {
    const turn = state.turn(turnId);
    if (turn === undefined) continue;
    const stopped = stopTurn(turn);
    events.push(...stopped.events);
    if (turn.status === "queued") events.push(...neverBegan(state, turn));
    effects.push(...stopped.effects);
  }
  return { events: [...events, ...removed.events], effects: [...effects, ...removed.effects] };
}

/**
 * The count a bot's row takes when file work that settles now leaves it with `bot`'s picture: up
 * by one when it has one, nothing to change when it has none.
 */
const pictured = (row: BotRow, bot: Bot | undefined): Payload =>
  bot?.picture == null ? {} : { pictureRev: row.pictureRev + 1 };

/** What the line of a bot's `delete_bot` is a change of: this, and the deleted bot's id. */
export const BOT_DELETED = "bot-deleted";

/** The bot whose `delete_bot` a removal is, and the task its line goes in. */
export interface DeletedBy {
  botId: string;
  taskId: string;
}

/** A removed bot's folder goes back in place, with what `extra` says of how. */
function restoration(row: BotRow | undefined, extra: Payload = {}): Decision {
  if (row?.status === "removed" && row.removedEntry === null) {
    return { refused: "That bot had no folder to put back." };
  }
  return requestWrite(row, ["removed"], ({ id, removedEntry }) => ({
    kind: "bot.restore",
    payload: { botId: id, entry: removedEntry, ...extra },
  }));
}

/**
 * `restoration`, for a bot put back later, from Settings or by a bot that was asked to: its routines
 * stay paused, as nobody may be expecting them by now, and it is refused while another bot has the
 * name. `by` is the bot that was asked, and the task its line goes in.
 */
export function putBack(state: StateView, botId: string, by?: DeletedBy): Decision {
  const row = state.bot(botId);
  const other = row && namedOther(state, row.name, botId);
  if (other !== undefined)
    return {
      refused: `Another bot is called ${other.name} now. Rename it first, then put this one back.`,
    };
  return restoration(row, { later: true, ...(by && { putBackBy: by }) });
}

/**
 * `restoration`, for the Undo of a bot's `delete_bot`, which can come days later: refused while
 * another bot has the name, and pressing it again may work once that one is renamed. The app waits
 * for the bot `made` names, to say why it isn't back.
 */
export function deletionUndone(state: StateView, botId: string): Decision {
  const row = state.bot(botId);
  const other = row && namedOther(state, row.name, botId);
  if (other !== undefined) {
    const refused = `Another bot is called ${other.name} now. Rename it first, then press Undo.`;
    return { refused, refusedKind: "undo-unfinished" };
  }
  const put = restoration(row);
  return "refused" in put ? put : { ...put, made: [botId] };
}

/** What a bot's own change of its picture, and that change's Undo, carry to the work's report. */
export type PictureAsked = { taskId: string } | { undoes: string };

/** A bot's own picture, as an entry of `setting-changes.ts`: only its line and Undo go through there. */
export const BOT_PICTURE = "bot-picture";

/**
 * Puts back the picture `was` that the bot had before it changed it: what was drawn, or the file the
 * change kept (`setPicture`). `pictureLines` marks the line once the work is done.
 */
export function pictureUndone(
  state: StateView,
  botId: string,
  was: unknown,
  commandId: string,
): Decision {
  const undoes = state.settingLinesOpen(settingKey(BOT_PICTURE, botId))[0]?.changeId;
  // One being written now comes after the line's change.
  if (undoes === undefined || state.botWorkWaiting(botId, "bot.picture"))
    return { refused: SETTING_CHANGE_CHANGED_SINCE };
  const picture = typeof was === "string" ? { before: undoes } : { picture: was };
  return requestWrite(state.bot(botId), ["ready"], ({ id }) => ({
    kind: "bot.picture",
    payload: { botId: id, ...picture, asked: { undoes }, requestId: commandId },
  }));
}

/** A bot's name that another bot changed, the same way: `settle` says what became of it. */
export const BOT_NAME = "bot-name";

/** Puts back the name `was` that the bot had before another bot changed it. */
export function nameUndone(
  state: StateView,
  botId: string,
  was: unknown,
  commandId: string,
): Decision {
  const undoes = state.settingLinesOpen(settingKey(BOT_NAME, botId))[0]?.changeId;
  const row = state.bot(botId);
  if (undoes === undefined || row === undefined || row.pending > 0)
    return { refused: SETTING_CHANGE_CHANGED_SINCE };
  const name = String(was);
  const other = namedOther(state, name, botId);
  if (other !== undefined) return { refused: nameTaken(other) };
  return requestWrite(row, ["ready"], ({ id }) => ({
    kind: "bot.change",
    payload: { botId: id, name, rename: { id: commandId, by: "undo", undoes } },
  }));
}

/** Its settings file can't be opened now, or can be again (`folder-held.ts`). */
const heldChanged = (botId: string, held: boolean) => ({
  events: [{ kind: "bot.held", payload: { botId, held } }],
  effects: [],
});

function settled(payload: Payload): Decision {
  return { events: [{ kind: "bot.settled", payload }], effects: [] };
}

export const WORKING = "That bot is working on a task. Stop it first.";
const BUSY_SOURCE = "That bot is working on a task. Try again when it is done.";
/** What a copy takes from the bot it copies, so its command never gives them. */
const COPIED = ["soul", "instructions", "instructionsFrom"];
const COPIED_REFUSED = "A copy takes its instructions and soul from the bot it copies.";
const NOTHING_TO_UNDO = "The name has changed since, so there is nothing to undo.";

/**
 * What a rename's file work carries to its report: the rename's id, who asked for it and, for a
 * bot's own rename, the task its line goes to. Only the engine's own commands (their ids carry the
 * report prefix, which no client may send) can say the bot asked.
 */
function renameOf(command: Command): Payload {
  const { by, taskId } = command.payload;
  const fromBot = command.id.startsWith(REPORT_ID_PREFIX) && by === "bot";
  if (!fromBot) return { id: command.id, by: "person" };
  return { id: command.id, by: "bot", ...(typeof taskId === "string" ? { taskId } : {}) };
}

/** A line in a task, after its last message, with the `line` an app shows it by, if any. */
export function line(
  state: StateView,
  taskId: string,
  text: string,
  newId: () => string,
  shown?: Payload,
): NewEvent {
  const ordinal = (state.messages(taskId).at(-1)?.ordinal ?? 0) + 1;
  const payload = { messageId: newId(), role: "system", text, status: "whole", ordinal };
  return { kind: "message.sent", taskId, payload: shown ? { ...payload, line: shown } : payload };
}

/** What a bot's chat says once the computer it worked on is gone, naming it and this one. */
export const backHereLine = (bot: string, here: unknown, there: unknown): string =>
  `${bot} is back on ${typeof here === "string" ? here : "the computer your bots live on"}. ` +
  "Its instructions, memory and routines may have been changed on " +
  `${typeof there === "string" ? there : "the other computer"}. ` +
  "Check them before you choose a subscription.";

/** The agent a command names, which this engine offers; one it knows and doesn't offer says so. */
function agentOf(value: unknown): BotAgent {
  if (isKnown(value) && !AGENTS.includes(value as BotAgent))
    throw new BotError("invalid", asMessage(NOT_OFFERED_LINE));
  return checkOneOf(AGENTS, value, "agent");
}

/** The subscription a command names for a bot of `agent`: its default when it names none. */
function subscriptionFor(state: StateView, value: unknown, agent: BotAgent): string {
  if (value === undefined || value === null) return agent;
  const found = typeof value === "string" ? state.subscription(value) : undefined;
  if (found === undefined) throw new BotError("invalid", "that subscription does not exist");
  if (found.agent !== agent) throw new BotError("invalid", "that subscription is another agent's");
  return found.id;
}

/**
 * The model a bot on an agent that needs one chosen starts on, on `subscription`: the agent's own
 * default as its program last named it, else the first it listed; null with no list kept.
 */
function startingModel(state: StateView, subscription: string): string | null {
  const kept = state.subscriptionState(subscription);
  const { models } = shownList(kept?.models, kept?.modelsAt);
  return (models.find((each) => each.isDefault) ?? models[0])?.id ?? null;
}

/** Why a move is refused to a machine that no longer works for this engine. */
export const MACHINE_GONE_LINE = "That machine no longer works for this engine.";
/** Why a move is refused to a machine that isn't connected: it can't confirm its sign-ins. */
export const notConnectedLine = (machine = "That machine", bot: string): string =>
  `${machine} isn't connected, so ${bot} stayed where it was.`;
/** Why a move is refused to a machine once two computers have connected on its join. */
const twoConnectedLine = (machine = "That machine", bot: string): string =>
  `Two computers have connected as ${machine}, so ${bot} stayed where it was.`;
/** Why none may be brought from it either. */
export const moveFromTwoLine = (machine = "that machine"): string =>
  `Two computers have connected as ${machine}. Remove it here, then connect the one you want to keep.`;
/** Why a move is refused on a subscription not signed in there as the move was made. */
export const signedOutThereLine = (agent: string, machine: string | undefined, bot: string) =>
  `${agent} isn't signed in ${machine === undefined ? "here" : `on ${machine}`} now, so ${bot} stayed where it was.`;
/** Why a move is refused to a machine that has said nothing of its sign-ins, as an older one. */
export const notReportedLine = (machine = "That machine", bot: string): string =>
  `${machine} hasn't said what is signed in there, so ${bot} stayed where it was.`;
/** Why a bot on another machine isn't moved onto another sign-in but by a move, which checks it. */
export const onAMachineLine = (bot: string): string =>
  `${bot} works on another machine. Only the person can change what it runs on there.`;

/**
 * Why Undo of a bot's own change of what a bot runs on is refused once it is gone or undone, or
 * the bot it names was made after it.
 */
export const RUNS_ON_NOTHING_TO_UNDO = "There is nothing to undo.";
/** Why that Undo is refused once the bot runs on something else again, its effort included. */
export const RUNS_ON_CHANGED_SINCE =
  "That bot's model changed again after this, so it was left as it is.";

/**
 * What a bot of `agent` on `subscription` with `model` runs on, as a `runs-on-changed` line keeps
 * it: the subscription's name (`ownPartOf`) and the model's as the record lists them now, the
 * subscription's own list first, then its agent's; a model no list has is named by its id. `away`:
 * the bot works on another machine, on the sign-in there, whose plan this record doesn't have.
 */
function runsOnOf(
  state: StateView,
  agent: BotAgent,
  subscription: string,
  model: string | null,
  effort: string | null,
  away: boolean,
): RunsOnLine {
  const named = state.subscription(subscription);
  const listed = (id: string) => {
    const kept = state.subscriptionState(id);
    return shownList(kept?.models, kept?.modelsAt).models.find((each) => each.id === model);
  };
  const found = model === null ? undefined : (listed(subscription) ?? listed(agent));
  return {
    agent,
    subscriptionId: subscription,
    subscription: named === undefined || away ? null : ownPartOf(state, named),
    modelId: model,
    model: model === null ? null : nameInLine(found?.name ?? model),
    effort,
  };
}

/** The chat of the bot `botId` its own `set_bot_model` changes along with it (`here`), if it does. */
function askedIn(state: StateView, command: Command, botId: string) {
  const { by, here, taskId } = command.payload;
  if (!command.id.startsWith(REPORT_ID_PREFIX) || by !== "bot" || here !== true) return undefined;
  const task = typeof taskId === "string" ? state.task(taskId) : undefined;
  return task?.botId === botId ? task : undefined;
}

/**
 * A bot's own change of what the bot `row` runs on, by its `set_bot_model` tool (`by` "bot", from
 * the engine's tools alone), as a line in the task it names: the events with that line, or as
 * they were when nothing it runs on changed.
 */
function withRunsOnLine(
  state: StateView,
  command: Command,
  newId: () => string,
  row: BotRow,
  to: { agent: BotAgent; subscription: string; model: string | null; effort: string | null },
  events: NewEvent[],
): NewEvent[] {
  const { by, taskId } = command.payload;
  if (!command.id.startsWith(REPORT_ID_PREFIX) || by !== "bot" || typeof taskId !== "string") {
    return events;
  }
  if (state.task(taskId) === undefined) return events;
  const away = row.worksOn !== null;
  const from = runsOnOf(state, row.agent, row.subscription, row.model, row.effort, away);
  const now = runsOnOf(state, to.agent, to.subscription, to.model, to.effort, away);
  if (JSON.stringify(from) === JSON.stringify(now)) return events;
  // What each chat had that goes back to the bot's with this, for Undo: events aren't kept as long.
  const chats = events.flatMap((event) => {
    const chat = event.kind === "task.model.set" ? state.task(event.taskId!) : undefined;
    return chat === undefined ? [] : [{ taskId: chat.id, model: chat.model, effort: chat.effort }];
  });
  const shown = {
    kind: "runs-on-changed",
    botId: row.id,
    changeId: command.id,
    bot: nameInLine(row.name),
    from,
    to: now,
    undone: false,
    ...(chats.length > 0 && { chats }),
  };
  // On another machine it runs on the sign-in there: the agent's own.
  const found = away ? undefined : state.subscription(to.subscription);
  const where = found === undefined ? AGENT_NAMES[to.agent] : subscriptionName(found);
  const text = `${row.name} now runs on ${where}${now.model ? `, ${now.model}` : ""}.`;
  return [...events, line(state, taskId, text, newId, shown)];
}

/** The bytes text takes in a frame, as JSON writes it, without its quotes. */
const onWire = (text: string): number => Buffer.byteLength(JSON.stringify(text)) - 2;

/**
 * What a new bot's `AGENTS.md` starts with, as its file work carries it: the text given, the id of
 * a ready bot whose file it copies, or nothing.
 */
function instructionsOf(state: StateView, payload: Payload): Payload {
  const { instructions, instructionsFrom } = payload;
  if (instructions != null && instructionsFrom != null) {
    throw new BotError("invalid", "a bot's instructions are given or copied, not both");
  }
  if (instructions != null) return { instructions: checkInstructions(instructions) };
  if (instructionsFrom == null) return {};
  const source = typeof instructionsFrom === "string" ? state.bot(instructionsFrom) : undefined;
  if (source === undefined) throw new BotError("not-found", "the bot to copy from does not exist");
  if (source.status === "creating")
    throw new BotError("invalid", "the bot to copy from is still being made");
  if (source.status !== "ready")
    throw new BotError("invalid", `the bot to copy from is ${source.status}`);
  return { instructionsFrom: source.id };
}

/** The bot `payload` names goes from the record, with everything of its tasks. */
function purged(state: StateView, payload: BotPurged, at: number, newId: () => string): Decision {
  const gone = goneHandoffs(state, state.pendingHandoffsTo(payload.botId));
  const stopped = stopTeamWorkOnDelete(state, { leadId: payload.botId }, at, newId);
  return {
    events: [...stopped.events, ...gone, { kind: "bot.purged", payload: { ...payload } }],
    effects: stopped.effects,
  };
}

/** What a bot's file work settles in its row. */
function settle(state: StateView, command: Command, newId: () => string): Decision {
  const { botId, work, ok, bot, set, entry, failure, rename, requestId, makeId, pictureSet, own } =
    command.payload as {
      botId: string;
      work: BotWork;
      ok: boolean;
      bot?: Bot;
      /** The settings a change queued by the version before this one named. */
      set?: Payload;
      entry?: string | null;
      failure?: BotFailure;
      rename?: { id: string; by: "person" | "bot" | "undo"; taskId?: string; undoes?: string };
      requestId?: string;
      makeId?: string;
      /** The work set, replaced or cleared the bot's picture. */
      pictureSet?: true;
      /** A change found the bot's own `bot.json` in the folder it wrote. */
      own?: boolean;
    };
  /** A copy's files the person gave its source, which it has, with when it was given them. */
  const { references } = command.payload as { references?: GivenReference[] };
  /** The bot whose files a new one started with. */
  const { filesFrom } = command.payload as { filesFrom?: string };
  /** Why a copy of a bot failed. */
  const { copy } = command.payload as { copy?: BotPurged["copy"] };
  const row = state.bot(botId);
  if (row === undefined) return NOTHING;
  // Work that never ran on the bot's folder: its row keeps what it had, its failure included.
  if (command.payload.skipped === true) return settled({ botId, done: 1 });
  const failed = ok ? null : (failure ?? "unavailable");
  if (work === "create") {
    if (row.status !== "creating") return NOTHING;
    // A copy that failed made no folder, and leaves no bot either: its row and its task go.
    if (!ok && copy !== undefined) {
      // One a bot made says so in the chat it was asked in, before its make goes with it.
      const said = madeLine(state, botId, false, newId);
      const gone = purged(state, { botId, copy }, command.at, newId);
      return "refused" in gone ? gone : { ...gone, events: [...said, ...gone.events] };
    }
    const payload = ok
      ? {
          botId,
          status: "ready",
          bot,
          ...pictured(row, bot),
          ...(Array.isArray(references) && references.length > 0 && { references }),
          ...(filesFrom !== undefined && { filesFrom }),
        }
      : { botId, status: "failed", failure: failed };
    return {
      events: [
        { kind: "bot.settled", payload },
        ...madeLine(state, botId, ok, newId),
        ...botProposalSettled(state, row, ok),
      ],
      effects: [],
    };
  }
  if (work === "purge" && ok) {
    // Where its folder went: the person's Trash, or deleted. None for a bot that had no folder.
    const { folder } = command.payload as { folder?: FolderGone };
    const went = folder === "trash" || folder === "deleted" ? { folder } : {};
    return purged(state, { botId, ...went }, command.at, newId);
  }
  const patch: Payload = { botId, done: 1, failure: failed };
  // A failed removal or a write that finished before the loss cannot confirm a return.
  if (
    (work === "change" || work === "remove") &&
    failed === "not-found" &&
    (row.status === "ready" || row.failure === "missing")
  ) {
    Object.assign(patch, { status: "failed", failure: "missing" });
  } else if (row.failure === "missing") {
    if (!ok || (work === "change" && (own !== true || command.payload.returned !== true)))
      patch.failure = "missing";
    else if (work === "change") patch.status = "ready";
  }
  if (work === "change" && own === false) patch.unverified = true;
  // The command the work was for, so what waits on it knows its own report.
  if (typeof requestId === "string") patch.requestId = requestId;
  if (ok && bot !== undefined) patch.bot = bot;
  // What the row takes from the work: a change queued before settings were set by their command
  // (written or not, so nothing is lost), and once written a new name or picture. Never what the
  // file held.
  if (set !== undefined) patch.set = set;
  if (ok && rename !== undefined && bot !== undefined) patch.name = bot.name;
  if (ok && pictureSet === true && bot !== undefined) {
    Object.assign(patch, { picture: bot.picture, pictureRev: row.pictureRev + 1 });
  }
  if (ok && work === "remove") Object.assign(patch, { status: "removed", entry: entry ?? null });
  if (ok && work === "restore")
    Object.assign(patch, {
      ...{ status: "ready", entry: null },
      ...(command.payload.later === true && { later: true }),
    });
  // An undo's removal marks the line of the make undone in the write that removes the bot.
  const make = ok && work === "remove" && makeId !== undefined ? state.botMake(makeId) : undefined;
  if (make !== undefined && state.message(make.messageId) !== undefined) {
    const undone = { kind: "bot.make.undone", taskId: make.taskId, payload: { makeId } };
    return { events: [{ kind: "bot.settled", payload: patch }, undone], effects: [] };
  }
  if (!ok || rename === undefined || bot === undefined) return settled(patch);
  // An undo cannot itself be undone; any other rename keeps the name it replaced.
  const undone = rename.by === "undo";
  patch.rename = {
    id: rename.id,
    by: undone ? "person" : rename.by,
    previous: undone ? null : row.name,
  };
  // An undo marks the line of the bot's own rename it undid, in the write that puts the name back.
  const undid = undone && rename.undoes !== undefined ? state.renameLine(rename.undoes) : undefined;
  if (undid !== undefined) {
    const payload = { renameId: rename.undoes, messageId: undid.messageId };
    const marked = { kind: "bot.rename.undone", taskId: undid.taskId, payload };
    return { events: [{ kind: "bot.settled", payload: patch }, marked], effects: [] };
  }
  const setting = settingKey(BOT_NAME, botId);
  const put =
    undone && rename.undoes !== undefined ? state.settingChange(rename.undoes) : undefined;
  if (put !== undefined) {
    const undoneText = `${row.name} is called ${bot.name} again.`;
    const payload = { changeId: rename.undoes, messageId: put.messageId, undoneText };
    const marked = { kind: "setting.undone", taskId: put.taskId, payload };
    return { events: [{ kind: "bot.settled", payload: patch }, marked], effects: [] };
  }
  const events = [
    { kind: "bot.settled", payload: patch },
    ...settingWritten(state, setting, rename.id),
  ];
  const { taskId } = rename;
  const task = rename.by === "bot" && taskId !== undefined ? state.task(taskId) : undefined;
  if (task === undefined) return { events, effects: [] };
  const by = state.bot(task.botId);
  if (by !== undefined && by.id !== botId) {
    const change: SettingChange = {
      ...{ changeId: rename.id, setting, botId: by.id },
      ...{ from: row.name, to: bot.name, undone: false },
    };
    const said = line(state, task.id, `${by.name} renamed ${row.name} to ${bot.name}.`, newId);
    return {
      events: [...events, { ...said, payload: { ...said.payload, change } }],
      effects: [],
    };
  }
  const text = `${row.name} renamed itself ${bot.name}.`;
  const renamed = {
    kind: "bot-renamed",
    botId,
    renameId: rename.id,
    from: nameInLine(row.name),
    to: nameInLine(bot.name),
    undone: false,
  };
  return {
    events: [...events, line(state, task.id, text, newId, renamed)],
    effects: [],
  };
}

/**
 * What a bot's file work changes in the chat where a bot deleted it with `delete_bot`: the line,
 * once its removal is done or failed; that it is back, whoever brought it back; and no more Undo
 * once it is deleted for good, so a bot made later under its id is never taken for it. And in the
 * chat where a bot was asked to put it back, that it did.
 */
function deletionLines(
  state: StateView,
  { id, payload }: Command,
  newId: () => string,
  /** The name it comes back with, where that is another. */
  back?: unknown,
): NewEvent[] {
  const { botId, work, ok, requestId, deletedBy, putBackBy } = payload as {
    botId: string;
    work: BotWork;
    ok: boolean;
    requestId?: string;
    deletedBy?: DeletedBy;
    putBackBy?: DeletedBy;
  };
  const row = state.bot(botId);
  if (row === undefined) return [];
  const setting = settingKey(BOT_DELETED, botId);
  const name = nameInLine(typeof back === "string" ? back : row.name);
  if (work === "remove" && deletedBy !== undefined) {
    const { taskId } = deletedBy;
    const by = state.bot(deletedBy.botId);
    // Its chat went meanwhile; or the bot was removed another way first, which this didn't do.
    if (by === undefined || state.task(taskId) === undefined || row.status === "removed") return [];
    const itself = by.id === botId;
    const failed = itself ? `${name} couldn't be deleted.` : `${by.name} couldn't delete ${name}.`;
    if (!ok) return [line(state, taskId, failed, newId)];
    const gone = itself ? `${name} was deleted.` : `${by.name} deleted ${name}.`;
    const said = line(state, taskId, gone, newId);
    const change: SettingChange = {
      ...{ changeId: String(requestId), setting, botId: by.id },
      ...{ from: "here", to: "removed", undone: false },
    };
    return [{ ...said, payload: { ...said.payload, change } }];
  }
  if (!ok) return [];
  if (work === "purge") return settingWritten(state, setting, id);
  if (work !== "restore") return [];
  const open = state.settingLinesOpen(setting);
  const lines: NewEvent[] = open.map(({ changeId, messageId, taskId }) => ({
    kind: "setting.undone",
    taskId,
    payload: { changeId, messageId, undoneText: `${name} is back.` },
  }));
  const by = putBackBy && state.bot(putBackBy.botId);
  // The line of its delete says so already, in the chat it was deleted from.
  if (by && state.task(putBackBy.taskId) && !open.some((each) => each.taskId === putBackBy.taskId))
    lines.push(line(state, putBackBy.taskId, `${by.name} put ${name} back.`, newId));
  return lines;
}

/**
 * What a picture's file work changes in the chats: the line of a bot's own change, with the picture
 * it had, for its Undo; that it has that one again; and no Undo on a line once a newer picture came.
 */
function pictureLines(
  state: StateView,
  { payload }: Command,
  newId: () => string,
  decided: readonly NewEvent[],
): NewEvent[] {
  const { botId, requestId, asked } = payload as {
    botId: string;
    requestId?: string;
    asked?: PictureAsked;
  };
  const row = state.bot(botId);
  if (row === undefined || requestId === undefined) return [];
  const settled = decided.find(({ kind }) => kind === "bot.settled")?.payload;
  const set = settled !== undefined && "pictureRev" in settled;
  if (asked !== undefined && "undoes" in asked) {
    const found = state.settingChange(asked.undoes);
    if (found === undefined) return [];
    const { messageId, taskId } = found;
    if (!set) return [line(state, taskId, `${row.name}'s picture couldn't be put back.`, newId)];
    const undoneText = `${row.name} has the picture it had before.`;
    const undone = { changeId: asked.undoes, messageId, undoneText };
    return [{ kind: "setting.undone", taskId, payload: undone }];
  }
  if (!set) return [];
  const setting = settingKey(BOT_PICTURE, botId);
  const replaced = settingWritten(state, setting, requestId);
  const by = asked && state.bot(state.task(asked.taskId)?.botId ?? "");
  if (asked === undefined || by === undefined) return replaced;
  const change: SettingChange = {
    ...{ changeId: requestId, setting, botId: by.id },
    ...{ from: row.picture, to: settled.picture, undone: false },
  };
  const whose = by.id === botId ? "its" : `${row.name}'s`;
  const said = line(state, asked.taskId, `${by.name} changed ${whose} picture.`, newId);
  return [...replaced, { ...said, payload: { ...said.payload, change } }];
}

/**
 * A write of a bot's `bot.json` that left the file other than its row (a name settled while it
 * ran) is followed by one more write of the row as it is then. Only after a write that succeeded,
 * so a folder that cannot be written is never tried again and again.
 */
function catchUp(state: StateView, command: Command, decided: Decision): Decision {
  const { botId, work, ok, bot, rename, pictureSet, set } = command.payload as {
    botId: string;
    work: BotWork;
    ok: boolean;
    bot?: Bot;
    rename?: unknown;
    pictureSet?: true;
    set?: Payload;
  };
  if ("refused" in decided || work !== "change" || !ok || bot === undefined) return decided;
  const row = state.bot(botId);
  if (row?.status !== "ready") return decided;
  // Never another write in the folder of a bot this build doesn't offer.
  if (!isOffered(row.agent)) return decided;
  const now: Payload = { ...heldBot(row), ...set };
  if (now.label === null) delete now.label;
  if (rename !== undefined) now.name = bot.name;
  if (pictureSet === true) now.picture = bot.picture;
  const held = parseBot(botJson(now as unknown as Bot), botId);
  if (held !== undefined && botJson(held) === botJson(bot)) return decided;
  return {
    ...decided,
    events: [...decided.events, { kind: "bot.requested", payload: { botId } }],
    effects: [...decided.effects, { kind: "bot.change", payload: { botId } }],
  };
}

/**
 * A bot put back after another took its name comes back with a number after it, in the same write:
 * nobody sees two of one name, and a message finds each. Its file takes the name right after.
 */
function backWithNumber(state: StateView, { payload }: Command, decided: Decision): Decision {
  const row = state.bot(String(payload.botId));
  if ("refused" in decided || payload.work !== "restore" || payload.ok !== true) return decided;
  if (row?.status !== "removed" || !nameTakenSince(state, row)) return decided;
  const name = numberedName(row.name, (each) => namedOther(state, each, row.id) !== undefined);
  const named = decided.events.map((event) =>
    event.kind === "bot.settled" ? { ...event, payload: { ...event.payload, name } } : event,
  );
  return {
    events: [...named, { kind: "bot.requested", payload: { botId: row.id } }],
    effects: [...decided.effects, { kind: "bot.change", payload: { botId: row.id } }],
  };
}

/**
 * A new bot from the command's payload. Its name is one no other bot has, but for `anyName`: an
 * import brings a bot in with the name it had.
 */
export function createBot(
  state: StateView,
  command: Command,
  newId: () => string,
  anyName = false,
): Decision {
  return decide(() => {
    const { payload } = command;
    const name = checkName(payload.name);
    const other = anyName ? undefined : namedOther(state, name);
    if (other !== undefined) return { refused: nameTaken(other) };
    // A bot's job is its `SOUL.md`: a soul given is the job, and no other is taken beside it.
    const soul = payload.soul == null ? undefined : checkSoul(payload.soul);
    const { job } = payload;
    if (soul === undefined && typeof job !== "string") {
      throw new BotError("invalid", "a bot's job is text");
    }
    if (soul !== undefined && job != null && (typeof job !== "string" || job.trim() !== "")) {
      throw new BotError("invalid", SOUL_IS_JOB);
    }
    if (typeof job === "string" && Buffer.byteLength(job) > JOB_MAX_BYTES) {
      throw new BotError("too-large", "the job is too long");
    }
    const instructions = instructionsOf(state, payload);
    const { picture, stored } = storedPicture(payload.picture);
    const carried =
      (typeof stored?.bytes === "string" ? stored.bytes.length : 0) +
      (typeof job === "string" ? onWire(job) : 0) +
      (typeof instructions.instructions === "string" ? onWire(instructions.instructions) : 0) +
      (soul === undefined ? 0 : onWire(soul));
    if (carried > BOT_CREATE_CONTENT_MAX_BYTES) {
      throw new BotError("too-large", asMessage(BOT_CONTENT_TOO_LARGE));
    }
    const agent = agentOf(payload.agent);
    const subscription = subscriptionFor(state, payload.subscription, agent);
    const before = anyName ? undefined : placeOf(state, name, command);
    const bot: Bot = {
      id: before?.id ?? freeId((id) => idTaken(state, id), folderFor(name)),
      name,
      ...withLabel(checkLabel(payload.label ?? null)),
      picture,
      agent,
      // An agent that needs a model chosen starts on its own, never with none.
      model:
        checkSetting(payload.model ?? null, "model") ??
        (CHOICE_REQUIRED[agent] ? startingModel(state, subscription) : null),
      effort: checkSetting(payload.effort ?? null, "effort"),
      fast: checkFast(payload.fast ?? false),
      // A new bot asks first unless the command says otherwise.
      permissions: checkOneOf(PERMISSIONS, payload.permissions ?? "ask", "permissions"),
      createdAt: command.at,
    };
    if (
      command.kind === "bot.create" &&
      typeof payload.effort === "string" &&
      effortRefused(state, { agent, subscription, model: bot.model, worksOn: null }, payload.effort)
    )
      return EFFORT_NOT_OFFERED;
    const main = before && state.mainTask(before.id);
    // The job, the instructions and the soul stay in the work's payload until it settles, never
    // in an event.
    const work = {
      ...bot,
      botId: bot.id,
      picture: stored,
      ...instructions,
      ...(soul === undefined ? { job } : { soul }),
    };
    return {
      events: [
        {
          kind: "bot.reserved",
          payload: {
            bot,
            subscription,
            ...(command.kind === "bot.create" && !state.bots().length && { firstBot: true }),
            ...("instructionsFrom" in instructions && { filesFrom: instructions.instructionsFrom }),
          },
        },
        ...(main === undefined ? [mainTaskCreated(bot.id, newId())] : []),
      ],
      effects: [{ kind: "bot.create", payload: work }],
      made: [bot.id, ...(main === undefined ? [] : [main.id])],
    };
  });
}

/**
 * A person's new bot that names no subscription, as the command carries it: on the one its agent's
 * new bots start on, when the person chose one. An import's bot is not one: it starts on its
 * agent's default.
 */
function startingOn(state: StateView, command: Command): Command {
  const { agent, subscription } = command.payload;
  if (subscription != null || !AGENTS.includes(agent as BotAgent)) return command;
  const chosen = state.newBotSubscription(agent as BotAgent);
  if (chosen === null) return command;
  return { ...command, payload: { ...command.payload, subscription: chosen } };
}

/** Why no bot is made on an agent whose free models nobody chose yet, or moved there. */
export const notSetUpLine = (agent: BotAgent): string => `${AGENT_NAMES[agent]} isn't set up yet.`;

/** The new destinations on this computer. An import names what the person saw a bot start on. */
function newOn(state: StateView, { events, effects }: Exclude<Decision, { refused: string }>) {
  const starts: { agent: unknown; model?: string | null }[] = [];
  const goes = events.find((event) => event.kind === "bot.relocated")?.payload;
  for (const { kind, payload } of events) {
    // Work on another computer runs on that computer's agents, a copy made there too.
    if (kind === "bot.reserved") {
      const { id, agent, model } = payload.bot as Bot;
      if (goes?.botId !== id || goes.worksOn === null) starts.push({ agent, model });
    }
    if (kind !== "bot.set" && kind !== "bot.subscribed") continue;
    const row = state.bot(String(payload.botId));
    if (row === undefined || (goes ?? row).worksOn !== null) continue;
    const set = (kind === "bot.set" ? payload.set : payload) as Payload;
    const agent = set.agent ?? row.agent;
    const model = "model" in set ? (set.model as string | null) : row.model;
    // Chosen for it here on the agent it has, as after the computer it worked on was removed.
    const given =
      set.subscription !== undefined &&
      (set.subscription !== row.subscription || !row.subscriptionChosen);
    // One with no model starts on nothing there until the person chooses one.
    if (agent !== row.agent || ((goes !== undefined || given) && model !== null))
      starts.push({ agent, model });
  }
  // An import's bots, before any of them is made. One already here keeps what it runs on.
  for (const { kind, payload } of effects) {
    if (kind !== "import.run") continue;
    const { agent } = payload;
    const coming = (payload.bots as string[]).filter((bot) => !isHere(state, bot));
    const choices = coming.map((bot) =>
      agent !== null && typeof agent === "object" ? (agent as Payload)[bot] : agent,
    );
    for (const choice of new Set(choices)) {
      const { agent: on, reviewed } = importChoice(choice);
      starts.push({ agent: on, ...(reviewed && { model: reviewed.model }) });
    }
  }
  return starts;
}

/** Whether OpenCode's last kept list says nothing but free models of its own; none kept says no more. */
function keptOnlyFree(state: StateView, agent: unknown): boolean {
  if (agent !== "opencode") return false;
  const kept = state.subscriptionState(agent)?.models;
  if (kept == null) return true;
  return (JSON.parse(kept) as KeptModel[]).every(
    // One whose price wasn't said counts as free: only a look knows of a sign-in.
    ({ id, free }) => id.startsWith("opencode/") && free !== false,
  );
}

/** Check the same model as the price note, even when the subscription also lists paid models. */
function startsFree(state: StateView, model: string | null | undefined) {
  const kept = state.subscriptionState("opencode")?.models;
  const models = kept == null ? [] : (JSON.parse(kept) as KeptModel[]);
  const selected =
    model == null
      ? (models.find((each) => each.isDefault) ?? models[0])
      : (models.find((each) => each.id === model) ?? { id: model });
  return selected !== undefined && freeModelLine(selected) !== undefined;
}

/** Why a bot stays where it is: `agent` runs only on a chosen model, and has listed none yet. */
export const noModelYetLine = (agent: BotAgent, bot: string): string =>
  `${AGENT_NAMES[agent]} needs a model before ${bot} can switch. Try again once its models have loaded.`;

/** That line, where `events` leave a bot on this computer on another agent with no model it needs. */
function noModelYet(state: StateView, events: readonly NewEvent[]): string | undefined {
  const { botId, set } = (events.find(({ kind }) => kind === "bot.set")?.payload ?? {}) as Payload;
  const row = set === undefined ? undefined : state.bot(String(botId));
  if (row === undefined) return undefined;
  const { agent = row.agent, model = row.model } = set as { agent?: BotAgent; model?: unknown };
  const goes = events.find(({ kind }) => kind === "bot.relocated")?.payload;
  // Another computer's programs list their own models.
  const here = (goes ?? row).worksOn === null;
  return here && agent !== row.agent && CHOICE_REQUIRED[agent] && model === null
    ? noModelYetLine(agent, row.name)
    : undefined;
}

/**
 * Recheck the choice where the destination is committed. Existing bots keep their models, and none
 * goes to an agent it has no model for.
 */
export const onceChosen =
  (decide: Decider, onlyFree: (agent: unknown) => boolean | undefined): Decider =>
  (state, command, newId) => {
    const decided = decide(state, command, newId);
    if ("refused" in decided) return decided;
    const chosen = state.settings().freeModels === true;
    for (const { agent, model } of chosen ? [] : newOn(state, decided)) {
      if (onlyFree(agent) ?? keptOnlyFree(state, agent))
        return { refused: notSetUpLine(agent as BotAgent) };
      if (agent === "opencode" && startsFree(state, model))
        return {
          refused:
            "This OpenCode model needs the owner's yes first. Enable free models or choose another model.",
        };
    }
    const none = noModelYet(state, decided.events);
    return none === undefined ? decided : { refused: none };
  };

/** The commands that can start a bot on an agent, or move one to it, beside `bot.create` and `bot.update`. */
export const STARTS_ON_AGENT = [
  "bot.make",
  "bot.copy",
  "bot.duplicate",
  "bot.relocate",
  "bot.runs-on.undo",
  "import.start",
  // An owner on another device may have changed the choice since the import started.
  "import.bot",
] as const;

/**
 * `bot.create`, where a bot that names no permissions asks first only on an agent the engine can
 * hold to it (`asksFirst`, `canAskFirst` in `agents/setup.ts`); on another it never could ask.
 * With `proposal`, `{ messageId, proposalId }`, it answers a bot's suggestion (`bot-proposal.ts`).
 * The name and the job are the person's own words by this press, also where they left them as
 * suggested, so the new bot has no mark of what the suggestion's chat read.
 */
export const botCreate =
  (asksFirst: (agent: unknown) => boolean): Decider =>
  (state, command, newId) => {
    const { payload } = command;
    const permissions = payload.permissions ?? (asksFirst(payload.agent) ? "ask" : "full");
    const chosen = { ...command, payload: { ...payload, permissions } };
    const unfit = botProposalUnfit(state, payload);
    if (unfit !== undefined) return { refused: unfit };
    const created = createBot(state, startingOn(state, chosen), newId);
    if ("refused" in created) return created;
    const receipt = botProposalReceipt(state, payload, created.events[0]!.payload.bot as Bot);
    return { ...created, events: [...created.events, ...receipt] };
  };

/**
 * `bot.update`, which puts on the list of what a bot asks about first only what `canAskOf` says it
 * can be asked about as the command leaves it: what an app is offered (`ShellBot.canAsk`).
 */
export const botUpdate =
  (canAskOf: () => (bot: AskingBot) => CanAsk): Decider =>
  (state, command, newId) => {
    const update = BOT_DECIDERS["bot.update"]!(state, command, newId);
    const row = state.bot(botIdOf(command));
    if ("refused" in update || row === undefined) return update;
    const payload = withEdit(row, command.payload);
    // Both were read as they should be, or the update would have been refused.
    const list = "askFirst" in payload ? (payload.askFirst as string[] | null) : null;
    const added = (list ?? []).filter((each) => !row.askFirst.includes(each));
    if (added.length === 0) return update;
    const agent = (payload.agent ?? row.agent) as BotAgent;
    const rules = "rules" in payload ? (payload.rules as BotRules | null) : row.rules;
    const can = canAskOf()({ id: row.id, agent, worksOn: row.worksOn, rules });
    const refused = askRefused(row.name, agent, added, can);
    return refused === undefined ? update : { refused };
  };

const decidesItself = (agent: BotAgent): string =>
  `${AGENT_NAMES[agent]} decides by itself when it asks. Nothing was changed.`;
const asksNow = (bot: string, agent: BotAgent): string =>
  `${bot} asks before changes, but ${AGENT_NAMES[agent]} decides that by itself. ` +
  `To use ${AGENT_NAMES[agent]}, turn off Ask before changes first. Nothing was changed.`;

/**
 * A command that can change a bot's agent or its Ask before changes, held to agents that decide by
 * themselves when to ask (`asksFirst`, `canAskFirst` in `agents/setup.ts`): a bot that asks first
 * goes to one only with the person's yes to that agent (`withoutAsking`, its kind), and asking is
 * never turned on there. The setting sent again as it is turns nothing on.
 */
export const heldToAsking =
  (asksFirst: (agent: unknown) => boolean) =>
  (decider: Decider): Decider =>
  (state, command, newId) => {
    const decided = decider(state, command, newId);
    if ("refused" in decided) return decided;
    const row = state.bot(botIdOf(command));
    const written = decided.events.find(({ kind }) => kind === "bot.set")?.payload.set as
      | Payload
      | undefined;
    if (row === undefined || written === undefined) return decided;
    const agent = (written.agent ?? row.agent) as BotAgent;
    if ((written.permissions ?? row.permissions) !== "ask" || asksFirst(agent)) return decided;
    if (row.permissions !== "ask") return { refused: decidesItself(agent) };
    return agent === row.agent || command.payload.withoutAsking === agent
      ? decided
      : { refused: asksNow(row.name, agent) };
  };

type MachineAtPress = {
  known?: boolean;
  name?: string;
  runs?: boolean;
  two?: boolean;
  connected?: boolean;
  reported?: boolean;
  ready?: string[];
  tooOldToAsk?: Record<string, string[]>;
};

function cantAskThere(row: BotRow, agent: BotAgent, there: MachineAtPress) {
  const tooOld = there.tooOldToAsk?.[agent] ?? [];
  const unasked = leftToAsk(row.askFirst, row.rules?.deny ?? []).filter((pattern) =>
    tooOld.includes(askKindOf(pattern)),
  );
  return unasked.length > 0
    ? tooOldToAskLine(there.name ?? "that machine", unasked, row.name)
    : undefined;
}

/** The commands that can leave a bot asking before changes where it didn't before. */
export const CAN_COME_TO_ASK = [
  "bot.create",
  "bot.update",
  "bot.make",
  "bot.copy",
  "bot.duplicate",
  "bot.relocate",
  "bot.runs-on.undo",
  "bot.setting.change",
] as const;

/**
 * One of those commands (`CAN_COME_TO_ASK`), held to where an agent can ask before
 * changes (`asksNotYet`, with the machine the bot works on, null for this engine's computer): no bot
 * comes to ask first where its agent can't. Nor does one with full access come to where that isn't
 * allowed either ("limited"), as it wouldn't run there. Nothing turns the setting off instead: that
 * is the person's to choose. A bot that is there already keeps its settings, and any other change of
 * it goes through.
 */
export const heldWhereItAsks =
  (cantAsk: CantAskYet) =>
  (decider: Decider): Decider =>
  (state, command, newId) => {
    const decided = decider(state, command, newId);
    if ("refused" in decided) return decided;
    const of = (kind: string) => decided.events.find((event) => event.kind === kind)?.payload;
    const made = of("bot.reserved")?.bot as Bot | undefined;
    const [written, moved] = [of("bot.set"), of("bot.relocated")];
    if (made !== undefined) {
      // A copy is reserved and placed on the original's computer in the same decision.
      const there = cantAsk(made.agent, (moved?.worksOn as string | undefined) ?? null);
      return there && (there === "limited" || made.permissions === "ask")
        ? { refused: notYetLine(there, AGENT_NAMES[made.agent], nameInLine(made.name)) }
        : decided;
    }
    const row = state.bot(String((written ?? moved)?.botId));
    if (row === undefined) return decided;
    const set = (written?.set ?? {}) as Payload;
    const agent = (set.agent ?? row.agent) as BotAgent;
    const worksOn = moved === undefined ? row.worksOn : (moved.worksOn as string | null);
    const asks = (set.permissions ?? row.permissions) === "ask";
    const there = cantAsk(agent, worksOn);
    const cant = there === "limited" || asks ? there : false;
    if (cant === false) return decided;
    const comesToAsk = asks && row.permissions !== "ask";
    const stays = !comesToAsk && agent === row.agent && worksOn === row.worksOn;
    return stays
      ? decided
      : { refused: notYetLine(cant, AGENT_NAMES[agent], nameInLine(row.name)) };
  };

/** The bot the person saw, even if another has since taken its id in the same clock tick. */
export function sameCopySource(bot: BotRow | undefined, source: unknown): boolean {
  if (bot === undefined || source === null || typeof source !== "object") return false;
  const { createdAt, botSequence } = source as Partial<BotRow>;
  return bot.createdAt === createdAt && bot.botSequence === botSequence;
}

/**
 * What `bot.duplicate` does. `ownTurn`: the run a bot makes the copy in. When it copies itself, its
 * agent waits on the call there, so that run alone keeps no copy from being made.
 */
export const duplicateBot = (
  state: StateView,
  command: Command,
  newId: () => string,
  ownTurn?: string,
): Decision =>
  decide(() => {
    if (COPIED.some((key) => key in command.payload)) return { refused: COPIED_REFUSED };
    const source = state.bot(botIdOf(command));
    if ("copySource" in command.payload && !sameCopySource(source, command.payload.copySource))
      return { refused: BOT_REPLACED };
    if (source === undefined) return { refused: "That bot does not exist." };
    if (source.status === "creating") return { refused: "That bot is still being made." };
    if (source.status !== "ready") return { refused: `That bot is ${source.status}.` };
    const { worksOn } = source;
    if (worksOn !== null && command.payload.worksOn === undefined) {
      return {
        refused: `${source.name} works on another computer, so Clawtrate can't duplicate it yet.`,
      };
    }
    if (worksOn !== (command.payload.worksOn ?? null))
      return { refused: `${source.name} changed computers. Open Duplicate again.` };
    if (worksOn !== null) {
      if (command.payload.copySource === undefined)
        return { refused: "Open Duplicate again to confirm which bot to copy." };
      const there = (command.payload.there ?? {}) as MachineAtPress;
      if (!there.known) return { refused: MACHINE_GONE_LINE };
      if (!there.runs) return { refused: REMOTE_TURNS_OFF };
      if (there.two) return { refused: moveFromTwoLine(there.name) };
      if (!there.connected || !there.reported || !there.ready?.includes(source.agent))
        return {
          refused: `${source.name} can't run on ${there.name ?? "that computer"} right now. Try again when it's connected and signed in.`,
        };
      const refused = cantAskThere(source, source.agent, there);
      if (refused) return { refused };
    }
    // Its files are read as they are: never while its agent may be writing them.
    if (state.botActiveTurns(source.id).some((id) => id !== ownTurn))
      return { refused: BUSY_SOURCE };
    const name = checkName(command.payload.name);
    const other = namedOther(state, name);
    if (other !== undefined) return { refused: nameTaken(other) };
    const { label, picture, agent, model, effort, fast, permissions, closedTo } = source;
    // A bot a newer build made on an agent this one doesn't offer is never copied.
    if (!isOffered(agent)) return { refused: NOT_OFFERED_LINE };
    const bot: Bot = {
      // Even a local copy may move to a computer that still has the purged bot's folder.
      id: freeId((id) => idTaken(state, id) || state.wasPurged(id), folderFor(name)),
      name,
      ...withLabel(label),
      picture,
      agent,
      model,
      effort,
      fast,
      permissions,
      // A copy is never more open than its source: this, and About you below.
      ...withClosedTo(closedTo),
      createdAt: command.at,
    };
    return {
      events: [
        {
          kind: "bot.reserved",
          // Its model counts where the source's does: its choice is the source's, not a new one.
          payload: {
            bot,
            filesFrom: source.id,
            subscription: source.subscription,
            modelSubscription: source.modelSubscription,
            ...(source.rules === null ? {} : { rules: source.rules }),
            ...(source.askFirst.length > 0 && { askFirst: source.askFirst }),
            ...(source.runsADay === null ? {} : { runsADay: source.runsADay }),
            ...(source.weekLimit === null ? {} : { weekLimit: source.weekLimit }),
            ...(source.macViewOnly && { macViewOnly: true }),
            ...(!source.usesProfile && { usesProfile: false }),
          },
        },
        ...(worksOn === null
          ? []
          : [{ kind: "bot.relocated", payload: { botId: bot.id, worksOn } }]),
        ...(closedTo === null
          ? []
          : [{ kind: "bot.closed", payload: { botId: bot.id, closedTo } }]),
        // Its copy has what it brought too, so it waits for the same choice.
        ...(needsSubscription(source)
          ? [{ kind: "bot.set", payload: { botId: bot.id, set: {}, chosen: false } }]
          : []),
        mainTaskCreated(bot.id, newId()),
      ],
      effects: [
        {
          kind: "bot.create",
          payload: {
            ...bot,
            botId: bot.id,
            copyOf: source.id,
            copySource: { createdAt: source.createdAt, botSequence: source.botSequence },
            // Who the shared skills are switched on by.
            ...(command.from && {
              from: { allowed: command.from.allowed, owner: command.from.owner },
            }),
          },
        },
      ],
      made: [bot.id],
    };
  });

/** Where the last look at a bot's files is kept (`lookOutside` in `changes.ts`). */
export const lastLookOf = (botId: string): string => `bot-look:${botId}`;
export const forgetLastLook = (db: DatabaseSync, botId: string): void => {
  db.prepare("DELETE FROM meta WHERE key = ?").run(lastLookOf(botId));
  forgetLateLooks(db, botId);
};
/** Where what couldn't be looked at then is kept (`finishLate`). */
export const lateLooksOf = (botId: string): string => `bot-look-late:${botId}`;
export const forgetLateLooks = (db: DatabaseSync, botId: string): void =>
  void db.prepare("DELETE FROM meta WHERE key = ?").run(lateLooksOf(botId));

/** Where what a bot's program last said it works without is kept, until it no longer asks first. */
export const saidWithoutOf = (botId: string): string => `asks-without:${botId}`;
const forgetSaidWithout = (db: DatabaseSync, botId: string): void =>
  void db.prepare("DELETE FROM meta WHERE key = ?").run(saidWithoutOf(botId));

export const BOT_DECIDERS: Record<string, Decider> = {
  /** What the turn runner reports, when `toolsReported` says it changes the list. */
  "bot.tools.report"(state, command) {
    const payload = toolsReported(state, command.payload);
    if (payload === undefined) return { events: [], effects: [] };
    return { events: [{ kind: "bot.tools.seen", payload }], effects: [] };
  },
  // A record with no agents to ask, such as a test's: every new bot asks first.
  "bot.create": botCreate(() => true),

  /**
   * A new bot from a ready one, named `name`: its label, settings and subscription as they are now, and
   * its own files (see `createBot`'s `copyOf`) as they are when the folder is made.
   */
  "bot.duplicate": (state, command, newId) => duplicateBot(state, command, newId),

  "bot.rename": (state, command) =>
    decide(() => {
      const name = checkName(command.payload.name);
      const rename = renameOf(command);
      // A bot's own name goes into a line in its task.
      if (rename.by === "bot" && NOT_ONE_LINE.test(name)) {
        throw new BotError("invalid", "a bot's name is one line of text");
      }
      // Its own name in another case is its own.
      const other = namedOther(state, name, botIdOf(command));
      if (other !== undefined) return { refused: nameTaken(other) };
      const row = state.bot(botIdOf(command));
      // `was`, the name the field opened on: a rename never overwrites a newer one. Without it
      // (a bot's own rename, a client before it) whatever the name is now is replaced.
      // shortcut: compared with the name written, not one a rename still writing will write; a
      // pending name would need its own column if two renames a few milliseconds apart matter.
      const { was } = command.payload;
      if (row !== undefined && was !== undefined && was !== row.name) {
        return { refused: BOT_NAME_CHANGED };
      }
      return requestWrite(row, ["ready"], ({ id }) => ({
        kind: "bot.change",
        payload: { botId: id, name, rename, requestId: command.id },
      }));
    }),

  /** Puts back the name the rename `renameId` replaced, while no other change came after it. */
  "bot.rename.undo": (state, command) =>
    decide(() => {
      const row = state.bot(botIdOf(command));
      const { renameId } = command.payload;
      if (row === undefined) return { refused: "That bot does not exist." };
      if (row.renameId !== renameId || row.previousName === null || row.pending > 0) {
        return { refused: NOTHING_TO_UNDO };
      }
      const name = row.previousName;
      const other = namedOther(state, name, row.id);
      if (other !== undefined) return { refused: nameTaken(other) };
      return requestWrite(row, ["ready"], ({ id }) => ({
        kind: "bot.change",
        payload: { botId: id, name, rename: { id: command.id, by: "undo", undoes: renameId } },
      }));
    }),

  "bot.update": (state, command, newId) =>
    decide(() => {
      const payload = withEdit(state.bot(botIdOf(command)), command.payload);
      const change: Payload = {};
      if ("label" in payload) change.label = checkLabel(payload.label);
      if ("agent" in payload) change.agent = agentOf(payload.agent);
      if ("model" in payload) change.model = checkSetting(payload.model, "model");
      if ("effort" in payload) change.effort = checkSetting(payload.effort, "effort");
      if ("fast" in payload) change.fast = checkFast(payload.fast);
      if ("usesProfile" in payload) {
        if (typeof payload.usesProfile !== "boolean") {
          throw new BotError("invalid", "usesProfile is true or false");
        }
        change.uses_profile = payload.usesProfile;
      }
      if ("permissions" in payload) {
        change.permissions = checkOneOf(PERMISSIONS, payload.permissions, "permissions");
      }
      // `[]` (or null) opens it to every bot again.
      const closing = "closedTo" in payload;
      const closedTo = closing ? checkClosedTo(payload.closedTo, botIdOf(command)) : null;
      // Null clears them. Only a person's command sets them: the bot's own agent has no way to.
      const ruling = "rules" in payload;
      const rules = ruling ? checkRules(payload.rules) : null;
      if (rules !== null && "refused" in rules) return { refused: rules.refused };
      const ruled = { kind: "bot.ruled", payload: { botId: botIdOf(command), rules } };
      // The same for the tools it asks about before each use.
      const asking = "askFirst" in payload;
      const askFirst = asking ? checkAskFirst(payload.askFirst) : [];
      if ("refused" in askFirst) return { refused: askFirst.refused };
      const asked = { kind: "bot.asks-first", payload: { botId: botIdOf(command), askFirst } };
      // Null turns the limit off. What is going or waiting is never cut by a new one.
      const limiting = "runsADay" in payload;
      if (limiting && payload.runsADay !== null && !isRunsADay(payload.runsADay)) {
        throw new BotError("invalid", `runs a day is a whole number from 1 to ${RUNS_A_DAY_MAX}`);
      }
      const limited = {
        kind: "bot.limited",
        payload: { botId: botIdOf(command), runsADay: payload.runsADay },
      };
      // Null removes it. What is going or already waiting is never cut by a new one.
      const weekly = "weekLimit" in payload;
      if (weekly && payload.weekLimit !== null && !isWeekLimitAsked(payload.weekLimit)) {
        throw new BotError(
          "invalid",
          `a weekly limit is a whole number of tokens from ${WEEK_TOKENS_MIN} to ` +
            `${WEEK_TOKENS_MAX}, with pause and once, or null`,
        );
      }
      const weekAsked = weekly ? (payload.weekLimit as WeekLimitAsked | null) : null;
      // The end that a one-week limit had, to put it back: refused once that has passed.
      const { weekLimitUntil: ends } = payload;
      if (ends !== undefined && !(weekAsked?.once && Number.isSafeInteger(ends))) {
        throw new BotError("invalid", "weekLimitUntil is the end of a limit for one week");
      }
      const weekLimited = {
        kind: "bot.week-limited",
        payload: { botId: botIdOf(command), weekLimit: weekLimitKept(weekAsked, command.at) },
      };
      const row = state.bot(botIdOf(command));
      if (row === undefined) return { refused: "That bot does not exist." };
      // `madeAt`, when the bot the person chose for was made: one remade under its id is another.
      if ("madeAt" in payload && payload.madeAt !== row.createdAt) return { refused: BOT_REPLACED };
      if (ends !== undefined && command.at >= (ends as number)) return WEEK_OVER;
      // Only Remove: an action gets on the list by a person's "Always allow" alone (`putOnAllowed`).
      const allowing = "allowed" in payload;
      const allowed = allowing ? checkAllowed(payload.allowed, row.allowed) : [];
      if ("refused" in allowed) return { refused: allowed.refused };
      // An older app sends the visible list back whole. It never saw the scoped reads.
      if ("allowed" in command.payload)
        for (const read of row.allowed.filter(scopedRead))
          if (!allowed.some((entry) => sameAllowed(entry, read))) allowed.push(read);
      const kept = { kind: "bot.allowed", payload: { botId: row.id, allowed } };
      const limitWritten = (setting: string) =>
        settingWritten(state, settingKey(setting, row.id), command.id);
      const recordOnly = [
        ...(ruling ? [ruled] : []),
        ...(asking ? [asked, ...asksFirstWritten(state, row, askFirst, command.id)] : []),
        ...(allowing ? [kept] : []),
        ...(limiting ? [limited, ...limitWritten("run-limit")] : []),
        ...(weekly ? [weekLimited, ...limitWritten("week-limit")] : []),
      ];
      // `labelWas`, the label the field opened on (null for none): only the label is held to it.
      if ("labelWas" in payload && payload.labelWas !== row.label) {
        return { refused: BOT_LABEL_CHANGED };
      }
      // `effortWas`, the effort the menu showed (null for none): another device's choice stays. One
      // the bot already has is taken, as a second tap after a lost reply sends.
      if (
        "effortWas" in payload &&
        payload.effortWas !== row.effort &&
        change.effort !== row.effort
      ) {
        return { refused: BOT_EFFORT_CHANGED };
      }
      // A newer build's bot on an agent this one doesn't offer: its row is never changed here, a
      // move between subscriptions included.
      if (!isOffered(row.agent)) return { refused: NOT_OFFERED_LINE };
      if (row.arriving && "subscription" in payload) return { refused: STILL_ARRIVING };
      const agent = (change.agent ?? row.agent) as BotAgent;
      // Set only where its program says what a run used. One kept goes on with a change of agent.
      if (weekAsked !== null && !countsTokens(agent))
        return { refused: WEEK_LIMIT_NOT_HELD(agent) };
      // One it already has goes on with a change of agent, whose bot then doesn't run.
      const added = askFirst.filter((each) => !row.askFirst.includes(each));
      const cannot = notAsked(added, ASKS_HELD[agent]);
      if (cannot.length > 0)
        return { refused: `${AGENT_NAMES[agent]} can't be held to ${cannot.join(", ")}.` };
      // A new agent without a subscription named runs on that agent's default.
      const named =
        "subscription" in payload
          ? subscriptionFor(state, payload.subscription, agent)
          : agent === row.agent
            ? undefined
            : agent;
      // On another machine only a move, which checks the sign-in there, changes what it runs on;
      // the one it runs on, named again, changes nothing and is no choice made here.
      const there = row.worksOn !== null && command.kind !== "bot.relocate";
      if (there && (agent !== row.agent || (named !== undefined && named !== row.subscription))) {
        return settingRefusal(onAMachineLine(row.name), { part: "runs-on", botId: row.id });
      }
      const subscription = there ? undefined : named;
      // Moved to a subscription of an agent that needs a model chosen, with none named: it starts
      // on that one's own, as a new bot does, since a choice made elsewhere is no choice there. With
      // none known, another agent's model goes too: it is none of this one's. A bot of that agent
      // with no model gets none by itself: the person chooses. Nor does Undo take one it had none of.
      const hasNone = agent === row.agent && row.model === null;
      const unnamed = change.model === null && command.kind !== "bot.runs-on.undo";
      if (
        CHOICE_REQUIRED[agent] &&
        subscription !== undefined &&
        (!("model" in payload) || (agent !== row.agent && unnamed)) &&
        !hasNone
      ) {
        const starting = startingModel(state, subscription);
        if (starting !== null || agent !== row.agent) change.model = starting;
      }
      const model = "model" in change ? (change.model as string | null) : row.model;
      // Only a move names where it is to work.
      const worksOn =
        command.kind === "bot.relocate" ? (payload.worksOn as string | null) : row.worksOn;
      const on = { agent, subscription: subscription ?? row.subscription, model, worksOn };
      const held = googleChoiceRefused(state, command, row, on);
      if (held !== undefined) return { refused: held };
      // A change of model or subscription alone keeps the saved effort, even when the
      // new model doesn't list it. Only check a level the command asks to save.
      if (
        command.kind === "bot.update" &&
        !row.arriving &&
        typeof command.payload.effort === "string" &&
        effortRefused(state, on, command.payload.effort)
      )
        return EFFORT_NOT_OFFERED;
      // Rules and the limit live in the record alone: nothing of the bot's files changes with them.
      if (
        Object.keys(change).length === 0 &&
        !closing &&
        subscription === undefined &&
        recordOnly.length > 0
      ) {
        return { events: recordOnly, effects: [] };
      }
      if (Object.keys(change).length === 0 && !closing) {
        if (subscription === undefined) return { refused: "Nothing to change." };
        if (row.status !== "ready") return { refused: `That bot is ${row.status}.` };
        const subscribed = { kind: "bot.subscribed", payload: { botId: row.id, subscription } };
        const to = { agent, subscription, model: row.model, effort: row.effort };
        // A retry not run on the subscription it left is not run on this one.
        return {
          events: withRunsOnLine(state, command, newId, row, to, [
            ...cancelRetriesForMove(state, row.id, subscription),
            subscribed,
          ]),
          effects: [],
        };
      }
      // The settings are the record's from this commit, whatever the file says or whether it can
      // be written; the write that follows catches the file up. With a new agent, the
      // subscription changes with them.
      const decided = requestWrite(row, ["ready"], ({ id }) => ({
        kind: "bot.change",
        payload: { botId: id },
      }));
      if ("refused" in decided) return decided;
      const events = [...decided.events];
      if (Object.keys(change).length > 0 || subscription !== undefined) {
        const set: Payload = { ...change, ...(subscription === undefined ? {} : { subscription }) };
        // A menu sends what stands beside what was chosen: that is no change of it (`changed-since.ts`).
        const now: Payload = { ...row, uses_profile: row.usesProfile };
        const same = Object.keys(set).filter((name) => isDeepStrictEqual(set[name], now[name]));
        if (subscription !== undefined)
          events.push(...cancelRetriesForMove(state, row.id, subscription));
        // Only a subscription the person named is chosen, and never one on another machine.
        const chosen = "subscription" in payload && !there ? true : undefined;
        events.push({
          kind: "bot.set",
          payload: {
            ...{ botId: row.id, set },
            ...(same.length > 0 && { same }),
            ...(chosen !== undefined && { chosen }),
          },
        });
      }
      // Another agent has none of the models its chats chose for themselves: they go by the bot again.
      if (agent !== row.agent)
        for (const taskId of state.tasksOnTheirOwn(row.id))
          events.push({ kind: "task.model.set", taskId, payload: { model: null, effort: null } });
      // The chat the person asked its bot in goes by the bot's model with it, keeping an effort of its
      // own that the model takes.
      const chat = askedIn(state, command, row.id);
      if (agent === row.agent && chat !== undefined && chat.model !== null) {
        const payload = {
          model: null,
          ...(chat.effort !== null && effortRefused(state, on, chat.effort) && { effort: null }),
        };
        events.push(
          { kind: "task.model.set", taskId: chat.id, payload },
          ...settingWritten(state, settingKey("chat-model", chat.id), command.id),
        );
      }
      // A card asking to turn it off stands for the setting as it was.
      if ("permissions" in change && change.permissions !== row.permissions)
        events.push(...closedByChange(state, row.id));
      if (closing) events.push({ kind: "bot.closed", payload: { botId: row.id, closedTo } });
      // A bot's lines of its earlier changes of these lose their Undo.
      const written = (setting: string) =>
        settingWritten(state, settingKey(setting, row.id), command.id);
      if (closing && !isDeepStrictEqual(closedTo, row.closedTo))
        events.push(...written("messages-from"));
      if ("uses_profile" in change && change.uses_profile !== row.usesProfile)
        events.push(...written("reads-about-you"));
      if ("fast" in change && change.fast !== row.fast) events.push(...written("fast-mode"));
      if ("effort" in change && change.effort !== row.effort) events.push(...written("bot-effort"));
      if ("permissions" in change && change.permissions !== row.permissions)
        events.push(...written("bot-asks"));
      events.push(...recordOnly);
      const effort = "effort" in change ? (change.effort as string | null) : row.effort;
      const to = { agent, subscription: on.subscription, model, effort };
      return { ...decided, events: withRunsOnLine(state, command, newId, row, to, events) };
    }),

  /**
   * A person moves the bot `botId` to work on the machine `worksOn` (null: this engine), on the
   * subscription `subscription` there, from its next message on. `there` is what the server found there
   * as the command came, never the client's: a machine gone, not connected, or without that
   * subscription signed in changes nothing, and the refusal says why. A machine runs only its own
   * sign-in of each agent, named by the agent's kind, so a name matching one here never chooses.
   * A turn under way finishes where it started, and one waiting stays bound where it was sent.
   */
  "bot.relocate": (state, command, newId) =>
    decide(() => {
      const { worksOn, subscription } = command.payload;
      const there = (command.payload.there ?? {}) as MachineAtPress;
      const row = state.bot(botIdOf(command));
      if (row === undefined) return { refused: "That bot does not exist." };
      if (row.arriving) return { refused: STILL_ARRIVING };
      if (worksOn !== null && typeof worksOn !== "string") {
        throw new BotError("invalid", "worksOn is a machine's id or null");
      }
      const found = typeof subscription === "string" ? state.subscription(subscription) : undefined;
      if (found === undefined) throw new BotError("invalid", "that subscription does not exist");
      // On the same machine, it is another of that machine's sign-ins: its Runs on. Back from a
      // machine with none chosen here, the one it was left on is chosen by naming it.
      if (worksOn === row.worksOn && found.id === row.subscription && !needsSubscription(row)) {
        return { refused: "Nothing to change." };
      }
      if (worksOn !== null) {
        if (there.known !== true) return { refused: MACHINE_GONE_LINE };
        if (there.runs !== true) return { refused: REMOTE_TURNS_OFF };
        if (there.two === true) return { refused: twoConnectedLine(there.name, row.name) };
        if (there.connected !== true) return { refused: notConnectedLine(there.name, row.name) };
        if (there.reported !== true) return { refused: notReportedLine(there.name, row.name) };
        if (found.id !== found.agent)
          throw new BotError("invalid", "a machine runs its own sign-in");
      }
      if (!(there.ready ?? []).includes(found.id)) {
        return { refused: signedOutThereLine(AGENT_NAMES[found.agent], there.name, row.name) };
      }
      const refused = cantAskThere(row, found.agent, there);
      if (refused) return { refused };
      // Another agent starts on that agent's own default, as a new bot on it would.
      const other = found.agent === row.agent ? {} : { agent: found.agent, effort: null };
      const model =
        found.agent === row.agent || CHOICE_REQUIRED[found.agent] ? {} : { model: null };
      const payload = { botId: row.id, subscription: found.id, worksOn, ...other, ...model };
      const update = BOT_DECIDERS["bot.update"]!(state, { ...command, payload }, newId);
      if ("refused" in update) return update;
      const moved = { kind: "bot.relocated", payload: { botId: row.id, worksOn } };
      return { ...update, events: [...update.events, moved] };
    }),

  /**
   * Puts back what a bot's own change `changeId` of what the bot `botId` runs on replaced, in the
   * one `bot.update` that change was, while the bot still runs on all of what it set and nothing
   * chose any of it since; its line says so. A chat that lost a model or an effort of its own to
   * that change has them again, unless it has one of its own by now or may not. A bot made under
   * that id after the change is another bot: nothing of it is undone.
   */
  "bot.runs-on.undo": (state, command, newId) =>
    decide(() => {
      const { botId, changeId } = command.payload;
      const found = typeof changeId === "string" ? state.runsOnLine(changeId) : undefined;
      const messageId = found?.messageId;
      const message = messageId === undefined ? undefined : state.message(messageId);
      const shown = message?.line;
      if (shown?.kind !== "runs-on-changed" || shown.undone || shown.botId !== botId) {
        return { refused: RUNS_ON_NOTHING_TO_UNDO };
      }
      const row = state.bot(shown.botId);
      if (row === undefined) return { refused: "That bot does not exist." };
      if (row.botSequence > found!.sequence) return { refused: RUNS_ON_NOTHING_TO_UNDO };
      const { from, to } = shown;
      if (
        shown.replacedBy !== undefined ||
        row.agent !== to.agent ||
        row.subscription !== to.subscriptionId ||
        row.model !== to.modelId ||
        row.effort !== to.effort
      ) {
        return { refused: RUNS_ON_CHANGED_SINCE };
      }
      const back = {
        botId: row.id,
        agent: from.agent,
        subscription: from.subscriptionId,
        model: from.modelId,
        effort: from.effort,
      };
      const put = BOT_DECIDERS["bot.update"]!(state, { ...command, payload: back }, newId);
      if ("refused" in put) return put;
      const was = { ...row, ...from, subscription: from.subscriptionId, model: from.modelId };
      const chats = (shown.chats ?? []).flatMap(({ taskId, model, effort }) => {
        const chat = state.task(taskId);
        if (chat?.botId !== row.id || chat.model !== null) return [];
        // One that kept its own effort through the change has that one still.
        if (chat.effort !== null && chat.effort !== effort) return [];
        const own = { ...was, model: model ?? was.model };
        if (googleChoiceRefused(state, command, row, own, was) !== undefined) return [];
        return [{ kind: "task.model.set", taskId, payload: { model, effort } }];
      });
      const undone = {
        kind: "bot.runs-on.undone",
        taskId: message!.taskId,
        payload: { changeId, messageId },
      };
      return { ...put, events: [...put.events, ...chats, undone] };
    }),

  "bot.picture": (state, command) =>
    decide(() => {
      const { stored } = storedPicture(command.payload.picture);
      const row = state.bot(botIdOf(command));
      const { was, by, taskId } = command.payload;
      const own = command.id.startsWith(REPORT_ID_PREFIX) && by === "bot";
      // The revision goes up only once the file is written. A queued picture has claimed it too.
      if (
        row &&
        was !== undefined &&
        (was !== row.pictureRev || state.botWorkWaiting(row.id, "bot.picture"))
      ) {
        return { refused: PICTURE_REFUSED["picture-changed"] };
      }
      return requestWrite(row, ["ready"], ({ id }) => ({
        kind: "bot.picture",
        payload: {
          ...{ botId: id, picture: stored, requestId: command.id },
          ...(own && typeof taskId === "string" && { asked: { taskId } }),
        },
      }));
    }),

  /**
   * A bot at work is refused, as Import Undo counts on, unless `stopWork` asks for its own turns
   * to be stopped first. An engine before `stopWork` ignores it and refuses. With `seen`, one with
   * a message after it in any of its tasks is refused too, before anything stops.
   * With `reviewedApps` the folder goes too. Other apps than those shown keep the bot listed.
   */
  "bot.remove": (state, command) =>
    decide(() => {
      const botId = botIdOf(command);
      const stops = command.payload.stopWork === true;
      if (!stops && state.botTurnRunning(botId)) return { refused: WORKING };
      const row = state.bot(botId);
      const by = deletedBy(state, command);
      const removed = stops
        ? stoppingRemoval(state, row, command.at, by)
        : removal(row, command.at, by);
      if ("refused" in removed) return removed;
      const unseen = unseenMessages(state, command, { botId });
      if (unseen !== undefined) return unseen;
      if (command.payload.reviewedApps !== undefined) {
        const refused = unsaidApps(state, command, "bot", state.botUnsavedApps(botId));
        if (refused !== undefined) return { refused };
      }
      return removed;
    }),

  /** With `later`, as `putBack`; without, the Undo right after a delete. */
  "bot.restore": (state, command) =>
    decide(() =>
      command.payload.later === true
        ? putBack(state, botIdOf(command))
        : restoration(state.bot(botIdOf(command))),
    ),

  /**
   * Puts back a bot whose purge was refused, for the engine alone. One without a folder is listed as
   * one whose folder is missing, so its unsaved apps can be reached and deleted from there.
   */
  "bot.kept": (state, command) =>
    decide(() => {
      const row = state.bot(botIdOf(command));
      return row?.status === "removed" && row.removedEntry === null
        ? settled({ botId: row.id, status: "failed", failure: "missing" })
        : restoration(row);
    }),

  "bot.purge": (state, command) =>
    decide(() => {
      const botId = botIdOf(command);
      if (state.botTurnRunning(botId)) return { refused: WORKING };
      const refused = unsaidApps(state, command, "bot", state.botUnsavedApps(botId));
      if (refused !== undefined)
        // The server puts it back on the list then (`bot.kept`), and the app waits for it.
        return state.bot(botId)?.status === "removed"
          ? { refused, refusedKind: "bot-kept" }
          : { refused };
      return requestWrite(state.bot(botId), ["removed"], ({ id, removedEntry }) => ({
        kind: "bot.purge",
        payload: { botId: id, entry: removedEntry, ...deletedBy(state, command) },
      }));
    }),

  "bot.folder"(state, { payload }) {
    const botId = String(payload.botId);
    const row = state.bot(botId);
    if (row?.status === "ready" && payload.unverified) return settled({ botId, unverified: true });
    if (row === undefined) return NOTHING;
    const marked = state.folderHeld(botId) !== undefined;
    if (payload.held) return row.status === "ready" && !marked ? heldChanged(botId, true) : NOTHING;
    if (!payload.missing && marked) {
      const open = heldChanged(botId, false);
      // A full look finds a bot back that was missing its folder too, unless queued work has to.
      if (row.failure !== "missing" || !payload.full || state.botWorkWaiting(botId)) return open;
      const back = { kind: "bot.settled", payload: { botId, status: "ready", failure: null } };
      return { ...open, events: [...open.events, back] };
    }
    if (state.botWorkWaiting(botId)) {
      // The queued work settles the row, which stays ready for it. A folder found gone meanwhile is
      // kept on it, so Check again and that work check a folder put back as a returning one, until
      // the work writes it or finds it gone.
      return payload.missing && row.status === "ready" && row.failure !== "missing"
        ? settled({ botId, failure: "missing" })
        : NOTHING;
    }
    if (payload.missing && row.status === "ready") {
      return settled({ botId, status: "failed", failure: "missing" });
    }
    if (!payload.missing && row.failure === "missing") {
      return settled({ botId, status: "ready", failure: null });
    }
    return NOTHING;
  },

  /** The report of a bot's file work. Never refused, so the work is never run again. */
  "bot.settle"(state, command, newId) {
    const { removalSequence, botId } = command.payload;
    if (removalSequence !== undefined) {
      const original = state.bot(String(botId));
      if (original?.botSequence !== removalSequence) return NOTHING;
      // Another device moved this same bot first. Keep its restore entry and
      // record the outcome of Undo without announcing a second removal.
      if (original.status === "removed") return settled({ botId, done: 1, alreadyRemoved: true });
    }
    const done = catchUp(state, command, settle(state, command, newId));
    const decided = backWithNumber(state, command, done);
    if ("refused" in decided) return decided;
    const back = decided.events.find(({ kind }) => kind === "bot.settled")?.payload.name;
    const lines = [
      ...deletionLines(state, command, newId, back),
      ...pictureLines(state, command, newId, decided.events),
    ];
    return { ...decided, events: [...decided.events, ...lines] };
  },

  /**
   * At start, the bots root as found (`found`, the valid bots; `present`, every folder) against
   * the rows; `held`, those whose settings file can't be opened now, which is kept of any that is
   * ready. A row whose work is still queued is left to it otherwise. A folder with the id of a removed
   * bot is moved to a new id and adopted, so both can be had. Nothing is deleted.
   */
  "bot.check"(state, command, newId) {
    const found = command.payload.found as Bot[];
    const present = new Set(command.payload.present as string[]);
    const heldNow = new Set(command.payload.held as string[] | undefined);
    // Windows checks some folders later. Their answers must never settle another bot's row.
    const deferred = new Set(command.payload.deferred as string[] | undefined);
    const checked = command.payload.checked;
    const unknown = new Map(found.map((bot) => [bot.id, bot]));
    const reserved = new Set<string>();
    const events: NewEvent[] = [];
    const effects: NewEffect[] = [];
    for (const row of state.bots()) {
      if (deferred.has(row.id) || (checked !== undefined && row.id !== checked)) continue;
      const bot = unknown.get(row.id);
      unknown.delete(row.id);
      const own = bot !== undefined && bot.createdAt === row.createdAt;
      const marked = state.folderHeld(row.id) !== undefined;
      const closed = row.status === "ready" && !own && heldNow.has(row.id);
      if (closed ? !marked : own && marked) events.push(...heldChanged(row.id, closed).events);
      if (state.botWorkWaiting(row.id)) {
        // As for a read during queued work, keep the row for the write and the loss for turns: its
        // folder gone, or another bot's at its path.
        const lost = bot === undefined ? !present.has(row.id) : !own;
        if (row.status === "ready" && row.failure !== "missing" && lost) {
          events.push({ kind: "bot.settled", payload: { botId: row.id, failure: "missing" } });
        }
        continue;
      }
      if (row.status === "removed") {
        if (bot === undefined) continue;
        const taken = (id: string) => idTaken(state, id) || present.has(id) || reserved.has(id);
        const id = freeId(taken, row.id);
        reserved.add(id);
        events.push({
          kind: "bot.reserved",
          payload: { bot: { ...bot, id }, filesFrom: row.id },
        });
        events.push(mainTaskCreated(id, newId()));
        effects.push({ kind: "bot.move", payload: { botId: id, from: row.id } });
        continue;
      }
      let patch: Payload = {};
      if ((row.status === "creating" || row.status === "failed") && own) {
        patch = { status: "ready", bot, failure: null, ...pictured(row, bot) };
      } else if (row.status === "ready" && row.failure === "missing" && own) {
        // The queued change already set the bot's settings. Only its folder was missing.
        patch = { failure: null };
      } else if (row.status === "creating") {
        patch = { status: "failed", failure: "interrupted" };
      } else if (row.status === "ready" && !own && !closed) {
        if (bot || !present.has(row.id)) patch = { status: "failed", failure: "missing" };
        // A present folder with unreadable settings can still run from the record.
        else if (isOffered(row.agent)) patch = { unverified: true };
      }
      if (Object.keys(patch).length > 0 || row.pending > 0) {
        events.push({
          kind: "bot.settled",
          payload: { botId: row.id, done: row.pending, ...patch },
        });
      }
      // A failed make whose folder is found whole is made after all: its line says so now.
      if (row.status === "creating" || patch.status === "ready") {
        events.push(...madeLine(state, row.id, patch.status === "ready", newId, events));
        events.push(...botProposalSettled(state, row, patch.status === "ready"));
      }
    }
    for (const bot of unknown.values()) {
      events.push({ kind: "bot.adopted", payload: { bot } }, mainTaskCreated(bot.id, newId()));
    }
    // An adopted folder's id is a new bot's: no list that still named it keeps it.
    const adopted = new Set(unknown.keys());
    for (const { id, agent, closedTo } of state.bots()) {
      if (!Array.isArray(closedTo) || !closedTo.some((each) => adopted.has(each))) continue;
      // A newer build's bot on an agent this one doesn't offer keeps its row as it is.
      if (!isOffered(agent)) continue;
      const kept = closedTo.filter((each) => !adopted.has(each));
      const payload = { botId: id, closedTo: kept.length === 0 ? null : kept };
      const key = settingKey("messages-from", id);
      events.push({ kind: "bot.closed", payload }, ...settingWritten(state, key, command.id));
    }
    return { events, effects };
  },

  /**
   * The engine's own, once a machine bots work on has ended, however it ended: each bot that
   * worked there is back here, and starts nothing until a person chooses a subscription for it,
   * whatever was chosen here before. Its chat says so, naming this computer (`here`) and that one
   * (`there`). A turn waiting for that machine stays bound to it. What any
   * bot was allowed for good there leaves its list.
   */
  "machine.gone"(state, command, newId) {
    const { machineId, here, there } = command.payload;
    const back = state.bots().filter((bot) => bot.worksOn === machineId);
    const allowed = state.bots().flatMap((bot): NewEvent[] => {
      const left = bot.allowed.filter(({ on }) => on !== machineId);
      if (left.length === bot.allowed.length) return [];
      return [{ kind: "bot.allowed", payload: { botId: bot.id, allowed: left } }];
    });
    if (back.length === 0) return { events: allowed, effects: [] };
    const payload = { machineId, botIds: back.map((bot) => bot.id) };
    const lines = back.flatMap((bot) => {
      const main = state.mainTask(bot.id);
      const text = backHereLine(bot.name, here, there);
      return main === undefined ? [] : [line(state, main.id, text, newId)];
    });
    return { events: [{ kind: "machine.gone", payload }, ...lines, ...allowed], effects: [] };
  },
};

/** A new row, open to everyone whatever its `bot.json` says: only `bot.closed` closes one. */
const insertBot = (
  db: DatabaseSync,
  bot: Bot,
  status: BotStatus,
  sequence: number,
  subscription: string = bot.agent,
): void => {
  db.prepare(
    `INSERT INTO bots (id, name, label, picture_json, agent, model, effort, fast, permissions,
       created_at, status, subscription, bot_sequence, picture_rev, instructions_rev)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       COALESCE((SELECT rev + 1 FROM purged_picture_revs WHERE bot_id = ?), 0) + ?,
       COALESCE((SELECT rev + 1 FROM purged_picture_revs WHERE bot_id = ?), 0))`,
  ).run(
    bot.id,
    bot.name,
    bot.label ?? null,
    JSON.stringify(bot.picture),
    bot.agent,
    bot.model,
    bot.effort,
    bot.fast === true ? 1 : 0,
    bot.permissions,
    bot.createdAt,
    status,
    subscription,
    sequence,
    bot.id,
    // A bot found ready has its picture already; one being made has it when its work settles.
    status === "ready" && bot.picture !== null ? 1 : 0,
    bot.id,
  );
};

/** A bot whose subscription is not of its agent, or no longer exists, runs on its agent's default. */
function keepSubscription(db: DatabaseSync, id: string): void {
  db.prepare(
    `UPDATE bots SET subscription = agent WHERE id = ? AND subscription IS NOT agent
       AND NOT EXISTS (SELECT 1 FROM subscriptions
         WHERE subscriptions.id = bots.subscription AND subscriptions.agent = bots.agent)`,
  ).run(id);
}

const botOf = (event: StoredEvent): Bot => event.payload.bot as Bot;

/** Each setting's column, and its value as the column keeps it. */
const SETTING_COLUMNS: Record<string, (value: unknown) => string | number | null> = {
  label: (value) => (value == null ? null : String(value)),
  agent: String,
  model: (value) => (value == null ? null : String(value)),
  effort: (value) => (value == null ? null : String(value)),
  fast: (value) => (value === true ? 1 : 0),
  uses_profile: (value) => (value === true ? 1 : 0),
  permissions: String,
  subscription: String,
};

/** Writes the settings `set` names into the bot's row. */
function setColumns(db: DatabaseSync, id: string, set: Payload, sequence: number): void {
  if ("agent" in set)
    db.prepare("UPDATE bots SET grant_since = ? WHERE id = ? AND agent <> ?").run(
      sequence,
      id,
      String(set.agent),
    );
  for (const [key, column] of Object.entries(SETTING_COLUMNS)) {
    if (!(key in set)) continue;
    db.prepare(`UPDATE bots SET ${key} = ? WHERE id = ?`).run(column(set[key]), id);
  }
}

/** The bot's tasks, for the statements that clear them. */
const TASKS = "SELECT id FROM tasks WHERE bot_id = ?";

/** What a bot's move sets: a write of any of them chose what the bot runs on again. */
const MOVED = ["agent", "subscription", "model", "effort"];

/**
 * Marks the lines of the bot's own changes to its effort and fast mode (`bots/run-settings.ts`)
 * that the write `commandId` of `set` comes after, so their Undo never replaces it, even once the
 * setting is again as a change left it. A new model that keeps the effort or fast mode as it was
 * chose none. Read before `set` is written; a change's own line comes after its write.
 */
function markReplaced(db: DatabaseSync, id: string, set: Payload, commandId: string): void {
  const was = db.prepare("SELECT effort, fast FROM bots WHERE id = ?").get(id);
  for (const setting of ["effort", "fast"]) {
    if (!(setting in set)) continue;
    if ("model" in set && SETTING_COLUMNS[setting]!(set[setting]) === was?.[setting]) continue;
    markLines(db, id, "run-setting-changed", commandId, setting);
  }
  if (MOVED.some((setting) => setting in set)) markMovesReplaced(db, id, commandId);
}

/** Marks the bot's lines of `kind`, for `setting` where the kind has several, as before `commandId`. */
function markLines(
  db: DatabaseSync,
  id: string,
  kind: string,
  commandId: string,
  setting: string | null = null,
): void {
  db.prepare(
    `UPDATE messages SET line_json = json_set(line_json, '$.replacedBy', ?)
     WHERE task_id IN (${TASKS}) AND line_json IS NOT NULL
       AND json_extract(line_json, '$.kind') = ?
       AND json_extract(line_json, '$.setting') IS ?
       AND json_extract(line_json, '$.undone') = 0
       AND json_extract(line_json, '$.replacedBy') IS NULL`,
  ).run(commandId, id, kind, setting);
}

/**
 * Marks the lines that moved the bot `id`, in whichever bot's task, as `markReplaced` marks its
 * effort's. One marked by a change of the bot's own effort that isn't undone is marked by this
 * write instead: taking that effort back would not take this write back.
 */
function markMovesReplaced(db: DatabaseSync, id: string, commandId: string): void {
  db.prepare(
    `UPDATE messages SET line_json = json_set(line_json, '$.replacedBy', ?)
     WHERE line_json IS NOT NULL
       AND json_extract(line_json, '$.kind') = 'runs-on-changed'
       AND json_extract(line_json, '$.botId') = ?
       AND json_extract(line_json, '$.undone') = 0
       AND (json_extract(line_json, '$.replacedBy') IS NULL
         OR json_extract(line_json, '$.replacedBy') IN (
           SELECT json_extract(line_json, '$.changeId') FROM messages
           WHERE line_json IS NOT NULL
             AND json_extract(line_json, '$.kind') = 'run-setting-changed'
             AND json_extract(line_json, '$.botId') = ?
             AND json_extract(line_json, '$.undone') = 0))`,
  ).run(commandId, id, id);
}

/**
 * The change `changeId` was undone by the command `undoId`: a line it alone came after can be
 * undone again. A line kept before these marks has none until the Undo's own write marks it, which
 * is no newer choice.
 */
export const changeTakenBack = (db: DatabaseSync, changeId: string, undoId: string): void =>
  void db
    .prepare(
      `UPDATE messages SET line_json = json_remove(line_json, '$.replacedBy')
       WHERE line_json IS NOT NULL AND json_extract(line_json, '$.replacedBy') IN (?, ?)`,
    )
    .run(changeId, undoId);

/**
 * A model chosen now is kept with the subscription the bot runs on now (its agent's default when
 * the row names none, as `toBot` reads it); no model, none.
 */
const keepChoice = (db: DatabaseSync, botId: string): void => {
  db.prepare(
    `UPDATE bots SET model_subscription =
       CASE WHEN model IS NULL THEN NULL ELSE COALESCE(subscription, agent) END
     WHERE id = ?`,
  ).run(botId);
};

/** A bot's weekly limit as its row keeps it; null removes it. */
const keepWeekLimit = (db: DatabaseSync, botId: string, limit: KeptWeekLimit | null): void => {
  db.prepare("UPDATE bots SET week_tokens = ?, week_pause = ?, week_until = ? WHERE id = ?").run(
    limit?.tokens ?? null,
    limit === null || limit.pause ? 1 : 0,
    limit?.until ?? null,
    botId,
  );
};

/** Writes the tools a bot asks about before each use. */
const keepAskFirst = (db: DatabaseSync, botId: string, askFirst: readonly string[]): void => {
  const json = askFirst.length === 0 ? null : JSON.stringify(askFirst);
  db.prepare("UPDATE bots SET ask_first_json = ? WHERE id = ?").run(json, botId);
};

/** A bot that starts with files another wrote has read of a Google account what that one had. */
const markFilesFrom = (db: DatabaseSync, botId: string, filesFrom: unknown): void => {
  if (typeof filesFrom === "string") markGoogleRead(db, botId, googleReads(db, filesFrom));
};

export const BOT_PROJECTORS: Record<string, Projector> = {
  /** What a bot moved here had read of a Google account before. */
  "bot.google-read": (db, { payload }) =>
    markGoogleRead(db, String(payload.botId), payload.read as string[]),
  /** A bot moved here from an engine others used too, with files they may have given it. */
  "bot.others-files": (db) => keepOthersFiles(db),
  /**
   * With `modelSubscription`, a copy's: its model's choice is its source's as kept. With `rules`,
   * `askFirst`, `runsADay`, `macViewOnly` or `usesProfile` false, a copy's or a made bot's: its
   * source's or its maker's. `filesFrom`: the bot whose files, or instructions, it starts with.
   */
  "bot.reserved": (db, event) => {
    // In the place of one that was never made (`placeOf`): only its chats and routines stay. Who
    // made that one says nothing of this one.
    const { id } = botOf(event);
    db.prepare("DELETE FROM bot_makes WHERE bot_id = ?").run(id);
    db.prepare("DELETE FROM bots WHERE id = ? AND status = 'failed'").run(id);
    const {
      subscription,
      modelSubscription,
      rules,
      askFirst,
      usesProfile,
      runsADay,
      weekLimit,
      macViewOnly,
    } = event.payload;
    const bot = botOf(event);
    if (event.payload.firstBot === true) firstBot(db, event.sequence);
    insertBot(
      db,
      bot,
      "creating",
      event.sequence,
      typeof subscription === "string" ? subscription : undefined,
    );
    markFilesFrom(db, bot.id, event.payload.filesFrom);
    if (rules != null) {
      db.prepare("UPDATE bots SET rules_json = ? WHERE id = ?").run(JSON.stringify(rules), bot.id);
    }
    if (askFirst != null) keepAskFirst(db, bot.id, askFirst as string[]);
    if (typeof runsADay === "number") {
      db.prepare("UPDATE bots SET runs_a_day = ? WHERE id = ?").run(runsADay, bot.id);
    }
    if (weekLimit != null) keepWeekLimit(db, bot.id, weekLimit as KeptWeekLimit);
    if (macViewOnly === true)
      db.prepare("UPDATE bots SET mac_view_only = 1 WHERE id = ?").run(bot.id);
    if (usesProfile === false) {
      db.prepare("UPDATE bots SET uses_profile = 0 WHERE id = ?").run(bot.id);
    }
    if (modelSubscription === undefined) return keepChoice(db, bot.id);
    db.prepare(
      "UPDATE bots SET model_subscription = CASE WHEN model IS NULL THEN NULL ELSE ? END WHERE id = ?",
    ).run(typeof modelSubscription === "string" ? modelSubscription : null, bot.id);
  },
  "bot.runs-on.undone"(db, event) {
    db.prepare(
      "UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true')) WHERE id = ?",
    ).run(String(event.payload.messageId));
    changeTakenBack(db, String(event.payload.changeId), event.commandId);
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
  "bot.rename.undone"(db, event) {
    db.prepare(
      "UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true')) WHERE id = ?",
    ).run(String(event.payload.messageId));
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
  "bot.subscribed"(db, event) {
    markMovesReplaced(db, String(event.payload.botId), event.commandId);
    db.prepare("UPDATE bots SET subscription = ?, subscription_chosen = 1 WHERE id = ?").run(
      String(event.payload.subscription),
      String(event.payload.botId),
    );
    forgetCommandsOf(db, String(event.payload.botId));
  },
  "bot.adopted": (db, event) => insertBot(db, botOf(event), "ready", event.sequence),
  // Chosen only at home: a machine's sign-in shares its agent's kind with this engine's own, and
  // a bot back from a machine never comes back on it as though it were chosen here.
  "bot.relocated"(db, event) {
    const { botId, worksOn } = event.payload;
    const there = typeof worksOn === "string";
    db.prepare("UPDATE bots SET works_on = ?, subscription_chosen = ? WHERE id = ?").run(
      there ? worksOn : null,
      Number(!there),
      String(botId),
    );
  },
  "machine.gone"(db, event) {
    db.prepare("UPDATE bots SET works_on = NULL, subscription_chosen = 0 WHERE works_on = ?").run(
      String(event.payload.machineId),
    );
  },
  /** A person's `bot.update`: the settings it names, in its own commit. */
  "bot.set"(db, event) {
    const id = String(event.payload.botId);
    const set = event.payload.set as Payload;
    markReplaced(db, id, set, event.commandId);
    setColumns(db, id, set, event.sequence);
    const { chosen } = event.payload;
    if (typeof chosen === "boolean") {
      db.prepare("UPDATE bots SET subscription_chosen = ? WHERE id = ?").run(Number(chosen), id);
    }
    keepSubscription(db, id);
    if ("model" in set) keepChoice(db, id);
    if (set.permissions === "full") forgetSaidWithout(db, id);
    forgetCommandsOf(db, id);
  },
  /** What it was given stays, and gives it nothing while this holds. */
  "bot.held"(db, event) {
    const botId = String(event.payload.botId);
    if (event.payload.held) keepFolderHeld(db, botId, event.sequence);
    else forgetFolderHeld(db, botId);
  },
  /** For its settings; the first with its chat's one line (`turn.asks-without`). */
  "bot.asks-without"(db, event) {
    const { botId, parts } = event.payload;
    writeMeta(db, saidWithoutOf(String(botId)), String(parts));
  },
  "bot.tools.seen"(db, event) {
    db.prepare("UPDATE bots SET tools_json = ? WHERE id = ?").run(
      JSON.stringify(event.payload.tools),
      String(event.payload.botId),
    );
  },
  /** A person's `bot.update` naming `rules`: with a new bot's, the only writes of them. */
  "bot.ruled"(db, event) {
    const { botId, rules } = event.payload;
    db.prepare("UPDATE bots SET rules_json = ? WHERE id = ?").run(
      rules == null ? null : JSON.stringify(rules),
      String(botId),
    );
  },
  /** The same for one naming `askFirst`. */
  "bot.asks-first"(db, event) {
    const { botId, askFirst } = event.payload;
    keepAskFirst(db, String(botId), askFirst as string[]);
  },
  /**
   * A person's `bot.update` naming `runsADay`, or the bot's own that lowers it: with a new bot's, the
   * only writes of it. The lines of the bot's own changes before it are marked as `markReplaced`'s are.
   */
  "bot.limited"(db, event) {
    const { botId, runsADay } = event.payload;
    markLines(db, String(botId), "run-limit-lowered", event.commandId);
    db.prepare("UPDATE bots SET runs_a_day = ? WHERE id = ?").run(
      typeof runsADay === "number" ? runsADay : null,
      String(botId),
    );
  },
  /** As `bot.limited`, for `weekLimit`: null removes it. */
  "bot.week-limited"(db, event) {
    const { botId, weekLimit } = event.payload;
    markLines(db, String(botId), "week-limit-lowered", event.commandId);
    keepWeekLimit(db, String(botId), (weekLimit ?? null) as KeptWeekLimit | null);
  },
  /** "Always allow" adding an action, a person's `bot.update` naming `allowed`, or a machine gone. */
  "bot.allowed"(db, event) {
    const { botId, allowed } = event.payload as { botId: string; allowed: AllowedAction[] };
    const row = db.prepare(`SELECT ${BOT_COLUMNS} FROM bots WHERE id = ?`).get(botId);
    if (row === undefined) return;
    // One already on the list keeps its time; one just answered takes this event's.
    const before = toBot(row);
    const allowedAt = allowed.map((action) => {
      const at = before.allowed.findIndex(
        (each) =>
          sameAllowed(each, action) &&
          (action.kind !== "read_folder" ||
            (each.kind === "read_folder" && each.folderId === action.folderId)),
      );
      return at === -1 ? event.occurredAt : (before.allowedAt[at] ?? null);
    });
    const kept = (list: unknown[]) => (list.length === 0 ? null : JSON.stringify(list));
    db.prepare("UPDATE bots SET allowed_json = ?, allowed_at_json = ? WHERE id = ?").run(
      kept(allowed.filter((action) => !scopedRead(action))),
      kept(allowedAt.filter((_, i) => !scopedRead(allowed[i]!))),
      botId,
    );
    const key = `allowed-reads:${before.botSequence}:${before.createdAt}:${before.id}`;
    const reads = allowed.flatMap((action, i) =>
      scopedRead(action) ? [{ action, at: allowedAt[i] }] : [],
    );
    if (reads.length) writeMeta(db, key, JSON.stringify(reads));
    else if (row.reads_json != null) db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  },
  /** A `bot.update` naming `closedTo`, an id taken off a list, or the copy of a closed bot. */
  "bot.closed"(db, event) {
    const { botId, closedTo } = event.payload;
    db.prepare("UPDATE bots SET closed_to_json = ? WHERE id = ?").run(
      closedTo == null ? null : JSON.stringify(closedTo),
      String(botId),
    );
  },
  // A removed bot asked to be put back, or deleted for good, again has no reason until this try has
  // its own: who waits on it can tell the two apart.
  "bot.requested"(db, event) {
    db.prepare(
      `UPDATE bots SET pending = pending + 1,
         failure = CASE WHEN status = 'removed' THEN NULL ELSE failure END WHERE id = ?`,
    ).run(String(event.payload.botId));
  },
  "bot.settled"(db, event) {
    const { payload } = event;
    const id = String(payload.botId);
    const was = db.prepare("SELECT status FROM bots WHERE id = ?").get(id)?.status;
    // Once more: its source may have read an account before its files were taken.
    markFilesFrom(db, id, payload.filesFrom);
    // Only a change queued before settings were set by their command: never one read from a file.
    if (payload.set !== undefined) setColumns(db, id, payload.set as Payload, event.sequence);
    if (typeof payload.name === "string") {
      db.prepare("UPDATE bots SET name = ? WHERE id = ?").run(payload.name, id);
    }
    if ("picture" in payload) {
      db.prepare("UPDATE bots SET picture_json = ? WHERE id = ?").run(
        JSON.stringify(payload.picture),
        id,
      );
    }
    if (typeof payload.pictureRev === "number") {
      db.prepare("UPDATE bots SET picture_rev = MAX(picture_rev, ?) WHERE id = ?").run(
        payload.pictureRev,
        id,
      );
    }
    keepSubscription(db, id);
    forgetCommandsOf(db, id);
    db.prepare(
      `UPDATE bots SET status = COALESCE(?, status), pending = MAX(0, pending - ?),
         failure = CASE WHEN ? THEN ? ELSE failure END,
         removed_entry = CASE WHEN ? THEN ? ELSE removed_entry END
       WHERE id = ?`,
    ).run(
      typeof payload.status === "string" ? payload.status : null,
      Number(payload.done ?? 0),
      "failure" in payload ? 1 : 0,
      typeof payload.failure === "string" ? payload.failure : null,
      "entry" in payload ? 1 : 0,
      typeof payload.entry === "string" ? payload.entry : null,
      id,
    );
    const rename = payload.rename as
      | { id: string; by: string; previous: string | null }
      | undefined;
    if (rename !== undefined) {
      db.prepare("UPDATE bots SET name_by = ?, previous_name = ?, rename_id = ? WHERE id = ?").run(
        rename.by,
        rename.previous,
        rename.id,
        id,
      );
    }
    // Its check-ins stop while it is removed and start again, from now, when it is back.
    const is = payload.status;
    if ((is !== undefined && is !== was) || payload.unverified)
      db.prepare("UPDATE bots SET grant_since = ? WHERE id = ?").run(event.sequence, id);
    if (is === "removed" && was !== "removed") keepEnded(db, id);
    if (is === "removed" || payload.failure === "missing" || payload.unverified) {
      db.prepare("DELETE FROM connection_grants WHERE bot_id = ?").run(id);
      forgetBotChat(db, id);
      forgetFolderHeld(db, id);
    }
    if (is === "removed" && was !== "removed") botChanged(db, id, "removed", event.occurredAt);
    if ((is === "ready" || is === "failed") && was === "removed") {
      botChanged(db, id, payload.later === true ? "put-back" : "restored", event.occurredAt);
      forgetDeleted(db, id);
      forgetEnded(db, id);
    }
    // A copy's files the person gave its source: given to it in the commit it is ready in.
    if (is === "ready" && Array.isArray(payload.references)) {
      const give = db.prepare(
        `INSERT INTO bot_references (bot_id, name, added_at, hash, size, imported, removed_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT (bot_id, name) DO UPDATE SET added_at = excluded.added_at,
           hash = excluded.hash, size = excluded.size, imported = excluded.imported,
           removed_at = NULL`,
      );
      for (const each of payload.references as GivenReference[]) {
        give.run(id, each.name, each.addedAt, each.hash, each.size, each.imported ? 1 : 0);
      }
    }
  },
  /** The bot and everything of its tasks go in one commit; their queued work is cancelled. */
  "bot.purged"(db, event) {
    const id = String(event.payload.botId);
    forgetLandingRoutineRemovals(db, id);
    botChanged(db, id, "purged", event.occurredAt);
    forgetEnded(db, id);
    cancelTaskEffects(db, TASKS, id, event.occurredAt, "The bot was deleted.");
    for (const task of db.prepare("SELECT id FROM tasks WHERE bot_id = ?").all(id)) {
      dropHeldIn(db, String(task.id));
    }
    for (const table of ["turn_homes", "turn_usage"]) {
      db.prepare(
        `DELETE FROM ${table} WHERE turn_id IN (SELECT id FROM turns WHERE task_id IN (${TASKS}))`,
      ).run(id);
    }
    for (const table of [
      "files",
      "task_changes",
      "bot_team_chats",
      "requests",
      "items",
      "turns",
      "messages",
      "calls",
      "brief_handoffs",
      "skill_changes",
      "setting_changes",
      "conversation_usage",
      "t3_calls",
      "unread_chats",
    ]) {
      db.prepare(`DELETE FROM ${table} WHERE task_id IN (${TASKS})`).run(id);
    }
    // What its tasks' tools started goes with them, as a deleted task's does.
    db.prepare(`DELETE FROM handoffs WHERE source_task_id IN (${TASKS})`).run(id);
    db.prepare(`DELETE FROM retries WHERE task_id IN (${TASKS})`).run(id);
    for (const task of db.prepare("SELECT id FROM tasks WHERE bot_id = ?").all(id)) {
      forgetGoogleReadIn(db, String(task.id));
    }
    db.prepare("DELETE FROM tasks WHERE bot_id = ?").run(id);
    db.prepare("DELETE FROM deleted_runs WHERE bot_id = ?").run(id);
    // What its runs used stays, with nothing left of it.
    forgetRunsBot(db, id);
    // The higher of its two counts, kept so a bot made later under its id counts on from it.
    db.prepare(
      `INSERT INTO purged_picture_revs (bot_id, rev) SELECT id, MAX(picture_rev, instructions_rev)
         FROM bots WHERE id = ?
       ON CONFLICT (bot_id) DO UPDATE SET rev = excluded.rev`,
    ).run(id);
    db.prepare(`DELETE FROM meta WHERE key = (SELECT ${READ_KEY} FROM bots WHERE id = ?)`).run(id);
    db.prepare("DELETE FROM bots WHERE id = ?").run(id);
    // It leaves its teams: a bot made later under its id is in none.
    leaveBotTeams(db, id);
    leaveBotApps(db, id);
    // The files it was given go with it: a bot made later under its id was given none.
    db.prepare("DELETE FROM bot_references WHERE bot_id = ?").run(id);
    db.prepare("DELETE FROM bot_changes WHERE bot_id = ?").run(id);
    forgetLastLook(db, id);
    forgetSaidWithout(db, id);
    forgetGoogleRead(db, id);
    // Its makes go with it, made or making: their lines went with its tasks.
    db.prepare("DELETE FROM bot_makes WHERE bot_id = ? OR maker_id = ?").run(id, id);
    // A bot made later under its id gets none of its shared skills' switches, copies or credit.
    forgetLibraryBot(db, id);
  },
};
