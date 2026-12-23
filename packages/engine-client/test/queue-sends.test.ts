// A message sent to wait for the running turn though that turn would take it (#4635): against a
// real engine in this process whose agent can steer, and one whose welcome is from before.
import type { ScriptStep } from "@clawtrate/agents";
import { initialState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { OutcomeUnknownError } from "../src/errors.ts";
import { welcomed } from "../src/fold/connection.ts";
import { RETRY_FIRST_MS } from "../src/index.ts";
import { bot, engine, peer, until, type Peer } from "./engine.ts";

/**
 * A task whose first turn runs until `release`, its agent able to take a message meanwhile. While
 * `is.lost` is set, the engine's answer to a message never arrives; with `is.older`, its welcome
 * doesn't say it takes `queue`.
 */
async function working(older = false) {
  const is = { lost: false, older };
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const turns: ScriptStep[][] = [[{ type: "pause", ms: 1 }], [], [], []];
  const { address, agent } = await engine(turns, {
    agent: { clock: { sleep: () => held }, capabilities: { canSteer: true } },
  });
  const me = await peer(address, {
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
    expect(await going).toBeInstanceOf(OutcomeUnknownError);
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
