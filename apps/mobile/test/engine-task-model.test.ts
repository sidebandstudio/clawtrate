// F-045 on the engine: a chat's model and effort changed from the phone, against a real engine in
// this process whose agent lists its models. The phone's bridge session reads the bot's models,
// sends only what changed, puts the bot's own back, and says each as the chat says it; a change
// held to another engine is refused before anything is sent. The words and rows alone are in
// task-model.test.ts. Every name is invented.

import type { CatalogModel, TaskModelPatch } from "@clawtrate/core";
import { createEngineSession } from "@clawtrate/engine-client";
import { describe, expect, it } from "vitest";
import {
  bot,
  engine,
  peer,
  stamp,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import {
  canChooseTaskModel,
  chosenModelPatch,
  taskModelSummary,
} from "../src/presentation/task-model.ts";

const LISTED = [
  {
    id: "loam",
    name: "Loam",
    isDefault: true,
    efforts: ["low", "high"],
    defaultEffort: "high",
    fast: false,
  },
  { id: "clay", name: "Clay", isDefault: false, efforts: [], fast: false },
];

/** A task of a bot on an engine whose agent lists `LISTED`, and the phone's session on it. */
async function opened() {
  const { address, clock } = await engine([], {
    look: async () => ({ found: true, signedIn: true, models: LISTED }),
  });
  const me = await peer(address);
  const botId = await bot(me);
  const session = createEngineSession(me.client);
  const { key } = await session.apply({ type: "newTask", botId, label: "Beds" });
  const row = () => me.client.state.tasksByBot[botId]?.find((each) => each.key === key);
  await until(
    me.client,
    (state) => state.accounts.models.some((each) => each.id === "loam") && row(),
  );
  const target = { key, botId, sessionId: row()!.sessionId };
  return { me, session, row: () => row()!, target, clock };
}

const sent = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.kind === "task.model.set")
    .map((frame) => frame.payload);

describe("F-045 on the engine: the phone changes one chat's settings", () => {
  it("lists the bot's models, writes just the model and effort, and clears both overrides", async () => {
    const { me, session, row, target } = await opened();
    const listed = await session.apply({
      type: "listTaskModels",
      task: target,
      stamp: stamp(me.client),
    });
    expect(listed.status === "ready" && listed.models.map((each) => each.name)).toEqual([
      "Codex picks",
      "Loam",
      "Clay",
    ]);
    const loam = listed.status === "ready" && listed.models.find((each) => each.id === "loam");
    expect(loam).toBeTruthy();
    const save = (patch: TaskModelPatch) =>
      session.apply({ type: "setTaskModel", task: target, stamp: stamp(me.client), patch });

    await expect(save(chosenModelPatch(loam as CatalogModel, "low"))).resolves.toMatchObject({
      patch: { model: "codex/loam", thinkingLevel: "low" },
    });
    await until(me.client, () => row().effort === "low");
    expect(taskModelSummary(row(), "Ada")).toBe("codex/loam · Low");

    await save({ thinkingLevel: "high" });
    await until(me.client, () => row().effort === "high");
    expect(taskModelSummary(row(), "Ada")).toBe("codex/loam · High");

    await save({ model: null, thinkingLevel: null });
    await until(me.client, () => row().modelOverride === undefined && row().effort == null);
    expect(taskModelSummary(row(), "Ada")).toBe("Ada's own");
    expect(sent(me)).toEqual([
      { taskId: target.key, model: "loam", effort: "low" },
      { taskId: target.key, effort: "high" },
      { taskId: target.key, model: null, effort: null },
    ]);
  });

  it("#1383: a change is told with the engine's time, as the messages around it, whatever this device's clock says", async () => {
    const { me, session, target, clock } = await opened();
    const save = (thinkingLevel: string) =>
      session.apply({
        type: "setTaskModel",
        task: target,
        stamp: stamp(me.client),
        patch: { thinkingLevel },
      });
    expect((await save("low")).at).toBe(clock.now());
    clock.step(60_000);
    expect((await save("high")).at).toBe(clock.now());
  });

  it("#1383: a change the engine took counts as made when the connection is lost before the chat shows it", async () => {
    const { me, session, target, clock } = await opened();
    const answered = Promise.withResolvers<void>();
    me.hold.when = (frame) => {
      if (frame.t === "result") answered.resolve();
      return String(frame.t).startsWith("shell");
    };
    const save = session.apply({
      type: "setTaskModel",
      task: target,
      stamp: stamp(me.client),
      patch: { model: "codex/clay" },
    });
    await answered.promise;
    // The answer itself is handed over a turn of the event loop later.
    for (let i = 0; i < 3; i += 1) await new Promise((done) => setImmediate(done));
    me.client.stop();
    await expect(save).resolves.toMatchObject({
      at: clock.now(),
      patch: { model: "codex/clay" },
    });
  });

  it("requires the engine the chat was opened on, and sends nothing for another", async () => {
    const { me, session, target } = await opened();
    const here = stamp(me.client);
    expect(canChooseTaskModel(me.client.state, here)).toBe(true);
    const elsewhere = { ...here, gatewayId: "another" };
    expect(canChooseTaskModel(me.client.state, elsewhere)).toBe(false);
    await expect(
      session.apply({
        type: "setTaskModel",
        task: target,
        stamp: elsewhere,
        patch: { model: null },
      }),
    ).rejects.toThrow();
    expect(sent(me)).toEqual([]);
  });
});
