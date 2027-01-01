// A bot's own files through the session: its instructions and its memory.
import {
  canRemoveFolder,
  JOB_CHANGED,
  JOB_TOO_LONG,
  EDIT_PERSONALITY,
  LabelChangedError,
  labelChangedElsewhere,
  renamedElsewhere,
  jobDigest,
  MAX_INSTRUCTION_EDIT_BYTES,
  PICTURE_REFUSED,
  pictureDigest,
  PictureSaveRefused,
  reviewOf,
} from "@clawtrate/core";
import { ScriptedAgent } from "@clawtrate/agents";
import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { BOT_COMMANDS } from "../src/commands/bots.ts";
import { CHANGED_SINCE_READ, RETRY_FIRST_MS, type BotPurged } from "../src/index.ts";
import { NotAvailable } from "../src/errors.ts";
import { EngineRefusal } from "../src/requests.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";

describe("the bots others deleted", () => {
  it("#3617: an engine from before it kept them has none, and one that can't be asked isn't read", async () => {
    const { address } = await engine([]);
    const me = await peer(address, {
      // Asked under a kind it doesn't know, as an engine from before is.
      rewrite: (frame) => {
        if (frame.kind === "bots.deleted") frame.kind = "bots.deleted.later";
      },
    });
    expect(await me.apply({ type: "listDeletedBots" })).toEqual({ bots: [] });
    expect(await (await peer(address)).apply({ type: "listDeletedBots" })).toEqual({ bots: [] });
    me.client.stop();
    await expect(me.apply({ type: "listDeletedBots" })).rejects.toThrow();
  });
});

describe("a bot's files on the engine", () => {
  it("#7549: a later change read back after saving instructions is a conflict", async () => {
    const stamp = { gatewayId: "engine", target: 1 };
    const content = "Use the new calendar.";
    const sent = { hash: "1".repeat(64), text: content };
    let next: { hash: string | null; text: string } = sent;
    const viewer = {
      client: {
        state: { connection: stamp },
        call: async () => ({ hash: sent.hash }),
        read: async () => next,
      },
    } as unknown as Parameters<typeof BOT_COMMANDS.writeBotInstruction>[1];
    const save = (content: string) =>
      BOT_COMMANDS.writeBotInstruction(
        {
          type: "writeBotInstruction",
          botId: "wren",
          name: "SOUL.md",
          content,
          expectedHash: null,
          stamp,
        },
        viewer,
      );
    await expect(save(content)).resolves.toMatchObject({ outcome: "written", file: sent });
    next = { hash: "2".repeat(64), text: "Check the weather first." };
    await expect(save(content)).resolves.toMatchObject({ outcome: "changed", file: next });
    next = { hash: null, text: "" };
    await expect(save("")).resolves.toMatchObject({ outcome: "changed", file: { missing: true } });
  });

  it("F-714: a failed folder creation keeps the reserved ID for a confirmed retry", async () => {
    const { address, home } = await engine([]);
    const me = await peer(address);
    writeFileSync(join(home, "bots", "scout"), "Already here.");
    await expect(bot(me, "Scout")).rejects.toMatchObject({ made: { 0: "scout" } });
    expect(me.client.bot("scout")?.status).toBe("failed");
    const read = await me.apply({ type: "readBotDelete", botId: "scout" });
    await expect(
      me.apply({
        type: "deleteBot",
        botId: "scout",
        stamp: read.stamp,
        reviewed: reviewOf(read),
        typed: "Scout",
        deleteFiles: false,
      }),
    ).resolves.toMatchObject({ kind: "answered" });
    expect(await bot(me, "Scout")).toBe("scout-2");
  });

  it("reads the bot's instructions, and refuses a memory write held to a stale hash", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Ada", "Helps with the garden.");
    const at = stamp(me.client);

    const files = await me.apply({ type: "readBotInstructions", botId, stamp: at });
    expect(files.map((file) => file.name)).toEqual(["AGENTS.md", "SOUL.md"]);
    expect(files[1]).toMatchObject({ missing: false, text: "Helps with the garden.\n" });
    expect(await me.apply({ type: "readBotJob", botId })).toEqual({
      job: "Helps with the garden.",
      stamp: at,
    });

    // The job is held to the digest of what its field opened with, as the phone sends it.
    const opened = jobDigest("Helps with the garden.");
    await expect(
      me.apply({
        type: "setBotJob",
        botId,
        job: "Weeds.",
        stamp: at,
        expected: jobDigest("Other."),
      }),
    ).rejects.toThrow(JOB_CHANGED);
    await me.apply({
      type: "setBotJob",
      botId,
      job: "Weeds the beds.",
      stamp: at,
      expected: opened,
    });
    expect((await me.apply({ type: "readBotJob", botId })).job).toBe("Weeds the beds.");

    // #8490: never the first 400 characters of it.
    await expect(
      me.apply({ type: "setBotJob", botId, job: "Weeds. ".repeat(80), stamp: at }),
    ).rejects.toThrow(JOB_TOO_LONG);
    expect((await me.apply({ type: "readBotJob", botId })).job).toBe("Weeds the beds.");

    const memory = await me.apply({ type: "readMemory", botId, path: "MEMORY.md" });
    const write = { type: "writeMemory", botId, path: "MEMORY.md", stamp: at } as const;
    await me.apply({ ...write, expectedHash: memory.hash, content: "- Tomatoes by the wall." });
    // The hash read before that write is stale now: nothing is written.
    await expect(
      me.apply({ ...write, expectedHash: memory.hash, content: "- Beans." }),
    ).rejects.toThrow(CHANGED_SINCE_READ);
    const now = await me.apply({ type: "readMemory", botId, path: "MEMORY.md" });
    expect(now.content).toBe("- Tomatoes by the wall.");
    // The notes are the `memory/` folder's, as a gateway lists them: the roots are read on their own.
    await me.apply({ ...write, path: "memory/beds.md", expectedHash: null, content: "- Raised." });
    const note = await me.apply({ type: "readMemory", botId, path: "memory/beds.md" });
    const listed = await me.apply({ type: "listMemory", botId });
    expect(listed.files.map((file) => [file.path, file.hash])).toEqual([
      ["memory/beds.md", note.hash],
    ]);

    const changed = await me.apply({
      type: "writeBotInstruction",
      botId,
      name: "AGENTS.md",
      content: "Be brief.",
      expectedHash: "stale",
      stamp: at,
    });
    expect(changed.outcome).toBe("changed");
  });

  it("#6130: a personal file saved among chat notes stays listed and editable after a restart", async () => {
    const first = await engine([]);
    const me = await peer(first.address);
    const botId = await bot(me, "Scout");
    const path = "memory/tasks/plans.md";
    const write = { type: "writeMemory", botId, path } as const;
    const read = { type: "readMemory", botId, path } as const;
    const content = "- Plant peas.";
    await me.apply({ ...write, content, expectedHash: null, stamp: stamp(me.client) });
    expect((await me.apply(read)).content).toBe(content);
    await first.close();

    const second = await engine([], { home: first.home });
    const again = await peer(second.address);
    const file = await again.apply(read);
    expect(file.content).toBe(content);
    const listed = await again.apply({
      type: "listWorkspace",
      botId,
      path: "memory/tasks",
      offset: 0,
    });
    expect(listed.entries).toContainEqual(expect.objectContaining({ path, kind: "file" }));
    await again.apply({
      ...write,
      content: "- Plant beans.",
      expectedHash: file.hash,
      stamp: stamp(again.client),
    });
    await second.close();

    const third = await peer((await engine([], { home: first.home })).address);
    expect((await third.apply(read)).content).toBe("- Plant beans.");
  });

  it("#7071: saving a bot's skill returns the hash of the file that save wrote", async () => {
    const me = await peer((await engine([])).address);
    const botId = await bot(me);
    const read = { type: "readBotSkill", botId, name: "notes" } as const;
    const skill = { botId, name: read.name, description: "Notes", stamp: stamp(me.client) };
    await me.apply({ type: "addBotSkill", ...skill, text: "Before." });
    const { hash, made } = await me.apply(read);
    const saved = await me.apply({
      type: "saveBotSkill",
      ...skill,
      hash,
      ...(made !== undefined && { made }),
      text: "After.",
    });
    const after = await me.apply(read);
    expect(after.hash).not.toBe(hash);
    expect(saved).toEqual({ hash: after.hash });
  });

  it("#7071: a matching skill hash cannot replace a different folder's copy", async () => {
    const me = await peer((await engine([])).address);
    const botId = await bot(me);
    const skill = { botId, name: "notes", description: "Notes", stamp: stamp(me.client) };
    await me.apply({ type: "addBotSkill", ...skill, text: "Before." });
    const read = { type: "readBotSkill", botId, name: skill.name } as const;
    const { hash } = await me.apply(read);
    await expect(
      me.apply({
        type: "saveBotSkill",
        ...skill,
        hash,
        made: "1",
        text: "After.",
      }),
    ).rejects.toThrow(CHANGED_SINCE_READ);
    expect((await me.apply(read)).hash).toBe(hash);
  });

  it("#5249: lists and opens notes and skills under names in any language, and saves, removes and puts back such a skill", async () => {
    const { address, home } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Ada", "Helps with the garden.");
    const put = (path: string, text: string) => {
      const file = join(home, "bots", botId, path);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, text);
    };
    const [note, name] = ["memory/Caf\u00e9 & \u65c5\u884c notes.md", "Caf\u00e9 orders (new)"];
    put(note, "Trains.");
    put(`skills/${name}/SKILL.md`, "---\ndescription: Orders.\n---\n\nAsk first.\n");
    put(".agents/skills/\u6f6e\u6c50 table/SKILL.md", "Read it.");

    const { files } = await me.apply({ type: "listMemory", botId });
    expect(files.map(({ path }) => path)).toEqual([note]);
    expect(await me.apply({ type: "readMemory", botId, path: note })).toMatchObject({
      content: "Trains.",
    });
    const own = async () => (await me.apply({ type: "listBotSkills", botId })).own;
    const other = { name: "\u6f6e\u6c50 table", editable: false };
    expect(await own()).toEqual([{ name, editable: true }, other]);
    const skill = await me.apply({ type: "readBotSkill", botId, name });
    expect(skill).toMatchObject({ name, description: "Orders.", editable: true });

    const at = stamp(me.client);
    await me.apply({
      ...{ type: "saveBotSkill", botId, name, description: "Orders." },
      ...{ text: "Ask twice.", hash: skill.hash, stamp: at },
    });
    expect((await me.apply({ type: "readBotSkill", botId, name })).text).toContain("Ask twice.");
    const { archived } = await me.apply({ type: "removeBotSkill", botId, name, stamp: at });
    expect(await own()).toEqual([other]);
    await me.apply({ type: "restoreBotSkill", botId, archived, stamp: at });
    expect(await own()).toHaveLength(2);
  });

  it("#5080: names the skills a bot works without while it asks first, and none otherwise", async () => {
    const agents = new Map([
      ["claude", new ScriptedAgent({ turns: [] })],
      ["codex", new ScriptedAgent({ turns: [] })],
    ]);
    const { address, home } = await engine([], { agents });
    const me = await peer(address);
    await connected(me.client);
    const made = async (name: string, provider: string) => {
      const { botId } = await me.apply({
        ...{ type: "createBot", name, provider, job: "Helps.", permissions: "ask" },
        ...{ avatar: null, account: null, model: "", effort: null, stamp: stamp(me.client) },
      });
      for (const [path, text] of [
        [".claude/settings.json", '{"env":{}}'],
        [".claude/skills/menus/SKILL.md", "Plan a menu."],
        [".claude/skills/paths/SKILL.md", "Find a path."],
        [".claude/skills/paths/bin/find", ""],
      ] as const) {
        const file = join(home, "bots", botId, path);
        mkdirSync(join(file, ".."), { recursive: true });
        writeFileSync(file, text);
      }
      return botId;
    };
    const ada = await made("Ada", "claude");
    const unused = async (botId: string) =>
      (await me.apply({ type: "listUnusedSkills", botId })).names;
    expect(await unused(ada)).toEqual(["paths"]);
    expect(await unused(await made("Bo", "codex"))).toEqual([]);
    const at = stamp(me.client);
    await me.apply({ type: "setBotPermissions", botId: ada, permissions: "full", stamp: at });
    expect(await unused(ada)).toEqual([]);
    await me.apply({ type: "setBotPermissions", botId: ada, permissions: "ask", stamp: at });
    // A folder that can't be looked at says nothing.
    writeFileSync(join(home, "bots", ada, ".claude/settings.json"), "{");
    expect(await unused(ada)).toEqual([]);
  });

  it("#5249: a note is listed with when it was last written, and with no date by an older engine", async () => {
    const { address, home } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Ada", "Helps with the garden.");
    const file = join(home, "bots", botId, "memory", "beds.md");
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "Raised.");
    const at = Date.UTC(2026, 10, 9, 6, 40);
    utimesSync(file, new Date(at), new Date(at));
    const list = async (as: Peer) => (await as.apply({ type: "listMemory", botId })).files;
    expect(await list(me)).toMatchObject([{ path: "memory/beds.md", modifiedAt: at }]);
    // The reader opens it from the bot's folder, as any other file there.
    const read = { type: "readWorkspaceFile", botId, path: "memory/beds.md" } as const;
    expect(await me.apply({ ...read, size: null, key: null })).toMatchObject({
      status: "content",
      kind: "text",
      facts: { name: "beds.md", updatedAt: at },
    });
    const { listMemory } = BOT_COMMANDS;
    const older = {
      client: { read: async () => ({ files: [{ name: "memory/beds.md", size: 7, hash: "a" }] }) },
    } as unknown as Parameters<typeof listMemory>[1];
    expect((await listMemory({ type: "listMemory", botId }, older)).files).toEqual([
      { path: "memory/beds.md", hash: "a", modifiedAt: null },
    ]);
  });

  it("#3561: reads what the bot gets at the start of its next turn, its memory labelled, and changes nothing", async () => {
    const { address, home } = await engine([]);
    const me = await peer(address);
    // One that asks first is given its AGENTS.md in the text instead.
    const botId = await bot(me, "Ada", "Helps with the garden.", "full");
    writeFileSync(join(home, "bots", botId, "MEMORY.md"), "- Tomatoes by the wall.\n");

    expect((await me.apply({ type: "readTurnContext", botId })).placeholder).toBe("[task name]");
    const main = me.client.state.tasksByBot[botId]!.find((task) => task.isMain)!;
    await me.apply({ type: "renameTask", key: main.key, label: "Garden", stamp: stamp(me.client) });

    const context = await me.apply({ type: "readTurnContext", botId });
    expect(context.parts.map((part) => part.kind)).toEqual([
      "job",
      "frame",
      "memory",
      "frame",
      "situation",
    ]);
    expect(context.parts[2]).toMatchObject({ scope: "bot", file: "MEMORY.md" });
    expect(context.parts[2]!.text).toContain("Tomatoes by the wall.");
    expect(context.loads.map((file) => file.name)).toEqual(["AGENTS.md"]);
    expect(context.note).toMatch(/^<clawtrate-note>\nToday is /);
    expect(await me.apply({ type: "readTurnContext", botId })).toEqual(context);
  });

  it("#4658: lists, adds, changes and removes what is kept about the person with no bot named", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const texts = async () =>
      (await me.apply({ type: "listProfileItems" })).items.map((item) => item.text);
    await connected(me.client);
    const at = stamp(me.client);
    expect(await texts()).toEqual([]);
    await me.apply({ type: "addProfileItem", text: "Likes tea.", stamp: at });
    const [tea] = (await me.apply({ type: "listProfileItems" })).items;
    expect(tea).toMatchObject({ scope: "personal", text: "Likes tea.", source: { by: "person" } });
    const change = { type: "changeProfileItem", id: tea!.id, stamp: at } as const;
    await me.apply({ ...change, text: "Likes milk." });
    expect(await texts()).toEqual(["Likes milk."]);
    // Its id went with its old words.
    await expect(me.apply({ ...change, text: null })).rejects.toThrow(
      "That memory changed since it was listed.",
    );
    // Held to the engine it was read on, as every change of memory is.
    await expect(
      me.apply({
        type: "addProfileItem",
        text: "Likes jam.",
        stamp: { ...at, gatewayId: "other" },
      }),
    ).rejects.toThrow();
    expect(await texts()).toEqual(["Likes milk."]);
  });

  it("#6382: an edit of a memory names what it was read from, and is sent once and to that engine alone", async () => {
    const { address, home } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Ada", "Helps with the garden.");
    const file = join(home, "bots", botId, "MEMORY.md");
    writeFileSync(file, "- See [the plan](https://example.com/plan).\n- Likes tea.\n");
    const [plan] = (await me.apply({ type: "listMemoryItems", botId })).items;
    const about = { botId, id: plan!.id, revision: plan!.revision!, stamp: stamp(me.client) };
    expect(await me.apply({ type: "readMemoryItemSource", ...about })).toEqual({
      text: "See [the plan](https://example.com/plan).",
      revision: about.revision,
    });
    const text = "See [the plan](https://example.com/plan-2).";
    const edit = { type: "editMemoryItemSource", ...about, text } as const;
    const other = { ...about.stamp, gatewayId: "other" };
    await expect(me.apply({ ...edit, stamp: other })).rejects.toThrow();
    await me.apply(edit);
    expect(readFileSync(file, "utf8")).toBe(`- ${text}\n- Likes tea.\n`);
    await expect(me.apply({ ...edit, text: "See it." })).rejects.toThrow(
      "That memory changed since it was listed.",
    );

    // An engine that doesn't know the call is never asked the older way.
    const sent: string[] = [];
    const older = {
      client: {
        state: me.client.state,
        call: async (kind: string) => {
          sent.push(kind);
          throw new Error("unknown call");
        },
      },
    } as unknown as Parameters<typeof BOT_COMMANDS.editMemoryItemSource>[1];
    await expect(BOT_COMMANDS.editMemoryItemSource(edit, older)).rejects.toThrow("unknown call");
    expect(sent).toEqual(["bot.memory.edit"]);
  });

  it("#6451: a new memory is sent as typed, and an engine from before never puts its lines on one", async () => {
    const { address, home } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Ada", "Helps with the garden.");
    const at = stamp(me.client);
    const text = "Oak shelf.\n  See [the plan](https://example.com/plan).";
    const own = { type: "addMemoryItem", botId, scope: "bot", stamp: at, typed: true } as const;
    const about = { type: "addProfileItem", stamp: at, typed: true } as const;
    await me.apply({ ...own, text });
    await me.apply({ ...about, text });
    const files = [join(home, "bots", botId, "MEMORY.md"), join(home, "profile", "USER.md")];
    for (const file of files) expect(readFileSync(file, "utf8")).toBe(`- ${text}\n`);

    const sent: string[] = [];
    let refusal: Error = new NotAvailable();
    const older = {
      client: {
        state: me.client.state,
        call: async (kind: string) => {
          sent.push(kind);
          if (kind.endsWith(".write")) throw refusal;
        },
      },
    } as unknown as Parameters<typeof BOT_COMMANDS.addMemoryItem>[1];
    const keep = "to keep line breaks, spacing, links and formatting";
    await expect(BOT_COMMANDS.addMemoryItem({ ...own, text }, older)).rejects.toThrow(keep);
    await expect(BOT_COMMANDS.addProfileItem({ ...about, text }, older)).rejects.toThrow(keep);
    expect(sent.splice(0)).toEqual(["bot.memory.write", "profile.memory.write"]);
    await BOT_COMMANDS.addMemoryItem({ ...own, text: "Likes tea." }, older);
    expect(sent.splice(0)).toEqual(["bot.memory.write", "bot.memory.add"]);
    // Any other refusal stands.
    const reason = "A memory needs some text.";
    refusal = new EngineRefusal(reason);
    await expect(BOT_COMMANDS.addMemoryItem({ ...own, text: "x" }, older)).rejects.toThrow(reason);
    expect(sent).toEqual(["bot.memory.write"]);
  });

  describe.each([
    { where: "a bot's memory", type: "addMemoryItem" },
    { where: "About you", type: "addProfileItem" },
  ] as const)("#6451: a new memory in $where on an engine from before", ({ type }) => {
    /** A real engine that knows only the call it had before, with `before` in the file. */
    async function older(before: string) {
      const { address, home } = await engine([]);
      const me = await peer(address, {
        rewrite: (frame) => {
          if (/^(?:bot|profile)\.memory\.write$/.test(String(frame.kind))) frame.kind += ".later";
        },
      });
      const botId = await bot(me, "Ada", "Helps with the garden.");
      mkdirSync(join(home, "profile"), { recursive: true });
      const file =
        type === "addMemoryItem"
          ? join(home, "bots", botId, "MEMORY.md")
          : join(home, "profile", "USER.md");
      writeFileSync(file, before);
      const typed = { typed: true, stamp: stamp(me.client) } as const;
      return {
        add: (text: string) =>
          type === "addMemoryItem"
            ? me.apply({ type, botId, scope: "bot", text, ...typed })
            : me.apply({ type, text, ...typed }),
        file: () => readFileSync(file, "utf8"),
      };
    }

    it.each([
      ["another address", "See [the plan](https://example.com/two)."],
      ["an address with a title", 'See [the plan](https://example.com/one "Plan").'],
      ["bold", "See **the plan**."],
      ["code", "See `the plan`."],
      ["a comment", "See the plan.<!-- new -->"],
      ["spaces before it", "  See my plan."],
      ["a space after it", "See my plan. "],
      ["a tab before it, among blank lines", "\n\tSee my plan.\n"],
    ])("#6451: with %s it is refused, not said to be saved", async (_what, text) => {
      const before = "- See [the plan](https://example.com/one).\n";
      const e = await older(before);
      await expect(e.add(text)).rejects.toThrow(
        "Update Clawtrate on your bots' machine to keep line breaks, spacing, links and formatting.",
      );
      expect(e.file()).toBe(before);
    });

    it.each([
      ["Likes tea.", "Likes tea."],
      ["\r\nLikes tea.\r\n\r\n", "Likes tea."],
      ["Weekly list: https://example.com/weekly_list?a=1", undefined],
      ["Costs $5 * 2 (not [6]), 3 < 4", undefined],
      ["- Likes tea.", undefined],
    ])("#6451: plain words on one line are still saved: %j", async (text, line = text) => {
      const e = await older("- Runs on Fridays.\n");
      await e.add(text);
      expect(e.file()).toBe(`- Runs on Fridays.\n\n- ${line}\n`);
    });
  });

  it("#6390: a memory is removed as it was listed, and what the removal answers puts it back once", async () => {
    const { address, home } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Ada", "Helps with the garden.");
    const file = join(home, "bots", botId, "MEMORY.md");
    const before = "- See [the plan](https://example.com/plan).\n- Likes tea.\n";
    writeFileSync(file, before);
    const [plan] = (await me.apply({ type: "listMemoryItems", botId })).items;
    const at = stamp(me.client);
    const removal = { botId, id: plan!.id, revision: plan!.revision!, stamp: at };
    const other = { ...at, gatewayId: "other" };
    await expect(
      me.apply({ type: "removeMemoryItem", ...removal, stamp: other }),
    ).rejects.toThrow();
    const cut = await me.apply({ type: "removeMemoryItem", ...removal });
    expect(cut.text).toBe("- See [the plan](https://example.com/plan).\n");
    expect(readFileSync(file, "utf8")).toBe("- Likes tea.\n");

    const undo = { type: "putMemoryItemBack", botId, ...cut, stamp: at } as const;
    await expect(me.apply({ ...undo, stamp: other })).rejects.toThrow();
    // Refused while the file is another, in the words a screen shows, and still good after.
    writeFileSync(file, "- Likes coffee.\n");
    await expect(me.apply(undo)).rejects.toThrow("This file changed since it was read.");
    expect(readFileSync(file, "utf8")).toBe("- Likes coffee.\n");
    writeFileSync(file, "- Likes tea.\n");
    await me.apply(undo);
    await me.apply(undo);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("F-627: a short edit cannot overwrite a full personality, even with its current digest", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Wren", "Plans walks.");
    const at = stamp(me.client);
    const read = () => me.apply({ type: "readBotInstructions", botId, stamp: at });
    const save = { type: "setBotJob", botId, stamp: at, job: "Plans hikes." } as const;
    for (const job of ["# Trail guide\n\nRemember the weather.", "Long notes. ".repeat(60)]) {
      const original = (await read())[1]!;
      const content = job + "\n";
      await me.apply({
        type: "writeBotInstruction",
        botId,
        stamp: at,
        name: "SOUL.md",
        content,
        expectedHash: original.hash,
      });
      await expect(me.apply({ ...save, expected: jobDigest("Plans walks.") })).rejects.toThrow(
        JOB_CHANGED,
      );
      await expect(me.apply({ ...save, expected: jobDigest(job) })).rejects.toThrow(
        EDIT_PERSONALITY,
      );
      await expect(me.apply(save)).rejects.toThrow(EDIT_PERSONALITY);
      expect((await read())[1]!.text).toBe(content);
    }
  });

  it("F-040: instructions larger than the editor can send stay readable in full", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Wren", "Plans walks.");
    const read = () => me.apply({ type: "readBotInstructions", botId, stamp: stamp(me.client) });
    const { hash } = (await read())[1]!;
    const text = "é".repeat(MAX_INSTRUCTION_EDIT_BYTES / 2) + "\nThe last line.";
    await me.client.call("bot.file.write", { botId, name: "SOUL.md", text, hash });
    expect((await read())[1]).toMatchObject({ tooLong: true, text });
  });

  it("F-627: a cleared Personality is no job, and a save is held to that, not to the job before it", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Ada", "Helps with the garden.");
    const at = stamp(me.client);
    const soul = async (content: string) => {
      const [, read] = await me.apply({ type: "readBotInstructions", botId, stamp: at });
      const write = { type: "writeBotInstruction", botId, name: "SOUL.md", stamp: at } as const;
      await me.apply({ ...write, content, expectedHash: read!.hash });
    };
    const job = async () => (await me.apply({ type: "readBotJob", botId })).job;

    // Nonblank text is the job as it is.
    await soul("  Brisk and exact.\n\nKind.\n");
    expect(await job()).toBe("  Brisk and exact.\n\nKind.");
    await soul(" \n\t\n");
    expect(await job()).toBeNull();
    await soul("");
    expect(await job()).toBeNull();

    // A field that opened on the job before the clear is refused, and the clear stays.
    const save = { type: "setBotJob", botId, job: "Weeds the beds.", stamp: at } as const;
    await expect(
      me.apply({ ...save, expected: jobDigest("  Brisk and exact.\n\nKind.") }),
    ).rejects.toThrow(JOB_CHANGED);
    const [, read] = await me.apply({ type: "readBotInstructions", botId, stamp: at });
    expect(read).toMatchObject({ missing: false, text: "" });
    // One that opened on no job saves.
    await me.apply({ ...save, expected: jobDigest(null) });
    expect(await job()).toBe("Weeds the beds.");
  });

  it("saves a bot's picture held to the one Edit picture opened on, and deletes a bot with its files", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Ada");
    const at = stamp(me.client);
    const avatar = `data:image/png;base64,${PNG}`;

    const { read } = await me.apply({ type: "readBotPicture", botId, stamp: at });
    expect(read).toBeNull();
    const save = { type: "setBotPicture", botId, avatar, expected: null, stamp: at } as const;
    expect(await me.apply({ ...save, read })).toEqual({ confirmed: true });
    expect((await me.apply({ type: "readBotPicture", botId, stamp: at })).read).toBe(
      pictureDigest(avatar),
    );
    // What Edit picture opened on is not the picture now: nothing is written.
    const stale = me.apply({ ...save, read: null });
    await expect(stale).rejects.toBeInstanceOf(PictureSaveRefused);
    await expect(stale).rejects.toThrow(PICTURE_REFUSED["picture-changed"]);

    const shown = await me.apply({ type: "readBotDelete", botId });
    expect(shown).toMatchObject({
      listed: true,
      name: "Ada",
      confirm: { text: "Ada", by: "name" },
      // Always the bot's own folder with its creation time: the delete dialog's lines for no
      // creation record or an unknown folder are never drawn on the engine.
      folder: "own",
      createdAt: expect.any(Number),
    });
    expect(canRemoveFolder(shown)).toBe(true);
    const remove = {
      type: "deleteBot",
      botId,
      stamp: at,
      deleteFiles: true,
      reviewed: reviewOf(shown),
    } as const;
    expect(await me.apply({ ...remove, typed: "Bob" })).toMatchObject({ kind: "not-sent" });
    expect(await me.apply({ ...remove, typed: "Ada" })).toMatchObject({
      kind: "answered",
      deleteFiles: true,
      purgeFailed: false,
      folder: "deleted",
    });
    expect(me.client.bot(botId)).toBeUndefined();
    expect(me.client.state.bots).toEqual([]);
    expect((await me.apply({ type: "readBotDelete", botId })).listed).toBe(false);
  });
});

describe("deleting a bot the dialog no longer shows as it is", () => {
  it("F-050: anything the dialog showed that changed sends nothing: gone, replaced, renamed", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me, "Ada");
    const removals = () =>
      me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === "bot.remove");
    const reviewed = reviewOf(await me.apply({ type: "readBotDelete", botId }));
    const remove = {
      type: "deleteBot",
      botId,
      stamp: stamp(me.client),
      deleteFiles: false,
      reviewed,
      typed: "Ada",
    } as const;

    // A dialog that showed another bot made under the same id.
    expect(
      await me.apply({ ...remove, reviewed: { ...reviewed, createdAt: reviewed.createdAt! + 1 } }),
    ).toMatchObject({ kind: "changed", reason: "replaced" });
    await me.apply({ type: "renameBot", botId, name: "Bea", seen: "Ada", stamp: stamp(me.client) });
    await until(me.client, () => me.client.bot(botId)?.name === "Bea");
    expect(await me.apply(remove)).toMatchObject({ kind: "changed", reason: "changed" });
    expect(removals()).toEqual([]);

    const fresh = reviewOf(await me.apply({ type: "readBotDelete", botId }));
    expect(await me.apply({ ...remove, reviewed: fresh, typed: "Bea" })).toMatchObject({
      kind: "answered",
    });
    expect(removals()).toHaveLength(1);
    expect(await me.apply(remove)).toMatchObject({ kind: "changed", reason: "gone" });
    expect(removals()).toHaveLength(1);
  });
});

describe("Undo of a delete that kept the bot's folder", () => {
  /** Ada, deleted with her folder kept as the dialog does it, on a peer made with `options`. */
  async function deleted(options: Parameters<typeof peer>[1] = {}) {
    const { address, home } = await engine([]);
    const me = await peer(address, options);
    const botId = await bot(me, "Ada");
    await me.apply({ type: "newTask", botId, label: "Plan" });
    const tasks = me.client.state.tasksByBot[botId];
    const shown = await me.apply({ type: "readBotDelete", botId });
    expect(shown).toMatchObject({ restorable: true, ends: { accounts: false, links: false } });
    const at = stamp(me.client);
    await me.apply({
      type: "deleteBot",
      ...{ botId, stamp: at, deleteFiles: false, reviewed: reviewOf(shown), typed: "Ada" },
    });
    expect(me.client.state.bots).toEqual([]);
    const undo = () => me.apply({ type: "restoreBot", botId, stamp: at });
    const sent = () =>
      me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === "bot.restore");
    return { address, home, me, botId, tasks, at, undo, sent };
  }

  it("#4726: the bot is back with its tasks here and in another window, and a second Undo sends nothing", async () => {
    const { address, me, botId, tasks, undo, sent } = await deleted();
    const other = await peer(address);
    await connected(other.client);
    expect(other.client.state.bots).toEqual([]);
    expect(await undo()).toEqual({ kind: "restored" });
    expect(me.client.state.bots.map((each) => each.name)).toEqual(["Ada"]);
    expect(me.client.state.tasksByBot[botId]).toEqual(tasks);
    await until(other.client, (state) => state.bots.some((each) => each.id === botId));
    expect(await undo()).toEqual({ kind: "restored" });
    expect(sent()).toHaveLength(1);
  });

  it("#7389: with its name taken meanwhile in another window the bot is back with a number, and says so", async () => {
    const { address, me, botId, tasks, undo } = await deleted();
    const other = await peer(address);
    await connected(other.client);
    await bot(other, "Ada");
    expect(await undo()).toEqual({ kind: "restored", name: "Ada 2" });
    expect(me.client.state.bots.map((each) => each.name).toSorted()).toEqual(["Ada", "Ada 2"]);
    expect(me.client.state.tasksByBot[botId]).toEqual(tasks);
  });

  it("#4726: with another folder in its place the bot stays deleted, and Undo works once that is gone", async () => {
    const { home, me, botId, undo, sent } = await deleted();
    const place = join(home, "bots", botId);
    mkdirSync(place);
    const message = `Another folder called ${botId} is in its place. Move or rename that folder, then try again.`;
    const taken = { kind: "refused", message, again: true, answered: true };
    expect(await undo()).toEqual(taken);
    // The same reason again is this try's own answer.
    expect(await undo()).toEqual(taken);
    expect(me.client.state.bots).toEqual([]);
    rmSync(place, { recursive: true });
    expect(await undo()).toEqual({ kind: "restored" });
    expect(sent()).toHaveLength(3);
  });

  it("#8068: a final refusal of Undo asks once for the current list of bots", async () => {
    const { home, me, undo } = await deleted();
    rmSync(join(home, "bots", ".removed"), { recursive: true });
    const follows = () =>
      me.sockets
        .flatMap((socket) => socket.sent)
        .filter((frame) => frame.t === "follow" && frame.stream === "shell");
    const before = follows().length;
    const list = Promise.withResolvers<void>();
    me.hold.when = (frame) => frame.t === "shell" && follows().length > before;
    me.hold.onHeld = list.resolve;
    const answer = undo();
    expect(await Promise.race([list.promise.then(() => "list"), answer.then(() => "answer")])).toBe(
      "list",
    );
    me.hold.frames[0]!.deliver();
    expect(await answer).toMatchObject({ kind: "refused", again: false });
    expect(follows()).toHaveLength(before + 1);
  });

  it("#8068: losing the list after a final refusal ends the wait without offering Undo again", async () => {
    const { home, me, undo } = await deleted();
    rmSync(join(home, "bots", ".removed"), { recursive: true });
    me.cut.after = (frame) => frame.t === "follow" && frame.stream === "shell";
    expect(await undo()).toEqual({ kind: "refused", message: "Its folder is gone.", again: false });
    expect(me.cut.after).toBeNull();
  });

  it("#4726: with its folder gone, the bot stays deleted and Undo isn't offered again", async () => {
    const { home, me, undo } = await deleted();
    rmSync(join(home, "bots", ".removed"), { recursive: true });
    const message = "Its folder is gone.";
    expect(await undo()).toEqual({ kind: "refused", message, again: false });
    expect(me.client.state.bots).toEqual([]);
  });

  it("#4726: an engine without the command is said, and Undo isn't offered again", async () => {
    const { me, undo } = await deleted({
      rewrite: (frame) => {
        if (frame.kind === "bot.restore") frame.kind = "bot.unheard";
      },
    });
    const message = "This engine can't bring it back.";
    expect(await undo()).toEqual({ kind: "refused", message, again: false });
    expect(me.client.state.bots).toEqual([]);
  });

  it("#4726: Undo is held to the engine, not to the connection the bot was deleted on", async () => {
    const { me, botId, at, sent } = await deleted();
    const elsewhere = { ...at, gatewayId: "another" };
    expect(await me.apply({ type: "restoreBot", botId, stamp: elsewhere })).toEqual({
      kind: "refused",
      message: "Clawtrate is connected to another computer now.",
      again: false,
    });
    expect(sent()).toEqual([]);
    // As after the same engine restarted, which counts the connection's target up.
    const before = { ...at, target: at.target - 1 };
    expect(await me.apply({ type: "restoreBot", botId, stamp: before })).toEqual({
      kind: "restored",
    });
  });

  it("#4726: a connection that drops before the answer says so at once, and Undo works when it is back", async () => {
    const { me, undo, sent } = await deleted();
    me.cut.after = (frame) => frame.kind === "bot.restore";
    expect(await undo()).toEqual({
      kind: "refused",
      message: "The connection dropped before the answer came.",
      again: true,
    });
    expect(await undo()).toEqual({
      kind: "refused",
      message: "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
      again: true,
    });
    me.clock.advance(RETRY_FIRST_MS);
    await connected(me.client);
    // The reconnect sent nothing by itself.
    expect(sent()).toHaveLength(1);
    expect(await undo()).toEqual({ kind: "restored" });
  });
});

describe("where a bot deleted for good left its folder", () => {
  /** Deletes `botId` for good through the session, as the delete dialog does. */
  const deleteForGood = async (me: Peer, botId: string) => {
    const shown = await me.apply({ type: "readBotDelete", botId });
    return me.apply({
      type: "deleteBot",
      botId,
      stamp: stamp(me.client),
      deleteFiles: true,
      reviewed: reviewOf(shown),
      typed: "Ada",
    });
  };

  it("is the Trash, told before the bot leaves the list, and the answer says so", async () => {
    const home = tempDir("home-");
    mkdirSync(join(home, ".Trash"));
    const { address } = await engine([], { trash: { platform: "darwin", home, env: {} } });
    const me = await peer(address);
    const botId = await bot(me, "Ada");
    const told: (BotPurged & { listed: boolean })[] = [];
    const stop = me.client.onBotPurged((purged) => {
      told.push({ ...purged, listed: me.client.bot(botId) !== undefined });
    });
    expect(await deleteForGood(me, botId)).toMatchObject({
      kind: "answered",
      purgeFailed: false,
      folder: "trash",
    });
    expect(told).toEqual([{ botId, folder: "trash", listed: true }]);
    expect(me.client.bot(botId)).toBeUndefined();
    expect(readdirSync(join(home, ".Trash"))).toEqual([botId]);
    stop();
  });

  it("is left unsaid when the frame never comes", async () => {
    const { address } = await engine([]);
    const me = await peer(address, { drop: (frame) => frame.t === "bot.purged" });
    const botId = await bot(me, "Ada");
    const answer = await deleteForGood(me, botId);
    expect(answer).toMatchObject({ kind: "answered", deleteFiles: true, purgeFailed: false });
    expect(answer).not.toHaveProperty("folder");
    expect(me.client.bot(botId)).toBeUndefined();
  });
});

describe("deleting a bot whose task is running", () => {
  /** Ada, with a task whose turn runs until it is stopped, on a peer made with `options`. */
  async function working(options: Parameters<typeof peer>[1] = {}) {
    const forever = { sleep: () => new Promise<void>(() => {}) };
    const { address } = await engine([[{ type: "pause", ms: 1 }]], { agent: { clock: forever } });
    const me = await peer(address, options);
    const botId = await bot(me, "Ada");
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    await me.apply({ type: "sendMessage", key, text: "Wait", mode: "auto", attachmentIds: [] });
    await until(me.client, () => me.client.record(key)?.turns[0]?.status === "running");
    return { me, botId, key };
  }

  const remove = async (me: Peer, botId: string, deleteFiles: boolean) => {
    const shown = await me.apply({ type: "readBotDelete", botId });
    return me.apply({
      type: "deleteBot",
      botId,
      stamp: stamp(me.client),
      deleteFiles,
      reviewed: reviewOf(shown),
      typed: "Ada",
    });
  };

  const sent = (me: Peer) =>
    me.sockets
      .flatMap((socket) => socket.sent)
      .filter((frame) => frame.kind === "turn.stop" || frame.kind === "bot.remove")
      .map((frame) => [frame.kind, frame.payload]);

  for (const deleteFiles of [false, true]) {
    it(`asks the engine to stop the bot's own turns and remove it, ${deleteFiles ? "with its folder" : "its folder kept"}`, async () => {
      const { me, botId, key } = await working();
      expect(await remove(me, botId, deleteFiles)).toMatchObject({
        kind: "answered",
        deleteFiles,
        purgeFailed: false,
      });
      // How many apps the dialog named, where they go for good.
      const said = { botId, stopWork: true, ...(deleteFiles && { reviewedApps: 0 }) };
      expect(sent(me)).toEqual([["bot.remove", said]]);
      expect((await me.apply({ type: "readBotDelete", botId })).listed).toBe(false);
      // A bot whose folder is kept keeps its tasks on the engine: the turn's end is read back.
      if (!deleteFiles) expect(me.client.record(key)?.turns[0]?.status).toBe("stopped");
    });
  }

  it("leaves the bot as it was on an engine that doesn't stop it, and says why", async () => {
    // An engine before `stopWork` ignores it.
    const { me, botId, key } = await working({
      rewrite: (frame) => {
        if (frame.kind === "bot.remove") delete (frame.payload as { stopWork?: true }).stopWork;
      },
    });
    expect(await remove(me, botId, false)).toEqual({
      kind: "not-sent",
      message: "That bot is working on a task. Stop it first.",
    });
    expect((await me.apply({ type: "readBotDelete", botId })).listed).toBe(true);
    expect(me.client.record(key)?.turns[0]).toMatchObject({
      status: "running",
      stopRequested: false,
    });
  });
});

/** A one-pixel PNG. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe("F-026, F-038, F-039: a name or label changed elsewhere, on the engine", () => {
  /** Two windows on one engine, both showing the bot `Ada`. */
  async function two() {
    const { address } = await engine([]);
    const me = await peer(address);
    const them = await peer(address);
    const botId = await bot(me, "Ada");
    await until(them.client, (state) => state.bots.some((each) => each.id === botId));
    return { me, them, botId };
  }
  const sent = (who: Peer, kind: string) =>
    who.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);
  const nameOf = (who: Peer, botId: string) => who.client.bot(botId)?.name;
  const labelOf = (who: Peer, botId: string) => who.client.bot(botId)?.label;
  /** Holds every shell sent to `who`: its view stays as it was until `release`. */
  const stale = (who: Peer) => {
    who.hold.when = (frame) => frame.t === "shell" || frame.t === "result";
    return () => {
      who.hold.when = null;
      for (const held of who.hold.frames.splice(0)) held.deliver();
    };
  };
  /** Lets `who`'s held frames through once a command's answer is among them. */
  const releaseOnAnswer = (who: Peer, release: () => void) => {
    who.hold.onHeld = () => {
      if (who.hold.frames.some(({ frame }) => frame.t === "result")) release();
    };
  };

  it("refuses a rename sent from a view that missed another window's, and keeps that one", async () => {
    const { me, them, botId } = await two();
    const release = stale(them);
    await me.apply({ type: "renameBot", botId, name: "Bea", seen: "Ada", stamp: stamp(me.client) });
    await until(me.client, () => nameOf(me, botId) === "Bea");
    expect(nameOf(them, botId)).toBe("Ada");

    // Still showing Ada, the other window's rename goes held to it: the engine refuses it, and
    // the field is told the name it was renamed to, which the shell before the answer carried.
    releaseOnAnswer(them, release);
    const rename = { type: "renameBot", botId, name: "Cleo", stamp: stamp(them.client) } as const;
    await expect(them.apply({ ...rename, seen: "Ada" })).rejects.toThrow(
      renamedElsewhere("Ada", "Bea"),
    );
    expect(sent(them, "bot.rename")).toMatchObject([{ payload: { name: "Cleo", was: "Ada" } }]);
    expect(nameOf(them, botId)).toBe("Bea");
    // Sent again from the same field it is refused before it goes.
    await expect(them.apply({ ...rename, seen: "Ada" })).rejects.toThrow(
      renamedElsewhere("Ada", "Bea"),
    );
    expect(sent(them, "bot.rename")).toHaveLength(1);

    // The second Enter holds it to the name just shown, and replaces it.
    await them.apply({ ...rename, seen: "Bea" });
    await until(me.client, () => nameOf(me, botId) === "Cleo");
    // A change after that is caught again.
    await me.apply({
      type: "renameBot",
      botId,
      name: "Dot",
      seen: "Cleo",
      stamp: stamp(me.client),
    });
    await until(them.client, () => nameOf(them, botId) === "Dot");
    await until(me.client, () => nameOf(me, botId) === "Dot");
    await expect(them.apply({ ...rename, name: "Eve", seen: "Bea" })).rejects.toThrow(
      renamedElsewhere("Bea", "Dot"),
    );
    expect(nameOf(me, botId)).toBe("Dot");
  });

  it("refuses a label added, changed or taken away elsewhere since its field opened", async () => {
    const { me, them, botId } = await two();
    const label = (who: Peer, to: string, seen: string | null) =>
      who.apply({ type: "setBotLabel", botId, label: to, seen, stamp: stamp(who.client) });
    for (const [before, after] of [
      [null, "Weekly"],
      ["Weekly", "Daily"],
      ["Daily", ""],
    ] as const) {
      const release = stale(them);
      await label(me, after, before);
      await until(me.client, () => labelOf(me, botId) === (after || null));
      releaseOnAnswer(them, release);
      const refused = label(them, "Mine", before);
      await expect(refused).rejects.toBeInstanceOf(LabelChangedError);
      await expect(refused).rejects.toThrow(labelChangedElsewhere(after || null));
      expect(labelOf(me, botId)).toBe(after || null);
    }
    expect(sent(them, "bot.update").map((frame) => frame.payload)).toEqual([
      { botId, label: "Mine", labelWas: null },
      { botId, label: "Mine", labelWas: "Weekly" },
      { botId, label: "Mine", labelWas: "Daily" },
    ]);
    // Held to the label just shown, it is taken.
    await label(them, "Mine", null);
    await until(me.client, () => labelOf(me, botId) === "Mine");
  });

  it("holds each field to its own: a label changed elsewhere doesn't stop a rename", async () => {
    const { me, them, botId } = await two();
    await me.apply({
      type: "setBotLabel",
      botId,
      label: "Weekly",
      seen: null,
      stamp: stamp(me.client),
    });
    await until(them.client, () => labelOf(them, botId) === "Weekly");
    await them.apply({
      type: "renameBot",
      botId,
      name: "Bea",
      seen: "Ada",
      stamp: stamp(them.client),
    });
    await until(me.client, () => nameOf(me, botId) === "Bea");
    await them.apply({
      type: "setBotLabel",
      botId,
      label: "Daily",
      seen: "Weekly",
      stamp: stamp(them.client),
    });
    await until(me.client, () => labelOf(me, botId) === "Daily");
    expect(nameOf(me, botId)).toBe("Bea");
  });
});

it("#8113: import needs an engine that offers it and both changes stay on the engine first read", async () => {
  const { address } = await engine([]);
  const me = await peer(address);
  const botId = await bot(me, "Ada", "Plans the garden.");
  const list = { type: "listMemoryItems", botId } as const;
  const older = { client: { read: async () => ({ items: [] }) } } as unknown as Parameters<
    typeof BOT_COMMANDS.listMemoryItems
  >[1];
  expect(await BOT_COMMANDS.listMemoryItems(list, older)).toEqual({ items: [], unread: [] });
  expect((await me.apply(list)).importNotes).toBe(true);
  const at = stamp(me.client);
  const other = { ...at, gatewayId: "other" };
  const add = {
    type: "importMemoryNotes" as const,
    botId,
    notes: [{ name: "Garden.txt", text: "Plant mint." }],
  };
  await expect(me.apply({ ...add, stamp: other })).rejects.toThrow();
  expect((await me.apply(list)).items).toEqual([]);
  const { undo } = await me.apply({ ...add, stamp: at });
  const takeBack = { type: "undoMemoryImport", botId, undo } as const;
  await expect(me.apply({ ...takeBack, stamp: other })).rejects.toThrow();
  expect((await me.apply(list)).items).toHaveLength(1);
  expect(await me.apply({ ...takeBack, stamp: at })).toEqual({ removed: 1 });
});
