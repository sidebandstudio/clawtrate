// A search of a bot's folder waits its turn behind the connection's other folder reads (#2570,
// F-033): one no longer wanted by its turn is never sent; one whose turn or answer doesn't come in
// time settles as such, the batch behind a stuck read at once, while the stuck read keeps its place
// and nothing else waits. The engine's answers are held on the wire; time is the test's own clock.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHANGED_WHILE_CHOOSING } from "@clawtrate/core";
import { createEngineSession, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const WAIT = 8_000;

/** The folder reads this client sent on its first socket, by kind and query. */
const sent = (me: Peer, kind: string) =>
  me.sockets[0]!.sent.filter((frame) => frame.t === "read" && frame.kind === kind);
const queries = (me: Peer) =>
  sent(me, "bot.workspace.search").map((frame) => (frame.payload as { query: string }).query);

/** Holds the engine's answers to the reads of `kinds` this client has sent, until `free`. */
function holdAnswers(me: Peer, kinds: Set<string>) {
  me.hold.when = (frame) =>
    frame.t === "answer" &&
    me.sockets[0]!.sent.some((each) => each.id === frame.id && kinds.has(String(each.kind)));
  return {
    free() {
      me.hold.when = null;
      for (const each of me.hold.frames.splice(0)) each.deliver();
    },
  };
}

/** Lets what is ready run: the engine's answers and the client's queue. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

async function gardenBot(me: Peer, home: string) {
  const botId = await bot(me);
  writeFileSync(join(home, "bots", botId, "garden-plan.txt"), "A note.");
  return botId;
}

describe("a file search waiting its turn on the engine (F-033, #2570)", () => {
  it("F-033: a search replaced by the palette's next query while it waits is never sent", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const botId = await gardenBot(me, started.home);
    const held = holdAnswers(me, new Set(["bot.workspace"]));
    // The Files tab's read goes; its answer is held, so the searches wait behind it.
    const tab = me.apply({ type: "listWorkspace", botId, path: "", offset: 0 });
    await settle();
    const old = me.apply({ type: "searchFiles", query: "garden", botId, search: 1 });
    const fresh = me.apply({ type: "searchFiles", query: "plan", botId, search: 2 });
    await settle();
    held.free();
    expect(await old).toEqual({ status: "dropped", botId });
    expect(await fresh).toMatchObject({ status: "searched", paths: ["garden-plan.txt"] });
    await tab;
    // On the wire: the Files read, then only the new query's search.
    expect(sent(me, "bot.workspace")).toHaveLength(1);
    expect(queries(me)).toEqual(["plan"]);
  });

  it("F-033: a search waiting when its palette closes is never sent, and another viewer's still goes", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const botId = await gardenBot(me, started.home);
    const other = createEngineSession(me.client, {}, me.clock);
    const held = holdAnswers(me, new Set(["bot.workspace"]));
    const tab = me.apply({ type: "listWorkspace", botId, path: "", offset: 0 });
    await settle();
    const closed = me.apply({ type: "searchFiles", query: "garden", botId, search: 1 });
    const theirs = other.apply({ type: "searchFiles", query: "plan", botId, search: 1 });
    await settle();
    await me.apply({ type: "endFileSearches" });
    held.free();
    expect(await closed).toEqual({ status: "dropped", botId });
    expect(await theirs).toMatchObject({ status: "searched", paths: ["garden-plan.txt"] });
    await tab;
    expect(queries(me)).toEqual(["plan"]);
    other.dispose();
  });

  it("F-033: a search waiting when the palette closes isn't sent after it reopens on the same query; the reopened one goes once", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const botId = await gardenBot(me, started.home);
    const held = holdAnswers(me, new Set(["bot.workspace"]));
    const tab = me.apply({ type: "listWorkspace", botId, path: "", offset: 0 });
    await settle();
    const closed = me.apply({ type: "searchFiles", query: "garden", botId, search: 1 });
    await settle();
    await me.apply({ type: "endFileSearches" });
    // Reopened, the palette counts its searches from the start again: the same query, the same number.
    const reopened = me.apply({ type: "searchFiles", query: "garden", botId, search: 1 });
    await settle();
    held.free();
    expect(await closed).toEqual({ status: "dropped", botId });
    expect(await reopened).toMatchObject({ status: "searched", paths: ["garden-plan.txt"] });
    await tab;
    expect(queries(me)).toEqual(["garden"]);
  });

  it("F-033: a search waiting when another engine takes the same address is never sent to it", async () => {
    const old = await engine([]);
    const me = await peer(old.address);
    const botId = await gardenBot(me, old.home);
    holdAnswers(me, new Set(["bot.workspace"]));
    const tab = me
      .apply({ type: "listWorkspace", botId, path: "", offset: 0 })
      .catch((error: unknown) => error);
    await settle();
    const search = me
      .apply({ type: "searchFiles", query: "garden", botId, search: 1 })
      .catch((error: unknown) => error);
    await settle();
    expect(queries(me)).toEqual([]);
    await old.close();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.hold.when = null;
    const fresh = await engine([], { port: old.port });
    me.clock.advance(RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.gatewayId === fresh.engineId);
    expect(await search).toMatchObject({ message: CHANGED_WHILE_CHOOSING });
    await tab;
    const searches = () =>
      me.sockets.flatMap((socket) => socket.sent).filter((f) => f.kind === "bot.workspace.search");
    expect(searches()).toEqual([]);
    // The queue isn't left waiting on the old engine: a search asked of the new one goes and answers.
    const freshBot = await gardenBot(me, fresh.home);
    expect(
      await me.apply({ type: "searchFiles", query: "garden", botId: freshBot, search: 2 }),
    ).toMatchObject({ status: "searched", paths: ["garden-plan.txt"] });
    expect(searches()).toHaveLength(1);
  });

  it("F-033: a viewer that goes takes its waiting searches with it", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const botId = await gardenBot(me, started.home);
    const other = createEngineSession(me.client, {}, me.clock);
    const held = holdAnswers(me, new Set(["bot.workspace"]));
    const tab = me.apply({ type: "listWorkspace", botId, path: "", offset: 0 });
    await settle();
    const gone = other
      .apply({ type: "searchFiles", query: "garden", botId, search: 1 })
      .catch((error: unknown) => error);
    await settle();
    other.dispose();
    held.free();
    await gone;
    await tab;
    expect(queries(me)).toEqual([]);
  });

  it("F-033: a search may wait 7 s for its turn and take 2 s to answer: each wait is its own", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const botId = await gardenBot(me, started.home);
    const held = holdAnswers(me, new Set(["bot.workspace", "bot.workspace.search"]));
    const tab = me.apply({ type: "listWorkspace", botId, path: "", offset: 0 });
    await settle();
    const search = me.apply({ type: "searchFiles", query: "garden", botId, search: 1 });
    me.clock.advance(7_000);
    // The Files read answers: the search goes, and its own answer is held for 2 s.
    me.hold.frames.splice(0).forEach((each) => each.deliver());
    await settle();
    expect(queries(me)).toEqual(["garden"]);
    me.clock.advance(2_000);
    held.free();
    expect(await search).toMatchObject({ status: "searched", paths: ["garden-plan.txt"] });
    await tab;
  });

  it("F-033: a stuck search settles the whole batch behind it at once, one read on the wire; an unrelated read still answers", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const botId = await gardenBot(me, started.home);
    const held = holdAnswers(me, new Set(["bot.workspace.search"]));
    const batch = Array.from({ length: 8 }, () =>
      me.apply({ type: "searchFiles", query: "garden", botId, search: 1 }),
    );
    await settle();
    expect(queries(me)).toEqual(["garden"]);
    // Its answer doesn't come: 8 s after it went, it and every search behind it settle.
    me.clock.advance(WAIT);
    const results = await Promise.all(batch);
    expect(results[0]).toEqual({ status: "timed-out", botId });
    expect(results.slice(1)).toEqual(
      Array.from({ length: 7 }, () => ({ status: "unsent", botId })),
    );
    expect(queries(me)).toEqual(["garden"]);
    // A read of another kind isn't held up by it.
    expect(await me.client.read("bot.commands", { botId })).toBeDefined();
    // While it is still out, a new search isn't sent either, and says so at once.
    expect(await me.apply({ type: "searchFiles", query: "garden", botId, search: 2 })).toEqual({
      status: "unsent",
      botId,
    });
    held.free();
  });

  it("F-033: the stuck read's late answer frees the queue: nothing old is sent, and a new search goes and answers", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const botId = await gardenBot(me, started.home);
    const held = holdAnswers(me, new Set(["bot.workspace.search"]));
    const first = me.apply({ type: "searchFiles", query: "garden", botId, search: 1 });
    const behind = me.apply({ type: "searchFiles", query: "garden", botId, search: 1 });
    await settle();
    me.clock.advance(WAIT);
    expect(await first).toEqual({ status: "timed-out", botId });
    expect(await behind).toEqual({ status: "unsent", botId });
    // The late answer comes: it goes to no one, and nothing expired goes after it.
    held.free();
    await settle();
    expect(queries(me)).toEqual(["garden"]);
    // Try again: a new search goes and answers.
    expect(
      await me.apply({ type: "searchFiles", query: "garden", botId, search: 2 }),
    ).toMatchObject({ status: "searched", paths: ["garden-plan.txt"] });
    expect(queries(me)).toEqual(["garden", "garden"]);
  });
});
