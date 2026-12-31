// Bringing bots over through the client, from a made-up OpenClaw home in a temporary folder: the
// homes and bots it reads, the run's progress in the state, the routines that come over paused by
// their reason, the line where a main chat ends, and Undo.
import { realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { avatarFor, choiceFromPicture, defaultAvatar } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { listedCreature, listedPictures } from "../../ui/src/import/run.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  DECOY,
  makeHome,
  message,
  treeHash,
  write,
  writeChat,
  writeEvents,
} from "../../import/test/make-home.ts";
import { IMPORT_COMMANDS, IMPORT_MOVED, IMPORT_STILL_RUNNING } from "../src/commands/imports.ts";
import { createStartRecovery, RETRY_FIRST_MS } from "../src/index.ts";
import type { Viewer } from "../src/session.ts";
import { engine, peer, stamp, until } from "./engine.ts";

/** A home's two bots brought over; `turns` scripts what their agent does when given a task. */
async function broughtOver(turns: Parameters<typeof engine>[0] = []) {
  const made = makeHome();
  const { address, home: engineHome } = await engine(turns, {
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
  const pictures = listedPictures(bots);
  const { importId } = await me.apply({
    type: "importStart",
    home,
    bots,
    agent: "codex",
    pictures,
  });
  if (importId === null) throw new Error("the start was not confirmed");
  // The run's counts are in the state while it runs, and leave it when it ends.
  await until(me.client, (state) => state.engineImport === undefined);
  const result = await me.apply({ type: "importResult", importId });
  expect(result.status).toBe("done");
  return { me, home, importId, result, preview, made, engineHome };
}

/** Pebble brought over, then a second run that adds two new chats, "Seven" and "Eight", to it. */
async function addedLater() {
  const { me, home, result, made } = await broughtOver();
  const pebble = result.bots[0]!;
  const titles = () => (me.client.state.tasksByBot[pebble.botId!] ?? []).map((task) => task.title);
  const earlier = titles();
  const path = join(made.dir, "agents/main/agent/openclaw-agent.sqlite");
  const later = async () => {
    const run = await me.apply({
      type: "importStart",
      home,
      bots: [pebble.source],
      agent: "codex",
    });
    if (run.importId === null) throw new Error("the start was not confirmed");
    await until(me.client, (state) => state.engineImport === undefined);
    return {
      importId: run.importId,
      ...(await me.apply({ type: "importResult", importId: run.importId })),
    };
  };
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  for (const [n, label] of ["Seven", "Eight"].entries()) {
    const rows = [
      { seq: 1, event: message(`c${n}a`, "user", "Ping") },
      { seq: 2, event: message(`c${n}b`, "assistant", "Pong") },
    ];
    const entry = { sessionId: `s-c${n}`, label, updatedAt: 12 + n };
    writeChat(db, `agent:main:discord:channel:${7 + n}`, entry, [{ id: `s-c${n}`, rows }]);
  }
  db.close();
  const second = await later();
  expect(second.bots[0]!.botId).toBe(pebble.botId);
  expect(second.bots[0]!.came.chats).toBe(2);
  expect(second.bots[0]!.added).toBe(2);
  await until(me.client, () => titles().length === earlier.length + 2);
  // The very chats that came, by the keys the list has them under: Undo in the app takes only these.
  const listed = me.client.state.tasksByBot[pebble.botId!]!;
  expect(
    second.bots[0]!.addedKeys!.map((key) => listed.find((task) => task.key === key)?.title).sort(),
  ).toEqual(["Eight", "Seven"]);
  return { me, pebble, titles, earlier, path, later, second };
}

describe("bringing bots over through the client", () => {
  it("#7882: the preview names only the kinds of limits a new bot leaves behind and drops them once it is here", async () => {
    const { root, dir, researchWorkspace } = makeHome();
    write(
      join(dir, "openclaw.json"),
      JSON.stringify({
        agents: {
          entries: {
            main: { default: true, tools: { allow: ["read"] } },
            research: { workspace: researchWorkspace, tools: { profile: DECOY } },
          },
        },
      }),
    );
    const before = treeHash(root);
    const { address } = await engine([], {
      importFrom: { home: root, env: { OPENCLAW_STATE_DIR: dir } },
    });
    const me = await peer(address);
    const [found] = await me.apply({ type: "importHomes" });
    const home = found!.id;
    const preview = () => me.apply({ type: "importPreview", home });
    const { bots } = await preview();
    expect(bots.map((bot) => bot.limits)).toEqual([["read"], ["unknown"]]);
    expect(JSON.stringify(bots)).not.toContain(DECOY);
    // A client from before sends just the agent, even with the new engine.
    const { importId } = await me.apply({
      type: "importStart",
      home,
      bots: [bots[0]!.source],
      agent: "codex",
    });
    if (importId === null) throw new Error("the start was not confirmed");
    await until(me.client, (state) => state.engineImport === undefined);
    expect((await me.apply({ type: "importResult", importId })).status).toBe("done");
    const again = await preview();
    expect(again.bots[0]!.before).toBe(true);
    expect(again.bots[0]).not.toHaveProperty("limits");
    expect(again.bots[1]!.limits).toEqual(["unknown"]);
    expect(treeHash(root)).toEqual(before);
  });

  async function routineHome() {
    const made = makeHome();
    const { address } = await engine([], {
      importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
    });
    const me = await peer(address);
    const [found] = await me.apply({ type: "importHomes" });
    const home = found!.id;
    const preview = () => me.apply({ type: "importPreview", home });
    const bring = async (source: string) => {
      const before = treeHash(made.root);
      const { importId } = await me.apply({
        type: "importStart",
        home,
        bots: [source],
        agent: "codex",
      });
      if (importId === null) throw new Error("the start was not confirmed");
      await until(me.client, (state) => state.engineImport === undefined);
      const result = await me.apply({ type: "importResult", importId });
      expect(result.status).toBe("done");
      expect(treeHash(made.root)).toEqual(before);
      return result;
    };
    return { path: join(made.dir, "state/openclaw.sqlite"), preview, bring };
  }

  it("#7897: a failed routine check warns once and a later import brings the routine once, paused", async () => {
    const { path, preview, bring } = await routineHome();
    renameSync(path, path + ".saved");
    expect(await preview()).not.toHaveProperty("routineWarning");
    writeFileSync(path, "damaged");
    const list = await preview();
    expect(list.routineWarning).toBe("unchecked");
    const scout = list.bots[1]!.source;
    const first = await bring(scout);
    expect(first.routineWarning).toBe("unchecked");
    expect(first.bots[0]!.came.schedules).toBeUndefined();
    renameSync(path + ".saved", path);
    expect(await preview()).not.toHaveProperty("routineWarning");
    const retry = await bring(scout);
    expect(retry).not.toHaveProperty("routineWarning");
    expect(retry.bots[0]).toMatchObject({ came: { schedules: 1 }, paused: 1 });
    expect((await bring(scout)).bots[0]!.came.schedules).toBeUndefined();
  });

  it("#7900: routines for a missing bot count once across kinds and an unchecked bot keeps its own", async () => {
    const { path, preview, bring } = await routineHome();
    const db = new DatabaseSync(path);
    db.exec(
      "UPDATE cron_jobs SET owner_agent_id = 'gone', agent_id = 'gone' WHERE job_id IN ('j-cron', 'j-system')",
    );
    db.close();
    const list = await preview();
    expect(list.routineWarning).toEqual({ withoutBot: 2 });
    const first = await bring(list.bots[0]!.source);
    expect(first.routineWarning).toEqual({ withoutBot: 2 });
    expect(first.bots).toHaveLength(1);
    expect(first.bots[0]!.left.scheduleKinds).toBe(4);
    const later = await bring(list.bots[1]!.source);
    expect(later.bots[0]).toMatchObject({ came: { schedules: 1 }, paused: 1 });
    expect(later.routineWarning).toEqual({ withoutBot: 2 });
  });

  it("arrives with the creature it was listed with", async () => {
    const { me, preview, result } = await broughtOver();
    const ids = result.bots.map((bot) => bot.botId);
    const arrived = await until(me.client, (state) => {
      const bots = ids.map((id) => state.bots.find((bot) => bot.id === id));
      return bots.every((bot) => bot?.avatarUrl) && bots;
    });
    expect(arrived.map((bot) => avatarFor(bot!))).toEqual(
      preview.bots.map((bot) => ({
        kind: "creature",
        choice: listedCreature(bot.source),
        chosen: true,
      })),
    );
    // The earlier app's creatures for these ids.
    expect(arrived.map((bot) => choiceFromPicture(bot!.avatarUrl))).toEqual([
      defaultAvatar("main"),
      defaultAvatar("research"),
    ]);
  });

  it("gives each thing that stayed behind, item by item, as the engine lists it", async () => {
    const { result } = await broughtOver();
    const pebble = result.bots[0]!;
    expect(pebble.items).toContainEqual({
      code: "linkedFiles",
      where: join("workspace", "secret.md"),
    });
    const listed: Record<string, number> = {};
    for (const item of pebble.items ?? [])
      listed[item.code] = (listed[item.code] ?? 0) + (item.count ?? 1);
    expect(listed).toEqual(pebble.left);
  });

  it("reads no routines for a run that brought none over", async () => {
    const { me, second } = await addedLater();
    expect(second.bots[0]!.came.schedules).toBeUndefined();
    const read = vi.spyOn(me.client, "read");
    await me.apply({ type: "importResult", importId: second.importId });
    expect(read.mock.calls.map(([kind]) => kind)).toEqual(["import.result"]);
    // Pebble's routines from the first run are still paused: not read, so not said as none.
    expect(second.bots[0]).not.toHaveProperty("paused");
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
    // Nothing in this home says who wrote there, so its bot doesn't go on from it by itself.
    expect(line).toMatchObject({
      role: "system",
      blocks: [],
      engineLine: { kind: "fresh-start", product: "openclaw", at: expect.any(Number) },
    });
    // Nor is it a search result.
    const found = await me.apply({ type: "searchMessages", query: "brought over", botId: null });
    expect(found.hits).toEqual([]);
  });

  it("#6695: a chat outside Main, found by search, says where it was brought over from", async () => {
    const { me, result } = await broughtOver();
    const botId = result.bots[0]!.botId!;
    const { hits } = await me.apply({ type: "searchMessages", query: "Hi again", botId });
    const chat = me.client.state.tasksByBot[botId]!.find((task) => !task.isMain)!;
    expect(hits.map((hit) => hit.sessionKey)).toEqual([chat.key]);
    await me.apply({ type: "openSession", key: chat.key });
    const items = await until(me.client, (state) => {
      const shown = state.transcripts[chat.key];
      return shown?.status === "ready" && shown.items.length > 0 && shown.items;
    });
    expect(items.flatMap(({ engineLine }) => engineLine ?? [])).toEqual([
      { kind: "fresh-start", product: "openclaw", at: expect.any(Number) },
    ]);
    expect(items.at(-1)?.engineLine).toBeDefined();
  });

  it("F-751: one Undo removes both bots of a run across two agents", async () => {
    const made = makeHome();
    const { address } = await engine([], {
      importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
    });
    const me = await peer(address);
    const [found] = await me.apply({ type: "importHomes" });
    const home = found!.id;
    const preview = await me.apply({ type: "importPreview", home });
    const bots = preview.bots.map((bot) => bot.source);
    const { importId } = await me.apply({
      type: "importStart",
      home,
      bots,
      agent: { [bots[0]!]: "codex", [bots[1]!]: "claude" },
    });
    if (importId === null) throw new Error("the start was not confirmed");
    await until(me.client, (state) => state.engineImport === undefined);
    const result = await me.apply({ type: "importResult", importId });
    expect(result.bots.map((bot) => bot.source)).toEqual(bots);
    expect(me.client.state.accounts.bindings.map((binding) => binding.provider)).toEqual([
      "codex",
      "claude",
    ]);
    expect(await me.apply({ type: "importUndo", importId, sources: bots })).toEqual({
      removed: 2,
      notRemoved: 0,
      unsure: 0,
    });
    await until(me.client, (state) => state.bots.length === 0);
  });

  it("#7363: bringing over what's new leaves a bot removed after the preview in Removed Bots", async () => {
    const { me, home, importId, result } = await broughtOver();
    const preview = await me.apply({ type: "importPreview", home });
    const bot = preview.bots[0]!;
    expect(bot.before).toBe(true);
    const bots = [bot.source];
    await me.apply({ type: "importUndo", importId, sources: bots });
    await until(me.client, (state) => !state.bots.some((each) => each.id === bot.botId));
    const run = await me.apply({ type: "importStart", home, bots, existing: bots, agent: "codex" });
    if (run.importId === null) throw new Error("the start was not confirmed");
    await until(me.client, (state) => state.engineImport === undefined);
    const again = await me.apply({ type: "importResult", importId: run.importId });
    expect(again.bots).toEqual([
      expect.objectContaining({
        source: bot.source,
        botId: null,
        refused: "The bot that was here was removed since. Look again before you choose.",
      }),
    ]);
    // Said to the app, which offers Finish for such a bot only then (#6444).
    expect(again.leavesRemoved).toBe(true);
    expect(me.client.state.bots).toHaveLength(1);
    expect(result.bots[0]?.made).toBe(true);
  });

  it("undoes only the bots that run made", async () => {
    const { me, importId, result } = await broughtOver();
    const [pebble, scout] = result.bots.map((bot) => bot.botId!);
    expect(
      await me.apply({ type: "importUndo", importId, sources: [result.bots[0]!.source] }),
    ).toEqual({ removed: 1, notRemoved: 0, unsure: 0 });
    const left = await until(
      me.client,
      (state) => !state.bots.some((bot) => bot.id === pebble) && state.bots,
    );
    expect(left.map((bot) => bot.id)).toEqual([scout]);
  });

  it("#7246: Undo leaves a new bot with the imported bot's id, even from the same source", async () => {
    const { me, home, importId, result } = await broughtOver();
    const { source, botId } = result.bots[0]!;
    if (botId === null) throw new Error("Missing imported bot");
    const other = await peer(me.sockets[0]!.requested);
    await until(other.client, () => other.client.bot(botId)?.status === "ready");
    for (const again of [false, true]) {
      await other.client.command("bot.remove", { botId });
      await until(other.client, () => other.client.bot(botId)?.status === "removed");
      await other.client.command("bot.purge", { botId });
      await until(other.client, () => other.client.bot(botId) === undefined);
      if (again) {
        await other.apply({ type: "importStart", home, bots: [source], agent: "codex" });
        await until(other.client, (state) => state.engineImport === undefined);
      } else {
        await other.client.command("bot.create", {
          name: "Pebble",
          job: "New job",
          agent: "codex",
        });
      }
      await until(other.client, () => other.client.bot(botId)?.status === "ready");
      const sequence = other.client.bot(botId)?.botSequence;
      await until(me.client, () => me.client.bot(botId)?.botSequence === sequence);
      expect(await me.apply({ type: "importUndo", importId, sources: [source] })).toEqual({
        removed: 1,
        notRemoved: 0,
        unsure: 0,
      });
      expect(me.sockets[0]!.sent.some((frame) => frame.kind === "bot.remove")).toBe(false);
      expect(me.client.bot(botId)?.status).toBe("ready");
    }
  });

  it("#7246: a restored original whose source belongs to a later import counts as kept", async () => {
    const { me, home, importId, result } = await broughtOver();
    const { source, botId } = result.bots[0]!;
    if (botId === null) throw new Error("Missing imported bot");
    await me.client.command("bot.remove", { botId });
    await until(me.client, () => me.client.bot(botId)?.status === "removed");
    await me.apply({ type: "importStart", home, bots: [source], agent: "codex" });
    await until(me.client, (state) => state.engineImport === undefined);
    await me.client.command("bot.restore", { botId });
    await until(me.client, () => me.client.bot(botId)?.status === "ready");
    expect(await me.apply({ type: "importUndo", importId, sources: [source] })).toEqual({
      removed: 0,
      notRemoved: 1,
      unsure: 0,
    });
    expect(me.client.bot(botId)?.status).toBe("ready");
  });

  it("#7246: Undo counts a failed folder move as a bot kept", async () => {
    const { me, engineHome, importId, result } = await broughtOver();
    const { source, botId } = result.bots[0]!;
    renameSync(join(engineHome, "bots", botId!), join(engineHome, "aside"));
    expect(await me.apply({ type: "importUndo", importId, sources: [source] })).toEqual({
      removed: 0,
      notRemoved: 1,
      unsure: 0,
    });
    expect(me.client.bot(botId!)?.status).not.toBe("removed");
  });

  it("#7246: an older engine stops Undo without a removal by id alone", async () => {
    const { me, importId, result } = await broughtOver();
    const older = await peer(me.sockets[0]!.requested, {
      rewrite(frame) {
        if (frame.kind === "import.undo.bot") frame.kind = "import.unknown";
      },
    });
    const sources = result.bots.map((bot) => bot.source);
    await until(older.client, (state) => state.bots.length === 2);
    expect(await older.apply({ type: "importUndo", importId, sources })).toEqual({
      removed: 0,
      notRemoved: 2,
      unsure: 0,
    });
    expect(older.client.state.bots).toHaveLength(2);
    expect(older.sockets[0]!.sent.some((frame) => frame.kind === "bot.remove")).toBe(false);
  });

  it("Undo of a later run that only added chats removes those it can and leaves the bot", async () => {
    const { me, pebble, titles, earlier, path, later, second } = await addedLater();
    // One more message in "Seven" since, which a third run brings into its chat here.
    const more = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    writeEvents(more, "s-c0", [{ seq: 3, event: message("c0c", "user", "And later") }]);
    more.close();
    expect((await later()).bots[0]!.added).toBeUndefined();
    expect(
      await me.apply({ type: "importUndo", importId: second.importId, sources: [pebble.source] }),
    ).toEqual({ removed: 1, notRemoved: 0, unsure: 0, kept: 1 });
    await until(me.client, () => !titles().includes("Eight"));
    expect(titles().sort()).toEqual([...earlier, "Seven"].sort());
    expect(me.client.state.bots.map((bot) => bot.id)).toContain(pebble.botId);
  });

  it("Undo keeps a chat the person changed after it was brought over, and counts it apart", async () => {
    const { me, pebble, titles, earlier, second } = await addedLater();
    const eight = me.client.state.tasksByBot[pebble.botId!]!.find(
      (task) => task.title === "Eight",
    )!;
    await me.apply({ type: "pinTask", key: eight.key, pinned: true, stamp: stamp(me.client) });
    expect(
      await me.apply({ type: "importUndo", importId: second.importId, sources: [pebble.source] }),
    ).toEqual({ removed: 1, notRemoved: 0, unsure: 0, changed: 1 });
    await until(me.client, () => !titles().includes("Seven"));
    expect(titles().sort()).toEqual([...earlier, "Eight"].sort());
  });

  it("a later run shows a bot already here, which one it is, with only what is new", async () => {
    const { me, home, preview, result } = await broughtOver();
    expect(preview.bots.map((bot) => "botId" in bot)).toEqual([false, false]);
    const again = await me.apply({ type: "importPreview", home });
    expect(again.bots.map((bot) => [bot.before, bot.botId, bot.new?.chats])).toEqual(
      result.bots.map((bot) => [true, bot.botId, 0]),
    );
    expect(result.bots.every((bot) => typeof bot.botId === "string")).toBe(true);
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
    if (importId === null) throw new Error("the start was not confirmed");
    await until(me.client, (state) => state.engineImport === undefined);
    expect((await me.apply({ type: "importResult", importId })).status).toBe("done");
    // Without the folder, the engine doesn't know the home.
    await expect(me.apply({ type: "importPreview", home })).rejects.toThrow();
  });
});

describe("a bringing over's writes, on the connection they were asked on", () => {
  /** The client's connection now, as a window would have stamped it. */
  const stampOf = (state: {
    connection: { gatewayId: string | null; target: number; connectedAt: number | null };
  }) => ({
    gatewayId: state.connection.gatewayId,
    target: state.connection.target,
    connectedAt: state.connection.connectedAt,
  });

  it("#2594: a window connected after the import can read its result without ever seeing progress", async () => {
    const { me, importId } = await broughtOver();
    const other = await peer(me.sockets[0]!.requested);
    await until(other.client, (state) => state.bots.length === 2);
    expect(other.client.state.engineImport).toBeUndefined();
    expect(other.client.state.lastEndedImportId).toBe(importId);
    expect(await other.apply({ type: "importResult", importId })).toMatchObject({
      id: importId,
      status: "done",
    });
  });

  it("refuses a start asked on another connection, and starts nothing", async () => {
    const made = makeHome();
    const { address } = await engine([], {
      importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
    });
    const me = await peer(address);
    const [home] = await me.apply({ type: "importHomes" });
    const bots = (await me.apply({ type: "importPreview", home: home!.id })).bots.map(
      (bot) => bot.source,
    );
    const now = stampOf(me.client.state);
    for (const stale of [
      { ...now, gatewayId: "another-engine" },
      { ...now, target: now.target + 1 },
      { ...now, connectedAt: (now.connectedAt ?? 0) - 1 },
    ]) {
      await expect(
        me.apply({ type: "importStart", home: home!.id, bots, agent: "codex", stamp: stale }),
      ).rejects.toThrow(IMPORT_MOVED);
    }
    expect(me.client.state.engineImport).toBeUndefined();
    expect(me.client.state.bots).toEqual([]);
    // On the connection it is on, it starts.
    const { importId } = await me.apply({
      type: "importStart",
      home: home!.id,
      bots,
      agent: "codex",
      stamp: now,
    });
    expect(importId).not.toBe("");
  });

  it("refuses an undo or a stop asked on another connection, and removes nothing", async () => {
    const { me, importId, result } = await broughtOver();
    const stale = { ...stampOf(me.client.state), gatewayId: "another-engine" };
    const sources = result.bots.map((bot) => bot.source);
    await expect(me.apply({ type: "importUndo", importId, sources, stamp: stale })).rejects.toThrow(
      IMPORT_MOVED,
    );
    await expect(me.apply({ type: "importStop", importId, stamp: stale })).rejects.toThrow(
      IMPORT_MOVED,
    );
    const ids = result.bots.map((bot) => bot.botId);
    expect(ids.every((id) => me.client.state.bots.some((bot) => bot.id === id))).toBe(true);
  });

  it("refuses a start whose viewer went before it was handled, or sent while not connected", async () => {
    const made = makeHome();
    const { address } = await engine([], {
      importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
    });
    const me = await peer(address);
    const [home] = await me.apply({ type: "importHomes" });
    const bots = (await me.apply({ type: "importPreview", home: home!.id })).bots.map(
      (bot) => bot.source,
    );
    const start = { type: "importStart", home: home!.id, bots, agent: "codex" } as const;
    // Its viewer gone between the window's write and its handling: nothing goes out.
    const gone = me.apply({ ...start, stamp: stampOf(me.client.state) });
    me.session.dispose();
    await expect(gone).rejects.toThrow(IMPORT_MOVED);
    // While the connection is down, its stamp unchanged: refused, not held to go out later.
    const other = await peer(address);
    const stamp = stampOf(other.client.state);
    other.sockets.at(-1)!.socket.terminate();
    await until(other.client, (state) => state.connection.status !== "connected");
    await expect(other.apply({ ...start, stamp })).rejects.toThrow(IMPORT_MOVED);
    const sent = [...me.sockets, ...other.sockets].flatMap((socket) => socket.sent);
    expect(sent.filter((frame) => frame.kind === "import.start")).toEqual([]);
  });

  it("leaves a bot at work alone and says it wasn't removed, and a later press removes it once idle", async () => {
    const waits = [{ type: "ask", id: "w", kind: "question", prompt: "Still there?" }] as const;
    const { me, importId, result } = await broughtOver([[...waits]]);
    const [pebble, scout] = result.bots.map((bot) => bot.botId!);
    const here = (botId: string | undefined) =>
      me.client.state.bots.some((bot) => bot.id === botId);
    const undo = (sources: string[]) =>
      me.apply({ type: "importUndo", importId, sources, stamp: stampOf(me.client.state) });
    const both = result.bots.map((bot) => bot.source);
    // Scout is at work on a task, waiting on a question.
    const { key } = await me.apply({
      type: "createTask",
      botId: scout!,
      text: "Wait for an answer.",
      label: null,
    });
    const question = await until(me.client, (state) => state.transcripts[key]?.questions[0]);
    // Alone, it isn't removed, and it is still there.
    expect(await undo([result.bots[1]!.source])).toEqual({
      removed: 0,
      notRemoved: 1,
      unsure: 0,
    });
    expect(here(scout)).toBe(true);
    // With Pebble, Pebble goes and Scout stays: one of two.
    expect(await undo(both)).toEqual({ removed: 1, notRemoved: 1, unsure: 0 });
    await until(me.client, () => !here(pebble));
    expect(here(scout)).toBe(true);
    // Pressed again while Scout still works: Pebble, which the engine no longer has, counts as gone.
    expect(await undo(both)).toEqual({ removed: 1, notRemoved: 1, unsure: 0 });
    // Once its task is done, a press removes it.
    await me.apply({
      type: "answerQuestion",
      key,
      questionId: question.id,
      answers: { answer: ["Yes"] },
    });
    await until(me.client, (state) => {
      const run = state.transcripts[key]?.runs[0]?.state;
      return run !== undefined && run !== "running" && run !== "waiting";
    });
    expect(await undo(both)).toEqual({ removed: 2, notRemoved: 0, unsure: 0 });
    await until(me.client, () => !here(scout));
  });

  it.each([
    ["never came", false],
    ["came, and only the shell was lost", true],
  ])(
    "says a start whose answer %s is unconfirmed, with the import's id only when its answer came",
    async (_, answered) => {
      const made = makeHome();
      const { address } = await engine([], {
        importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
      });
      const me = await peer(address, { reconnect: false });
      const [home] = await me.apply({ type: "importHomes" });
      const bots = (await me.apply({ type: "importPreview", home: home!.id })).bots.map(
        (bot) => bot.source,
      );
      let taken: string | undefined;
      // Held from the window: the start's answer, or every shell after it.
      me.hold.when = (frame) => {
        if (frame.t === "result" && frame.ok === true) taken = (frame.made as string[])[0];
        return answered ? frame.t === "shell" : frame.t === "result";
      };
      const outcome = me.apply({
        type: "importStart",
        home: home!.id,
        bots,
        agent: "codex",
        stamp: stampOf(me.client.state),
      });
      await vi.waitFor(() => expect(answered ? taken : me.hold.frames.length > 0).toBeTruthy());
      me.session.dispose();
      me.client.stop();
      // The engine did take it: its import ran, sent once.
      expect(await outcome).toEqual(
        answered ? { importId: taken, unconfirmed: true } : { importId: null, unconfirmed: true },
      );
      const sent = me.sockets.flatMap((socket) => socket.sent);
      expect(sent.filter((frame) => frame.kind === "import.start")).toHaveLength(1);
    },
  );

  it.each([
    ["never came", { removed: 0, notRemoved: 1, unsure: 1 }],
    ["came, and only the shell was lost", { removed: 1, notRemoved: 1, unsure: 0 }],
  ])("says a removal whose answer %s is unsure, or taken, and sends no other", async (_, said) => {
    const { me, importId, result } = await broughtOver();
    const sources = result.bots.map((bot) => bot.source);
    const stamp = stampOf(me.client.state);
    let answered = false;
    me.hold.when = (frame) => {
      if (frame.t === "result") answered = true;
      return said.unsure === 1 ? frame.t === "result" : frame.t === "shell";
    };
    const undo = me.apply({ type: "importUndo", importId, sources, stamp });
    await vi.waitFor(() => expect(answered).toBe(true));
    me.session.dispose();
    me.client.stop();
    expect(await undo).toEqual(said);
    const sent = me.sockets.flatMap((socket) => socket.sent);
    expect(sent.filter((frame) => frame.kind === "import.undo.bot")).toHaveLength(1);
  });

  it.each([
    ["never came", { removed: 0, notRemoved: 0, unsure: 1 }],
    ["came, and only the shell was lost", { removed: 1, notRemoved: 0, unsure: 0 }],
  ])("says a bot's last chat removal whose answer %s is unsure, or taken", async (_, said) => {
    const { me, pebble, second } = await addedLater();
    const sent = () =>
      me.sockets
        .flatMap((socket) => socket.sent)
        .filter((frame) => frame.kind === "import.undo.task");
    let answered = false;
    // The first chat's removal goes through; the second's answer, or every shell after it, is held.
    me.hold.when = (frame) => {
      const next = sent()[1]?.id;
      if (frame.t === "result" && next !== undefined && frame.id === next) answered = true;
      return said.unsure === 1
        ? frame.t === "result" && frame.id === next
        : frame.t === "shell" && next !== undefined;
    };
    const undo = me.apply({
      type: "importUndo",
      importId: second.importId,
      sources: [pebble.source],
      stamp: stampOf(me.client.state),
    });
    await vi.waitFor(() => expect(answered).toBe(true));
    me.session.dispose();
    me.client.stop();
    expect(await undo).toEqual(said);
    expect(sent()).toHaveLength(2);
  });

  it("stops between two chats of one bot once the viewer goes, and says the bot wasn't removed", async () => {
    const { me, pebble, titles, earlier, second } = await addedLater();
    const sent = () =>
      me.sockets
        .flatMap((socket) => socket.sent)
        .filter((frame) => frame.kind === "import.undo.task");
    me.hold.when = (frame) => frame.t === "result" && frame.id === sent()[0]?.id;
    const undo = me.apply({
      type: "importUndo",
      importId: second.importId,
      sources: [pebble.source],
      stamp: stampOf(me.client.state),
    });
    await until(me.client, () => me.hold.frames.length > 0);
    me.session.dispose();
    me.hold.when = null;
    for (const held of me.hold.frames.splice(0)) held.deliver();
    expect(await undo).toEqual({ removed: 0, notRemoved: 1, unsure: 0 });
    expect(sent()).toHaveLength(1);
    await until(me.client, () => titles().length === earlier.length + 1);
  });

  it.each([
    ["confirmed", { removed: 0, notRemoved: 1, unsure: 0 }],
    ["taken, with only its shell update lost", { removed: 0, notRemoved: 1, unsure: 0 }],
    ["never answered", { removed: 0, notRemoved: 0, unsure: 1 }],
  ])(
    "sends a bot's second chat to no other machine when the app switches after its first was %s",
    async (how, said) => {
      const { me, titles, earlier, pebble, second } = await addedLater();
      const elsewhere = await engine([]);
      const here = me.client.state.connection.gatewayUrl!;
      const sent = () =>
        me.sockets
          .flatMap((socket) => socket.sent)
          .filter((frame) => frame.kind === "import.undo.task");
      let answered = false;
      let shellSince = false;
      // The first chat's answer is held, or the shell after it, so the switch lands before the
      // second chat would go.
      me.hold.when = (frame) => {
        if (frame.t === "result") answered = true;
        if (frame.t === "shell" && answered) shellSince = true;
        return how === "never answered" ? frame.t === "result" : frame.t === "shell";
      };
      const undo = me.apply({
        type: "importUndo",
        importId: second.importId,
        sources: [pebble.source],
        stamp: stampOf(me.client.state),
      });
      await vi.waitFor(() => expect(how === "confirmed" ? shellSince : answered).toBe(true));
      // Confirmed: the shell reaches the client, and the switch comes before Undo goes on.
      if (how === "confirmed") for (const held of me.hold.frames.splice(0)) held.deliver();
      void me.client.connect({ url: elsewhere.address });
      me.hold.when = null;
      expect(await undo).toEqual(said);
      expect(sent()).toHaveLength(1);
      // Back on the first machine, where what waits would go again on the welcome: nothing does,
      // and the second chat is still there.
      await me.client.connect({ url: here });
      await until(me.client, () => titles().length === earlier.length + 1);
      expect(sent()).toHaveLength(1);
    },
  );

  it("refuses an Undo of an import that is still running, before removing anything", async () => {
    const commands: string[] = [];
    const client = {
      state: { connection: { status: "connected", gatewayId: "e", target: 1, connectedAt: 1 } },
      read: async () => ({
        id: "i1",
        status: "running",
        startedAt: 1,
        bots: [{ source: "s", botId: "b", made: true, came: {}, left: {} }],
      }),
      command: async (kind: string) => {
        commands.push(kind);
        return { sequence: 1, made: [] };
      },
    };
    const viewer = { client, signal: new AbortController().signal } as unknown as Viewer;
    const stamp = { gatewayId: "e", target: 1, connectedAt: 1 };
    await expect(
      IMPORT_COMMANDS.importUndo(
        { type: "importUndo", importId: "i1", sources: ["s"], stamp },
        viewer,
      ),
    ).rejects.toThrow(IMPORT_STILL_RUNNING);
    expect(commands).toEqual([]);
  });

  it.each([
    ["one it couldn't make", { botFailed: 1 }, ["pebble"]],
    ["one whose folder was missing", { botMissing: 1 }, ["pebble"]],
    ["one stopped part way", { folderReplaced: 1 }, ["pebble", "scout"]],
    ["two ready ones", {}, ["pebble", "scout"]],
  ])(
    "removes only bots a window may see, %s included, whatever it is asked",
    async (_, left, removed) => {
      const commands: string[] = [];
      const bots = [
        { source: "a", botId: "pebble", made: true, came: {}, left: {} },
        { source: "b", botId: "scout", made: true, came: {}, left },
        { source: "c", botId: "already", came: {}, left: {} },
      ];
      const client = {
        state: { connection: { status: "connected", gatewayId: "e", target: 1, connectedAt: 1 } },
        read: async () => ({ id: "i1", status: "done", startedAt: 1, bots }),
        command: async (_kind: string, payload: { botId: string }) => {
          commands.push(payload.botId);
          return { sequence: 1, made: [] };
        },
      };
      const viewer = { client, signal: new AbortController().signal } as unknown as Viewer;
      const stamp = { gatewayId: "e", target: 1, connectedAt: 1 };
      await IMPORT_COMMANDS.importUndo(
        { type: "importUndo", importId: "i1", sources: ["a", "b", "c"], stamp },
        viewer,
      );
      expect(commands).toEqual(removed);
    },
  );

  it("F-782: sends a cut-off start once, never again under its id, and finds the import it made by a read", async () => {
    const made = makeHome();
    const { address } = await engine([], {
      importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
    });
    const me = await peer(address, { recovery: createStartRecovery() });
    const [home] = await me.apply({ type: "importHomes" });
    const bots = (await me.apply({ type: "importPreview", home: home!.id })).bots.map(
      (bot) => bot.source,
    );
    // The engine takes it; its answer is held, and the socket cut: the answer is lost.
    me.hold.when = (frame) => frame.t === "result" && String(frame.id).startsWith("import-start:");
    const starting = me.apply({
      type: "importStart",
      home: home!.id,
      bots,
      agent: "codex",
      stamp: stampOf(me.client.state),
    });
    await vi.waitFor(() => expect(me.hold.frames).toHaveLength(1));
    me.hold.when = null;
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(2 * RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.status === "connected");
    const started = await starting;
    // One frame: it never goes again, under its id or any other.
    const frames = me.sockets
      .flatMap(({ sent }) => sent)
      .filter((frame) => frame.kind === "import.start");
    expect(frames).toHaveLength(1);
    expect(started).toMatchObject({ importId: null, unconfirmed: true });
    const { connection } = me.client.state;
    const found = await me.apply({
      type: "importStarted",
      ref: (started as { ref: string }).ref,
      stamp: {
        gatewayId: connection.gatewayId,
        target: connection.target,
        hello: connection.hello,
        clientId: connection.clientId!,
      },
    });
    if (found.state !== "started") throw new Error(`read as ${found.state}`);
    await until(me.client, (state) => state.engineImport === undefined && state.bots.length === 2);
    expect((await me.apply({ type: "importResult", importId: found.importId })).status).toBe(
      "done",
    );
    expect(me.client.state.bots).toHaveLength(2);
  });

  it("F-782: sends a cut-off start to no other engine at the same address, and says it is unconfirmed", async () => {
    const made = makeHome();
    const importFrom = { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } };
    const old = await engine([], { importFrom });
    const me = await peer(old.address);
    const [home] = await me.apply({ type: "importHomes" });
    const bots = (await me.apply({ type: "importPreview", home: home!.id })).bots.map(
      (bot) => bot.source,
    );
    me.cut.after = (frame) => frame.kind === "import.start";
    const starting = me.apply({
      type: "importStart",
      home: home!.id,
      bots,
      agent: "codex",
      stamp: stampOf(me.client.state),
    });
    await until(me.client, (state) => state.connection.status === "reconnecting");
    const replacement = await engine([], { importFrom });
    await old.close();
    me.routeTo(replacement);
    me.clock.advance(2 * RETRY_FIRST_MS);
    expect(await starting).toMatchObject({ importId: null, unconfirmed: true });
    await until(me.client, (state) => state.connection.status === "connected");
    expect(me.sockets.at(-1)!.requested).toBe(old.address);
    expect(me.client.state.connection.gatewayId).toBe(replacement.engineId);
    expect(me.sockets.at(-1)!.sent.some((frame) => frame.kind === "import.start")).toBe(false);
  });

  it("removes each bot only while still on the connection, and says how many went when it stops", async () => {
    const { me, importId, result } = await broughtOver();
    const sources = result.bots.map((bot) => bot.source);
    const removes = () =>
      me.sockets
        .flatMap((socket) => socket.sent)
        .filter((frame) => frame.kind === "import.undo.bot");
    // The first removal's answer is held, and the viewer goes meanwhile.
    me.hold.when = (frame) => frame.t === "result";
    const undo = me.apply({
      type: "importUndo",
      importId,
      sources,
      stamp: stampOf(me.client.state),
    });
    await until(me.client, () => me.hold.frames.length > 0);
    me.session.dispose();
    me.hold.when = null;
    for (const held of me.hold.frames.splice(0)) held.deliver();
    expect(await undo).toEqual({ removed: 1, notRemoved: 1, unsure: 0 });
    expect(removes()).toHaveLength(1);
    // The other bot is still there.
    const ids = result.bots.map((bot) => bot.botId);
    await until(
      me.client,
      (state) => ids.filter((id) => state.bots.some((bot) => bot.id === id)).length === 1,
    );
  });
});
