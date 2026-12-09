// Duplicating, exporting and importing a bot on the engine, in the shapes the gateway's screens
// read. A copy is one `bot.duplicate`, which takes the source's files and settings itself; an
// import is one `bot.create` with the file's instructions and soul. Export reads only.
import {
  cleanJob,
  copyName,
  fromBase64,
  gatewayStamp,
  GATEWAY_CHANGED_MESSAGE,
  MAX_BOT_FILE_INSTRUCTION_BYTES,
  MAX_SHOWN_NAME_CHARS,
  megabytes,
  NEEDS_A_JOB,
  pictureProblem,
  readBotFile,
  sameStamp,
  utf8Bytes,
  type BotCopyOutcome,
  type BotExportRead,
  type BotFile,
  type CopySourceFile,
  type ExportFile,
  type ImportModelCheck,
  type InstructionFile,
  type ReadStamp,
} from "@clawtrate/core";
import { AGENTS, type BotAgent } from "@clawtrate/engine/wire";
import type { EngineClient } from "../client.ts";
import { OutcomeUnknownError } from "../errors.ts";
import { defaultModelName } from "../fold/accounts.ts";
import { pictureUrl, type PictureRead } from "../pictures.ts";
import { EngineRefusal } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { made, pictureOf, readFile } from "./bots.ts";

// The engine's bounds on a new bot's files (`INSTRUCTIONS_MAX_BYTES`, `SOUL_MAX_BYTES`,
// `BOT_CREATE_CONTENT_MAX_BYTES`), which `@clawtrate/engine/wire` doesn't export: a command past
// them would be past the engine's frame, so it is refused here, before anything is sent.
const FILE_MAX_BYTES = 1024 * 1024;
const CONTENT_MAX_BYTES = 3 * 1024 * 1024;
/** What the engine refuses in a new bot's files, as it does (`checkInstructions`). */
// eslint-disable-next-line no-control-regex
const NOT_IN_FILES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
/** The engine's own words for each file holding one, and for too much together. */
const CONTROL_REFUSED: Record<InstructionFile, string> = {
  "AGENTS.md":
    "A bot's instructions cannot hold a control character other than a tab or a line break.",
  "SOUL.md": "A bot's soul cannot hold a control character other than a tab or a line break.",
};
const TOO_LARGE_TOGETHER = "The picture, job, instructions and soul are too large together.";

const FILES: InstructionFile[] = ["AGENTS.md", "SOUL.md"];
const lineCount = (text: string) => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);
/** A bot's job is its `SOUL.md`, as a job is kept: one paragraph; null when there is none. */
const jobOf = (soul: string | null) => (soul === null ? null : cleanJob(soul) || null);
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
async function text(client: EngineClient, botId: string, name: InstructionFile) {
  const { text, hash } = await readFile(client, botId, name);
  return hash === null ? null : text;
}

/**
 * Which agent an imported bot runs on, and its model and effort as the agent's models list them:
 * the file's provider when it is an agent here, else the first subscription's agent.
 */
function importModel(client: EngineClient, model: string | null, effort: string | null) {
  const [provider, id] =
    model === null ? [] : [model.slice(0, model.indexOf("/")), model.slice(model.indexOf("/") + 1)];
  const named = AGENTS.find((each) => each === provider);
  const agent: BotAgent = named ?? client.subscriptions()?.[0]?.agent ?? AGENTS[0];
  const row =
    named === undefined
      ? undefined
      : client.state.accounts.models.find((each) => each.provider === agent && each.id === id);
  const check: ImportModelCheck = {
    model: model === null ? "none" : row === undefined ? "unlisted" : "listed",
    effort:
      effort === null
        ? "none"
        : row === undefined
          ? "refused"
          : row.levels.length === 0
            ? "unknown"
            : row.levels.includes(effort)
              ? "offered"
              : "refused",
    defaultModel: defaultModelName(agent),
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
    if (utf8Bytes(content).length > FILE_MAX_BYTES)
      return `Its ${name} is larger than ${megabytes(FILE_MAX_BYTES)}.`;
    if (NOT_IN_FILES.test(content)) return CONTROL_REFUSED[name];
  }
  return null;
}

/** The made bot, ready, as a plan the screens open; a refusal or failure sent nothing more. */
async function sent(
  client: EngineClient,
  kind: "bot.duplicate" | "bot.create",
  payload: Record<string, unknown>,
  plan: { stamp: ReadStamp; sourceId: string; name: string; origin?: "file" },
): Promise<BotCopyOutcome> {
  let botId: string | null = null;
  try {
    botId = (await client.command(kind, payload)).made[0]!;
    await made(client, botId);
    return { kind: "made", plan: { ...plan, botId, rows: [] } };
  } catch (error) {
    // Refused, or made and failed: the engine's words. No answer: what became of it is unknown.
    const unknown =
      botId === null ? !(error instanceof EngineRefusal) : error instanceof OutcomeUnknownError;
    if (unknown) return { kind: "unconfirmed", name: plan.name, listed: null, botId };
    return { kind: "not-sent", message: error instanceof Error ? error.message : String(error) };
  }
}

export const BOT_COPY_COMMANDS = {
  async readBotCopy(command, { client }) {
    const { botId } = command;
    const bot = client.bot(botId);
    const listed = bot !== undefined && bot.status === "ready";
    const files = {} as Record<InstructionFile, CopySourceFile>;
    let soul: string | null = null;
    for (const name of FILES) {
      const read = listed ? await text(client, botId, name) : null;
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
    if (!sameRead(client, command.stamp))
      return { kind: "not-sent", message: GATEWAY_CHANGED_MESSAGE };
    const name = copyName(command.name);
    if (name === null)
      return { kind: "not-sent", message: "The bot needs a name. Nothing was made." };
    const { botId, stamp } = command;
    return sent(client, "bot.duplicate", { botId, name }, { stamp, sourceId: botId, name });
  },

  async readBotExport(command, { client, policy }) {
    const { botId } = command;
    const bot = client.bot(botId);
    if (bot === undefined || bot.status !== "ready") throw new Error("This bot no longer exists.");
    let picture: BotExportRead["picture"] = null;
    if (typeof bot.picture === "string") {
      const read = (await client.read("bot.picture", { botId })) as PictureRead | null;
      const url = read === null ? null : pictureUrl(read);
      if (url !== null)
        picture = pictureProblem(url) === null ? { kind: "inline", url } : { kind: "unfit" };
    }
    const files = {} as Record<InstructionFile, ExportFile>;
    let soul: string | null = null;
    for (const name of FILES) {
      const read = await text(client, botId, name);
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
      files,
      job: jobOf(soul),
    };
    // A view that takes less gets the files' line counts in place of their text, as on a gateway.
    const max = policy.maxResultChars;
    for (const name of FILES) {
      if (max === undefined || JSON.stringify(result).length <= max) break;
      const file = files[name];
      if (file.state === "present") files[name] = { state: "unshown", lines: file.lines };
    }
    return result;
  },
  async checkBotImport(command, { client }) {
    return importModel(client, command.model, command.effort).check;
  },
  async importBot(command, { client, policy }) {
    const notSent = (message: string): BotCopyOutcome => ({ kind: "not-sent", message });
    // The file the viewer attached leaves the store, and is read again here, in its order.
    let bytes: Uint8Array | null = null;
    try {
      const taken = policy.attachments?.take([command.attachmentId]).attachments[0];
      bytes = taken ? fromBase64(taken.content) : null;
    } catch {
      bytes = null;
    }
    if (bytes === null)
      return notSent("The file is no longer here; choose it again. Nothing was made.");
    if (!sameRead(client, command.stamp)) return notSent(GATEWAY_CHANGED_MESSAGE);
    const parsed = readBotFile(bytes);
    const reason = parsed.ok ? filesRefused(parsed.file) : parsed.reason;
    if (!parsed.ok || reason !== null)
      return notSent(`Clawtrate can't read this file. ${reason} Nothing in it was used.`);
    const file = parsed.file;
    const name = copyName(command.name);
    if (name === null) return notSent("The bot needs a name. Nothing was made.");
    // A bot's job is its `SOUL.md`: the file's, when it has one, else the job the review has.
    const given = file.instructions["SOUL.md"];
    const soul = given !== undefined && given.trim() !== "" ? given : undefined;
    const job = soul === undefined ? cleanJob(command.job) : undefined;
    if (job === "") return notSent(`${NEEDS_A_JOB} Nothing was made.`);
    const instructions = file.instructions["AGENTS.md"];
    const picture = pictureOf(file.picture);
    if (
      (picture?.bytes.length ?? 0) + onWire(job) + onWire(instructions) + onWire(soul) >
      CONTENT_MAX_BYTES
    )
      return notSent(
        `Clawtrate can't read this file. ${TOO_LARGE_TOGETHER} Nothing in it was used.`,
      );
    const { agent, model, effort } = importModel(client, file.model, file.effort);
    return sent(
      client,
      "bot.create",
      {
        name,
        agent,
        ...(soul === undefined ? { job } : { soul }),
        ...(instructions === undefined ? {} : { instructions }),
        label: file.label,
        model,
        effort,
        picture,
      },
      { stamp: command.stamp, sourceId: "file", name, origin: "file" },
    );
  },
} satisfies Handlers;
