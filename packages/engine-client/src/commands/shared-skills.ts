// The read of the skills bots share, for Settings' Skills page and for a bot's own list.
import type {
  DeletedSkill,
  OwnSkill,
  SharedSkill,
  SkillStanding,
  WaitingSkill,
} from "@clawtrate/core";
import type { EngineClient } from "../client.ts";

/** The longest sentence shown of why a skill didn't reach a bot: the engine's own are far shorter. */
export const MAX_SKILL_LEFT_CHARS = 600;

/** `leftOwn`: the reason is about the bot's own skill, which `ownSkills` says as it is now. */
const standing = ({
  left,
  leftOwn,
  ...bot
}: SkillStanding & { leftOwn?: true }): SkillStanding => ({
  ...bot,
  ...(typeof left === "string" &&
    left !== "" &&
    leftOwn !== true && { left: left.slice(0, MAX_SKILL_LEFT_CHARS) }),
});

/** The bots' own skills, or one bot's, and those of them that wait in an archive. */
export async function ownSkills(client: EngineClient, botId?: string) {
  const { skills, waiting = [] } = (await client.read("library.own", {
    ...(botId !== undefined && { botId }),
  })) as { skills: OwnSkill[]; waiting?: WaitingSkill[] };
  const kept = waiting.map((each) => ({ ...each, why: each.why.slice(0, MAX_SKILL_LEFT_CHARS) }));
  return { own: skills, ...(kept.length > 0 && { waiting: kept }) };
}

/** A deleted skill can still be in a bot's folder. Only readers who can restore it see why. */
export async function deletedSkills(client: EngineClient, botId?: string) {
  const { skills } = (await client.read("library.skills", {
    deleted: true,
    ...(botId !== undefined && { botId }),
  })) as { skills: (DeletedSkill & { files: unknown[] })[] };
  return skills.map(({ bots, ...skill }) => ({
    ...skill,
    ...(bots && { bots: bots.map(standing) }),
  }));
}

/**
 * The shared skills as the engine lists them, each reason cut to what a row may show. With `botId`
 * how they stand with that bot alone, for which the engine looks in no other bot's folder.
 */
export async function sharedSkills(client: EngineClient, botId?: string): Promise<SharedSkill[]> {
  const { skills } = (await client.read("library.skills", {
    ...(botId !== undefined && { botId }),
  })) as { skills: SharedSkill[] };
  return skills.map((skill) => ({
    ...skill,
    bots: skill.bots.map(standing),
  }));
}
