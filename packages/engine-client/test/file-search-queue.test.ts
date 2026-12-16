// A search of a bot's folder waits its turn behind the connection's other folder reads (#2570,
// F-033): one no longer wanted before it went is never sent; one whose turn or answer doesn't come
// in time settles as such, the batch behind a stuck read at once, while the stuck read keeps its
// place and nothing else waits. A search goes only when a socket takes it, and once: never kept for
// a later welcome, and never sent again after its connection ends. The engine's answers are held on
// the wire; time is the test's own clock.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHANGED_WHILE_CHOOSING } from "@clawtrate/core";
import { createEngineSession, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";
import type { ScriptStep } from "@clawtrate/agents";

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
    async wait() {
      // Wait for the actual answer before moving the client's clock or delivering it.
      if (!me.hold.frames.length) {
        await new Promise<void>((resolve) => {
          me.hold.onHeld = resolve;
        });
        delete me.hold.onHeld;
      }
      expect(me.hold.frames).toHaveLength(1);
    },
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
    await held.wait();
    const search = me.apply({ type: "searchFiles", query: "garden", botId, search: 1 });
    // The search is in the line, its 8 s to go counted from now, before any time passes.
    await settle();
    expect(queries(me)).toEqual([]);
    me.clock.advance(7_000);
    // The Files read answers: the search goes, and its own answer is held for 2 s.
    me.hold.frames.splice(0).forEach((each) => each.deliver());
    await held.wait();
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
    await held.wait();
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

/** Every file search this client sent, on every socket, in order. */
const allSearches = (me: Peer) =>
  me.sockets.flatMap((socket) =>
    socket.sent.filter((frame) => frame.t === "read" && frame.kind === "bot.workspace.search"),
  );
const searchQueries = (me: Peer) =>
  allSearches(me).map((frame) => (frame.payload as { query: string }).query);
/** How many file searches went on each socket. */
const perSocket = (me: Peer) =>
  me.sockets.map(
    (socket) => socket.sent.filter((frame) => frame.kind === "bot.workspace.search").length,
  );
const welcomedAgain = (me: Peer, hello: number) =>
  until(
    me.client,
    ({ connection }) => connection.status === "connected" && connection.hello > hello,
  );

describe("a file search and its connection (F-033, #2570)", () => {
  // The socket is closing but the connection still reads as connected: nothing goes on it, and
  // what was not sent is not kept for the next welcome.
  for (const change of ["closed", "replaced", "disposed", "out of time", "still wanted"] as const)
    it(`F-033: a search asked as its socket closes, then ${change}: ${change === "still wanted" ? "goes once on the next welcome, as a new request" : "nothing goes on the next welcome"}`, async () => {
      const started = await engine([]);
      const me = await peer(started.address);
      const botId = await gardenBot(me, started.home);
      const viewer = createEngineSession(me.client, {}, me.clock);
      const hello = me.client.state.connection.hello;
      me.sockets[0]!.socket.close();
      expect(me.client.state.connection.status).toBe("connected");
      const asked = viewer
        .apply({ type: "searchFiles", query: "garden", botId, search: 1 })
        .catch((error: unknown) => error);
      const unrelated = me.client.read("bot.commands", { botId });
      await Promise.resolve();
      if (change === "closed") await viewer.apply({ type: "endFileSearches" });
      if (change === "disposed") viewer.dispose();
      const replacement =
        change === "replaced"
          ? viewer.apply({ type: "searchFiles", query: "plan", botId, search: 2 })
          : null;
      await until(me.client, ({ connection }) => connection.status === "reconnecting");
      expect(allSearches(me)).toEqual([]);
      me.clock.advance(change === "out of time" ? WAIT + 100 : RETRY_FIRST_MS);
      await welcomedAgain(me, hello);
      // Ordinary reads are kept for the next welcome, as before.
      expect(await unrelated).toBeDefined();
      const outcome = await asked;
      if (change === "still wanted") {
        expect(outcome).toMatchObject({ status: "searched", paths: ["garden-plan.txt"] });
        expect(searchQueries(me)).toEqual(["garden"]);
        expect(perSocket(me)).toEqual([0, 1]);
      } else {
        await settle();
        expect(searchQueries(me)).not.toContain("garden");
        if (change === "closed") expect(outcome).toEqual({ status: "dropped", botId });
        // Its time ran out with no socket to take it: not sent for lack of a connection.
        if (change === "out of time") expect(outcome).toEqual({ status: "not-connected", botId });
        if (change === "replaced") {
          expect(outcome).toEqual({ status: "dropped", botId });
          expect(await replacement).toMatchObject({ status: "searched" });
          expect(searchQueries(me)).toEqual(["plan"]);
        }
      }
      viewer.dispose();
    });

  // Sent once, its answer held: the connection ends, and the same engine comes back.
  for (const change of ["closed", "disposed", "out of time", "still wanted"] as const)
    it(`F-033: a search sent once, then ${change}, and its connection ends: never sent again${change === "still wanted" ? ", and said cut off" : ""}`, async () => {
      const started = await engine([]);
      const me = await peer(started.address);
      const botId = await gardenBot(me, started.home);
      const viewer = createEngineSession(me.client, {}, me.clock);
      const hello = me.client.state.connection.hello;
      const held = holdAnswers(me, new Set(["bot.workspace.search"]));
      const asked = viewer
        .apply({ type: "searchFiles", query: "garden", botId, search: 1 })
        .catch((error: unknown) => error);
      await settle();
      expect(perSocket(me)).toEqual([1]);
      if (change === "closed") await viewer.apply({ type: "endFileSearches" });
      if (change === "disposed") viewer.dispose();
      if (change === "out of time") {
        me.clock.advance(WAIT);
        expect(await asked).toEqual({ status: "timed-out", botId });
      }
      me.sockets[0]!.socket.close();
      await until(me.client, ({ connection }) => connection.status === "reconnecting");
      held.free();
      if (change === "still wanted") expect(await asked).toEqual({ status: "cut-off", botId });
      me.clock.advance(RETRY_FIRST_MS);
      await welcomedAgain(me, hello);
      await settle();
      expect(perSocket(me)).toEqual([1, 0]);
      viewer.dispose();
    });

  it("F-033: an ordinary Files read sent once is still sent again when the same engine comes back", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const botId = await gardenBot(me, started.home);
    const hello = me.client.state.connection.hello;
    const held = holdAnswers(me, new Set(["bot.workspace"]));
    const tab = me.apply({ type: "listWorkspace", botId, path: "", offset: 0 });
    await settle();
    me.sockets[0]!.socket.close();
    await until(me.client, ({ connection }) => connection.status === "reconnecting");
    held.free();
    me.clock.advance(RETRY_FIRST_MS);
    await welcomedAgain(me, hello);
    expect((await tab).entries.map((entry) => entry.name)).toContain("garden-plan.txt");
    const reads = me.sockets.map(
      (socket) => socket.sent.filter((frame) => frame.kind === "bot.workspace").length,
    );
    expect(reads).toEqual([1, 1]);
  });

  it("F-033: a search out when another engine takes the same address is cut off, and nothing goes to the new one", async () => {
    const old = await engine([]);
    const me = await peer(old.address);
    const botId = await gardenBot(me, old.home);
    holdAnswers(me, new Set(["bot.workspace.search"]));
    const asked = me.apply({ type: "searchFiles", query: "garden", botId, search: 1 });
    await settle();
    expect(perSocket(me)).toEqual([1]);
    await old.close();
    expect(await asked).toEqual({ status: "cut-off", botId });
    me.hold.when = null;
    const fresh = await engine([], { port: old.port });
    me.clock.advance(RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.gatewayId === fresh.engineId);
    await settle();
    expect(perSocket(me).slice(1)).toEqual(me.sockets.slice(1).map(() => 0));
  });

  // A search at the front waiting for a connection runs out of time: the reads behind it go on.
  for (const ahead of [true, false])
    it(`F-033: with no connection, the Files tab's read is refused at once${ahead ? ", also behind a search that waited for one" : ""}`, async () => {
      const started = await engine([]);
      const me = await peer(started.address);
      const botId = await gardenBot(me, started.home);
      me.client.disconnect();
      const search = ahead
        ? me.apply({ type: "searchFiles", query: "garden", botId, search: 1 })
        : null;
      let tab = "pending";
      void me.apply({ type: "listWorkspace", botId, path: "", offset: 0 }).then(
        () => (tab = "loaded"),
        () => (tab = "refused"),
      );
      await settle();
      if (search !== null) {
        expect(tab).toBe("pending");
        me.clock.advance(WAIT);
        expect(await search).toEqual({ status: "not-connected", botId });
        await settle();
      }
      expect(tab).toBe("refused");
      expect(allSearches(me)).toEqual([]);
    });

  it("F-033: the \"@\" menu's folder read behind a search waiting for a connection settles once that search's time runs out", async () => {
    const SAY: ScriptStep = { type: "say", pieces: ["Done."] };
    const started = await engine([[SAY]]);
    const me = await peer(started.address);
    const botId = await gardenBot(me, started.home);
    const { key } = await me.apply({ type: "createTask", botId, label: null, text: "Plan." });
    await until(me.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    // The Files tab's read is out, its answer held: the search, then the menu's read, wait behind it.
    holdAnswers(me, new Set(["bot.workspace"]));
    const tab = me
      .apply({ type: "listWorkspace", botId, path: "", offset: 0 })
      .catch((error: unknown) => error);
    await settle();
    const search = me.apply({ type: "searchFiles", query: "garden", botId, search: 1 });
    let menu = "pending";
    void me.apply({ type: "readComposerMenu", key, trigger: "@", query: "garden" }).then(
      () => (menu = "answered"),
      () => (menu = "refused"),
    );
    await settle();
    expect(menu).toBe("pending");
    // The connection ends: the Files read with it; the search waits at the front for a connection.
    me.client.disconnect();
    await tab;
    await settle();
    expect(menu).toBe("pending");
    me.clock.advance(WAIT);
    expect(await search).toEqual({ status: "not-connected", botId });
    await settle();
    // Its read goes on and the menu settles, as it does when its connection ends under it.
    expect(menu).toBe("refused");
    expect(allSearches(me)).toEqual([]);
  });
});

describe("a palette's stamp on its searches (F-033, #2570)", () => {
  const stampOf = (me: Peer) => {
    const { gatewayId, target, hello } = me.client.state.connection;
    return { gatewayId, target, hello };
  };
  const readsWith = (socket: Peer["sockets"][number], text: string) =>
    socket.sent
      .filter((frame) => frame.t === "read" && JSON.stringify(frame.payload).includes(text))
      .map((frame) => frame.kind);

  it("F-033: a search stamped on A, waiting at the front for a socket, is never sent to B at the same address", async () => {
    const a = await engine([]);
    const me = await peer(a.address);
    const botId = await bot(me);
    const stamp = stampOf(me);
    await a.close();
    await until(me.client, ({ connection }) => connection.status === "reconnecting");
    const asked = me
      .apply({ type: "searchFiles", query: "garden", botId, search: 1, stamp })
      .catch((error: unknown) => error);
    await settle();
    const b = await engine([], { port: a.port });
    const owner = await peer(b.address);
    for (const name of ["Fern", "Pond"]) await bot(owner, name);
    // Ready is never said while A's state is still being cleared for B.
    const readyAs: string[] = [];
    const stop = me.client.store.subscribe(() => {
      const { gatewayId, status } = me.client.state.connection;
      if (me.client.sendsNow()) readyAs.push(`${gatewayId === b.engineId ? "B" : "A"} ${status}`);
    });
    me.clock.advance(RETRY_FIRST_MS);
    await until(
      me.client,
      (state) => state.connection.gatewayId === b.engineId && state.bots.length === 2,
    );
    await settle();
    stop();
    expect(readyAs.every((each) => each === "B connected")).toBe(true);
    expect(await asked).toMatchObject({ message: CHANGED_WHILE_CHOOSING });
    expect(readsWith(me.sockets.at(-1)!, "garden")).toEqual([]);
  });

  it("F-033: a stamped message search out when the same engine welcomes again is never sent again", async () => {
    const a = await engine([]);
    const me = await peer(a.address);
    await bot(me);
    const stamp = stampOf(me);
    me.hold.when = (frame) =>
      frame.t === "answer" &&
      me.sockets[0]!.sent.some((each) => each.id === frame.id && each.kind === "messages.search");
    const asked = me
      .apply({ type: "searchMessages", query: "garden", botId: null, stamp })
      .catch((error: unknown) => error);
    await settle();
    expect(me.hold.frames).toHaveLength(1);
    me.sockets[0]!.socket.close();
    await until(me.client, ({ connection }) => connection.status === "reconnecting");
    me.hold.when = null;
    me.clock.advance(RETRY_FIRST_MS);
    await until(
      me.client,
      ({ connection }) => connection.gatewayId === a.engineId && connection.hello > stamp.hello,
    );
    await settle();
    expect(me.sockets.map((socket) => readsWith(socket, "garden").length)).toEqual([1, 0]);
    expect(await asked).toBeInstanceOf(Error);
  });

  it("F-033: a stamp of an earlier connection is refused on arrival, both searches, and nothing goes", async () => {
    const a = await engine([]);
    const me = await peer(a.address);
    const botId = await bot(me);
    const old = stampOf(me);
    const hello = old.hello;
    me.sockets[0]!.socket.close();
    await until(me.client, ({ connection }) => connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await until(me.client, ({ connection }) => connection.hello > hello);
    await expect(
      me.apply({ type: "searchFiles", query: "garden", botId, search: 1, stamp: old }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    await expect(
      me.apply({ type: "searchMessages", query: "garden", botId: null, stamp: old }),
    ).rejects.toThrow(CHANGED_WHILE_CHOOSING);
    // The connection now: both go, once.
    const now = stampOf(me);
    await me.apply({ type: "searchMessages", query: "garden", botId: null, stamp: now });
    await me.apply({ type: "searchFiles", query: "garden", botId, search: 2, stamp: now });
    expect(readsWith(me.sockets[0]!, "garden")).toEqual([]);
    expect(readsWith(me.sockets[1]!, "garden").sort()).toEqual([
      "bot.workspace.search",
      "messages.search",
    ]);
  });
});
