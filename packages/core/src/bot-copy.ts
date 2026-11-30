// Duplicating a bot (docs/parity.md F-048; docs/design/bots.md section 24). The
// gateway has no way to copy a bot: the copy is made with `agents.create`
// (`operator.admin`), which makes its id from its name and refuses a taken
// one, then each ticked setting is written on its own and read back:
// IDENTITY.md as New bot writes it, one `config.patch` for the label, the
// model with its empty fallback list, the effort, the tool permissions and the
// skills, and one `agents.files.set` per instruction file. None of it is
// atomic, so each write has a row, and each row says what a read afterwards
// found. Nothing is sent twice: an answer that didn't come is followed by
// reading, and only the person's Try again writes a row again, and only a row
// whose value is still the one the new bot started with.
//
// Every read and write goes through one connection to one gateway, named by its
// identity (the client binds the context, as for a delete). Nothing here is kept:
// each call answers the dialog that asked, and what Check again and Try again
// need travels with the dialog's plan, the instruction texts as their hashes.

import {
  GatewayProtocolRequestError,
  GatewayProtocolRequestTimeoutError,
} from "@openclaw/gateway-client/browser";
import { AdminNeededError, identityFile, isCertainRefusal } from "./accounts-engine.ts";
import { formatModelRef, parseModelRef, readModelConfig, type ModelRef } from "./accounts.ts";
import { INSTRUCTION_FILES, type InstructionFile } from "./bot-profile.ts";
import { sha256Hex, utf8Bytes } from "./bytes.ts";
import { MAX_REASON_CHARS } from "./machines.ts";
import { asRecord, safeAvatarUrl, type RawRecord } from "./mapping.ts";
import { MAX_PICTURE_CHARS as MAX_AVATAR_CHARS } from "./avatar.ts";
import { MAX_SHOWN_NAME_CHARS as MAX_NAME_CHARS } from "./bot-delete.ts";
import {
  MAX_BOT_FILE_INSTRUCTION_BYTES,
  MAX_BOT_FILE_TEXT_CHARS,
  pictureProblem,
  readBotFile,
} from "./bot-file.ts";
import { sameStamp, type GatewayStamp } from "./types.ts";

/** A bot's tool permissions or skills, as JSON, that a copy carries; past it, not offered. */
export const MAX_COPY_SETTING_CHARS = 16_384;
/** Routines named in the dialog's "Not copied" list; past it, counted. */
export const MAX_COPY_ROUTINE_NAMES = 8;
/** A value shown in a row, cut for display: what is compared is the whole value. */
export const MAX_COPY_SHOWN_CHARS = 512;
/** The gateway's bound on a bootstrap file, in UTF-8 bytes (2026.10.6 and 2026.11.12). */
export const MAX_INSTRUCTION_BYTES = 2_097_152;
/** Reads of the config while the gateway applies a patch: at most this many, 200 ms apart. */
const APPLY_READS = 100;
const APPLY_MS = 20_000;

/** What the person can tick in Duplicate's checklist. */
export const COPY_ITEMS = ["picture", "model", "instructions", "tools"] as const;
export type CopyItem = (typeof COPY_ITEMS)[number];

/** One write and its read-back, in the order the dialog lists them. */
export const COPY_ROWS = [
  "made",
  "identity",
  "picture",
  "label",
  "model",
  "fallbacks",
  "effort",
  "tools",
  "skills",
  "AGENTS.md",
  "SOUL.md",
] as const;
export type CopyRowKey = (typeof COPY_ROWS)[number];

/**
 * What the read after a write found. `written`: the value sent. `starting`: the new bot's own
 * starting value, as read before the write. `changed`: another value, or a file write refused as
 * changed. `unchecked`: no read answered. `no-source`: the source has no such file, so the new
 * bot keeps its own.
 */
export type CopyRowStatus = "written" | "starting" | "changed" | "unchecked" | "no-source";

export type CopyRow = {
  key: CopyRowKey;
  status: CopyRowStatus;
  /** What was chosen, as the person reads it. */
  requested: string;
  /** The new bot's starting value, as the person reads it; null when it wasn't read. */
  start: string | null;
  /** What the last read found, when it is neither of those. */
  observed: string | null;
  /** The whole value compared, as JSON or a SHA-256: what was asked for. */
  want: string;
  /** The starting value compared, the same way; null when it wasn't read. */
  from: string | null;
};

/** What Check again and Try again work from: the copy, where it was made, and its rows. */
export type CopyPlan = {
  stamp: GatewayStamp;
  sourceId: string;
  botId: string;
  name: string;
  /** `file`: an import, whose source isn't kept, so its picture and files aren't written again. */
  origin?: "file";
  rows: CopyRow[];
};

/** An instruction file of the source: there with its line count, absent, or too large. */
export type CopySourceFile =
  { state: "present"; lines: number } | { state: "missing" } | { state: "too-large" };

/** What Duplicate shows of the bot it copies, read when the dialog opens. */
export type BotCopySource = {
  stamp: GatewayStamp;
  botId: string;
  /** The name for display, cut at `MAX_NAME_CHARS`. */
  name: string;
  listed: boolean;
  /** The gateway has a picture for it that a copy can carry. */
  picture: boolean;
  label: string | null;
  /** Its own model as configured, `<provider>/<model>@<account>` or without the account. */
  model: string | null;
  effort: string | null;
  /** What a bot without its own model or effort runs on. */
  defaultModel: string | null;
  defaultEffort: string | null;
  tools: boolean;
  skills: boolean;
  /** Its tool permissions or skills are past `MAX_COPY_SETTING_CHARS`, so they aren't offered. */
  toolsTooLarge: boolean;
  files: Record<InstructionFile, CopySourceFile>;
  /** Its routines by name; null when they couldn't be read. */
  routines: string[] | null;
  routinesOmitted: number;
  /** A channel route sends messages to it; null when the config doesn't say. */
  route: boolean;
};

export type DuplicateRequest = {
  botId: string;
  stamp: GatewayStamp;
  name: string;
  copy: CopyItem[];
  /**
   * The account the copy's model is written with, in place of the source's: the source's is kept
   * by it alone. null: no account, the gateway chooses. Absent: the source's own.
   */
  account?: string | null;
};

export type BotCopyOutcome =
  /** Nothing was sent: access, another gateway, or a read before the create that failed. */
  | { kind: "not-sent"; message: string }
  /** The gateway refused the create, in its own words: nothing was made. */
  | { kind: "refused"; message: string }
  /**
   * The create left and no answer came. `listed`: the gateway lists a bot of that name that
   * wasn't there before (`botId`); false: it doesn't; null: the list couldn't be read. Nothing
   * more was written.
   */
  | { kind: "unconfirmed"; name: string; listed: boolean | null; botId: string | null }
  | { kind: "made"; plan: CopyPlan };

/** One connection to one gateway, checked by the host to be the one the dialog read. */
export type BotCopyContext = {
  stamp: { gatewayId: string; target: number };
  request(method: string, params: unknown): Promise<unknown>;
  /** `agents.list`, also shown as the bot list when it is whole and the newest. */
  readBots(): Promise<{ result: unknown; current(): boolean }>;
  admin(): boolean;
  /** Whether the window that asked is still there: nothing is created once it has gone. */
  wanted(): boolean;
  /** A pause between config reads while a patch is applied. */
  pause?(ms: number): Promise<void>;
};

const rec = (value: unknown): RawRecord => asRecord(value) ?? {};
const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;
const cap = (value: string, max: number) => (value.length > max ? value.slice(0, max) : value);
const errorText = (error: unknown) =>
  cap(error instanceof Error ? error.message : String(error), MAX_REASON_CHARS);
const shown = (value: string) =>
  value.length > MAX_COPY_SHOWN_CHARS ? `${value.slice(0, MAX_COPY_SHOWN_CHARS - 1)}…` : value;

/** JSON with every object's keys in order, so two equal settings compare equal. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const record = asRecord(value);
  if (record)
    return `{${Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

const hashOf = (text: string) => sha256Hex(utf8Bytes(text));
/** A request that never left this client. */
const neverSent = (error: unknown) =>
  (error instanceof GatewayProtocolRequestTimeoutError && !error.requestSent) ||
  (error instanceof Error && error.name === "NotSentError");
const lineCount = (text: string) => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);

/** An id as the protocol has one: a non-empty string with nothing around it. */
const plainId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.trim() === value;

function agentsOf(result: unknown): RawRecord[] {
  const answer = asRecord(result);
  if (!answer || !Array.isArray(answer.agents) || !plainId(answer.defaultId))
    throw new Error("The gateway's bot list didn't come back whole.");
  return answer.agents.map(rec);
}

/** The name the gateway gives a bot. */
const givenName = (agent: RawRecord): string | null =>
  str(rec(agent.identity).name) ?? str(agent.name);

/** A picture a copy can carry: one the gateway lists for the bot that Clawtrate can keep. */
function copyablePicture(agent: RawRecord | undefined): string | null {
  const raw = rec(agent?.identity).avatarUrl;
  return typeof raw === "string" && raw.length <= MAX_AVATAR_CHARS && safeAvatarUrl(raw) === raw
    ? raw
    : null;
}

function configOf(answer: unknown): RawRecord {
  const read = asRecord(answer);
  const config = asRecord(read?.config);
  if (!read || !config) throw new Error("The gateway didn't return its settings.");
  return config;
}

const entryOf = (config: RawRecord, botId: string): RawRecord =>
  rec(rec(rec(config.agents).entries)[botId]);

/** A setting as JSON, or null past `MAX_COPY_SETTING_CHARS`. */
function settingJson(value: unknown): string | null {
  const json = canonicalJson(value);
  return json.length > MAX_COPY_SETTING_CHARS ? null : json;
}

type FileRead = { missing: true } | { missing: false; hash: string; content: string | null };

async function readFile(
  ctx: BotCopyContext,
  botId: string,
  name: string,
  withContent: boolean,
): Promise<FileRead> {
  const answer = rec(await ctx.request("agents.files.get", { agentId: botId, name }));
  const file = asRecord(answer.file);
  if (!file || (answer.agentId !== undefined && answer.agentId !== botId))
    throw new Error(`The gateway didn't return ${name}.`);
  if (file.missing === true) return { missing: true };
  const content = typeof file.content === "string" ? file.content : null;
  const hash =
    typeof file.hash === "string" && /^[a-f0-9]{64}$/i.test(file.hash)
      ? file.hash.toLowerCase()
      : content !== null
        ? hashOf(content)
        : null;
  if (hash === null) throw new Error(`The gateway didn't return ${name}'s revision.`);
  if (withContent && content === null) throw new Error(`The gateway didn't return ${name}'s text.`);
  return { missing: false, hash, content };
}

const fileKey = (read: FileRead) => (read.missing ? "missing" : read.hash);

/** What Duplicate lists of a bot, read now: the bot list, the config, its files and routines. */
export async function readCopySource(ctx: BotCopyContext, botId: string): Promise<BotCopySource> {
  const read = await ctx.readBots();
  const agents = agentsOf(read.result);
  if (!read.current()) throw new Error("The bot list changed while Clawtrate read it. Read again.");
  const agent = agents.find((each) => each.id === botId);
  const config = configOf(await ctx.request("config.get", {}));
  const entry = entryOf(config, botId);
  const defaults = rec(rec(config.agents).defaults);
  const files = {} as Record<InstructionFile, CopySourceFile>;
  for (const name of INSTRUCTION_FILES) {
    const file = await readFile(ctx, botId, name, true);
    files[name] = file.missing
      ? { state: "missing" }
      : utf8Bytes(file.content ?? "").length > MAX_INSTRUCTION_BYTES
        ? { state: "too-large" }
        : { state: "present", lines: lineCount(file.content ?? "") };
  }
  let routines: string[] | null = null;
  try {
    const jobs = rec(await ctx.request("cron.list", { agentId: botId, includeDisabled: true }));
    if (Array.isArray(jobs.jobs))
      routines = jobs.jobs
        .map(rec)
        .filter((job) => job.agentId === undefined || job.agentId === botId)
        .map((job) => cap(str(job.name) ?? str(job.id) ?? "", MAX_NAME_CHARS))
        .filter((name) => name !== "");
  } catch {
    routines = null;
  }
  const bindings = Array.isArray(config.bindings) ? config.bindings.map(rec) : [];
  const own = readModelConfig(entry.model).primary;
  const tools = entry.tools !== undefined ? settingJson(entry.tools) : "";
  const skills = entry.skills !== undefined ? settingJson(entry.skills) : "";
  return {
    stamp: ctx.stamp,
    botId,
    name: cap((agent && givenName(agent)) ?? botId, MAX_NAME_CHARS),
    listed: agent !== undefined,
    picture: copyablePicture(agent) !== null,
    label: (() => {
      const theme = str(rec(entry.identity).theme) ?? str(rec(agent?.identity).theme);
      return theme === null ? null : cap(theme, MAX_NAME_CHARS);
    })(),
    model: own === null ? null : cap(own, MAX_NAME_CHARS),
    effort: str(entry.thinkingDefault),
    defaultModel: readModelConfig(defaults.model).primary,
    defaultEffort: str(defaults.thinkingDefault),
    tools: entry.tools !== undefined && tools !== null,
    skills: entry.skills !== undefined && skills !== null,
    toolsTooLarge: tools === null || skills === null,
    files,
    routines: routines?.slice(0, MAX_COPY_ROUTINE_NAMES) ?? null,
    routinesOmitted: routines ? Math.max(0, routines.length - MAX_COPY_ROUTINE_NAMES) : 0,
    route: bindings.some((binding) => binding.agentId === botId),
  };
}

/** A copy's name as the gateway is asked for it: trimmed, and within the engine's cap. */
export function copyName(name: string): string | null {
  const trimmed = name.trim();
  return trimmed === "" || trimmed.length > MAX_NAME_CHARS ? null : trimmed;
}

/** What one setting row writes, its value as the person reads it and as compared. */
type Wanted = { key: CopyRowKey; value: unknown; requested: string };

/** The source's values for the ticked items, read now. */
type Values = {
  picture: string | null;
  config: Wanted[];
  files: { name: InstructionFile; content: string | null }[];
  model: ModelRef | null;
};

const describe = (key: CopyRowKey, value: unknown, defaults: Defaults): string => {
  switch (key) {
    case "label":
      return typeof value === "string" ? value : "no label";
    case "model":
      return typeof value === "string"
        ? value
        : `the gateway's default, ${defaults.model ?? "none"}`;
    case "fallbacks":
      return Array.isArray(value)
        ? value.length === 0
          ? "none"
          : value.join(", ")
        : "the gateway's fallback list";
    case "effort":
      return typeof value === "string"
        ? value
        : `the gateway's default, ${defaults.effort ?? "none"}`;
    case "skills":
      return Array.isArray(value) ? value.join(", ") || "none" : "the gateway's skills";
    case "tools":
      return value === undefined || value === null
        ? "the gateway's defaults"
        : shown(canonicalJson(value));
    default:
      return shown(String(value));
  }
};

type Defaults = { model: string | null; effort: string | null };
const defaultsOf = (config: RawRecord): Defaults => {
  const defaults = rec(rec(config.agents).defaults);
  return {
    model: readModelConfig(defaults.model).primary,
    effort: str(defaults.thinkingDefault),
  };
};

/** A config setting of a bot, as compared: JSON of what the bot's entry has (null for none). */
function configValue(entry: RawRecord, key: CopyRowKey): unknown {
  const model = readModelConfig(entry.model);
  switch (key) {
    case "label":
      return str(rec(entry.identity).theme);
    case "model":
      return model.primary;
    case "fallbacks":
      return model.fallbacks;
    case "effort":
      return str(entry.thinkingDefault);
    case "tools":
      return entry.tools ?? null;
    case "skills":
      return entry.skills ?? null;
    default:
      return null;
  }
}

/** The merge patch for these rows, held to the starting entry, with the paths it replaces. */
function patchFor(botId: string, rows: Wanted[]): { patch: RawRecord; replacePaths: string[] } {
  const entry: RawRecord = {};
  const replacePaths: string[] = [];
  for (const row of rows) {
    if (row.key === "label") entry.identity = { theme: row.value };
    if (row.key === "model" || row.key === "fallbacks") {
      const model = rec(entry.model);
      if (row.key === "model") model.primary = row.value;
      else {
        model.fallbacks = row.value;
        replacePaths.push(`agents.entries.${botId}.model.fallbacks`);
      }
      entry.model = model;
    }
    if (row.key === "effort") entry.thinkingDefault = row.value;
    if (row.key === "tools") {
      entry.tools = row.value;
      replacePaths.push(`agents.entries.${botId}.tools`);
    }
    if (row.key === "skills") {
      entry.skills = row.value;
      replacePaths.push(`agents.entries.${botId}.skills`);
    }
  }
  return { patch: { agents: { entries: { [botId]: entry } } }, replacePaths };
}

/** What a read of the new bot found, by row: the value compared, and as the person reads it. */
type Found = Map<CopyRowKey, { key: string; shown: string } | null>;

/** The config after a patch, read until the gateway runs the revision it made, within 20 s. */
async function readApplied(
  ctx: BotCopyContext,
  before: RawRecord | null,
  sent: boolean,
): Promise<RawRecord> {
  const pause = ctx.pause ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  let now = rec(await ctx.request("config.get", {}));
  if (!sent || before?.configRevisionHash === undefined) return now;
  const started = Date.now();
  for (let reads = 1; reads < APPLY_READS && Date.now() - started < APPLY_MS; reads += 1) {
    const revised = now.configRevisionHash !== before.configRevisionHash;
    if (revised && now.appliedConfigHash === now.configRevisionHash) break;
    if (!revised && reads >= 15) break;
    await pause(200);
    now = rec(await ctx.request("config.get", {}));
  }
  return now;
}

/** Each row's value on the new bot now: from the bot list, the config and its files. */
async function readCopy(
  ctx: BotCopyContext,
  plan: { botId: string; name: string },
  keys: CopyRowKey[],
  config: RawRecord | null,
): Promise<Found> {
  const found: Found = new Map();
  if (keys.includes("made") || keys.includes("picture")) {
    try {
      const read = await ctx.readBots();
      const agent = agentsOf(read.result).find((each) => each.id === plan.botId);
      found.set("made", {
        key: agent ? "listed" : "unlisted",
        shown: agent ? "listed" : "not listed",
      });
      const picture =
        typeof rec(agent?.identity).avatarUrl === "string"
          ? String(rec(agent?.identity).avatarUrl)
          : null;
      found.set("picture", {
        key: picture === null ? "none" : hashOf(picture),
        shown: picture === null ? "no picture" : "another picture",
      });
    } catch {
      found.set("made", null);
      found.set("picture", null);
    }
  }
  const settings = keys.filter((key) =>
    (["label", "model", "fallbacks", "effort", "tools", "skills"] as CopyRowKey[]).includes(key),
  );
  if (settings.length > 0) {
    try {
      const root = configOf(config ?? (await ctx.request("config.get", {})));
      const entry = entryOf(root, plan.botId);
      const defaults = defaultsOf(root);
      for (const key of settings) {
        const value = configValue(entry, key);
        found.set(key, { key: canonicalJson(value), shown: describe(key, value, defaults) });
      }
    } catch {
      for (const key of settings) found.set(key, null);
    }
  }
  for (const key of keys) {
    if (key !== "identity" && key !== "AGENTS.md" && key !== "SOUL.md") continue;
    const name = key === "identity" ? "IDENTITY.md" : key;
    try {
      const file = await readFile(ctx, plan.botId, name, false);
      found.set(key, { key: fileKey(file), shown: file.missing ? "no file" : "another text" });
    } catch {
      found.set(key, null);
    }
  }
  return found;
}

/** A row's status from what a read found. A settled row (written, no source) never changes. */
function settle(row: CopyRow, now: { key: string; shown: string } | null | undefined): CopyRow {
  if (row.status === "written" || row.status === "no-source") return row;
  if (now === undefined) return row;
  if (now === null) return { ...row, status: "unchecked", observed: null };
  if (now.key === row.want) return { ...row, status: "written", observed: null };
  if (row.from !== null && now.key === row.from)
    return { ...row, status: "starting", observed: null };
  return { ...row, status: "changed", observed: now.shown };
}

/** Bind and check: admin, the gateway the dialog read. Throws the reason nothing was sent. */
function mustSend(ctx: BotCopyContext, stamp: GatewayStamp, what: string): void {
  if (!ctx.admin()) throw new AdminNeededError(what);
  if (!sameStamp(stamp, ctx.stamp))
    throw new Error("This was asked for another gateway, so nothing was sent.");
}

/** Read the source's ticked values now, for the create and the writes after it. */
async function sourceValues(
  ctx: BotCopyContext,
  request: DuplicateRequest,
  config: RawRecord,
  agent: RawRecord,
): Promise<Values> {
  const ticked = new Set(request.copy);
  const entry = entryOf(config, request.botId);
  const defaults = defaultsOf(config);
  const wanted: Wanted[] = [];
  const add = (key: CopyRowKey, value: unknown) =>
    wanted.push({ key, value, requested: describe(key, value, defaults) });
  let model: ModelRef | null = null;
  if (ticked.has("picture")) {
    const label = str(rec(entry.identity).theme);
    if (label !== null) add("label", cap(label, MAX_NAME_CHARS));
  }
  if (ticked.has("model")) {
    const own = parseModelRef(readModelConfig(entry.model).primary);
    if (own) {
      model = request.account === undefined ? own : { ...own, account: request.account };
      add("model", formatModelRef(model));
      add("fallbacks", []);
    }
    const effort = str(entry.thinkingDefault);
    if (effort !== null) add("effort", effort);
  }
  if (ticked.has("tools")) {
    for (const key of ["tools", "skills"] as const) {
      if (entry[key] === undefined) continue;
      if (settingJson(entry[key]) === null)
        throw new Error("Its tool permissions or skills are too large to copy.");
      add(key, entry[key]);
    }
  }
  const files: Values["files"] = [];
  if (ticked.has("instructions"))
    for (const name of INSTRUCTION_FILES) {
      const file = await readFile(ctx, request.botId, name, true);
      if (!file.missing && utf8Bytes(file.content ?? "").length > MAX_INSTRUCTION_BYTES)
        throw new Error(`Its ${name} is larger than the gateway takes.`);
      files.push({ name, content: file.missing ? null : (file.content ?? "") });
    }
  return {
    picture: ticked.has("picture") ? copyablePicture(agent) : null,
    config: wanted,
    files,
    model,
  };
}

/**
 * Duplicate a bot: the one path that sends its `agents.create`, at most once. The source is read
 * again first, so the copy has its settings as they are now. Then the create, then IDENTITY.md
 * when the new bot has OpenClaw's first-run file, then one `config.patch` held to the config read
 * just before it, then each instruction file held to the hash the new bot's starting file had
 * (or to its absence), and then the reads that settle each row. A create the gateway refused is
 * its words and nothing made; one whose answer didn't come is followed by reading the bot list
 * once, and nothing more is written for it.
 */
export async function duplicateBot(
  ctx: BotCopyContext,
  request: DuplicateRequest,
): Promise<BotCopyOutcome> {
  const notSent = (message: string): BotCopyOutcome => ({ kind: "not-sent", message });
  try {
    mustSend(ctx, request.stamp, "Duplicating a bot");
  } catch (error) {
    return notSent(errorText(error));
  }
  const name = copyName(request.name);
  if (name === null) return notSent("The copy needs a name. Nothing was made.");
  let values: Values;
  let before: Set<string>;
  let sourceName: string;
  try {
    const read = await ctx.readBots();
    const agents = agentsOf(read.result);
    const agent = agents.find((each) => each.id === request.botId);
    if (!read.current()) throw new Error("The bot list changed while Clawtrate read it.");
    if (!agent) throw new Error("The gateway no longer lists that bot.");
    sourceName = cap(givenName(agent) ?? request.botId, MAX_NAME_CHARS);
    before = new Set(agents.map((each) => String(each.id)));
    values = await sourceValues(ctx, request, configOf(await ctx.request("config.get", {})), agent);
  } catch (error) {
    return notSent(`${errorText(error).replace(/\.$/, "")}. Nothing was made.`);
  }
  if (!ctx.wanted())
    return notSent("The window that asked for this copy closed. Nothing was made.");
  return createCopy(
    ctx,
    { stamp: request.stamp, sourceId: request.botId, name },
    values,
    sourceName,
    before,
  );
}

/**
 * The one `agents.create` of a copy or an import, sent once, then its writes and read-backs. A
 * refusal is the gateway's words and nothing made; an answer that didn't come is followed by
 * reading the bot list once.
 */
async function createCopy(
  ctx: BotCopyContext,
  made: { stamp: GatewayStamp; sourceId: string; name: string; origin?: "file" },
  values: Values,
  sourceName: string,
  before: Set<string>,
): Promise<BotCopyOutcome> {
  const { name } = made;
  let botId: string;
  try {
    const answer = rec(
      await ctx.request("agents.create", {
        name,
        ...(values.model ? { model: formatModelRef(values.model) } : {}),
        ...(values.picture ? { avatar: values.picture } : {}),
      }),
    );
    if (answer.ok !== true || !plainId(answer.agentId))
      throw new Error("The gateway didn't say which bot it made.");
    botId = answer.agentId;
  } catch (error) {
    if (neverSent(error))
      return {
        kind: "not-sent",
        message: "The connection changed before anything was sent. Nothing was made.",
      };
    // A refusal that establishes nothing was made, such as a taken name, in the gateway's words.
    if (isCertainRefusal(error)) return { kind: "refused", message: errorText(error) };
    return lostCreate(ctx, name, before);
  }
  return writeCopy(ctx, { ...made, botId }, values, sourceName);
}

/** After a create whose answer didn't come: read the bot list once, and write nothing more. */
async function lostCreate(
  ctx: BotCopyContext,
  name: string,
  before: Set<string>,
): Promise<BotCopyOutcome> {
  try {
    const read = await ctx.readBots();
    const made = agentsOf(read.result).find(
      (agent) => !before.has(String(agent.id)) && givenName(agent) === name,
    );
    return {
      kind: "unconfirmed",
      name,
      listed: made !== undefined,
      botId: made ? String(made.id) : null,
    };
  } catch {
    return { kind: "unconfirmed", name, listed: null, botId: null };
  }
}

/**
 * Check again for a create whose answer didn't come: the bot list, read; nothing is written. A bot
 * listed under that name is named, not taken for the copy: its presence doesn't say which request
 * made it.
 */
export async function findCopy(ctx: BotCopyContext, name: string): Promise<BotCopyOutcome> {
  return lostCreate(ctx, name, new Set());
}

async function writeCopy(
  ctx: BotCopyContext,
  made: { stamp: GatewayStamp; sourceId: string; botId: string; name: string; origin?: "file" },
  values: Values,
  /** The source's name, for what each row says was chosen. */
  sourceName: string,
): Promise<BotCopyOutcome> {
  const { botId } = made;
  // The new bot's starting values, before anything is written to it.
  const startConfig = await ctx.request("config.get", {}).then(
    (answer) => {
      const read = rec(answer);
      configOf(read);
      return read;
    },
    () => null,
  );
  const startEntry = startConfig ? entryOf(configOf(startConfig), botId) : null;
  const defaults = startConfig ? defaultsOf(configOf(startConfig)) : { model: null, effort: null };
  const rows: CopyRow[] = [
    {
      key: "made",
      status: "unchecked",
      requested: made.name,
      start: null,
      observed: null,
      want: "listed",
      from: null,
    },
  ];
  // OpenClaw's first run, ended as New bot ends it: the copy keeps the name and picture chosen.
  const bootstrap = await readFile(ctx, botId, "BOOTSTRAP.md", false).catch(() => null);
  const identity =
    bootstrap && !bootstrap.missing
      ? await readFile(ctx, botId, "IDENTITY.md", false).catch(() => null)
      : null;
  if (bootstrap === null || !bootstrap.missing) {
    const text = identityFile(made.name, values.picture !== null);
    const row: CopyRow = {
      key: "identity",
      status: "unchecked",
      requested: "its name",
      start: identity ? "its starting file" : null,
      observed: null,
      want: hashOf(text),
      from: identity ? fileKey(identity) : null,
    };
    rows.push(row);
    if (identity) await setFile(ctx, botId, "IDENTITY.md", text, identity).catch(() => {});
  }
  if (values.picture !== null)
    rows.push({
      key: "picture",
      status: "unchecked",
      requested: `${sourceName}'s picture`,
      start: "the picture",
      observed: null,
      want: hashOf(values.picture),
      // Given with the create: the new bot starts with it.
      from: hashOf(values.picture),
    });
  // One patch for every setting, held to the config just read.
  const settingRows = values.config.map((wanted): CopyRow => {
    const start = startEntry ? configValue(startEntry, wanted.key) : undefined;
    return {
      key: wanted.key,
      status: "unchecked",
      requested: wanted.requested,
      start: startEntry ? describe(wanted.key, start, defaults) : null,
      observed: null,
      want: canonicalJson(wanted.value),
      from: startEntry ? canonicalJson(start) : null,
    };
  });
  rows.push(...settingRows);
  let patched = false;
  if (values.config.length > 0 && startConfig && typeof startConfig.hash === "string") {
    const { patch, replacePaths } = patchFor(botId, values.config);
    try {
      await ctx.request("config.patch", {
        raw: JSON.stringify(patch),
        baseHash: startConfig.hash,
        ...(replacePaths.length > 0 ? { replacePaths } : {}),
      });
      patched = true;
    } catch (error) {
      // Refused, or no answer: the reads below say what the gateway has.
      patched = !isCertainRefusal(error);
    }
  }
  // Each instruction file, held to the new bot's starting file.
  const refused = new Set<CopyRowKey>();
  for (const file of values.files) {
    if (file.content === null) {
      rows.push({
        key: file.name,
        status: "no-source",
        requested: `${sourceName}'s ${file.name}`,
        start: "its starting file",
        observed: null,
        want: "missing",
        from: null,
      });
      continue;
    }
    const start = await readFile(ctx, botId, file.name, false).catch(() => null);
    rows.push({
      key: file.name,
      status: "unchecked",
      requested: `${sourceName}'s ${file.name}`,
      start: start ? (start.missing ? "no file" : "its starting file") : null,
      observed: null,
      want: hashOf(file.content),
      from: start ? fileKey(start) : null,
    });
    if (start)
      try {
        await setFile(ctx, botId, file.name, file.content, start);
      } catch (error) {
        if (conflict(error)) refused.add(file.name);
      }
  }
  const after = await readApplied(ctx, startConfig, patched).catch(() => null);
  const found = await readCopy(
    ctx,
    made,
    rows.map((row) => row.key),
    after,
  );
  const settled = rows.map((row) => {
    if (row.key === "made") {
      const listed = found.get("made");
      return listed === null || listed === undefined
        ? row
        : {
            ...row,
            status: listed.key === "listed" ? ("written" as const) : ("changed" as const),
            observed: listed.key === "listed" ? null : listed.shown,
          };
    }
    const next = settle(row, found.get(row.key));
    return refused.has(row.key) && next.status !== "written"
      ? { ...next, status: "changed" as const }
      : next;
  });
  return { kind: "made", plan: { ...made, rows: settled } };
}

const conflict = (error: unknown) =>
  error instanceof GatewayProtocolRequestError &&
  (rec(error.details).type === "agent_file_conflict" ||
    /changed since it was read/i.test(error.message));

async function setFile(
  ctx: BotCopyContext,
  botId: string,
  name: string,
  content: string,
  start: FileRead,
): Promise<void> {
  await ctx.request("agents.files.set", {
    agentId: botId,
    name,
    content,
    ...(start.missing ? { expectedMissing: true } : { expectedHash: start.hash }),
  });
}

/** Check again: every unsettled row read again. Nothing is written. */
export async function checkBotCopy(ctx: BotCopyContext, plan: CopyPlan): Promise<CopyPlan> {
  if (!sameStamp(plan.stamp, ctx.stamp))
    throw new Error("This copy was made on another gateway, so nothing was read.");
  const open = plan.rows.filter((row) => row.status !== "written" && row.status !== "no-source");
  const found = await readCopy(
    ctx,
    plan,
    open.map((row) => row.key),
    null,
  );
  return {
    ...plan,
    rows: plan.rows.map((row) => {
      if (row.key !== "made") return settle(row, found.get(row.key));
      const listed = found.get("made");
      if (listed === undefined) return row;
      if (listed === null) return { ...row, status: "unchecked" as const };
      return listed.key === "listed"
        ? { ...row, status: "written" as const, observed: null }
        : { ...row, status: "changed" as const, observed: listed.shown };
    }),
  };
}

/** Rows Try again may write: identified, chosen, and still at the value the new bot started with. */
export const retryable = (plan: CopyPlan): CopyRow[] =>
  plan.rows.filter(
    (row) =>
      row.key !== "made" &&
      row.status === "starting" &&
      row.from !== null &&
      // An import's file isn't kept: what only it had isn't written again.
      !(
        plan.origin === "file" &&
        (row.key === "picture" || row.key === "AGENTS.md" || row.key === "SOUL.md")
      ),
  );

/**
 * Try again: each row still at its starting value, by a read made now, written again with that
 * read's hash or `baseHash`; an instruction file, a picture or IDENTITY.md only while the source
 * still has what was chosen. Then every unsettled row is read back.
 */
export async function retryBotCopy(ctx: BotCopyContext, plan: CopyPlan): Promise<CopyPlan> {
  mustSend(ctx, plan.stamp, "Duplicating a bot");
  const candidates = retryable(plan);
  if (candidates.length === 0) return checkBotCopy(ctx, plan);
  const now = await readCopy(
    ctx,
    plan,
    candidates.map((row) => row.key),
    null,
  );
  const still = candidates.filter((row) => now.get(row.key)?.key === row.from);
  const keys = new Set(still.map((row) => row.key));
  // The settings: one patch held to the config read now.
  const settings = still.filter((row) =>
    (["label", "model", "fallbacks", "effort", "tools", "skills"] as CopyRowKey[]).includes(
      row.key,
    ),
  );
  let config: RawRecord | null = null;
  let patched = false;
  if (settings.length > 0) {
    config = rec(await ctx.request("config.get", {}));
    const entry = entryOf(configOf(config), plan.botId);
    const fresh = settings.filter((row) => canonicalJson(configValue(entry, row.key)) === row.from);
    if (fresh.length > 0 && typeof config.hash === "string") {
      const { patch, replacePaths } = patchFor(
        plan.botId,
        fresh.map((row) => ({
          key: row.key,
          value: JSON.parse(row.want) as unknown,
          requested: row.requested,
        })),
      );
      try {
        await ctx.request("config.patch", {
          raw: JSON.stringify(patch),
          baseHash: config.hash,
          ...(replacePaths.length > 0 ? { replacePaths } : {}),
        });
        patched = true;
      } catch (error) {
        patched = !isCertainRefusal(error);
      }
    }
  }
  const refused = new Set<CopyRowKey>();
  // Files and the picture: only while the source still has what was chosen.
  for (const row of still) {
    if (row.key === "AGENTS.md" || row.key === "SOUL.md") {
      try {
        const source = await readFile(ctx, plan.sourceId, row.key, true);
        if (source.missing || hashOf(source.content ?? "") !== row.want) continue;
        const target = await readFile(ctx, plan.botId, row.key, false);
        if (fileKey(target) !== row.from) continue;
        await setFile(ctx, plan.botId, row.key, source.content ?? "", target);
      } catch (error) {
        if (conflict(error)) refused.add(row.key);
      }
    }
    if (row.key === "identity") {
      try {
        const text = identityFile(
          plan.name,
          plan.rows.some((each) => each.key === "picture"),
        );
        if (hashOf(text) !== row.want) continue;
        const target = await readFile(ctx, plan.botId, "IDENTITY.md", false);
        if (fileKey(target) !== row.from) continue;
        await setFile(ctx, plan.botId, "IDENTITY.md", text, target);
      } catch (error) {
        if (conflict(error)) refused.add(row.key);
      }
    }
    if (row.key === "picture") {
      try {
        const read = await ctx.readBots();
        const source = agentsOf(read.result).find((each) => each.id === plan.sourceId);
        const picture = copyablePicture(source);
        if (picture === null || hashOf(picture) !== row.want) continue;
        await ctx.request("agents.update", { agentId: plan.botId, avatar: picture });
      } catch {
        // The read below says what the gateway has.
      }
    }
  }
  const after = patched ? await readApplied(ctx, config, true).catch(() => null) : null;
  const open = plan.rows.filter((row) => row.status !== "written" && row.status !== "no-source");
  const found = await readCopy(
    ctx,
    plan,
    open.map((row) => row.key),
    after,
  );
  return {
    ...plan,
    rows: plan.rows.map((row) => {
      if (row.key === "made") return row;
      const next = settle(row, found.get(row.key));
      return keys.has(row.key) && refused.has(row.key) && next.status !== "written"
        ? { ...next, status: "changed" as const }
        : next;
    }),
  };
}

// Export and import (F-049, F-265; docs/design/bots.md section 25) ---------------------------

/** An instruction file as Export offers it. `unshown`: its text is past what this view receives. */
export type ExportFile =
  | { state: "present"; text: string; lines: number }
  | { state: "missing" }
  | { state: "too-large" }
  | { state: "unshown"; lines: number };

/** What Export reads of a bot, read now: the values the file will hold, as they will be written. */
export type BotExportRead = {
  stamp: GatewayStamp;
  botId: string;
  name: string;
  label: string | null;
  /** `inline`: a picture a file can carry; `outside`: an address, left out; `unfit`: left out. */
  picture: { kind: "inline"; url: string } | { kind: "outside" } | { kind: "unfit" } | null;
  /** `<provider>/<model>`, without its account. */
  model: string | null;
  /** The account the bot's model names, left out of the file. */
  account: string | null;
  effort: string | null;
  files: Record<InstructionFile, ExportFile>;
};

/**
 * Export's read (`operator.read`): the bot list, the config and both instruction files. Nothing is
 * kept; the page builds the file's bytes from what it shows and hands them to the host's save.
 */
export async function readBotExport(ctx: BotCopyContext, botId: string): Promise<BotExportRead> {
  const read = await ctx.readBots();
  const agent = agentsOf(read.result).find((each) => each.id === botId);
  if (!agent) throw new Error("The gateway no longer lists that bot.");
  const config = configOf(await ctx.request("config.get", {}));
  const entry = entryOf(config, botId);
  const raw = rec(agent.identity).avatarUrl;
  const picture: BotExportRead["picture"] =
    typeof raw !== "string" || raw === ""
      ? null
      : !/^data:/i.test(raw)
        ? { kind: "outside" }
        : pictureProblem(raw) === null
          ? { kind: "inline", url: raw }
          : { kind: "unfit" };
  const ref = parseModelRef(readModelConfig(entry.model).primary);
  const files = {} as Record<InstructionFile, ExportFile>;
  for (const name of INSTRUCTION_FILES) {
    const file = await readFile(ctx, botId, name, true);
    const text = file.missing ? null : (file.content ?? "");
    files[name] =
      text === null
        ? { state: "missing" }
        : utf8Bytes(text).length > MAX_BOT_FILE_INSTRUCTION_BYTES
          ? { state: "too-large" }
          : { state: "present", text, lines: lineCount(text) };
  }
  const label = str(rec(entry.identity).theme) ?? str(rec(agent.identity).theme);
  const effort = str(entry.thinkingDefault);
  return {
    stamp: ctx.stamp,
    botId,
    name: cap(givenName(agent) ?? botId, MAX_BOT_FILE_TEXT_CHARS),
    label: label === null ? null : cap(label, MAX_BOT_FILE_TEXT_CHARS),
    picture,
    model: ref ? cap(`${ref.provider}/${ref.model}`, MAX_BOT_FILE_TEXT_CHARS) : null,
    account: ref?.account ?? null,
    effort: effort === null ? null : cap(effort, MAX_BOT_FILE_TEXT_CHARS),
    files,
  };
}

/** Whether this gateway offers a file's model, and the effort with it, by `models.list`. */
export type ImportModelCheck = {
  /** `listed`: the gateway lists it; `unlisted`: it doesn't; `unknown`: the list didn't answer. */
  model: "listed" | "unlisted" | "unknown" | "none";
  /** `offered`: the model offers the level; `refused`: it doesn't; `unknown`: no choices read. */
  effort: "offered" | "refused" | "unknown" | "none";
  /** What a bot without its own model runs on here. */
  defaultModel: string | null;
};

/** The review's read: `models.list` and the default model (`operator.read`); nothing written. */
export async function checkImportModel(
  ctx: BotCopyContext,
  model: string | null,
  effort: string | null,
): Promise<ImportModelCheck> {
  let defaultModel: string | null = null;
  try {
    defaultModel = defaultsOf(configOf(await ctx.request("config.get", {}))).model;
  } catch {
    defaultModel = null;
  }
  if (model === null)
    return { model: "none", effort: effort === null ? "none" : "refused", defaultModel };
  const ref = parseModelRef(model);
  let listed: RawRecord | undefined;
  try {
    const answer = rec(await ctx.request("models.list", {}));
    if (!Array.isArray(answer.models)) throw new Error("no models");
    listed = answer.models
      .map(rec)
      .find((each) => each.provider === ref?.provider && each.id === ref?.model);
  } catch {
    return { model: "unknown", effort: effort === null ? "none" : "unknown", defaultModel };
  }
  if (!listed)
    return { model: "unlisted", effort: effort === null ? "none" : "refused", defaultModel };
  if (effort === null) return { model: "listed", effort: "none", defaultModel };
  const levels = Array.isArray(listed.thinkingLevels)
    ? listed.thinkingLevels
        .map((level) => str(rec(level).id) ?? str(level))
        .filter((id) => id !== null)
    : null;
  return {
    model: "listed",
    effort: levels === null ? "unknown" : levels.includes(effort) ? "offered" : "refused",
    defaultModel,
  };
}

export type ImportRequest = { stamp: GatewayStamp; name: string };

/**
 * Add Bot: the file is read again here, in its order, untrusted, whatever the page made of it.
 * Then the model is written only when this gateway lists it, and the effort only when the model
 * offers it; no account and no fallback model is written but the empty list. Then Duplicate's
 * create, writes and read-backs, with the instruction files the file has.
 */
export async function importBot(
  ctx: BotCopyContext,
  bytes: Uint8Array,
  request: ImportRequest,
): Promise<BotCopyOutcome> {
  const notSent = (message: string): BotCopyOutcome => ({ kind: "not-sent", message });
  try {
    mustSend(ctx, request.stamp, "Adding a bot");
  } catch (error) {
    return notSent(errorText(error));
  }
  const parsed = readBotFile(bytes);
  if (!parsed.ok)
    return notSent(`Clawtrate can't read this file. ${parsed.reason} Nothing in it was used.`);
  const file = parsed.file;
  const name = copyName(request.name);
  if (name === null) return notSent("The bot needs a name. Nothing was made.");
  let before: Set<string>;
  let check: ImportModelCheck;
  let defaults: Defaults;
  try {
    const read = await ctx.readBots();
    before = new Set(agentsOf(read.result).map((each) => String(each.id)));
    defaults = defaultsOf(configOf(await ctx.request("config.get", {})));
    check = await checkImportModel(ctx, file.model, file.effort);
  } catch (error) {
    return notSent(`${errorText(error).replace(/\.$/, "")}. Nothing was made.`);
  }
  const wanted: Wanted[] = [];
  const add = (key: CopyRowKey, value: unknown) =>
    wanted.push({ key, value, requested: describe(key, value, defaults) });
  if (file.label !== null) add("label", file.label);
  const model = check.model === "listed" ? parseModelRef(file.model) : null;
  if (model) {
    add("model", formatModelRef(model));
    add("fallbacks", []);
    if (check.effort === "offered") add("effort", file.effort);
  }
  const values: Values = {
    picture: file.picture,
    config: wanted,
    files: INSTRUCTION_FILES.filter((each) => file.instructions[each] !== undefined).map(
      (each) => ({ name: each, content: file.instructions[each]! }),
    ),
    model,
  };
  if (!ctx.wanted()) return notSent("The window that asked for this closed. Nothing was made.");
  return createCopy(
    ctx,
    { stamp: request.stamp, sourceId: "file", name, origin: "file" },
    values,
    "the file",
    before,
  );
}
