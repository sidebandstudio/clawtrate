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
// 3. Last, a name made here from the first message's opening words, with no model
//    (`plainTaskName`). A model's name replaces it once one comes.
// The name is kept in the task's `autoLabel`, so every device running Clawtrate shows it. A name
// the person or the bot gave (`label`) always comes first, and nothing automatic replaces it.
//
// "Regenerate name" (`regenerateTaskName`) runs steps 1 and 2 on the conversation so far. Its rule
// for a name that already fits, its single try per route, its bounds on the source, and its one
// short reason on failure follow T3 Code's thread titles (`ThreadTitleRegenerationService.ts`,
// `threadTitleContext.ts`; MIT, Copyright (c) 2025 T3 Tools Inc.).

import { readBotView, readCatalog, type CatalogModel } from "./accounts.ts";
import { asRecord, namedInAutoLabel, plainPreview, type RawRecord } from "./mapping.ts";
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
 * A task's name made from its first message with no model (step 3): the opening words of its
 * first line with words in it, up to its first sentence's end, at most `PLAIN_NAME_WORDS` words
 * and `PLAIN_NAME_CHARS` characters. It never ends in half a word or on a joining word. Markup,
 * code blocks, addresses and secret-looking strings are left out, and the first letter is a
 * capital. Null when nothing is left. The phone and the desktop make the same name from the same
 * words.
 */
export function plainTaskName(text: string): string | null {
  const withoutCode = text.replace(/```[\s\S]*?(?:```|$)/gu, "\n");
  for (const raw of withoutCode.split(/\r?\n/u)) {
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
  for (let attempt = 0; attempt < attempts; attempt += 1) {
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

/** A name kept by `nameTask`, and whether a model wrote it or it was made here with none. */
export type KeptName = { name: string; plain: boolean };

/**
 * Make a task's name and keep it on the gateway (the chain above). Answers the name kept, or null:
 * when the task has a name already (checked before each step and before the name is kept), when
 * the message isn't known to be the task's first, or when the task's session changed. Nothing it
 * meets is shown to anyone.
 */
export async function nameTask(
  ctx: NamingContext,
  task: {
    key: string;
    /** The session the task was created as, from the creation's answer. */
    sessionId: string | null;
    botId: string;
    text: string;
    /** This client's sends in the task, checked against its history first (`onlyOwnRows`). */
    ownSends?: readonly string[];
    /** False goes straight to the name made with no model (step 3). */
    withModels?: boolean;
  },
): Promise<KeptName | null> {
  const message = namingSource(task.text);
  // Elsewhere `autoLabel` is the gateway's own field, a device's name: never written there.
  if (!message || !namedInAutoLabel(task.key) || hasName(ctx.row())) return null;
  // Bound to the session the task was created as: a reset or a delete and recreate since gives
  // the key another session, which this name is not for, and the row read now could already be
  // that one. The gateway refuses the patch for a task deleted meanwhile, which a patch by key
  // alone would make again.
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
  const title =
    task.withModels === false
      ? null
      : await modelTitle(
          ctx,
          task.botId,
          message,
          TITLE_ATTEMPTS,
          () => hasName(ctx.row()) || moved(),
        );
  const name = title ?? plainTaskName(task.text);
  if (!name || hasName(ctx.row()) || moved()) return null;
  try {
    await ctx.request("sessions.patch", {
      key: task.key,
      autoLabel: name,
      expectedSessionId: sessionId,
    });
    return { name, plain: title === null };
  } catch {
    return null;
  }
}

/**
 * Replace a name made with no model (`plain`) by a model's, once a model writes one: the same
 * steps on the same first message, one try each. Answers the model's name kept, or null. The
 * name is kept only while the task still has that plain name and no label.
 */
export async function replacePlainName(
  ctx: NamingContext,
  task: { key: string; sessionId: string; botId: string; text: string; plain: string },
): Promise<string | null> {
  const still = () => {
    const row = ctx.row();
    return (
      row !== null &&
      namedInAutoLabel(task.key) &&
      !(typeof row.label === "string" && row.label.trim() !== "") &&
      row.autoLabel === task.plain &&
      (typeof row.sessionId !== "string" || row.sessionId === task.sessionId)
    );
  };
  const message = namingSource(task.text);
  if (!message || !still()) return null;
  const title = await modelTitle(ctx, task.botId, message, 1, () => !still());
  if (!title || !still()) return null;
  if (title === task.plain) return title;
  try {
    await ctx.request("sessions.patch", {
      key: task.key,
      autoLabel: title,
      expectedSessionId: task.sessionId,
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
} as const;

/** The same name, but for case and the space around it. */
const sameName = (a: string, b: string | null) =>
  b !== null && a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/**
 * "Regenerate name": a model's name for the task from its conversation so far (steps 1 and 2, one
 * try each). The press replaces any name, a typed one too. On a task Clawtrate made it writes the
 * task's `autoLabel`. On any other task it writes `label`, as Rename does: the press is the
 * person's own choice of a name. When no model writes one and a task Clawtrate made has no name,
 * that task still gets the name made with no model, and the answer says why the model's didn't
 * come. `current` is the task's title as shown, for "already fits".
 */
export async function regenerateTaskName(
  ctx: NamingContext,
  task: { key: string; botId: string; current: string | null },
): Promise<TaskNameOutcome> {
  const sessionId =
    typeof ctx.row()?.sessionId === "string" ? (ctx.row()!.sessionId as string) : null;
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
  const moved = () => {
    const now = ctx.row()?.sessionId;
    return sessionId !== null && typeof now === "string" && now !== sessionId;
  };
  const title = await modelTitle(ctx, task.botId, source, 1, moved);
  if (moved()) return { status: "failed", reason: REGENERATE_FAILED.reset };
  const patch = (fields: Record<string, unknown>) =>
    ctx.request("sessions.patch", {
      key: task.key,
      ...fields,
      ...(sessionId ? { expectedSessionId: sessionId } : {}),
    });
  const ours = namedInAutoLabel(task.key);
  if (!title) {
    const plain =
      !ours || hasName(ctx.row()) ? null : plainTaskName(historyFirstText(history) ?? "");
    if (plain) await patch({ autoLabel: plain }).catch(() => null);
    return { status: "failed", reason: REGENERATE_FAILED.noModel };
  }
  if (sameName(title, task.current)) return { status: "unchanged", name: task.current! };
  const row = ctx.row();
  const typed = typeof row?.label === "string" && row.label.trim() !== "";
  try {
    await patch(ours ? { autoLabel: title, ...(typed ? { label: null } : {}) } : { label: title });
  } catch (error) {
    const said = error instanceof Error ? error.message.split("\n").at(-1)!.trim() : "";
    return { status: "failed", reason: said ? cutChars(said, 200) : REGENERATE_FAILED.noModel };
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

/** The runtime a config sets for the small model in a `models` map, if any. */
function repairRuntimeIn(models: unknown): unknown {
  return asRecord(asRecord(asRecord(models)?.[REPAIR_MODEL])?.agentRuntime)?.id;
}

/**
 * Whether the gateway shows the case step 2 repairs, from its answers for one bot:
 * - `agents.list`: the bot runs on Codex (`agentRuntime.id`) with an OpenAI model;
 * - `models.authStatus`: its OpenAI sign-in is an account (OAuth or token), not a key;
 * - `config.get`: no naming model of the person's own. That means no `utilityModel` for the bot
 *   or by default (an empty one turns naming off, and is theirs too), and no runtime set for the
 *   small model, by default or for the bot. A runtime set there is also this repair's own receipt
 *   on the gateway: once written, it is never written again, whoever wrote it.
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
  const signedIn = view.profiles.some(
    (each) =>
      (each.provider === "openai" || each.provider === "openai-codex") &&
      (each.type === "oauth" || each.type === "token"),
  );
  if (!signedIn) return false;
  const settings = asRecord(asRecord(config)?.config);
  const defaults = asRecord(asRecord(settings?.agents)?.defaults);
  const entry = entryFor(settings, botId);
  return (
    defaults?.utilityModel === undefined &&
    entry?.utilityModel === undefined &&
    repairRuntimeIn(defaults?.models) === undefined &&
    repairRuntimeIn(entry?.models) === undefined
  );
}

/**
 * Step 2 for one bot, on an admin connection: when the gateway shows the case (`needsRepair`),
 * one `config.patch` of `REPAIR_PATCH` with the hash it was read with, then a fresh read that
 * shows it. True only when the write was made and read back. A changed hash means another write
 * came first: nothing is sent again. The bot's account status is read through `readStatus`
 * (`AccountsEngine.readStatus`), which numbers it as it goes out.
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
  await call("config.patch", { raw: JSON.stringify(REPAIR_PATCH), baseHash: hash });
  const after = asRecord(asRecord(await call("config.get", {}))?.config);
  return repairRuntimeIn(asRecord(asRecord(after?.agents)?.defaults)?.models) === REPAIR_RUNTIME;
}
