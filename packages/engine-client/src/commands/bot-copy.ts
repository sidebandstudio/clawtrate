// Duplicating, exporting and importing a bot on the engine, in the shapes the gateway's screens
// read. A copy is one `bot.duplicate`, which takes the source's files and settings itself; an
// import is one `bot.create` with the file's instructions and soul, then one `bot.reference.add`
// for each file it holds for the bot (#3870). Export reads only.
import {
  cleanJob,
  cleanLine,
  copyName,
  fromBase64,
  gatewayStamp,
  isDecodableSize,
  isJobDocument,
  jobProblem,
  CHANGED_WHILE_CHOOSING,
  GIVEN_FILES_UNSHOWN,
  IMPORT_NEEDS_FILE_CHECK,
  PLAIN_GIVEN_NAME,
  MAX_BOT_FILE_INSTRUCTION_BYTES,
  MAX_BOT_FILE_PICTURE_CHARS,
  MAX_DOCUMENT_NAME_CHARS,
  MADE_THEN_REMOVED,
  MAX_SHOWN_NAME_CHARS,
  megabytes,
  pictureDimensions,
  pictureProblem,
  randomId,
  rasterType,
  readBotFile,
  sameStamp,
  utf8Bytes,
  withModelsOf,
  COPY_REPLACED,
  type CopyOrigin,
  type BotCopyOutcome,
  type BotExportRead,
  type BotFile,
  type BotFileGiven,
  type BotMade,
  type BotReferences,
  type BridgePolicy,
  type CatalogModel,
  type CopySourceFile,
  type ExportFile,
  type GatewayStamp,
  type GivenToBot,
  type ImportModelCheck,
  type InstructionFile,
  type ReadStamp,
} from "@clawtrate/core";
import {
  BOT_LABEL_MAX_CHARS,
  BOT_REPLACED,
  botNotMadeLine,
  REFERENCE_THERE,
  type BotAgent,
  type BotCreated,
  type BotPurged,
} from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { NotAvailable, OutcomeUnknownError } from "../errors.ts";
import { DEFAULT_MODEL, defaultModelName } from "../fold/accounts.ts";
import { pictureUrl, type PictureRead } from "../pictures.ts";
import { EngineRefusal, NOT_CONNECTED } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { copyOrigin, made, pictureOf, readForCopy, untilBot } from "./bots.ts";

// The engine's bounds on a new bot's files (`INSTRUCTIONS_MAX_BYTES`, `SOUL_MAX_BYTES`,
// `BOT_CREATE_CONTENT_MAX_BYTES`), which `@clawtrate/engine/wire` doesn't export: a command past
// them would be past the engine's frame, so it is refused here, before anything is sent.
const FILE_MAX_BYTES = 1024 * 1024;
const CONTENT_MAX_BYTES = 3 * 1024 * 1024;
/** What the engine refuses in a new bot's files, as it does (`checkInstructions`). */
// eslint-disable-next-line no-control-regex
const NOT_IN_FILES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
/**
 * The picture types the engine keeps (its `PICTURE_FILES`: PNG, JPEG, WebP), which the wire doesn't
 * export by type yet: a bot file may carry a GIF, which the engine refuses.
 */
const ENGINE_PICTURES: readonly string[] = ["image/png", "image/jpeg", "image/webp"];
/** Why a file is refused, in the words the import's frame holds. */
export const IMPORT_REFUSED = {
  character: (name: InstructionFile) => `Its ${name} holds a character Clawtrate can't read.`,
  tooLarge: (name: InstructionFile) => `Its ${name} is larger than ${megabytes(FILE_MAX_BYTES)}.`,
  together: "Its picture and instructions are too large together.",
  picture: "Its picture isn't a PNG, JPEG or WebP image.",
  pictureTooLarge: "Its picture is too large.",
};

/** The label as the engine keeps one: cut to `BOT_LABEL_MAX_CHARS` characters as a person sees them. */
export function engineLabel(label: string | null): string | null {
  if (label === null) return null;
  // Where this runs without a segmenter, its code points.
  const seen =
    typeof Intl.Segmenter === "function"
      ? Array.from(
          new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(label),
          (part) => part.segment,
        )
      : [...label];
  return seen.slice(0, BOT_LABEL_MAX_CHARS).join("");
}

const FILES: InstructionFile[] = ["AGENTS.md", "SOUL.md"];
const lineCount = (text: string) => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);
/** A bot's job is its `SOUL.md`, as a job is kept: one paragraph; null when there is none. */
const jobOf = (soul: string | null) => (soul === null ? null : cleanJob(soul) || null);
/**
 * The job a bot's file holds: that one paragraph. A longer Personality goes only when the person
 * ticks it, whole.
 */
const jobInFile = (soul: string | null) =>
  isJobDocument(soul?.replace(/\n$/, "") ?? null) ? null : jobOf(soul);
/** The bytes text takes in a frame, as JSON writes it, without its quotes (the engine's count). */
const onWire = (text: string | undefined) =>
  text === undefined ? 0 : utf8Bytes(JSON.stringify(text)).length - 2;

const readStamp = (client: EngineClient): ReadStamp => ({
  ...gatewayStamp(client.state.connection),
  connectedAt: client.state.connection.connectedAt,
});
/** Sent only on the connection the dialog read on. */
const sameRead = (client: EngineClient, stamp: ReadStamp) =>
  sameStamp(stamp, gatewayStamp(client.state.connection)) &&
  stamp.connectedAt === client.state.connection.connectedAt;

/** A bot's file, or null when it has none. */
async function text(
  client: EngineClient,
  botId: string,
  name: InstructionFile,
  source: CopyOrigin,
) {
  const { text, hash } = (await readForCopy(client, "bot.file", botId, source, { name })) as {
    text: string;
    hash: string | null;
  };
  return hash === null ? null : text;
}

/** The models a new bot on `agent` chooses from: those of the subscription new bots start on. */
function modelsAtStart(client: EngineClient, agent: string | undefined): CatalogModel[] {
  const { accounts } = client.state;
  const start = accounts.accounts.find((each) => each.provider === agent && each.startsHere);
  return withModelsOf(accounts, start?.id).models.filter((each) => each.provider === agent);
}

/** The model the agent's default is today, when that list names one. */
function todayOf(client: EngineClient, agent: BotAgent): { today?: string } {
  const today = modelsAtStart(client, agent).find((each) => each.id === DEFAULT_MODEL)?.today;
  return today === undefined ? {} : { today };
}

/** Only the subscription that bot.create would use can answer for its agent. */
function readyForImport(client: EngineClient, agent: string) {
  const rows = client.subscriptions()?.filter((each) => each.agent === agent);
  const start = rows?.find((each) => each.startsHere) ?? rows?.find((each) => each.isDefault);
  if (!start || start.homeChanged || start.out || start.neverSignedIn) return false;
  const account = client.state.accounts.accounts.find((each) => each.subscription === start.id);
  if (
    !account ||
    account.programNeeds === "runs" ||
    account.programUntried !== undefined ||
    account.freeModels === "offered"
  )
    return false;
  // Older engines only give the program's status. An added subscription needs its own sign-in.
  if (start.state === undefined) return start.isDefault && account.status === "ok";
  return start.state === "ready" || (start.state === "unknown" && account.freeModels === "chosen");
}

/** Keep a named agent. Where the file leaves the choice here, show a ready one or wait. */
export function importModel(client: EngineClient, model: string | null, effort: string | null) {
  const [provider, id] =
    model === null ? [] : [model.slice(0, model.indexOf("/")), model.slice(model.indexOf("/") + 1)];
  const named = client.offers(provider) ? provider : undefined;
  const agent =
    named ??
    client
      .subscriptions()
      ?.find((each) => client.offers(each.agent) && readyForImport(client, each.agent))?.agent;
  if (!client.offers(agent) || (named && !readyForImport(client, named))) return null;
  const models = modelsAtStart(client, named);
  const row = models.find((each) => each.id === id);
  // Until the agent's program has given its list, only its default is there: nothing to check by.
  const unread = named !== undefined && models.every((each) => each.id === DEFAULT_MODEL);
  const check: ImportModelCheck = {
    model: model === null ? "none" : row !== undefined ? "listed" : unread ? "unknown" : "unlisted",
    effort:
      effort === null
        ? "none"
        : row === undefined
          ? unread
            ? "unknown"
            : "refused"
          : row.levels.length === 0
            ? "unknown"
            : row.levels.includes(effort)
              ? "offered"
              : "refused",
    defaultModel: defaultModelName(agent),
    ...todayOf(client, agent),
  };
  return {
    agent,
    check,
    model: row === undefined ? null : row.id,
    effort: check.effort === "offered" ? effort : null,
  };
}

/** Why the engine wouldn't take these files for a new bot; null when it would. */
function filesRefused(file: BotFile): string | null {
  for (const name of FILES) {
    const content = file.instructions[name];
    if (content === undefined) continue;
    if (utf8Bytes(content).length > FILE_MAX_BYTES) return IMPORT_REFUSED.tooLarge(name);
    // A lone surrogate is text JSON can carry and the engine can't keep.
    if (NOT_IN_FILES.test(content) || !content.isWellFormed())
      return IMPORT_REFUSED.character(name);
  }
  const picture = pictureOf(file.picture);
  const bytes = picture === null ? null : fromBase64(picture.bytes);
  if (bytes === null) return null;
  const type = rasterType(bytes) ?? "";
  const size = ENGINE_PICTURES.includes(type) ? pictureDimensions(type, bytes) : undefined;
  if (!size?.width || !size.height) return IMPORT_REFUSED.picture;
  // Read from its head, never decoded: a small file can hold a picture that fills the memory.
  return isDecodableSize(size) ? null : IMPORT_REFUSED.pictureTooLarge;
}

/** Why a copy of the bot named `source` wasn't made, naming the file that stopped it when one did. */
function copyFailed({ failure, file }: NonNullable<BotPurged["copy"]>, source: string): string {
  const bot = cleanLine(source, MAX_SHOWN_NAME_CHARS);
  const named = cleanLine(file ?? "", MAX_DOCUMENT_NAME_CHARS);
  if (named !== "" && failure === "changed")
    return `${named} changed while ${bot} was being copied. Try again.`;
  if (named !== "" && failure === "unavailable")
    return `${named} can't be read, so ${bot} wasn't copied. Remove it from ${bot}'s Knowledge, or try again.`;
  return botNotMadeLine(failure);
}

const nameOf = (client: EngineClient, botId: string) => client.bot(botId)?.name ?? botId;

/** Of what `bot.references` answers, the files the bot still has. */
const has = (answer: unknown) =>
  (answer as BotReferences).files
    .filter((file) => !file.missing)
    .map(({ name, size, imported }) => ({ name, size, ...(imported && { imported }) }));

/** The files the owner gave the bot that it still has; none on an engine that keeps none. */
async function givenFiles(client: EngineClient, botId: string, source: CopyOrigin) {
  try {
    return has(await readForCopy(client, "bot.references", botId, source));
  } catch (error) {
    // From before a person could give a bot a file (#3857).
    if (error instanceof NotAvailable) return [];
    throw error;
  }
}

/**
 * The names of the files the bot was given, also of one that isn't as it was given any more; null
 * when that can't be read.
 */
async function namesNow(
  client: EngineClient,
  botId: string,
  createdBy: string,
): Promise<string[] | "removed" | null> {
  try {
    const read = client.readNow("bot.references", { botId, createdBy });
    return read === null ? null : ((await read) as BotReferences).files.map((file) => file.name);
  } catch (error) {
    if (error instanceof EngineRefusal && error.reason === BOT_REPLACED) return "removed";
    // An engine that keeps none has none.
    return error instanceof NotAvailable ? [] : null;
  }
}

/**
 * Gives the made bot each file, one after another, only on the engine `stamp` names, and answers
 * the names of those it was made without: the engine refused them, or the connection went.
 * `unsure` when an answer was lost and that engine's list can't be read: the bot may have them.
 * `onlyNew`: a file of that name the bot has by then stays, and it isn't without it.
 */
async function give(
  client: EngineClient,
  stamp: GatewayStamp,
  botId: string,
  createdBy: string,
  files: readonly BotFileGiven[],
  onlyNew = false,
): Promise<GivenToBot> {
  // Another engine can have a bot of this id.
  const here = () =>
    client.state.connection.importFileTarget === true &&
    sameStamp(stamp, gatewayStamp(client.state.connection));
  const missed: string[] = [];
  let lost = false;
  for (const [index, { name, text }] of files.entries()) {
    try {
      if (!here() || !client.sendsNow()) {
        const notAdded = [...missed, ...files.slice(index).map((file) => file.name)];
        return { notAdded, unsure: true };
      }
      const file = { name, text, imported: true, ...(onlyNew && { onlyNew }) };
      await client.call("bot.reference.add", { botId, createdBy, ...file });
    } catch (error) {
      if (error instanceof EngineRefusal && error.reason === REFERENCE_THERE) continue;
      if (error instanceof EngineRefusal && error.reason === BOT_REPLACED) {
        const notAdded = [...missed, ...files.slice(index).map((file) => file.name)];
        return { notAdded, removed: true, ...(lost && { unsure: true }) };
      }
      missed.push(name);
      lost ||= !(error instanceof EngineRefusal) && !(error instanceof NotAvailable);
    }
  }
  if (!lost) return { notAdded: missed };
  // One whose answer was lost may be there all the same.
  const now = here() ? await namesNow(client, botId, createdBy) : null;
  if (now === "removed") return { notAdded: missed, removed: true, unsure: true };
  return now
    ? { notAdded: missed.filter((name) => !now.includes(name)) }
    : { notAdded: missed, unsure: true };
}

/**
 * The same for a bot that may have files by now: only those it doesn't have by name, over none.
 * `older`: its engine would write over a file of the bot's own, which its list never names. So it is
 * given nothing, and may be without those not listed.
 */
async function giveMissing(
  client: EngineClient,
  stamp: GatewayStamp,
  botId: string,
  createdBy: string,
  files: readonly BotFileGiven[],
  older = false,
): Promise<GivenToBot> {
  const unsure = (some: readonly BotFileGiven[]): GivenToBot =>
    some.length === 0
      ? { notAdded: [] }
      : { notAdded: some.map((file) => file.name), unsure: true };
  if (
    client.state.connection.importFileTarget !== true ||
    !sameStamp(stamp, gatewayStamp(client.state.connection))
  )
    return unsure(files);
  const now = await namesNow(client, botId, createdBy);
  if (now === "removed") return { notAdded: files.map((file) => file.name), removed: true };
  if (now === null) return unsure(files);
  const missing = files.filter((file) => !now.includes(file.name));
  return older ? unsure(missing) : give(client, stamp, botId, createdBy, missing, true);
}

/** The file the viewer attached, which leaves the host's store; null when it isn't there. */
function takeFile(policy: BridgePolicy, attachmentId: string): Uint8Array | null {
  try {
    const taken = policy.attachments?.take([attachmentId]).attachments[0];
    return taken ? fromBase64(taken.content) : null;
  } catch {
    return null;
  }
}

/** What became of the `bot.create` or `bot.duplicate` sent under `commandId`; only reads. */
async function becameOf(
  client: EngineClient,
  commandId: string,
  copyOf: string | undefined,
): Promise<BotMade> {
  try {
    const read = client.readNow("bot.created", {
      commandId,
      ...(copyOf !== undefined && { withSequence: true }),
    });
    if (read === null) return { kind: "unread" };
    const answer = (await read) as BotCreated;
    if (answer.state === "refused") {
      const { copy } = answer;
      const message =
        copy === undefined ? answer.refused : copyFailed(copy, nameOf(client, copyOf ?? ""));
      return { kind: "refused", message };
    }
    if (answer.state !== "made") return { kind: answer.state };
    // Listed first, so that it can open: the engine's shell follows its record.
    const { botId } = answer;
    const sequence = answer.botSequence;
    if (copyOf !== undefined && sequence === undefined) return { kind: "older" };
    // A list covering the creation can already omit a purged copy. No later list is promised.
    const listed = (bot?: { status: string }) =>
      bot === undefined
        ? sequence !== undefined && client.shellSequence >= sequence
        : bot.status !== "creating";
    const bot = await untilBot(client, botId, listed, true);
    if (!bot) return { kind: "unread" };
    if (sequence === undefined) return { kind: "made", botId };
    if (bot.status === "removed" || bot.botSequence !== sequence) return { kind: "removed" };
    return { kind: "made", botId, botSequence: sequence };
  } catch (error) {
    return { kind: error instanceof NotAvailable ? "older" : "unread" };
  }
}

/**
 * The made bot, ready, as a plan the screens open; a refusal or failure sent nothing more. Under a
 * `commandId`, the engine answers a second try with the first one's receipt.
 */
async function sent(
  client: EngineClient,
  kind: "bot.duplicate" | "bot.create",
  payload: Record<string, unknown>,
  plan: { stamp: ReadStamp; sourceId: string; name: string; origin?: "file" },
  commandId: string | undefined,
  whyFailed?: (botId: string) => string | undefined,
): Promise<BotCopyOutcome> {
  let botId: string | null = null;
  // Under an id, a connection that is away ends every wait at once, as no answer: a look finds the
  // bot, and the person can close the dialog.
  const away = new AbortController();
  const stop = client.store.subscribe(({ connection: { status } }) => {
    if (status !== "connected") away.abort();
  });
  try {
    const committed =
      commandId === undefined
        ? await client.command(kind, payload)
        : await client.commandOnce(kind, payload, commandId, away.signal);
    botId = committed.made[0]!;
    await made(client, botId, committed.at, commandId !== undefined);
    if (kind === "bot.duplicate") {
      const sequence = client.bot(botId)?.botSequence;
      if (sequence === undefined || sequence > committed.sequence)
        throw new Error(MADE_THEN_REMOVED);
    }
    return { kind: "made", plan: { ...plan, botId, rows: [] } };
  } catch (error) {
    // Refused, or made and failed: the engine's words. No answer: what became of it is unknown.
    const unknown =
      botId === null ? !(error instanceof EngineRefusal) : error instanceof OutcomeUnknownError;
    if (commandId !== undefined && error instanceof Error && error.message === NOT_CONNECTED)
      return { kind: "not-sent", message: NOT_CONNECTED, why: "offline" };
    if (unknown) return { kind: "unconfirmed", name: plan.name, listed: null, botId };
    if (kind === "bot.duplicate" && error instanceof EngineRefusal && error.reason === BOT_REPLACED)
      return { kind: "not-sent", message: COPY_REPLACED };
    const message = error instanceof Error ? error.message : String(error);
    const why = botId === null ? undefined : whyFailed?.(botId);
    if (why === undefined && commandId !== undefined && message === MADE_THEN_REMOVED) {
      // A copy that failed is gone as one deleted is: the engine still knows which it was.
      const became = await becameOf(client, commandId, plan.sourceId);
      if (became.kind === "refused") return { kind: "not-sent", message: became.message };
      return became.kind === "removed"
        ? { kind: "not-sent", message, why: "removed" }
        : { kind: "unconfirmed", name: plan.name, listed: null, botId };
    }
    return { kind: "not-sent", message: why ?? message };
  } finally {
    stop();
  }
}

export const BOT_COPY_COMMANDS = {
  async readBotCopy(command, { client }) {
    const { botId } = command;
    const source = copyOrigin(client, botId, command.source);
    const bot = client.bot(botId);
    const listed = bot !== undefined && bot.status === "ready";
    const files = {} as Record<InstructionFile, CopySourceFile>;
    let soul: string | null = null;
    for (const name of FILES) {
      const read = listed ? await text(client, botId, name, source) : null;
      if (name === "SOUL.md") soul = read;
      files[name] =
        read === null ? { state: "missing" } : { state: "present", lines: lineCount(read) };
    }
    return {
      stamp: readStamp(client),
      botId,
      name: (bot?.name ?? botId).slice(0, MAX_SHOWN_NAME_CHARS),
      listed,
      picture: typeof bot?.picture === "string",
      label: bot?.label ?? null,
      model: bot?.model == null ? null : `${bot.agent}/${bot.model}`,
      effort: bot?.effort ?? null,
      defaultModel: bot === undefined ? null : defaultModelName(bot.agent),
      defaultEffort: null,
      tools: false,
      skills: false,
      toolsTooLarge: false,
      limitsLeftOut: [],
      files,
      job: jobOf(soul),
      routines: null,
      routinesOmitted: 0,
      route: false,
    };
  },
  async duplicateBot(command, { client }) {
    const { worksOn } = command;
    if (
      !sameRead(client, command.stamp) ||
      !client.canDuplicateOn(worksOn) ||
      (worksOn === undefined ? client.bot(command.botId)?.worksOn != null : !command.source)
    )
      return { kind: "not-sent", message: CHANGED_WHILE_CHOOSING, why: "unsent" };
    const name = copyName(command.name);
    if (name === null)
      return {
        kind: "not-sent",
        message: "The bot needs a name. Nothing was made.",
        why: "unsent",
      };
    const { botId, stamp } = command;
    let copySource: CopyOrigin;
    try {
      copySource = copyOrigin(client, botId, command.source);
    } catch (error) {
      return {
        kind: "not-sent",
        message: error instanceof Error ? error.message : COPY_REPLACED,
        why: "unsent",
      };
    }
    const source = nameOf(client, botId);
    // Why a copy failed comes as it goes, before the shell that drops it.
    const failed = new Map<string, BotPurged["copy"]>();
    const unpurged = client.onBotPurged((purged) => failed.set(purged.botId, purged.copy));
    try {
      const plan = { stamp, sourceId: botId, name };
      return await sent(
        client,
        "bot.duplicate",
        { botId, name, copySource, ...(worksOn && { worksOn }) },
        plan,
        command.commandId ?? (worksOn ? randomId() : undefined),
        (copyId) => {
          const why = failed.get(copyId);
          return why && copyFailed(why, source);
        },
      );
    } finally {
      unpurged();
    }
  },

  async readBotExport(command, { client, policy }) {
    const { botId } = command;
    const source = copyOrigin(client, botId, command.source);
    const bot = client.bot(botId);
    if (bot === undefined || bot.status !== "ready") throw new Error("This bot no longer exists.");
    let picture: BotExportRead["picture"] = null;
    if (typeof bot.picture === "string") {
      const read = (await readForCopy(client, "bot.picture", botId, source)) as PictureRead | null;
      const url = read === null ? null : pictureUrl(read);
      // The engine keeps a larger one than a file holds: the page draws it smaller.
      if (url !== null)
        picture =
          url.length > MAX_BOT_FILE_PICTURE_CHARS
            ? { kind: "large", url }
            : pictureProblem(url) === null
              ? { kind: "inline", url }
              : { kind: "unfit" };
    }
    const files = {} as Record<InstructionFile, ExportFile>;
    let soul: string | null = null;
    for (const name of FILES) {
      const read = await text(client, botId, name, source);
      if (name === "SOUL.md") soul = read;
      files[name] =
        read === null
          ? { state: "missing" }
          : utf8Bytes(read).length > MAX_BOT_FILE_INSTRUCTION_BYTES
            ? { state: "too-large" }
            : { state: "present", text: read, lines: lineCount(read) };
    }
    const result: BotExportRead = {
      stamp: readStamp(client),
      botId,
      name: bot.name,
      label: bot.label,
      picture,
      model: bot.model === null ? null : `${bot.agent}/${bot.model}`,
      // The subscription it runs on is the engine's, never the file's.
      account: null,
      effort: bot.effort,
      // What a bot with no model of its own runs on, as the screens name it.
      defaultModel: defaultModelName(bot.agent),
      files,
      job: jobInFile(soul),
      references: await givenFiles(client, botId, source),
    };
    // A view that takes less goes without a large picture, then gets the files' line counts in
    // place of their text, as on a gateway.
    const max = policy.maxResultChars;
    if (max !== undefined && picture?.kind === "large" && JSON.stringify(result).length > max)
      result.picture = { kind: "unfit", tooLarge: true };
    for (const name of FILES) {
      if (max === undefined || JSON.stringify(result).length <= max) break;
      const file = files[name];
      if (file.state === "present") files[name] = { state: "unshown", lines: file.lines };
    }
    return result;
  },
  async checkBotImport(command, { client }) {
    const choice = importModel(client, command.model, command.effort);
    if (!choice)
      return {
        model: command.model === null ? "none" : "unknown",
        effort: command.effort === null ? "none" : "unknown",
        defaultModel: null,
      };
    const { check, ...runsOn } = choice;
    return { ...check, runsOn };
  },
  async importBot(command, { client, policy }) {
    const notSent = (message: string): BotCopyOutcome => ({
      kind: "not-sent",
      message,
      why: "unsent",
    });
    // The file the viewer attached leaves the store, and is read again here, in its order.
    const bytes = takeFile(policy, command.attachmentId);
    if (bytes === null)
      return notSent("The file is no longer here; choose it again. Nothing was made.");
    if (!sameRead(client, command.stamp)) return notSent(CHANGED_WHILE_CHOOSING);
    const parsed = readBotFile(bytes);
    const reason = parsed.ok ? filesRefused(parsed.file) : parsed.reason;
    if (!parsed.ok || reason !== null)
      return notSent(`Clawtrate can't read this file. ${reason} Nothing in it was used.`);
    const file = parsed.file;
    if (file.references !== undefined && command.references !== true)
      return notSent(GIVEN_FILES_UNSHOWN);
    if (
      file.references !== undefined &&
      (client.state.connection.importFileTarget !== true ||
        (!client.state.connection.givenNames &&
          file.references.some(({ name }) => !PLAIN_GIVEN_NAME.test(name))))
    )
      return notSent(IMPORT_NEEDS_FILE_CHECK);
    const name = copyName(command.name);
    if (name === null) return notSent("The bot needs a name. Nothing was made.");
    // A bot's job is its `SOUL.md`: the file's, when it has one, else the job the review has.
    const given = file.instructions["SOUL.md"];
    const soul = given !== undefined && given.trim() !== "" ? given : undefined;
    const job = soul === undefined ? cleanJob(command.job) : undefined;
    const problem = soul === undefined ? jobProblem(command.job) : null;
    if (problem !== null) return notSent(`${problem} Nothing was made.`);
    const instructions = file.instructions["AGENTS.md"];
    const picture = pictureOf(file.picture);
    if (
      (picture?.bytes.length ?? 0) + onWire(job) + onWire(instructions) + onWire(soul) >
      CONTENT_MAX_BYTES
    )
      return notSent(
        `Clawtrate can't read this file. ${IMPORT_REFUSED.together} Nothing in it was used.`,
      );
    // As the review showed it: a list read again since changes nothing of what was pressed.
    const choice = command.runsOn ?? importModel(client, file.model, file.effort);
    if (!choice || (!command.again && !readyForImport(client, choice.agent)))
      return notSent("The agent isn't ready. Nothing was made.");
    const { agent, model, effort } = choice;
    const commandId = command.commandId ?? (file.references === undefined ? undefined : randomId());
    const outcome = await sent(
      client,
      "bot.create",
      {
        name,
        agent,
        ...(soul === undefined ? { job } : { soul }),
        ...(instructions === undefined ? {} : { instructions }),
        // Cut as the engine would cut it, so what the review says is what is made.
        label: engineLabel(file.label),
        ...(command.permissions === undefined ? {} : { permissions: command.permissions }),
        model,
        effort,
        picture,
      },
      { stamp: command.stamp, sourceId: "file", name, origin: "file" },
      commandId,
    );
    if (outcome.kind !== "made" || file.references === undefined || commandId === undefined)
      return outcome;
    const { stamp, again } = command;
    const { botId } = outcome.plan;
    // The bot of an earlier try may have files by now. An engine that can't tell what became of a
    // request is from before `onlyNew` too.
    const gave =
      again === true
        ? await giveMissing(
            client,
            stamp,
            botId,
            commandId,
            file.references,
            (await becameOf(client, commandId, undefined)).kind !== "made",
          )
        : await give(client, stamp, botId, commandId, file.references);
    return gave.notAdded.length > 0 ? { ...outcome, ...gave } : outcome;
  },
  async readBotMade({ commandId, stamp, copyOf }, { client }) {
    return sameStamp(stamp, gatewayStamp(client.state.connection))
      ? becameOf(client, commandId, copyOf)
      : { kind: "unread" };
  },
  async giveBotFiles({ botId, commandId, stamp, attachmentId }, { client, policy }) {
    const bytes = takeFile(policy, attachmentId);
    const read = bytes === null ? null : readBotFile(bytes);
    if (read?.ok !== true) throw new Error("The file is no longer here; choose it again.");
    return giveMissing(client, stamp, botId, commandId, read.file.references ?? []);
  },
} satisfies Handlers;
