import { initialState, type Bot, type ClawtrateState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { botRow, tasksForBotList } from "../src/lists.ts";
import { task as listedTask } from "./fixtures/run-model.ts";
import {
  back,
  backFrom,
  backFromTaskList,
  conversationRoute,
  current,
  dropped,
  HOME,
  mainRoute,
  opened,
  panesFor,
  routeTask,
  settled,
} from "../src/navigation.ts";
import { emptyBody, opensAtLatest } from "../src/presentation/conversation-words.ts";
import { placeLine } from "../src/presentation/search.ts";

const bot: Bot = {
  id: "otto",
  name: "Otto",
  theme: null,
  emoji: null,
  avatarUrl: null,
  model: null,
  isDefault: false,
};
const key = "agent:otto:main";
const task = listedTask({ key: "agent:otto:one", botId: bot.id, title: "One" });
const listed = listedTask({ key: "agent:otto:incoming", botId: bot.id, isMain: true });
const state = (tasks = [task]): ClawtrateState => {
  const base = initialState;
  return {
    ...base,
    bots: [bot],
    connection: { ...base.connection, status: "connected" },
    discovery: { ...base.discovery, status: "ready" },
    tasksByBot: { [bot.id]: tasks },
  };
};

describe("F-427: a bot's main conversation on iPhone", () => {
  it("opens the gateway's marked row, or the canonical key before there is a listed session", () => {
    const known = state([task, listed]);
    expect(routeTask(known, mainRoute(known, bot.id))).toBe(listed);
    const empty = state();
    const route = mainRoute(empty, bot.id);
    expect(route).toEqual({ name: "task", botId: bot.id, key, main: true });
    expect(current(route, empty)).toBe(route);
    expect(routeTask(empty, route)).toMatchObject({ key, isMain: true, sessionId: null });
    expect(routeTask(empty, { name: "task", botId: bot.id, key })).toBeUndefined();
  });

  it("goes Back from a task to its list, from the list to the bot, and from the bot to Home", () => {
    const gateway = state();
    const list = back(conversationRoute(gateway, task));
    expect(list).toEqual({ name: "bot", botId: bot.id });
    const main = backFromTaskList(gateway, list, bot.id, false);
    expect(main).toEqual(mainRoute(gateway, bot.id));
    expect(back(main)).toBe(HOME);
    expect(backFromTaskList(gateway, main, bot.id, false)).toBe(HOME);
  });

  it("puts the list beside the main conversation on Duo, even when Search opened the bot", () => {
    const main = mainRoute(state(), bot.id, "search");
    expect(panesFor(main, false, true)).toEqual({ list: null, chat: "task" });
    expect(panesFor(main, true, true)).toEqual({ list: "bot", chat: "task" });
    expect(panesFor(back(main), true, true)).toEqual({ list: "search", chat: "none" });
  });

  it("only shows a main row beside the chat, with the bot's current name and its state", () => {
    const renamed = { ...bot, name: "New name" };
    const running = {
      ...listed,
      status: "running" as const,
      unread: true,
      pinned: true,
      updatedAt: 1,
    };
    expect(tasksForBotList(renamed, [task, running], false)).toEqual([task]);
    expect(tasksForBotList(renamed, [task, running], true)).toEqual([
      { ...running, title: renamed.name, pinned: false },
      task,
    ]);
    expect(tasksForBotList(renamed, [task], true)[0]).toMatchObject({ key, title: renamed.name });
    // F-720: its main conversation counts as one of its tasks, so a bot that has only it never reads "0 tasks".
    expect(botRow(state([running]), renamed, {}, 0, {}).spoken).toBe(
      "New name, working, 1 task, unread, now",
    );
    expect(botRow(state([task, running]), renamed, {}, 0, {})).toMatchObject({
      // Nothing said in the main conversation yet: the other task gives the line, never the name.
      preview: task.title,
      spoken: "New name, working, 2 tasks, unread, now",
      state: "working",
      unread: true,
    });
  });

  it("keeps a canonical main chat opened from a card over its source, even without a listed row", () => {
    const gateway = state();
    const source = conversationRoute(gateway, task);
    const destination = conversationRoute(gateway, { botId: bot.id, key });
    const { route, under } = opened(source, null, destination);
    expect(route).toMatchObject({ key, main: true, from: "message" });
    expect(dropped(route, under, gateway)).toBeNull();
    expect(backFrom(route, under)).toBe(source);
    expect(dropped(route, under, { ...gateway, bots: [] })).toBe(source);
    expect(settled(mainRoute(gateway, bot.id), { ...gateway, bots: [] })).toBe(HOME);
  });

  it("opens an unlisted main conversation from a message result and guards against a replacement", () => {
    const hit = { botId: bot.id, key, sessionId: "before", wasListed: false };
    expect(placeLine(state(), () => bot.name, hit)).toBeNull();
    const replaced = listedTask({
      key,
      sessionId: "after",
      botId: bot.id,
      title: "Main",
      isMain: true,
    });
    expect(placeLine(state([replaced]), () => bot.name, hit)).toContain("replaced");
    expect(placeLine(state(), () => bot.name, { ...hit, key: "agent:otto:missing" })).toContain(
      "isn't in this device's task list",
    );
  });

  it("uses the desktop's empty copy and starts at the latest message unless it has a destination", () => {
    expect(emptyBody(bot.name, true)).toBe("Ask Otto anything, or to put work in a task.");
    expect(emptyBody(bot.name)).toBe(
      "Messages between you and Otto in this task will appear here.",
    );
    expect(opensAtLatest(null, null)).toBe(true);
    expect(opensAtLatest({ messageId: "message" }, null)).toBe(false);
    expect(opensAtLatest(null, { runId: "run" })).toBe(false);
  });
});
