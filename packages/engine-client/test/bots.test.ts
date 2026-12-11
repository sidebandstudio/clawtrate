// A bot's own files through the session: its instructions and its memory.
import {
  canRemoveFolder,
  JOB_CHANGED,
  jobDigest,
  PICTURE_REFUSED,
  pictureDigest,
  PictureSaveRefused,
  reviewOf,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { CHANGED_SINCE_READ } from "../src/index.ts";
import { bot, engine, peer, stamp } from "./engine.ts";

describe("a bot's files on the engine", () => {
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
    });
    expect(me.client.bot(botId)).toBeUndefined();
    expect(me.client.state.bots).toEqual([]);
    expect((await me.apply({ type: "readBotDelete", botId })).listed).toBe(false);
  });
});

/** A one-pixel PNG. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
