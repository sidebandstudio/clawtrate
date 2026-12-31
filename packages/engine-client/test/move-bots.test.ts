// Moving this computer's bots to the engine it joined, through the client (#2535): on that engine,
// the computers that joined it and a person letting one bring its bots; on this computer's engine,
// the move, and how it goes in the state.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ASK_AGAIN_MS } from "../../engine/src/keep-work.ts";
import { joinHome, readWork, setWork } from "../../engine/src/work.ts";
import { bot, connected, engine, peer, until } from "./engine.ts";

describe("moving this computer's bots through the client", () => {
  it("F-713 #2535: the engine joined lets this computer bring a bot, and the state shows it go", async () => {
    const home = await engine([], { remoteTurns: true });
    const there = await peer(home.address);
    await connected(there.client);
    const work = join(tempDir("client-work-"), "work");
    setWork(work, { on: true });
    const { code } = (await there.client.call("machine.code.create", {})) as { code: string };
    const where = { address: `ws://127.0.0.1:${home.port}`, engineId: home.engineId };
    await joinHome(work, where, code, "This Mac");
    const machineId = readWork(work).home!.id;
    const mac = await engine([], { workHome: work });
    const here = await peer(mac.address);
    const wren = await bot(here, "Wren");
    await until(here.client, (state) => state.engineWork?.joined);

    /** This computer as the home's state lists it, from its shell. */
    const machines = (connected: boolean) =>
      until(there.client, (state) =>
        state.workMachines?.some((each) => each.id === machineId && each.connected === connected),
      );
    // This computer links there only for a move.
    await machines(false);
    const started = await here.apply({ type: "moveBots", botIds: [wren] });
    expect(started).toEqual({ kind: "started", moveId: expect.any(String) });
    // It asks again on this engine's clock once its link is up, and the home hasn't allowed it.
    await machines(true);
    mac.clock.advance(ASK_AGAIN_MS);
    await until(here.client, (state) => state.engineWork?.move?.waitsForAllow);
    const linkId = there.client.state.workMachines!.find((each) => each.id === machineId)!.moveLink!
      .id;
    expect(
      await there.apply({ type: "moveAllow", machineId, bots: 1, linkId: "earlier" }),
    ).toMatchObject({
      kind: "refused",
    });
    expect(await there.apply({ type: "moveAllow", machineId, bots: 1, linkId })).toEqual({
      kind: "allowed",
    });
    await until(there.client, (state) =>
      state.workMachines?.some((each) => each.id === machineId && each.moveLink?.bots === 1),
    );
    mac.clock.advance(ASK_AGAIN_MS);
    await until(here.client, (state) => state.engineWork?.move?.state === "moved");
    await machines(false);
    expect(here.client.state.engineWork).toEqual({
      joined: true,
      move: {
        id: (started as { moveId: string }).moveId,
        bots: [{ id: wren, name: "Wren" }],
        moved: 1,
        state: "moved",
      },
    });
  });

  it("F-713 #2535: a refusal comes through in the engine's own words", async () => {
    const home = await engine([]);
    const me = await peer(home.address);
    await connected(me.client);
    expect(await me.apply({ type: "moveAllow", machineId: "machine", bots: 1 })).toEqual({
      kind: "refused",
      reason: "Running a bot on another computer isn't turned on yet.",
    });
    expect(await me.apply({ type: "moveBots", botIds: ["nobody"] })).toEqual({
      kind: "refused",
      // An engine not told its computer's name calls it so: the words are read on any device.
      reason: "The engine's computer hasn't joined an engine to move its bots to.",
    });
    expect(me.client.state.engineWork).toBeUndefined();
  });
});
