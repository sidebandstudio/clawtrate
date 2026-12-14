// A search of bots' folders on the engine (F-033), beside the Files tab: the engine reads one folder
// a connection at a time, so the client sends each folder read in its turn, and a read that waited
// goes only to the engine it was asked of.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHANGED_WHILE_CHOOSING } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { createEngineSession } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

const FOLDER_READS = new Set(["bot.workspace", "bot.workspace.search"]);

/** Every folder read the client sent, on any socket, in order. */
const folderReads = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => FOLDER_READS.has(String(frame.kind)));

describe("a search of bots' folders on one client, on the engine", () => {
  it("F-033: searches and another view's Files tab go in turn, and none is refused", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const ids: string[] = [];
    for (const name of ["Clover", "Daisy", "Maple", "Pine"]) {
      const botId = await bot(me, name);
      writeFileSync(join(started.home, "bots", botId, "garden-plan.txt"), "A note.");
      ids.push(botId);
    }
    const view = createEngineSession(me.client);
    // Each folder read's answer is held until the test hands it over.
    me.hold.when = (frame) =>
      frame.t === "answer" && folderReads(me).some((read) => read.id === frame.id);

    const searches = ids
      .slice(0, 3)
      .map((botId) => me.apply({ type: "searchFiles", query: "garden", botId }));
    const tab = view.apply({ type: "listWorkspace", botId: ids[3]!, path: "", offset: 0 });
    for (let answered = 0; answered < 4; answered += 1) {
      await vi.waitFor(() => expect(me.hold.frames).toHaveLength(1));
      // While one read is out, the next waits here: nothing more went to the engine.
      expect(folderReads(me)).toHaveLength(answered + 1);
      me.hold.frames.shift()!.deliver();
    }
    me.hold.when = null;

    const found = await Promise.all(searches);
    found.forEach((answer, at) =>
      expect(answer).toMatchObject({
        status: "searched",
        botId: ids[at],
        paths: ["garden-plan.txt"],
      }),
    );
    expect((await tab).entries.map((entry) => entry.name)).toContain("garden-plan.txt");
    expect(folderReads(me).map((read) => read.kind)).toEqual([
      "bot.workspace.search",
      "bot.workspace.search",
      "bot.workspace.search",
      "bot.workspace",
    ]);
    view.dispose();
  });

  it("F-033: four searches at once each find their bot's file", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const ids: string[] = [];
    for (const name of ["Clover", "Daisy", "Maple", "Pine"]) {
      const botId = await bot(me, name);
      writeFileSync(join(started.home, "bots", botId, "garden-plan.txt"), "A note.");
      ids.push(botId);
    }
    const view = createEngineSession(me.client);
    const answers = await Promise.allSettled([
      ...ids.map((botId) => me.apply({ type: "searchFiles", query: "garden", botId })),
      view.apply({ type: "listWorkspace", botId: ids[0]!, path: "", offset: 0 }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual(Array(5).fill("fulfilled"));
    for (const [at, botId] of ids.entries())
      expect(answers[at]).toMatchObject({
        value: { status: "searched", botId, paths: ["garden-plan.txt"] },
      });
    view.dispose();
  });

  it("F-033: a search asked while the client still connects goes to the engine that answers", async () => {
    const started = await engine([]);
    const me = await peer(started.address);
    const botId = await bot(me);
    writeFileSync(join(started.home, "bots", botId, "garden-plan.txt"), "A note.");
    // Another client, its engine not known yet: its search waits for the welcome, then goes.
    const other = await peer(started.address);
    expect(other.client.state.connection.gatewayId).toBeNull();
    expect(await other.apply({ type: "searchFiles", query: "garden", botId })).toMatchObject({
      status: "searched",
      paths: ["garden-plan.txt"],
    });
  });

  it("F-033: never sends a search that waited across a connection change", async () => {
    const first = await engine([]);
    const second = await engine([]);
    let moved = false;
    const me: Peer = await peer(first.address, {
      rewrite(frame) {
        if (frame.kind !== "bot.workspace" || moved) return;
        moved = true;
        // The Files tab's read is on its way, the search waits behind it: the client goes elsewhere.
        queueMicrotask(() => void me.client.connect({ url: second.address }));
      },
    });
    const botId = await bot(me);
    const view = createEngineSession(me.client);
    const [tab, search] = await Promise.allSettled([
      view.apply({ type: "listWorkspace", botId, path: "", offset: 0 }),
      me.apply({ type: "searchFiles", query: "garden", botId }),
    ]);
    expect(tab.status).toBe("rejected");
    expect(search).toMatchObject({
      status: "rejected",
      reason: { message: CHANGED_WHILE_CHOOSING },
    });
    await until(
      me.client,
      ({ connection }) =>
        connection.status === "connected" && connection.gatewayUrl === second.address,
    );
    expect(me.sockets[0]!.sent.filter((frame) => frame.kind === "bot.workspace.search")).toEqual(
      [],
    );
    expect(folderReads({ ...me, sockets: me.sockets.slice(1) })).toEqual([]);
    view.dispose();
  });
});
