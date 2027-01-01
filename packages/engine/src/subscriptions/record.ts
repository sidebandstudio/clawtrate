// The person's subscriptions of each agent program: each is the program with a home folder of its
// own, signed in by the person outside the app. The engine only starts the program with that home;
// it never signs anything in and never reads inside one. Each agent kind also has its default
// subscription, the program on its own default home, which is not a row and is always listed.
import { settingRefusal } from "../setting-refusal.ts";
import { realpathSync, statSync, type BigIntStats } from "node:fs";
import { homedir } from "node:os";
import { cancelRetriesForFolder, cancelRetriesForMove } from "../turns/retry.ts";
import { keepSubscriptionName } from "../turns/use.ts";
import { cleanText, fromHome, MAX_SUBSCRIPTION_WINDOWS } from "@clawtrate/agents";
import { isAbsolute, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { noModelMayUseGoogle, shownList, type KeptModel } from "../agents/models.ts";
import { AGENTS, type BotAgent } from "../bots/bot.ts";
import {
  identityOf,
  madeHomePath,
  madeIdentityOf,
  makeHome,
  sameFolder,
  type MadeHomeEnd,
  type MadeHomeReason,
} from "./home.ts";
import { readMeta, writeMeta } from "../schema.ts";
import { ownersTurn } from "../turns/speaker.ts";
import type {
  Command,
  Decider,
  Decision,
  NewEvent,
  Payload,
  Projector,
  Reader,
  StateView,
} from "../types.ts";
import {
  AGENT_NAMES,
  isKnown,
  isOffered,
  NOT_OFFERED_LINE,
  NOT_ONE_LINE,
  renamedMeanwhile,
  SUBSCRIPTION_NAME_MAX_CHARS,
  type LimitWindow,
  type ShellSubscription,
  WHOLE_PLAN,
} from "../wire/frames.ts";
import { ownPart, programNameOf } from "../wire/subscription-name.ts";
import { settingKey, settingWritten } from "../setting-written.ts";

export { SUBSCRIPTION_NAME_MAX_CHARS };
export const DEFAULT_SUBSCRIPTION_NAME = "Default";

/**
 * The part of `subscription`'s name after its plan's (`ownPart`), as the record has it now, one
 * line: the agent's own goes by the plan its last read look reported.
 */
export function ownPartOf(state: SubscriptionView, subscription: Subscription): string | null {
  const own = ownPart(
    asNamed(state, subscription),
    state.subscriptions().map((each) => asNamed(state, each)),
  );
  return own === null ? null : cleanText(own, SUBSCRIPTION_NAME_MAX_CHARS);
}

function asNamed(state: SubscriptionView, { id, agent, name, isDefault }: Subscription) {
  const seen = isDefault ? state.subscriptionState(id)?.modelsSeen : null;
  const plan = seen == null ? null : (JSON.parse(seen) as { plan?: string | null }).plan;
  return { id, agent, name: isDefault ? null : name, plan };
}

/** What the engine's sentences call `subscription` (`programNameOf`), one line. */
export const subscriptionName = ({ agent, name, isDefault }: Subscription): string =>
  programNameOf(agent, isDefault ? null : cleanText(name, SUBSCRIPTION_NAME_MAX_CHARS));

/**
 * Why nothing started on a subscription whose home is no longer the folder it was, and what to do,
 * naming it (`subscriptionName`): for a turn, that it did not run; for a look or a
 * sign-in, the refusal. Never given to an agent's program, but sign_in_agent tells its bot a
 * refused sign-in in these words.
 */
export function homeChangedLine(name: string, turn = false): string {
  const what = turn ? ", so this didn't run" : "";
  return `${name}'s folder has moved or changed${what}.`;
}

/**
 * Why a sign-in is refused while another of its agent's runs: `name` is the subscription that one
 * is for (`subscriptionName`), or its agent's program when only that is known.
 */
export const signingInLine = (name: string): string =>
  `${name} is already signing in. Finish that first.`;

export interface Subscription {
  /** The agent kind for a default one. */
  id: string;
  agent: BotAgent;
  name: string;
  /** Null for a default one: the program uses its own. */
  home: string | null;
  /** Which folder the home is beyond its path (`ownHome`); null for a default, or until kept. */
  homeIdentity: string | null;
  /** Its home failed the last check; cleared by one that passes or by the person's confirm. */
  homeChanged: boolean;
  /** Its home is the folder the engine made for it (`subscription.add` given none). */
  homeMade: boolean;
  /**
   * That folder's identity as the engine made it, which a confirm never changes: only that very
   * folder is ever removed. Null for a home the engine didn't make.
   */
  madeIdentity: string | null;
  isDefault: boolean;
}

export interface SubscriptionState {
  limits: string | null;
  /** When those limits were last read. */
  limitsSeenAt: number | null;
  outAt: number | null;
  /** When the usage limit it was marked with resets, when the agent said; null otherwise. */
  outUntil: number | null;
  /** The models its program last listed, as JSON; null when it listed none. */
  models: string | null;
  /** When the models were last read. */
  modelsAt: number | null;
  /** What the program was when they were read, as JSON; null before a read that kept it. */
  modelsSeen: string | null;
}

export interface SubscriptionView {
  /** A default one too. */
  subscription(id: string): Subscription | undefined;
  /** Defaults first, then the rest, oldest first. */
  subscriptions(): Subscription[];
  subscriptionState(id: string): SubscriptionState | undefined;
  /**
   * The subscription the person chose for the agent's new bots (`subscription.default.set`); null
   * while they chose none, when a person's new bot starts on the agent's default.
   */
  newBotSubscription(agent: BotAgent): string | null;
  /** What became of a removed subscription's folder; undefined for one never removed here. */
  subscriptionRemoval(id: string): SubscriptionRemoval | undefined;
  /** The line a bot's add `addId` left in its task (`subscription.add.bot`); undefined for none. */
  addLine(addId: string): { messageId: string; taskId: string } | undefined;
  /** Whether a bot's add left a line in the task at or after `since`: in its turn running now. */
  addedSince(taskId: string, since: number): boolean;
  /** Whether a turn ran on the subscription, or it reported limits or listed models: it was used. */
  subscriptionUsed(id: string): boolean;
  /** Whether it is in a folder the engine made and, as far as the record knows, never signed in. */
  neverSignedIn(id: string): boolean;
  /** Whether its program ever named a plan for it, or a run on it ever finished. */
  everWorked(id: string): boolean;
}

/**
 * What became of a removed subscription's folder, kept after it is gone: `given`, the person's own
 * folder, left as it was; `pending`, its own folder not looked at yet; else how its removal ended
 * (`MadeHomeEnd`). `home` is where the folder is on the engine's computer.
 */
export interface SubscriptionRemoval {
  subscriptionId: string;
  agent: string;
  name: string;
  home: string;
  outcome: "given" | "pending" | MadeHomeEnd;
  /** Why its own folder was left, with `kept` and `unchecked`. */
  reason?: MadeHomeReason;
  removedAt: number;
}

/** The ends a cleanup reports, and why it left a folder. */
const CLEANED = new Set<string>(["deleted", "gone", "kept", "unchecked"]);
const REASONS = new Set<string>(["holds-files", "not-the-folder", "unreachable"]);

const toRemoval = (row: Row): SubscriptionRemoval => ({
  subscriptionId: String(row.subscription_id),
  agent: String(row.agent),
  name: String(row.name),
  home: String(row.home),
  outcome: String(row.outcome) as SubscriptionRemoval["outcome"],
  ...(row.reason == null ? {} : { reason: String(row.reason) as MadeHomeReason }),
  removedAt: Number(row.removed_at),
});

/**
 * `subscription.removal`: what became of a removed subscription's folder, and where it is, so the
 * app can say so after the subscription is gone: in short from the person's own folder.
 */
export const SUBSCRIPTION_READERS: Record<string, Reader> = {
  "subscription.removal"(db, payload) {
    const id = payload.subscriptionId;
    const row =
      typeof id === "string"
        ? db.prepare("SELECT * FROM subscription_removals WHERE subscription_id = ?").get(id)
        : undefined;
    if (row === undefined) return { refused: "No subscription was removed under that id." };
    const removal = toRemoval(row);
    return { value: { ...removal, home: fromHome(removal.home, homedir()) } };
  },
};

type Row = Record<string, unknown>;

/** Each offered agent's default subscription, on its program's own home. */
const defaults = (): Subscription[] =>
  AGENTS.map((agent) => ({
    id: agent,
    agent,
    name: DEFAULT_SUBSCRIPTION_NAME,
    home: null,
    homeIdentity: null,
    homeChanged: false,
    homeMade: false,
    madeIdentity: null,
    isDefault: true,
  }));

const toSubscription = (row: Row): Subscription => ({
  id: String(row.id),
  agent: String(row.agent) as BotAgent,
  name: String(row.name),
  home: String(row.home),
  homeIdentity: row.home_identity == null ? null : String(row.home_identity),
  homeChanged: Number(row.home_changed ?? 0) === 1,
  homeMade: Number(row.home_made ?? 0) === 1,
  madeIdentity: row.made_identity == null ? null : String(row.made_identity),
  isDefault: false,
});

/** The meta key that keeps the subscription the agent's new bots start on, when one is chosen. */
const startsHereKey = (agent: string): string => `subscription_default:${agent}`;

/**
 * The meta key of a subscription in a folder the engine made, there until the record holds a sign
 * that it was signed in once: a look that found it signed in, or limits a session on it reported.
 */
const neverSignedInKey = (id: string): string => `subscription_never_signed_in:${id}`;

const forgetNeverSignedIn = (db: DatabaseSync, id: string): void => {
  db.prepare("DELETE FROM meta WHERE key = ?").run(neverSignedInKey(id));
};

/** The meta key that stays once a subscription's program named a plan for it, whatever it says since. */
const hadPlanKey = (id: string): string => `subscription_had_plan:${id}`;

/** Keeps that a plan was named, by what is kept of the subscription now: before that is replaced. */
function keepHadPlan(db: DatabaseSync, id: string): void {
  const row = db
    .prepare(
      "SELECT limits_json, models_seen_json FROM subscription_state WHERE subscription_id = ?",
    )
    .get(id);
  const named = [row?.limits_json, row?.models_seen_json].some(
    (json) => json != null && isLimitName((JSON.parse(String(json)) as Payload).plan),
  );
  if (named) writeMeta(db, hadPlanKey(id), 1);
}

const newBotSubscription = (db: DatabaseSync, agent: BotAgent): string | null =>
  readMeta(db, startsHereKey(agent)) ?? null;

function listSubscriptions(db: DatabaseSync): Subscription[] {
  const rows = db.prepare("SELECT * FROM subscriptions ORDER BY created_at, id").all();
  return [...defaults(), ...rows.map(toSubscription)];
}

export function subscriptionView(db: DatabaseSync): SubscriptionView {
  return {
    subscription(id) {
      const found = defaults().find((each) => each.id === id);
      if (found !== undefined) return found;
      const row = db.prepare("SELECT * FROM subscriptions WHERE id = ?").get(id);
      return row === undefined ? undefined : toSubscription(row);
    },
    subscriptions: () => listSubscriptions(db),
    subscriptionState(id) {
      const row = db.prepare("SELECT * FROM subscription_state WHERE subscription_id = ?").get(id);
      if (row === undefined) return undefined;
      return {
        limits: row.limits_json === null ? null : String(row.limits_json),
        limitsSeenAt: row.limits_seen_at == null ? null : Number(row.limits_seen_at),
        outAt: row.out_at === null ? null : Number(row.out_at),
        outUntil: row.out_until == null ? null : Number(row.out_until),
        models: row.models_json == null ? null : String(row.models_json),
        modelsAt: row.models_at == null ? null : Number(row.models_at),
        modelsSeen: row.models_seen_json == null ? null : String(row.models_seen_json),
      };
    },
    newBotSubscription: (agent) => newBotSubscription(db, agent),
    subscriptionRemoval(id) {
      const row = db
        .prepare("SELECT * FROM subscription_removals WHERE subscription_id = ?")
        .get(id);
      return row === undefined ? undefined : toRemoval(row);
    },
    addLine(addId) {
      const row = db
        .prepare(
          `SELECT id, task_id FROM messages WHERE line_json IS NOT NULL
             AND json_extract(line_json, '$.kind') = 'subscription-added'
             AND json_extract(line_json, '$.addId') = ?`,
        )
        .get(addId);
      return row === undefined
        ? undefined
        : { messageId: String(row.id), taskId: String(row.task_id) };
    },
    addedSince(taskId, since) {
      const row = db
        .prepare(
          `SELECT 1 FROM messages WHERE task_id = ? AND created_at >= ? AND line_json IS NOT NULL
             AND json_extract(line_json, '$.kind') = 'subscription-added'`,
        )
        .get(taskId, since);
      return row !== undefined;
    },
    subscriptionUsed(id) {
      const turn = db.prepare("SELECT 1 FROM turns WHERE subscription_id = ?").get(id);
      const state = db
        .prepare(
          `SELECT 1 FROM subscription_state WHERE subscription_id = ?
             AND (limits_json IS NOT NULL OR models_json IS NOT NULL)`,
        )
        .get(id);
      return turn !== undefined || state !== undefined;
    },
    neverSignedIn: (id) => readMeta(db, neverSignedInKey(id)) !== undefined,
    everWorked(id) {
      if (readMeta(db, hadPlanKey(id)) !== undefined) return true;
      const state = db
        .prepare(
          `SELECT 1 FROM subscription_state WHERE subscription_id = ?
             AND (json_extract(limits_json, '$.plan') IS NOT NULL
               OR json_extract(models_seen_json, '$.plan') IS NOT NULL)`,
        )
        .get(id);
      // An older run that doesn't say what it ran on may have been on this one.
      const finished = db.prepare(
        "SELECT 1 FROM turns WHERE status = 'finished' AND (subscription_id = ? OR subscription_id IS NULL) LIMIT 1",
      );
      return state !== undefined || finished.get(id) !== undefined;
    },
  };
}

/**
 * Every subscription as the shell shows it at `at`: a usage limit whose reset has passed is not
 * shown, and a default one's models are its agent's row's, not repeated here. The one each agent's
 * new bots start on has `startsHere`, and one never signed in, as far as the record knows,
 * `neverSignedIn`.
 */
export function shellSubscriptions(db: DatabaseSync, at: number): ShellSubscription[] {
  const kept = subscriptionView(db);
  const states = new Map(
    db
      .prepare("SELECT * FROM subscription_state")
      .all()
      .map((row) => [String(row.subscription_id), row]),
  );
  /** The list a bot on it runs by: its own, else its agent's. */
  const runsBy = (id: string, agent: BotAgent): KeptModel[] | null => {
    const stored = states.get(id)?.models_json ?? states.get(agent)?.models_json;
    return stored == null ? null : (JSON.parse(String(stored)) as KeptModel[]);
  };
  const startsHere = new Set(AGENTS.map((agent) => newBotSubscription(db, agent) ?? agent));
  return listSubscriptions(db).map(({ id, agent, name, home, homeChanged, isDefault }) => {
    const state = states.get(id);
    const stored = state?.limits_json == null ? null : storedLimits(String(state.limits_json), at);
    const until = state?.out_until == null ? null : Number(state.out_until);
    const skips = planOutUntil(kept.subscriptionState(id), at) !== undefined;
    const out =
      state?.out_at != null && (until === null || until > at)
        ? { until, ...(skips ? { skips: true as const } : {}) }
        : null;
    return {
      id,
      agent,
      name,
      ...(home === null ? {} : { home }),
      isDefault,
      homeChanged,
      ...(!isDefault && readMeta(db, neverSignedInKey(id)) !== undefined
        ? { neverSignedIn: true as const }
        : {}),
      ...(startsHere.has(id) ? { startsHere: true as const } : {}),
      limits:
        stored === null
          ? null
          : {
              ...(stored.plan === undefined ? {} : { plan: stored.plan }),
              ...(stored.windows.length > 0
                ? {}
                : stored.none
                  ? { none: true as const }
                  : hadWindows(String(state!.limits_json))
                    ? { ended: true as const }
                    : {}),
              windows: stored.windows.map(({ lastKnownReset: _orderingOnly, ...window }) => window),
              seenAt: Number(state!.limits_seen_at),
            },
      out,
      ...(isDefault
        ? shownList(null, null)
        : shownList(
            state?.models_json as string | null,
            state?.models_at as number | null,
            agent,
            state?.models_seen_json as string | null,
          )),
      ...(noModelMayUseGoogle(agent, runsBy(id, agent)) && { noGoogle: true as const }),
    };
  });
}

// Control characters, line breaks included.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

class Refusal extends Error {}
class OwnerAdds extends Refusal {
  detail() {
    return settingRefusal(this.message, { place: "add-subscription" });
  }
}

function nameOf(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (name === "" || name.length > SUBSCRIPTION_NAME_MAX_CHARS || NOT_ONE_LINE.test(name)) {
    throw new Refusal(
      `A subscription's name is one line of 1 to ${SUBSCRIPTION_NAME_MAX_CHARS} characters, ` +
        "with no control or hidden characters.",
    );
  }
  return name;
}

/** The refusal of a name in use, which the app says with the plan and the name it shows. */
export const NAME_IN_USE = "Another subscription of that agent has that name.";

/** Refuses a name another subscription of the agent has, whatever its case. */
function checkFreeName(
  all: readonly Subscription[],
  agent: BotAgent,
  name: string,
  self?: string,
): void {
  const taken = all.some(
    (each) =>
      each.agent === agent && each.id !== self && each.name.toLowerCase() === name.toLowerCase(),
  );
  if (taken) throw new Refusal(NAME_IN_USE);
}

/** A subscription a person may change: one that exists and is not a default. */
function ownSubscription(state: Parameters<Decider>[0], command: Command): Subscription {
  const { subscriptionId } = command.payload;
  const found = typeof subscriptionId === "string" ? state.subscription(subscriptionId) : undefined;
  if (found === undefined) throw new Refusal("That subscription does not exist.");
  if (found.isDefault) throw new Refusal("The default subscription cannot be changed.");
  // One a newer build added for an agent this one doesn't offer is never changed here.
  if (!isOffered(found.agent)) throw new Refusal(NOT_OFFERED_LINE);
  return found;
}

function decide(run: () => Decision): Decision {
  try {
    return run();
  } catch (error) {
    if (error instanceof OwnerAdds) return error.detail();
    if (error instanceof Refusal) return { refused: error.message };
    throw error;
  }
}

const NOTHING: Decision = { events: [], effects: [] };

const isInside = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);

/** The last two parts, so one kept with its device in front, as one once was, compares the same. */
const isIdentity = (kept: string, found: BigIntStats): boolean => {
  const [ino, birth] = kept.split(":").slice(-2);
  return ino === String(found.ino) && (birth === "0" || birth === String(found.birthtimeNs));
};

/**
 * The home at `path` when it is still the folder that was added: a folder the system names so,
 * every link followed and in its true case, and, once its identity is kept, that same folder. It
 * answers the folder's identity, to keep when none is yet; undefined when it is not the folder.
 * One resolve and one stat.
 */
export function ownHome(path: string, kept: string | null): string | undefined {
  try {
    const real = realpathSync.native(path);
    if (real !== path) return undefined;
    const found = statSync(real, { bigint: true });
    if (!found.isDirectory() || (kept !== null && !isIdentity(kept, found))) return undefined;
    return identityOf(found);
  } catch {
    return undefined;
  }
}

/**
 * A named subscription's home checked before the program starts on it: whether it is still the
 * folder that was added. `report` gets the engine's `subscription.home` payload when the check
 * changes what is kept: an identity not yet kept, or the flag that the last check failed, set or
 * cleared. A default one always passes.
 */
export function checkHome(subscription: Subscription, report: (payload: Payload) => void): boolean {
  if (subscription.home === null) return true;
  const subscriptionId = subscription.id;
  const identity = ownHome(subscription.home, subscription.homeIdentity);
  if (identity === undefined) {
    if (!subscription.homeChanged) report({ subscriptionId, changed: true });
    return false;
  }
  if (subscription.homeIdentity === null || subscription.homeChanged) {
    report({ subscriptionId, identity });
  }
  return true;
}

/**
 * The folder a home names, as the system resolves it, its identity (`own`, as `identityOf` takes
 * it) and what the system says of it; or why it cannot be one.
 */
function resolvedFolder(
  home: string,
  own?: boolean,
): { folder: string; identity: string; found: BigIntStats } {
  let real: string;
  let found: BigIntStats;
  try {
    real = realpathSync.native(home);
    found = statSync(real, { bigint: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const missing = code === "ENOENT" || code === "ENOTDIR";
    throw new Refusal(missing ? "That folder does not exist." : "That folder cannot be opened.");
  }
  if (!found.isDirectory()) throw new Refusal("That is not a folder.");
  return { folder: real, identity: identityOf(found, own), found };
}

/** The engine's own home as the system names it; as given when it cannot be resolved. */
function realOrGiven(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/** When a report omits its reset, keep the last one solely to reject late periods. */
type StoredWindow = LimitWindow & { lastKnownReset?: string };
type StoredLimits = {
  windows: StoredWindow[];
  plan?: string;
  /** Its last answer gave no plan limits for the sign-in; a window beside it is of an event since. */
  none?: true;
  /** When the program last answered an ask for its limits (`limit-reads.ts`). */
  askedAt?: number;
};
/** The longest name a window has, one line. */
const WINDOW_NAME_MAX_CHARS = 40;

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

// A program can add identifiers between releases. Bound both the names and the number kept.
const isLimitName = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value);
const MAX_WINDOW_MINUTES = 366 * 1440;

/** A zoned instant in this century. Date.parse alone rolls an impossible day into the next month. */
function isReset(value: unknown, at: number): value is string {
  if (
    typeof value !== "string" ||
    !/^20\d{2}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:(?:0\d|1[0-3]):?[0-5]\d|14:?00))$/.test(
      value,
    )
  )
    return false;
  const reset = Date.parse(value);
  if (!Number.isFinite(reset) || reset <= at) return false;
  // A distant reset would block all later reports. Compare only with a clock in the same century.
  if (at >= Date.UTC(2000, 0, 1) && reset - at > MAX_WINDOW_MINUTES * 60_000) return false;
  const day = value.slice(0, 10);
  return new Date(day).toISOString().startsWith(day);
}

/**
 * Read only the fields a window can carry. A new report takes its time from the command and its
 * unit from the percentage field. A saved window has only the time the engine actually kept.
 */
function windowOf(
  value: unknown,
  at: number,
  source: "report" | "stored",
): StoredWindow | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const given = value as Payload;
  const { id, usedPercent, resetsAt, windowMinutes } = given;
  const name = typeof given.name === "string" ? cleanText(given.name, WINDOW_NAME_MAX_CHARS) : "";
  if (!isLimitName(id)) return undefined;
  if (usedPercent !== undefined && (!finite(usedPercent) || usedPercent < 0 || usedPercent > 100))
    return undefined;
  if (
    windowMinutes !== undefined &&
    (!finite(windowMinutes) ||
      !Number.isInteger(windowMinutes) ||
      windowMinutes <= 0 ||
      windowMinutes > MAX_WINDOW_MINUTES)
  )
    return undefined;
  if (resetsAt !== undefined && !isReset(resetsAt, at)) return undefined;
  const recordedAt = source === "report" ? at : given.recordedAt;
  const denominator =
    source === "report" ? given.denominator : (given.reading as Payload | undefined)?.denominator;
  if (denominator !== undefined && (!finite(denominator) || denominator <= 0)) return undefined;
  const window: StoredWindow = { id };
  if (usedPercent !== undefined) window.usedPercent = usedPercent;
  if (resetsAt !== undefined) window.resetsAt = resetsAt;
  else if (source === "stored" && isReset(given.lastKnownReset, at)) {
    window.lastKnownReset = given.lastKnownReset;
  }
  if (windowMinutes !== undefined) window.windowMinutes = windowMinutes;
  if (name !== "") window.name = name;
  if (finite(recordedAt) && Number.isSafeInteger(recordedAt) && recordedAt >= 0) {
    window.recordedAt = recordedAt;
    if (usedPercent !== undefined) {
      window.reading = { value: usedPercent, unit: "percent" };
      if (denominator !== undefined) window.reading.denominator = denominator;
    }
  }
  return window;
}

/** Older rows can carry a subscription time but no individual times. Never backfill them. */
function storedLimits(json: string, at: number): StoredLimits {
  const saved = JSON.parse(json) as Payload;
  const windows: StoredWindow[] = [];
  if (Array.isArray(saved.windows)) {
    for (const value of saved.windows) {
      if (windows.length === MAX_SUBSCRIPTION_WINDOWS) break;
      const window = windowOf(value, at, "stored");
      if (window !== undefined) windows.push(window);
    }
  }
  const plan = isLimitName(saved.plan) ? saved.plan : undefined;
  return {
    windows,
    ...(plan === undefined ? {} : { plan }),
    ...(saved.none === true ? { none: true as const } : {}),
    ...(finite(saved.askedAt) ? { askedAt: saved.askedAt } : {}),
  };
}

/**
 * When a subscription resets, while all of it is used up at `at`: a turn stopped on its limit, its
 * reset is known and still ahead, and a window of the whole plan is full. With no limits read since
 * that turn, its word stands, unless a full window of one model or another quota explains it.
 */
export function planOutUntil(
  kept: Pick<SubscriptionState, "limits" | "limitsSeenAt" | "outAt" | "outUntil"> | undefined,
  at: number,
): number | undefined {
  if (kept?.outAt == null || kept.outUntil === null || kept.outUntil <= at) return undefined;
  const { windows } = kept.limits === null ? { windows: [] } : storedLimits(kept.limits, at);
  const full = windows.filter(({ usedPercent }) => usedPercent !== undefined && usedPercent >= 100);
  const readSince = kept.limitsSeenAt !== null && kept.limitsSeenAt > kept.outAt;
  const out = full.some(({ id }) => WHOLE_PLAN.includes(id)) || (!readSince && full.length === 0);
  return out ? kept.outUntil : undefined;
}

/** A named refusal only narrows the failure if the plan's own recent readings agree. */
export function onlyModelLimited(
  limits: string | null | undefined,
  window: string,
  reset: number,
  at: number,
  freshFor: number,
): boolean {
  if (!limits || !(reset > at)) return false;
  const { windows } = storedLimits(limits, at);
  const full = windows.filter((w) => w.usedPercent === 100);
  const shared = windows.filter((w) => WHOLE_PLAN.includes(w.id));
  const fresh = ({ recordedAt }: StoredWindow) =>
    recordedAt !== undefined && recordedAt <= at && at - recordedAt < freshFor;
  const model = full[0];
  // The plan read rounds to the minute, the rejection names the second.
  return (
    full.length === 1 &&
    model?.id === window &&
    fresh(model) &&
    model.resetsAt !== undefined &&
    Math.abs(Date.parse(model.resetsAt) - reset) <= 60_000 &&
    shared.length > 0 &&
    shared.every((w) => fresh(w) && w.usedPercent !== undefined && w.usedPercent < 100)
  );
}

/**
 * Whether `limits`, read at `at`, say that a plan has room (#7384): a window of its own was read then,
 * not only kept from before, and none is full, one model's or another quota's included.
 */
const hasRoom = ({ windows }: StoredLimits, at: number): boolean =>
  windows.some(({ id, recordedAt }) => WHOLE_PLAN.includes(id) && recordedAt === at) &&
  windows.every(({ usedPercent }) => (usedPercent ?? 0) < 100);

/** Whether windows were kept at all, those that have reset since included. */
const hadWindows = (json: string): boolean => {
  const { windows } = JSON.parse(json) as Payload;
  return Array.isArray(windows) && windows.length > 0;
};

/** When the program of subscription `id` last answered an ask for its limits. */
export function limitsAskedAt(state: SubscriptionView, id: string): number | undefined {
  const stored = state.subscriptionState(id)?.limits ?? null;
  const askedAt = stored === null ? undefined : (JSON.parse(stored) as Payload).askedAt;
  return finite(askedAt) ? askedAt : undefined;
}

/**
 * The program's answer when asked, in place of what was kept: its time moves even when it reads the
 * same, and a window it no longer has goes when the answer is the whole of them.
 */
function askedLimits(stored: StoredLimits | null, reported: Payload, at: number): StoredLimits {
  const none = reported.none === true;
  // On "none", what stands after limits it gave is of a plan that is gone. With no such answer
  // before, or a "none", what stands is of the program's own events, and stays.
  const over = none ? stored?.askedAt !== undefined && !stored.none : reported.whole === true;
  const kept = over ? [] : (stored?.windows ?? []);
  const windows = new Map(kept.map((each) => [each.id, each]));
  for (const value of Array.isArray(reported.windows) ? reported.windows : []) {
    const next = windowOf(value, at, "report");
    // One with no share used is no reading: what was kept stays.
    if (next?.usedPercent === undefined) continue;
    if (windows.has(next.id) || windows.size < MAX_SUBSCRIPTION_WINDOWS) windows.set(next.id, next);
  }
  const plan = isLimitName(reported.plan) ? reported.plan : stored?.plan;
  return {
    windows: byId(windows),
    ...(plan === undefined ? {} : { plan }),
    ...(none ? { none } : {}),
    askedAt: at,
  };
}

const byId = (windows: ReadonlyMap<string, StoredWindow>): StoredWindow[] =>
  [...windows.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

function mergeLimits(
  stored: StoredLimits | null,
  reported: Payload,
  at: number,
): StoredLimits | null {
  const windows = new Map((stored?.windows ?? []).map((each) => [each.id, each]));
  const plan = isLimitName(reported.plan) ? reported.plan : stored?.plan;
  const listed = Array.isArray(reported.windows) ? reported.windows : [];
  // The first explicit empty report still tells us the program answered. Filtering an old row
  // on read, on its own, is never a reason to write it or advance the subscription time.
  const firstEmpty =
    stored === null &&
    Array.isArray(reported.windows) &&
    listed.length === 0 &&
    reported.plan === undefined;
  let changed = firstEmpty || plan !== stored?.plan;
  for (const value of listed) {
    const next = windowOf(value, at, "report");
    if (next === undefined) continue;
    const prior = windows.get(next.id);
    if (prior === undefined) {
      if (windows.size === MAX_SUBSCRIPTION_WINDOWS) continue;
    } else {
      const boundary = prior.resetsAt ?? prior.lastKnownReset;
      const reset = next.resetsAt === undefined ? undefined : Date.parse(next.resetsAt);
      if (boundary !== undefined) {
        if (reset === undefined) next.lastKnownReset = boundary;
        // An answer's reset is to the minute and an event's isn't: within one, they are one period.
        else if (reset < Date.parse(boundary) - 60_000) continue;
      }
      // The ordering boundary is not the reset of a reading whose reset was unknown.
      const priorReset = prior.resetsAt === undefined ? undefined : Date.parse(prior.resetsAt);
      if (
        prior.recordedAt !== undefined &&
        prior.usedPercent === next.usedPercent &&
        prior.windowMinutes === next.windowMinutes &&
        prior.name === next.name &&
        priorReset === reset &&
        prior.reading?.denominator === next.reading?.denominator
      )
        continue;
    }
    windows.set(next.id, next);
    changed = true;
  }
  if (!changed) return null;
  return {
    windows: byId(windows),
    ...(plan === undefined ? {} : { plan }),
    ...(stored?.none ? { none: true as const } : {}),
    ...(stored?.askedAt === undefined ? {} : { askedAt: stored.askedAt }),
  };
}

export interface SubscriptionOptions {
  /** The engine's own home: no subscription's home may be it or inside it. */
  engineHome?: string;
  /**
   * Whether a named subscription's own last look found it signed in (`foundSignedIn`): a bot's add
   * is undone only before it is. Asked inside the commit, so it can't read the record itself. None
   * given, none is.
   */
  signedIn?: (subscription: Subscription) => boolean;
  /**
   * Whether a birth time equal to the change time is the folder's own (`birthTimesOwn`); read from
   * this system by default.
   */
  birthTimesOwn?: boolean;
}

/** Why a bot's add (`subscription.add.bot`) is refused: fixed sentences, said to the bot. */
export const ADD_REFUSALS = {
  notYours: "That task is not yours.",
  notAsked:
    "You can add a subscription only in a turn the person's own new message started. Tell them: " +
    '"Ask me again in a new message."',
  turnOver:
    "The turn that asked for this is over or was stopped, so no subscription was added. Add one " +
    "only if the person asks again.",
  notTheOwner: "Only the owner can ask to add a subscription in a run with nobody else's words.",
  oneATurn: "You have already added a subscription in this turn; one turn adds at most one.",
} as const;

/** Why the undo of a bot's add is refused: nothing left to undo, or it is in use since. */
export const ADD_UNDO_REFUSALS = {
  nothing: "There is nothing to undo.",
  inUse: (name: string) =>
    `${name} is signed in or a bot has run on it since, so this can't be undone.`,
} as const;

/**
 * The agents whose program takes a folder of its own for its settings and sign-in, so a second
 * subscription can be added for it. Any other runs only on its default subscription.
 */
const OWN_HOMES: readonly BotAgent[] = ["claude", "codex"];

/** Refuses an agent this engine doesn't offer; one it knows and doesn't offer yet says so. */
function checkAgent(agent: unknown): asserts agent is BotAgent {
  if (AGENTS.includes(agent as BotAgent)) return;
  throw new Refusal(
    isKnown(agent) ? NOT_OFFERED_LINE : `The agent is one of ${AGENTS.join(", ")}.`,
  );
}

/** The agent and the free name of one being added, or its refusal. It only reads. */
function checkAdded(
  state: StateView,
  payload: Payload,
): { agent: BotAgent; name: string; all: readonly Subscription[] } {
  const { agent } = payload;
  checkAgent(agent);
  if (!OWN_HOMES.includes(agent))
    throw new Refusal(`${AGENT_NAMES[agent]} has one subscription on each computer.`);
  const name = nameOf(payload.name);
  const all = state.subscriptions();
  checkFreeName(all, agent, name);
  return { agent, name, all };
}

/** The bot and its task of a bot's add, once its turn may make it, or its refusal. It only reads. */
function checkBotAdd(state: StateView, { botId, taskId, turnId }: Payload) {
  const bot = typeof botId === "string" ? state.bot(botId) : undefined;
  const task = typeof taskId === "string" ? state.task(taskId) : undefined;
  if (bot === undefined || task === undefined || task.botId !== bot.id)
    throw new Refusal(ADD_REFUSALS.notYours);
  if (turnId === undefined) throw new Refusal(ADD_REFUSALS.notAsked);
  // The tool looks at the agents first, so its turn may have ended, and another begun, since.
  const turn = state.runningTurn(task.id);
  if (turn === undefined || turn.id !== turnId || turn.stopRequested)
    throw new Refusal(ADD_REFUSALS.turnOver);
  if (!state.sentByClient(turn.messageId)) throw new Refusal(ADD_REFUSALS.notAsked);
  // It is the original owner's alone to ask for.
  if (!ownersTurn(state, turn.id)) throw new OwnerAdds(ADD_REFUSALS.notTheOwner);
  // A line in this task since its turn began is this turn's: one task runs one turn at once.
  if (state.addedSince(task.id, turn.startedAt ?? turn.createdAt))
    throw new Refusal(ADD_REFUSALS.oneATurn);
  return { bot, task };
}

/**
 * Why `subscription.add.bot` of `payload` would be refused now; undefined when it would not be.
 * Its own decider can't be asked (`EngineRecord.refusal`): that makes the new one's folder.
 */
export function botAddRefusal(state: StateView, payload: Payload) {
  try {
    checkBotAdd(state, payload);
    checkAdded(state, payload);
    return undefined;
  } catch (error) {
    if (error instanceof OwnerAdds) return error.detail();
    if (error instanceof Refusal) return error.message;
    throw error;
  }
}

/**
 * Where a subscription's bots go when it is removed, as its Remove in Settings has it (`movesTo` in
 * the app): where its agent's new bots start, or, when that is this one, its agent's own.
 */
export const botsGoTo = (
  state: StateView,
  { id, agent }: Pick<Subscription, "id" | "agent">,
): string => {
  const starts = state.newBotSubscription(agent);
  return starts === null || starts === id ? agent : starts;
};

/**
 * The subscription commands. `subscription.add` resolves the home as the system does and looks at
 * what it names, the one thing here that reads outside the record; it opens nothing inside the
 * folder. Every check is on that resolved folder, which is what is stored.
 */
export function subscriptionDeciders(options: SubscriptionOptions = {}): Record<string, Decider> {
  const { engineHome, birthTimesOwn, signedIn } = options;
  const deciders: Record<string, Decider> = {
    "subscription.add": (state, command, newId) =>
      decide(() => {
        const { home } = command.payload;
        const { agent, name, all } = checkAdded(state, command.payload);
        const id = newId();
        // Given no home, it gets a folder of its own, new, in the engine's home.
        if (home == null && engineHome !== undefined) {
          let made: string;
          try {
            made = makeHome(engineHome, id);
          } catch {
            throw new Refusal("Its folder couldn't be made.");
          }
          const { folder, identity, found } = resolvedFolder(made, birthTimesOwn);
          if (folder !== made) throw new Refusal("Its folder couldn't be made.");
          const subscription = {
            id,
            agent,
            name,
            home: folder,
            homeIdentity: identity,
            homeMade: true,
            madeIdentity: madeIdentityOf(found),
            createdAt: command.at,
          };
          return {
            events: [{ kind: "subscription.added", payload: { subscription } }],
            effects: [],
          };
        }
        if (typeof home !== "string" || !isAbsolute(home) || CONTROL.test(home)) {
          throw new Refusal("The home is the full path of a folder.");
        }
        const { folder, identity } = resolvedFolder(home, birthTimesOwn);
        if (engineHome !== undefined && isInside(folder, realOrGiven(engineHome))) {
          throw new Refusal("The home cannot be in the app's own folder.");
        }
        if (all.some((each) => each.agent === agent && each.home === folder)) {
          throw new Refusal("Another subscription of that agent has that home.");
        }
        const subscription = {
          id,
          agent,
          name,
          home: folder,
          homeIdentity: identity,
          createdAt: command.at,
        };
        return { events: [{ kind: "subscription.added", payload: { subscription } }], effects: [] };
      }),

    "subscription.rename": (state, command) =>
      decide(() => {
        const found = ownSubscription(state, command);
        const { was } = command.payload;
        if (was !== undefined && was !== found.name)
          throw new Refusal(renamedMeanwhile(found.name));
        const name = nameOf(command.payload.name);
        checkFreeName(state.subscriptions(), found.agent, name, found.id);
        const payload = { subscriptionId: found.id, name };
        // A bot's line of an earlier rename loses its Undo; the name it has already renames nothing.
        const replaced =
          name === found.name
            ? []
            : settingWritten(state, settingKey("subscription-name", found.id), command.id);
        return { events: [{ kind: "subscription.renamed", payload }, ...replaced], effects: [] };
      }),

    /**
     * The person says the folder at its home is still theirs: the stored path, resolved and checked
     * as an added one is, and its identity now replaces the one kept, unless it is beyond doubt the
     * same folder (`sameFolder`), whatever was written in it: then the one kept stays. The only
     * command that changes a kept identity. A folder the engine made is looked for in the engine's
     * home as it is now, which can have another path since: that one is stored then.
     */
    "subscription.home.confirm": (state, command) =>
      decide(() => {
        const found = ownSubscription(state, command);
        // Its own folder is in the engine's home, at the one path the engine gives it.
        const own = found.homeMade && engineHome !== undefined;
        const home = own ? madeHomePath(engineHome, found.id) : found.home!;
        const {
          folder,
          identity: read,
          found: now,
        } = resolvedFolder(home ?? found.home!, birthTimesOwn);
        if (folder !== home) throw new Refusal("That path leads to another folder now.");
        if (!own && engineHome !== undefined && isInside(folder, realOrGiven(engineHome))) {
          throw new Refusal("The home cannot be in the app's own folder.");
        }
        const others = state.subscriptions().filter((each) => each.id !== found.id);
        if (others.some((each) => each.agent === found.agent && each.home === folder)) {
          throw new Refusal("Another subscription of that agent has that home.");
        }
        const kept = found.homeIdentity;
        const identity = kept !== null && sameFolder(kept, now) ? kept : read;
        const payload = {
          subscriptionId: found.id,
          identity,
          ...(home !== found.home && { home }),
        };
        // Another folder in its place: a retry asked for in the one before is not run in this one.
        const retries =
          identity === found.homeIdentity ? [] : cancelRetriesForFolder(state, found.id);
        return {
          events: [...retries, { kind: "subscription.home.confirmed", payload }],
          effects: [],
        };
      }),

    /**
     * Refused while a bot runs on it, unless `moveBotsTo` names another subscription of its agent:
     * then every bot on it, a removed one included, moves there in the same commit, as `bot.update`
     * moves one, and it is removed. A removed bot, its folder kept, can still come back, but no app
     * lists it to be moved: when only such bots are left on it, they go to `botsGoTo` (#7362). When
     * its agent's new bots started on it, they start on the agent's default again.
     */
    "subscription.remove": (state, command) =>
      decide(() => {
        const found = ownSubscription(state, command);
        const bots = state.bots().filter((bot) => bot.subscription === found.id);
        const listed = bots.filter((bot) => bot.status !== "removed");
        const moveBotsTo =
          command.payload.moveBotsTo ??
          (bots.length > 0 && listed.length === 0 ? botsGoTo(state, found) : null);
        const payload = { subscriptionId: found.id };
        // New bots that started on it start on the agent's default again: a newer write of that.
        const replaced =
          state.newBotSubscription(found.agent) === found.id
            ? settingWritten(state, settingKey("new-bots-start", found.agent), command.id)
            : [];
        // Gone, it has no name to put back.
        const named = settingWritten(state, settingKey("subscription-name", found.id), command.id);
        const removed = [{ kind: "subscription.removed", payload }, ...replaced, ...named];
        // Its own folder is removed once it is gone, only if empty; a folder the person gave stays.
        const effects = found.homeMade
          ? [
              {
                kind: "subscription.home.remove",
                payload: {
                  subscriptionId: found.id,
                  home: found.home,
                  made: found.madeIdentity,
                },
              },
            ]
          : [];
        if (moveBotsTo == null) {
          if (bots.length > 0) {
            const names = listed.map((bot) => bot.name).join(", ");
            throw new Refusal(`These bots run on it: ${names}. Move them first.`);
          }
          return { events: removed, effects };
        }
        const to = typeof moveBotsTo === "string" ? state.subscription(moveBotsTo) : undefined;
        if (to === undefined) {
          throw new Refusal("The subscription to move its bots to does not exist.");
        }
        if (to.id === found.id) {
          throw new Refusal("Its bots can't move to the subscription being removed.");
        }
        if (to.agent !== found.agent) {
          throw new Refusal("Its bots can move only to another subscription of the same agent.");
        }
        // Each bot's retry not run on the subscription removed is not run on the one it moves to.
        const moved = bots.flatMap((bot) => [
          ...cancelRetriesForMove(state, bot.id, to.id),
          { kind: "bot.subscribed", payload: { botId: bot.id, subscription: to.id } },
        ]);
        return { events: [...moved, ...removed], effects };
      }),

    /**
     * The engine's own, never a client's: how the removal of a subscription's own folder ended,
     * kept once, so the app can tell after the subscription is gone.
     */
    "subscription.home.cleaned": (state, command) =>
      decide(() => {
        const { subscriptionId, end, reason } = command.payload;
        if (typeof subscriptionId !== "string" || !CLEANED.has(end as string)) return NOTHING;
        const kept = state.subscriptionRemoval(subscriptionId);
        if (kept?.outcome !== "pending") return NOTHING;
        const why = typeof reason === "string" && REASONS.has(reason) ? { reason } : {};
        const payload = { subscriptionId, end, ...why };
        return { events: [{ kind: "subscription.home.cleaned", payload }], effects: [] };
      }),

    /**
     * The subscription the agent's new bots start on when a person makes one naming none: any of
     * that agent's, its default included, which puts back the start before any was chosen.
     */
    "subscription.default.set": (state, command) =>
      decide(() => {
        const { agent, subscription } = command.payload;
        checkAgent(agent);
        const found =
          typeof subscription === "string" ? state.subscription(subscription) : undefined;
        if (found === undefined) throw new Refusal("That subscription does not exist.");
        if (found.agent !== agent) throw new Refusal("That subscription is another agent's.");
        if ((state.newBotSubscription(agent as BotAgent) ?? agent) === found.id) return NOTHING;
        const payload = { agent, subscriptionId: found.id };
        // A bot's line of an earlier change loses its Undo.
        const replaced = settingWritten(state, settingKey("new-bots-start", agent), command.id);
        return {
          events: [{ kind: "subscription.default.set", payload }, ...replaced],
          effects: [],
        };
      }),

    /**
     * What the turn runner reports: the limits a session on it said, merged into those stored;
     * nothing when the merge changes nothing. `asked`: its program's answer to the engine's own ask
     * (`limit-reads.ts`), always kept, with its time; one with room in it ends a usage limit it was
     * marked with. `forget`: another account may be signed in, so what was kept goes, and with it
     * that mark.
     */
    "subscription.limits"(state, command) {
      const { subscriptionId, limits: reported, asked, forget } = command.payload;
      if (typeof subscriptionId !== "string" || state.subscription(subscriptionId) === undefined) {
        return NOTHING;
      }
      const kept = state.subscriptionState(subscriptionId);
      const stored = kept?.limits ?? null;
      if (forget === true) {
        const events: NewEvent[] = [];
        if (stored !== null)
          events.push({ kind: "subscription.limits.forgotten", payload: { subscriptionId } });
        if (kept?.outAt != null)
          events.push({ kind: "subscription.back", payload: { subscriptionId } });
        return { events, effects: [] };
      }
      if (typeof reported !== "object" || reported === null) return NOTHING;
      const before = stored === null ? null : storedLimits(stored, command.at);
      const limits =
        asked === true
          ? askedLimits(before, reported as Payload, command.at)
          : mergeLimits(before, reported as Payload, command.at);
      if (limits === null) return NOTHING;
      const payload = { subscriptionId, limits };
      const events: NewEvent[] = [{ kind: "subscription.limits.seen", payload }];
      if (asked === true && kept?.outAt != null && hasRoom(limits, command.at))
        events.push({ kind: "subscription.back", payload: { subscriptionId } });
      return { events, effects: [] };
    },

    /** A turn on it stopped on a usage limit; `until` when it resets, if the agent said. */
    "subscription.out"(state, command) {
      const { subscriptionId, until } = command.payload;
      if (typeof subscriptionId !== "string" || state.subscription(subscriptionId) === undefined) {
        return NOTHING;
      }
      const payload = { subscriptionId, until: typeof until === "number" ? until : null };
      return { events: [{ kind: "subscription.out", payload }], effects: [] };
    },

    /**
     * A read of its program's models, already cleaned, or null for none, with what the program
     * was then: kept, with when it was read. A read the look chose to make (`chosen`) is kept
     * whatever it found, so its time moves; one made at every look is kept only when it differs.
     */
    "subscription.models"(state, command) {
      const { subscriptionId, models, seen, chosen } = command.payload;
      if (typeof subscriptionId !== "string" || state.subscription(subscriptionId) === undefined) {
        return NOTHING;
      }
      const payload = {
        subscriptionId,
        models: Array.isArray(models) ? models : null,
        seen: typeof seen === "object" && seen !== null ? seen : null,
      };
      const stored = state.subscriptionState(subscriptionId);
      const same =
        (stored?.models ?? null) === (payload.models === null ? null : JSON.stringify(models)) &&
        (stored?.modelsSeen ?? null) === (payload.seen === null ? null : JSON.stringify(seen));
      if (chosen !== true && same && (stored !== undefined || payload.models === null)) {
        return NOTHING;
      }
      return { events: [{ kind: "subscription.models.seen", payload }], effects: [] };
    },

    /**
     * A check of its home (`checkHome`): `changed` when it failed, which sets the flag; otherwise the
     * folder's identity, kept only when none is, which also clears the flag. Never replaces a kept
     * identity: only the person's confirm does.
     */
    "subscription.home"(state, command) {
      const { subscriptionId, identity, changed } = command.payload;
      if (typeof subscriptionId !== "string") return NOTHING;
      const found = state.subscription(subscriptionId);
      if (found === undefined || found.isDefault) return NOTHING;
      if (changed === true) {
        if (found.homeChanged) return NOTHING;
        // The folder a retry was asked for in is gone: that ask ends here, and no folder put back,
        // confirmed or found again after a restart brings it back. A retry's turn already begun
        // has its own checks before anything is handed.
        return {
          events: [
            ...cancelRetriesForFolder(state, subscriptionId),
            { kind: "subscription.home.changed", payload: { subscriptionId } },
          ],
          effects: [],
        };
      }
      if (typeof identity !== "string") return NOTHING;
      if (found.homeIdentity !== null && !found.homeChanged) return NOTHING;
      const payload = { subscriptionId, identity };
      return { events: [{ kind: "subscription.home.kept", payload }], effects: [] };
    },

    /** A turn on it got an answer: a usage limit it was marked with is over, as after a reading with room. */
    "subscription.back"(state, command) {
      const { subscriptionId } = command.payload;
      if (typeof subscriptionId !== "string") return NOTHING;
      if (state.subscriptionState(subscriptionId)?.outAt == null) return NOTHING;
      return { events: [{ kind: "subscription.back", payload: { subscriptionId } }], effects: [] };
    },

    /**
     * The engine's tool's own, never a client's (`add_subscription`): the bot `botId` adds a named
     * subscription of `agent`, as Settings does, the one `subscription.add` with no folder, so the
     * engine makes its own; and a line in its task `taskId` with Undo. Only while the turn that
     * asked, `turnId`, still runs in that task and nobody stopped it, only when the person's own
     * message started it, with a team only with nobody's words in it but the owner's, and once a
     * turn. It moves no bot and changes where none start.
     */
    "subscription.add.bot": (state, command, newId) =>
      decide(() => {
        const { agent, name } = command.payload;
        const { bot, task } = checkBotAdd(state, command.payload);
        const added = deciders["subscription.add"]!(
          state,
          { ...command, payload: { agent, name } },
          newId,
        );
        if ("refused" in added) return added;
        const subscription = added.events[0]!.payload.subscription as {
          id: string;
          agent: BotAgent;
          name: string;
        };
        const line = {
          kind: "subscription-added",
          subscriptionId: subscription.id,
          addId: command.id,
          agent: subscription.agent,
          name: cleanText(subscription.name, SUBSCRIPTION_NAME_MAX_CHARS),
          undone: false,
        };
        const said = {
          kind: "message.sent",
          taskId: task.id,
          payload: {
            messageId: newId(),
            role: "system",
            text: `${bot.name} added ${programNameOf(line.agent, line.name)}.`,
            status: "whole",
            ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
            line,
          },
        };
        return { events: [...added.events, said], effects: [] };
      }),

    /**
     * Removes the subscription a bot's add `addId` added, as `subscription.remove` does, its own
     * folder with it once empty, and marks its line undone; only while it is neither signed in nor
     * used: no bot on it, a removed one included, no turn ever ran on it, nothing read of it, and
     * the record's mark that it was never signed in still there.
     */
    "subscription.add.undo": (state, command, newId) =>
      decide(() => {
        const { addId } = command.payload;
        const found = typeof addId === "string" ? state.addLine(addId) : undefined;
        const shown = found === undefined ? undefined : state.message(found.messageId)?.line;
        if (shown?.kind !== "subscription-added" || shown.undone)
          throw new Refusal(ADD_UNDO_REFUSALS.nothing);
        const subscription = state.subscription(shown.subscriptionId);
        if (subscription === undefined || subscription.isDefault)
          throw new Refusal(ADD_UNDO_REFUSALS.nothing);
        const onIt = state.bots().some((bot) => bot.subscription === subscription.id);
        const used = state.subscriptionUsed(subscription.id);
        const wasSignedIn =
          signedIn?.(subscription) === true || !state.neverSignedIn(subscription.id);
        if (onIt || used || wasSignedIn)
          throw new Refusal(ADD_UNDO_REFUSALS.inUse(subscriptionName(subscription)));
        const removal = { ...command, payload: { subscriptionId: subscription.id } };
        const removed = deciders["subscription.remove"]!(state, removal, newId);
        if ("refused" in removed) return removed;
        const undone = {
          kind: "subscription.add.undone",
          taskId: found!.taskId,
          payload: { addId, messageId: found!.messageId },
        };
        return { ...removed, events: [...removed.events, undone] };
      }),
  };
  return deciders;
}

const idOf = (payload: Payload): string => String(payload.subscriptionId);
const clearLimits = (db: DatabaseSync, id: string): void => {
  keepHadPlan(db, id);
  db.prepare(
    "UPDATE subscription_state SET limits_json = NULL, limits_seen_at = NULL WHERE subscription_id = ?",
  ).run(id);
};

/** A subscription's saved models and what was read of them, cleared. */
function clearModels(db: DatabaseSync, id: string): void {
  keepHadPlan(db, id);
  db.prepare(
    `UPDATE subscription_state SET models_json = NULL, models_at = NULL, models_seen_json = NULL
     WHERE subscription_id = ?`,
  ).run(id);
}

export const SUBSCRIPTION_PROJECTORS: Record<string, Projector> = {
  "subscription.added"(db, event) {
    const { id, agent, name, home, homeIdentity, homeMade, madeIdentity, createdAt } = event.payload
      .subscription as Row;
    db.prepare(
      `INSERT INTO subscriptions
         (id, agent, name, home, home_identity, home_made, made_identity, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      String(id),
      String(agent),
      String(name),
      String(home),
      typeof homeIdentity === "string" ? homeIdentity : null,
      homeMade === true ? 1 : 0,
      homeMade === true && typeof madeIdentity === "string" ? madeIdentity : null,
      Number(createdAt),
    );
    // The engine made its folder, empty: nobody has signed it in yet.
    if (homeMade === true) writeMeta(db, neverSignedInKey(String(id)), 1);
  },
  "subscription.home.kept"(db, event) {
    db.prepare(
      `UPDATE subscriptions SET home_identity = COALESCE(home_identity, ?), home_changed = 0
       WHERE id = ?`,
    ).run(String(event.payload.identity), idOf(event.payload));
  },
  "subscription.home.changed"(db, event) {
    db.prepare("UPDATE subscriptions SET home_changed = 1 WHERE id = ?").run(idOf(event.payload));
    // The models it offered were the folder's that is gone: neither a confirm of the one now
    // there nor a restart gives them back. A bot's own choice of model is its own, and stays.
    clearModels(db, idOf(event.payload));
    // Nothing is known of the sign-in of whatever folder is there next.
    forgetNeverSignedIn(db, idOf(event.payload));
  },
  "subscription.home.confirmed"(db, event) {
    const id = idOf(event.payload);
    const identity = String(event.payload.identity);
    const before = db.prepare("SELECT home_identity FROM subscriptions WHERE id = ?").get(id);
    db.prepare(
      `UPDATE subscriptions SET home_identity = ?, home_changed = 0, home = COALESCE(?, home)
       WHERE id = ?`,
    ).run(identity, event.payload.home == null ? null : String(event.payload.home), id);
    // The new folder can be another account. Its first reset need not be later than the
    // previous account's. Confirming the same folder again keeps both models and readings.
    if (before !== undefined && before.home_identity !== identity) {
      clearModels(db, id);
      forgetNeverSignedIn(db, id);
      clearLimits(db, id);
    }
  },
  "subscription.renamed"(db, event) {
    db.prepare("UPDATE subscriptions SET name = ? WHERE id = ?").run(
      String(event.payload.name),
      idOf(event.payload),
    );
  },
  "subscription.removed"(db, event) {
    const id = idOf(event.payload);
    const row = db
      .prepare("SELECT agent, name, home, home_made FROM subscriptions WHERE id = ?")
      .get(id);
    // The agent's new bots, which started on it, start on its default again.
    if (row !== undefined) {
      db.prepare("DELETE FROM meta WHERE key = ? AND value = ?").run(
        startsHereKey(String(row.agent)),
        id,
      );
      // What becomes of its folder, kept past it: its own is looked at next, a given one stays.
      db.prepare(
        `INSERT OR REPLACE INTO subscription_removals
           (subscription_id, agent, name, home, outcome, removed_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        String(row.agent),
        String(row.name),
        String(row.home),
        Number(row.home_made) === 1 ? "pending" : "given",
        event.occurredAt,
      );
    }
    forgetNeverSignedIn(db, id);
    db.prepare("DELETE FROM meta WHERE key = ?").run(hadPlanKey(id));
    keepSubscriptionName(db, id);
    db.prepare("DELETE FROM subscription_state WHERE subscription_id = ?").run(id);
    db.prepare("DELETE FROM subscriptions WHERE id = ?").run(id);
  },
  "subscription.add.undone"(db, event) {
    db.prepare(
      "UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true')) WHERE id = ?",
    ).run(String(event.payload.messageId));
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
  "subscription.home.cleaned"(db, event) {
    db.prepare(
      `UPDATE subscription_removals SET outcome = ?, reason = ?
       WHERE subscription_id = ? AND outcome = 'pending'`,
    ).run(
      String(event.payload.end),
      typeof event.payload.reason === "string" ? event.payload.reason : null,
      idOf(event.payload),
    );
  },
  /** Its default is kept as none chosen. */
  "subscription.default.set"(db, event) {
    const agent = String(event.payload.agent);
    const id = idOf(event.payload);
    if (id === agent) db.prepare("DELETE FROM meta WHERE key = ?").run(startsHereKey(agent));
    else writeMeta(db, startsHereKey(agent), id);
  },
  "subscription.limits.seen"(db, event) {
    keepHadPlan(db, idOf(event.payload));
    db.prepare(
      `INSERT INTO subscription_state (subscription_id, limits_json, limits_seen_at) VALUES (?, ?, ?)
       ON CONFLICT (subscription_id) DO UPDATE SET limits_json = excluded.limits_json,
         limits_seen_at = excluded.limits_seen_at`,
    ).run(idOf(event.payload), JSON.stringify(event.payload.limits), event.occurredAt);
    keepHadPlan(db, idOf(event.payload));
    forgetNeverSignedIn(db, idOf(event.payload));
  },
  "subscription.limits.forgotten"(db, event) {
    clearLimits(db, idOf(event.payload));
  },
  "subscription.models.seen"(db, event) {
    const { models, seen } = event.payload;
    keepHadPlan(db, idOf(event.payload));
    db.prepare(
      `INSERT INTO subscription_state (subscription_id, models_json, models_at, models_seen_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (subscription_id) DO UPDATE SET models_json = excluded.models_json,
         models_at = excluded.models_at, models_seen_json = excluded.models_seen_json`,
    ).run(
      idOf(event.payload),
      Array.isArray(models) ? JSON.stringify(models) : null,
      event.occurredAt,
      typeof seen === "object" && seen !== null ? JSON.stringify(seen) : null,
    );
    keepHadPlan(db, idOf(event.payload));
    if ((seen as Payload | null)?.signedIn === true) forgetNeverSignedIn(db, idOf(event.payload));
  },
  "subscription.out"(db, event) {
    const until = event.payload.until;
    db.prepare(
      `INSERT INTO subscription_state (subscription_id, out_at, out_until) VALUES (?, ?, ?)
       ON CONFLICT (subscription_id) DO UPDATE SET out_at = excluded.out_at,
         out_until = excluded.out_until`,
    ).run(idOf(event.payload), event.occurredAt, typeof until === "number" ? until : null);
  },
  "subscription.back"(db, event) {
    db.prepare(
      "UPDATE subscription_state SET out_at = NULL, out_until = NULL WHERE subscription_id = ?",
    ).run(idOf(event.payload));
  },
};
