// The commands of Settings › Skills, as they arrive from a renderer: only what the engine takes gets
// through, and a refusal keeps what it is about on its way back.
import { describe, expect, it } from "vitest";
import { parseBridgeCommand, refusalFields, refusedOwnSkill } from "../src/bridge.ts";

const stamp = { gatewayId: "engine-1", target: 1 };
const share = {
  type: "shareSkill",
  name: "tide",
  from: { botId: "wren" },
  botIds: ["otto"],
  stamp,
};
/** What a bot changed for itself, made the shared one. */
const change = {
  type: "shareBotsChange",
  ...{ skillId: "s-1", versionId: "v-1", botId: "otto", hash: "a".repeat(64) },
};

describe("Settings › Skills' commands", () => {
  it("#7149: a skill removal keeps the revision and folder the person saw", () => {
    const own = {
      type: "removeBotSkill",
      botId: "otto",
      name: "tide",
      hash: change.hash,
      made: "123",
      stamp,
    };
    const shared = { type: "deleteSharedSkill", skillId: "s-1", versionId: "v-1", stamp };
    expect(parseBridgeCommand(own)).toEqual(own);
    expect(parseBridgeCommand(shared)).toEqual(shared);
    expect(() => parseBridgeCommand({ ...own, hash: "short" })).toThrow();
    expect(() => parseBridgeCommand({ ...own, made: 2 })).toThrow();
    expect(() => parseBridgeCommand({ ...shared, versionId: "" })).toThrow();
  });

  it("#4321: each command passes as it was sent, and nothing else in it does", () => {
    const text = { description: "Reads the tide.", text: "Ask which harbor.\n" };
    for (const command of [
      { type: "listSharedSkills" },
      { type: "readSharedSkill", skillId: "s-1" },
      share,
      { ...share, from: text, botIds: [] },
      { type: "saveSharedSkill", skillId: "s-1", versionId: "v-1", ...text, stamp },
      { type: "switchSharedSkill", skillId: "s-1", botId: "otto", on: false, stamp },
      { ...share, archiveOwn: true },
      {
        type: "switchSharedSkill",
        skillId: "s-1",
        botId: "otto",
        on: true,
        archiveOwn: true,
        stamp,
      },
      { type: "readSkillFiles", of: { skillId: "s-1", versionId: "v-1" } },
      { type: "readSkillFiles", of: { skillId: "s-1", botId: "otto" } },
      { type: "readSkillFiles", of: { botId: "otto", name: "tide" } },
      { ...change, stamp },
      { type: "undoSharedSkill", skillId: "s-1", what: { botId: "otto" }, stamp },
      { type: "undoSharedSkill", skillId: "s-1", what: { versionId: "v-2" }, stamp },
      { type: "undoSharedSkill", skillId: "s-1", what: "share", stamp },
      { type: "deleteSharedSkill", skillId: "s-1", stamp },
      { type: "restoreSharedSkill", skillId: "s-1", stamp },
    ])
      expect(parseBridgeCommand({ ...command, more: 1 })).toEqual(command);
  });

  it("#4321: a skill's name, its bots and its text are held to what the engine takes", () => {
    for (const command of [
      { ...share, name: "../tide" },
      { ...share, botIds: "otto" },
      { ...share, botIds: Array.from({ length: 201 }, (_, n) => `bot-${n}`) },
      { ...share, from: { description: "Two\nlines", text: "" } },
      { type: "switchSharedSkill", skillId: "s-1", botId: "otto", on: "yes", stamp },
      { type: "saveSharedSkill", skillId: "s-1", description: "", text: "", stamp },
      { ...share, archiveOwn: false },
      { type: "readSkillFiles", of: { botId: "otto", name: "../tide" } },
      { type: "readSkillFiles", of: { skillId: "s-1" } },
      { ...change, hash: "short", stamp },
      { ...change },
      { type: "undoSharedSkill", skillId: "s-1", what: "everything", stamp },
      { type: "deleteSharedSkill", skillId: "s-1" },
    ])
      expect(() => parseBridgeCommand(command), JSON.stringify(command).slice(0, 80)).toThrow();
  });

  it("#7071: a bot skill save carries the folder identity when it was read", () => {
    const save = {
      type: "saveBotSkill",
      botId: "otto",
      name: "notes",
      description: "Notes",
      text: "Ask.",
      hash: "a".repeat(64),
      made: "123",
      stamp,
    };
    expect(parseBridgeCommand(save)).toEqual(save);
    expect(() => parseBridgeCommand({ ...save, made: 123 })).toThrow();
  });

  it("#5249: a bot's skill is opened, saved, removed and put back under any name its folder has", () => {
    const commands = (name: string) => [
      { type: "readBotSkill", botId: "otto", name },
      { type: "readSkillFiles", of: { botId: "otto", name } },
      {
        ...{ type: "saveBotSkill", botId: "otto", name, description: "", text: "Ask." },
        ...{ hash: "a".repeat(64), stamp },
      },
      { type: "removeBotSkill", botId: "otto", name, stamp },
      { type: "restoreBotSkill", botId: "otto", archived: name, stamp },
      { ...share, name },
    ];
    for (const name of ["tide", "Caf\u00e9 orders (new)", "\u6f6e\u6c50 & table", "_tide"])
      for (const command of commands(name)) expect(parseBridgeCommand(command)).toEqual(command);
    for (const name of ["", "../tide", "a/b", "a\\b", ".tide", "ti\nde", "a".repeat(256)])
      for (const command of commands(name))
        expect(() => parseBridgeCommand(command), `${command.type} ${name}`).toThrow();
    // A new one gets a plain name.
    const add = { type: "addBotSkill", botId: "otto", description: "", text: "Ask.", stamp };
    expect(parseBridgeCommand({ ...add, name: "tide" })).toMatchObject({ name: "tide" });
    expect(() => parseBridgeCommand({ ...add, name: "Caf\u00e9 orders" })).toThrow(
      "invalid skill name",
    );
  });

  it("#4321: that a bot has its own skill of the name is told by the refusal's own field, never its words", () => {
    const refused = Object.assign(new Error("Refused."), { kind: "own-skill" });
    expect(refusalFields(refused)).toMatchObject({ kind: "own-skill" });
    expect(refusedOwnSkill(refused)).toBe(true);
    expect(refusedOwnSkill(new Error("own-skill"))).toBe(false);
  });
});
