// A task's fast mode switch through core's `setTaskModel`: the task keeps a speed of its own only
// while it differs from what it inherits, which only the gateway's row read back says.
import { gatewayStamp, type TaskModelPatch } from "../src/index.ts";
import { describe, expect, it } from "vitest";
import { grantingGateway, KEY, openTask } from "./client-harness.ts";
import { until } from "./fake-gateway.ts";

const target = { key: KEY, botId: "otto", sessionId: "disk-session" };

/** A gateway that resolves a task's speed as OpenClaw does: its own, else the bot's default. */
async function setup(botDefault: boolean | null) {
  const gateway = grantingGateway();
  const connect = gateway.connectReply;
  gateway.connectReply = (params, url) => {
    const reply = connect(params, url);
    if (!reply.ok) return reply;
    (reply.payload as { features: { methods: string[] } }).features.methods = [
      "models.list",
      "sessions.patch",
    ];
    return reply;
  };
  let own: boolean | null = null;
  const session = () => ({
    ...target,
    agentId: "otto",
    model: "dev-1",
    modelProvider: "scripted",
    ...(own === null ? {} : { fastMode: own }),
    effectiveFastMode: own ?? botDefault ?? false,
    effectiveFastModeSource: own !== null ? "session" : botDefault !== null ? "agent" : "default",
  });
  gateway.handlers["agents.list"] = () => ({ agents: [{ id: "otto" }], defaultId: "otto" });
  gateway.handlers["sessions.list"] = () => ({ sessions: [session()], hasMore: false });
  gateway.handlers["sessions.subscribe"] = () => ({
    subscribed: true,
    list: { sessions: [session()], hasMore: false },
  });
  gateway.handlers["sessions.describe"] = () => ({ session: session() });
  gateway.handlers["sessions.patch"] = (raw) => {
    const value = (raw as { fastMode?: boolean | null }).fastMode;
    if (value !== undefined) own = value;
    return { ok: true };
  };
  const { client } = await openTask({ gateway, client: { taskModelSettings: true } });
  await until(() => client.state.connection.gatewayId !== null);
  await until(() => client.state.tasksByBot.otto?.some((each) => each.key === KEY) === true);
  const stamp = gatewayStamp(client.state.connection);
  const press = (on: boolean) =>
    client.setTaskModel(target, stamp, { fastMode: on }, null, {
      connectedAt: client.state.connection.connectedAt,
    });
  const written = () =>
    gateway
      .calls("sessions.patch")
      .map((call) => (call as TaskModelPatch).fastMode)
      .filter((value) => value !== undefined);
  const fast = () => client.state.tasksByBot.otto?.find((each) => each.key === KEY)?.fast;
  return { client, press, written, fast };
}

describe("a task's fast mode switch", () => {
  it("nothing inherited: on writes true; off clears it back to the bot's", async () => {
    const { client, press, written, fast } = await setup(null);
    expect((await press(true)).patch).toEqual({ fastMode: true });
    expect(fast()).toEqual({ mode: true, from: "task", own: true });
    expect((await press(false)).patch).toEqual({ fastMode: null });
    expect(written()).toEqual([true, null]);
    expect(fast()).toEqual({ mode: false, from: "none" });
    client.stop();
  });

  it("the bot's default on: off writes false; on clears it, read back as the bot's", async () => {
    const { client, press, written, fast } = await setup(true);
    expect(fast()).toEqual({ mode: true, from: "defaults" });
    await press(false);
    expect(fast()).toEqual({ mode: false, from: "task", own: false });
    expect((await press(true)).patch).toEqual({ fastMode: null });
    expect(written()).toEqual([false, null]);
    expect(fast()).toEqual({ mode: true, from: "defaults" });
    client.stop();
  });

  it("a task of its own that the cleared row doesn't run as asked: cleared, then written", async () => {
    const { client, press, written } = await setup(true);
    await press(false);
    // Turning it off again from its own "off" is not offered; a second "off" press from another
    // device's stale screen clears it, reads it back on, and writes false again.
    expect((await press(false)).patch).toEqual({ fastMode: false });
    expect(written()).toEqual([false, null, false]);
    client.stop();
  });
});
