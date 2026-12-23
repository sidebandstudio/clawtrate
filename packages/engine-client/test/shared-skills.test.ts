// The skills bots share, through the bridge's commands, on a real engine in this process: what
// Settings › Skills reads and what each press there does.
import { refusedOwnSkill, type BridgeCommand, type SkillLibrary } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { bot, connected, engine, peer, stamp } from "./engine.ts";

async function twoBots() {
  const { address } = await engine([]);
  const me = await peer(address);
  const [ada, otto] = [await bot(me), await bot(me, "Otto")];
  const add = (botId: string, name: string, text: string) =>
    me.apply({
      type: "addBotSkill",
      ...{ botId, name, description: "Reads the tide.", text, stamp: stamp(me.client) },
    });
  const list = (): Promise<SkillLibrary> => me.apply({ type: "listSharedSkills" });
  return { me, address, ada, otto, add, list, now: () => stamp(me.client) };
}

describe("the skills bots share, through the bridge", () => {
  it("#4321: the welcome says whether this engine keeps them, and an older one says nothing", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    expect(me.client.state.connection.library).toBe(true);
    const older = await peer(address, { reshape: (frame) => void delete frame.library });
    await connected(older.client);
    expect(older.client.state.connection.library).toBe(false);
  });

  it("#4321: a bot's own skill is shared, read, changed and turned off, and the list says how each bot stands with it", async () => {
    const { me, ada, otto, add, list, now } = await twoBots();
    await add(ada, "tide", "Ask which harbor.\n");
    const { shared, own } = await list();
    expect(shared).toEqual([]);
    expect(own).toMatchObject([{ botId: ada, name: "tide", editable: true }]);

    const { skillId } = await me.apply({
      type: "shareSkill",
      ...{ name: "tide", from: { botId: ada }, botIds: [otto], stamp: now() },
    });
    expect(await list()).toMatchObject({
      shared: [
        {
          ...{ id: skillId, name: "tide", description: "Reads the tide." },
          bots: [
            { botId: ada, on: true, current: true, changed: false },
            { botId: otto, on: true, current: false, changed: false },
          ],
        },
      ],
      own: [],
    });

    const read = await me.apply({ type: "readSharedSkill", skillId });
    expect(read).toMatchObject({ description: "Reads the tide.", text: "Ask which harbor.\n" });
    const typed = { description: "Reads a tide table.", text: "Ask which day.\n" };
    const save = { type: "saveSharedSkill" as const, skillId, versionId: read.versionId, ...typed };
    const { versionId } = await me.apply({ ...save, stamp: now() });
    expect(await me.apply({ type: "readSharedSkill", skillId })).toEqual({ versionId, ...typed });
    // Over a text that changed since it was read, nothing is written.
    await expect(me.apply({ ...save, text: "Lost?\n", stamp: now() })).rejects.toThrow();
    expect(await me.apply({ type: "readSharedSkill", skillId })).toMatchObject(typed);

    const off = { type: "switchSharedSkill" as const, skillId, botId: otto, on: false };
    await me.apply({ ...off, stamp: now() });
    expect((await list()).shared[0]!.bots.map((each) => each.botId)).toEqual([ada]);
  });

  it("#4321: for a bot with its own skill of that name a share and a switch on are refused as that, naming it, and change nothing", async () => {
    const { me, ada, otto, add, list, now } = await twoBots();
    await add(ada, "tide", "Ask which harbor.\n");
    await add(otto, "tide", "Mine.\n");
    const before = await list();
    const share = { type: "shareSkill" as const, name: "tide", from: { botId: ada } };
    const refused = (command: BridgeCommand) => me.apply(command).catch((error: unknown) => error);
    const shared = await refused({ ...share, botIds: [otto], stamp: now() });
    expect(refusedOwnSkill(shared)).toBe(true);
    expect(String(shared)).toContain("Otto already has its own skill named tide.");
    expect(await list()).toEqual(before);

    const { skillId } = await me.apply({ ...share, botIds: [], stamp: now() });
    const on = { type: "switchSharedSkill" as const, skillId, botId: otto, on: true };
    expect(refusedOwnSkill(await refused({ ...on, stamp: now() }))).toBe(true);
    const {
      shared: [tide],
      own,
    } = await list();
    expect(tide!.bots.map((each) => each.botId)).toEqual([ada]);
    expect(own).toMatchObject([{ botId: otto, name: "tide" }]);
  });

  it("#4321: a press read on another engine's screen changes nothing", async () => {
    const { me, ada, add, list } = await twoBots();
    await add(ada, "tide", "Ask which harbor.\n");
    const elsewhere = { gatewayId: "another", target: 99 };
    await expect(
      me.apply({
        type: "shareSkill",
        ...{ name: "tide", from: { botId: ada }, botIds: [], stamp: elsewhere },
      }),
    ).rejects.toThrow();
    expect((await list()).shared).toEqual([]);
  });
});
