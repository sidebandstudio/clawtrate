// The skills bots share (`library.*`), for Settings' Skills page. The engine keeps each skill's
// `SKILL.md` whole; a screen reads and saves its description and its instructions apart.
import type { OwnSkill, SharedSkill } from "@clawtrate/core";
import { joinSkill, splitSkill } from "@clawtrate/engine/skill-file";
import type { EngineClient } from "../client.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";

/** A shared skill's `SKILL.md`: its current version's, or the one named; null once not kept. */
const mainOf = async (client: EngineClient, skillId: string, versionId?: string) =>
  (await client.read("library.skill", {
    skillId,
    ...(versionId !== undefined && { versionId }),
  })) as { name: string; versionId: string; text: string | null };

export const SKILL_COMMANDS = {
  async listSharedSkills(_command, { client }) {
    const [{ skills: shared }, { skills: own }] = (await Promise.all([
      client.read("library.skills", {}),
      client.read("library.own", {}),
    ])) as [{ skills: SharedSkill[] }, { skills: OwnSkill[] }];
    return { shared, own };
  },
  async readSharedSkill({ skillId }, { client }) {
    const { versionId, text } = await mainOf(client, skillId);
    const { description, body } = splitSkill(text ?? "");
    return { versionId, description, text: body };
  },
  async shareSkill(command, { client }) {
    heldTo(client, command.stamp);
    const { name, from, botIds } = command;
    return (await client.call("library.share", {
      name,
      ...from,
      botIds,
    })) as { skillId: string; versionId: string };
  },
  async saveSharedSkill(command, { client }) {
    heldTo(client, command.stamp);
    const { skillId, versionId, description, text } = command;
    // The rest of its front matter, as the version read has it: the engine holds the save to that.
    const was = await mainOf(client, skillId, versionId);
    const whole = joinSkill(was.text ?? "", was.name, { description, body: text });
    return (await client.call("library.edit", { skillId, versionId, text: whole })) as {
      versionId: string;
    };
  },
  async switchSharedSkill(command, { client }) {
    heldTo(client, command.stamp);
    const { skillId, botId, on } = command;
    await client.call("library.switch", { skillId, botId, on });
  },
} satisfies Handlers;
