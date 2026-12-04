// A task the gateway could not title gets a placeholder name of its own making (#741): one
// adjective and one crustacean, in `displayName`, which the gateway's derived title then repeats.
// Rows and events here are each version's, as a development gateway sent them, with made-up keys.

import { describe, expect, it } from "vitest";
import { MAX_FIRST_MESSAGE_TITLES } from "../src/client.ts";
import { groupTasks, isPlaceholderName, mapSessionRow, taskTitle } from "../src/mapping.ts";
import { readMessageSearch } from "../src/search.ts";
import { mapArchivedRow } from "../src/task-actions.ts";
import { plainTaskName } from "../src/task-names.ts";
import { grantingGateway, openTask, URL_B } from "./client-harness.ts";
import { deferred, GatewayError, sleep, until } from "./fake-gateway.ts";

const KEY = "agent:main:dashboard:5b0e4c1a-8d2f-4e3b-9a61-7c2d9e0f1a2b";

/** OpenClaw 2026.10.6: the `sessions.list` row once the gateway gave up on a title. */
const ROW_1006 = {
  key: KEY,
  sessionId: "0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e",
  displayName: "marine-crayfish",
  derivedTitle: "marine-crayfish",
  updatedAt: 1_700_000_000_000,
};

/** OpenClaw 2026.11.10: the `sessions.changed` (`reason: "chat.title"`) row with the placeholder. */
const ROW_1110 = {
  key: KEY,
  sessionId: "0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e",
  label: null,
  autoLabel: null,
  displayName: "nova-shrimp",
  derivedTitle: "nova-shrimp",
  titlePending: false,
  updatedAt: 1_700_000_000_000,
};

/** 2026.11.10's event when the placeholder lands (`reason: "chat.title"`). */
const placeholderLands = (gateway: { emit(event: string, payload: unknown): void }) =>
  gateway.emit("sessions.changed", {
    sessionKey: KEY,
    reason: "chat.title",
    ...ROW_1110,
    session: ROW_1110,
  });
const shownIn = (client: {
  state: { tasksByBot: Record<string, { key: string; title: string }[]> };
}) => client.state.tasksByBot.main?.find((task) => task.key === KEY)?.title;

/** Note a first-message title as the client does (`keepFirstMessage`). */
const keep = (client: object, key: string, text: string, session: string | null) =>
  (
    client as {
      keepFirstMessage(key: string, text: string, from: string | null, s: string | null): boolean;
    }
  ).keepFirstMessage(key, text, null, session);

const title = (row: Record<string, unknown>, first: string | null = null) =>
  mapSessionRow(row, { firstMessage: first })?.title;

describe("the gateway's placeholder name", () => {
  it("counts as no title on both versions: the first message's title, else New task", () => {
    for (const row of [ROW_1006, ROW_1110]) {
      expect(isPlaceholderName(row, KEY)).toBe(true);
      expect(title(row)).toBe("New task");
      expect(title(row, "Plan the spring garden beds")).toBe("Plan the spring garden beds");
    }
  });

  it("is recognised on every key the gateway titles itself", () => {
    for (const key of ["agent:juniper:ios-7f3a", "agent:juniper:node-2b1c"]) {
      expect(isPlaceholderName({ key, displayName: "calm-crab" }, key)).toBe(true);
      // The key's own fallback stands for it.
      expect(title({ key, displayName: "calm-crab" })).toBe(key.split(":")[2]);
    }
  });

  it("gives way to a name anyone chose, and to a title the gateway made otherwise", () => {
    // A rename, a bot's name for the task, a label given at creation: always the title.
    expect(title({ ...ROW_1110, label: "quiet-lobster" }, "Plan")).toBe("quiet-lobster");
    expect(title({ ...ROW_1006, label: "Garden plan" }, "Plan")).toBe("Garden plan");
    // A derived title that isn't the placeholder again comes first.
    expect(title({ ...ROW_1006, derivedTitle: "Plan the beds" }, "Plan")).toBe("Plan the beds");
  });

  it("is only the gateway's own form: look-alikes stay the titles they are", () => {
    const alike = [
      "quiet-harbor", // the gateway's other word list, never a task's
      "Quiet-lobster",
      "quiet-lobster-2",
      "quiet-lobster-krill",
      " quiet-lobster",
      "quiet lobster",
      "lobster-quiet",
      "Plan the spring garden beds",
    ];
    for (const displayName of alike) {
      const row = { key: KEY, displayName, derivedTitle: displayName };
      expect(isPlaceholderName(row, KEY)).toBe(false);
      expect(title(row, "Plan")).toBe(displayName);
    }
    // On a key the gateway never titles itself, the same name was given by someone.
    for (const key of ["agent:main:main", "agent:main:garden", "agent:main:subtask:dashboard:x"]) {
      expect(isPlaceholderName({ key, displayName: "calm-crab" }, key)).toBe(false);
      expect(title({ key, displayName: "calm-crab" }, "Plan")).toBe("calm-crab");
    }
  });

  it("is no placeholder when the name is missing or not text", () => {
    for (const displayName of [undefined, null, 7, ["calm-crab"], { name: "calm-crab" }]) {
      expect(isPlaceholderName({ key: KEY, displayName }, KEY)).toBe(false);
    }
    expect(title({ key: KEY, derivedTitle: "Plan the beds" }, "Plan")).toBe("Plan the beds");
    expect(title({ key: KEY }, "Plan")).toBe("Plan");
    expect(title({ key: KEY })).toBe("New task");
  });

  it("is no title in the archived list or in search's titles either", () => {
    expect(mapArchivedRow({ ...ROW_1006, archived: true }, "main")?.title).toBe("New task");
    const search = readMessageSearch({
      results: [
        { sessionKey: KEY, messageId: "m1", role: "user", snippet: "spring garden" },
        { sessionKey: "agent:main:garden", messageId: "m2", role: "user", snippet: "garden" },
      ],
      sessions: [ROW_1110, { key: "agent:main:garden", displayName: "calm-crab" }],
    });
    expect(search.titles).toEqual({ [KEY]: "New task", "agent:main:garden": "calm-crab" });
  });

  it("leaves every titled task's title as it was; the first message names one with none", () => {
    const grouped = groupTasks(
      [
        { key: "agent:main:main" },
        { key: "agent:main:garden" },
        { key: "agent:main:dashboard:2cc23cbf-30e2-4416-837a-56d92c983588" },
        { key: "agent:main:dashboard:abc", derivedTitle: "From the message", displayName: "x" },
        { key: "agent:main:dashboard:def", displayName: "A model's title" },
      ],
      { firstMessageTitle: (key) => (key.includes("2cc23cbf") ? "What I asked" : "Not shown") },
    );
    expect(grouped.main!.map((task) => task.title).sort()).toEqual([
      "A model's title",
      "From the message",
      "Main",
      "What I asked",
      // A key with its own name keeps it: the floor is for a task the gateway titles itself.
      "garden",
    ]);
  });
});

describe("the order of a task's names", () => {
  it("is a label, a generated name, the gateway's real title, the first message, the key's", () => {
    const names = { generated: "Generated", firstMessage: "First message" };
    const row = { key: KEY, label: "Typed", derivedTitle: "Derived", displayName: "Shown" };
    expect(taskTitle(row, KEY, names)).toBe("Typed");
    expect(taskTitle({ ...row, label: undefined }, KEY, names)).toBe("Generated");
    expect(taskTitle({ ...row, label: undefined }, KEY, { firstMessage: "First" })).toBe("Derived");
    expect(taskTitle({ key: KEY, displayName: "Shown" }, KEY, { firstMessage: "First" })).toBe(
      "Shown",
    );
    expect(taskTitle(ROW_1110, KEY, { firstMessage: "First" })).toBe("First");
    expect(taskTitle(ROW_1110, KEY, names)).toBe("Generated");
    expect(taskTitle(ROW_1110, KEY)).toBe("New task");
  });
});

describe("a small model's name in the order (#750)", () => {
  // The task list, the archived list and search, each from the same row as 2026.11.10 sends it.
  const first = (key: string) => (key === KEY ? "What I asked" : null);
  const searched = (row: Record<string, unknown>) =>
    readMessageSearch(
      {
        results: [{ sessionKey: KEY, messageId: "m1", role: "assistant", snippet: "A plan." }],
        sessions: [row],
      },
      "",
      first,
    ).titles[KEY];
  const titles = (row: Record<string, unknown>) => [
    mapSessionRow(row, { firstMessage: first(KEY) })?.title,
    mapArchivedRow({ ...row, archived: true }, "main", first)?.title,
    searched(row),
  ];

  it("a typed name over the small model's, and the small model's over the gateway's title and the first message's", () => {
    const named = { ...ROW_1110, autoLabel: "Garden plan" };
    expect(titles({ ...named, label: "Typed" })).toEqual(["Typed", "Typed", "Typed"]);
    // Over the gateway's placeholder, and over the title the first message makes.
    expect(titles(named)).toEqual(["Garden plan", "Garden plan", "Garden plan"]);
    // Over a real title the gateway supplied.
    const titled = { ...named, displayName: "A model's title", derivedTitle: "A model's title" };
    expect(titles(titled)).toEqual(["Garden plan", "Garden plan", "Garden plan"]);
    // Until it arrives, the first message's title.
    expect(titles(ROW_1110)).toEqual(["What I asked", "What I asked", "What I asked"]);
  });

  it("an archived row that carries only `sessionKey` is read as the task list reads it", () => {
    const { key: _key, ...row } = ROW_1110;
    const archived = mapArchivedRow({ ...row, sessionKey: KEY, archived: true }, "main", first);
    const listed = mapSessionRow({ ...row, sessionKey: KEY }, { firstMessage: first(KEY) });
    expect(archived?.key).toBe(KEY);
    expect(archived?.key).toBe(listed?.key);
    expect(archived?.title).toBe("What I asked");
    expect(archived?.title).toBe(listed?.title);
  });
});

describe("a task titled from its first message", () => {
  it("made here: its message titles it once the placeholder lands (2026.11.10's event)", async () => {
    const gateway = grantingGateway();
    let created = false;
    gateway.handlers["sessions.create"] = () => {
      created = true;
      return { key: KEY, runId: "run-create" };
    };
    gateway.handlers["sessions.list"] = () => ({
      sessions: created ? [ROW_1110] : [],
      hasMore: false,
    });
    const { client } = await openTask({ gateway });
    try {
      await client.createTask("main", "Plan the **spring** garden beds\nwith raised boxes");
      gateway.emit("sessions.changed", {
        sessionKey: KEY,
        reason: "chat.title",
        ...ROW_1110,
        session: ROW_1110,
      });
      await until(() => client.state.tasksByBot.main?.some((task) => task.key === KEY) === true);
      await sleep(30);
      const task = client.state.tasksByBot.main!.find((each) => each.key === KEY)!;
      expect(task.title).toBe(plainTaskName("Plan the **spring** garden beds\nwith raised boxes"));
      // Another gateway's task under the same key is not this one: its placeholder is no title.
      gateway.handlers["sessions.subscribe"] = () => ({
        subscribed: true,
        list: { sessions: [ROW_1110], hasMore: false },
      });
      await client.connect({ url: URL_B, token: "t" });
      await until(
        () =>
          client.state.connection.gatewayUrl === URL_B &&
          client.state.tasksByBot.main?.some((each) => each.key === KEY) === true,
      );
      expect(client.state.tasksByBot.main!.find((each) => each.key === KEY)!.title).toBe(
        "New task",
      );
    } finally {
      client.stop();
    }
  });

  it("listed with the placeholder: a history read that reaches its first row titles it (2026.10.6's row)", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [ROW_1006], hasMore: false },
    });
    let hasMore = true;
    gateway.handlers["chat.history"] = (params) =>
      (params as { sessionKey: string }).sessionKey === KEY
        ? {
            messages: [
              {
                role: "user",
                content: [{ type: "text", text: "Find a quiet café near the office" }],
                timestamp: 1,
              },
              {
                role: "assistant",
                content: [{ type: "text", text: "Here are three." }],
                timestamp: 2,
              },
            ],
            hasMore,
          }
        : { messages: [], hasMore: false };
    const { client } = await openTask({ gateway });
    const shown = () => client.state.tasksByBot.main?.find((task) => task.key === KEY)?.title;
    try {
      expect(shown()).toBe("New task");
      // A read that doesn't reach the first row doesn't know the first message.
      client.openSession(KEY);
      await until(() => client.state.transcripts[KEY]?.status === "ready");
      await sleep(20);
      expect(shown()).toBe("New task");
      client.closeSession(KEY);
      hasMore = false;
      client.openSession(KEY);
      await until(() => shown() === plainTaskName("Find a quiet café near the office"));
      // Kept once the task is closed.
      client.closeSession(KEY);
      await sleep(20);
      expect(shown()).toBe(plainTaskName("Find a quiet café near the office"));
    } finally {
      client.stop();
    }
  });

  it("read before the placeholder came: its open history titles it when the name lands", async () => {
    const gateway = grantingGateway();
    const pending = { key: KEY, sessionId: ROW_1110.sessionId, titlePending: true, updatedAt: 1 };
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [pending], hasMore: false },
    });
    gateway.handlers["chat.history"] = (params) =>
      (params as { sessionKey: string }).sessionKey === KEY
        ? {
            messages: [
              {
                role: "user",
                content: [{ type: "text", text: "Sort the photos by trip" }],
                timestamp: 1,
              },
            ],
            hasMore: false,
          }
        : { messages: [], hasMore: false };
    const { client } = await openTask({ gateway });
    const shown = () => client.state.tasksByBot.main?.find((task) => task.key === KEY)?.title;
    try {
      client.openSession(KEY);
      // Named from its first message at once, before the gateway names it anything.
      await until(() => shown() === "Sort the photos by trip");
      gateway.emit("sessions.changed", {
        sessionKey: KEY,
        reason: "chat.title",
        ...ROW_1110,
        session: ROW_1110,
      });
      await sleep(20);
      expect(shown()).toBe("Sort the photos by trip");
    } finally {
      client.stop();
    }
  });

  it("F-054: is the same in the archived list as in the rail", async () => {
    const gateway = grantingGateway();
    let created = false;
    gateway.handlers["sessions.create"] = () => {
      created = true;
      return { key: KEY, runId: "run-create" };
    };
    gateway.handlers["sessions.list"] = (params) =>
      (params as { archived?: unknown }).archived === true
        ? { sessions: [{ ...ROW_1110, archived: true, archivedAt: 5 }], hasMore: false }
        : { sessions: created ? [ROW_1110] : [], hasMore: false };
    const { client } = await openTask({ gateway });
    const words = "Plan the spring garden beds";
    try {
      await client.createTask("main", words);
      placeholderLands(gateway);
      await until(() => shownIn(client) === words);
      expect((await client.listArchived("main")).tasks.map((task) => task.title)).toEqual([words]);
    } finally {
      client.stop();
    }
  });

  it("follows the first message: A refused and deleted, then B sent, is titled from B", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.create"] = () => ({ key: KEY });
    gateway.handlers["sessions.list"] = () => ({ sessions: [ROW_1110], hasMore: false });
    gateway.handlers["chat.send"] = (params) => {
      if ((params as { message: string }).message.startsWith("Plan the garden"))
        throw new GatewayError({ code: "INVALID_REQUEST", message: "no" });
      return { runId: "run-b", status: "started" };
    };
    const { client } = await openTask({ gateway });
    const shown = () => client.state.tasksByBot.main?.find((task) => task.key === KEY)?.title;
    try {
      await client.createTask("main", "Plan the garden");
      placeholderLands(gateway);
      await until(() => client.state.transcripts[KEY]?.outbox[0]?.status === "failed");
      await until(() => shown() !== undefined);
      expect(shown()).toBe("Plan the garden");
      client.deleteMessage(KEY, client.state.transcripts[KEY]!.outbox[0]!.id);
      await until(() => shown() === "New task");
      client.sendMessage(KEY, "Sort the photos by trip");
      await until(() => shown() === "Sort the photos by trip");
    } finally {
      client.stop();
    }
  });

  it("follows the first message: history that shows another first message wins", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.create"] = () => ({ key: KEY, runId: "run-create" });
    gateway.handlers["sessions.list"] = () => ({ sessions: [ROW_1110], hasMore: false });
    gateway.handlers["chat.history"] = (params) =>
      (params as { sessionKey: string }).sessionKey === KEY
        ? {
            messages: [
              {
                role: "user",
                content: [{ type: "text", text: "From the other device" }],
                timestamp: 1,
              },
            ],
            hasMore: false,
          }
        : { messages: [], hasMore: false };
    const { client } = await openTask({ gateway });
    const shown = () => client.state.tasksByBot.main?.find((task) => task.key === KEY)?.title;
    try {
      await client.createTask("main", "Plan the garden");
      placeholderLands(gateway);
      await until(() => shown() === "From the other device");
      await sleep(20);
      expect(shown()).toBe("From the other device");
    } finally {
      client.stop();
    }
  });

  it("goes with its task: a task deleted on the gateway takes its title with it", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [ROW_1110], hasMore: false },
    });
    const { client } = await openTask({ gateway });
    const kept = (client as unknown as { firstMessageTitles: Map<string, unknown> })
      .firstMessageTitles;
    try {
      (
        client as unknown as {
          keepFirstMessage(key: string, text: string, from: string | null): boolean;
        }
      ).keepFirstMessage(KEY, "Plan the garden", null);
      expect(kept.has(KEY)).toBe(true);
      gateway.emit("sessions.changed", { sessionKey: KEY, reason: "delete" });
      await until(() => !kept.has(KEY));
      expect(shownIn(client)).toBeUndefined();
    } finally {
      client.stop();
    }
  });

  it("is a message match's title in search, for a task outside the list too", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.search"] = () => ({
      results: [{ sessionKey: KEY, messageId: "m1", role: "assistant", snippet: "A plan." }],
      sessions: [ROW_1110],
    });
    const { client } = await openTask({ gateway });
    try {
      keep(client, KEY, "Plan the garden", null);
      expect((await client.searchMessages("plan", null)).titles[KEY]).toBe("Plan the garden");
      // Made in another session under the key: another task's, so not this hit's title.
      keep(client, KEY, "Plan the garden", "0f1e2d3c-4b5a-4697-8877-665544332211");
      expect((await client.searchMessages("plan", null)).titles[KEY]).not.toBe("Plan the garden");
    } finally {
      client.stop();
    }
  });

  it("is not a search hit's title in another session, when only its history is left to make it from", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [ROW_1110], hasMore: false },
    });
    gateway.handlers["chat.history"] = (params) =>
      (params as { sessionKey: string }).sessionKey === KEY
        ? {
            messages: [
              { role: "user", content: [{ type: "text", text: "Plan the garden" }], timestamp: 1 },
            ],
            hasMore: false,
          }
        : { messages: [], hasMore: false };
    let hit = ROW_1110;
    gateway.handlers["sessions.search"] = () => ({
      results: [{ sessionKey: KEY, messageId: "m1", role: "assistant", snippet: "A plan." }],
      sessions: [hit],
    });
    const { client } = await openTask({ gateway });
    const kept = (client as unknown as { firstMessageTitles: Map<string, unknown> })
      .firstMessageTitles;
    try {
      client.openSession(KEY);
      await until(() => kept.has(KEY));
      // Gone from the cache, the title is made again from this session's history.
      kept.delete(KEY);
      hit = { ...ROW_1110, sessionId: "0f1e2d3c-4b5a-4697-8877-665544332211" };
      expect((await client.searchMessages("plan", null)).titles[KEY]).not.toBe("Plan the garden");
      kept.delete(KEY);
      hit = ROW_1110;
      expect((await client.searchMessages("plan", null)).titles[KEY]).toBe("Plan the garden");
    } finally {
      client.stop();
    }
  });

  /** The key's task deleted and made again while this client didn't see it: another session. */
  const madeAgain = (gateway: { emit(event: string, payload: unknown): void }) => {
    const again = { ...ROW_1110, sessionId: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918" };
    gateway.emit("sessions.changed", {
      sessionKey: KEY,
      reason: "chat.title",
      ...again,
      session: again,
    });
  };

  it("is the session's it was made in: made at creation, a task made again under its key has none", async () => {
    const gateway = grantingGateway();
    let created = false;
    gateway.handlers["sessions.create"] = () => {
      created = true;
      return { key: KEY, sessionId: ROW_1110.sessionId, runId: "run-create" };
    };
    gateway.handlers["sessions.list"] = () => ({
      sessions: created ? [ROW_1110] : [],
      hasMore: false,
    });
    const { client } = await openTask({ gateway });
    // Its history unread, so only the creation knows the session.
    gateway.handlers["chat.history"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: "not now" });
    };
    try {
      await client.createTask("main", "Plan the garden");
      placeholderLands(gateway);
      await until(() => shownIn(client) === "Plan the garden");
      madeAgain(gateway);
      await until(() => shownIn(client) === "New task");
    } finally {
      client.stop();
    }
  });

  it("is the session's it was made in: made from history, a task made again under its key has none", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [ROW_1006], hasMore: false },
    });
    gateway.handlers["chat.history"] = (params) =>
      (params as { sessionKey: string }).sessionKey === KEY
        ? {
            messages: [
              { role: "user", content: [{ type: "text", text: "Sort the photos" }], timestamp: 1 },
            ],
            hasMore: false,
          }
        : { messages: [], hasMore: false };
    const { client } = await openTask({ gateway });
    try {
      client.openSession(KEY);
      await until(() => shownIn(client) === "Sort the photos");
      client.closeSession(KEY);
      madeAgain(gateway);
      await until(() => shownIn(client) === "New task");
    } finally {
      client.stop();
    }
  });

  it("is the gateway's it was made on: another answering at the same address has none", async () => {
    const gateway = grantingGateway();
    let identity = "gateway-a";
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: identity });
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [ROW_1110], hasMore: false },
    });
    const { client } = await openTask({ gateway });
    try {
      await until(() => client.state.connection.gatewayId === "gateway-a");
      keep(client, KEY, "Plan the garden", ROW_1110.sessionId);
      placeholderLands(gateway);
      await until(() => shownIn(client) === "Plan the garden");
      const was = client.state.connection.connectedAt;
      identity = "gateway-b";
      gateway.dropAll();
      await until(
        () =>
          client.state.connection.connectedAt !== was &&
          client.state.connection.gatewayId === "gateway-b" &&
          client.state.discovery.status === "ready",
      );
      await sleep(20);
      expect(shownIn(client)).toBe("New task");
    } finally {
      client.stop();
    }
  });

  /** A history read of the key: its first message `text`, reaching its first row unless `hasMore`. */
  const historyOf =
    (text: string, hasMore = false, sessionId?: string) =>
    (params: unknown) =>
      (params as { sessionKey: string }).sessionKey === KEY
        ? {
            ...(sessionId ? { sessionId } : {}),
            messages: [{ role: "user", content: [{ type: "text", text }], timestamp: 1 }],
            hasMore,
          }
        : { messages: [], hasMore: false };
  const changed = (
    gateway: { emit(event: string, payload: unknown): void },
    row: Record<string, unknown>,
  ) =>
    gateway.emit("sessions.changed", {
      sessionKey: KEY,
      reason: "chat.title",
      ...row,
      session: row,
    });

  it("is not made from the history of the session an open task had before", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [ROW_1110], hasMore: false },
    });
    gateway.handlers["chat.history"] = historyOf("Plan the garden");
    const { client } = await openTask({ gateway });
    try {
      client.openSession(KEY);
      await until(() => shownIn(client) === "Plan the garden");
      // Another session under the key, its history still unread: the one held is the last one's.
      changed(gateway, { ...ROW_1110, sessionId: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918" });
      await until(() => shownIn(client) === "New task");
      // Its own read, not reaching its first row, doesn't know its first message.
      gateway.handlers["chat.history"] = historyOf("Water the beds", true);
      client.reloadSession(KEY);
      await until(
        () =>
          client.state.transcripts[KEY]?.items.length === 1 &&
          client.state.transcripts[KEY]?.hasMore === true,
      );
      await sleep(20);
      expect(shownIn(client)).toBe("New task");
    } finally {
      client.stop();
    }
  });

  it("is not made from the history of the revision an open task had before (a reset or a cut)", async () => {
    const gateway = grantingGateway();
    const first = { ...ROW_1110, lifecycleRevision: "rev-1" };
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [first], hasMore: false },
    });
    gateway.handlers["chat.history"] = historyOf("Plan the garden");
    const { client } = await openTask({ gateway });
    try {
      client.openSession(KEY);
      await until(() => shownIn(client) === "Plan the garden");
      changed(gateway, { ...first, lifecycleRevision: "rev-2" });
      await until(() => shownIn(client) === "New task");
      // A row that names no revision is the same session as far as anyone knows.
      changed(gateway, ROW_1110);
      await sleep(20);
      expect(shownIn(client)).toBe("New task");
    } finally {
      client.stop();
    }
  });

  /** A task whose history read is held while its row moves on, or first appears, then answered. */
  const readAcrossAMove = async (
    from: Record<string, unknown> | null,
    to: Record<string, unknown>,
  ) => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: from ? [from] : [], hasMore: false },
    });
    const answer = deferred<void>();
    const answered = historyOf("Plan the garden");
    // The reply names no session of its own: only when it was asked says whose it is. A read
    // asked again finds another first message.
    let asked = false;
    gateway.handlers["chat.history"] = async (params) => {
      if ((params as { sessionKey: string }).sessionKey === KEY) {
        if (asked) return historyOf("Water the beds")(params);
        asked = true;
        await answer.promise;
      }
      return answered(params);
    };
    const { client } = await openTask({ gateway });
    client.openSession(KEY);
    await until(() => asked);
    if (from) changed(gateway, to);
    else {
      // The row appears while the read waits, as a new task's does.
      gateway.handlers["sessions.list"] = () => ({ sessions: [to], hasMore: false });
      gateway.emit("sessions.changed", { sessionKey: KEY, reason: "create", ...to, session: to });
      await until(() => shownIn(client) !== undefined);
    }
    await sleep(20);
    answer.resolve();
    await until(() => client.state.transcripts[KEY]?.status === "ready");
    await sleep(20);
    return client;
  };

  it("is not made from a read asked before the task's row moved to another session", async () => {
    const client = await readAcrossAMove(ROW_1110, {
      ...ROW_1110,
      sessionId: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918",
    });
    try {
      expect(shownIn(client)).toBe("New task");
    } finally {
      client.stop();
    }
  });

  it("is not made from a read asked before the task had a row, when neither says whose it is", async () => {
    const client = await readAcrossAMove(null, ROW_1110);
    try {
      // Read again in the row's session, which titles it.
      await until(() => shownIn(client) === "Water the beds");
    } finally {
      client.stop();
    }
  });

  it("#1175: a read asked again for its title stays the conversation on screen: what is written there after a reconnect to another gateway goes nowhere", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [], hasMore: false },
    });
    const answer = deferred<void>();
    let asks = 0;
    gateway.handlers["chat.history"] = async (params) => {
      if ((params as { sessionKey: string }).sessionKey !== KEY)
        return historyOf("Plan the garden")(params);
      asks += 1;
      if (asks === 1) {
        await answer.promise;
        return historyOf("Plan the garden")(params);
      }
      // Asked again in the row's session, it is still out when the connection ends.
      return new Promise(() => {});
    };
    const { client } = await openTask({ gateway });
    try {
      await until(() => client.state.connection.gatewayId === "gateway-test");
      client.openSession(KEY);
      await until(() => asks === 1);
      gateway.handlers["sessions.list"] = () => ({ sessions: [ROW_1110], hasMore: false });
      gateway.emit("sessions.changed", {
        sessionKey: KEY,
        reason: "create",
        ...ROW_1110,
        session: ROW_1110,
      });
      await until(() => shownIn(client) !== undefined);
      answer.resolve();
      await until(() => asks === 2);
      gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-x" });
      gateway.dropAll();
      await until(() => client.state.connection.gatewayId === "gateway-x", 4_000);
      client.sendMessage(KEY, "Written for the first gateway");
      await until(
        () =>
          client.state.transcripts[KEY]?.outbox[0]?.status === "failed" ||
          gateway.calls("chat.send").length > 0,
        4_000,
      );
      expect(gateway.calls("chat.send")).toEqual([]);
      expect(client.state.transcripts[KEY]?.outbox[0]?.gatewayId).toBe("gateway-test");
    } finally {
      client.stop();
    }
  });

  it("is not made from a read asked before the task's row moved to another revision", async () => {
    const first = { ...ROW_1110, lifecycleRevision: "rev-1" };
    const client = await readAcrossAMove(first, { ...first, lifecycleRevision: "rev-2" });
    try {
      expect(shownIn(client)).toBe("New task");
    } finally {
      client.stop();
    }
  });

  it("is not made from another gateway's history at the same address, and stays when that gateway is named late", async () => {
    const gateway = grantingGateway();
    let identity: string | null = "gateway-a";
    gateway.handlers["gateway.identity.get"] = () => {
      if (identity === null) throw new GatewayError({ code: "UNAVAILABLE", message: "not now" });
      return { deviceId: identity };
    };
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [ROW_1110], hasMore: false },
    });
    gateway.handlers["sessions.search"] = () => ({
      results: [{ sessionKey: KEY, messageId: "m1", role: "user", snippet: "Plan" }],
      sessions: [ROW_1110],
    });
    gateway.handlers["chat.history"] = historyOf("Plan the garden");
    const { client } = await openTask({ gateway });
    const kept = (client as unknown as { firstMessageTitles: Map<string, unknown> })
      .firstMessageTitles;
    try {
      client.openSession(KEY);
      await until(() => client.state.connection.gatewayId === "gateway-a");
      await until(() => shownIn(client) === "Plan the garden");
      // Another gateway, its name not read yet and its history held back: A's is still held.
      identity = null;
      const history = deferred<unknown>();
      gateway.handlers["chat.history"] = () => history.promise;
      const was = client.state.connection.connectedAt;
      gateway.dropAll();
      await until(
        () =>
          client.state.connection.connectedAt !== was && client.state.discovery.status === "ready",
      );
      // A's title gone from the cache, it isn't made again from A's history.
      kept.delete(KEY);
      expect((await client.searchMessages("plan", null)).titles[KEY]).not.toBe("Plan the garden");
      // B's own history titles it, and B's name, read late, leaves that title, the task closed.
      history.resolve(historyOf("Sort the photos")({ sessionKey: KEY }));
      await until(() => shownIn(client) === "Sort the photos");
      client.closeSession(KEY);
      identity = "gateway-b";
      await until(() => client.state.connection.gatewayId === "gateway-b", 3000);
      expect((await client.searchMessages("plan", null)).titles[KEY]).toBe("Sort the photos");
    } finally {
      client.stop();
    }
  });

  it("is not made from a read nothing tied to a session once the task's row names one", async () => {
    const gateway = grantingGateway();
    gateway.handlers["chat.history"] = historyOf("Plan the garden");
    const { client } = await openTask({ gateway });
    try {
      // Opened by its key alone, as search opens a task outside the list: no row, and the reply
      // names no session.
      client.openSession(KEY);
      await until(() => client.state.transcripts[KEY]?.status === "ready");
      const again = deferred<unknown>();
      gateway.handlers["chat.history"] = () => again.promise;
      gateway.handlers["sessions.list"] = () => ({ sessions: [ROW_1110], hasMore: false });
      gateway.emit("sessions.changed", {
        sessionKey: KEY,
        reason: "create",
        ...ROW_1110,
        session: ROW_1110,
      });
      await until(() => shownIn(client) !== undefined);
      await sleep(20);
      expect(shownIn(client)).toBe("New task");
      // The row's session is read again, and its own history titles it.
      again.resolve(historyOf("Water the beds")({ sessionKey: KEY }));
      await until(() => shownIn(client) === "Water the beds");
    } finally {
      client.stop();
    }
  });

  it("is made at once for a new task, from the sidebar or Start as new task, though history names no session", async () => {
    const gateway = grantingGateway();
    const SIDEBAR = "agent:main:dashboard:0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
    let created = SIDEBAR;
    let listed = false;
    gateway.handlers["sessions.create"] = () => ({
      key: created,
      sessionId: created === KEY ? ROW_1110.sessionId : "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
      runId: "run-create",
    });
    gateway.handlers["sessions.list"] = () => ({
      sessions: listed ? [ROW_1110] : [],
      hasMore: false,
    });
    const { client } = await openTask({ gateway });
    try {
      // New task in the sidebar: listed from the create answer, then its first message is sent.
      await client.newTask("main");
      client.openSession(SIDEBAR);
      await until(() => client.state.transcripts[SIDEBAR]?.status === "ready");
      client.sendMessage(SIDEBAR, "Plan the garden");
      expect(client.state.tasksByBot.main?.find((task) => task.key === SIDEBAR)?.title).toBe(
        "Plan the garden",
      );
      // Start as new task: created with its message, its row not listed yet.
      created = KEY;
      await client.createTask("main", "Sort the photos");
      await until(() => client.state.transcripts[KEY]?.status === "ready");
      listed = true;
      placeholderLands(gateway);
      await until(() => shownIn(client) !== undefined);
      expect(shownIn(client)).toBe("Sort the photos");
      await sleep(30);
      expect(shownIn(client)).toBe("Sort the photos");
    } finally {
      client.stop();
    }
  });

  it("is not made from a message left unsent in the session the task had before a reset", async () => {
    const gateway = grantingGateway();
    gateway.handlers["sessions.create"] = () => ({
      key: KEY,
      sessionId: ROW_1110.sessionId,
      runId: "run-create",
    });
    gateway.handlers["sessions.list"] = () => ({ sessions: [ROW_1110], hasMore: false });
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "no" });
    };
    const { client } = await openTask({ gateway });
    try {
      await client.createTask("main", "Plan the garden");
      placeholderLands(gateway);
      await until(() => client.state.transcripts[KEY]?.outbox[0]?.status === "failed");
      await until(() => shownIn(client) === "Plan the garden");
      // Reset on another device: another session under the key, with no history yet.
      changed(gateway, { ...ROW_1110, sessionId: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918" });
      const reads = gateway.calls("chat.history").length;
      client.reloadSession(KEY);
      await until(
        () =>
          gateway.calls("chat.history").length > reads &&
          client.state.transcripts[KEY]?.status === "ready",
      );
      await sleep(20);
      expect(client.state.transcripts[KEY]?.outbox[0]?.status).toBe("failed");
      expect(shownIn(client)).toBe("New task");
    } finally {
      client.stop();
    }
  });

  it("is not made from a message left unsent in an earlier session across a history retry", async () => {
    const gateway = grantingGateway();
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-a" });
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [ROW_1110], hasMore: false },
    });
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "refused" });
    };
    const { client } = await openTask({ gateway });
    const reset = { ...ROW_1110, sessionId: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918" };
    const empty = { messages: [], hasMore: false };
    try {
      client.openSession(KEY);
      await until(() => client.state.transcripts[KEY]?.status === "ready");
      const firstRead = deferred<never>();
      let reads = 0;
      gateway.handlers["chat.history"] = (params) => {
        if ((params as { sessionKey: string }).sessionKey !== KEY) return empty;
        return ++reads === 1 ? firstRead.promise : { ...empty, sessionId: reset.sessionId };
      };
      client.reloadSession(KEY);
      await until(() => reads === 1);
      client.sendMessage(KEY, "Plan the garden");
      await until(() => client.state.transcripts[KEY]?.outbox[0]?.status === "failed");
      changed(gateway, reset);
      firstRead.reject(new GatewayError({ code: "UNAVAILABLE", message: "retry" }));
      await client.historyReadsSettled(KEY);
      expect(reads).toBe(2);
      expect(shownIn(client)).toBe("New task");
    } finally {
      client.stop();
    }
  });

  it("is not made from a message left unsent on another gateway at the same address", async () => {
    const gateway = grantingGateway();
    let identity = "gateway-a";
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: identity });
    let row = ROW_1110;
    gateway.handlers["sessions.create"] = () => ({
      key: KEY,
      sessionId: ROW_1110.sessionId,
      runId: "run-create",
    });
    gateway.handlers["sessions.list"] = () => ({ sessions: [row], hasMore: false });
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [row], hasMore: false },
    });
    gateway.handlers["chat.send"] = () => {
      throw new GatewayError({ code: "INVALID_REQUEST", message: "no" });
    };
    const { client } = await openTask({ gateway });
    try {
      await until(() => client.state.connection.gatewayId === "gateway-a");
      await client.createTask("main", "Plan the garden");
      placeholderLands(gateway);
      await until(() => client.state.transcripts[KEY]?.outbox[0]?.status === "failed");
      await until(() => shownIn(client) === "Plan the garden");
      // B has a task under the same key in a session of its own, with no history yet.
      identity = "gateway-b";
      row = { ...ROW_1110, sessionId: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918" };
      const was = client.state.connection.connectedAt;
      const reads = gateway.calls("chat.history").length;
      gateway.dropAll();
      await until(
        () =>
          client.state.connection.connectedAt !== was &&
          client.state.connection.gatewayId === "gateway-b" &&
          gateway.calls("chat.history").length > reads &&
          client.state.transcripts[KEY]?.status === "ready",
      );
      await sleep(20);
      expect(client.state.transcripts[KEY]?.outbox[0]?.status).toBe("failed");
      expect(shownIn(client)).toBe("New task");
    } finally {
      client.stop();
    }
  });

  /** A task titled from its history on the first connection, then closed. */
  const titledThenClosed = async (identity: { get: () => unknown }) => {
    const gateway = grantingGateway();
    gateway.handlers["gateway.identity.get"] = () => identity.get();
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [ROW_1110], hasMore: false },
    });
    gateway.handlers["sessions.search"] = () => ({
      results: [{ sessionKey: KEY, messageId: "m1", role: "user", snippet: "Plan" }],
      sessions: [ROW_1110],
    });
    gateway.handlers["chat.history"] = historyOf("Plan the garden");
    const { client } = await openTask({ gateway });
    client.openSession(KEY);
    await until(() => shownIn(client) === "Plan the garden");
    client.closeSession(KEY);
    return { client, gateway };
  };
  const searchTitle = async (client: Awaited<ReturnType<typeof titledThenClosed>>["client"]) =>
    (await client.searchMessages("plan", null)).titles[KEY];

  it("is no search title from an earlier connection until this one confirms the same gateway", async () => {
    const identity: { get: () => unknown } = { get: () => ({ deviceId: "gateway-a" }) };
    const { client, gateway } = await titledThenClosed(identity);
    try {
      await until(() => client.state.connection.gatewayId === "gateway-a");
      const named = deferred<unknown>();
      identity.get = () => named.promise;
      const was = client.state.connection.connectedAt;
      gateway.dropAll();
      await until(
        () =>
          client.state.connection.connectedAt !== was &&
          client.state.connection.status === "connected",
      );
      expect(await searchTitle(client)).not.toBe("Plan the garden");
      named.resolve({ deviceId: "gateway-a" });
      await until(() => client.state.connection.gatewayId === "gateway-a");
      expect(await searchTitle(client)).toBe("Plan the garden");
      expect(shownIn(client)).toBe("Plan the garden");
    } finally {
      client.stop();
    }
  });

  it("republishes an open task's title when a same-gateway reconnect rereads the same first message before identity is confirmed", async () => {
    const gateway = grantingGateway();
    gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-a" });
    gateway.handlers["sessions.subscribe"] = () => ({
      subscribed: true,
      list: { sessions: [ROW_1110], hasMore: false },
    });
    let reads = 0;
    gateway.handlers["chat.history"] = (params) => {
      if ((params as { sessionKey: string }).sessionKey !== KEY)
        return { messages: [], hasMore: false };
      reads += 1;
      return {
        sessionId: ROW_1110.sessionId,
        messages: [{ role: "user", content: "Plan the garden", timestamp: 1 }],
        hasMore: false,
      };
    };
    const { client } = await openTask({ gateway });
    try {
      client.openSession(KEY);
      await until(() => shownIn(client) === "Plan the garden");
      let identities = 0;
      const confirmation = deferred<unknown>();
      gateway.handlers["gateway.identity.get"] = () => {
        if (++identities === 1) throw new GatewayError({ code: "UNAVAILABLE", message: "retry" });
        return confirmation.promise;
      };
      gateway.dropAll();
      await until(() => reads === 2);
      await client.historyReadsSettled(KEY);
      expect(client.state.connection.gatewayId).toBeNull();
      const before = shownIn(client);
      confirmation.resolve({ deviceId: "gateway-a" });
      await until(() => client.state.connection.gatewayId === "gateway-a");
      expect([before, shownIn(client)]).toEqual(["Plan the garden", "Plan the garden"]);
    } finally {
      client.stop();
    }
  });

  it.each(["before", "after"])(
    "keeps a refused first message's title when the same gateway reconnects and is confirmed %s the history read",
    async (order) => {
      const gateway = grantingGateway();
      gateway.handlers["gateway.identity.get"] = () => ({ deviceId: "gateway-a" });
      gateway.handlers["sessions.subscribe"] = () => ({
        subscribed: true,
        list: { sessions: [ROW_1110], hasMore: false },
      });
      gateway.handlers["chat.send"] = () => {
        throw new GatewayError({ code: "INVALID_REQUEST", message: "refused" });
      };
      const empty = { sessionId: ROW_1110.sessionId, messages: [], hasMore: false };
      gateway.handlers["chat.history"] = () => empty;
      const { client } = await openTask({ gateway });
      try {
        client.openSession(KEY);
        await until(
          () =>
            client.state.transcripts[KEY]?.status === "ready" &&
            client.state.connection.gatewayId === "gateway-a",
        );
        client.sendMessage(KEY, "Plan the garden");
        await until(() => client.state.transcripts[KEY]?.outbox[0]?.status === "failed");
        expect(shownIn(client)).toBe("Plan the garden");

        // The read and the identity answer in the order asked for: a first identity read that fails
        // is asked again after the history is read.
        const read = deferred<unknown>();
        const named = deferred<unknown>();
        let reads = 0;
        gateway.handlers["chat.history"] = (params) => {
          if ((params as { sessionKey: string }).sessionKey !== KEY) return empty;
          reads += 1;
          return read.promise;
        };
        let identities = 0;
        gateway.handlers["gateway.identity.get"] = () => {
          if (order === "before") return { deviceId: "gateway-a" };
          if (++identities === 1) throw new GatewayError({ code: "UNAVAILABLE", message: "retry" });
          return named.promise;
        };
        const was = client.state.connection.connectedAt;
        gateway.dropAll();
        await until(() => client.state.connection.connectedAt !== was && reads > 0);
        if (order === "before") await until(() => client.state.connection.gatewayId !== null);
        read.resolve(empty);
        await client.historyReadsSettled(KEY);
        named.resolve({ deviceId: "gateway-a" });
        await until(() => client.state.connection.gatewayId === "gateway-a");
        // Read again once it is named, as the task's next read is.
        client.reloadSession(KEY);
        await client.historyReadsSettled(KEY);
        expect(client.state.transcripts[KEY]?.outbox[0]?.status).toBe("failed");
        expect(shownIn(client)).toBe("Plan the garden");
      } finally {
        client.stop();
      }
    },
  );

  it("is no search title from a connection never confirmed, once another confirms its gateway", async () => {
    const identity: { get: () => unknown } = {
      get: () => {
        throw new GatewayError({ code: "UNAVAILABLE", message: "not now" });
      },
    };
    const { client, gateway } = await titledThenClosed(identity);
    try {
      identity.get = () => ({ deviceId: "gateway-b" });
      const was = client.state.connection.connectedAt;
      gateway.dropAll();
      await until(
        () =>
          client.state.connection.connectedAt !== was &&
          client.state.connection.gatewayId === "gateway-b",
      );
      expect(await searchTitle(client)).not.toBe("Plan the garden");
    } finally {
      client.stop();
    }
  });

  it("is not an archived row's in another session under the key", async () => {
    const gateway = grantingGateway();
    let archived = ROW_1110;
    gateway.handlers["sessions.list"] = (params) =>
      (params as { archived?: unknown }).archived === true
        ? { sessions: [{ ...archived, archived: true, archivedAt: 5 }], hasMore: false }
        : { sessions: [], hasMore: false };
    const { client } = await openTask({ gateway });
    try {
      keep(client, KEY, "Plan the garden", ROW_1110.sessionId);
      expect((await client.listArchived("main")).tasks.map((task) => task.title)).toEqual([
        "Plan the garden",
      ]);
      archived = { ...ROW_1110, sessionId: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918" };
      expect((await client.listArchived("main")).tasks.map((task) => task.title)).toEqual([
        "New task",
      ]);
    } finally {
      client.stop();
    }
  });

  it("is not a search hit's in another session when the hit's row leaves its session out", async () => {
    const gateway = grantingGateway();
    const { sessionId: _, ...unsessioned } = ROW_1110;
    gateway.handlers["sessions.search"] = () => ({
      results: [
        {
          sessionKey: KEY,
          sessionId: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918",
          messageId: "m1",
          role: "assistant",
          snippet: "A plan.",
        },
      ],
      sessions: [unsessioned],
    });
    const { client } = await openTask({ gateway });
    try {
      keep(client, KEY, "Plan the garden", ROW_1110.sessionId);
      expect((await client.searchMessages("plan", null)).titles[KEY]).not.toBe("Plan the garden");
    } finally {
      client.stop();
    }
  });

  it("is the session's its history was read in, for a task outside the list too", async () => {
    const gateway = grantingGateway();
    gateway.handlers["chat.history"] = historyOf("Plan the garden", false, ROW_1110.sessionId);
    let hit = ROW_1110;
    gateway.handlers["sessions.search"] = () => ({
      results: [{ sessionKey: KEY, messageId: "m1", role: "assistant", snippet: "A plan." }],
      sessions: [hit],
    });
    const { client } = await openTask({ gateway });
    try {
      client.openSession(KEY);
      await until(() => client.state.transcripts[KEY]?.status === "ready");
      expect((await client.searchMessages("plan", null)).titles[KEY]).toBe("Plan the garden");
      hit = { ...ROW_1110, sessionId: "7e6d5c4b-3a29-4180-9f7e-6d5c4b3a2918" };
      expect((await client.searchMessages("plan", null)).titles[KEY]).not.toBe("Plan the garden");
    } finally {
      client.stop();
    }
  });

  it("keeps at most its bound, the oldest let go", async () => {
    const { client } = await openTask();
    const note = (key: string, text: string) =>
      (
        client as unknown as {
          keepFirstMessage(key: string, text: string, from: string | null): boolean;
        }
      ).keepFirstMessage(key, text, null);
    const kept = (client as unknown as { firstMessageTitles: Map<string, { title: string }> })
      .firstMessageTitles;
    try {
      for (let n = 0; n <= MAX_FIRST_MESSAGE_TITLES; n += 1)
        note(`agent:main:dashboard:${n}`, `Message ${n}`);
      expect(kept.size).toBe(MAX_FIRST_MESSAGE_TITLES);
      expect(kept.has("agent:main:dashboard:0")).toBe(false);
      expect(kept.get(`agent:main:dashboard:${MAX_FIRST_MESSAGE_TITLES}`)?.title).toBe(
        `Message ${MAX_FIRST_MESSAGE_TITLES}`,
      );
      // The floor: a few words, never past its bound.
      note("agent:main:dashboard:long", `Plan the trip ${"x".repeat(400)}`);
      expect(kept.get("agent:main:dashboard:long")!.title).toBe("Plan the trip");
      expect(kept.size).toBe(MAX_FIRST_MESSAGE_TITLES);
    } finally {
      client.stop();
    }
  });
});
