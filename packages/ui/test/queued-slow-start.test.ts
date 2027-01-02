// A message alone in its chat whose run is slow to start, against a real engine: the engine looks at
// the agent program before it begins the run, and the message stays queued until then. The person,
// agent and bot are stand-ins.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ScriptedAgent } from "@clawtrate/agents";
import { createElement } from "react";
import { expect, it, onTestFinished } from "vitest";
import { bot, connected, engine, peer, until } from "../../engine-client/test/engine.ts";
import { SIGNED_IN } from "../../engine-client/test/other-computer.ts";
import { addDevice, addPerson, testRecord } from "../../engine/test/helpers.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { queuedWords } from "../src/live.ts";
import { useWaitsFor } from "../src/queued-on.ts";
import { act, bridgeFor, create, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();

it("#9545: while its own agent program is slow to start, a message with nothing ahead of it says no more than before", async () => {
  // A Member's message: what its program can be held to is looked at before the run begins.
  const first = await engine([]);
  await first.close();
  const path = join(first.home, "record.sqlite");
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  addPerson(db, "sam", "member");
  const credential = addDevice(record, db, "sam", ["read", "operate"]);
  db.close();
  record.close();

  const looked = Promise.withResolvers<boolean>();
  onTestFinished(() => looked.resolve(true));
  let looking = 0;
  const codex = Object.assign(
    new ScriptedAgent({
      turns: [[{ type: "say", pieces: ["Done."] }]],
      capabilities: { asksEveryTime: true },
    }),
    {
      look: SIGNED_IN,
      asksEveryTimeNow: () => {
        looking += 1;
        return looked.promise;
      },
    },
  );
  const e = await engine([], { home: first.home, agents: new Map([["codex", codex]]) });
  const owner = await peer(e.address);
  await connected(owner.client);
  const botId = await bot(owner, "Ada", "Helps with the garden.", "full");
  const me = await peer(e.address, { credential });
  await connected(me.client);
  const { key } = await me.apply({ type: "newTask", botId, label: "Beds" });
  await me.apply({ type: "openSession", key });
  await me.apply({ type: "sendMessage", key, text: "Hello", mode: "auto", attachmentIds: [] });
  await expect.poll(() => looking).toBe(1);

  const Row = () => {
    const waitsFor = useWaitsFor(useClawtrateState().transcripts[key], false);
    return createElement("p", null, waitsFor ?? queuedWords(false));
  };
  let view!: ReturnType<typeof create>;
  await act(async () => {
    view = create(
      createElement(BridgeProvider, {
        bridge: bridgeFor(me),
        children: createElement(Row),
      }),
    );
  });
  const says = () => textOf(view.root.findAll((node) => node.type === "p")[0]!);
  // Longer than any moment between two runs, and its message still waits.
  await act(() => new Promise((done) => setTimeout(done, 1500)));
  expect(me.client.record(key)!.turns).toMatchObject([{ status: "queued" }]);
  expect(me.client.state.transcripts[key]!.outbox).toMatchObject([{ status: "queued" }]);
  expect(says()).toBe("Sends when it's done");

  await act(async () => {
    looked.resolve(true);
    await until(me.client, () => me.client.record(key)!.turns[0]!.status === "finished");
  });
  expect(me.client.state.transcripts[key]!.outbox).toEqual([]);
});
