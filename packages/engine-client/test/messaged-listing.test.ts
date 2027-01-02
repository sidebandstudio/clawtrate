// A Messaged card from an engine that names only the started task (no `messagedBotId`) follows the
// task list: it appears once the recipient's task is listed, and comes back after a restore
// (F-119, F-124). A socket made here.
import { canGoQuiet } from "@clawtrate/core";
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
const shell = (listed: boolean, status = "idle") => ({
  t: "shell",
  sequence: sequence++,
  tasks: [task("t1", "ada"), ...(listed ? [{ ...task("p2", "pip"), status }] : [])],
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

/** A client an engine welcomed, on a socket made here. */
async function welcomed() {
  const credential = "example";
  let socket: EngineSocket & { onopen?: () => void; onmessage?: (e: { data: string }) => void };
  const client = createEngineClient({
    credential,
    reconnect: false,
    clock: { now: () => 100, after: () => () => {} },
    open: () => (socket = { readyState: 1, send() {}, close() {} } as unknown as typeof socket),
  });
  const give = (frame: object) => socket.onmessage!({ data: JSON.stringify(frame) });
  await client.connect({ url: "ws://engine.invalid/ws", token: credential });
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
  return { client, give, messaged };
}

describe("a run that waits for another bot's answer", () => {
  it("#7314: can be called quiet while that bot's run is only queued, as for a computer that is away", async () => {
    const { client, give, messaged } = await welcomed();
    const quiet = () => {
      const transcript = client.state.transcripts.t1!;
      return canGoQuiet(transcript.runs[0]!, transcript);
    };
    give(shell(true, "queued"));
    client.follow("t1");
    give({
      ...snapshot,
      turns: [{ ...snapshot.turns[0], status: "running", endedAt: null }],
      items: [{ ...snapshot.items[0], status: "running", messagedBotId: "pip" }],
    });
    expect(messaged()).toMatchObject({ going: true, queued: true });
    expect(quiet()).toBe(true);
    for (const status of ["running", "waiting"]) {
      give(shell(true, status));
      expect(messaged()).toMatchObject({ going: true });
      expect(messaged()).not.toHaveProperty("queued");
      expect(quiet(), status).toBe(false);
    }
    // Queued again, as when its computer went before the run began there.
    give(shell(true, "queued"));
    expect(quiet()).toBe(true);
  });
});

describe("a Messaged card from an engine that names only the started task", () => {
  it("F-119 F-124: appears when its task is listed and comes back after a restore", async () => {
    const { client, give, messaged } = await welcomed();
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
