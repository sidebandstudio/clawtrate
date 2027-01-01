// What waits for the person from Slack or Discord, on iPhone (#4898): a stand-in engine and
// a stand-in Slack in this process. Every name is invented.
import { randomUUID } from "node:crypto";
import {
  AttachmentStore,
  emptyActivity,
  initialState,
  type Bot,
  type ClawtrateState,
  type Task,
  type TaskServiceWait,
  type Transcript,
} from "@clawtrate/core";
import { expect, it, onTestFinished } from "vitest";
import { WebSocket } from "ws";
import type { EngineSocket } from "../../../packages/engine-client/src/index.ts";
import {
  CHANNEL,
  chatEngine,
  chatService,
  soon,
} from "../../../packages/engine/test/chat-service-stand-in.ts";
import { SECRET } from "../../../packages/engine/test/socket.ts";
import { engineClient } from "../src/engine.ts";
import { homeWork, needsList } from "../src/lists.ts";
import { noticeAnswerOf } from "../src/host/push.ts";
import { startedTask, tappedRoute } from "../src/navigation.ts";
import { CONVERSATION_WORDS } from "../src/presentation/conversation-words.ts";
import { chatRows } from "../src/transcript.ts";

const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;

const otto: Bot = {
  id: "otto",
  name: "Otto",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};
const wait = (seq: number, stands: TaskServiceWait["stands"]): TaskServiceWait => ({
  seq,
  stands,
  service: "slack",
  place: "#rota",
  at: seq * 10,
});
/** A task whose own run is over, with what waits from Slack. */
const rota = (serviceWaits: TaskServiceWait[]): Task => ({
  ...startedTask(otto.id, "rota"),
  sessionId: "s1",
  title: "Rota",
  preview: "The light is on.",
  updatedAt: 5,
  status: "done",
  serviceWaits,
});
const stateWith = (task: Task): ClawtrateState => ({
  ...initialState,
  connection: {
    ...initialState.connection,
    engine: true,
    status: "connected",
    gatewayId: "garden",
    canOperate: true,
  },
  discovery: { ...initialState.discovery, status: "ready" },
  bots: [otto],
  tasksByBot: { [otto.id]: [task] },
});
const transcript: Transcript = {
  ...emptyActivity,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  sessionKey: "rota",
  status: "ready",
  items: [],
  error: null,
  hasMore: false,
  live: null,
  loadedAt: 1,
};
const LINK = { connected: true, closed: false };
const sentences = (task: Task) =>
  chatRows(task, transcript, otto.name, 100, LINK).filter(
    (row) => "text" in row && row.text === CONVERSATION_WORDS.serviceWaits,
  );

it("#4898: the phone asks its engine to tell it what waits from Slack and Discord", async () => {
  const service = await chatService();
  service.placeName = "#rota";
  const engine = await chatEngine(service);
  service.deliver(await engine.link(CHANNEL.placeId), { threadId: "100.1" });
  await soon(() => expect(engine.links()?.waiting).toMatchObject([{ stands: "post" }]));
  const url = `ws://127.0.0.1:${engine.engine.port}/ws`;
  const phone = engineClient(
    open,
    url,
    { credential: SECRET },
    new AttachmentStore({ newId: randomUUID }),
  );
  onTestFinished(() => phone.engine.stop());
  await phone.client.connect({ url });
  await soon(() =>
    expect(
      Object.values(phone.engine.state.tasksByBot)
        .flat()
        .flatMap((task) => task.serviceWaits ?? []),
    ).toEqual([
      {
        seq: expect.any(Number),
        stands: "post",
        service: "slack",
        place: "#rota",
        workspace: "Harbour",
        channel: { linkedAt: expect.any(Number) },
        at: expect.any(Number),
      },
    ]),
  );
});

it("#4898: Home lists a reply that waits in Slack with no Allow, and its tap only opens the chat", () => {
  const state = stateWith(rota([wait(1, "post")]));
  const work = homeWork(state, {}, new Map());
  expect(work.needs).toEqual([
    {
      bot: otto,
      key: "rota",
      task: expect.objectContaining({ key: "rota" }),
      title: "Rota",
      preview: "Post this in #rota on Slack?",
      badge: "Approval",
      unread: false,
      at: 10,
      card: "service-1",
    },
  ]);
  expect(work.needs[0]).not.toHaveProperty("question");
  expect(work.recent).toEqual([]);
  expect(needsList(state, work.needs, [], false).shown).toEqual(work.needs);
});

it("#4898: without a card from the engine the chat says to answer on the computer", () => {
  expect(sentences(rota([wait(1, "post")]))).toEqual([
    {
      kind: "event",
      id: "service-waits",
      text: "This waits for your answer. Open Clawtrate on your computer.",
    },
  ]);
  expect(sentences(rota([]))).toEqual([]);
});

it("#4898: a reply already going out waits for nobody: no row on Home and no line in the chat", () => {
  const both = rota([wait(1, "posting"), wait(2, "start")]);
  expect(homeWork(stateWith(both), {}, new Map()).needs.map((row) => row.card)).toEqual([
    "service-2",
  ]);
  expect(sentences(both)).toHaveLength(1);
  const going = rota([wait(1, "posting")]);
  expect(homeWork(stateWith(going), {}, new Map()).needs).toEqual([]);
  expect(sentences(going)).toEqual([]);
});

it("#8259: a notification opens the oldest waiting service card and carries no approval", () => {
  const state = stateWith(rota([wait(1, "posting"), wait(2, "start"), wait(3, "post")]));
  const { gatewayId, target, connectedAt } = state.connection;
  state.discovery.tasksRead = { gatewayId, target, connectedAt };
  const tap = { engineId: "garden", botId: otto.id, taskId: "rota" };
  expect(tappedRoute(tap, state)).toMatchObject({ key: "rota", service: "service-2" });
  expect(noticeAnswerOf("allow", tap)).toBeNull();
});
