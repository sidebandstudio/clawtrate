import {
  callFromBlock,
  emptyActivity,
  enforceState,
  newRun,
  foldLineOf,
  initialState,
  lineOf,
  MAX_TEXT_BLOCK_CHARS,
  type Bot,
  type ClawtrateState,
  type Task,
  type Transcript,
  type TranscriptBlock,
  type TranscriptItem,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { addressAttemptInProgress, addressSubmission } from "../src/address.ts";
import { homeModel, keptAfterOpening, taskRows, tasksForBotList } from "../src/lists.ts";
import {
  conversationRows,
  createConversationRows,
  type ConversationRow,
} from "../src/presentation/conversation-list.ts";
import {
  back,
  backFromTaskList,
  connectView,
  conversationRoute,
  current,
  HOME,
  inShell,
  keptMismatch,
  mainRoute,
  type Route,
} from "../src/navigation.ts";
import { pairingLede, setupSteps } from "../src/presentation/connect-words.ts";
import { stripFor, stripText } from "../src/presentation/strip.ts";
import { gatewayActions, gatewayState, pairingNote } from "../src/presentation/gateway-state.ts";
import { chatRows, runningWords } from "../src/transcript.ts";

const LIVE = { connected: true, closed: false };
const KEY = "agent:otto:disk";

const NOW = new Date(2026, 10, 18, 9, 30).getTime();

describe("submitting the iPhone gateway address", () => {
  const saved = "wss://gateway.example/route?tenant=demo";
  const shown = "wss://gateway.example/route";

  it("keeps the saved endpoint and credential when the form is unchanged", () => {
    expect(addressSubmission(saved, null, "")).toEqual({ type: "retry" });
    expect(addressSubmission(saved, null, "replacement")).toEqual({
      type: "connect",
      url: saved,
      token: "replacement",
    });
  });

  it("uses the current form values after an edit", () => {
    expect(addressSubmission(saved, shown, "replacement")).toEqual({
      type: "connect",
      url: shown,
      token: "replacement",
    });
    expect(addressSubmission(saved, shown, "")).toEqual({
      type: "connect",
      url: shown,
      token: null,
    });
    expect(addressSubmission(saved, " wss://other.example ", "replacement")).toEqual({
      type: "connect",
      url: "wss://other.example",
      token: "replacement",
    });
    expect(addressSubmission(saved, " ", "replacement")).toBeNull();
  });

  it("blocks submissions during an attempt and allows them while waiting to retry", () => {
    const connection = { ...initialState.connection, status: "connecting" as const };
    expect(addressAttemptInProgress(connection)).toBe(true);
    expect(addressAttemptInProgress({ ...connection, retryAt: NOW })).toBe(false);
    expect(addressAttemptInProgress({ ...connection, status: "error" })).toBe(false);
  });
});

describe("iPhone gateway settings", () => {
  it("F-526: reconnect lines use the name and pairing keeps the safe address beside it", () => {
    const connection = {
      ...initialState.connection,
      gatewayName: "Print studio",
      gatewayUrl: "wss://studio.example.test/work/?ticket=hidden",
      status: "reconnecting" as const,
    };
    const gateway = "Print studio (wss://studio.example.test/work)";
    expect(setupSteps(connection, false, 0)[0]?.label).toBe(`Connecting to ${gateway}`);
    expect(pairingLede(connection.gatewayUrl, true, connection.gatewayName)).toContain(
      `${gateway} requires approval`,
    );
    const retry = stripFor({ ...initialState, connection }, "dropped", null)!;
    expect(stripText(retry, 4)).toBe("Reconnecting to Print studio in 4s");
    expect(
      stripFor({ ...initialState, connection: { ...connection, status: "error" } }, "dropped", null)
        ?.text,
    ).toBe("Can't reach Print studio");
  });

  it("F-003: once the attempt has stopped, no step is under way and the one that was goes back to its name", () => {
    const connection = {
      ...initialState.connection,
      gatewayUrl: "wss://gateway.example.test",
      status: "error" as const,
    };
    expect(setupSteps(connection, false, 0, true)).toEqual([
      { state: "pending", label: "Connect to gateway.example.test" },
      { state: "pending", label: "Pair this device" },
      { state: "pending", label: "Load bots" },
    ]);
    expect(setupSteps({ ...connection, status: "connected" }, true, 0, true)).toEqual([
      { state: "done", label: "Connected to gateway.example.test" },
      { state: "done", label: "This device is paired" },
      { state: "pending", label: "Load bots" },
    ]);
    // A connection that hasn't stopped still says what is under way.
    expect(setupSteps({ ...connection, status: "connecting" }, false, 0)[0]).toEqual({
      state: "current",
      label: "Connecting to gateway.example.test",
    });
    expect(setupSteps({ ...connection, status: "connected" }, true, 0)[2]).toEqual({
      state: "current",
      label: "Loading bots",
    });
  });

  it("F-003: an attempt nobody answered stays under way while it dials again, and says when", () => {
    const connection = {
      ...initialState.connection,
      gatewayUrl: "wss://gateway.example.test",
      status: "connecting" as const,
      error: {
        code: "UNREACHABLE",
        message: "Nothing answered at gateway.example.test.",
        hint: null,
      },
      retryAt: 14_000,
    };
    expect(setupSteps(connection, false, 10_000)[0]).toEqual({
      state: "current",
      label: "Connecting to gateway.example.test, trying again in 4s",
    });
    expect(setupSteps({ ...connection, retryAt: null }, false, 10_000)[0]).toEqual({
      state: "current",
      label: "Connecting to gateway.example.test, trying again now",
    });
  });

  it("shows a saved pairing only when the connection has confirmed one", () => {
    const closed = {
      ...initialState.connection,
      gatewayUrl: "wss://gateway.example",
      status: "disconnected" as const,
    };
    expect(pairingNote({ ...closed, paired: false })).toBeNull();
    expect(pairingNote({ ...closed, paired: true })).toContain("keeps this device's pairing");
  });

  it("offers reconnect while offline between attempts", () => {
    const trying = { ...initialState.connection, status: "reconnecting" as const, retryAt: NOW };
    expect(gatewayState(trying)).toBe("offline");
    expect(gatewayActions(trying).reconnect).toBe(true);
    expect(gatewayActions({ ...trying, retryAt: null }).reconnect).toBe(false);
  });
});

function bot(id: string, extra: Partial<Bot> = {}): Bot {
  return {
    id,
    name: id[0]!.toUpperCase() + id.slice(1),
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
    ...extra,
  };
}

function task(key: string, updatedAt: number | null, extra: Partial<Task> = {}): Task {
  const botId = key.split(":")[1]!;
  return {
    key,
    botId,
    sessionId: null,
    title: key.split(":")[2]!,
    preview: null,
    updatedAt,
    status: "idle",
    unread: false,
    ...extra,
  };
}

function state(extra: Partial<ClawtrateState> = {}): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayUrl: "ws://127.0.0.1:19201",
    },
    discovery: { status: "ready", error: null, detail: null, partial: false, tasksRead: null },
    ...extra,
  };
}

it("F-667: each bot's main row opens it directly and its other tasks are nested under it", () => {
  const pipTask = task("agent:pip:trip", NOW - 60_000, { preview: "The train leaves at nine." });
  const ottoMain = task("agent:otto:main", NOW - 3_600_000, {
    isMain: true,
    preview: "Ready in the main chat.",
  });
  const ottoTask = task(KEY, NOW, { preview: "Cleared the cache." });
  const s = state({
    bots: [bot("otto"), bot("pip")],
    tasksByBot: { otto: [ottoMain, ottoTask], pip: [pipTask] },
  });
  const rowsFor = createConversationRows();
  // No bot has more tasks than are shown, so every row is a conversation's.
  const rows = rowsFor(s, s.bots, {}, NOW, pipTask.key) as ConversationRow[];
  expect(rows.map(({ key, nested, selected }) => ({ key, nested, selected }))).toEqual([
    { key: ottoMain.key, nested: false, selected: false },
    { key: ottoTask.key, nested: true, selected: false },
    { key: "agent:pip:main", nested: false, selected: false },
    { key: pipTask.key, nested: true, selected: true },
  ]);
  expect(rows[0]).toMatchObject({ preview: "Ready in the main chat." });
  expect(rows[0]!.time).not.toBe(rows[1]!.time);
  expect(rows[2]).toMatchObject({ preview: null, time: "" });
  expect(rows[3]).toMatchObject({
    title: "trip",
    preview: "The train leaves at nine.",
    time: expect.any(String),
  });
  expect(rows[3]!.time).not.toBe("");
  expect(rowsFor({ ...s }, s.bots, {}, NOW, pipTask.key)).toBe(rows);
  const next = rowsFor(s, s.bots, {}, NOW, ottoTask.key);
  expect(next[0]).toBe(rows[0]);
  expect(next[2]).toBe(rows[2]);
  expect(next[1]).not.toBe(rows[1]);
  expect(next[3]).not.toBe(rows[3]);
});

it("F-667: a bot shows three of its tasks, then Show all with their count, and keeps the open one in view", () => {
  const ottoTasks = [0, 1, 2, 3, 4].map((n) => task(`agent:otto:t${n}`, NOW - n * 60_000));
  const s = state({
    bots: [bot("otto"), bot("pip")],
    tasksByBot: { otto: ottoTasks, pip: [task("agent:pip:trip", NOW)] },
  });
  const keys = (selected: string | null, showAll?: Set<string>) =>
    conversationRows(s, s.bots, {}, NOW, selected, showAll).map((row) =>
      "count" in row ? `${row.key} ${row.count} ${row.all ? "all" : "some"}` : row.key,
    );
  expect(keys(null)).toEqual([
    "agent:otto:main",
    "agent:otto:t0",
    "agent:otto:t1",
    "agent:otto:t2",
    "more:otto 5 some",
    "agent:pip:main",
    "agent:pip:trip",
  ]);
  // The open task stays in view in the third place, as on the desktop.
  expect(keys("agent:otto:t4").slice(0, 5)).toEqual([
    "agent:otto:main",
    "agent:otto:t0",
    "agent:otto:t1",
    "agent:otto:t4",
    "more:otto 5 some",
  ]);
  expect(keys(null, new Set(["otto"])).slice(0, 7)).toEqual([
    "agent:otto:main",
    ...ottoTasks.map((each) => each.key),
    "more:otto 5 all",
  ]);
  const rowsFor = createConversationRows();
  const first = rowsFor(s, s.bots, {}, NOW, null);
  expect(rowsFor({ ...s }, s.bots, {}, NOW, null)).toBe(first);
});

it("F-667: Back after folding leaves the Tasks screen and reaches Home", () => {
  const s = state({ bots: [bot("otto")], tasksByBot: { otto: [task(KEY, NOW)] } });
  const chat = conversationRoute(s, { botId: "otto", key: KEY });
  const openedFromChat: Route = { name: "bot", botId: "otto", returnTo: chat };

  const returned = backFromTaskList(s, openedFromChat, "otto", false);
  expect(returned).toBe(chat);
  const tasks = back(returned);
  expect(tasks).toEqual({ name: "bot", botId: "otto" });
  const main = backFromTaskList(s, tasks, "otto", false);
  expect(main).toEqual(mainRoute(s, "otto"));
  expect(back(main)).toBe(HOME);
});

describe("the iPhone app's screens", () => {
  it("F-003: opens Home as soon as the bots have loaded, before their tasks, and shows the steps until then", () => {
    const loading = state({
      discovery: { status: "loading", error: null, detail: null, partial: false, tasksRead: null },
    });
    expect(inShell(loading, null)).toBe(false);
    expect(connectView(loading, null, true)).toBe("setup");
    const withBots = { ...loading, bots: [bot("otto")] };
    expect(inShell(withBots, null)).toBe(true);
    // Until its tasks arrive the row says so.
    expect(homeModel(withBots, {}, NOW).rows[0]!.preview).toBe("Loading tasks");
  });

  it("chooses the welcome screen first, then the address, the steps, the pairing and the protocol notice", () => {
    const idle = { ...initialState };
    expect(connectView(idle, null, false)).toBe("welcome");
    // A gateway kept but not reopened (an earlier install's, or after Disconnect) is a choice on the welcome screen.
    const kept = state({
      connection: {
        ...initialState.connection,
        status: "disconnected",
        gatewayUrl: "ws://127.0.0.1:1",
      },
    });
    expect(connectView(kept, null, false)).toBe("welcome");
    expect(connectView(kept, null, true)).toBe("address");
    expect(connectView(idle, null, true)).toBe("address");
    const connecting = state({
      connection: {
        ...initialState.connection,
        status: "connecting",
        gatewayUrl: "ws://127.0.0.1:1",
      },
    });
    expect(connectView(connecting, null, true)).toBe("setup");
    const failed = state({
      connection: {
        ...initialState.connection,
        status: "error",
        gatewayUrl: "ws://127.0.0.1:1",
        error: { code: "UNREACHABLE", message: "x", hint: null },
      },
    });
    expect(connectView(failed, null, false)).toBe("address");
    const pairing = state({
      connection: {
        ...initialState.connection,
        status: "pairing",
        gatewayUrl: "ws://127.0.0.1:1",
        pairing: {
          requestId: "r",
          deviceId: "d",
          message: "",
          approveCommand: "c",
          approveNote: null,
          requestedScopes: ["operator.read"],
        },
      },
    });
    expect(connectView(pairing, null, true)).toBe("pairing");
    const mismatch = {
      code: "PROTOCOL_MISMATCH",
      message: "m",
      hint: null,
      protocol: { gateway: 5, client: 4 },
    };
    // A mismatch stays while Retry repeats the handshake, and goes once a pairing starts.
    expect(
      keptMismatch({ ...failed, connection: { ...failed.connection, error: mismatch } }, null),
    ).toBe(mismatch);
    expect(keptMismatch(connecting, mismatch)).toBe(mismatch);
    expect(keptMismatch(pairing, mismatch)).toBeNull();
    expect(connectView(connecting, mismatch, true)).toBe("protocol");
    expect(inShell(state({ bots: [bot("otto")] }), mismatch)).toBe(false);
  });

  it("F-427: Back goes from a task's chat to its bot's task list, and from there to Home", () => {
    const chat = { name: "task", botId: "otto", key: "agent:otto:a" } as const;
    expect(back(chat)).toEqual({ name: "bot", botId: "otto" });
    expect(back(back(chat))).toEqual(HOME);
    // A bot or task the gateway no longer lists falls back to what is there.
    const s = state({ bots: [bot("otto")], tasksByBot: { otto: [task("agent:otto:b", 1)] } });
    expect(current(chat, s)).toEqual({ name: "bot", botId: "otto" });
    expect(current({ name: "bot", botId: "pip" }, s)).toEqual(HOME);
    expect(current(chat, { ...s, tasksByBot: { otto: [task("agent:otto:a", 1)] } })).toEqual(chat);
  });

  it("lists pinned bots first, then the rest by their latest activity, without hidden bots, in the rail's words", () => {
    const bots = [
      bot("clawtrate-main-bot", { name: "Juniper", theme: "research" }),
      bot("otto"),
      bot("pip"),
      bot("marlow"),
    ];
    const s = state({
      bots,
      tasksByBot: {
        "clawtrate-main-bot": [
          task("agent:clawtrate-main-bot:a", NOW - 3 * 86_400_000, {
            preview: "A summary of the week",
          }),
        ],
        otto: [
          task("agent:otto:disk", NOW - 60_000, { status: "running" }),
          task("agent:otto:old", NOW - 86_400_000, { unread: true }),
        ],
        pip: [task("agent:pip:plan", NOW - 120_000, { preview: "Saturday's route" })],
        marlow: [],
      },
      sidebar: {
        status: "ok",
        prefs: { pins: ["pip"], sections: [], hidden: ["marlow"], order: [] },
      },
    });
    const model = homeModel(s, {}, NOW);
    expect(model.pinned.map((row) => row.bot.id)).toEqual(["pip"]);
    expect(model.rows.map((row) => row.bot.id)).toEqual(["otto", "clawtrate-main-bot"]);
    const [otto, juniper] = model.rows;
    expect(otto).toMatchObject({ time: "now", state: "working", unread: true, preview: "disk" });
    expect(otto!.spoken).toBe("Otto, working, 2 tasks, unread, now");
    expect(juniper).toMatchObject({
      label: "research",
      primary: false,
      preview: "A summary of the week",
      unread: false,
    });
    expect(juniper!.spoken).toBe(`Juniper, 1 task, research, ${juniper!.time}`);
    // Read on this device, the dot goes.
    expect(homeModel(s, { "agent:otto:old": NOW - 86_400_000 }, NOW).rows[0]!.unread).toBe(false);
  });

  it("F-017: Home takes the line and time from the same latest interaction, while bot order still follows activity", () => {
    const yesterday = NOW - 86_400_000;
    // The older task was active last, but its latest interaction came before the other's.
    const wanted = task("agent:otto:latest", NOW - 60_000, {
      preview: "The latest answer",
      lastInteractionAt: yesterday,
    });
    const renamed = task("agent:otto:older", NOW, {
      preview: "Earlier answer",
      lastInteractionAt: yesterday - 60_000,
    });
    const rows = (otto: Task[]) =>
      homeModel(
        state({
          bots: [bot("pip"), bot("otto")],
          tasksByBot: { otto, pip: [task("agent:pip:main", NOW - 30_000)] },
        }),
        {},
        NOW,
      ).rows;
    for (const tasks of [
      [renamed, wanted],
      [wanted, renamed],
    ]) {
      const home = rows(tasks);
      expect(home.map((row) => row.bot.id)).toEqual(["otto", "pip"]);
      expect(home[0]).toMatchObject({
        name: "Otto",
        preview: "The latest answer",
        time: "Yesterday",
      });
    }
  });

  it("F-017: Home falls back to a task's recorded activity and leaves an unknown time blank", () => {
    const yesterday = NOW - 86_400_000;
    const row = (tasks: Task[]) =>
      homeModel(state({ bots: [bot("otto")], tasksByBot: { otto: tasks } }), {}, NOW).rows[0]!;
    const saved = task("agent:otto:saved", yesterday);
    const unknown = task("agent:otto:unknown", null);
    expect(row([unknown, saved])).toMatchObject({ preview: "saved", time: "Yesterday" });
    expect(row([unknown])).toMatchObject({ preview: "unknown", time: "" });
    // No interaction time, or one out of range: the recorded activity gives the time.
    for (const lastInteractionAt of [undefined, -1, Number.MAX_VALUE]) {
      const legacy = task(saved.key, yesterday, {
        title: "Earlier reply",
        ...(lastInteractionAt === undefined ? {} : { lastInteractionAt }),
      });
      expect(row([unknown, legacy])).toMatchObject({ preview: "Earlier reply", time: "Yesterday" });
    }
    expect(row([task(unknown.key, NaN)])).toMatchObject({ time: "" });
  });

  it("F-562: leaves the gateway's own bot and its tasks off Home while another bot exists, unless it is waiting, kept open or shown by the switch; alone, it is listed with the star", () => {
    // As the development gateway seeds them: its own bot `main`, and Juniper, the Main Bot.
    const own = bot("main", { isDefault: true });
    const juniper = bot("clawtrate-main-bot", { name: "Juniper" });
    const ownTask = task("agent:main:main", NOW - 60_000);
    const s = state({
      bots: [own, juniper],
      tasksByBot: {
        main: [ownTask],
        "clawtrate-main-bot": [task("agent:clawtrate-main-bot:a", NOW - 120_000)],
      },
    });
    const ids = (model: ReturnType<typeof homeModel>) => model.rows.map((row) => row.bot.id);
    expect(ids(homeModel(s, {}, NOW))).toEqual(["clawtrate-main-bot"]);
    expect(homeModel(s, {}, NOW).rows.some((row) => row.primary)).toBe(false);
    // Shown by the switch, kept open by the person, or waiting on them: listed, with the star.
    const shown = homeModel({ ...s, showGatewayBot: true }, {}, NOW);
    expect(ids(shown)).toEqual(["main", "clawtrate-main-bot"]);
    expect(shown.rows[0]).toMatchObject({ primary: true });
    expect(ids(homeModel(s, {}, NOW, "main"))).toEqual(["main", "clawtrate-main-bot"]);
    expect(ids(homeModel(s, {}, NOW, "clawtrate-main-bot"))).toEqual(["clawtrate-main-bot"]);
    const waiting = { ...ownTask, status: "waiting" as const, waitingFor: "approval" as const };
    expect(
      ids(homeModel({ ...s, tasksByBot: { ...s.tasksByBot, main: [waiting] } }, {}, NOW)),
    ).toEqual(["main", "clawtrate-main-bot"]);
    // The only bot: listed, with the star.
    const alone = homeModel(state({ bots: [own], tasksByBot: { main: [ownTask] } }), {}, NOW);
    expect(alone.rows).toHaveLength(1);
    expect(alone.rows[0]).toMatchObject({ primary: true });
    expect(alone.rows[0]!.spoken).toBe(`Main, 1 task, primary bot, ${alone.rows[0]!.time}`);
  });

  it("F-562: turning the switch off takes the gateway's own bot off Home after the person opened it; one opened while it waited stays until another bot is opened, as on the desktop", () => {
    const own = bot("main", { isDefault: true });
    const juniper = bot("clawtrate-main-bot", { name: "Juniper" });
    const ownTask = task("agent:main:main", NOW - 60_000);
    const off = state({
      bots: [own, juniper],
      tasksByBot: {
        main: [ownTask],
        "clawtrate-main-bot": [task("agent:clawtrate-main-bot:a", NOW - 120_000)],
      },
    });
    const on = { ...off, showGatewayBot: true };
    const ids = (s: ClawtrateState, kept: string | null) =>
      homeModel(s, {}, NOW, kept).rows.map((row) => row.bot.id);

    // Opened while the switch lists it, then the switch turned off: it leaves Home.
    const opened = keptAfterOpening(on, null, "main");
    expect(ids(on, opened)).toEqual(["main", "clawtrate-main-bot"]);
    expect(ids(off, opened)).toEqual(["clawtrate-main-bot"]);
    // Waiting on the person, or the only bot, it stays listed with the switch off.
    const waiting = { ...ownTask, status: "waiting" as const, waitingFor: "approval" as const };
    const waits = { ...off, tasksByBot: { ...off.tasksByBot, main: [waiting] } };
    expect(ids(waits, opened)).toEqual(["main", "clawtrate-main-bot"]);
    expect(ids({ ...off, bots: [own] }, opened)).toEqual(["main"]);

    // Opened while it waited with the switch off: kept after the wait ends, through the switch
    // going on and off and through opening it again, until another bot is opened.
    const kept = keptAfterOpening(waits, null, "main");
    expect(ids(off, kept)).toEqual(["main", "clawtrate-main-bot"]);
    expect(ids(off, keptAfterOpening(on, kept, "main"))).toEqual(["main", "clawtrate-main-bot"]);
    expect(ids(off, keptAfterOpening(off, kept, "clawtrate-main-bot"))).toEqual([
      "clawtrate-main-bot",
    ]);
  });

  it("gives each task row its title, time and one mark, newest first as the engine orders them", () => {
    const rows = taskRows(
      [
        task("agent:otto:disk", NOW - 60_000, { status: "running" }),
        task("agent:otto:old", new Date(2026, 10, 9).getTime(), { unread: true }),
        task("agent:otto:none", null),
      ],
      {},
      NOW,
    );
    expect(rows.map((row) => [row.title, row.time, row.state, row.unread])).toEqual([
      ["disk", "now", "working", false],
      ["old", "Nov 9", null, true],
      ["none", "", null, false],
    ]);
    expect(rows[0]!.spoken).toBe("disk, working, now");
    expect(rows[1]!.spoken).toBe("old, unread, Nov 9");
  });

  it("F-715: orders pinned tasks first under their bot, keeps main first beside a chat, and marks pinned rows", () => {
    const otto = bot("otto");
    const main = task("agent:otto:main", NOW - 1_000, { isMain: true, title: "Main" });
    const newer = task("agent:otto:newer", NOW - 2_000, { title: "Newer" });
    const olderPinned = task("agent:otto:older-pin", NOW - 60_000, {
      title: "Older pin",
      pinned: true,
    });
    const newerPinned = task("agent:otto:newer-pin", NOW - 10_000, {
      title: "Newer pin",
      pinned: true,
    });
    expect(
      tasksForBotList(otto, [main, newer, olderPinned, newerPinned], false).map((row) => row.key),
    ).toEqual([newerPinned.key, olderPinned.key, newer.key]);
    expect(
      tasksForBotList(otto, [main, newer, olderPinned, newerPinned], true).map((row) => row.key),
    ).toEqual([main.key, newerPinned.key, olderPinned.key, newer.key]);

    const rows = conversationRows(
      state({
        bots: [otto],
        tasksByBot: { otto: [main, newer, olderPinned] },
      }),
      [otto],
      {},
      NOW,
      null,
    );
    const items = rows.filter((row): row is ConversationRow => !("count" in row));
    expect(items.map((row) => [row.key, row.pinned])).toEqual([
      [main.key, false],
      [olderPinned.key, true],
      [newer.key, false],
    ]);
    expect(items[1]!.spoken).toMatch(/^Older pin, pinned,/);
    expect(items[2]!.spoken).not.toContain(", pinned");
  });

  it("does not use a live Home state or relative time for an offline cached run", () => {
    const otto = bot("otto");
    const offline = state({
      connection: { ...initialState.connection, status: "disconnected" },
      bots: [otto],
      tasksByBot: { otto: [task(KEY, NOW - 60_000, { status: "running" })] },
    });
    const row = homeModel(offline, {}, NOW).rows[0]!;
    expect(row.spoken).not.toMatch(/, working,/i);
    expect(row.time).not.toBe("now");
    const [cached] = taskRows(offline.tasksByBot.otto!, {}, NOW, false);
    expect([cached!.state, cached!.time, cached!.spoken]).toEqual([
      null,
      "9:29 AM",
      "disk, 9:29 AM",
    ]);
  });

  it("does not tell this read-only reader to approve work on Home or in a task row", () => {
    const otto = bot("otto");
    const waiting = task(KEY, NOW - 60_000, { status: "waiting", waitingFor: "approval" });
    const row = homeModel(state({ bots: [otto], tasksByBot: { otto: [waiting] } }), {}, NOW)
      .rows[0]!;
    expect(`${row.preview} ${row.spoken}`).not.toMatch(/for you|approve a command|needs you/i);
    expect(taskRows([waiting], {}, NOW)[0]!.spoken).not.toMatch(/needs you/i);
  });

  it("claims no task count before discovery gives one, and says when the tasks could not be loaded", () => {
    const otto = bot("otto");
    const loading = state({
      discovery: { status: "loading", error: null, detail: null, partial: false, tasksRead: null },
      bots: [otto],
    });
    expect(homeModel(loading, {}, NOW).rows[0]).toMatchObject({
      spoken: "Otto",
      preview: "Loading tasks",
    });
    const failed = {
      ...loading,
      discovery: {
        status: "error" as const,
        error: "x",
        detail: null,
        partial: false,
        tasksRead: null,
      },
    };
    expect(homeModel(failed, {}, NOW).rows[0]).toMatchObject({
      spoken: "Otto",
      preview: "Couldn't load tasks",
    });
    // Ready with no key for the bot: the engine omits a bot with no task rows.
    expect(homeModel(state({ bots: [otto] }), {}, NOW).rows[0]).toMatchObject({
      spoken: "Otto, 0 tasks",
      preview: "No tasks yet",
    });
  });
});

function transcript(items: TranscriptItem[]): Transcript {
  return {
    ...emptyActivity,
    linkedRuns: {},
    interSession: [],
    mcpTools: {},
    sessionKey: "agent:otto:disk",
    status: "ready",
    items,
    error: null,
    hasMore: false,
    live: null,
    loadedAt: 1,
  };
}

const read = (id: string, path: string): Extract<TranscriptBlock, { kind: "tool-call" }> => ({
  kind: "tool-call",
  callId: id,
  name: "read",
  argumentsText: JSON.stringify({ path }),
  result: { isError: false, text: `contents of ${path}` },
});

describe("the iPhone chat's rows", () => {
  const at = new Date(2026, 10, 18, 9, 0).getTime();
  const items: TranscriptItem[] = [
    {
      id: "u1",
      role: "user",
      timestamp: at,
      blocks: [{ kind: "text", text: "What is eating the space?" }],
      model: null,
    },
    {
      id: "a1",
      role: "assistant",
      timestamp: at + 60_000,
      model: null,
      blocks: [
        { kind: "reasoning", text: "Look at the files first." },
        read("c1", "AGENTS.md"),
        { kind: "text", text: "On it: the **media** folder." },
        read("c2", "notes/a.md"),
        read("c3", "notes/b.md"),
        { kind: "text", text: "Done." },
      ],
    },
    {
      id: "s1",
      role: "system",
      timestamp: at + 30 * 60_000,
      blocks: [{ kind: "text", text: "Session reset" }],
      model: null,
    },
  ];

  it("puts stamps before the first message and after ten quiet minutes, bubbles in order, and each action as a line in the engine's words", () => {
    const rows = chatRows(task("agent:otto:disk", at), transcript(items), "Otto", NOW, LIVE);
    expect(rows.map((row) => row.kind)).toEqual([
      "stamp",
      "user",
      "action",
      "bot",
      "action",
      "bot",
      "stamp",
      "event",
    ]);
    expect(rows[0]).toMatchObject({
      kind: "stamp",
      text: expect.stringMatching(/^Today 9:00\sAM$/),
    });
    expect(rows[1]).toMatchObject({ text: "What is eating the space?" });
    // One read is one line; two reads in a row share one, as the desktop folds them.
    const ctx = {};
    expect(rows[2]).toMatchObject({
      kind: "action",
      text: lineOf(callFromBlock(read("c1", "AGENTS.md"), undefined, undefined), ctx).title,
    });
    expect(rows[2]!.kind === "action" && rows[2]!.text).toContain("AGENTS.md");
    expect(rows[4]).toMatchObject({
      kind: "action",
      text: foldLineOf(
        [read("c2", "notes/a.md"), read("c3", "notes/b.md")].map((b) =>
          callFromBlock(b, undefined, undefined),
        ),
        ctx,
      ).title,
    });
    expect(rows[3]).toMatchObject({ kind: "bot", text: "On it: the **media** folder." });
    expect(rows[7]).toMatchObject({ kind: "event", text: "Session reset" });
    // Reasoning stays folded away.
    expect(JSON.stringify(rows)).not.toContain("Look at the files first.");
  });

  it("says a task runs while the gateway reports it running, and says nothing of it once it ends", () => {
    const running = chatRows(
      task("agent:otto:disk", at, { status: "running" }),
      transcript(items),
      "Otto",
      NOW,
      LIVE,
    );
    expect(running.at(-1)).toEqual({
      kind: "running",
      id: "running",
      text: "The gateway reports a run for Otto.",
      name: "Otto",
      tone: "live",
      state: "working",
      badge: null,
      shimmer: true,
      callId: null,
    });
    const done = chatRows(
      task("agent:otto:disk", at, { status: "done" }),
      transcript(items),
      "Otto",
      NOW,
      LIVE,
    );
    expect(done.some((row) => row.kind === "running")).toBe(false);
  });

  it("never says a cached task is working while the connection is lost or closed, and says which", () => {
    const cached = task("agent:otto:disk", at, { status: "running" });
    // Blocked, as the desktop's line is while the connection is lost, and still.
    const lastSeen = {
      name: "Otto",
      state: "blocked",
      badge: "blocked",
      shimmer: false,
      callId: null,
    };
    expect(
      runningWords(cached, transcript([]), "Otto", { connected: false, closed: false }),
    ).toEqual({
      text: "Reconnecting. Last seen working",
      tone: "lost",
      ...lastSeen,
    });
    expect(
      runningWords(cached, transcript([]), "Otto", { connected: false, closed: true }),
    ).toEqual({
      text: "Disconnected. Last seen working",
      tone: "off",
      ...lastSeen,
    });
    // A task opened while offline has no transcript: the gateway's row says what was last seen.
    expect(runningWords(cached, undefined, "Otto", { connected: false, closed: true })).toEqual({
      text: "Disconnected. Last seen working",
      tone: "off",
      ...lastSeen,
    });
    // With a run loaded, the status line's words, closed or dropped.
    const live = {
      ...transcript([]),
      runs: [newRun("run-1", { state: "running", origin: "local", bound: true }, 1)],
    };
    expect(runningWords(cached, live, "Otto", { connected: false, closed: true })?.text).toBe(
      "Disconnected. Last seen thinking",
    );
  });

  it("shows text that streams with no tool running, and says the bot is writing, not thinking", () => {
    const run = {
      ...newRun("run-1", { state: "running", origin: "local", bound: true }, 1),
      text: "Half a reply",
    };
    const rows = chatRows(
      task("agent:otto:disk", at, { status: "running" }),
      { ...transcript([]), runs: [run] },
      "Otto",
      NOW,
      LIVE,
    );
    expect(rows.slice(-2)).toEqual([
      { kind: "bot", id: "live:run-1", text: "Half a reply", streaming: true },
      {
        kind: "running",
        id: "running",
        text: "Writing",
        name: "Otto",
        tone: "live",
        state: "thinking",
        badge: null,
        shimmer: true,
        callId: null,
      },
    ]);
  });

  it("keeps cut live text and its cut mark when history is unavailable offline", () => {
    const run = {
      ...newRun("run-1", { state: "running", origin: "local", bound: true }, 1),
      text: "Part of a reply",
      cut: ["text"],
    };
    const rows = chatRows(
      task(KEY, at, { status: "running" }),
      { ...transcript([]), status: "error", runs: [run] },
      "Otto",
      NOW,
      { connected: false, closed: false },
    );
    expect(rows[0]).toEqual({
      kind: "bot",
      id: "live:run-1",
      text: "Part of a reply",
      cut: "local",
    });
    expect(rows.some((row) => row.kind === "note")).toBe(false);
  });

  it("#2284: says nothing of earlier messages the chat can still read: they come as the reader nears the top", () => {
    const more = { ...transcript(items), hasMore: true };
    expect(
      chatRows(task(KEY, NOW), more, "Otto", NOW, LIVE).some((row) => row.kind === "note"),
    ).toBe(false);
    for (const kept of [{ earlierLimit: true as const }, { startsInRun: true as const }])
      expect(chatRows(task(KEY, NOW), { ...more, ...kept }, "Otto", NOW, LIVE)[0]).toMatchObject({
        kind: "note",
        id: "earlier",
      });
  });

  it("says a message is shortened when the engine cut it or the gateway truncated it, and that earlier messages this chat keeps no more of are not loaded", () => {
    const long: TranscriptItem = {
      id: "a2",
      role: "assistant",
      timestamp: at,
      model: null,
      blocks: [
        {
          kind: "text",
          text: `${"word ".repeat(Math.ceil(MAX_TEXT_BLOCK_CHARS / 5) + 1)}Last sentence.`,
        },
      ],
    };
    const bounded = enforceState({
      ...initialState,
      transcripts: { [KEY]: { ...transcript([long]), hasMore: true, earlierLimit: true } },
    }).transcripts[KEY]!;
    const rows = chatRows(task(KEY, at), bounded, "Otto", NOW, LIVE);
    expect(rows[0]).toEqual({
      kind: "note",
      id: "earlier",
      text: "Only part of this task's history is loaded here, so earlier messages may be missing.",
    });
    expect(rows.find((row) => row.kind === "bot")).toMatchObject({ cut: "local" });
    expect(rows.filter((row) => row.kind === "note")).toHaveLength(1);
    const truncated = chatRows(
      task(KEY, at),
      transcript([{ ...items[0]!, truncated: true }]),
      "Otto",
      NOW,
      LIVE,
    );
    expect(truncated.map((row) => row.kind)).toEqual(["stamp", "user", "note"]);
    expect(truncated[2]).toMatchObject({
      text: "Truncated by the gateway. The rest was not sent.",
    });
    expect(
      chatRows(task(KEY, at), transcript(items), "Otto", NOW, LIVE).some(
        (row) => row.kind === "note",
      ),
    ).toBe(false);
  });

  it("does not say only the first part is kept when a later block of the shortened message is whole", () => {
    const mixed: TranscriptItem = {
      id: "mixed",
      role: "assistant",
      timestamp: at,
      model: null,
      blocks: [
        {
          kind: "text",
          text: `${"word ".repeat(Math.ceil(MAX_TEXT_BLOCK_CHARS / 5) + 1)}Missing tail of first block.`,
        },
        { kind: "text", text: "Final block is whole." },
      ],
    };
    const bounded = enforceState({
      ...initialState,
      transcripts: { [KEY]: transcript([mixed]) },
    }).transcripts[KEY]!;
    const rows = chatRows(task(KEY, at, { status: "done" }), bounded, "Otto", NOW, LIVE);
    expect(rows.filter((row) => row.kind === "bot").map((row) => row.cut)).toEqual([
      "local",
      undefined,
    ]);
    expect(rows.some((row) => row.kind === "note")).toBe(false);
  });
});
