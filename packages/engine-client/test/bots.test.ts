// A bot's own files through the session: its instructions and its memory.
import {
  canRemoveFolder,
  JOB_CHANGED,
  EDIT_PERSONALITY,
  LabelChangedError,
  labelChangedElsewhere,
  renamedElsewhere,
  jobDigest,
  MAX_INSTRUCTION_EDIT_BYTES,
  PICTURE_REFUSED,
  parseBridgeCommand,
  pictureDigest,
  PictureSaveRefused,
  reviewOf,
  type BotDeleteRead,
} from "@clawtrate/core";
import { ScriptedAgent } from "@clawtrate/agents";
import { mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { BOT_COMMANDS } from "../src/commands/bots.ts";
import { CHANGED_SINCE_READ, RETRY_FIRST_MS, type BotPurged } from "../src/index.ts";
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

describe("the chats a bot's Delete question covers", () => {
  const remove = (me: Peer, shown: BotDeleteRead, deleteFiles: boolean) => {
    const command = parseBridgeCommand({
      type: "deleteBot",
      botId: shown.botId,
      stamp: shown.stamp,
      deleteFiles,
      reviewed: reviewOf(shown),
      typed: shown.confirm.text,
    });
    if (command.type !== "deleteBot") throw new Error("Expected Delete.");
    return me.apply(command);
  };

  const sent = (me: Peer, kind: string) =>
    me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);

  it.each([false, true])(
    "#5911: a finished conversation after the warning survives until reviewed again, folder removal = %s",
    async (deleteFiles) => {
      const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
      const me = await peer(address, {
        reshape(frame) {
          if (frame.kind === "bot-changed") frame.reason = "Changed elsewhere.";
        },
      });
      const botId = await bot(me);
      const writer = await peer(address);
      await until(writer.client, () => writer.client.bot(botId));
      const { key } = await writer.apply({ type: "newTask", botId, label: "Plan" });
      const shown = await me.apply({ type: "readBotDelete", botId });
      await writer.apply({ type: "openSession", key });
      await writer.apply({
        type: "sendMessage",
        key,
        text: "Keep this",
        mode: "auto",
        attachmentIds: [],
      });
      await until(writer.client, () => writer.client.record(key)?.turns[0]?.status === "finished");

      const answer = await remove(me, shown, deleteFiles);
      expect(answer).toMatchObject({ kind: "changed", reason: "messages" });
      expect(sent(me, "bot.remove")[0]?.payload).toMatchObject({ ifRevision: shown.revision });
      expect(sent(me, "bot.purge")).toHaveLength(0);
      expect(writer.client.bot(botId)?.status).toBe("ready");
      expect(writer.client.record(key)?.messages.map((m) => m.text)).toContain("Keep this");
      if (answer.kind !== "changed") throw new Error("Expected another question.");
      expect(answer.read.revision).toMatch(/^[a-f0-9]{64}$/);
      expect(answer.read.revision).not.toBe(shown.revision);
      expect(sent(me, "bot.delete.review")).toHaveLength(2);
      expect(sent(me, "bot.teams")).toHaveLength(0);
      expect(await remove(me, answer.read, deleteFiles)).toMatchObject({
        kind: "answered",
        purgeFailed: false,
      });
      if (deleteFiles) {
        expect(sent(me, "bot.purge")[0]?.payload).toMatchObject({ ifRemoval: expect.any(String) });
      }
    },
  );

  it("#5911: an old Delete leaves a new chat's run and its waiting message alone", async () => {
    const forever = { sleep: () => new Promise<void>(() => {}) };
    const { address } = await engine([[{ type: "pause", ms: 1 }]], { agent: { clock: forever } });
    const me = await peer(address);
    const botId = await bot(me);
    const shown = await me.apply({ type: "readBotDelete", botId });
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    await me.apply({ type: "sendMessage", key, text: "Wait", mode: "auto", attachmentIds: [] });
    const turns = () => me.client.record(key)?.turns;
    await until(me.client, () => turns()?.[0]?.status === "running");
    await me.apply({ type: "sendMessage", key, text: "Next", mode: "queue", attachmentIds: [] });
    await until(me.client, () => turns()?.some((turn) => turn.status === "queued"));
    expect(await remove(me, shown, false)).toMatchObject({ kind: "changed", reason: "messages" });
    expect(turns()).toMatchObject([
      { status: "running", stopRequested: false },
      { status: "queued" },
    ]);
  });

  it("#5911: the first words of a reply already under way leave Delete bot valid", async () => {
    let write = () => {};
    const ready = new Promise<void>((resolve) => (write = resolve));
    const sleep = (ms: number) => (ms === 1 ? ready : new Promise<void>(() => {}));
    const { address } = await engine(
      [
        [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["First words"], unfinished: true },
          { type: "pause", ms: 2 },
        ],
      ],
      { agent: { clock: { sleep } } },
    );
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, label: null, text: "Start" });
    await me.apply({ type: "openSession", key });
    await until(me.client, () => me.client.record(key)?.turns[0]?.status === "running");
    const shown = await me.apply({ type: "readBotDelete", botId });
    write();
    await until(me.client, () => me.client.record(key)?.messages.at(-1)?.text === "First words");
    expect(await remove(me, shown, false)).toMatchObject({ kind: "answered" });
    expect(shown.revision).toMatch(/^[a-f0-9]{64}$/);
  });

  it("#5911: a delayed purge cannot take a later removal after Undo", async () => {
    const { address } = await engine([]);
    let lost = true;
    const me = await peer(address, { withhold: (frame) => lost && frame.kind === "bot.purge" });
    const botId = await bot(me);
    const shown = await me.apply({ type: "readBotDelete", botId });
    const pending = remove(me, shown, true);
    await expect.poll(() => sent(me, "bot.purge").length).toBe(1);
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");

    const other = await peer(address);
    await connected(other.client);
    const undo = () => other.apply({ type: "restoreBot", botId, stamp: stamp(other.client) });
    expect(await undo()).toEqual({ kind: "restored" });
    const { key } = await other.apply({ type: "newTask", botId, label: "New work" });
    // Leave the engine's clock alone. The two moves can have the very same folder name.
    const again = await other.apply({ type: "readBotDelete", botId });
    expect(await remove(other, again, false)).toMatchObject({ kind: "answered" });

    lost = false;
    me.clock.advance(RETRY_FIRST_MS);
    expect(await pending).toMatchObject({ kind: "unconfirmed", deleteFiles: true });
    const purges = sent(me, "bot.purge");
    expect(purges).toEqual([purges[0], purges[0]]);
    expect(await undo()).toEqual({ kind: "restored" });
    expect(other.client.state.tasksByBot[botId]?.some((task) => task.key === key)).toBe(true);
  });

  it.each(["bot.remove", "bot.purge"])(
    "#5911: after a reconnect to an older engine the app never repeats a guarded %s",
    async (kind) => {
      const { address } = await engine([]);
      let lost = true;
      const me = await peer(address, {
        withhold: (frame) => lost && frame.kind === kind,
        reshape(frame) {
          if (!lost && frame.t === "welcome") delete frame.botDeleteGuards;
        },
      });
      const botId = await bot(me);
      const shown = await me.apply({ type: "readBotDelete", botId });
      const pending = remove(me, shown, true);
      await expect.poll(() => sent(me, kind).length).toBe(1);
      me.sockets.at(-1)!.socket.terminate();
      await until(me.client, (state) => state.connection.status === "reconnecting");
      lost = false;
      me.clock.advance(RETRY_FIRST_MS);
      expect(await pending).toMatchObject({ kind: "unconfirmed" });
      expect(sent(me, kind)).toHaveLength(1);
    },
  );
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

  it("#4726: with another folder in its place the bot stays deleted, and Undo works once that is gone", async () => {
    const { home, me, botId, undo, sent } = await deleted();
    const place = join(home, "bots", botId);
    mkdirSync(place);
    const taken = { kind: "refused", message: "Another folder is in its place.", again: true };
    expect(await undo()).toEqual(taken);
    // The same reason again is this try's own answer.
    expect(await undo()).toEqual(taken);
    expect(me.client.state.bots).toEqual([]);
    rmSync(place, { recursive: true });
    expect(await undo()).toEqual({ kind: "restored" });
    expect(sent()).toHaveLength(3);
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
      message: "Not connected to the engine.",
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
      expect(sent(me)).toEqual([
        ["bot.remove", { botId, stopWork: true, ifRevision: expect.any(String) }],
      ]);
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
