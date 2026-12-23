// The skills bots share (`library.*`), for Settings' Skills page. The engine keeps each skill's
// `SKILL.md` whole; a screen reads and saves its description and its instructions apart.
import type { DeletedSkill, OwnSkill, SharedSkill, SkillFiles } from "@clawtrate/core";
import { joinSkill, splitSkill } from "@clawtrate/engine/skill-file";
import type { EngineClient } from "../client.ts";
import type { Handlers } from "../session.ts";
import { heldTo } from "./bots.ts";
import { sharedSkills } from "./shared-skills.ts";

/** A shared skill's `SKILL.md`: its current version's, or the one named; null once not kept. */
const mainOf = async (client: EngineClient, skillId: string, versionId?: string) =>
  (await client.read("library.skill", {
    skillId,
    ...(versionId !== undefined && { versionId }),
  })) as { name: string; versionId: string; text: string | null };

/** The front matter's lines beside its description. */
const restOf = (text: string) =>
  joinSkill(text, "", { description: "", body: "" })
    .split("\n")
    .filter((line) => line !== "" && line !== "---")
    .join("\n");

export const SKILL_COMMANDS = {
  async listSharedSkills(_command, { client }) {
    const [shared, { skills: own }, { skills: gone }] = (await Promise.all([
      sharedSkills(client),
      client.read("library.own", {}),
      client.read("library.skills", { deleted: true }),
    ])) as [
      SharedSkill[],
      { skills: OwnSkill[] },
      { skills: (DeletedSkill & { files: unknown[] })[] },
    ];
    // Listed for good, but without its files once they are no longer kept: it can't come back.
    const deleted = gone.filter(({ files }) => files.length > 0);
    return { shared, own, deleted };
  },
  async readSharedSkill({ skillId }, { client }) {
    const { versionId, text } = await mainOf(client, skillId);
    const { description, body } = splitSkill(text ?? "");
    return { versionId, description, text: body };
  },
  async readSkillFiles({ of }, { client }) {
    const { hash, files } = (await client.read("library.files", of)) as {
      hash: string | null;
      files: SkillFiles["files"];
    };
    const written = files.find((file) => file.path === "SKILL.md");
    let main: SkillFiles["main"] = null;
    if (written && written.text !== null) {
      const { text: whole, executable } = written;
      const { description, body: text } = splitSkill(whole);
      const head = whole.slice(0, whole.length - text.length);
      main = { description, text, rest: restOf(whole), head, executable };
    }
    return { hash, main, files: files.filter((file) => file.path !== "SKILL.md") };
  },
  async shareSkill(command, { client }) {
    heldTo(client, command.stamp);
    const { name, from, botIds, archiveOwn } = command;
    return (await client.call("library.share", {
      name,
      ...from,
      botIds,
      ...(archiveOwn && { archiveOwn }),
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
    const { skillId, botId, on, archiveOwn } = command;
    await client.call("library.switch", {
      ...{ skillId, botId, on },
      ...(archiveOwn && { archiveOwn }),
    });
  },
  async shareBotsChange(command, { client }) {
    heldTo(client, command.stamp);
    const { skillId, versionId, botId, hash } = command;
    return (await client.call("library.edit", { skillId, versionId, botId, hash })) as {
      versionId: string;
    };
  },
  async deleteSharedSkill({ skillId, stamp }, { client }) {
    heldTo(client, stamp);
    await client.call("library.delete", { skillId });
  },
  async restoreSharedSkill({ skillId, stamp }, { client }) {
    heldTo(client, stamp);
    await client.call("library.restore", { skillId });
  },
  async undoSharedSkill(command, { client }) {
    heldTo(client, command.stamp);
    const { skillId, what } = command;
    await client.call("library.undo", { skillId, ...(what !== "share" && what) });
  },
} satisfies Handlers;
