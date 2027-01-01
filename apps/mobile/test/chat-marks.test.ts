import { initialState, type Bot, type ClawtrateState, type Task } from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { bot, engine, peer, until } from "../../../packages/engine-client/test/engine.ts";
import { useGatewayRead } from "../src/gateway-read.ts";
import { homeModel, taskRow, taskRows, unreadSeenOnPhone } from "../src/lists.ts";
import { startedTask } from "../src/navigation.ts";
import { usePhoneReads } from "../src/reads.ts";
import { mount } from "./fixtures/render.ts";

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
}));

const pip: Bot = {
  id: "pip",
  name: "Pip",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const hike = (extra: Partial<Task>): Task => ({
  ...startedTask("pip", "hike"),
  title: "Hike",
  preview: "Ready",
  updatedAt: 10,
  ...extra,
});
const row = (task: Task, seen = {}, current = true) => taskRow(task, seen, 20, current, {}, true);
const botState = (task: Task, seen = {}, status: "connected" | "reconnecting" = "connected") =>
  homeModel(
    {
      ...initialState,
      connection: { ...initialState.connection, engine: true, status, gatewayId: "garden" },
      discovery: { ...initialState.discovery, status: "ready" },
      bots: [pip],
      tasksByBot: { pip: [task] },
    },
    seen,
    20,
  ).rows[0]!.state;

describe("the mark of a chat and its bot", () => {
  it("#9387: a chat stopped on another device loses its stopped mark once this phone opens it", async () => {
    const { address } = await engine([
      [{ type: "ask", id: "w", kind: "approval", prompt: "Water it?" }],
    ]);
    const me = await peer(address);
    const other = await peer(address);
    const botId = await bot(me);
    const { key } = await other.apply({ type: "createTask", botId, text: "Water", label: null });
    const task = () => me.client.state.tasksByBot[botId]?.find((each) => each.key === key);
    await until(me.client, () => task()?.status === "waiting");
    await other.apply({ type: "openSession", key });
    const run = () => other.client.state.transcripts[key]?.runs.at(-1);
    await until(other.client, () => run()?.state === "waiting");
    await other.apply({ type: "stopRun", key, runId: run()!.id });
    await until(me.client, () => task()?.status === "stopped");

    const settings = new Map<string, string>();
    const store = {
      get: (name: string) => settings.get(name) ?? null,
      set: (name: string, value: string) => void settings.set(name, value),
    };
    const send = (command: Parameters<typeof me.apply>[0]) => me.apply(command);
    let seen = {};
    // What `App.tsx` and the chat it has open do.
    function Phone({ state }: { state: ClawtrateState }) {
      const reads = usePhoneReads(state, store);
      useGatewayRead(state.connection, task()!, true, send, reads.onRead);
      seen = reads.seen;
      return null;
    }
    const marks = () => {
      const { state } = me.client;
      const rows = taskRows([task()!], seen, 0, true, unreadSeenOnPhone(state, seen), true);
      return [rows[0]!.state, homeModel(state, seen, 0).rows[0]!.state];
    };
    expect(marks()).toEqual(["stopped", "stopped"]);
    await mount(createElement(Phone, { state: me.client.state }));
    expect(marks()).toEqual([null, null]);
  });

  it("#9387: a run cut off because its computer disconnected says so, not that it failed, until the chat is opened", () => {
    const cut = hike({ status: "failed", cutOff: true });
    expect(row(cut).spoken).toContain("Hike, disconnected");
    expect(botState(cut)).toBe("disconnected");
    expect(row(cut, { hike: 10 }).state).toBeNull();
    expect(botState(cut, { hike: 10 })).toBeNull();
  });

  it("#9387: a run that failed after an older question is marked failed, and its bot still waits", () => {
    const failed = hike({
      status: "waiting",
      waitingFor: "question",
      lastRun: { id: "two", status: "failed" } as NonNullable<Task["lastRun"]>,
    });
    expect(row(failed).state).toBe("failed");
    expect(botState(failed)).toBe("waiting");
  });

  it("#9387: a reply waiting to be posted marks a finished chat and its bot, while this phone is connected", () => {
    const posts = hike({
      status: "done",
      serviceWaits: [{ seq: 1, service: "slack", stands: "post", place: null, at: 5 }],
    });
    expect(row(posts).state).toBe("waiting");
    expect(botState(posts)).toBe("waiting");
    expect(row(posts, {}, false).state).toBeNull();
    expect(botState(posts, {}, "reconnecting")).toBeNull();
  });
});
