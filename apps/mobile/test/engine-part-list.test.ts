// What the iPhone shows while only the newest chats of a long list have come, against a real engine
// in this process: they can be opened and written in, and nothing is said about the others that
// isn't so.

import { gatewayStamp, type ClawtrateState } from "@clawtrate/core";
import { expect, it } from "vitest";
import { taskIdOf, testRecord } from "../../../packages/engine/test/helpers.ts";
import { SECRET, serve } from "../../../packages/engine/test/socket.ts";
import { peer, until } from "../../../packages/engine-client/test/engine.ts";
import type { MessagesState } from "../../../packages/ui/src/search/rules.ts";
import { listsRead } from "../../../packages/ui/src/whole-lists.ts";
import { botRow, homeThreadList, homeWork } from "../src/lists.ts";
import {
  current,
  HOME,
  leftPageGone,
  routeTask,
  settled,
  tappedRoute,
  type Route,
} from "../src/navigation.ts";
import { chatMenuRows } from "../src/presentation/chat-menu.ts";
import { sendWait } from "../src/presentation/composer.ts";
import { conversationRows, type ListRow } from "../src/presentation/conversation-list.ts";
import { placeLine, searchView, unreadTasks } from "../src/presentation/search.ts";
import { LIST_WORDS, TASK_WORDS } from "../src/presentation/summary.ts";

const COUNT = 300;

/** An engine with a long list, and a phone that has its first part until `rest` is called. */
async function partly() {
  const record = testRecord();
  let commands = 0;
  const run = (kind: string, payload: Record<string, unknown>, at = 1000) =>
    record.commit({ id: `cmd-${++commands}`, kind, payload, at });
  const made = Array.from({ length: COUNT }, (_, n) =>
    taskIdOf(run("task.create", { botId: "bot-1", title: `Chat ${n}` }, 1000 + n)),
  );
  /** An older one that works. */
  const works = made[1]!;
  const [sent] = run("message.send", { taskId: works, text: "Go" }, 900).events;
  run("turn.begin", { turnId: sent!.payload.startsTurn, canSteer: false }, 900);
  const [said] = run("message.send", { taskId: made[2], text: "Kumquat needs water" }, 900).events;
  run("turn.begin", { turnId: said!.payload.startsTurn, canSteer: false }, 900);
  run("turn.end", { turnId: said!.payload.startsTurn, status: "finished" }, 900);
  let held = true;
  const { client, sockets, apply } = await peer(`ws://127.0.0.1:${(await serve(record)).port}/ws`, {
    credential: SECRET,
    showsPartList: true,
    withhold: (frame) => held && frame.t === "more",
  });
  await until(client, (state) => state.discovery.partial);
  const away = async () => {
    client.pause();
    await sockets.at(-1)!.closed;
  };
  const rest = async () => {
    held = false;
    await away();
    client.retry();
    await until(client, (state) => state.discovery.status === "ready");
  };
  const engineId = client.state.connection.gatewayId!;
  const stop = () => run("turn.end", { turnId: sent!.payload.startsTurn, status: "stopped" }, 900);
  return { client, apply, run, made, works, away, stop, rest, engineId };
}
const task = (key: string): Route => ({ name: "task", botId: "bot-1", key });
/** The engine found no message. */
const NONE: MessagesState = {
  ...{ status: "done", listed: new Set(), each: null },
  reply: { hits: [], titles: {}, truncated: false, indexing: false, archivedExcluded: 0 },
};
const search = (state: ClawtrateState, query: string) =>
  searchView({
    ...{ query, scope: "all" as const, local: null, seen: {}, state, kept: null },
    ...{
      messages: NONE,
      on: state.connection,
      shown: new Set(),
      opening: null,
    },
    ...{ now: 2000, redact: String, redactExcerpt: String },
  });

it("#8767: a chat of the first part opens and takes a message before the rest came", async () => {
  const { client, made, works } = await partly();
  const { state } = client;
  const newest = made.at(-1)!;
  expect(state.tasksByBot["bot-1"]!.length).toBeLessThan(COUNT);
  expect(sendWait(gatewayStamp(state.connection), state)).toBeNull();
  await client.command("message.send", { taskId: newest, text: "Hello" });
  await until(client, (now) => now.tasksByBot["bot-1"]?.[0]?.preview === "Hello");
  expect(client.state.discovery.partial).toBe(true);
  // One that works shows it, however old.
  expect(homeWork(state, {}, new Map()).all.find((row) => row.key === works)?.badge).toBe(
    "Working",
  );
  // Not on a connection that hasn't listed any yet.
  const back = { ...state, connection: { ...state.connection, connectedAt: 1 } };
  expect(homeWork(back, {}, new Map()).all.some((row) => row.badge)).toBe(false);
});

it("#8767: a chat still to come is not said to be gone, and a tap on its notification waits for it", async () => {
  const { client, made, rest, engineId } = await partly();
  const { state } = client;
  const [old, newest] = [made[5]!, made.at(-1)!];
  expect(tappedRoute({ engineId, botId: "bot-1", taskId: newest }, state)).toMatchObject({
    key: newest,
  });
  expect(tappedRoute({ engineId, botId: "bot-1", taskId: old }, state)).toBeNull();
  expect(tappedRoute({ engineId, botId: "bot-1", taskId: "deleted" }, state)).toBeNull();
  expect(current(task(old), state)).toEqual(task(old));
  expect(settled(task(old), state)).toEqual(task(old));
  const page = { name: "read" as const, task: { ...state.tasksByBot["bot-1"]![0]!, key: old } };
  expect(leftPageGone(page, state, null)).toBe(false);
  // What the phone keeps of chats that aren't listed is only looked at once all are.
  expect(listsRead(state)).toBe(false);
  expect(homeThreadList(state, null)).toMatchObject({ read: false, tasks: [] });
  await rest();
  expect(tappedRoute({ engineId, botId: "bot-1", taskId: old }, client.state)).toMatchObject({
    key: old,
  });
  expect(tappedRoute({ engineId, botId: "bot-1", taskId: "deleted" }, client.state)).toEqual(HOME);
  expect(listsRead(client.state)).toBe(true);
});

it("#8767: an open older chat stays open when it was stopped elsewhere during a break in the middle", async () => {
  const { client, works, away, stop } = await partly();
  client.follow(works, true);
  await until(client, (state) => state.transcripts[works]?.status === "ready");
  await away();
  stop();
  const seen: ClawtrateState[] = [];
  client.store.subscribe((state) => seen.push(state));
  client.retry();
  await until(client, (state) => !routeTask(state, task(works))?.running);
  expect(client.state.discovery.partial).toBe(true);
  expect(seen.filter((state) => !routeTask(state, task(works)))).toEqual([]);
});

it("#8767: no count of a bot's tasks is given before all came", async () => {
  const { client, rest } = await partly();
  const said = (state: ClawtrateState) => botRow(state, state.bots[0]!, {}, 2000, {}).spoken;
  const more = (state: ClawtrateState) =>
    conversationRows(state, state.bots, {}, 2000, null).find((row: ListRow) => "count" in row);
  expect(said(client.state)).not.toMatch(/\d+ tasks/);
  expect(more(client.state)).toMatchObject({ loading: true });
  expect(chatMenuRows(40, false, String, true)).toMatchObject([{ title: "Other tasks" }]);
  await rest();
  expect(said(client.state)).toContain(`${COUNT} tasks`);
  expect(more(client.state)).toMatchObject({ loading: false, count: COUNT });
  expect(chatMenuRows(40, false, String)).toMatchObject([{ title: "Other tasks (40)" }]);
});

it("#8767: Search says that it still looks, never that there is nothing, and finds messages in chats still to come", async () => {
  const { client, apply, made, rest } = await partly();
  const { state } = client;
  expect(search(state, "nowhere")).toMatchObject({ pending: true, found: 0 });
  const group = search(state, "Chat 2").groups.find(({ id }) => id === "tasks");
  expect(group!.heading).toMatch(/\d\+$/);
  expect(JSON.stringify(group!.actions)).toContain("See more tasks");
  expect(unreadTasks(state, null, {}, null)).toBeNull();
  const found = await apply({ type: "searchMessages", query: "kumquat", botId: null });
  expect(found).toMatchObject({ hits: [{ sessionKey: made[2] }], archivedExcluded: 0 });
  const hit = { botId: "bot-1", key: made[2]!, sessionId: made[2]!, wasListed: false };
  expect(placeLine(state, String, hit)).toBe(TASK_WORDS.stillLoading);
  await rest();
  expect(placeLine(client.state, String, hit)).toBeNull();
  // The routines are read apart.
  await until(client, (state) => !search(state, "nowhere").pending);
  expect(search(client.state, "nowhere").status.join()).toContain("No results");
});

it("#8767: Search finds a message in a chat that comes while the engine still looks", async () => {
  const { client, apply, made, rest } = await partly();
  const read = client.read.bind(client);
  client.read = async (kind, payload) => {
    const answer = await read(kind, payload);
    if (kind === "messages.search") await rest();
    return answer;
  };
  const found = await apply({ type: "searchMessages", query: "kumquat", botId: null });
  expect(client.state.discovery.partial).toBe(false);
  expect(found).toMatchObject({ hits: [{ sessionKey: made[2] }], archivedExcluded: 0 });
});

it("#8767: away in the middle, Search is done and says that only the most recent tasks were looked at", async () => {
  const { client, away } = await partly();
  await away();
  await until(client, (state) => state.connection.status !== "connected");
  const none = search(client.state, "nowhere");
  expect(none).toMatchObject({ pending: false, found: 0 });
  expect(none.said).not.toContain("No results");
  expect(none.status).toContain(LIST_WORDS.partial);
  expect(none.said).toContain(LIST_WORDS.partial);
  const some = search(client.state, "Chat 2");
  expect(some).toMatchObject({ pending: false });
  expect(some.status).toContain(LIST_WORDS.partial);
});
