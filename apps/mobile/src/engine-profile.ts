// The bot profile's reads on the engine, answered from what its client already holds (the bot as
// the shell carries it, the folded models of the subscription it runs on) and from the engine's
// own reads of the bot's instruction files (`bot.file`), of what its agent offers by name
// (`bot.commands`) and of a skill in the bot's own folder (`bot.skill`), whose card is its text.
// The agent's own skills have no text here. What the engine doesn't give of a skill (on or off, a
// path) is left out, never made up.
import {
  gatewayStamp,
  INSTRUCTION_FILES,
  modelsThere,
  sameStamp,
  withModelsOf,
  type AccountsState,
  type CatalogModel,
  type FastMode,
  type GatewayStamp,
  type InstructionFile,
  type ModelRef,
} from "@clawtrate/core";
import { AGENT_NAMES, DEFAULT_MODEL, type EngineClient } from "@clawtrate/engine-client";

/** A text as the profile shows it: cut at its bound, and saying so. */
export type Shown = { text: string; cut: boolean };

type SkillRow = {
  key: string;
  name: Shown;
  description: Shown;
  enabled: boolean | null;
  hasCard: boolean;
  shared?: boolean;
  path: string | null;
};

export type ProfileReads = {
  refreshProfileBot(
    botId: string,
    stamp: GatewayStamp,
    purpose?: "display" | "edit",
  ): Promise<void>;
  readProfileSettings(
    botId: string,
    stamp: GatewayStamp,
  ): Promise<{
    model: Shown;
    hasOwnModel: boolean;
    fast: FastMode | null;
    gatewayFast: FastMode | null;
    effort: Shown;
  }>;
  readProfileInstruction(
    botId: string,
    stamp: GatewayStamp,
    name: InstructionFile,
  ): Promise<Shown | null>;
  readProfileSkills(
    botId: string,
    stamp: GatewayStamp,
  ): Promise<{ rows: SkillRow[]; truncated: boolean }>;
  readProfileSkillCard(botId: string, stamp: GatewayStamp, key: string): Promise<Shown>;
  readProfileModel(botId: string, stamp: GatewayStamp, ref: ModelRef): Promise<CatalogModel | null>;
};

/** The longest instruction text the profile shows, as a gateway's read is cut. */
const TEXT_MAX = 64 * 1024;

function shown(text: string, max = TEXT_MAX) {
  if (text.length <= max) return { text, cut: false };
  // Never half a character.
  const end = /[\uD800-\uDBFF]/u.test(text[max - 1]!) ? max - 1 : max;
  return { text: text.slice(0, end), cut: true };
}

type Skill = { name: string; kind: string; description?: string; source?: string };

/**
 * The skills `bot.commands` lists, by name and description; one in the bot's own folder has a card,
 * its text. A malformed answer is refused.
 */
function skillsOf(answer: unknown) {
  const listed = (answer as { commands?: unknown } | null)?.commands;
  if (!Array.isArray(listed)) throw new Error("The engine did not return this bot's skills.");
  const rows = new Map<string, SkillRow>();
  for (const each of listed as Skill[]) {
    if (each?.kind !== "skill" || typeof each.name !== "string" || rows.has(each.name)) continue;
    rows.set(each.name, {
      key: each.name,
      name: shown(each.name, 256),
      description: shown(typeof each.description === "string" ? each.description : "", 2048),
      enabled: null,
      hasCard: each.source === "bot",
      path: null,
    });
  }
  return { rows: [...rows.values()], truncated: false };
}

/** The agent's last report can predate a skill added or changed in the bot's folder. */
export function withOwnSkills(
  rows: SkillRow[],
  own: readonly { name: string; description?: string | null; shared?: true }[],
) {
  const listed = new Map(rows.map((row) => [row.key, row]));
  const skills = new Map<string, SkillRow>();
  for (const { name, description, shared } of own) {
    if (skills.has(name)) continue;
    skills.set(name, {
      key: name,
      name: shown(name, 256),
      description: description
        ? shown(description, 2048)
        : (listed.get(name)?.description ?? shown("")),
      enabled: null,
      hasCard: true,
      ...(shared && { shared }),
      path: null,
    });
  }
  for (const row of rows) {
    if (!skills.has(row.key)) skills.set(row.key, row.hasCard ? { ...row, shared: true } : row);
  }
  return [...skills.values()];
}

/** What an agent's own skill's card says in place of its text, in the desk's words. */
export const agentSkillWords = (agent: string) =>
  `One of ${agent}'s own skills. Its text stays with ${agent}.`;

/** The agent a bot runs on, by the name the app shows: "Claude Code". */
export function agentNameOf(accounts: AccountsState, botId: string): string {
  const agent = accounts.bindings.find((each) => each.botId === botId)?.provider;
  return (agent && (AGENT_NAMES as Record<string, string>)[agent]) || "the agent";
}

export function engineProfile(engine: EngineClient): ProfileReads {
  /** The bot, while the connection is the one the profile was read on and still lists it. */
  const botOn = (botId: string, stamp: GatewayStamp) => {
    const { connection, bots } = engine.state;
    const bot = engine.bot(botId);
    if (
      connection.status !== "connected" ||
      !sameStamp(stamp, gatewayStamp(connection)) ||
      !bots.some((each) => each.id === botId) ||
      bot === undefined
    )
      throw new Error("The bot profile is unavailable on this connection.");
    return bot;
  };
  /** A read of the engine for the bot, taken only while nothing changed under it. */
  const readFor = async <T>(botId: string, stamp: GatewayStamp, read: () => Promise<T>) => {
    botOn(botId, stamp);
    const answer = await read();
    const { connection } = engine.state;
    if (connection.status !== "connected" || !sameStamp(stamp, gatewayStamp(connection)))
      throw new Error("The bot profile's connection changed.");
    return answer;
  };
  /**
   * The models a bot chooses from, as its settings on the Mac read them: its program's on the
   * machine it works on, once known, else its own subscription's.
   */
  const modelsOf = (botId: string, agent: string): CatalogModel[] => {
    const { accounts, workMachines } = engine.state;
    const account = accounts.bindings.find((each) => each.botId === botId)?.account;
    const there = modelsThere(workMachines, engine.bot(botId)?.worksOn, agent);
    return withModelsOf(accounts, account, there).models.filter((each) => each.provider === agent);
  };

  return {
    async refreshProfileBot(botId, stamp) {
      botOn(botId, stamp);
    },
    async readProfileSettings(botId, stamp) {
      const bot = botOn(botId, stamp);
      const id = bot.model ?? DEFAULT_MODEL;
      const model = modelsOf(botId, bot.agent).find((each) => each.id === id);
      return {
        model: shown(`${bot.agent}/${id}`, 512),
        // The agent's default is no model of the bot's own.
        hasOwnModel: id !== DEFAULT_MODEL,
        fast: bot.fast,
        // The engine has no defaults over the bot's own.
        gatewayFast: null,
        // No effort named: the model's own.
        effort: shown(bot.effort ?? model?.defaultLevel ?? "", 128),
      };
    },
    async readProfileModel(botId, stamp, ref: ModelRef) {
      botOn(botId, stamp);
      return modelsOf(botId, ref.provider).find((each) => each.id === ref.model) ?? null;
    },
    async readProfileInstruction(botId, stamp, name: InstructionFile) {
      if (!INSTRUCTION_FILES.includes(name)) throw new Error("Unknown instruction file.");
      const file = (await readFor(botId, stamp, () =>
        engine.read("bot.file", { botId, name }),
      )) as {
        text?: unknown;
        hash?: unknown;
      } | null;
      if (file?.hash === null) return null;
      if (typeof file?.text !== "string")
        throw new Error("The engine did not return the instruction text.");
      return shown(file.text);
    },
    async readProfileSkills(botId, stamp) {
      return skillsOf(await readFor(botId, stamp, () => engine.read("bot.commands", { botId })));
    },
    async readProfileSkillCard(botId, stamp, name) {
      const skill = (await readFor(botId, stamp, () =>
        engine.read("bot.skill", { botId, name }),
      )) as { name?: unknown; text?: unknown } | null;
      if (skill?.name !== name || typeof skill.text !== "string")
        throw new Error("The engine did not return this skill's instructions.");
      return shown(skill.text);
    },
  };
}
