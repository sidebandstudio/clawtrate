// A bot's settings and its own files, as the engine keeps them: its record (`bot.*` commands) and
// its folder (`bot.files`, `bot.file`, `bot.file.write`).
import {
  cleanJob,
  CHANGE_NOT_SAVED,
  COPY_REPLACED,
  COPY_NEEDS_CHECK,
  SKILL_NEEDS_CHECK,
  REFERENCE_NEEDS_CHECK,
  type CopyOrigin,
  type ProjectFolder,
  CHANGED_WHILE_CHOOSING,
  EFFORT_CHANGED_ELSEWHERE,
  JOB_CHANGED,
  isJobDocument,
  MAX_INSTRUCTION_EDIT_BYTES,
  utf8Bytes,
  EDIT_PERSONALITY,
  jobDigest,
  jobProblem,
  randomId,
  MADE_THEN_REMOVED,
  renamedElsewhere,
  gatewayStamp,
  sameStamp,
  sameHello,
  type GatewayStamp,
  type HelloStamp,
  type InstructionFile,
  type InstructionRead,
  type MemoryChange,
  type RememberedEntry,
  type BotChange,
  type BotChanger,
  type DeletedBots,
  type RemovedBots,
  type BotReferences,
  type BotRuns,
  type BotWeek,
  type KeptRules,
  type ReferenceNow,
  type SharedSkill,
  type DeletedSkill,
  MEMORY_FORMAT_UPDATE,
  type MemoryItems,
  type MemoryItemSource,
  type MemoryCut,
  type MemoryFile,
  type TurnContext,
} from "@clawtrate/core";
import {
  BOT_EFFORT_CHANGED,
  BOT_NAME_CHANGED,
  BOT_REPLACED,
  botNotMadeLine,
  CHOICE_REQUIRED,
  isKnown,
  KNOWN_AGENTS,
  REFERENCE_THERE,
  type BotAgent,
  type BotCommands,
  type BotEdit,
  type ShellBot,
} from "@clawtrate/engine/wire";
import { memoryItems } from "@clawtrate/engine/memory-items";
import { joinSkill, splitSkill } from "@clawtrate/engine/skill-file";
import type { EngineClient } from "../client.ts";
import { NotAvailable, OutcomeUnknownError, ReadCutOff } from "../errors.ts";
import { DEFAULT_MODEL } from "../fold/accounts.ts";
import { allowedActions } from "../fold/shell.ts";
import { hiddenIn } from "../fold/record.ts";
import { EngineRefusal, NOT_CONNECTED } from "../requests.ts";
import type { Handlers } from "../session.ts";
import { deletedSkills, ownSkills, sharedSkills } from "./shared-skills.ts";

/** A write refused because the file changed since it was read, in the words screens look for. */
export const CHANGED_SINCE_READ = "This file changed since it was read.";
/** The same, of a bot's settings file whose entries a page lists: it lists them again. */
const FILE_CHANGED = "That file has just changed. This is what's in it now.";
/** The engine's reason for that refusal. */
const STALE = "stale";
/** The engine's refusals of an ask-first tool that name it (its `askRefused` and `checkAskFirst`). */
export const NAMES_A_TOOL =
  / isn't given | can't be held to asking before |^".+" is not a tool a bot can ask about /;
/**
 * For a new memory that an engine from before can't take as typed (#6451): `add`, which puts it on
 * one line and takes one that reads like a note there as saved. So only for plain words on one line,
 * which it keeps as they are, and never for a link or marks, whose loss it wouldn't tell.
 */
const asBefore =
  (text: string, add: () => Promise<unknown>) =>
  (error: unknown): Promise<unknown> => {
    if (!(error instanceof NotAvailable)) throw error;
    const lines = text.split(/\r\n?|\n/).filter((line) => line.trim() !== "");
    const [line = ""] = lines;
    const plain = line === line.replace(/\s+/g, " ") && memoryItems(`- ${line}`)[0]?.text === line;
    if (lines.length > 1 || (line !== "" && !plain)) {
      throw new Error(MEMORY_FORMAT_UPDATE);
    }
    return add();
  };
/** Throws a refusal again: one for a file that changed, in the words screens show. */
const asChanged = (error: unknown): never => {
  throw error instanceof EngineRefusal && error.reason === STALE
    ? new Error(CHANGED_SINCE_READ)
    : error;
};
/** Never retry a checked removal by name on an engine that cannot check it. */
export const skillRemovalRefused = (error: unknown): never => {
  if (error instanceof NotAvailable) {
    throw new Error(SKILL_NEEDS_CHECK);
  }
  return asChanged(error);
};
/** An item as it was listed: the engine changes that very one, in that version of its file, or none. */
const listedAs = ({
  id,
  revision,
  entryId,
}: {
  id: string;
  revision: string;
  entryId?: string;
}) => ({
  ...{ id, revision },
  ...(entryId !== undefined && { entryId }),
});
/** A bot's job is its `SOUL.md`, which ends with a line break. */
const JOB = "SOUL.md";

type BotFile = { text: string; hash: string | null };
type FileEntry = {
  name: string;
  size: number;
  hash: string | null;
  /** Not there from an older engine. */
  changedAt?: number;
} & Pick<MemoryFile, "broughtFrom" | "broughtAt">;

/** The job a `SOUL.md` holds: none without the file, or with only blank text in it. */
const jobOf = ({ text, hash }: BotFile) =>
  hash === null || text.trim() === "" ? null : text.replace(/\n$/, "");

/** Nothing is sent to an engine other than the one the screen was read from. */
export function heldTo(client: EngineClient, stamp: GatewayStamp): void {
  if (!sameStamp(stamp, gatewayStamp(client.state.connection))) {
    throw new Error(CHANGED_WHILE_CHOOSING);
  }
}

/**
 * A read a window asked on one connection (`HelloStamp`) goes on only while that is still the
 * client's: the same engine, target and hello. Another engine at the same address, or the same
 * engine welcomed again, refuses it.
 */
export function heldToHello(
  client: EngineClient,
  stamp: HelloStamp,
  why = CHANGED_WHILE_CHOOSING,
): void {
  if (!sameHello(stamp, client.state.connection)) throw new Error(why);
}

/** The agent kind `provider` names: one this app knows; the engine refuses one it doesn't offer. */
export function agentOf(provider: string): BotAgent {
  if (!isKnown(provider)) throw new Error(`Bots here run on ${KNOWN_AGENTS.join(" or ")}.`);
  return provider;
}

/** No model named: the agent's own default. */
const modelOf = (model: string): string | null =>
  model === "" || model === DEFAULT_MODEL ? null : model;

/** What turns the list `was` into `now`, for the engine to do to the list as it has it. */
const listEdit = (was: readonly string[], now: readonly string[]) => ({
  add: now.filter((each) => !was.includes(each)),
  remove: was.filter((each) => !now.includes(each)),
});
const unchanged = ({ add, remove }: ReturnType<typeof listEdit>) =>
  add.length + remove.length === 0;

/** An account that is no longer listed, or is another agent's. */
export const ACCOUNT_GONE = "That account isn't listed any more.";

/**
 * The agent, and the subscription an account names, as the accounts were last folded; no
 * subscription for none, which is the agent's default.
 */
function runsOn(client: EngineClient, account: string | null, provider: string) {
  const agent = agentOf(provider);
  if (account === null) return { agent };
  const found = client.state.accounts.accounts.find((each) => each.id === account);
  if (found === undefined || found.provider !== agent) throw new Error(ACCOUNT_GONE);
  return { agent, subscription: account.slice(agent.length + 1) };
}

/** A PNG, JPEG or WebP data URL's base64, as the engine takes a picture's bytes. */
export function pictureOf(avatar: string | null): { bytes: string } | null {
  const bytes = avatar?.match(/^data:image\/[a-z]+;base64,([A-Za-z0-9+/]+={0,2})$/)?.[1];
  return bytes === undefined ? null : { bytes };
}

/**
 * Resolves with the bot once the engine's shell shows `done` of it (undefined once it is gone).
 * The connection ending first leaves what happened unknown; with `now`, so does one that is only
 * away, for a caller that can ask again.
 */
export function untilBot(
  client: EngineClient,
  botId: string,
  done: (bot: ShellBot | undefined) => boolean,
  now = false,
  ms?: number,
): Promise<ShellBot | undefined> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      unshell();
      unstate();
    };
    const check = () => {
      const { status } = client.state.connection;
      const ended = status === "error" || status === "disconnected" || status === "idle";
      if (ended || (now && status !== "connected")) {
        stop();
        reject(new OutcomeUnknownError());
      } else if (done(client.bot(botId))) {
        stop();
        resolve(client.bot(botId));
      }
    };
    const unshell = client.onShell(check);
    const unstate = client.store.subscribe(check);
    if (ms !== undefined)
      timer = setTimeout(() => {
        stop();
        resolve(client.bot(botId));
      }, ms);
    check();
  });
}

/**
 * Resolves once the engine has made the bot, or rejects when it failed to or was removed since.
 * `at`, when the engine's receipt says when it made the bot (#4268): then one not listed was
 * deleted for good, and one listed under its id as made at another time is another bot. `now`: as
 * for `untilBot`.
 */
export async function made(
  client: EngineClient,
  botId: string,
  at?: number,
  now = false,
): Promise<void> {
  const other = (bot: ShellBot) => at !== undefined && bot.createdAt !== at;
  const done = (each?: ShellBot) => each?.status !== "creating" || other(each);
  const bot = await untilBot(client, botId, done, now);
  if (bot === undefined ? at !== undefined : bot.status === "removed" || other(bot)) {
    throw new Error(MADE_THEN_REMOVED);
  }
  if (bot?.status !== "ready") {
    throw new Error(bot === undefined ? "The bot was not made." : botNotMadeLine(bot.failure));
  }
}

/** Hold every part of a copy to the original engine and bot, including reads after a wait. */
export function copyOrigin(client: EngineClient, botId: string, source?: CopyOrigin): CopyOrigin {
  const { gatewayId, copySource } = client.state.connection;
  if (!copySource) throw new Error(COPY_NEEDS_CHECK);
  const bot = client.bot(botId);
  if (source && source.gatewayId !== gatewayId) throw new Error(CHANGED_WHILE_CHOOSING);
  if (
    bot?.botSequence === undefined ||
    bot.status === "removed" ||
    (source && (source.createdAt !== bot.createdAt || source.botSequence !== bot.botSequence))
  )
    throw new Error(COPY_REPLACED);
  return { gatewayId, createdAt: bot.createdAt, botSequence: bot.botSequence };
}

export async function readForCopy(
  client: EngineClient,
  kind: string,
  botId: string,
  source: CopyOrigin,
  fields: { name?: string; names?: string[] } = {},
) {
  const copySource = copyOrigin(client, botId, source);
  const read = client.readNow(kind, { botId, copySource, ...fields });
  if (read === null) throw new Error(CHANGED_WHILE_CHOOSING);
  try {
    return await read;
  } catch (error) {
    if (error instanceof EngineRefusal && error.reason === BOT_REPLACED)
      throw new Error(COPY_REPLACED, { cause: error });
    throw error;
  }
}

export const readFile = (client: EngineClient, botId: string, name: string) =>
  client.read("bot.file", { botId, name }) as Promise<BotFile>;

/** Writes a file held to the hash it was read with; a stale write is refused with nothing written. */
async function writeFile(
  client: EngineClient,
  botId: string,
  name: string,
  text: string,
  hash: string | null,
): Promise<"written" | "changed"> {
  try {
    await client.call("bot.file.write", { botId, name, text, hash });
    return "written";
  } catch (error) {
    if (error instanceof EngineRefusal && error.reason === STALE) return "changed";
    throw error;
  }
}

async function instruction(client: EngineClient, botId: string, name: InstructionFile) {
  const { text, hash } = await readFile(client, botId, name);
  const read: InstructionRead = {
    name,
    missing: hash === null,
    hash,
    guide: "",
    text,
    // The engine holds larger files than the editor can send. Keep their full text readable.
    tooLong: utf8Bytes(text).length > MAX_INSTRUCTION_EDIT_BYTES,
    lines: text === "" ? 0 : text.split("\n").length,
    updatedAt: null,
  };
  return read;
}

/** A note in the bot's `memory/` folder, as a gateway lists them: the roots are read on their own. */
const isNote = (name: string) => /^memory\/.+\.md$/i.test(name);

export const BOT_COMMANDS = {
  async previewBotFolder(command, { client }) {
    heldToHello(client, command.stamp);
    const preview = await client.read("bot.folder.preview", { path: command.path });
    heldToHello(client, command.stamp);
    return preview as ProjectFolder;
  },
  async createBot(command, { client }) {
    heldTo(client, command.stamp);
    const payload = {
      name: command.name,
      job: command.job ?? "",
      ...(command.instructions === undefined ? {} : { instructions: command.instructions }),
      ...runsOn(client, command.account, command.provider),
      model: modelOf(command.model),
      effort: command.effort,
      picture: pictureOf(command.avatar),
      ...(command.permissions === undefined ? {} : { permissions: command.permissions }),
      ...(command.proposal === undefined ? {} : { proposal: command.proposal }),
      ...(command.reviewed === undefined ? {} : { reviewed: command.reviewed }),
    };
    // Under the Create's own id (#3734), the engine answers a second try with the first one's
    // receipt: the bot it made, or its refusal.
    const { made: ids, at } =
      command.commandId === undefined
        ? await client.command("bot.create", payload)
        : await client.commandOnce("bot.create", payload, command.commandId);
    const botId = ids[0]!;
    // The reservation survives a failed folder write or a lost connection while waiting for it.
    await made(client, botId, at).catch((error: Error) => {
      throw Object.assign(error, { made: ids });
    });
    const createdAt = client.bot(botId)?.createdAt;
    return { botId, missing: [], ...(createdAt === undefined ? {} : { createdAt }) };
  },
  /** Held to `seen`, the name the field opened on; a second Enter sends the name it was shown. */
  async renameBot(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, name, seen } = command;
    // Refused here too, as last read: an engine from before `was` renames whatever the name is now.
    const renamedSince = () => {
      const now = client.bot(botId)?.name;
      if (now !== undefined && now !== seen) throw new Error(renamedElsewhere(seen, now));
    };
    renamedSince();
    await client.command("bot.rename", { botId, name, was: seen }).catch((error: unknown) => {
      // The shell that says the new name came before the engine's refusal.
      if (error instanceof EngineRefusal && error.reason === BOT_NAME_CHANGED) renamedSince();
      throw error;
    });
  },
  async setBotModel(command, { client }) {
    heldTo(client, command.stamp);
    // A new effort can arrive after the menu was drawn. Older menus didn't send what they showed.
    const { botId, effort, shownEffort = client.bot(botId)?.effort } = command;
    const changed = shownEffort === effort ? {} : { effort };
    await client.command("bot.update", { botId, model: modelOf(command.model), ...changed });
  },
  async setBotEffort(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, effort, shownEffort } = command;
    // Held to the effort the menu showed, as the engine has it: one chosen since stays.
    await client
      .command("bot.update", { botId, effort, effortWas: shownEffort })
      .catch((error: unknown) => {
        if (error instanceof EngineRefusal && error.reason === BOT_EFFORT_CHANGED)
          throw new Error(EFFORT_CHANGED_ELSEWHERE);
        throw error;
      });
  },
  async setBotComputer(command, { client }) {
    heldTo(client, command.stamp);
    await client.call("computer.set", { botId: command.botId, on: command.on });
  },
  async endTaskMac(command, { client }) {
    heldTo(client, command.stamp);
    // An engine from before it can end only all of a bot's at once.
    if (client.state.connection.macTaskAccess !== true) throw new NotAvailable();
    // The task need not be open here.
    await client.call("computer.task.end", { taskId: command.key });
  },
  async setBotMacLevel(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, level } = command;
    // An engine from before the choice names no level, and doesn't know the call.
    if (client.bot(botId)?.macLevel === undefined) throw new NotAvailable();
    await client.call("computer.level", { botId, level });
  },
  async setBotUsesProfile(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("bot.update", { botId: command.botId, usesProfile: command.on });
  },
  async setBotRules(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, rules, seen, unask = [] } = command;
    // From what the person saw: another device's change may have come since.
    const was = seen === undefined ? client.bot(botId)?.rules : seen;
    const { writeOnly } = rules ?? {};
    const deny = listEdit(was?.deny ?? [], rules?.deny ?? []);
    const filesChanged = JSON.stringify(writeOnly) !== JSON.stringify(was?.writeOnly);
    if (seen !== undefined && unchanged(deny) && !filesChanged && unask.length === 0) return;
    if (client.state.connection.botEdits !== true)
      return void (await client.command("bot.update", { botId, rules }));
    const edit: BotEdit = {
      rules: { ...deny, ...(filesChanged && { writeOnly: writeOnly ?? null }) },
      ...(unask.length > 0 && { askFirst: { remove: unask } }),
    };
    await client.command("bot.update", { botId, edit });
  },
  async setBotAskFirst(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, add, remove } = command;
    // An engine that keeps the list takes it as an edit, so what another device changed stays.
    const edit: BotEdit = { askFirst: { add, remove } };
    await client.command("bot.update", { botId, edit }).catch((error: unknown) => {
      if (!(error instanceof EngineRefusal)) throw error;
      // The engine names a tool as an agent calls it; the page never does.
      throw NAMES_A_TOOL.test(error.reason) ? new Error(CHANGE_NOT_SAVED) : error;
    });
  },
  async removeAllowedAction(command, { client }) {
    heldTo(client, command.stamp);
    const { botId } = command;
    const pressed = JSON.stringify(command.action);
    // The page shows this device's own credential hidden: the engine is sent what it keeps, every
    // action that reads as the one pressed, so the bot asks again for all the person sees in it.
    const listed = client.bot(botId);
    const actions = listed && allowedActions(listed);
    const kept = (actions ?? []).filter(
      (each) => JSON.stringify(hiddenIn(each, client.hideOwn)) === pressed,
    );
    const remove = kept.length > 0 ? kept : [command.action];
    if (client.state.connection.botEdits === true) {
      // Each always with where it was given, so it never means the same action given elsewhere.
      const edit: BotEdit = {
        allowed: { remove: remove.map((each) => ({ ...each, on: each.on ?? null })) },
      };
      return void (await client.command("bot.update", { botId, edit }));
    }
    const bot = client.bot(botId);
    if (bot === undefined) throw new Error("This bot no longer exists.");
    const gone = new Set(remove.map((each) => JSON.stringify(each)));
    const allowed = (bot.allowed ?? []).filter((each) => !gone.has(JSON.stringify(each)));
    await client.command("bot.update", { botId, allowed });
  },
  async listKeptRules({ botId }, { client }) {
    const kept = await client.read("bot.kept-always", { botId });
    return hiddenIn(kept, client.hideOwn) as KeptRules | null;
  },
  async removeKeptRule(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, index, hash } = command;
    try {
      const left = await client.call("bot.kept-always.remove", { botId, index, hash });
      return hiddenIn(left, client.hideOwn) as unknown as KeptRules | null;
    } catch (error) {
      if (!(error instanceof EngineRefusal)) throw error;
      const line = error.reason === STALE ? FILE_CHANGED : CHANGE_NOT_SAVED;
      throw new Error(line, { cause: error });
    }
  },
  async setBotPermissions(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, permissions, createdAt } = command;
    const bot = client.bot(botId);
    if (bot === undefined) throw new Error("This bot no longer exists.");
    if (createdAt !== undefined && bot.createdAt !== createdAt)
      throw new Error(CHANGED_WHILE_CHOOSING);
    // Nothing changed: nothing is written.
    if (bot.permissions === permissions) return;
    // The engine checks it again, for a bot replaced while this was on its way.
    const held = createdAt === undefined ? {} : { madeAt: createdAt };
    await client.command("bot.update", { botId, permissions, ...held }).catch((error: unknown) => {
      if (error instanceof EngineRefusal && error.reason === BOT_REPLACED)
        throw new Error(CHANGED_WHILE_CHOOSING);
      throw error;
    });
  },
  async setBotRunLimit(command, { client }) {
    heldTo(client, command.stamp);
    await client.command("bot.update", { botId: command.botId, runsADay: command.runsADay });
  },
  async readBotRuns(command, { client }) {
    heldTo(client, command.stamp);
    return (await client.read("bot.runs", { botId: command.botId })) as BotRuns;
  },
  async setBotWeekLimit(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, limit: weekLimit, until, createdAt } = command;
    await client.command("bot.update", {
      botId,
      weekLimit,
      ...(createdAt !== undefined && { madeAt: createdAt }),
      ...(until !== undefined && { weekLimitUntil: until }),
    });
  },
  async readBotWeek(command, { client }) {
    heldTo(client, command.stamp);
    return (await client.read("bot.week", { botId: command.botId })) as BotWeek;
  },
  async setBotClosedTo(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, closedTo, seen } = command;
    // From what the person saw: another device's change may have come since.
    const was = (seen === undefined ? client.bot(botId)?.closedTo : seen) ?? [];
    // "Every bot", "No bot" and a list made from "No bot" are the whole choice, never an edit of one.
    if (closedTo === null || closedTo === "all" || was === "all")
      return void (await client.command("bot.update", { botId, closedTo }));
    const change = listEdit(was, closedTo);
    if (seen !== undefined && unchanged(change)) return;
    if (client.state.connection.botEdits !== true)
      return void (await client.command("bot.update", { botId, closedTo }));
    const edit: BotEdit = { closedTo: change };
    await client.command("bot.update", { botId, edit });
  },
  async changeBotAccount(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, effort, withoutAsking } = command;
    const on = runsOn(client, command.account, command.provider);
    const model = modelOf(command.model);
    // With none named, the engine starts the bot on the subscription's own (#2988), as it needs one.
    // A bot that had none on that agent already gets none there: the person chooses (#6462).
    const starts = model === null && CHOICE_REQUIRED[on.agent];
    await client.command("bot.update", {
      ...{ botId, ...on, effort },
      ...(!starts && { model }),
      ...(command.reviewed === undefined ? {} : { reviewed: command.reviewed }),
      ...(withoutAsking !== undefined && { withoutAsking }),
    });
  },

  async moveBot(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, worksOn, account, withoutAsking } = command;
    const { subscription } = runsOn(client, account, account.split(":")[0]!);
    await client.command("bot.relocate", {
      ...{ botId, worksOn, subscription },
      ...(withoutAsking !== undefined && { withoutAsking }),
    });
  },

  async readBotInstructions(command, { client }) {
    heldTo(client, command.stamp);
    return [
      await instruction(client, command.botId, "AGENTS.md"),
      await instruction(client, command.botId, "SOUL.md"),
    ];
  },
  async writeBotInstruction(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, name, content, expectedHash } = command;
    const outcome = await writeFile(client, botId, name, content, expectedHash);
    const file = await instruction(client, botId, name);
    // Another writer can get there between the write and this read. The engine strips a leading BOM.
    if (outcome === "changed" || file.missing || file.text !== content.replace(/^\ufeff/, ""))
      return { outcome: "changed", file };
    return { outcome, file, at: Date.now() };
  },

  async listMemory(command, { client }) {
    const { files } = (await client.read("bot.files", { botId: command.botId })) as {
      files: FileEntry[];
    };
    const memory: MemoryFile[] = files
      .filter((file) => isNote(file.name))
      .map(({ name, hash, changedAt, broughtFrom, broughtAt }) => ({
        ...{ path: name, hash, modifiedAt: changedAt ?? null },
        ...(broughtFrom !== undefined && { broughtFrom }),
        ...(broughtAt !== undefined && { broughtAt }),
      }));
    return { files: memory, notesError: null, truncated: false };
  },
  async listMemoryItems(command, { client }) {
    const {
      items,
      unread = [],
      importNotes,
      shareTeams,
      missingShares,
    } = (await client.read("bot.memory", {
      botId: command.botId,
      importNotes: true,
    })) as MemoryItems;
    return {
      items,
      unread,
      ...(importNotes && { importNotes }),
      ...(shareTeams && { shareTeams }),
      ...(missingShares && { missingShares }),
    };
  },
  async importMemoryNotes({ botId, notes, stamp }, { client }) {
    heldTo(client, stamp);
    return (await client.call("bot.memory.import", { botId, notes })) as {
      undo: string;
      count: number;
    };
  },
  async undoMemoryImport({ botId, undo, stamp }, { client }) {
    heldTo(client, stamp);
    return (await client.call("bot.memory.undo-import", { botId, undo })) as { removed: number };
  },
  async shareMemoryItem(command, { client }) {
    heldTo(client, command.stamp);
    await client
      .call("bot.memory.share", {
        botId: command.botId,
        teamId: command.teamId,
        ...listedAs(command),
      })
      .catch(asChanged);
  },
  async unshareMemoryItem({ teamId, entryId, stamp }, { client }) {
    heldTo(client, stamp);
    await client.call("bot.memory.unshare", { teamId, entryId });
  },
  async readTurnContext(command, { client }) {
    return (await client.read("task.context", { botId: command.botId })) as TurnContext;
  },
  async changeMemoryItem(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, id, text } = command;
    await client.call("bot.memory.item", { botId, id, text });
  },
  async readMemoryItemSource(command, { client }) {
    heldTo(client, command.stamp);
    const { botId } = command;
    const item = listedAs(command);
    return (await (botId === null
      ? client.read("profile.memory.source", item)
      : client.read("bot.memory.source", { botId, ...item }))) as MemoryItemSource;
  },
  async editMemoryItemSource(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, text } = command;
    const item = listedAs(command);
    // Calls of their own, which an engine from before refuses: it would ignore the revision.
    await (
      botId === null
        ? client.call("profile.memory.edit", { ...item, text })
        : client.call("bot.memory.edit", { botId, ...item, text })
    ).catch(asChanged);
  },
  async removeMemoryItem(command, { client }) {
    heldTo(client, command.stamp);
    const { botId } = command;
    const item = listedAs(command);
    const removal =
      botId === null
        ? client.call("profile.memory.remove", item)
        : client.call("bot.memory.remove", { botId, ...item });
    return (await removal.catch(asChanged)) as MemoryCut;
  },
  async putMemoryItemBack(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, undo, text } = command;
    await (
      botId === null
        ? client.call("profile.memory.put-back", { undo, text })
        : client.call("bot.memory.put-back", { botId, undo, text })
    ).catch(asChanged);
  },
  async undoForgottenMemory(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, turnId, itemId, text } = command;
    await client.call("bot.memory.restore", { botId, turnId, itemId, text }).catch(asChanged);
  },
  async readMemoryChange(command, { client }) {
    const { botId, turnId, itemId, text } = command;
    return (await client.read("bot.memory.change", {
      botId,
      turnId,
      itemId,
      text,
    })) as MemoryChange;
  },
  async readRememberedEntry({ botId, turnId, itemId }, { client }) {
    const call = { botId, turnId, itemId };
    return (await client.read("bot.memory.remembered", call)) as RememberedEntry;
  },
  async undoMemoryChange(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, turnId, itemId, text } = command;
    const revert = { botId, turnId, itemId, text };
    await client.call("bot.memory.revert", revert).catch((error: unknown) => {
      throw error instanceof EngineRefusal && error.reason === STALE
        ? new Error(CHANGED_SINCE_READ)
        : error;
    });
  },
  async addMemoryItem(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, scope, taskId, text, from, typed } = command;
    const item = { botId, scope, text, ...(taskId === undefined ? {} : { taskId }) };
    const add = () =>
      client.call("bot.memory.add", { ...item, ...(from === undefined ? {} : { from }) });
    await (typed ? client.call("bot.memory.write", item).catch(asBefore(text, add)) : add());
  },
  async listProfileItems(_command, { client }) {
    return (await client.read("profile.memory", {})) as MemoryItems;
  },
  async changeProfileItem(command, { client }) {
    heldTo(client, command.stamp);
    const { id, text } = command;
    await client.call("profile.memory.item", { id, text });
  },
  async addProfileItem(command, { client }) {
    heldTo(client, command.stamp);
    const { text, typed } = command;
    const add = () => client.call("profile.memory.add", { text });
    await (typed
      ? client.call("profile.memory.write", { text }).catch(asBefore(text, add))
      : add());
  },
  // What a person gave the bot (#3857): its `references/` files, and what it remembers or follows
  // from one.
  async listBotReferences(command, { client }) {
    return (await client.read("bot.references", { botId: command.botId })) as BotReferences;
  },
  async checkBotReferences(command, { client }) {
    const { botId, names } = command;
    const read = command.source
      ? readForCopy(client, "bot.references.check", botId, command.source, { names })
      : client.read("bot.references.check", { botId, names });
    return (await read) as { files: ReferenceNow[] };
  },
  async readBotReference(command, { client }) {
    const { botId, name } = command;
    const read = command.source
      ? readForCopy(client, "bot.reference", botId, command.source, { name })
      : client.read("bot.reference", { botId, name });
    return (await read) as { name: string; text: string };
  },
  async addBotReference(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, name, text } = command;
    // As on a retried import, an engine from before bot.created ignores onlyNew. Check
    // on this connection before giving it any text, even when the list says the file is missing.
    const hello = client.state.connection.hello;
    try {
      const read = client.readNow("bot.created", { commandId: randomId() });
      if (!read) throw new Error(NOT_CONNECTED);
      await read;
    } catch (error) {
      if (error instanceof ReadCutOff) throw new Error(NOT_CONNECTED, { cause: error });
      if (error instanceof NotAvailable)
        throw new Error(REFERENCE_NEEDS_CHECK, {
          cause: error,
        });
      throw error;
    }
    heldToHello(client, { ...command.stamp, hello });
    try {
      await client.call("bot.reference.add", { botId, name, text, onlyNew: true });
    } catch (error) {
      if (error instanceof EngineRefusal && error.reason === REFERENCE_THERE)
        throw new Error(`This bot already has a file named ${name}. Give yours another name.`, {
          cause: error,
        });
      throw error;
    }
  },
  async removeBotReference(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, name, listed } = command;
    await client.call("bot.reference.remove", {
      botId,
      name,
      ...(listed === undefined ? {} : { listed }),
    });
  },
  async readBotChanges({ botId }, { client }) {
    return (await client.read("bot.changes", { botId })) as BotChange[];
  },
  async listBotChangers(_command, { client }) {
    return (await client.read("bots.changers", {})) as BotChanger[];
  },
  async listDeletedBots(_command, { client }) {
    try {
      return (await client.read("bots.deleted", {})) as DeletedBots;
    } catch (error) {
      // An engine from before keeps none.
      if (error instanceof NotAvailable) return { bots: [] };
      throw error;
    }
  },
  async listRemovedBots(_command, { client }) {
    return (await client.read("bots.removed", {})) as RemovedBots;
  },
  async deletedBotsSaid({ ids }, { client }) {
    await client.call("bots.deleted.said", { ids });
  },
  // The bot's own skills from its folder: one in `skills/`, or one its agent wrote where its program
  // looks (`.claude/skills`, `.agents/skills`), which only the agent changes.
  async listBotSkills(command, { client }) {
    const { botId } = command;
    const { library } = client.state.connection;
    const [{ files }, { commands, at }, shared, deleted, its] = (await Promise.all([
      client.read("bot.files", { botId }),
      client.read("bot.commands", { botId }),
      // Beside the list, which is shown without them when they can't be read.
      library ? sharedSkills(client, botId).catch(() => null) : null,
      library ? deletedSkills(client, botId).catch(() => []) : [],
      library ? ownSkills(client, botId).catch(() => null) : null,
    ])) as [
      { files: FileEntry[] },
      BotCommands,
      SharedSkill[] | null,
      DeletedSkill[],
      Awaited<ReturnType<typeof ownSkills>> | null,
    ];
    const left = [...(shared ?? []), ...deleted].flatMap(({ name, bots }) => {
      const bot = bots?.find((each) => each.botId === botId);
      return bot?.left === undefined ? [] : [{ name: bot.copyName ?? name, why: bot.left }];
    });
    const own = new Map<string, boolean>();
    for (const { name } of files) {
      const found = /^(skills|\.claude\/skills|\.agents\/skills)\/([^/]+)\/SKILL\.md$/.exec(name);
      if (found && !own.has(found[2]!)) own.set(found[2]!, found[1] === "skills");
    }
    const agent =
      at === null
        ? null
        : commands
            .filter((each) => each.kind === "skill" && each.source !== "bot" && !own.has(each.name))
            .map(({ name, description }) => ({ name, description: description ?? null }));
    // Its copy of a shared skill is in its folder too, and none of its own.
    const isCopy = (name: string) => its?.own.every((each) => each.name !== name) === true;
    const descriptions = new Map(
      commands.filter((each) => each.kind === "skill").map((each) => [each.name, each.description]),
    );
    const found = [...own].map(([name, editable]) => ({
      ...{ name, editable },
      ...(descriptions.get(name) && { description: descriptions.get(name)! }),
      ...(isCopy(name) && { shared: true as const }),
    }));
    return {
      ...{ own: found, agent },
      ...(shared && {
        standings: shared.flatMap(({ id, bots }) => bots.map((each) => ({ ...each, skillId: id }))),
      }),
      ...(left.length > 0 && { left }),
      ...(its?.waiting && { waiting: its.waiting }),
    };
  },
  async listUnusedSkills(command, { client }) {
    return (await client.read("bot.skills.unused", { botId: command.botId })) as {
      names: string[];
    };
  },
  async readBotSkill(command, { client }) {
    const { name, text, hash, file, made } = (await client.read("bot.skill", {
      botId: command.botId,
      name: command.name,
    })) as { name: string; text: string; hash: string; file: string; made?: string };
    const { description, body } = splitSkill(text);
    return {
      ...{ name, description, text: body, hash, editable: file.startsWith("skills/") },
      ...(made !== undefined && { made }),
    };
  },
  async addBotSkill(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, name, description, text, from } = command;
    await client.call("bot.skill.add", {
      botId,
      name,
      description,
      text,
      ...(from === undefined ? {} : { from }),
    });
  },
  async saveBotSkill(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, name, description, text, hash, made } = command;
    const path = `skills/${name}/SKILL.md`;
    // The rest of its front matter, as it was when the page read it: the write is held to that hash.
    const now = await readFile(client, botId, path);
    if (now.hash !== hash) throw new Error(CHANGED_SINCE_READ);
    const whole = joinSkill(now.text, name, { description, body: text });
    const written = await client
      .call("bot.file.write", {
        botId,
        name: path,
        text: whole,
        hash,
        ...(made !== undefined && { skillMade: made }),
      })
      .catch(asChanged);
    if (
      written &&
      typeof written === "object" &&
      "hash" in written &&
      typeof written.hash === "string"
    )
      return { hash: written.hash };
  },
  async removeBotSkill(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, name, hash, made } = command;
    const remove =
      hash === undefined
        ? client.call("bot.skill.remove", { botId, name })
        : client.call("bot.skill.remove-checked", {
            botId,
            name,
            hash,
            ...(made !== undefined && { made }),
          });
    return (await remove.catch(skillRemovalRefused)) as { archived: string; keptOther?: true };
  },
  async restoreBotSkill(command, { client }) {
    heldTo(client, command.stamp);
    const { botId, archived } = command;
    await client.call("bot.skill.undo", { botId, archived });
  },
  async readMemory(command, { client }) {
    const { text, hash } = await readFile(client, command.botId, command.path);
    return { path: command.path, hash, modifiedAt: null, content: text };
  },
  async writeMemory(command, { client }) {
    heldTo(client, command.stamp);
    if (command.content === null) throw new Error("A memory file can only be edited here.");
    const { botId, path, content, expectedHash } = command;
    if ((await writeFile(client, botId, path, content, expectedHash)) === "changed") {
      throw new Error(CHANGED_SINCE_READ);
    }
  },

  async readBotJob(command, { client }) {
    return {
      job: jobOf(await readFile(client, command.botId, JOB)),
      stamp: gatewayStamp(client.state.connection),
    };
  },
  async setBotJob(command, { client }) {
    heldTo(client, command.stamp);
    const problem = jobProblem(command.job);
    if (problem !== null) throw new Error(problem);
    const job = cleanJob(command.job);
    const file = await readFile(client, command.botId, JOB);
    const current = jobOf(file);
    // `expected` is the digest of what the job's field opened with.
    if (command.expected !== undefined && jobDigest(current) !== command.expected) {
      throw new Error(JOB_CHANGED);
    }
    if (isJobDocument(current)) throw new Error(EDIT_PERSONALITY);
    if ((await writeFile(client, command.botId, JOB, `${job}\n`, file.hash)) === "changed") {
      throw new Error(JOB_CHANGED);
    }
    return { job };
  },
} satisfies Handlers;
