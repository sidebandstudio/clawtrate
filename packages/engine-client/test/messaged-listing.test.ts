// A Messaged card from an engine that names only the started task (no `messagedBotId`) follows the
// task list: it appears once the recipient's task is listed, and comes back after a restore
// (F-119, F-124). A socket made here.
import { describe, expect, it } from "vitest";
import { createEngineClient, type EngineSocket } from "../src/index.ts";

const task = (id: string, botId: string) => ({
  id,
  botId,
  title: "Garden",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "person",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: 1,
  updatedAt: 2,
  lastSequence: 3,
  lastMessageAt: 5,
  preview: "Hi",
});
const bot = (id: string, name: string) => ({
  id,
  name,
  label: null,
  createdAt: 1,
  checkIns: 0,
  nextCheckInAt: null,
  picture: null,
  agent: "codex",
  model: null,
  effort: null,
  fast: false,
  permissions: "full",
  subscription: "codex",
  status: "ready",
  failure: null,
  nameBy: null,
  previousName: null,
  renameId: null,
  commandsRev: 0,
  pictureRev: 0,
});
let sequence = 4;
const shell = (listed: boolean) => ({
  t: "shell",
  sequence: sequence++,
  tasks: [task("t1", "ada"), ...(listed ? [task("p2", "pip")] : [])],
  bots: [bot("ada", "Ada"), bot("pip", "Pip")],
  subscriptions: [],
});
const snapshot = {
  t: "task.snapshot",
  taskId: "t1",
  sequence: 3,
  task: task("t1", "ada"),
  messages: [],
  turns: [
    {
      id: "u1",
      taskId: "t1",
      messageId: "m1",
      status: "finished",
      canSteer: false,
      stopRequested: false,
      createdAt: 1,
      startedAt: 1,
      endedAt: 2,
      failureKind: null,
      failureMessage: null,
      resetsAt: null,
      stopReason: null,
      handed: true,
    },
  ],
  items: [
    {
      id: "i1",
      turnId: "u1",
      taskId: "t1",
      kind: "tool_call",
      status: "completed",
      title: "message_bot",
      detail: null,
      ordinal: 1,
      startedTaskId: "p2",
    },
  ],
  requests: [],
  earlier: false,
};

describe("a Messaged card from an engine that names only the started task", () => {
  it("F-119 F-124: appears when its task is listed and comes back after a restore", async () => {
    let socket: EngineSocket & { onopen?: () => void; onmessage?: (e: { data: string }) => void };
    const client = createEngineClient({
      credential: "example",
      reconnect: false,
      clock: { now: () => 100, after: () => () => {} },
      open: () => (socket = { readyState: 1, send() {}, close() {} } as unknown as typeof socket),
    });
    const give = (frame: object) => socket.onmessage!({ data: JSON.stringify(frame) });
    await client.connect({ url: "ws://engine.invalid/ws", token: "example" });
    socket!.onopen!();
    give({
      t: "welcome",
      engineId: "engine-1",
      startId: "start-1",
      version: "example",
      protocol: 1,
      scopes: ["owner", "operate", "manage"],
    });
    const messaged = () => client.state.transcripts.t1?.runs[0]?.steps[0]?.messaged;

    give(shell(false));
    client.follow("t1");
    give(snapshot);
    expect(messaged()).toBeUndefined();
    give(shell(true));
    expect(messaged()).toEqual({ botId: "pip", taskId: "p2" });
    give(shell(false));
    expect(messaged()).toBeUndefined();
    give(shell(true));
    expect(messaged()).toEqual({ botId: "pip", taskId: "p2" });
  });
});
