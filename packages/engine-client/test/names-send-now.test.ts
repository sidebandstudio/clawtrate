// "Regenerate name" and a queued message's "Tell it now" through the session, against a real engine
// in this process.
import type { NameTaskInput, ScriptStep } from "@clawtrate/agents";
import {
  noDesktopUpdates,
  REGENERATE_FAILED,
  type ClawtrateBridge,
  type OutgoingMessage,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../../ui/src/bridge.tsx";
import { ShelfRow } from "../../ui/src/Composer.tsx";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const row = (me: Peer, botId: string, key: string): Task | undefined =>
  me.client.state.tasksByBot[botId]?.find((task) => task.key === key);

/** A task's first turn waits here until `release`; the turns after it finish at once. */
function held() {
  let release = () => {};
  const until = new Promise<void>((resolve) => (release = resolve));
  const turns: ScriptStep[][] = [[{ type: "pause", ms: 1 }], [], [], []];
  return { turns, clock: { sleep: () => until }, release };
}

/** The agent's names, from whatever `naming` is when it is asked. */
function names() {
  const given = {
    naming: async (_input: NameTaskInput): Promise<string> => "Watering the beds",
    nameTask: (input: NameTaskInput) => given.naming(input),
  };
  return given;
}

/**
 * Every task lane the engine runs at once holds a waiting turn of a task of its own, so another
 * task's turns all wait. Gives each of those turns' ids.
 */
async function fillLanes(me: Peer, botId: string): Promise<string[]> {
  const turns: string[] = [];
  const tasks: string[] = [];
  for (let i = 0; i < 8; i += 1) {
    const taskId = (await me.client.command("task.create", { botId, title: `Busy ${i}` })).made[0]!;
    const { made } = await me.client.command("message.send", { taskId, text: "Wait" });
    tasks.push(taskId);
    turns.push(made[1]!);
  }
  await until(me.client, () => tasks.every((key) => row(me, botId, key)?.status === "running"));
  return turns;
}

/** A queued message's row as the composer's shelf draws it, as text. */
function shelfRow(message: OutgoingMessage, taskKey: string): string {
  const refuse = () => Promise.reject(new Error("not in this test"));
  const bridge: ClawtrateBridge = {
    desktopUpdates: noDesktopUpdates,
    info: { kind: "desktop", version: "test", devGateway: null },
    getState: () => {
      throw new Error("not in this test");
    },
    subscribe: () => () => {},
    send: refuse,
    invoke: refuse,
    attach: refuse,
  };
  const row = createElement(ShelfRow, {
    message,
    taskKey,
    stopping: false,
    asking: false,
    steers: true,
    act: () => {},
    onTakenBack: () => {},
    onNotice: () => {},
  });
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: row }))
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const sendText = (me: Peer, key: string, text: string) =>
  me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });

const again = (me: Peer, key: string) =>
  me.apply({ type: "regenerateTaskName", key, sessionId: "", stamp: stamp(me.client) });

describe("Regenerate name on the engine", () => {
  it("names a task again, and the list shows the new name when the answer comes", async () => {
    const given = names();
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]], {
      agent: { nameTask: given.nameTask },
    });
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Water", label: "Beds" });
    await until(me.client, () => row(me, botId, key)?.title === "Beds");

    // Each frame reaches the client on a turn of its own: the new title is in the store before
    // the answer settles the call.
    const order: string[] = [];
    const stop = me.client.store.subscribe(() => {
      if (row(me, botId, key)?.title === "Watering the beds" && !order.includes("title"))
        order.push("title");
    });
    const outcome = await again(me, key).finally(() => order.push("answer"));
    stop();
    expect(outcome).toEqual({ status: "renamed", name: "Watering the beds" });
    expect(order).toEqual(["title", "answer"]);
  });

  it("says why a name was not made, in the words the menu shows", async () => {
    const given = names();
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]], {
      agent: { nameTask: given.nameTask },
    });
    const me = await peer(address);
    const botId = await bot(me);
    const failed = (reason: keyof typeof REGENERATE_FAILED) => ({
      status: "failed",
      reason: REGENERATE_FAILED[reason],
    });

    const empty = await me.apply({ type: "newTask", botId, label: "Empty" });
    expect(await again(me, empty.key)).toEqual(failed("empty"));

    const { key } = await me.apply({ type: "createTask", botId, text: "Water", label: "Beds" });
    given.naming = async () => {
      throw new Error("no model");
    };
    expect(await again(me, key)).toEqual(failed("noModel"));

    // A name typed while the agent works wins.
    let answer = (_name: string) => {};
    const asked = new Promise<void>((resolve) => {
      given.naming = () => {
        resolve();
        return new Promise((named) => (answer = named));
      };
    });
    const typedOver = again(me, key);
    await asked;
    await me.apply({ type: "renameTask", key, label: "Typed", stamp: stamp(me.client) });
    answer("Watering the beds");
    expect(await typedOver).toEqual(failed("renamed"));
    expect(row(me, botId, key)?.title).toBe("Typed");

    // A task deleted while the agent works saves nothing.
    const askedAgain = new Promise<void>((resolve) => {
      given.naming = () => {
        resolve();
        return new Promise(() => {});
      };
    });
    const deleted = again(me, key);
    await askedAgain;
    await me.apply({ type: "deleteTask", key, stamp: stamp(me.client) });
    expect(await deleted).toEqual(failed("notSaved"));

    // A reason the engine doesn't send reads as a name the model didn't write.
    const other = await me.apply({ type: "createTask", botId, text: "Weed", label: "Rows" });
    given.naming = async () => "Weeding the rows";
    const call = me.client.call;
    me.client.call = async (kind, payload) =>
      kind === "task.name.again"
        ? { ...((await call(kind, payload)) as object), status: "failed", reason: "busy" }
        : call(kind, payload);
    expect(await again(me, other.key)).toEqual(failed("noModel"));
  });

  it("lists the name a bot gives a task after its first message", async () => {
    const given = names();
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]], {
      agent: { nameTask: given.nameTask },
    });
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Water", label: null });
    await until(me.client, () => row(me, botId, key)?.title === "Watering the beds");
  });
});

describe("Tell it now on the engine", () => {
  it("starts a queued message's turn first when none is running, the others in their order", async () => {
    const turns = held();
    const { address, agent } = await engine(turns.turns, { agent: { clock: turns.clock } });
    const me = await peer(address);
    const botId = await bot(me);
    await fillLanes(me, botId);

    const { key } = await me.apply({ type: "createTask", botId, text: "One", label: "Plan" });
    await sendText(me, key, "Two");
    const { messageId } = await sendText(me, key, "Three");
    const waiting = () => me.client.record(key)?.turns ?? [];
    await until(me.client, () => waiting().length === 3);
    const [one, two, three] = waiting().map((turn) => turn.id);

    await me.apply({ type: "sendQueuedNow", key, messageId });
    await until(me.client, () => waiting()[0]?.id === three);
    expect(waiting().map((turn) => [turn.id, turn.status])).toEqual([
      [three, "queued"],
      [one, "queued"],
      [two, "queued"],
    ]);

    turns.release();
    await until(me.client, () =>
      me.client.state.transcripts[key]?.runs.every((run) => run.state === "completed"),
    );
    const mine = new Set([one, two, three]);
    const started = agent.started.filter((turn) => mine.has(turn.turnId));
    expect(started.map((turn) => turn.turnId)).toEqual([three, one, two]);
  });

  it("lists a message queued in a task with nothing running, with Tell it now, and starts it first", async () => {
    const turns = held();
    const { address } = await engine(turns.turns, { agent: { clock: turns.clock } });
    const me = await peer(address);
    const botId = await bot(me);
    const busy = await fillLanes(me, botId);
    const { key } = await me.apply({ type: "newTask", botId, label: "Plan" });
    await me.apply({ type: "openSession", key });
    const two = await sendText(me, key, "Two");
    const three = await sendText(me, key, "Three");
    const queued = await until(me.client, (state) => {
      const transcript = state.transcripts[key];
      return transcript?.outbox.length === 2 && transcript;
    });
    expect(queued.runs.every((run) => run.state !== "running")).toBe(true);
    expect(queued.outbox.map((message) => [message.id, message.status])).toEqual([
      [two.messageId, "queued"],
      [three.messageId, "queued"],
    ]);
    expect(shelfRow(queued.outbox[1]!, key)).toBe(
      "Sends when it&#x27;s done Three Tell it now Cancel",
    );

    // A check-in's message queued the same way is drawn as a message: it can't be sent now.
    const { made } = await me.client.command("checkin.create", {
      botId,
      name: "Morning",
      text: "Plan the day.",
      schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
      target: "one-task",
    });
    const known = new Set(me.client.state.tasksByBot[botId]?.map((task) => task.key));
    await me.client.command("checkin.run", { checkInId: made[0]! });
    const checkIn = await until(me.client, (state) =>
      state.tasksByBot[botId]?.find((task) => !known.has(task.key)),
    );
    await me.apply({ type: "openSession", key: checkIn.key });
    const asked = await until(me.client, (state) => {
      const transcript = state.transcripts[checkIn.key];
      return transcript?.status === "ready" && transcript.runs.length === 1 && transcript;
    });
    expect(asked.runs[0]?.state).not.toBe("running");
    expect(asked.outbox).toEqual([]);
    expect(asked.items.map((item) => item.blocks[0])).toEqual([
      { kind: "text", text: "Plan the day." },
    ]);

    await me.apply({ type: "sendQueuedNow", key, messageId: three.messageId });
    await me.client.command("turn.stop", { turnId: busy[0]! });
    const started = await until(me.client, (state) => {
      const transcript = state.transcripts[key];
      return transcript?.runs.some((run) => run.state === "running") && transcript;
    });
    expect(started.outbox.map((message) => message.id)).toEqual([two.messageId]);
    expect(started.items.map((item) => item.id)).toEqual([three.messageId]);
    turns.release();
  });

  it("gives a queued message to the running turn when it can take one", async () => {
    const turns = held();
    const { address, agent } = await engine(turns.turns, {
      agent: { clock: turns.clock, capabilities: { canSteer: true } },
    });
    const me = await peer(address);
    const botId = await bot(me);
    // Sent while its task waits for a lane, the second message is queued, not given to a turn.
    const busy = await fillLanes(me, botId);
    const { key } = await me.apply({ type: "createTask", botId, text: "One", label: "Plan" });
    const { messageId } = await sendText(me, key, "Two");
    await me.client.command("turn.stop", { turnId: busy[0]! });
    await until(me.client, (state) => state.transcripts[key]?.outbox[0]?.id === messageId);

    await me.apply({ type: "sendQueuedNow", key, messageId });
    const joined = await until(me.client, (state) => {
      const transcript = state.transcripts[key];
      return transcript?.outbox.length === 0 && transcript;
    });
    expect(joined.items.find((item) => item.id === messageId)?.steered).toBe(true);
    expect(joined.runs).toHaveLength(1);
    expect(agent.steered).toContain("Two");
    turns.release();
  });

  it("refuses while the running turn can't take a message, in the engine's words", async () => {
    const turns = held();
    const { address } = await engine(turns.turns, { agent: { clock: turns.clock } });
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "One", label: "Plan" });
    const { messageId } = await sendText(me, key, "Two");
    await until(me.client, (state) => state.transcripts[key]?.outbox[0]?.id === messageId);

    await expect(me.apply({ type: "sendQueuedNow", key, messageId })).rejects.toThrow(
      "The running turn can't take a message now. This one waits for it.",
    );
    expect(me.client.state.transcripts[key]?.outbox.map((message) => message.id)).toEqual([
      messageId,
    ]);
    turns.release();
  });
});
