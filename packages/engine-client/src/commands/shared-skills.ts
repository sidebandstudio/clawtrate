// The read of the skills bots share, for Settings' Skills page and for a bot's own list.
import type { SharedSkill } from "@clawtrate/core";
import type { EngineClient } from "../client.ts";

/** The longest sentence shown of why a skill didn't reach a bot: the engine's own are far shorter. */
export const MAX_SKILL_LEFT_CHARS = 600;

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
    bots: skill.bots.map(({ left, ...bot }) => ({
      ...bot,
      ...(typeof left === "string" && left !== "" && { left: left.slice(0, MAX_SKILL_LEFT_CHARS) }),
    })),
  }));
}
