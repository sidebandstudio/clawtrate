// Moving this computer's bots to the engine it joined, through the client (#2535): on that engine,
// the computers that joined it and a person letting one bring its bots; on this computer's engine,
// the move, and how it goes in the state.
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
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

    const machine = { id: machineId, name: "This Mac", connected: true };
    await vi.waitFor(async () =>
      expect(await there.apply({ type: "moveMachines" })).toEqual({
        kind: "listed",
        machines: [machine],
      }),
    );
    expect(await there.apply({ type: "moveAllow", machineId, bots: 1 })).toEqual({
      kind: "allowed",
    });
    const started = await here.apply({ type: "moveBots", botIds: [wren] });
    expect(started).toEqual({ kind: "started", moveId: expect.any(String) });
    await until(here.client, (state) => state.engineWork?.move?.state === "moved");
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
      reason: "This computer hasn't joined an engine to move its bots to.",
    });
    expect(await me.apply({ type: "moveMachines" })).toEqual({ kind: "listed", machines: [] });
    expect(me.client.state.engineWork).toBeUndefined();
  });
});
