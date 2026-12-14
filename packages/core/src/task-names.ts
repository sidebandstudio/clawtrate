// A task's name (#750, #1673). Every task gets one, whatever the gateway's models do. The device
// that sends a task's first message with text runs one chain, and each step has its own bound:
// 1. The gateway's title call, `sessions.title.prepare` (scope `operator.write`). It is a one-off
//    call with the title instruction and the message. It has no tools and no session of its own,
//    and it leaves nothing behind. The gateway answers with the small model of the bot's own
//    provider, or with a utility model set on the gateway. It answers `null` when that small model
//    is the bot's model itself, when the provider has none, and when the call fails or gives no
//    text. The call is tried `TITLE_ATTEMPTS` times, then once naming another model of the bot's
//    own provider, so the small model is not the bot's model. Then, for a bot on OpenAI or
//    Anthropic, the other of the two when the person connected it (`namingCalls`): no route sends
//    a bot's words to a provider that rule doesn't allow.
// 2. On a bot that runs on Codex with a ChatGPT sign-in, the gateway's title call answers nothing:
//    Codex refuses the call's token limit on that sign-in. An admin connection sets
//    `agents.defaults.models["openai/gpt-6-luna"].agentRuntime.id = "openclaw"` once
//    (`repairNaming`), then the title call is asked again. The write is skipped when the person
//    set a naming model of their own.
// 3. Last, the floor: a name made from the first message's opening words with no model
//    (`plainTaskName`), when the row is drawn. It is stored nowhere, so a model's name, kept in
//    the task's `autoLabel`, is still wanted for it, after a restart too.
// Only a name a model wrote is kept, in `autoLabel`, so every device running Clawtrate shows it. A
// name the person or the bot gave (`label`) always comes first, and nothing automatic replaces it.
//
// "Regenerate name" (`regenerateTaskName`) runs steps 1 and 2 on the conversation so far, on a
// task Clawtrate made. Its rule
// for a name that already fits, its single try per route, its bounds on the source, and its one
// short reason on failure follow T3 Code's thread titles (`ThreadTitleRegenerationService.ts`,
// `threadTitleContext.ts`; MIT, Copyright (c) 2025 T3 Tools Inc.).

import { readBotView, readCatalog, usableDefaultsAccount, type CatalogModel } from "./accounts.ts";
import { namedInAutoLabel } from "./auto-label.ts";
import { asRecord, type RawRecord } from "./mapping.ts";
import { plainPreview } from "./plain-preview.ts";
import { contentText } from "./runs.ts";

/**
 * The small models' ids by provider (the one each OpenClaw plugin names `defaultUtilityModel`).
 * They are listed here only so that a model named in a call is never the small one itself: the
 * gateway answers that call with no title.
 */
export const NAMING_MODELS: readonly { provider: string; small: readonly string[] }[] = [
  { provider: "openai", small: ["gpt-6-luna", "gpt-5.6-luna"] },
  { provider: "anthropic", small: ["claude-haiku-5-5"] },
];

/** The gateway's own title call, tried this many times: once, then twice again. */
export const TITLE_ATTEMPTS = 3;
/** How long one title call may take before the next step. */
export const TITLE_CALL_MS = 20_000;
/** The wait before the second try, doubled before the third. */
export const TITLE_RETRY_MS = 500;
/** How long each read or write of the gateway's repair (step 2) may take. */
export const REPAIR_CALL_MS = 15_000;
/** The longest message the gateway takes for a title (`SessionsTitlePrepareParams.message`). */
export const MAX_NAMING_SOURCE_CHARS = 1000;
/** The longest name kept, as the gateway cuts a title (`DASHBOARD_SESSION_TITLE_MAX_CHARS`). */
export const MAX_TASK_NAME_CHARS = 60;
/** A name made with no model has at most this many words, and `PLAIN_NAME_CHARS` characters. */
export const PLAIN_NAME_WORDS = 6;
export const PLAIN_NAME_CHARS = 40;
/** The rows of a task's history a Regenerate reads. */
export const REGENERATE_ROWS = 60;

function providerOf(model: string | null): string | null {
  const slash = model?.indexOf("/") ?? -1;
  return slash > 0 ? model!.slice(0, slash).toLowerCase() : null;
}

/** Whether a bot's provider is one of those above, which may name each other's tasks. */
export function namesAcross(botModel: string | null): boolean {
  const own = providerOf(botModel);
  return NAMING_MODELS.some(({ provider }) => provider === own);
}

/**
 * The calls to try for a name, in order. Each call is a `model` to name, or null for none (the
 * gateway then uses the bot's own provider's small model).
 * - A bot on a provider above: for each provider above that the person has connected, a model of it
 *   (none for the bot's own); its person's words may go to the other one, on their own account.
 * - A bot on any other provider, or one whose provider isn't known (a model the person runs
 *   themselves, a provider they chose instead): its own provider's alone. Clawtrate names no OpenAI
 *   or Anthropic model for that task; a utility model set on the gateway is used instead of any
 *   model the app names, whatever the bot's provider.
 */
export function namingCalls(
  botModel: string | null,
  catalogue: readonly CatalogModel[],
): (string | null)[] {
  if (!namesAcross(botModel)) return [null];
  const own = providerOf(botModel);
  const calls: (string | null)[] = [];
  for (const { provider, small } of NAMING_MODELS) {
    if (provider === own) {
      if (!calls.includes(null)) calls.push(null);
      continue;
    }
    const model = catalogue.find(
      (each) => each.provider === provider && each.available && !small.includes(each.id),
    );
    if (model) calls.push(`${model.provider}/${model.id}`);
  }
  return calls;
}

/**
 * The title call after the bot's own: a model of the bot's own provider other than its small one,
 * so that the gateway answers with the small one, though the bot runs on it. None for a provider
 * not listed above, or for a bot whose provider isn't known.
 */
export function sameProviderModel(
  botModel: string | null,
  catalogue: readonly CatalogModel[],
): string | null {
  const own = providerOf(botModel);
  const small = smallOf(botModel);
  const other = small
    ? catalogue.find(
        (each) =>
          each.provider === own &&
          each.available &&
          !small.includes(each.id) &&
          `${each.provider}/${each.id}` !== botModel,
      )
    : undefined;
  return other ? `${other.provider}/${other.id}` : null;
}

const smallOf = (botModel: string | null) =>
  NAMING_MODELS.find(({ provider }) => provider === providerOf(botModel))?.small;

/** The rows of a task's history read fresh before an empty task is named (`onlyOwnRows`). */
export const FIRST_CHECK_ROWS = 40;

/**
 * Whether a task's history, read from the gateway just before its name is made, holds no person's
 * row but this client's own sends there (`own`: the ids of its messages with no text, then the one
 * with text the name is made from; each row is stored as `<id>:user`) up to that last one. Rows
 * after it came later, another device's too, and don't make it any less the first. The history this
 * client holds can be behind the task's row, so another device's first message is looked for here
 * too. A page cut short (`hasMore`) or not read can't tell, and says no.
 */
export function onlyOwnRows(history: unknown, own: readonly string[]): boolean {
  const page = asRecord(history);
  if (!page || page.hasMore === true || !Array.isArray(page.messages)) return false;
  for (const entry of page.messages) {
    const row = asRecord(entry);
    if (row?.role !== "user") continue;
    const stored = asRecord(row.__openclaw)?.idempotencyKey ?? row.idempotencyKey;
    const id = own.find((each) => stored === each || stored === `${each}:user`);
    if (id === undefined) return false;
    if (id === own[own.length - 1]) return true;
  }
  return true;
}

/** Whether a task has a name already: one the person or the bot gave, or one made before. */
export function hasName(row: RawRecord | null): boolean {
  return (
    (typeof row?.label === "string" && row.label.trim() !== "") ||
    (typeof row?.autoLabel === "string" && row.autoLabel.trim() !== "")
  );
}

/** The message a name is made from: the person's own words, cut to what the gateway takes. */
export function namingSource(text: string): string {
  return cutChars(text.trim(), MAX_NAMING_SOURCE_CHARS);
}

function cutChars(text: string, max: number): string {
  let out = "";
  for (const char of text) {
    if (out.length + char.length > max) break;
    out += char;
  }
  return out;
}

/** Words that end a name badly: a name made with no model never ends on one. */
const TRAILING =
  /^(?:a|an|the|and|or|but|so|if|to|of|for|with|in|on|at|by|from|into|about|my|our|your|their|is|are|be)$/iu;

/**
 * A word that looks like a secret or an address: a key's known prefix, a long run of letters and
 * digits with no vowel pattern, a long hex string, or an address of any kind.
 */
function secretLooking(word: string): boolean {
  const bare = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  if (/^(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abpr]|AKIA|AIza|eyJ)[-_A-Za-z0-9]*$/u.test(bare))
    return bare.length >= 8;
  if (/[:/\\@=]/u.test(word)) return true;
  if (/^[0-9a-f]{16,}$/iu.test(bare)) return true;
  return bare.length >= 20 && /\d/u.test(bare) && /[A-Za-z]/u.test(bare);
}

/**
 * The floor (step 3), for display only, never written: a task's name made from its first message
 * with no model, the opening words of its first line with words in it, up to its first sentence's
 * end, at most `PLAIN_NAME_WORDS` words and `PLAIN_NAME_CHARS` characters. It never ends in half a
 * word or on a joining word. Markup, addresses and secret-looking strings are left out, and so are
 * code blocks, unless the message is nothing else: then the block's first line of words names it.
 * The first letter is a capital. Null only when no usable word is left. The phone and the desktop
 * make the same name from the same words.
 */
export function plainTaskName(text: string): string | null {
  // The fences' content is read before the fences go: an unclosed one ends at the message's end.
  const outside = text.replace(/```[\s\S]*?(?:```|$)/gu, "\n");
  const inside = text.replace(/^[ \t]*```.*$/gmu, "\n");
  return firstWords(outside) ?? firstWords(inside);
}

function firstWords(text: string): string | null {
  for (const raw of text.split(/\r?\n/u)) {
    const line = plainPreview(raw.replace(/!\[[^\]]*\]\([^)]*\)/gu, " "));
    if (!line) continue;
    const sentence = line.split(/(?<=[.!?。！？])\s/u)[0]!;
    const words: string[] = [];
    let length = 0;
    for (const word of sentence.split(" ")) {
      if (!word || secretLooking(word)) continue;
      const next = length + (words.length > 0 ? 1 : 0) + [...word].length;
      if (words.length >= PLAIN_NAME_WORDS || next > PLAIN_NAME_CHARS) break;
      words.push(word);
      length = next;
    }
    while (words.length > 0) {
      const last = words[words.length - 1]!.replace(/[\s,;:.…—–-]+$/u, "");
      if (last && !TRAILING.test(last)) {
        words[words.length - 1] = last;
        break;
      }
      words.pop();
    }
    if (words.length === 0) continue;
    const name = words.join(" ");
    return name.charAt(0).toLocaleUpperCase() + name.slice(1);
  }
  return null;
}

/**
 * What a Regenerate gives a title call, from a task's history page: the first message the person
 * sent, then the latest ones, then the bot's latest replies, each marked by who wrote it, within
 * what the gateway takes. This follows T3 Code's `formatThreadTitleContext`.
 */
export function conversationSource(history: unknown): string {
  const listed = asRecord(history)?.messages;
  const messages: unknown[] = Array.isArray(listed) ? listed : [];
  const sections: { role: "user" | "assistant"; text: string; index: number }[] = [];
  for (const [index, entry] of messages.entries()) {
    const row = asRecord(entry);
    if (row?.role !== "user" && row?.role !== "assistant") continue;
    const text = plainPreview(contentText(row.content));
    if (text) sections.push({ role: row.role, text, index });
  }
  const chosen = new Map<number, string>();
  let left = MAX_NAMING_SOURCE_CHARS;
  const add = (section: (typeof sections)[number], budget: number) => {
    if (chosen.has(section.index)) return;
    const prefix = section.role === "user" ? "USER: " : "ASSISTANT: ";
    const room = Math.min(budget, left) - prefix.length - 2;
    if (room < 16) return;
    const text = prefix + cutChars(section.text, room);
    chosen.set(section.index, text);
    left -= text.length + 2;
  };
  const first = sections.find((each) => each.role === "user");
  if (first) add(first, 400);
  for (const role of ["user", "assistant"] as const)
    for (const section of sections.toReversed()) if (section.role === role) add(section, 300);
  return sections
    .filter((each) => chosen.has(each.index))
    .map((each) => chosen.get(each.index))
    .join("\n\n");
}

/** The first message the person sent in a task's history page, as plain text, or null. */
export function historyFirstText(history: unknown): string | null {
  const messages = asRecord(history)?.messages;
  for (const entry of Array.isArray(messages) ? messages : []) {
    const row = asRecord(entry);
    if (row?.role !== "user") continue;
    const text = plainPreview(contentText(row.content));
    if (text) return text;
  }
  return null;
}

export type NamingContext = {
  request: (method: string, params: unknown) => Promise<unknown>;
  /** The task's row as the client has it now, or null. */
  row: () => RawRecord | null;
  /** The bot's model as the client has it now: it can change while the name is made. */
  botModel: () => string | null;
  /**
   * Step 2, when the connection may make it (`repairNaming`): true when the gateway was changed
   * just now, so the title call is worth asking again. Absent below admin.
   */
  repair?: (botId: string) => Promise<boolean>;
  /** False when the gateway's hello doesn't list `sessions.title.prepare`: no retries then. */
  titleListed?: boolean;
  /** Waits between tries; a timer by default. */
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Whether the provider of `writer` (a model named, or the bot's own when sent) may write the name
 * of a task whose bot is on `now`: its own provider, or the two that name each other's tasks. A
 * bot that moved while a call was out keeps no title from a provider that may no longer.
 */
const mayWrite = (writer: string | null, now: string | null) =>
  providerOf(writer) === providerOf(now) || (namesAcross(writer) && namesAcross(now));

/** One call that answers in `ms` or fails, so no step waits longer than its bound. */
async function bounded<T>(call: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("The gateway took too long.")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const waitFor = (ctx: NamingContext, ms: number) =>
  ctx.sleep ? ctx.sleep(ms) : new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One title call, its title as the gateway cut it, or null. Nothing it meets is thrown. */
async function titleCall(
  ctx: NamingContext,
  botId: string,
  message: string,
  model: string | null,
): Promise<string | null> {
  try {
    const answer = asRecord(
      await bounded(
        ctx.request("sessions.title.prepare", {
          agentId: botId,
          message,
          ...(model ? { model } : {}),
        }),
        TITLE_CALL_MS,
      ),
    );
    const title = typeof answer?.title === "string" ? answer.title.trim() : "";
    return title ? [...title].slice(0, MAX_TASK_NAME_CHARS).join("") : null;
  } catch {
    return null;
  }
}

/**
 * Steps 1 and 2: the title the bot's own provider writes for `message`, or null. `attempts` is how
 * many times the gateway's own call is tried. `stop` ends the chain early when the task got a name
 * meanwhile.
 */
async function modelTitle(
  ctx: NamingContext,
  botId: string,
  message: string,
  attempts: number,
  stop: () => boolean,
): Promise<string | null> {
  const tries = ctx.titleListed === false ? 1 : attempts;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    if (stop()) return null;
    if (attempt > 0) await waitFor(ctx, TITLE_RETRY_MS * 2 ** (attempt - 1));
    const sentFor = ctx.botModel();
    const title = await titleCall(ctx, botId, message, null);
    if (title && mayWrite(sentFor, ctx.botModel())) return title;
  }
  let catalogue: CatalogModel[] = [];
  try {
    // Only a bot whose provider is listed above needs the person's models.
    if (smallOf(ctx.botModel()))
      catalogue = readCatalog(
        await bounded(ctx.request("models.list", { agentId: botId }), TITLE_CALL_MS),
      );
  } catch {
    // Without the list, no other model is named.
  }
  const sentFor = ctx.botModel();
  const calls = [
    sameProviderModel(sentFor, catalogue),
    ...namingCalls(sentFor, catalogue).filter((each) => each !== null),
  ];
  for (const named of calls) {
    if (!named || stop()) continue;
    // The bot moved meanwhile: a model is named only while `namingCalls` still allows its provider.
    if (!mayWrite(named, ctx.botModel())) continue;
    const title = await titleCall(ctx, botId, message, named);
    if (title && mayWrite(named, ctx.botModel())) return title;
  }
  if (stop() || !ctx.repair) return null;
  let repaired = false;
  try {
    repaired = await ctx.repair(botId);
  } catch {
    // Not written: the next step.
  }
  return repaired && !stop() ? titleCall(ctx, botId, message, null) : null;
}

/**
 * Whether the gateway's row for the task, read fresh (`sessions.describe`), still wants a model's
 * name in `session`: no `label`, no `autoLabel`, the same session. A read that fails says no.
 */
async function stillUnnamed(ctx: NamingContext, key: string, session: string): Promise<boolean> {
  try {
    const row = asRecord(
      asRecord(await bounded(ctx.request("sessions.describe", { key }), TITLE_CALL_MS))?.session,
    );
    return row !== null && !hasName(row) && row.sessionId === session;
  } catch {
    return false;
  }
}

/**
 * Make a model's name for a task Clawtrate made and keep it in its `autoLabel` (steps 1 and 2).
 * Answers the name kept, or null: when the task has a name already (checked before each step,
 * and on the gateway's row read again just before it is kept), when the message isn't known to
 * be the task's first, when the task's session changed, or when no model wrote one. Nothing is
 * written then: the row shows the floor. Nothing it meets is shown to anyone.
 */
export async function nameTask(
  ctx: NamingContext,
  task: {
    key: string;
    /** The session the task was created as, from the creation's answer or its listed row. */
    sessionId: string | null;
    botId: string;
    text: string;
    /** This client's sends in the task, checked against its history first (`onlyOwnRows`). */
    ownSends?: readonly string[];
  },
): Promise<string | null> {
  const message = namingSource(task.text);
  // Elsewhere `autoLabel` is the gateway's own field, a device's name: never written there.
  if (!message || !namedInAutoLabel(task.key) || hasName(ctx.row())) return null;
  // Bound to the session the task was created as: a reset or a delete and recreate since gives
  // the key another session, which this name is not for. The gateway refuses the patch for a
  // task deleted meanwhile, which a patch by key alone would make again.
  const sessionId = task.sessionId;
  if (!sessionId) return null;
  if (task.ownSends) {
    try {
      const history = await ctx.request("chat.history", {
        sessionKey: task.key,
        limit: FIRST_CHECK_ROWS,
      });
      if (!onlyOwnRows(history, task.ownSends)) return null;
    } catch {
      // Not known to be the first: no name.
      return null;
    }
  }
  const moved = () => {
    const row = ctx.row();
    return typeof row?.sessionId === "string" && row.sessionId !== sessionId;
  };
  const stop = () => hasName(ctx.row()) || moved();
  const title = await modelTitle(ctx, task.botId, message, TITLE_ATTEMPTS, stop);
  // Another device may have kept a name meanwhile: its row is read once more first.
  if (!title || stop() || !(await stillUnnamed(ctx, task.key, sessionId))) return null;
  try {
    await ctx.request("sessions.patch", {
      key: task.key,
      autoLabel: title,
      expectedSessionId: sessionId,
    });
    return title;
  } catch {
    return null;
  }
}

/** What a Regenerate did; the reason of a failure is one short sentence a person reads once. */
export type TaskNameOutcome =
  | { status: "renamed"; name: string }
  | { status: "unchanged"; name: string }
  | { status: "failed"; reason: string };

/** The reasons a Regenerate fails, as a person reads them. */
export const REGENERATE_FAILED = {
  empty: "This task has no messages to name it from yet.",
  noModel: "The bot's model didn't write a name.",
  history: "The task's conversation couldn't be read.",
  reset: "The task was reset while its name was made.",
  renamed: "The task was renamed while its name was made.",
  notSaved: "The name couldn't be saved.",
} as const;

/** A row's typed name, or null for none. */
const labelOf = (row: RawRecord | null) =>
  typeof row?.label === "string" && row.label.trim() !== "" ? row.label : null;

/** The same name, but for case and the space around it. */
const sameName = (a: string, b: string | null) =>
  b !== null && a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/**
 * "Regenerate name" on a task Clawtrate made (`dashboard:` keys; the client holds its row and
 * session): a model's name from its conversation so far (steps 1 and 2, one try each), kept in
 * its `autoLabel`. The press replaces any name, a typed one too, as the person's own choice.
 * `current` is the task's title as shown, for "already fits". Every write carries the session.
 * `sessionId` is the session the press was made on: a row held on another one is a task reset
 * since, and nothing is read or written. A name typed while the model works wins: nothing is
 * written then. A refused write says one fixed line, never the gateway's own words.
 */
export async function regenerateTaskName(
  ctx: NamingContext,
  task: { key: string; botId: string; sessionId: string; current: string | null },
): Promise<TaskNameOutcome> {
  const moved = () => {
    const now = ctx.row()?.sessionId;
    return typeof now === "string" && now !== task.sessionId;
  };
  if (moved()) return { status: "failed", reason: REGENERATE_FAILED.reset };
  const typedAtPress = labelOf(ctx.row());
  let history: unknown;
  try {
    history = await bounded(
      ctx.request("chat.history", { sessionKey: task.key, limit: REGENERATE_ROWS }),
      TITLE_CALL_MS,
    );
  } catch {
    return { status: "failed", reason: REGENERATE_FAILED.history };
  }
  const source = conversationSource(history);
  if (!source) return { status: "failed", reason: REGENERATE_FAILED.empty };
  const title = await modelTitle(ctx, task.botId, source, 1, moved);
  if (moved()) return { status: "failed", reason: REGENERATE_FAILED.reset };
  if (!title) return { status: "failed", reason: REGENERATE_FAILED.noModel };
  if (sameName(title, task.current)) return { status: "unchanged", name: task.current! };
  const typed = labelOf(ctx.row());
  if (typed !== typedAtPress) return { status: "failed", reason: REGENERATE_FAILED.renamed };
  try {
    await ctx.request("sessions.patch", {
      key: task.key,
      autoLabel: title,
      ...(typed !== null ? { label: null } : {}),
      expectedSessionId: task.sessionId,
    });
  } catch {
    return { status: "failed", reason: REGENERATE_FAILED.notSaved };
  }
  return { status: "renamed", name: title };
}

// Step 2: the gateway's repair --------------------------------------------------------

/** The small model the repair sets a runtime for, and the runtime it sets. */
export const REPAIR_MODEL = "openai/gpt-6-luna";
export const REPAIR_RUNTIME = "openclaw";

/** The one change step 2 writes, as `config.patch` takes it. */
export const REPAIR_PATCH = {
  agents: { defaults: { models: { [REPAIR_MODEL]: { agentRuntime: { id: REPAIR_RUNTIME } } } } },
};

/** A bot's entry in `agents.entries`, matched as the gateway matches ids (any case). */
function entryFor(config: RawRecord | null, botId: string): RawRecord | null {
  const entries = asRecord(asRecord(config?.agents)?.entries) ?? {};
  const key = Object.keys(entries).find((each) => each.toLowerCase() === botId.toLowerCase());
  return key === undefined ? null : asRecord(entries[key]);
}

/** The small model's id within its provider, as `models.providers.openai.models` lists it. */
const REPAIR_MODEL_ID = REPAIR_MODEL.slice(REPAIR_MODEL.indexOf("/") + 1);

/** The settings path the repair writes, whose `reloadKind` must not restart the gateway. */
export const REPAIR_PATH = "agents.defaults.models";

/**
 * Whether the gateway shows the case step 2 repairs, from its answers for one bot:
 * - `agents.list`: the bot runs on Codex (`agentRuntime.id`) with an OpenAI model;
 * - `models.authStatus`: its OpenAI sign-in is an account (OAuth or token), not a key, and it is
 *   active: its status usable and, when the provider has an order, first in it. A saved profile
 *   that isn't in use is no evidence.
 * - `config.get`, the one read: no naming model of the person's own, which means no `utilityModel`
 *   for the bot or by default (an empty one turns naming off, and is theirs too), and nothing for
 *   the small model anywhere the gateway reads it from: by default, for the bot, or in
 *   `models.providers.openai.models` (ours would shadow theirs). An entry there is also this
 *   repair's own record once written. And the gateway applies settings without a restart
 *   (`gateway.reload.mode` not "off"); a read without settings can't tell, and says no.
 */
export function needsRepair(bots: unknown, auth: unknown, config: unknown, botId: string): boolean {
  const agents = asRecord(bots)?.agents;
  const bot = (Array.isArray(agents) ? agents : [])
    .map(asRecord)
    .find((each) => typeof each?.id === "string" && each.id.toLowerCase() === botId.toLowerCase());
  const primary = asRecord(bot?.model)?.primary ?? bot?.model;
  const provider = providerOf(typeof primary === "string" ? primary : null);
  if (asRecord(bot?.agentRuntime)?.id !== "codex") return false;
  if (provider !== "openai" && provider !== "openai-codex") return false;
  let view;
  try {
    view = readBotView(auth, "openai");
  } catch {
    return false;
  }
  if (view.unavailable !== null || view.keyed.includes("openai")) return false;
  const active = view.profiles.some((each) => {
    if (each.provider !== "openai" && each.provider !== "openai-codex") return false;
    if (each.type !== "oauth" && each.type !== "token") return false;
    if (!usableDefaultsAccount(each.status)) return false;
    const order = view.orders[each.provider]?.ids ?? [];
    return order.length === 0 || order[0] === each.id;
  });
  if (!active) return false;
  const settings = asRecord(asRecord(config)?.config);
  if (!settings) return false;
  if (asRecord(asRecord(settings.gateway)?.reload)?.mode === "off") return false;
  const defaults = asRecord(asRecord(settings.agents)?.defaults);
  const entry = entryFor(settings, botId);
  const listed = asRecord(asRecord(asRecord(settings.models)?.providers)?.openai)?.models;
  const theirs = (Array.isArray(listed) ? listed : []).some(
    (each) => asRecord(each)?.id === REPAIR_MODEL_ID,
  );
  return (
    defaults?.utilityModel === undefined &&
    entry?.utilityModel === undefined &&
    asRecord(defaults?.models)?.[REPAIR_MODEL] === undefined &&
    asRecord(entry?.models)?.[REPAIR_MODEL] === undefined &&
    !theirs
  );
}

/**
 * Step 2 for one bot, on an admin connection: when the gateway shows the case (`needsRepair`) and
 * says the path takes effect without a restart (`config.schema.lookup`'s `reloadKind` "hot" or
 * "none"; one it can't say is a restart), one `config.patch` of `REPAIR_PATCH` with the hash it
 * was read with, then a fresh read that shows it. True only when the write was made and read back.
 * A changed hash means another write came first: nothing is sent again. The bot's account status
 * is read through `readStatus` (`AccountsEngine.readStatus`), which numbers it as it goes out.
 */
export async function repairNaming(
  request: (method: string, params: unknown) => Promise<unknown>,
  readStatus: (botId: string, send: () => Promise<unknown>) => Promise<unknown>,
  botId: string,
): Promise<boolean> {
  const call = (method: string, params: unknown) =>
    bounded(request(method, params), REPAIR_CALL_MS);
  const bots = await call("agents.list", {});
  const auth = await bounded(
    readStatus(botId, () => request("models.authStatus", { agentId: botId })),
    REPAIR_CALL_MS,
  );
  const read = await call("config.get", {});
  if (!needsRepair(bots, auth, read, botId)) return false;
  const hash = asRecord(read)?.hash;
  if (typeof hash !== "string" || hash === "") return false;
  const kind = asRecord(await call("config.schema.lookup", { path: REPAIR_PATH }))?.reloadKind;
  if (kind !== "hot" && kind !== "none") return false;
  await call("config.patch", { raw: JSON.stringify(REPAIR_PATCH), baseHash: hash });
  const after = asRecord(asRecord(await call("config.get", {}))?.config);
  const set = asRecord(asRecord(asRecord(after?.agents)?.defaults)?.models)?.[REPAIR_MODEL];
  return asRecord(asRecord(set)?.agentRuntime)?.id === REPAIR_RUNTIME;
}
