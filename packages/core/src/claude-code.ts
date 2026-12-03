// A bot on the person's Claude plan, through the Claude Code program on the Mac that runs their
// gateway (#1657). OpenClaw runs a bot through Claude Code when the bot's model is an Anthropic
// model whose runtime is `claude-cli`; Claude Code then answers on whatever it is signed in to.
// Clawtrate never signs in, and never reads, keeps or passes on a sign-in: it learns whether
// Claude Code is signed in only by asking the program itself (`claude auth status --json`, on the
// host), and keeps of the answer only its status, its kind and a short plan name. What crosses
// the bridge is `ClaudeCodeCheck` and `ClaudeCodeChange`, plain data with no credential in it.
//
// Here: reading the program's two answers, choosing the model, the one write that points one bot
// at Claude Code and its Undo, and whether the bot's first reply on the route has come.

import { readCatalog, type CatalogModel, type MissingStep } from "./accounts.ts";
import { asRecord, type RawRecord } from "./mapping.ts";
import { runHasAnswer } from "./runs.ts";
import type { Transcript } from "./types.ts";

/** The provider whose models Claude Code runs. */
export const CLAUDE_PROVIDER = "anthropic";
/** OpenClaw's runtime that runs a model through the Claude Code program. */
export const CLAUDE_CODE_RUNTIME = "claude-cli";
/**
 * OpenClaw's reserved selector for Claude Code's own sign-in: a bot's model ref with it never
 * takes a saved Anthropic profile instead, on a gateway that has one. It names no stored
 * credential.
 */
export const CLAUDE_CODE_SELECTOR = "anthropic:claude-cli";
/** The words a move is refused with when the bot's settings aren't written as they run. */
export const CLAUDE_CODE_SOURCE_REFUSED =
  "This bot's model is set through a file or a variable your gateway's config includes, so Clawtrate couldn't undo the change exactly. Nothing was changed.";
/** The most characters of a bot's model setting kept for Undo, encoded. */
export const MAX_CLAUDE_CODE_UNDO_CHARS = 4_096;
/** The most moves the desktop host keeps for Undo: past it, the oldest is let go. */
export const MAX_CLAUDE_CODE_MOVES = 8;
/** A plan's short name as kept: a word or two, at most 24 characters; anything else is dropped. */
const planName = (value: unknown): string | null =>
  typeof value === "string" && /^[A-Za-z][A-Za-z0-9 _-]{0,23}$/.test(value) ? value : null;

/**
 * What the host found of Claude Code on the gateway's Mac. `plan`: signed in to a Claude plan;
 * `other`: signed in some other way (an API key, a cloud provider), which isn't the plan;
 * `signed-out`; `not-found`: no program at the places it is installed; `unknown`: it didn't
 * answer in time, or its answer didn't read; `unavailable`: this host can't look (not the
 * packaged Mac app, or the gateway isn't on this Mac).
 */
export type ClaudeCodeStatus =
  "plan" | "other" | "signed-out" | "not-found" | "unknown" | "unavailable";

export type ClaudeCodeCheck = {
  status: ClaudeCodeStatus;
  /** The program's version, `x.y.z`, when it said one. */
  version: string | null;
  /** The plan's short name as the program gives it ("max", "pro"), with `plan` only. */
  plan: string | null;
};

/** `claude --version`: its first `x.y.z`, or null. */
export function readClaudeVersion(stdout: string): string | null {
  return /\b(\d{1,4}\.\d{1,4}\.\d{1,6})\b/.exec(stdout.slice(0, 256))?.[1] ?? null;
}

/**
 * `claude auth status --json`: only whether it is signed in, how, and the plan's short name. Every
 * other field (an address, an organisation, anything else) is left unread. Signed in through
 * claude.ai is the plan; signed in any other way is `other`; an answer that isn't this shape is
 * `unknown`.
 */
export function readClaudeAuthStatus(stdout: string): {
  status: "plan" | "other" | "signed-out" | "unknown";
  plan: string | null;
} {
  let answer: RawRecord | null;
  try {
    answer = asRecord(JSON.parse(stdout));
  } catch {
    return { status: "unknown", plan: null };
  }
  if (answer?.loggedIn === false) return { status: "signed-out", plan: null };
  if (answer?.loggedIn !== true) return { status: "unknown", plan: null };
  if (answer.authMethod !== "claude.ai") return { status: "other", plan: null };
  return { status: "plan", plan: planName(answer.subscriptionType) };
}

/** A check's answer, as it crosses the bridge: one of the statuses, the rest only when sound. */
export function checkedClaudeCode(value: unknown): ClaudeCodeCheck {
  const raw = asRecord(value);
  const statuses: ClaudeCodeStatus[] = [
    "plan",
    "other",
    "signed-out",
    "not-found",
    "unknown",
    "unavailable",
  ];
  const status = statuses.find((each) => each === raw?.status) ?? "unknown";
  const version = typeof raw?.version === "string" ? readClaudeVersion(raw.version) : null;
  return { status, version, plan: status === "plan" ? planName(raw?.plan) : null };
}

/**
 * The model the bot runs on Claude Code: its own model when that is an Anthropic model the gateway
 * lists, else the first listed Sonnet, else the first listed Anthropic model; null when the
 * gateway lists none.
 */
export function pickClaudeModel(catalog: unknown, current: string | null): string | null {
  const rows: CatalogModel[] = readCatalog(catalog).filter(
    (row) => row.provider === CLAUDE_PROVIDER && row.id.length > 0,
  );
  const own = current?.startsWith(`${CLAUDE_PROVIDER}/`)
    ? current.slice(CLAUDE_PROVIDER.length + 1).split("@")[0]
    : null;
  return (
    rows.find((row) => row.id === own)?.id ??
    rows.find((row) => /sonnet/i.test(row.id))?.id ??
    rows[0]?.id ??
    null
  );
}

/**
 * What one write changed, for its Undo: plain data, with no credential in it, kept by the host that
 * made the write and never taken back from a page. `before` says which of the settings the write
 * touches the bot had, and what each was: a setting it didn't have is `absent`, so Undo takes away
 * only what the write added.
 */
export type ClaudeCodeChange = {
  botId: string;
  /** The model ref written as the bot's model. */
  ref: string;
  /** The key of the bot's model entry the runtime was written under: `anthropic/<model>`. */
  key: string;
  before: {
    /** The bot's `model` setting. */
    model: Before;
    /** The bot's `models` map: absent, or there (whatever it held). */
    models: "absent" | "present";
    /** The map's entry for `key`, and in it `agentRuntime`. */
    entry: "absent" | "present";
    runtime: Before;
  };
};

/** A setting before the write: not there, or there with its value. */
export type Before = { absent: true } | { absent: false; value: unknown };

const entryOf = (config: RawRecord | null, botId: string): RawRecord | null =>
  asRecord(asRecord(asRecord(config?.agents)?.entries)?.[botId]);

/** The bot's entry in a `config.get` answer's resolved settings: what the gateway runs. */
const resolvedEntry = (read: RawRecord | null, botId: string) =>
  entryOf(asRecord(read?.config), botId);

/**
 * Whether the bot's model and its model's entry are written in the config file as the gateway
 * resolves them (`parsed` against `config`), so a merge patch of them writes them back exactly:
 * not when an `$include` stands on the way to them (`agents`, `entries`, the bot, its `models`, or
 * the entry), nor when what is written differs from what runs (a `${VAR}`, say). An answer with no
 * `parsed` has nothing else to go by, and its resolved settings are taken as written.
 */
function writtenAsResolved(read: RawRecord | null, botId: string, key: string): boolean {
  if (!read || !Object.hasOwn(read, "parsed")) return true;
  const parsed = asRecord(read.parsed);
  if (!parsed) return false;
  const included = (record: RawRecord | null) =>
    record !== null && Object.hasOwn(record, "$include");
  const agents = asRecord(parsed.agents);
  const entries = asRecord(agents?.entries);
  const written = asRecord(entries?.[botId]);
  const writtenModels = asRecord(written?.models);
  const writtenEntry = asRecord(writtenModels?.[key]);
  if ([parsed, agents, entries, written, writtenModels, writtenEntry].some(included)) return false;
  const runs = resolvedEntry(read, botId);
  const runsModels = asRecord(runs?.models);
  return (
    own(written, "model") === own(runs, "model") &&
    sameSetting(written?.model, runs?.model) &&
    own(written, "models") === own(runs, "models") &&
    own(writtenModels, key) === own(runsModels, key) &&
    sameSetting(writtenModels?.[key], runsModels?.[key])
  );
}

/** Whether the gateway keeps a saved Anthropic sign-in a bot's model ref could take instead. */
function savedClaudeProfiles(read: RawRecord | null): boolean {
  const profiles = asRecord(asRecord(asRecord(read?.config)?.auth)?.profiles) ?? {};
  return Object.entries(profiles).some(
    ([id, profile]) =>
      id !== CLAUDE_CODE_SELECTOR &&
      (id.startsWith(`${CLAUDE_PROVIDER}:`) || asRecord(profile)?.provider === CLAUDE_PROVIDER),
  );
}

const plainId = (value: string) => /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value);
const plainModel = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const own = (record: RawRecord | null, key: string) =>
  record !== null && Object.hasOwn(record, key);
const beforeOf = (record: RawRecord | null, key: string): Before =>
  own(record, key) ? { absent: false, value: record![key] } : { absent: true };

/**
 * Whether two settings are the same: the same values and the same keys, in any order (a gateway may
 * give an object's keys in another order than they were written).
 */
export function sameSetting(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((each, at) => sameSetting(each, b[at]))
    );
  const x = asRecord(a);
  const y = asRecord(b);
  if (x === null || y === null) return x === null && y === null && Object.is(a, b);
  const keys = Object.keys(x);
  return (
    keys.length === Object.keys(y).length &&
    keys.every((key) => Object.hasOwn(y, key) && sameSetting(x[key], y[key]))
  );
}

/**
 * The one write that points `botId` at Claude Code, from the config it is held to: its model, with
 * no fallbacks, and that model's runtime, `claude-cli`. On a gateway that keeps a saved Anthropic
 * sign-in, the model ref names Claude Code's own (`CLAUDE_CODE_SELECTOR`), so the bot can't take the
 * saved one. Returns why not, instead, for a bot the config doesn't have, an id or a model that
 * can't be written as a key, or a setting too large to keep for Undo.
 */
export function claudeCodeRoute(
  read: RawRecord | null,
  botId: string,
  model: string,
):
  | { patch: RawRecord; replacePaths: string[]; change: ClaudeCodeChange }
  | { refused: "bot" | "name" | "size" | "source" } {
  if (!plainId(botId) || !plainModel(model)) return { refused: "name" };
  // The snapshot is of the settings as the gateway resolves them, and only where they are written
  // so in the config: Undo compares and writes back those same settings.
  const entry = resolvedEntry(read, botId);
  if (!entry) return { refused: "bot" };
  const key = `${CLAUDE_PROVIDER}/${model}`;
  if (!writtenAsResolved(read, botId, key)) return { refused: "source" };
  const ref = savedClaudeProfiles(read) ? `${key}@${CLAUDE_CODE_SELECTOR}` : key;
  const models = asRecord(entry?.models);
  const modelEntry = asRecord(models?.[key]);
  const before: ClaudeCodeChange["before"] = {
    model: beforeOf(entry, "model"),
    models: own(entry, "models") ? "present" : "absent",
    entry: own(models, key) ? "present" : "absent",
    runtime: beforeOf(modelEntry, "agentRuntime"),
  };
  if (JSON.stringify(before).length > MAX_CLAUDE_CODE_UNDO_CHARS) return { refused: "size" };
  return {
    patch: {
      agents: {
        entries: {
          [botId]: {
            model: { primary: ref, fallbacks: [] },
            models: { [key]: { agentRuntime: { id: CLAUDE_CODE_RUNTIME } } },
          },
        },
      },
    },
    replacePaths: [`agents.entries.${botId}.model.fallbacks`],
    change: { botId, ref, key, before },
  };
}

/** What the write put there, as a later read gives it. */
const writtenModel = (change: ClaudeCodeChange) => ({ primary: change.ref, fallbacks: [] });
const writtenRuntime = { id: CLAUDE_CODE_RUNTIME };

/** Whether a config read after the write runs the bot as written. */
export function routedAsWritten(read: RawRecord | null, change: ClaudeCodeChange): boolean {
  const entry = entryOf(asRecord(read?.config), change.botId);
  const runtime = asRecord(asRecord(entry?.models)?.[change.key])?.agentRuntime;
  return sameSetting(entry?.model, writtenModel(change)) && sameSetting(runtime, writtenRuntime);
}

/**
 * A setting as it was, sent over the written one: a merge patch merges an object into what is
 * there, so each key the write put there that the old setting didn't have is taken away by name.
 */
function over(value: unknown, written: Record<string, unknown>): unknown {
  const old = asRecord(value);
  if (!old) return value;
  const gone = Object.keys(written).filter((key) => !Object.hasOwn(old, key));
  return { ...Object.fromEntries(gone.map((key) => [key, null])), ...old };
}

/**
 * Undo's write, from a config read now: each setting the write made goes back to what it was only
 * while it is still what the write put there; one changed since is left as it is, and named in
 * `kept`. A setting, an entry or a map the bot didn't have is taken away again, and only when it
 * holds nothing but what the write put there. Null patch: nothing is the write's any more.
 */
export function undoClaudeCodeRoute(
  read: RawRecord | null,
  change: ClaudeCodeChange,
): { patch: RawRecord | null; replacePaths: string[]; kept: Array<"model" | "runtime"> } {
  const entry = resolvedEntry(read, change.botId);
  // Settings that have come to sit in an included file, or anywhere they aren't written as they
  // run, can't be written back exactly: nothing is sent, and both are said to be changed since.
  if (!writtenAsResolved(read, change.botId, change.key))
    return { patch: null, replacePaths: [], kept: ["model", "runtime"] };
  const back: RawRecord = {};
  const replacePaths: string[] = [];
  const kept: Array<"model" | "runtime"> = [];
  const { before } = change;
  if (sameSetting(entry?.model, writtenModel(change))) {
    back.model = before.model.absent ? null : over(before.model.value, writtenModel(change));
    // The written `fallbacks: []` goes, whatever comes back: the gateway takes an array away only
    // with its own path named (OpenClaw 2026.11.13), an empty one included.
    replacePaths.push(`agents.entries.${change.botId}.model.fallbacks`);
  } else kept.push("model");
  const models = asRecord(entry?.models);
  const modelEntry = asRecord(models?.[change.key]);
  if (sameSetting(modelEntry?.agentRuntime, writtenRuntime)) {
    const onlyOurs = sameSetting(modelEntry, { agentRuntime: writtenRuntime });
    if (before.models === "absent" && onlyOurs && Object.keys(models!).length === 1)
      back.models = null;
    else if (before.entry === "absent" && onlyOurs) back.models = { [change.key]: null };
    else
      back.models = {
        [change.key]: {
          agentRuntime: before.runtime.absent ? null : over(before.runtime.value, writtenRuntime),
        },
      };
  } else kept.push("runtime");
  if (Object.keys(back).length === 0) return { patch: null, replacePaths, kept };
  // A merge patch's null removes: a setting the bot didn't have is taken away again.
  return { patch: { agents: { entries: { [change.botId]: back } } }, replacePaths, kept };
}

/** Whether a config read after Undo has the bot's settings back as they were before the write. */
export function restoredAsBefore(read: RawRecord | null, change: ClaudeCodeChange): boolean {
  const entry = entryOf(asRecord(read?.config), change.botId);
  const { before } = change;
  const model = before.model.absent
    ? !own(entry, "model")
    : sameSetting(entry?.model, before.model.value);
  const models = asRecord(entry?.models);
  if (before.models === "absent") return model && !own(entry, "models");
  if (before.entry === "absent") return model && !own(models, change.key);
  const modelEntry = asRecord(models?.[change.key]);
  const runtime = before.runtime.absent
    ? !own(modelEntry, "agentRuntime")
    : sameSetting(modelEntry?.agentRuntime, before.runtime.value);
  return model && runtime;
}

/** The message that asks for the first reply on the route, in the new task it opens. */
export const REPLY_CHECK_TEXT =
  "Please answer in one short sentence, so I know you can reply on my Claude plan.";
export const REPLY_CHECK_LABEL = "First reply on your plan";
/**
 * The names the first reply's task is asked under, one after another: the gateway keeps a bot's
 * task names unique ("label already in use"), so a bot moved again gets "First reply on your plan
 * (2)", and so on, up to this many.
 */
export const REPLY_CHECK_LABEL_TRIES = 5;
export const replyCheckLabel = (attempt: number) =>
  attempt <= 1 ? REPLY_CHECK_LABEL : `${REPLY_CHECK_LABEL} (${attempt})`;
/** The gateway's answer to a task name another task of the bot has. */
export const labelInUse = (error: unknown) =>
  error instanceof Error && /^label already in use: /.test(error.message);

/**
 * How the bot's first reply on the route stands. Only the run the host's own message started
 * (`runId`) counts, never another run of the task. `replied` once that run completed with an answer
 * of its own (`runHasAnswer`) and the gateway says the Claude Code runtime answered it (the run's
 * `provider`); `other` when it says another runtime did (the route was put back in between);
 * `unconfirmed` when its history of the run says nothing of it (until history has the run, a reply
 * with no runtime named is still `waiting`); `failed` once that run failed, stopped or was cancelled,
 * whatever text it left; else `waiting`. A catalog read, an accepted send or a run still going is
 * never a reply.
 */
export type FirstReply = "waiting" | "replied" | "unconfirmed" | "other" | "failed" | "unclear";

export function replyCheckOf(
  transcript: Pick<Transcript, "status" | "runs" | "steerAliases" | "queueAliases"> | undefined,
  runId: string | null,
): FirstReply {
  if (!transcript || transcript.status !== "ready" || runId === null) return "waiting";
  const canonical = (id: string) =>
    transcript.steerAliases[id] ?? transcript.queueAliases[id] ?? id;
  const asked = canonical(runId);
  const run = transcript.runs.find((each) => canonical(each.id) === asked);
  if (!run) return "waiting";
  if (run.state === "failed" || run.state === "stopped" || run.state === "cancelled")
    return "failed";
  if (run.state !== "completed" || !runHasAnswer(run)) return "waiting";
  if (run.provider === CLAUDE_CODE_RUNTIME) return "replied";
  if (run.provider !== null) return "other";
  // A live event names no runtime: the gateway's history of the run, once read, is its word.
  return run.ranInHistory ? "unconfirmed" : "waiting";
}

/**
 * The host's answer to "Use this sign-in": the move's own id, which Undo names; whether the gateway
 * applied it (`yes`), took it without applying it yet (`no`), or took it and couldn't be read back
 * (`unknown`); and, only after a confirmed apply, the task the first reply is asked in, or why it
 * couldn't be asked.
 */
export type ClaudeCodeMove = {
  id: string;
  botId: string;
  applied: "yes" | "no" | "unknown";
  key: string | null;
  /** The run the first reply was asked in: the host's own message, the only run that counts. */
  runId: string | null;
  askError: string | null;
};

/**
 * A bot made on the plan (first-bot setup, New bot, #1657): the bot, what of its making did not
 * land, and the move onto Claude Code, made only once the bot was made whole (null otherwise).
 */
export type ClaudeCodeMade = {
  botId: string;
  missing: MissingStep[];
  move: ClaudeCodeMove | null;
};

/** Undo's answer: put back as before (read back so), and which settings were changed since. */
export type ClaudeCodeUndo = { restored: boolean; kept: Array<"model" | "runtime"> };
