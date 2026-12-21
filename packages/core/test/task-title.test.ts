// A task the gateway could not title gets a placeholder name of its own making (#741): one
// adjective and one crustacean, in `displayName`, which the gateway's derived title then repeats.
// Rows and events here are each version's, as a development gateway sent them, with made-up keys.

import { describe, expect, it } from "vitest";
import { groupTasks, isPlaceholderName, mapSessionRow, taskTitle } from "../src/mapping.ts";
import { readMessageSearch } from "../src/search.ts";
import { mapArchivedRow } from "../src/task-actions.ts";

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
