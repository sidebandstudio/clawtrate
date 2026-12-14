// A bot's own files through the session: its instructions and its memory.
import {
  canRemoveFolder,
  JOB_CHANGED,
  EDIT_PERSONALITY,
  jobDigest,
  MAX_INSTRUCTION_EDIT_BYTES,
  PICTURE_REFUSED,
  pictureDigest,
  PictureSaveRefused,
  reviewOf,
} from "@clawtrate/core";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { CHANGED_SINCE_READ, type BotPurged } from "../src/index.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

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
      expect(sent(me)).toEqual([["bot.remove", { botId, stopWork: true }]]);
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
