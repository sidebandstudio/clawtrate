// A bot's own files through the session: its instructions and its memory.
import { JOB_CHANGED, jobDigest } from "@clawtrate/core";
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
    const listed = await me.apply({ type: "listMemory", botId });
    expect(listed.files.map((file) => [file.path, file.hash])).toContainEqual([
      "MEMORY.md",
      now.hash,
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
});
