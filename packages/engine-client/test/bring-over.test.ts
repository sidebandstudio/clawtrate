// Bringing bots over through the client, from a made-up OpenClaw home in a temporary folder: the
// homes and bots it reads, the run's progress in the state, the routines that come over paused by
// their reason, the line where a main chat ends, and Undo.
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { avatarFor, choiceFromPicture, defaultAvatar } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { creatureOf } from "../../ui/src/import/run.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { makeHome, message, writeChat } from "../../import/test/make-home.ts";
import { engine, peer, until } from "./engine.ts";

async function broughtOver() {
  const made = makeHome();
  const { address } = await engine([], {
    importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
  });
  const me = await peer(address);
  const homes = await me.apply({ type: "importHomes" });
  expect(homes).toEqual([
    {
      id: expect.stringMatching(/^openclaw-/),
      product: "openclaw",
      name: "openclaw",
      readable: true,
    },
  ]);
  const home = homes[0]!.id;
  const preview = await me.apply({ type: "importPreview", home });
  expect(preview.bots.map((bot) => [bot.name, bot.before])).toEqual([
    ["Pebble", false],
    ["Scout", false],
  ]);
  const bots = preview.bots.map((bot) => bot.source);
  // Each bot's creature as the list shows it, sent with the start, as the list sends it.
  const pictures = Object.fromEntries(
    bots.map((source) => [source, creatureOf(source).split(",")[1] as string]),
  );
  const { importId } = await me.apply({
    type: "importStart",
    home,
    bots,
    agent: "codex",
    pictures,
  });
  // The run's counts are in the state while it runs, and leave it when it ends.
  await until(me.client, (state) => state.engineImport === undefined);
  const result = await me.apply({ type: "importResult", importId });
  expect(result.status).toBe("done");
  return { me, home, importId, result, preview, made };
}

describe("bringing bots over through the client", () => {
  it("arrives with the creature it was listed with, and names the routines that can't run here", async () => {
    const { me, preview, result } = await broughtOver();
    const ids = result.bots.map((bot) => bot.botId);
    const arrived = await until(me.client, (state) => {
      const bots = ids.map((id) => state.bots.find((bot) => bot.id === id));
      return bots.every((bot) => bot?.avatarUrl) && bots;
    });
    expect(arrived.map((bot) => avatarFor(bot!))).toEqual(
      preview.bots.map((bot) => ({
        kind: "creature",
        choice: choiceFromPicture(creatureOf(bot.source)),
        chosen: true,
      })),
    );
    // The earlier app's creatures for these ids.
    expect(arrived.map((bot) => choiceFromPicture(bot!.avatarUrl))).toEqual([
      defaultAvatar("main"),
      defaultAvatar("research"),
    ]);
    expect(result.bots.map((bot) => bot.routinesNotRun)).toEqual([
      ["Nudge", "Backup", "Tidy", "On mail", "Tail"],
      undefined,
    ]);
  });

  it("says which routines came over paused by their reason, and draws the main chat's line", async () => {
    const { me, result } = await broughtOver();
    // Pebble's routines came over, each paused because it came over (`pausedReason`).
    const pebble = result.bots[0]!;
    expect(pebble.came.schedules).toBeGreaterThan(0);
    expect(pebble.paused).toBe(pebble.came.schedules);
    await me.apply({ type: "refreshRoutines" });
    const routines = await until(
      me.client,
      (state) => state.routines.status === "loaded" && state.routines.routines,
    );
    expect(routines.length).toBeGreaterThan(0);
    for (const routine of routines) {
      expect(routine.enabled).toBe(false);
      expect(routine.pausedReason).toBe("imported");
    }

    // The main chat ends with its line: drawn from its fields, not a message, never unread.
    const main = me.client.state.tasksByBot[pebble.botId!]!.find((task) => task.isMain)!;
    expect(main.unread).toBe(false);
    await me.apply({ type: "openSession", key: main.key });
    const items = await until(me.client, (state) => {
      const shown = state.transcripts[main.key];
      return shown?.status === "ready" && shown.items.length > 0 && shown.items;
    });
    const line = items.at(-1)!;
    expect(line).toMatchObject({
      role: "system",
      blocks: [],
      engineLine: { kind: "fresh-start", product: "openclaw", at: expect.any(Number) },
    });
    // Nor is it a search result.
    const found = await me.apply({ type: "searchMessages", query: "brought over", botId: null });
    expect(found.hits).toEqual([]);
  });

  it("undoes only the bots that run made", async () => {
    const { me, importId, result } = await broughtOver();
    const [pebble, scout] = result.bots.map((bot) => bot.botId!);
    await me.apply({ type: "importUndo", importId, sources: [result.bots[0]!.source] });
    const left = await until(
      me.client,
      (state) => !state.bots.some((bot) => bot.id === pebble) && state.bots,
    );
    expect(left.map((bot) => bot.id)).toEqual([scout]);
  });

  it("Undo of a later run that only added chats leaves a bot an earlier run made", async () => {
    const { me, home, result, made } = await broughtOver();
    const pebble = result.bots[0]!;
    // A new chat in Pebble's home since: the second run adds it to the Pebble already here.
    const db = new DatabaseSync(join(made.dir, "agents/main/agent/openclaw-agent.sqlite"), {
      enableForeignKeyConstraints: false,
    });
    const rows = [
      { seq: 1, event: message("c1", "user", "Ping") },
      { seq: 2, event: message("c2", "assistant", "Pong") },
    ];
    writeChat(db, "agent:main:discord:channel:7", { sessionId: "s-c", updatedAt: 12 }, [
      { id: "s-c", rows },
    ]);
    db.close();
    const again = await me.apply({
      type: "importStart",
      home,
      bots: [pebble.source],
      agent: "codex",
    });
    await until(me.client, (state) => state.engineImport === undefined);
    const second = await me.apply({ type: "importResult", importId: again.importId });
    expect(second.bots[0]!.botId).toBe(pebble.botId);
    expect(second.bots[0]!.came.chats).toBe(1);
    await me.apply({ type: "importUndo", importId: again.importId, sources: [pebble.source] });
    await me.apply({ type: "refreshAccounts" });
    expect(me.client.state.bots.map((bot) => bot.id)).toContain(pebble.botId);
  });

  it("a later run shows a bot already here, with only what is new", async () => {
    const { me, home } = await broughtOver();
    const again = await me.apply({ type: "importPreview", home });
    expect(again.bots.map((bot) => [bot.before, bot.new?.chats])).toEqual([
      [true, 0],
      [true, 0],
    ]);
  });

  it("brings bots over from a folder the person chose, its path going with each call", async () => {
    const path = realpathSync(makeHome().dir);
    const { address } = await engine([], {
      importFrom: { home: realpathSync(tempDir("nothing-here-")), env: {} },
    });
    const me = await peer(address);
    expect(await me.apply({ type: "importHomes" })).toEqual([]);
    const [chosen] = await me.apply({ type: "importHomes", path });
    expect(chosen).toEqual({
      id: expect.stringMatching(/^openclaw-/),
      product: "openclaw",
      name: "openclaw",
      readable: true,
    });
    const home = chosen!.id;
    const preview = await me.apply({ type: "importPreview", home, path });
    const bots = preview.bots.map((bot) => bot.source);
    expect(bots).toHaveLength(2);
    const { importId } = await me.apply({ type: "importStart", home, path, bots, agent: "codex" });
    await until(me.client, (state) => state.engineImport === undefined);
    expect((await me.apply({ type: "importResult", importId })).status).toBe("done");
    // Without the folder, the engine doesn't know the home.
    await expect(me.apply({ type: "importPreview", home })).rejects.toThrow();
  });
});
