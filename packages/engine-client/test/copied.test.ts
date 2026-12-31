// The answer for an engine that was copied from another Mac (#7319), through the client: what the
// state says of it, that nothing is sent before a yes and says why, and that it is after one.
import { cpSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

const answer = (me: Peer, here: boolean) => {
  const { gatewayId, target, hello } = me.client.state.connection;
  return me.apply({ type: "answerCopied", here, stamp: { gatewayId, target, hello } });
};

it("#7319: a copied engine asks, sends nothing before a yes, and after a no still takes one", async () => {
  const first = await engine([], { serial: "THE-OLD-MAC" });
  const old = await peer(first.address);
  const wren = await bot(old, "Wren");
  old.client.stop();
  await first.close();
  const home = join(tempDir("engine-client-"), "home");
  cpSync(first.home, home, { recursive: true });

  const copy = await engine([[{ type: "say", pieces: ["Here."] }]], {
    home,
    serial: "THE-NEW-MAC",
  });
  const me = await peer(copy.address);
  await connected(me.client);
  const { engineId: from } = first;
  await until(me.client, (state) => state.engineCopied?.state === "asking");
  expect(me.client.state.engineCopied).toEqual({ state: "asking", from });
  expect(me.client.state.connection.gatewayId).toBe(copy.engineId);
  expect(copy.engineId).not.toBe(from);
  // Its bots are there to read, and a press says why nothing goes.
  expect(me.client.state.bots.map(({ id }) => id)).toEqual([wren]);
  const send = () => me.client.command("task.create", { botId: wren, title: "Plan" });
  await expect(send()).rejects.toThrow(/Clawtrate was copied to/);

  await answer(me, false);
  await until(me.client, (state) => state.engineCopied?.state === "not-here");
  await expect(send()).rejects.toThrow(/until you let them work there/);
  await answer(me, true);
  await until(me.client, (state) => state.engineCopied?.state === undefined);
  expect(me.client.state.engineCopied).toEqual({ from });
  await expect(send()).resolves.toBeDefined();
  // A no after that comes too late: the bots work here.
  await expect(answer(me, false)).rejects.toThrow(/work here already/);
});
