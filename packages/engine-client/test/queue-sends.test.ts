// A message sent to wait for the running turn though that turn would take it (#4635): against a
// real engine in this process whose agent can steer, and one whose welcome is from before.
import type { ScriptStep } from "@clawtrate/agents";
import { initialState, withThreadLinks } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { BACK } from "../src/client.ts";
import { CameBack, NotAvailable, Withdrawn } from "../src/errors.ts";
import { welcomed } from "../src/fold/connection.ts";
import { RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

/**
 * A task whose first turn runs until `release`, its agent able to take a message meanwhile. While
 * `is.lost` is set, the engine's answer to a message never arrives; with `is.older`, its welcome
 * doesn't say it takes `queue`. `holdsQueued` is the client's, as the phone's is.
 */
async function working(older = false, holdsQueued = false) {
  const is = { lost: false, older };
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const turns: ScriptStep[][] = [[{ type: "pause", ms: 1 }], [], [], []];
  const { address, agent } = await engine(turns, {
    agent: { clock: { sleep: () => held }, capabilities: { canSteer: true } },
  });
  const me = await peer(address, {
    holdsQueued,
    withhold: (frame) => is.lost && frame.kind === "message.send",
    reshape(frame) {
      if (is.older && frame.t === "welcome") delete frame.queueSends;
    },
  });
  const botId = await bot(me);
  const { key } = await me.apply({ type: "createTask", botId, text: "Plan", label: "Garden" });
  await me.apply({ type: "openSession", key });
  await until(me.client, () => me.client.record(key)?.turns[0]?.status === "running");
  const send = (text: string, mode: "auto" | "queue") =>
    me.apply({ type: "sendMessage", key, text, mode, attachmentIds: [] });
  return { me, key, agent, release, send, is };
}

const sends = (me: Peer) =>
  me.sockets
    .flatMap((socket) => socket.sent)
    .filter((frame) => frame.kind === "message.send")
    .map((frame) => frame.payload as Record<string, unknown>);

describe("#4635: a message sent to wait for the running turn", () => {
  it("#4635: Queue waits for a turn of its own beside a turn that takes a message, shows as waiting on its way, and runs after it; Auto still steers", async () => {
    const { me, key, agent, release, send } = await working();
    expect(me.client.state.connection.queueSends).toBe(true);

    const going = send("Then the beds", "queue");
    // On its way, it shows as a message that waits, not as a steer.
    const row = await until(me.client, (state) => state.transcripts[key]?.outbox[0]);
    expect([row.text, row.mode]).toEqual(["Then the beds", "queue"]);
    const { messageId } = await going;
    await send("Water first", "auto");
    expect(sends(me).slice(-2)).toMatchObject([
      { text: "Then the beds", queue: true },
      { text: "Water first" },
    ]);
    expect(sends(me).at(-1)).not.toHaveProperty("queue");
    const record = () => me.client.record(key)!;
    expect(record().turns.map((turn) => turn.status)).toEqual(["running", "queued"]);
    expect(record().messages.find((each) => each.id === messageId)?.status).not.toBe("steered");

    release();
    await until(me.client, () => record().turns.every((turn) => turn.status === "finished"));
    expect(agent.steered).toEqual(["Water first"]);
    expect(agent.started.map((turn) => turn.text)).toEqual(["Plan", "Then the beds"]);
  });

  it("#4635: an engine from before is never sent `queue`; it decides as it always has", async () => {
    const { me, release, send } = await working(true);
    expect(me.client.state.connection.queueSends).toBe(false);
    await send("Then the beds", "queue");
    expect(sends(me).at(-1)).not.toHaveProperty("queue");
    release();
  });

  it("#4635: a message asked to wait is never sent again to an engine put back to one that would steer it", async () => {
    const { me, key, agent, release, send, is } = await working();
    const before = sends(me).length;
    is.lost = true;
    const going = send("Then the beds", "queue").then(
      () => "sent",
      (error: unknown) => error,
    );
    await expect.poll(() => sends(me).length).toBe(before + 1);
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    is.older = true;
    is.lost = false;
    me.clock.advance(RETRY_FIRST_MS);
    expect(await going).toMatchObject({ message: BACK.lost });
    expect(sends(me)).toHaveLength(before + 1);
    await until(me.client, (state) => state.connection.status === "connected");
    expect(me.client.record(key)!.turns.map((turn) => turn.status)).toEqual(["running"]);
    expect(agent.steered).toEqual([]);
    release();
  });

  it("#4635: whether an engine takes it is its welcome's `queueSends`, and false for one from before or any other value", () => {
    const welcome = (more: Record<string, unknown> = {}) =>
      ({ t: "welcome", engineId: "e1", protocol: 1, version: "1", scopes: [], ...more }) as never;
    expect(welcomed(initialState.connection, welcome({ queueSends: true }), 0).queueSends).toBe(
      true,
    );
    for (const odd of ["true", 1, null, undefined])
      expect(welcomed(initialState.connection, welcome({ queueSends: odd }), 0).queueSends).toBe(
        false,
      );
  });
});

describe("#4719: a message asked to wait behind one still on its way from this client", () => {
  /**
   * A task whose turn runs, with "Water first" sent into it and nothing the engine says back, and
   * another task of its bot, "Map", to link.
   */
  async function behindOne(holdsQueued = true) {
    const task = await working(false, holdsQueued);
    const { me, key } = task;
    const botId = me.client.state.bots[0]!.id;
    const other = await me.apply({ type: "newTask", botId, label: "Map" });
    me.hold.when = () => true;
    const first = task.send("Water first", "auto");
    await expect.poll(() => sends(me).map((each) => each.text)).toContain("Water first");
    /** The row of the message of `text` as the task shows it. */
    const row = (text: string) =>
      until(me.client, (state) => state.transcripts[key]?.outbox.find((m) => m.text === text));
    const answer = () => {
      me.hold.when = null;
      for (const held of me.hold.frames.splice(0)) held.deliver();
    };
    return { ...task, first, row, answer, other };
  }
  const texts = (me: Peer) => sends(me).map((each) => each.text);

  it("#4719: waits here, shown as waiting, until the one before it went, and reaches the engine after it", async () => {
    const { me, send, release, first, row, answer } = await behindOne();
    const second = send("Then the beds", "queue");
    expect(await row("Then the beds")).toMatchObject({
      status: "queued",
      mode: "queue",
      onItsWay: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(texts(me)).not.toContain("Then the beds");

    answer();
    await first;
    await second;
    expect(sends(me).slice(-2)).toMatchObject([
      { text: "Water first" },
      { text: "Then the beds", queue: true },
    ]);
    release();
  });

  it("#4719: a client that doesn't hold, as the Mac's, sends it to the engine at once with `queue`", async () => {
    const { me, send, release, row, answer } = await behindOne(false);
    const second = send("Then the beds", "queue");
    expect(await row("Then the beds")).toMatchObject({ mode: "queue", onItsWay: true });
    await expect.poll(() => sends(me).at(-1)).toMatchObject({ text: "Then the beds", queue: true });
    answer();
    await second;
    release();
  });

  it("#4719: Cancel and Edit take it away before it reaches the engine, Edit with its words and tasks; Tell it now sends it at once, without `queue`", async () => {
    const { me, key, send, release, row, answer, other } = await behindOne();
    const outcome = (going: Promise<unknown>) =>
      going.then(
        () => "sent",
        (error: unknown) => error,
      );

    const cancelled = outcome(send("Then the beds", "queue"));
    const { id: bedsId } = await row("Then the beds");
    await me.apply({ type: "cancelQueued", key, messageId: bedsId });
    expect(await cancelled).toBeInstanceOf(Withdrawn);

    const link = { gateway: me.client.state.connection.gatewayId!, key: other.key };
    const words = withThreadLinks("Then the path", [{ link, title: "Map" }]);
    const taken = outcome(
      me.apply({
        type: "sendMessage",
        key,
        text: words,
        mode: "queue",
        attachmentIds: [],
        app: "garden",
        linkKeys: [other.key],
      }),
    );
    const { id: pathId } = await row(words);
    expect(await me.apply({ type: "takeBackMessage", key, messageId: pathId })).toEqual({
      text: "Then the path",
      app: "garden",
      attachments: [],
      links: [other.key],
    });
    expect(await taken).toBeInstanceOf(Withdrawn);

    const now = send("Then the gate", "queue");
    const { id: gateId } = await row("Then the gate");
    await me.apply({ type: "sendQueuedNow", key, messageId: gateId });
    await expect.poll(() => texts(me)).toContain("Then the gate");
    expect(sends(me).at(-1)).not.toHaveProperty("queue");
    expect(texts(me)).toEqual(["Plan", "Water first", "Then the gate"]);

    answer();
    await now;
    expect(me.client.state.transcripts[key]!.outbox.map((m) => m.text)).not.toContain(
      "Then the beds",
    );
    release();
  });

  it("#4719: the one before refused, it never reaches the engine and comes back in that one's words", async () => {
    const { me, key, send, release } = await working(false, true);
    const first = me
      .apply({
        type: "sendMessage",
        key,
        text: "Water first",
        mode: "auto",
        attachmentIds: [],
        linkKeys: ["no-such-task"],
      })
      .catch((error: unknown) => error);
    const second = send("Then the beds", "queue").catch((error: unknown) => error);
    const refused = await first;
    const back = await second;
    expect(back).toBeInstanceOf(CameBack);
    expect((back as Error).message).toBe((refused as Error).message);
    expect(texts(me)).toEqual(["Plan"]);
    expect(me.client.state.transcripts[key]!.outbox).toEqual([]);
    release();
  });

  it("#4719: an engine from before `queue`, met on a reconnect while it waits, never gets it: it comes back", async () => {
    const { me, send, release, is } = await working(false, true);
    is.lost = true;
    const first = send("Water first", "auto");
    await expect.poll(() => texts(me)).toContain("Water first");
    const second = send("Then the beds", "queue").catch((error: unknown) => error);
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    is.older = true;
    is.lost = false;
    me.clock.advance(RETRY_FIRST_MS);
    await first;
    expect(await second).toBeInstanceOf(NotAvailable);
    expect(texts(me)).not.toContain("Then the beds");
    release();
  });
});
