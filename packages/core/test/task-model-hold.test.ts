// F-045: a task's model change and the messages behind it. A message is never held for ever behind
// a change waiting for its turn, and the change is written only after a fresh read of the task
// shows no turn running.
import { gatewayStamp } from "../src/index.ts";
import { TASK_MODEL_READ_MS, TASK_MODEL_SEND_HOLD_MS } from "../src/client.ts";
import { describe, expect, it } from "vitest";
import { grantingGateway, KEY, openTask } from "./client-harness.ts";
import { until } from "./fake-gateway.ts";

const target = { key: KEY, botId: "otto", sessionId: "disk-session" };

/**
 * A gateway whose task row this test sets: `hasActiveRun` as the gateway says it in the list and
 * on events, and `running` as it says it to a fresh read of the bot's active sessions.
 */
async function setup(row: { hasActiveRun: boolean }, running: () => boolean) {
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
  const session = () => ({
    ...target,
    agentId: "otto",
    model: "dev-1",
    modelProvider: "scripted",
    hasActiveRun: row.hasActiveRun,
    ...(row.hasActiveRun ? { status: "running" } : {}),
    thinkingLevel: "medium",
  });
  gateway.handlers["agents.list"] = () => ({ agents: [{ id: "otto" }], defaultId: "otto" });
  gateway.handlers["sessions.list"] = (raw) => {
    const params = raw as { activeOnly?: boolean };
    if (params.activeOnly)
      return {
        sessions: running() ? [{ ...session(), hasActiveRun: true, status: "running" }] : [],
        hasMore: false,
      };
    return { sessions: [session()], hasMore: false };
  };
  gateway.handlers["sessions.subscribe"] = () => ({
    subscribed: true,
    list: { sessions: [session()], hasMore: false },
  });
  gateway.handlers["sessions.describe"] = () => ({ session: session() });
  gateway.handlers["sessions.patch"] = () => ({ ok: true });
  const { client } = await openTask({ gateway, client: { taskModelSettings: true } });
  await until(() => client.state.connection.gatewayId !== null);
  await until(() => client.state.tasksByBot.otto?.some((each) => each.key === KEY) === true);
  const stamp = gatewayStamp(client.state.connection);
  const save = () => client.setTaskModel(target, stamp, { model: "scripted/dev-2" }, null);
  return { client, gateway, save };
}

describe("F-045: a message is never held for ever behind a model change", () => {
  it("with a kept row still saying a turn runs that the gateway has ended, the change goes once a fresh read shows no turn, and the message after it", async () => {
    // The kept row says a turn runs; the transcript has none; the gateway runs none.
    const { client, gateway, save } = await setup({ hasActiveRun: true }, () => false);
    try {
      const changed = save();
      client.sendMessage(KEY, "After the change");
      expect(gateway.calls("chat.send")).toHaveLength(0);
      expect(gateway.calls("sessions.patch")).toHaveLength(0);
      // Within the read's interval and a little more: the change is written, then the message goes.
      await until(() => gateway.calls("sessions.patch").length === 1, TASK_MODEL_READ_MS + 2_000);
      await changed;
      await until(() => gateway.calls("chat.send").length === 1);
      expect(gateway.calls("chat.send")).toHaveLength(1);
    } finally {
      client.stop();
    }
  }, 20_000);

  it("while a turn still seems to run, the message goes at the deadline and the change keeps waiting", async () => {
    // The gateway says the task runs, to every read: nothing ends the change's wait.
    const { client, gateway, save } = await setup({ hasActiveRun: true }, () => true);
    try {
      const changed = save().catch((error: unknown) => error);
      client.sendMessage(KEY, "Don't wait for ever");
      await until(() => gateway.calls("chat.send").length === 1, TASK_MODEL_SEND_HOLD_MS + 3_000);
      // Sent once, and the change was never written.
      expect(gateway.calls("chat.send")).toHaveLength(1);
      expect(gateway.calls("sessions.patch")).toHaveLength(0);
      client.stop();
      await changed;
    } finally {
      client.stop();
    }
  }, 20_000);
});

describe("F-045: the change is written only after a fresh read shows no turn", () => {
  it("a turn another device started, not yet heard of here, keeps the change waiting until it ends", async () => {
    let elsewhere = true;
    // Kept row idle; the gateway's fresh read says a turn runs.
    const { client, gateway, save } = await setup({ hasActiveRun: false }, () => elsewhere);
    try {
      const changed = save();
      await until(() => gateway.calls("sessions.list").some((call) => isActiveRead(call)));
      await new Promise<void>((resolve) => setTimeout(resolve, 300));
      expect(gateway.calls("sessions.patch")).toHaveLength(0);
      elsewhere = false;
      await until(() => gateway.calls("sessions.patch").length === 1, TASK_MODEL_READ_MS + 2_000);
      await changed;
    } finally {
      client.stop();
    }
  }, 20_000);
});

function isActiveRead(call: unknown): boolean {
  return (call as { activeOnly?: boolean } | undefined)?.activeOnly === true;
}
