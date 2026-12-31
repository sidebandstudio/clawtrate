// The skills bots share, through the bridge's commands, on a real engine in this process: what
// Settings › Skills reads and what each press there does.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { refusedOwnSkill, type BridgeCommand, type SkillLibrary } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { BOT_COMMANDS } from "../src/commands/bots.ts";
import { SKILL_COMMANDS } from "../src/commands/skills.ts";
import { NotAvailable } from "../src/errors.ts";
import { MAX_SKILL_LEFT_CHARS } from "../src/commands/shared-skills.ts";
import { RETRY_FIRST_MS } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until } from "./engine.ts";

async function twoBots() {
  const { address, clock, home, close } = await engine([]);
  const me = await peer(address);
  const [ada, otto] = [await bot(me), await bot(me, "Otto")];
  const add = (botId: string, name: string, text: string) =>
    me.apply({
      type: "addBotSkill",
      ...{ botId, name, description: "Reads the tide.", text, stamp: stamp(me.client) },
    });
  const list = (): Promise<SkillLibrary> => me.apply({ type: "listSharedSkills" });
  return { me, address, clock, home, close, ada, otto, add, list, now: () => stamp(me.client) };
}

describe("the skills bots share, through the bridge", () => {
  it("#7149: an older engine never gets a second removal by name", async () => {
    const { me, ada: botId, now } = await twoBots();
    const sent: string[] = [];
    const older = {
      client: {
        state: me.client.state,
        call: async (kind: string) => {
          sent.push(kind);
          throw new NotAvailable();
        },
      },
    } as unknown as Parameters<typeof BOT_COMMANDS.removeBotSkill>[1];
    const own = {
      type: "removeBotSkill",
      botId,
      name: "tide",
      hash: "a".repeat(64),
      stamp: now(),
    } as const;
    const shared = {
      type: "deleteSharedSkill",
      skillId: "tide",
      versionId: "one",
      stamp: now(),
    } as const;
    await expect(BOT_COMMANDS.removeBotSkill(own, older)).rejects.toThrow("Update Clawtrate");
    await expect(SKILL_COMMANDS.deleteSharedSkill(shared, older)).rejects.toThrow(
      "Update Clawtrate",
    );
    expect(sent).toEqual(["bot.skill.remove-checked", "library.delete-checked"]);
  });

  it("#7149: Delete refuses a later version of a shared skill and Remove protects a changed copy", async () => {
    const { me, ada: botId, add, now } = await twoBots();
    const name = "tide";
    await add(botId, name, "Ask which harbor.");
    const { skillId, versionId } = await me.apply({
      type: "shareSkill",
      name,
      from: { botId },
      botIds: [],
      stamp: now(),
    });
    const typed = { description: "Tides.", text: "Ask which day.\n" };
    const latest = await me.apply({
      type: "saveSharedSkill",
      skillId,
      versionId,
      ...typed,
      stamp: now(),
    });
    await expect(
      me.apply({
        type: "deleteSharedSkill",
        skillId,
        versionId,
        stamp: now(),
      }),
    ).rejects.toThrow("changed");
    expect(await me.apply({ type: "readSharedSkill", skillId })).toMatchObject(typed);
    const read = () => me.apply({ type: "readBotSkill", botId, name });
    const { hash } = await read();
    await me.apply({ type: "saveBotSkill", botId, name, hash, ...typed, stamp: now() });
    const remove = { type: "removeBotSkill" as const, botId, name, stamp: now() };
    await expect(me.apply({ ...remove, hash })).rejects.toThrow("changed");
    const current = await read();
    expect(current).toMatchObject(typed);
    await expect(me.apply({ ...remove, hash: current.hash, made: "0" })).rejects.toThrow("changed");
    expect(await read()).toEqual(current);
    await me.apply({
      type: "deleteSharedSkill",
      skillId,
      versionId: latest.versionId,
      stamp: now(),
    });
  });

  it("#4321: the welcome says whether this engine keeps them, and an older one says nothing", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    expect(me.client.state.connection).toMatchObject({ library: true, libraryOwn: true });
    const older = await peer(address, {
      reshape: (frame) => {
        delete frame.library;
        delete frame.libraryOwn;
      },
    });
    await connected(older.client);
    expect(older.client.state.connection).toMatchObject({ library: false, libraryOwn: false });
  });

  it("#3617: a Member's app reads the shared skills and the bots' own, and is given none that is deleted", async () => {
    const { me, address, home, close, ada, otto, add, now } = await twoBots();
    for (const name of ["tide", "wind"]) await add(ada, name, "Ask which harbor.\n");
    await add(otto, "rain", "Ask which day.\n");
    const share = (name: string) =>
      me.apply({ type: "shareSkill", ...{ name, from: { botId: ada }, botIds: [], stamp: now() } });
    await share("tide");
    const { skillId } = await share("wind");
    await me.apply({ type: "deleteSharedSkill", skillId, stamp: now() });

    const { code } = (await me.client.call("device.code.create", {})) as { code: string };
    const sam = await peer(address, { pair: { code, name: "Sam's laptop" } });
    await connected(sam.client);
    const list = (): Promise<SkillLibrary> => sam.apply({ type: "listSharedSkills" });
    expect((await list()).deleted).toMatchObject([{ id: skillId }]);
    // No command adds a person yet: a stand-in, written into the rows while no engine has them open.
    await close();
    await until(sam.client, (state) => state.connection.status === "reconnecting");
    const db = new DatabaseSync(join(home, "record.sqlite"));
    db.exec(`
      INSERT INTO people (id, name, role, added_at) VALUES ('sam', 'Sam', 'member', 0);
      UPDATE devices SET person_id = 'sam';
    `);
    db.close();
    sam.routeTo(await engine([], { home }));
    sam.clock.advance(RETRY_FIRST_MS);
    await until(sam.client, (state) => state.connection.hello === 2);
    expect(sam.client.state.connection.scopes).toEqual(["read", "operate"]);
    expect(await list()).toMatchObject({
      shared: [{ name: "tide" }],
      own: [{ botId: otto, name: "rain" }],
      deleted: [],
    });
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

  it("#4321: a bot's own skill gives way once a person says so, in a share and in a switch, and Undo gives it back", async () => {
    const { me, ada, otto, add, list, now } = await twoBots();
    await add(ada, "tide", "Ask which harbor.\n");
    await add(otto, "tide", "Mine.\n");
    const before = await list();
    const share = { type: "shareSkill" as const, name: "tide", from: { botId: ada } };
    const agreed = { archiveOwn: true as const, stamp: now() };
    const { skillId } = await me.apply({ ...share, botIds: [otto], ...agreed });
    expect(await list()).toMatchObject({
      shared: [{ bots: [{ botId: ada }, { botId: otto, on: true, changed: false }] }],
      own: [],
    });
    await me.apply({ type: "undoSharedSkill", skillId, what: "share", stamp: now() });
    expect(await list()).toEqual(before);

    const again = await me.apply({ ...share, botIds: [], stamp: now() });
    const on = {
      type: "switchSharedSkill" as const,
      skillId: again.skillId,
      botId: otto,
      on: true,
    };
    await me.apply({ ...on, ...agreed });
    expect((await list()).own).toEqual([]);
    const what = { botId: otto };
    await me.apply({ type: "undoSharedSkill", skillId: again.skillId, what, stamp: now() });
    const left = await list();
    expect(left.shared[0]!.bots.map((each) => each.botId)).toEqual([ada]);
    expect(left.own).toMatchObject([{ botId: otto, name: "tide" }]);
  });

  it("#6067: Settings and comparison agree on a skill with a byte order mark", async () => {
    const { me, home, ada, otto, add, list, now } = await twoBots();
    await add(ada, "tide", "Ask which harbor.");
    // A Windows editor saved the file as UTF-8 with a byte order mark before it was shared.
    const head = '\ufeff---\r\nname: tide\r\ndescription: "Reads the tide."\r\n---\r\n\r\n';
    const original = { description: "Reads the tide.", text: "Ask which harbor.\r\n" };
    writeFileSync(join(home, "bots", ada, "skills", "tide", "SKILL.md"), head + original.text);
    const { skillId, versionId } = await me.apply({
      type: "shareSkill",
      ...{ name: "tide", from: { botId: ada }, botIds: [otto], stamp: now() },
    });
    const { hash } = await me.apply({ type: "readBotSkill", botId: ada, name: "tide" });
    await me.apply({
      type: "saveBotSkill",
      ...{ botId: ada, name: "tide", hash, description: original.description, stamp: now() },
      text: "Ask which day.",
    });
    const [listed] = (await list()).shared;
    expect(listed).toMatchObject({
      description: original.description,
      bots: [
        { botId: ada, changed: true },
        { botId: otto, changed: false },
      ],
    });
    expect(await me.apply({ type: "readSharedSkill", skillId })).toMatchObject(original);
    const shared = await me.apply({ type: "readSkillFiles", of: { skillId, versionId } });
    expect(shared.hash).toBe(listed!.hash);
    expect(shared.main).toMatchObject({ ...original, rest: "name: tide", head });
    const copy = await me.apply({ type: "readSkillFiles", of: { skillId, botId: ada } });
    expect(copy.main).toMatchObject({
      description: original.description,
      rest: "name: tide",
      text: "Ask which day.\n",
    });
  });

  it("#4321: what a bot changed for itself is read beside the shared one, made the shared one as it was read, and undone", async () => {
    const { me, ada, otto, add, list, now } = await twoBots();
    await add(ada, "tide", "Ask which harbor.\n");
    const from = { name: "tide", from: { botId: ada }, botIds: [otto] };
    const { skillId, versionId } = await me.apply({ type: "shareSkill", ...from, stamp: now() });
    const { hash } = await me.apply({ type: "readBotSkill", botId: ada, name: "tide" });
    const mine = { description: "Reads the tide.", text: "Ask which day.\n" };
    await me.apply({
      type: "saveBotSkill",
      ...{ botId: ada, name: "tide", hash, ...mine, stamp: now() },
    });
    expect((await list()).shared[0]!.bots[0]).toMatchObject({ botId: ada, changed: true });

    const its = await me.apply({ type: "readSkillFiles", of: { skillId, botId: ada } });
    const head = '---\nname: tide\ndescription: "Reads the tide."\n---\n\n';
    expect(its).toMatchObject({ main: { ...mine, rest: "name: tide", head }, files: [] });
    const shared = await me.apply({ type: "readSkillFiles", of: { skillId, versionId } });
    expect(shared.main).toMatchObject({ text: "Ask which harbor.\n" });
    expect(shared.hash).not.toBe(its.hash);

    const change = { type: "shareBotsChange" as const, skillId, versionId, botId: ada };
    await expect(
      me.apply({ ...change, hash: "0".repeat(64), stamp: now() }),
      "not the copy that was read",
    ).rejects.toThrow();
    const made = await me.apply({ ...change, hash: its.hash!, stamp: now() });
    expect(await me.apply({ type: "readSharedSkill", skillId })).toMatchObject(mine);
    const what = { versionId: made.versionId };
    await me.apply({ type: "undoSharedSkill", skillId, what, stamp: now() });
    expect(await me.apply({ type: "readSharedSkill", skillId })).toMatchObject({
      text: "Ask which harbor.\n",
    });
    expect((await list()).shared[0]!.bots[0]).toMatchObject({ botId: ada, changed: true });
  });

  it.each([
    ["Off", "tide"],
    ["Delete", "tide"],
    ["Off", "boat"],
    ["Delete", "boat"],
  ])(
    "#2112: after %s for %s a failed removal names the retained copy on the right bot and stays in Skills until the next successful run",
    async (action, name) => {
      const said = [{ type: "say" as const, pieces: ["Done."] }];
      const { address, home, clock } = await engine([said, said, said]);
      const me = await peer(address);
      const otto = await bot(me, "Otto");
      const ada = await bot(me);
      const run = async () => {
        const { key } = await me.apply({
          type: "createTask",
          botId: otto,
          text: "Hi",
          label: null,
        });
        await until(
          me.client,
          ({ transcripts }) => transcripts[key]?.runs[0]?.state === "completed",
        );
      };
      const from = { description: "Reads the tide.", text: "Ask which harbor." };
      const { skillId, versionId } = await me.apply({
        type: "shareSkill",
        name: "tide",
        from,
        botIds: [otto],
        stamp: stamp(me.client),
      });
      await run();
      if (name !== "tide") await me.client.call("library.rename", { skillId, versionId, name });
      const stampNow = stamp(me.client);
      if (action === "Off")
        await me.apply({
          type: "switchSharedSkill",
          skillId,
          botId: otto,
          on: false,
          stamp: stampNow,
        });
      else await me.apply({ type: "deleteSharedSkill", skillId, stamp: stampNow });
      const skills = join(home, "bots", otto, "skills");
      chmodSync(skills, 0o555);
      try {
        await run();
      } finally {
        chmodSync(skills, 0o755);
      }
      const botLeft = async (botId: string) =>
        (await me.apply({ type: "listBotSkills", botId })).left;
      const why =
        "Clawtrate couldn't remove this skill from the bot's folder, so the bot can still use it. The next run tries again.";
      const list = () => me.apply({ type: "listSharedSkills" });
      const key = action === "Off" ? "shared" : "deleted";
      expect((await list())[key]).toMatchObject([
        { id: skillId, name, bots: [{ botId: otto, left: why }] },
      ]);
      expect(await botLeft(otto)).toEqual([{ name: "tide", why }]);
      expect(await botLeft(ada)).toBeUndefined();
      if (action === "Delete" && name !== "tide") {
        // The deleted version expires while the bot still has the older one.
        clock.step(31 * 24 * 60 * 60 * 1000);
        await me.apply({
          type: "shareSkill",
          name: "moon",
          from,
          botIds: [],
          stamp: stamp(me.client),
        });
        expect((await list()).deleted).toMatchObject([
          { id: skillId, canRestore: false, bots: [{ botId: otto, left: why }] },
        ]);
        expect(await botLeft(otto)).toEqual([{ name: "tide", why }]);
      }
      await run();
      expect(await botLeft(otto)).toBeUndefined();
      const after = await list();
      expect(JSON.stringify(after)).not.toContain(why);
      if (action === "Delete" && name !== "tide") expect(after.deleted).toEqual([]);
    },
  );

  it("#2112: a bot's own skill that waits in its archive says why in the list and on the bot's page, once, until it is back", async () => {
    const said = [{ type: "say" as const, pieces: ["Done."] }];
    const { address, home } = await engine([said, said, said, said]);
    const me = await peer(address);
    const otto = await bot(me, "Otto");
    const folder = join(home, "bots", otto);
    const put = (place: string, text: string) => {
      rmSync(join(folder, place, "tide"), { recursive: true, force: true });
      mkdirSync(join(folder, place, "tide"), { recursive: true });
      writeFileSync(join(folder, place, "tide", "SKILL.md"), text);
    };
    const run = async () => {
      const { key } = await me.apply({ type: "createTask", botId: otto, text: "Hi", label: null });
      await until(me.client, ({ transcripts }) => transcripts[key]?.runs[0]?.state === "completed");
    };
    const looks = async () => {
      const { shared, waiting } = await me.apply({ type: "listSharedSkills" });
      const its = await me.apply({ type: "listBotSkills", botId: otto });
      expect(its.waiting).toEqual(waiting);
      return { waiting, left: its.left, standing: shared[0]!.bots[0] };
    };
    put(".claude/skills", "Mine.\n");
    const { skillId, versionId } = await me.apply({
      type: "shareSkill",
      name: "tide",
      from: { description: "Reads the tide.", text: "Ask which harbor.\n" },
      botIds: [otto],
      archiveOwn: true,
      stamp: stamp(me.client),
    });
    await run();
    expect(await looks()).toMatchObject({ waiting: undefined, left: undefined });

    // A rename that can't look in a folder: the run's reason is about the bot's own skill as well.
    await me.client.call("library.rename", { skillId, versionId, name: "tides" });
    const shut = join(folder, ".agents/skills");
    chmodSync(shut, 0o000);
    try {
      await run();
      const { waiting, left, standing } = await looks();
      expect(waiting).toEqual([
        { botId: otto, skillId, name: "tide", why: expect.stringContaining(".agents/skills") },
      ]);
      expect(left).toBeUndefined();
      expect(standing).toEqual({ botId: otto, on: true, current: false, changed: false });
    } finally {
      chmodSync(shut, 0o755);
    }

    put(".agents/skills", "Newer.\n");
    await run();
    const { waiting, left } = await looks();
    const why = expect.stringContaining("something else is at .agents/skills/tide in");
    expect(waiting).toEqual([{ botId: otto, skillId, name: "tide", why }]);
    expect(left).toBeUndefined();
    rmSync(join(shut, "tide"), { recursive: true });
    await run();
    expect(await looks()).toMatchObject({ waiting: undefined, left: undefined });
    expect(readFileSync(join(folder, ".claude/skills/tide/SKILL.md"), "utf8")).toBe("Mine.\n");
  });

  it("#2112: once a share is undone, the bot's page says why its own skill still waits, though no skill is shared or deleted any more", async () => {
    const said = [{ type: "say" as const, pieces: ["Done."] }];
    const { address, home } = await engine([said, said]);
    const me = await peer(address);
    const [ada, otto] = [await bot(me), await bot(me, "Otto")];
    const put = (botId: string, place: string, text: string) => {
      mkdirSync(join(home, "bots", botId, place, "tide"), { recursive: true });
      writeFileSync(join(home, "bots", botId, place, "tide", "SKILL.md"), text);
    };
    const run = async () => {
      const { key } = await me.apply({ type: "createTask", botId: otto, text: "Hi", label: null });
      await until(me.client, ({ transcripts }) => transcripts[key]?.runs[0]?.state === "completed");
    };
    put(ada, "skills", "Ask which harbor.\n");
    put(otto, ".claude/skills", "Mine.\n");
    const { skillId } = await me.apply({
      type: "shareSkill",
      name: "tide",
      from: { botId: ada },
      botIds: [otto],
      archiveOwn: true,
      stamp: stamp(me.client),
    });
    await run();
    rmSync(join(home, "bots", otto, ".agents/skills/tide"), { recursive: true, force: true });
    put(otto, ".agents/skills", "Newer.\n");
    const undo = { type: "undoSharedSkill", skillId, what: "share" } as const;
    await me.apply({ ...undo, stamp: stamp(me.client) });
    await run();
    const { shared, deleted } = await me.apply({ type: "listSharedSkills" });
    expect([shared, deleted]).toEqual([[], []]);
    expect((await me.apply({ type: "listBotSkills", botId: otto })).waiting).toEqual([
      {
        ...{ botId: otto, skillId, name: "tide" },
        why: expect.stringContaining("something else is at .agents/skills/tide in"),
      },
    ]);
  });

  it("#4860: a skill that didn't reach a bot says why in the list and on the bot's own page, until a run brought it", async () => {
    const said = [{ type: "say" as const, pieces: ["Done."] }];
    const { address, home } = await engine([said, said]);
    const me = await peer(address);
    const otto = await bot(me, "Otto");
    const from = { description: "Reads the tide.", text: "Ask which harbor.\n" };
    const share = { name: "tide", from, botIds: [otto], stamp: stamp(me.client) };
    await me.apply({ type: "shareSkill", ...share });
    const run = async () => {
      const { key } = await me.apply({ type: "createTask", botId: otto, text: "Hi", label: null });
      await until(me.client, ({ transcripts }) => transcripts[key]?.runs[0]?.state === "completed");
    };
    const looks = async (as = me) => {
      const { shared } = await as.apply({ type: "listSharedSkills" });
      const { left } = await as.apply({ type: "listBotSkills", botId: otto });
      return [shared[0]!.bots[0], left] as const;
    };
    const waits = { botId: otto, on: true, current: false, changed: false };
    expect(await looks()).toEqual([waits, undefined]);

    const skills = join(home, "bots", otto, "skills");
    mkdirSync(skills);
    chmodSync(skills, 0o555);
    await run();
    chmodSync(skills, 0o755);
    const [standing, left] = await looks();
    const why = standing!.left!;
    expect(why).toMatch(/^[A-Z].*\.$/);
    expect(standing).toEqual({ ...waits, left: why });
    expect(left).toEqual([{ name: "tide", why }]);

    // Another engine's answer: too long, no words, and none, as an older one sends it.
    for (const [sent, shown] of [
      ["x".repeat(5000), "x".repeat(MAX_SKILL_LEFT_CHARS)],
      [7, undefined],
      [undefined, undefined],
    ]) {
      const other = await peer(address, {
        reshape: (frame) => {
          const { skills } = (frame.value ?? {}) as { skills?: { bots?: { left?: unknown }[] }[] };
          for (const skill of skills ?? []) for (const each of skill.bots ?? []) each.left = sent;
        },
      });
      await connected(other.client);
      const [seen, its] = await looks(other);
      expect(seen).toEqual({ ...waits, ...(shown !== undefined && { left: shown }) });
      expect(its).toEqual(shown === undefined ? undefined : [{ name: "tide", why: shown }]);
    }

    await run();
    expect(await looks()).toEqual([{ ...waits, current: true }, undefined]);
    // Its copy is in the bot's folder beside the bot's own, and is said to be shared.
    mkdirSync(join(skills, "moon"));
    writeFileSync(join(skills, "moon", "SKILL.md"), "Look up.\n");
    const { own } = await me.apply({ type: "listBotSkills", botId: otto });
    expect(own.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: "moon", editable: true },
      { name: "tide", editable: true, shared: true },
    ]);
  });

  it("#4321: a deleted skill leaves every bot for a list of its own, and comes back on for them; the same one on two bots is joined without a question", async () => {
    const { me, ada, otto, add, list, now } = await twoBots();
    await add(ada, "tide", "Ask which harbor.\n");
    await add(otto, "tide", "Ask which harbor.\n");
    const join = { name: "tide", from: { botId: ada }, botIds: [otto] };
    const { skillId } = await me.apply({ type: "shareSkill", ...join, stamp: now() });
    expect(await list()).toMatchObject({ shared: [{ id: skillId }], own: [], deleted: [] });

    await me.apply({ type: "deleteSharedSkill", skillId, stamp: now() });
    const left = await list();
    expect(left.shared).toEqual([]);
    expect(left.deleted).toMatchObject([{ id: skillId, name: "tide" }]);
    expect(left.deleted[0]!.wasOn.toSorted()).toEqual([ada, otto].toSorted());
    await me.apply({ type: "restoreSharedSkill", skillId, stamp: now() });
    const back = await list();
    expect(back.deleted).toEqual([]);
    expect(back.shared[0]!.bots.map((each) => [each.botId, each.on])).toEqual([
      [ada, true],
      [otto, true],
    ]);
  });

  it("#4321: a deleted skill is listed only while its files are kept, so it can always be brought back", async () => {
    const { me, clock, ada, add, list, now } = await twoBots();
    const share = async (name: string) => {
      await add(ada, name, "Ask which harbor.\n");
      const to = { name, from: { botId: ada }, botIds: [] };
      return me.apply({ type: "shareSkill", ...to, stamp: now() });
    };
    const { skillId } = await share("tide");
    await me.apply({ type: "deleteSharedSkill", skillId, stamp: now() });
    expect((await list()).deleted).toMatchObject([{ id: skillId }]);
    clock.step(31 * 24 * 60 * 60 * 1000);
    // Any change of the library is when old files go.
    await share("moon");
    expect((await list()).deleted).toEqual([]);
    await expect(me.apply({ type: "restoreSharedSkill", skillId, stamp: now() })).rejects.toThrow(
      "no longer kept",
    );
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
