// F-045: a task's model change on a client that doesn't let it hold sends (the desktop's
// `taskModelHoldsSends: false`), and a change that carries the hello of the connection its
// screen was read on: read fresh once, refused on any other connection, written only once a read
// shows no turn running.
import { gatewayStamp, TASK_TURN_UNREAD } from "../src/index.ts";
import { CONNECTION_CHANGED } from "../src/failure-words.ts";
import { describe, expect, it } from "vitest";
import { grantingGateway, KEY, openTask } from "./client-harness.ts";
import { until } from "./fake-gateway.ts";

const target = { key: KEY, botId: "otto", sessionId: "disk-session" };
type Row = { hasActiveRun: boolean; sessionId?: string };
type Active = () => { rows: Row[]; hasMore?: boolean } | "refuse";

async function setup(row: Row, active: Active, holdsSends?: boolean) {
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
  const session = (over: Row = row) => ({
    ...target,
    agentId: "otto",
    model: "dev-1",
    modelProvider: "scripted",
    ...over,
    ...(over.hasActiveRun ? { status: "running" } : {}),
  });
  gateway.handlers["agents.list"] = () => ({ agents: [{ id: "otto" }], defaultId: "otto" });
  gateway.handlers["sessions.list"] = (raw) => {
    if ((raw as { activeOnly?: boolean }).activeOnly) {
      const answer = active();
      if (answer === "refuse") throw new Error("not now");
      return {
        sessions: answer.rows.map((each) => session(each)),
        hasMore: answer.hasMore ?? false,
      };
    }
    return { sessions: [session()], hasMore: false };
  };
  gateway.handlers["sessions.subscribe"] = () => ({
    subscribed: true,
    list: { sessions: [session()], hasMore: false },
  });
  gateway.handlers["sessions.describe"] = () => ({ session: session() });
  gateway.handlers["sessions.patch"] = () => ({ ok: true });
  const { client } = await openTask({
    gateway,
    client: {
      taskModelSettings: true,
      ...(holdsSends === undefined ? {} : { taskModelHoldsSends: holdsSends }),
    },
  });
  await until(() => client.state.connection.gatewayId !== null);
  await until(() => client.state.tasksByBot.otto?.some((each) => each.key === KEY) === true);
  const stamp = gatewayStamp(client.state.connection);
  const connectedAt = client.state.connection.connectedAt;
  const save = (seen: { connectedAt: number | null } | undefined = { connectedAt }) =>
    client.setTaskModel(target, stamp, { model: "scripted/dev-2" }, null, seen);
  const activeReads = () =>
    gateway.calls("sessions.list").filter((call) => (call as { activeOnly?: boolean }).activeOnly)
      .length;
  return { client, gateway, save, activeReads, connectedAt };
}

describe("F-045: with sends not held, a waiting model change never touches a message", () => {
  it("sends each message at once by the ordinary path, in order, to the task it was sent in", async () => {
    // A kept row that says a turn runs, and no turn this client follows: the change waits.
    const { client, gateway, save } = await setup(
      { hasActiveRun: true },
      () => ({
        rows: [{ hasActiveRun: true }],
      }),
      false,
    );
    try {
      const changed = save().catch((error: unknown) => error);
      await until(() => gateway.calls("sessions.list").length > 0);
      client.sendMessage(KEY, "First");
      await until(() => gateway.calls("chat.send").length === 1);
      expect(gateway.calls("sessions.patch")).toHaveLength(0);
      const sent = gateway.calls("chat.send") as Array<{ sessionKey: string; message: string }>;
      expect(sent[0]).toMatchObject({ sessionKey: KEY });
      expect(sent[0]!.message).toContain("First");
      client.sendMessage(KEY, "Second");
      await until(() => gateway.calls("chat.send").length === 2);
      const both = gateway.calls("chat.send") as Array<{ sessionKey: string; message: string }>;
      expect(both.map((each) => each.sessionKey)).toEqual([KEY, KEY]);
      expect(both[1]!.message).toContain("Second");
      client.stop();
      await changed;
    } finally {
      client.stop();
    }
  });

  it("holds them as before when the option is left as it is (the phone's)", async () => {
    const { client, gateway, save } = await setup({ hasActiveRun: true }, () => ({
      rows: [{ hasActiveRun: true }],
    }));
    try {
      const changed = save(undefined).catch((error: unknown) => error);
      client.sendMessage(KEY, "Held");
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
      expect(gateway.calls("chat.send")).toHaveLength(0);
      client.stop();
      await changed;
    } finally {
      client.stop();
    }
  });
});

describe("F-045: the change is written at its turn's end, read fresh once, with no read loop", () => {
  it("writes at once when the one fresh read shows no turn, over a kept row that says one runs", async () => {
    const { client, gateway, save, activeReads } = await setup(
      { hasActiveRun: true },
      () => ({
        rows: [],
      }),
      false,
    );
    try {
      await save();
      expect(gateway.calls("sessions.patch")).toHaveLength(1);
      expect(activeReads()).toBe(1);
    } finally {
      client.stop();
    }
  });

  it("a read refused, or not the whole answer, writes nothing and asks no more", async () => {
    const answers: Array<ReturnType<Active>> = ["refuse", { rows: [], hasMore: true }];
    for (const answer of answers) {
      const { client, gateway, save, activeReads } = await setup(
        { hasActiveRun: false },
        () => answer,
        false,
      );
      try {
        await expect(save()).rejects.toThrow(TASK_TURN_UNREAD);
        await new Promise<void>((resolve) => setTimeout(resolve, 300));
        expect(gateway.calls("sessions.patch")).toHaveLength(0);
        expect(activeReads()).toBe(1);
      } finally {
        client.stop();
      }
    }
  });

  it("an active replacement session under the same key is the task changed: one read, nothing written", async () => {
    const { client, gateway, save, activeReads } = await setup(
      { hasActiveRun: false },
      () => ({
        rows: [{ hasActiveRun: true, sessionId: "replacement" }],
      }),
      false,
    );
    try {
      await expect(save()).rejects.toThrow("This chat has changed");
      await new Promise<void>((resolve) => setTimeout(resolve, 700));
      expect(activeReads()).toBe(1);
      expect(gateway.calls("sessions.patch")).toHaveLength(0);
    } finally {
      client.stop();
    }
  });
});

describe("F-045: a change belongs to the connection its screen was read on", () => {
  it("a command carrying an earlier hello, as one replayed after a reconnect, writes nothing", async () => {
    const { client, gateway, save, connectedAt } = await setup(
      { hasActiveRun: false },
      () => ({
        rows: [],
      }),
      false,
    );
    try {
      await expect(save({ connectedAt: (connectedAt ?? 0) - 1 })).rejects.toThrow(
        CONNECTION_CHANGED,
      );
      expect(gateway.calls("sessions.patch")).toHaveLength(0);
      expect(
        gateway
          .calls("sessions.list")
          .filter((call) => (call as { activeOnly?: boolean }).activeOnly),
      ).toHaveLength(0);
    } finally {
      client.stop();
    }
  });
});
