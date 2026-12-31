// The record of apps (`apps/apps.ts`): what an app keeps and refuses, that a write lands whole or
// not at all, that nothing a person kept is lost by a new version, and what goes with what.
import { randomUUID } from "node:crypto";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  APP_BOT_MOVING,
  APP_ENTRY_CHANGED,
  APP_ENTRY_REMOVED,
  APP_ENTRY_THERE,
  APP_GONE,
  APP_NOT_HERE,
  APP_NOT_ITS_BOT,
  APP_PAGE_KEPT,
  APP_READ_ONLY,
  APP_RECORDS_FULL,
  APP_SOURCE_BAD,
  APP_UNDO_GONE,
  APP_UPDATE_BAD,
  APP_VALUES_BAD,
  APP_VERSION_GONE,
  APP_VERSION_NOT_PROPOSED,
  APP_WRITE_BAD,
  APPS_FULL,
  APPS_FULL_REMOVED,
} from "../src/apps/apps.ts";
import { APP_KEY_BAD, APP_RECORD_LARGE } from "../src/apps/shape.ts";
import { APPS_MIGRATION } from "../src/schema.ts";
import {
  APP_ICONS,
  MAX_APP_CHANGES,
  MAX_APP_OPS,
  MAX_APP_RECORD_BYTES,
  MAX_APP_RECORDS,
  MAX_APP_SOURCE_BYTES,
  MAX_APP_VERSIONS,
  MAX_APPS,
  type AppChangesRead,
  type AppExport,
  type AppRecord,
} from "../src/wire/frames.ts";
import { MAX_CLIENT_FRAME_BYTES } from "../src/wire/protocol.ts";
import { appSetUp, JSX, OWNER, SETS, type AppSetUp } from "./app-record.ts";
import { addPerson, recordAt } from "./helpers.ts";

const add = (id: string, values: Record<string, unknown> = {}) => ({
  ...{ op: "add", id, collection: "sets" },
  values: { exercise: "Squat", ...values },
});
const set = (id: string, given: Record<string, unknown>, was: Record<string, unknown>) => ({
  ...{ op: "update", id, set: given, was },
});
const revise = (s: AppSetUp, appId: string, more: Record<string, unknown> = {}) =>
  s.send("app.revise", { botId: "pip", appId, kind: "jsx", source: JSX, note: "New.", ...more });

describe("an app", () => {
  it("#6634: saving and restoring wait only for the app's own bot to finish moving", async () => {
    const s = await appSetUp();
    const appId = s.make();
    const moving = s.record().movingBots;
    moving.add("pip");
    expect(s.send("app.save", { appId }).error).toBe(APP_BOT_MOVING);
    s.ok("app.remove", { appId });
    expect(s.send("app.restore", { appId }).error).toBe(APP_BOT_MOVING);
    moving.delete("pip");
    moving.add("june");
    s.ok("app.restore", { appId });
    s.ok("app.save", { appId });
  });

  it("#6634: is made in a chat of its bot, and the shell and app.get carry it", async () => {
    const s = await appSetUp();
    const id = s.make({ name: "  Lifts " });
    const summary = {
      ...{ id, botId: "pip", name: "Lifts", icon: "dumbbell", tint: "green", saved: false },
      ...{ taskId: s.taskId, pinnedAt: null, openedAt: null, version: 1, proposed: null },
      ...{ changed: 0, updatedAt: s.clock.now },
    };
    expect(s.shell().apps).toEqual([summary]);
    expect(s.get(id)).toEqual({
      ...summary,
      ...{ collections: [SETS], recordCount: 0, access: [] },
      versions: [
        {
          ...{ n: 1, note: "", madeAt: s.clock.now, state: "used", current: true },
          madeBy: { kind: "bot", botId: "pip", name: "Pip" },
        },
      ],
    });
  });

  it("#6634: is refused with words for a bad name, look, source or place", async () => {
    const s = await appSetUp();
    const good = {
      ...{ botId: "pip", taskId: s.taskId, name: "Lifts", icon: "dumbbell", tint: "green" },
      ...{ collections: [SETS], kind: "jsx", source: JSX },
    };
    for (const bad of [
      { name: "" },
      { name: "a\nb" },
      { name: "a".repeat(61) },
      { icon: "skull" },
      { tint: "red" },
    ])
      expect(s.send("app.make", { ...good, ...bad }).status, JSON.stringify(bad)).toBe("refused");
    for (const bad of [
      { source: " " },
      { source: "é".repeat(MAX_APP_SOURCE_BYTES / 2 + 1) },
      { kind: "tsx" },
    ])
      expect(s.send("app.make", { ...good, ...bad }).error).toBe(APP_SOURCE_BAD);
    for (const bad of [{ botId: "june" }, { botId: "nobody" }, { taskId: "none" }])
      expect(s.send("app.make", { ...good, ...bad }).error).toBe(APP_NOT_HERE);
    expect(s.shell().apps).toEqual([]);
  });

  it("#6634: is saved, renamed, pinned and opened", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.ok("app.save", { appId });
    s.ok("app.rename", { appId, name: "Training", icon: APP_ICONS[1] });
    s.ok("app.pin", { appId, pinned: true });
    const pinnedAt = s.clock.now;
    s.ok("app.opened", { appId });
    expect(s.get(appId)).toMatchObject({
      ...{ saved: true, name: "Training", icon: APP_ICONS[1], tint: "green", pinnedAt },
      openedAt: s.clock.now,
    });
    s.ok("app.pin", { appId, pinned: false });
    expect(s.get(appId).pinnedAt).toBeNull();
  });

  it("#7130: Restore acts only on the deletion shown and still takes an older client’s request", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.ok("app.remove", { appId });
    const removedAt = s.clock.now;
    s.ok("app.restore", { appId });
    s.ok("app.rename", { appId, name: "Bills" });
    s.add(appId, "new");
    s.ok("app.remove", { appId });
    const latest = s.clock.now;
    expect(s.send("app.restore", { appId, removedAt }).status).toBe("refused");
    expect(s.read("apps.removed", {})).toMatchObject({
      apps: [{ name: "Bills", removedAt: latest, recordCount: 1 }],
    });
    s.ok("app.restore", { appId, removedAt: latest });
    expect(s.records(appId).records[0]!.id).toBe("new");
  });

  it("#6634: an earlier confirmation cannot purge an app removed again with new entries", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.ok("app.remove", { appId });
    const removedAt = s.clock.now;
    s.ok("app.restore", { appId });
    s.add(appId, "new");
    s.ok("app.remove", { appId });
    expect(s.send("app.purge", { appId, removedAt }).status).toBe("refused");
    expect(s.send("app.purge", { appId }).status).toBe("refused");
    s.ok("app.restore", { appId });
    expect(s.records(appId).records[0]!.id).toBe("new");
  });

  it("#6634: comes back from its removal with all it had, until it is deleted for good", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a");
    s.ok("app.remove", { appId });
    const removedAt = s.clock.now;
    expect(s.shell().apps).toEqual([]);
    for (const kind of ["app.get", "app.records", "app.source", "app.export", "app.activity"])
      expect(s.answer(kind, { appId })).toEqual({ refused: APP_GONE });
    expect(s.write(appId, add("b")).error).toBe(APP_GONE);
    expect(s.read("apps.removed", {})).toMatchObject({
      apps: [{ id: appId, removedAt, purgedAt: removedAt + 30 * 86_400_000, recordCount: 1 }],
    });

    s.ok("app.restore", { appId });
    expect(s.records(appId).records).toHaveLength(1);
    expect(s.send("app.purge", { appId }).error).toBe(APP_GONE);

    s.ok("app.remove", { appId });
    s.ok("app.purge", { appId, removedAt: s.clock.now });
    expect(s.read("apps.removed", {})).toEqual({ apps: [] });
    for (const table of ["app_versions", "app_records", "app_changes", "app_access"])
      expect(s.db.prepare(`SELECT * FROM ${table}`).all(), table).toEqual([]);
  });

  it("#6634: is one of at most 100, and says when removed ones hold the places", async () => {
    const s = await appSetUp();
    const first = s.make();
    s.db.exec(
      `WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ${MAX_APPS})
       INSERT INTO apps (id, bot_id, name, icon, tint, saved, collections_json, version, updated_at)
       SELECT 'x' || i, 'pip', 'X', 'box', 'blue', 1, '[]', 1, 0 FROM n`,
    );
    const more = { botId: "pip", taskId: s.taskId, name: "X", icon: "box", tint: "blue" };
    const made = () => s.send("app.make", { ...more, kind: "html", source: "<p>" }).error;
    expect(made()).toBe(APPS_FULL);
    s.ok("app.remove", { appId: first });
    const removedAt = s.clock.now;
    expect(made()).toBe(APPS_FULL_REMOVED);
    s.ok("app.purge", { appId: first, removedAt });
    expect(made()).toBeNull();
  });
});

describe("a write", () => {
  it("#6634: adds, updates and removes records, and counts each change", async () => {
    const s = await appSetUp();
    const appId = s.make();
    expect(s.write(appId, add("a", { weight: 80 }), add("b")).error).toBeNull();
    const madeAt = s.clock.now;
    s.write(appId, set("a", { weight: 82.5 }, { weight: 80 }));
    s.write(appId, { op: "remove", id: "b", revision: 1 });
    const you = { kind: "person", you: true };
    const empty = { reps: null, done: null, day: null, at: null, side: null };
    expect(s.records(appId)).toEqual({
      records: [
        {
          ...{ id: "a", collection: "sets", revision: 2 },
          values: { exercise: "Squat", weight: 82.5, ...empty },
          ...{ createdAt: madeAt, createdBy: you, updatedAt: madeAt + 1, updatedBy: you },
        },
      ],
      ...{ next: null, changed: 4 },
    });
    expect(s.get(appId)).toMatchObject({ changed: 4, recordCount: 1 });
  });

  it("#6634: adding with blank optional numbers and dates uses their defaults, unlike null", async () => {
    const s = await appSetUp();
    const fields = [
      ...SETS.fields,
      { key: "rest", label: "Rest", type: "number", default: 90 },
      { key: "start", label: "Start", type: "date", default: "2024-02-29" },
    ];
    const appId = s.make({ collections: [{ ...SETS, fields }] });
    s.add(appId, "a", { rest: "", start: "", day: "", weight: "" });
    s.add(appId, "b", { rest: null, start: null });
    expect(s.records(appId).records.map(({ values }) => values)).toMatchObject([
      { rest: 90, start: "2024-02-29", weight: null, day: null },
      { rest: null, start: null },
    ]);
    expect(s.write(appId, set("a", { rest: "" }, { rest: 90 })).error).toBe(
      "Rest must be a number.",
    );
  });

  it("#7317: an update from the wrong list leaves both lists and their history alone", async () => {
    const s = await appSetUp();
    const fields = [{ key: "note", type: "text", label: "Note" }];
    const appId = s.make({
      collections: [
        { key: "walks", label: "Walks", one: "walk", fields },
        { key: "meals", label: "Meals", one: "meal", fields },
      ],
    });
    const walk = { op: "add", id: "a", collection: "walks", values: { note: "early" } };
    const meal = { ...walk, id: "b", collection: "meals" };
    expect(s.write(appId, walk).error).toBeNull();
    const before = [s.records(appId), s.activity(appId), s.get(appId)];
    const edit = set("a", { note: "later" }, walk.values);
    for (const collection of ["meals", "absent", null]) {
      expect(s.write(appId, meal, { ...edit, collection }).error).toBe(
        "That entry belongs to another list.",
      );
      expect([s.records(appId), s.activity(appId), s.get(appId)]).toEqual(before);
    }
    expect(s.write(appId, { ...edit, collection: "walks" }).error).toBeNull();
    expect(s.write(appId, set("a", walk.values, edit.set)).error).toBeNull();
    expect(s.records(appId).records[0]).toMatchObject({ values: walk.values, revision: 3 });
  });

  it("#6634: lands whole or not at all", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { weight: 80 });
    const before = [s.records(appId), s.activity(appId), s.get(appId)];
    for (const bad of [
      add("c", { weight: "80" }),
      add("a", { weight: 1 }),
      set("a", { weight: 1 }, { weight: 2 }),
      set("gone", { weight: 1 }, { weight: 2 }),
      { op: "remove", id: "a", revision: 9 },
      { op: "burn", id: "a" },
      null,
    ])
      expect(s.write(appId, add("b"), bad as never).status, JSON.stringify(bad)).toBe("refused");
    expect([s.records(appId), s.activity(appId), s.get(appId)]).toEqual(before);
  });

  it("#6634: sees in each of its changes what those before it left", async () => {
    const s = await appSetUp();
    const appId = s.make();
    const { error } = s.write(
      appId,
      add("a", { weight: 1 }),
      set("a", { weight: 2 }, { weight: 1 }),
      { op: "remove", id: "a", revision: 2 },
      add("b"),
    );
    expect(error).toBeNull();
    expect(s.records(appId).records.map(({ id }) => id)).toEqual(["b"]);
    expect(s.write(appId, { op: "remove", id: "b", revision: 1 }, add("b")).error).toBe(
      APP_ENTRY_REMOVED,
    );
  });

  it("#6634: sent twice under one command id lands once, and is given its first answer again", async () => {
    const s = await appSetUp();
    const appId = s.make();
    const payload = { appId, ops: [add("a", { weight: 80 })] };
    const first = s.send("app.write", payload, "one");
    expect(s.send("app.write", payload, "one")).toEqual(first);
    expect(s.get(appId)).toMatchObject({ changed: 1, recordCount: 1 });
    const refused = s.send("app.write", { appId, ops: [add("a")] }, "two");
    s.write(appId, { op: "remove", id: "a", revision: 1 });
    expect(s.send("app.write", { appId, ops: [add("a")] }, "two")).toEqual(refused);
  });

  it("#6634: that adds the same entry again under another id is the same entry, and another one is refused", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { weight: 80 });
    expect(s.write(appId, add("a", { weight: 80 })).error).toBeNull();
    expect(s.get(appId)).toMatchObject({ changed: 1, recordCount: 1 });
    expect(s.write(appId, add("a", { weight: 90 }))).toMatchObject({
      ...{ error: APP_ENTRY_THERE, refusedFor: "a", refusedKind: "app-record-changed" },
    });
    s.write(appId, { op: "remove", id: "a", revision: 1 });
    expect(s.write(appId, add("a", { weight: 80 })).error).toBe(APP_ENTRY_REMOVED);
  });

  it("#6634: merges two writers on different fields and refuses the second on the same one", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { weight: 80, reps: 5 });
    s.write(appId, set("a", { weight: 85 }, { weight: 80 }));
    expect(s.write(appId, set("a", { reps: 6 }, { reps: 5 })).error).toBeNull();
    expect(s.write(appId, set("a", { weight: 90 }, { weight: 80 }))).toMatchObject({
      ...{ status: "refused", refusedFor: "a", refusedKind: "app-record-changed" },
      error: "Weight was changed since. Look at it again.",
    });
    // Both set the same value: nothing is lost, and nothing changes.
    expect(s.write(appId, set("a", { weight: 85 }, { weight: 80 })).error).toBeNull();
    const [record] = s.records(appId).records;
    expect(record).toMatchObject({ values: { weight: 85, reps: 6 }, revision: 3 });
    expect(s.get(appId).changed).toBe(3);
  });

  it("#6634: refuses to remove an entry someone just changed", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a");
    s.write(appId, set("a", { reps: 5 }, { reps: null }));
    const remove = (revision: unknown) => s.write(appId, { op: "remove", id: "a", revision });
    expect(remove(1)).toMatchObject({
      ...{ error: APP_ENTRY_CHANGED, refusedFor: "a", refusedKind: "app-record-changed" },
    });
    expect(remove(undefined).error).toBe(APP_ENTRY_CHANGED);
    expect(remove(2).error).toBeNull();
    expect(remove(2).error).toBe(APP_ENTRY_REMOVED);
  });

  it("#6634: takes only values its fields can hold", async () => {
    const s = await appSetUp();
    const appId = s.make();
    const good: Record<string, unknown[]> = {
      exercise: ["Sq\nuat", "x".repeat(4000)],
      weight: [0, -0, 1.5, -3, null],
      done: [true, false, null],
      day: ["2024-02-29", "1999-12-31", null],
      at: [0, 1_700_000_000_000, null],
      side: ["Left", null],
    };
    const bad: Record<string, unknown[]> = {
      exercise: ["", "  ", null, 5, "x".repeat(4001), "a\u0000b", ["x"]],
      weight: [NaN, Infinity, -Infinity, "80", true, {}],
      done: ["true", 1],
      day: ["2023-02-29", "2024-13-01", "2024-1-1", "2024-02-30T00:00", 20240101, "0000-00-00"],
      at: [1.5, "2024-01-01", 9e15, NaN],
      side: ["left", "Up", 1],
      colour: ["red"],
      __proto__x: [1],
      constructor: [1],
    };
    let n = 0;
    for (const [key, values] of Object.entries(good))
      for (const value of values)
        expect(
          s.write(appId, add(`g${++n}`, { [key]: value })).error,
          `${key} ${value}`,
        ).toBeNull();
    const count = s.get(appId).recordCount;
    for (const [key, values] of Object.entries(bad))
      for (const value of values) {
        const { error } = s.write(appId, add(`b${++n}`, { [key]: value }));
        expect(error, `${key} ${String(value)}`).not.toBeNull();
      }
    expect(s.get(appId).recordCount).toBe(count);
    expect(s.write(appId, { ...add("c"), values: JSON.parse('{"__proto__":1}') }).status).toBe(
      "refused",
    );
    expect(s.write(appId, { ...add("c"), values: { weight: 1 } }).error).toBe(
      "Exercise is needed.",
    );
    expect(s.write(appId, set("g1", { exercise: null }, { exercise: "Sq\nuat" })).error).toBe(
      "Exercise is needed.",
    );
  });

  it("#6634: is refused past its limits, and when it isn't one", async () => {
    const s = await appSetUp();
    const text = (key: string) => ({ key, label: key, type: "text" });
    const wide = { ...SETS, fields: [...SETS.fields, ...["n1", "n2", "n3", "n4"].map(text)] };
    const appId = s.make({ collections: [wide] });
    const many = (n: number) => Array.from({ length: n }, (_, i) => add(`m${i}`));
    expect(s.send("app.write", { appId, ops: many(MAX_APP_OPS + 1) }).error).toBe(APP_WRITE_BAD);
    for (const ops of [[], "x", undefined, {}, [{ op: "add" }], [add("no spaces")], [add("")]])
      expect(s.send("app.write", { appId, ops }).error).toBe(APP_WRITE_BAD);
    expect(s.send("app.write", { appId, ops: many(MAX_APP_OPS) }).error).toBeNull();
    const long = "é".repeat(2100);
    const large = { n1: long, n2: long, n3: long, n4: long };
    expect(s.write(appId, add("big", large)).error).toBe(APP_RECORD_LARGE);
    expect(s.write(appId, { op: "update", id: "m1", set: { reps: 1 }, was: {} }).error).toBe(
      APP_UPDATE_BAD,
    );
    expect(s.write(appId, set("m1", {}, {})).error).toBe(APP_UPDATE_BAD);
    s.db.prepare("UPDATE apps SET record_count = ?").run(MAX_APP_RECORDS);
    expect(s.write(appId, add("one-more")).error).toBe(APP_RECORDS_FULL);
    expect(
      s.write(appId, { op: "remove", id: "m0", revision: 1 }, add("one-more")).error,
    ).toBeNull();
  });

  it("#6634: a full write fits one client frame with escaped text in both set and was", async () => {
    const s = await appSetUp();
    const fields = ["exercise", "b", "c"].map((key) => ({ key, label: key, type: "text" }));
    const appId = s.make({ collections: [{ ...SETS, fields }] });
    const full = (value: string) => {
      const values = { exercise: value.repeat(4000), b: value.repeat(4000), c: "" };
      values.c = "x".repeat(MAX_APP_RECORD_BYTES - Buffer.byteLength(JSON.stringify(values)));
      return values;
    };
    const was = full('"');
    const values = full("\\");
    const ids = Array.from({ length: MAX_APP_OPS }, (_, i) => String(i).padStart(64, "0"));
    const ops = ids.map((id) => set(id, values, was));
    const frame = { t: "command", id: appId, kind: "app.write", payload: { appId, ops } };
    expect(Buffer.byteLength(JSON.stringify(frame))).toBeLessThan(MAX_CLIENT_FRAME_BYTES);
    s.ok("app.write", { appId, ops: ids.map((id) => add(id, was)) });
    s.ok("app.write", frame.payload);
    expect(s.write(appId, add("large", { ...values, c: values.c + "x" })).error).toBe(
      APP_RECORD_LARGE,
    );
  });

  it("#6634: leaves no value in an event, a receipt or a refusal", async () => {
    const s = await appSetUp();
    const appId = s.make();
    const secret = "Zanzibar";
    s.add(appId, "a", { exercise: secret });
    s.write(appId, set("a", { exercise: `${secret} two` }, { exercise: secret }));
    s.write(appId, set("a", { exercise: `${secret} three` }, { exercise: secret }));
    s.write(appId, add("b", { side: secret }));
    s.write(appId, add("c", { day: secret }));
    s.write(appId, add("a", { exercise: secret }));
    s.ok("app.undo", { appId, change: 2 });
    const pageId = s.ok("app.save-page", {
      ...{ taskId: s.taskId, fileId: s.page(), source: `<p>${secret}</p>` },
      values: [["k", secret]],
    });
    s.ok("app.values.set", { appId: pageId, was: [["k", secret]], set: [["k", `${secret} four`]] });
    s.send("app.values.set", { appId: pageId, was: [], set: [[secret]] });
    for (const table of ["events", "receipts", "effects"])
      expect(JSON.stringify(s.db.prepare(`SELECT * FROM ${table}`).all()), table).not.toContain(
        secret,
      );
    expect(JSON.stringify(s.shell())).not.toContain(secret);
  });
});

describe("a version", () => {
  it("#6634: of an app nobody saved is used at once, and of a saved one waits for a person", async () => {
    const s = await appSetUp();
    const appId = s.make();
    expect(revise(s, appId).error).toBeNull();
    expect(s.get(appId)).toMatchObject({ version: 2, proposed: null });
    s.ok("app.save", { appId });
    revise(s, appId, { note: "Third." });
    expect(s.get(appId)).toMatchObject({ version: 2, proposed: 3 });
    // A second proposal takes the first one's place.
    revise(s, appId, { note: "Fourth." });
    const states = () => s.get(appId).versions.map(({ n, state }) => [n, state]);
    expect(states()).toEqual([
      [4, "proposed"],
      [3, "set-aside"],
      [2, "used"],
      [1, "used"],
    ]);
    expect(s.send("app.version.use", { appId, n: 3 }).error).toBe(APP_VERSION_NOT_PROPOSED);
    expect(s.get(appId)).toMatchObject({ version: 2, proposed: 4 });
    expect(s.send("app.version.setAside", { appId, n: 2 }).error).toBe(APP_VERSION_NOT_PROPOSED);
    s.ok("app.version.setAside", { appId, n: 4 });
    expect(s.get(appId)).toMatchObject({ version: 2, proposed: null });
    expect(s.send("app.version.use", { appId, n: 4 }).error).toBe(APP_VERSION_NOT_PROPOSED);
    expect(s.get(appId)).toMatchObject({ version: 2, proposed: null });
    s.ok("app.version.use", { appId, n: 1 });
    expect(s.get(appId)).toMatchObject({ version: 1, proposed: null });
    expect(s.send("app.version.use", { appId, n: 9 }).error).toBe(APP_VERSION_GONE);
  });

  it("#6634: adds to the shape once it is used, and older entries read its defaults", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { weight: 80 });
    s.ok("app.save", { appId });
    const adds = [
      {
        key: "sets",
        fields: [
          { key: "unit", label: "Unit", type: "choice", options: ["kg", "lb"], default: "kg" },
          { key: "effort", label: "Effort", type: "number", required: true, default: 7 },
          { key: "note", label: "Note", type: "text" },
        ],
      },
      { key: "days", label: "Days", one: "day", fields: [{ key: "d", label: "D", type: "date" }] },
    ];
    expect(revise(s, appId, { adds }).error).toBeNull();
    expect(s.get(appId).collections).toEqual([SETS]);
    // What it would add can be read before it is used.
    const source = (n: number) =>
      s.read<{ collections: { key: string }[] }>("app.source", { appId, n });
    expect(source(2).collections.map(({ key }) => key)).toEqual(["sets", "days"]);
    s.ok("app.version.use", { appId, n: 2 });
    expect(s.records(appId).records[0]!.values).toMatchObject({
      ...{ weight: 80, unit: "kg", effort: 7, note: null },
    });
    expect(s.write(appId, add("b", { effort: null })).error).toBe("Effort is needed.");
    s.add(appId, "c", { unit: "lb" });

    // The version before leaves the records and the shape as they are.
    const before = s.records(appId);
    s.ok("app.version.use", { appId, n: 1 });
    expect(s.records(appId)).toEqual(before);
    expect(s.get(appId).collections.map(({ key }) => key)).toEqual(["sets", "days"]);
    // A page from before the field writes an entry without it.
    s.add(appId, "d");
    expect(s.records(appId).records.at(-1)!.values).toMatchObject({ unit: "kg", effort: 7 });
  });

  it("#6634: renaming a required field or widening a required choice keeps it required", async () => {
    const s = await appSetUp();
    const side = { key: "side", type: "choice", label: "Side", options: ["Left"], required: true };
    const appId = s.make({ collections: [{ ...SETS, fields: [SETS.fields[0], side] }] });
    const fields = [
      { key: "exercise", label: "Name" },
      { key: "side", options: ["Right"] },
    ];
    expect(revise(s, appId, { adds: [{ key: "sets", fields }] }).error).toBeNull();
    expect(s.write(appId, add("a", { exercise: null, side: "Left" })).error).toBe(
      "Name is needed.",
    );
    expect(s.write(appId, add("a")).error).toBe("Side is needed.");
    s.add(appId, "a", { side: "Right" });
  });

  it("#6634: blank text reads as the default once required, even after another edit", async () => {
    const s = await appSetUp();
    const note = { key: "note", label: "Note", type: "text" };
    const appId = s.make({ collections: [{ ...SETS, fields: [...SETS.fields, note] }] });
    s.add(appId, "a", { note: "" });
    s.add(appId, "b", { note: "   " });
    const notes = () => s.records(appId).records.map(({ values }) => values.note);
    expect(notes()).toEqual(["", "   "]);
    const fields = [{ key: "note", required: true, default: "Rest" }];
    expect(revise(s, appId, { adds: [{ key: "sets", fields }] }).error).toBeNull();
    expect(notes()).toEqual(["Rest", "Rest"]);
    expect(s.write(appId, set("b", { reps: 3 }, { reps: null })).error).toBeNull();
    expect(notes()).toEqual(["Rest", "Rest"]);
    expect(s.write(appId, set("b", { note: "   " }, { note: "Rest" })).error).toBe(
      "Note is needed.",
    );
    expect(s.write(appId, set("b", { note: "Go" }, { note: "Rest" })).error).toBeNull();
  });

  it("#6634: defaults stay on the shape and never crowd out writes to an entry", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { reps: 1 });
    const fields = Array.from({ length: 5 }, (_, i) => ({
      key: "note" + i,
      label: "Note",
      type: "text",
      default: "x".repeat(4000),
    }));
    const change = (given: unknown[]) =>
      revise(s, appId, { adds: [{ key: "sets", fields: given }] });
    expect(change(fields).error).toBeNull();
    expect(s.write(appId, set("a", { reps: 2 }, { reps: 1 })).error).toBeNull();
    s.add(appId, "b", { reps: 2 });
    for (const id of ["a", "b"])
      expect(s.record().view((state) => state.appRecord(appId, id)?.values)).toEqual({
        exercise: "Squat",
        reps: 2,
      });
    expect(change([{ key: "note0", label: "First" }]).error).toBeNull();
    for (const value of ["different", null])
      expect(change([{ key: "note0", default: value }]).error).toContain("has a default already");
    expect(s.records(appId).records[0]!.values.note0).toBe(fields[0]!.default);
    expect(
      s.write(appId, set("a", { note0: "ok" }, { note0: fields[0]!.default })).error,
    ).toBeNull();
  });

  it("#6634: catching up across shape growth starts over only when the new version runs", async () => {
    const s = await appSetUp();
    for (const saved of [false, true]) {
      const appId = s.make();
      for (const id of ["a", "b"]) s.add(appId, id);
      if (saved) s.ok("app.save", { appId });
      const first = s.records(appId, { limit: 1 });
      const fields = [{ key: "unit", label: "Unit", type: "text", default: "kg" }];
      const adds = [{ key: "sets", fields }];
      expect(revise(s, appId, { adds }).error).toBeNull();
      if (saved) {
        expect(s.changes(appId, first.changed)).toEqual({
          records: [],
          removed: [],
          changed: first.changed,
        });
        s.ok("app.version.use", { appId, n: 2 });
      }
      const page = s.records(appId, { after: first.next });
      expect(page.records[0]!.values.unit).toBe("kg");
      expect(s.changes(appId, first.changed)).toEqual({ reset: true });
      expect(page.changed).toBe(first.changed + 1);
      expect(s.activity(appId).changes).toHaveLength(2);
      fields[0]!.label = "Units";
      expect(revise(s, appId, { adds }).error).toBeNull();
      if (saved) s.ok("app.version.use", { appId, n: 3 });
      expect(s.changes(appId, page.changed)).toEqual({
        records: [],
        removed: [],
        changed: page.changed,
      });
    }
  });

  it("#6634: that leaves a field out keeps its values, and can widen a choice", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { weight: 80, side: "Left" });
    const adds = [
      { key: "sets", fields: [{ key: "side", label: "Arm", type: "choice", options: ["Both"] }] },
    ];
    revise(s, appId, { adds });
    expect(s.records(appId).records[0]!.values).toMatchObject({ weight: 80, side: "Left" });
    expect(s.get(appId).collections[0]!.fields.find(({ key }) => key === "side")).toEqual({
      ...{ key: "side", label: "Arm", type: "choice", options: ["Left", "Right", "Both"] },
    });
  });

  it("#6634: that would change or lose what is kept is refused with useful words, and the current one stays", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { weight: 80 });
    const field = (more: object) => ({ adds: [{ key: "sets", fields: [more] }] });
    const refused = (more: Record<string, unknown>) => revise(s, appId, more).error;
    expect(refused(field({ key: "weight", label: "Weight", type: "text" }))).toBe(
      "Weight in Sets is a number field, and a field keeps its type so every entry stays readable. Add a new field with another key instead.",
    );
    expect(refused(field({ key: "gear", label: "Gear", type: "text", required: true }))).toBe(
      "Gear in Sets is required now, so it needs a default for the entries written without it.",
    );
    expect(refused(field({ key: "weight", required: true }))).toContain("needs a default");
    expect(refused(field({ key: "day2", label: "Day", type: "date", default: "2023-02-29" }))).toBe(
      "The default of day2 doesn't fit: Day must be a day that exists, written YYYY-MM-DD.",
    );
    for (const key of ["id", "createdAt", "Weight", "a b", "", "constructor", "valueOf", 5])
      expect(refused(field({ key, label: "X", type: "text" })), String(key)).toBe(APP_KEY_BAD);
    expect(refused(field({ key: "x", label: "X", type: "file" }))).toContain("needs a type");
    expect(refused(field({ key: "x", label: "X", type: "choice" }))).toContain("needs options");
    expect(refused({ adds: [{ key: "days", label: "Days", one: "day", fields: [] }] })).toBe(
      "Days needs at least one field.",
    );
    expect(refused({ source: "" })).toBe(APP_SOURCE_BAD);
    expect(refused({ botId: "june" })).toBe(APP_GONE);
    s.ok("app.access.set", { appId, botId: "june", level: "change" });
    expect(refused({ botId: "june" })).toBe(APP_NOT_ITS_BOT);
    expect(s.get(appId)).toMatchObject({ version: 1, versions: [{ n: 1 }], collections: [SETS] });
    expect(s.records(appId).records).toHaveLength(1);
  });

  it("#6634: is one of the last 50, the one in use among them", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.ok("app.save", { appId });
    for (let n = 2; n <= MAX_APP_VERSIONS + 3; n += 1) revise(s, appId);
    const kept = s.get(appId).versions.map(({ n }) => n);
    expect(kept).toHaveLength(MAX_APP_VERSIONS);
    expect([kept[0], kept.at(-1)]).toEqual([MAX_APP_VERSIONS + 3, 1]);
  });

  it("#7837: discarded designs make room before one that was used", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.ok("app.save", { appId });
    for (const n of [2, 3]) {
      revise(s, appId);
      s.ok("app.version.use", { appId, n });
    }
    for (let n = 4; n <= MAX_APP_VERSIONS + 5; n += 1) {
      revise(s, appId);
      s.ok("app.version.setAside", { appId, n });
    }
    const { versions } = s.get(appId);
    expect(versions).toHaveLength(MAX_APP_VERSIONS);
    expect(versions.slice(-3).map(({ n, state }) => [n, state])).toEqual([
      [3, "used"],
      [2, "used"],
      [1, "used"],
    ]);
    s.ok("app.version.use", { appId, n: 2 });
    expect(s.get(appId).version).toBe(2);
  });
});

describe("undo", () => {
  it("#7318: a new default that leaves the entry unchanged takes away Undo, even on a stale press", async () => {
    const s = await appSetUp();
    const note = { key: "note", label: "Note", type: "text" };
    const appId = s.make({ collections: [{ ...SETS, fields: [...SETS.fields, note] }] });
    s.add(appId, "a", { note: null });
    expect(s.write(appId, set("a", { note: "Rest" }, { note: null })).error).toBeNull();
    const edit = s.activity(appId).changes[0]!;
    expect(edit.undoable).toBe(true);

    const fields = [{ key: "note", required: true, default: "Rest" }];
    expect(revise(s, appId, { adds: [{ key: "sets", fields }] }).error).toBeNull();
    const history = s.activity(appId);
    expect(history.changes[0]).toEqual({ ...edit, undoable: false });
    const records = s.records(appId);
    expect(s.send("app.undo", { appId, change: edit.change })).toMatchObject({
      status: "refused",
      error: APP_UNDO_GONE,
    });
    expect(s.records(appId)).toEqual(records);
    expect(s.activity(appId)).toEqual(history);
  });

  it("#7318: Undo still restores a second field when the first now reads as its default", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { weight: 80 });
    const edit = set("a", { reps: 5, weight: 90 }, { reps: null, weight: 80 });
    expect(s.write(appId, edit).error).toBeNull();
    const fields = [{ key: "reps", required: true, default: 5 }];
    expect(revise(s, appId, { adds: [{ key: "sets", fields }] }).error).toBeNull();
    const latest = s.activity(appId).changes[0]!;
    expect(latest.undoable).toBe(true);
    s.ok("app.undo", { appId, change: latest.change });
    expect(s.records(appId).records[0]!.values).toMatchObject({ reps: 5, weight: 80 });
    expect(s.activity(appId).changes[0]!.fields).toEqual([
      { label: "Weight", type: "number", before: 90, value: 80 },
    ]);
  });

  it("#6984: only the add that undoes a removal is marked as restored", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a");
    s.write(appId, { op: "remove", id: "a", revision: 1 });
    s.ok("app.undo", { appId, change: 2 });
    expect(s.activity(appId).changes.map(({ op, restored }) => [op, restored])).toEqual([
      ["add", true],
      ["remove", undefined],
      ["add", undefined],
    ]);
  });

  it("#6634: takes back an add, an update and a remove, each once nothing changed since", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { weight: 80 });
    const [made] = s.records(appId).records as [AppRecord];
    s.write(appId, set("a", { weight: 85 }, { weight: 80 }));
    expect(s.send("app.undo", { appId, change: 1 })).toMatchObject({
      ...{ error: APP_ENTRY_CHANGED, refusedFor: "a", refusedKind: "app-record-changed" },
    });
    s.ok("app.undo", { appId, change: 2 });
    expect(s.records(appId).records[0]).toMatchObject({ values: { weight: 80 }, revision: 3 });

    s.write(appId, { op: "remove", id: "a", revision: 3 });
    s.ok("app.undo", { appId, change: 4 });
    // The same entry comes back, made when and by whom it was.
    const { id, createdAt, createdBy, values } = made;
    expect(s.records(appId).records).toMatchObject([
      { id, createdAt, createdBy, values, revision: 4 },
    ]);
    expect(s.get(appId)).toMatchObject({ recordCount: 1, changed: 5 });

    s.add(appId, "b");
    s.ok("app.undo", { appId, change: 6 });
    expect(s.records(appId).records.map((each) => each.id)).toEqual(["a"]);
    expect(s.send("app.undo", { appId, change: 99 }).status).toBe("refused");
    expect(s.send("app.undo", { appId, change: "1" }).status).toBe("refused");
  });

  it("#6634: activity offers undo of a removal only while there is room to restore it", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a");
    s.db.prepare("UPDATE apps SET record_count = ?").run(MAX_APP_RECORDS);
    s.ok("app.write", { appId, ops: [{ op: "remove", id: "a", revision: 1 }, add("b")] });
    expect(s.activity(appId).changes.slice(0, 2)).toMatchObject([
      { op: "add", undoable: true },
      { op: "remove", undoable: false },
    ]);
    expect(s.send("app.undo", { appId, change: 2 }).error).toBe(APP_RECORDS_FULL);
    s.ok("app.undo", { appId, change: 3 });
    expect(s.activity(appId).changes.find(({ change }) => change === 2)?.undoable).toBe(true);
    s.ok("app.undo", { appId, change: 2 });
  });

  it("#6634: activity keeps the title seen at each change as the shape grows", async () => {
    const s = await appSetUp();
    const exercise = { key: "exercise", label: "Exercise", type: "text", default: "Squat" };
    const appId = s.make({ collections: [{ ...SETS, fields: [exercise] }] });
    s.ok("app.write", { appId, ops: [{ op: "add", collection: "sets", id: "a", values: {} }] });
    s.add(appId, "b", { exercise: null });
    const fields = [{ key: "note", label: "Note", type: "text", default: "Rest" }];
    expect(revise(s, appId, { adds: [{ key: "sets", fields }] }).error).toBeNull();
    s.ok("app.write", { appId, ops: [{ op: "remove", id: "b", revision: 1 }] });
    expect(s.activity(appId).changes.map(({ title }) => title)).toEqual(["Rest", "set", "Squat"]);
  });

  it("#6634: activity uses the defaults in effect at the time of each edit", async () => {
    const s = await appSetUp();
    const note = { key: "note", label: "Note", type: "text" };
    const appId = s.make({ collections: [{ ...SETS, fields: [...SETS.fields, note] }] });
    s.add(appId, "a", { note: null });
    s.add(appId, "b", {});
    expect(s.write(appId, set("a", { note: "Rest" }, { note: null })).error).toBeNull();
    const fields = [{ key: "note", required: true, default: "Rest" }];
    expect(revise(s, appId, { adds: [{ key: "sets", fields }] }).error).toBeNull();
    expect(s.write(appId, set("b", { note: "Go" }, { note: "Rest" })).error).toBeNull();
    s.ok("app.undo", { appId, change: s.activity(appId).changes[0]!.change });
    expect(
      s
        .activity(appId)
        .changes.slice(0, 3)
        .map((c) => c.fields),
    ).toMatchObject([
      [{ label: "Note", before: "Go", value: "Rest" }],
      [{ label: "Note", before: "Rest", value: "Go" }],
      [{ label: "Note", before: null, value: "Rest" }],
    ]);
  });

  it("#6634: activity names the leading values and shows the reverse change after Undo", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { weight: 100, reps: 5, done: false, side: "Left" });
    s.write(appId, set("a", { weight: 102.5, done: true }, { weight: 100, done: false }));
    s.ok("app.undo", { appId, change: 2 });
    expect(s.activity(appId).changes).toMatchObject([
      {
        op: "update",
        undoable: true,
        fields: [
          { label: "Weight", before: 102.5, value: 100 },
          { label: "Done", before: true, value: false },
        ],
      },
      {
        op: "update",
        undoable: false,
        fields: [
          { label: "Weight", before: 100, value: 102.5 },
          { label: "Done", before: false, value: true },
        ],
      },
      {
        title: "Squat",
        fields: [
          { label: "Weight", value: 100 },
          { label: "Reps", value: 5 },
          { type: "yesno", value: false },
        ],
      },
    ]);
  });

  it("#6634: is offered in the activity only for the last change of an entry", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a", { exercise: "  Front\nsquat " });
    s.write(appId, set("a", { weight: 85 }, { weight: null }));
    s.write(appId, add("b", { exercise: "Deadlift ".repeat(20) }));
    const { changes, next } = s.activity(appId);
    expect(next).toBeNull();
    expect(changes.map(({ change, op, undoable }) => [change, op, undoable])).toEqual([
      [3, "add", true],
      [2, "update", true],
      [1, "add", false],
    ]);
    expect(changes[1]).toMatchObject({ title: "Front squat", recordId: "a", collection: "sets" });
    expect(changes[0]!.title.length).toBeLessThanOrEqual(80);
    for (let i = 0; i < 60; i += 1) s.add(appId, `n${i}`);
    const first = s.activity(appId);
    expect(first.changes).toHaveLength(50);
    const second = s.activity(appId, { before: first.next });
    expect(second).toMatchObject({ next: null });
    expect(second.changes.map(({ change }) => change)).toEqual(
      Array.from({ length: 13 }, (_, i) => 13 - i),
    );
  });
});

/** What a client holds once it read every page, then followed the changes from the first's. */
function followed(s: AppSetUp, appId: string, between: () => void = () => {}): AppRecord[] {
  const held = new Map<string, AppRecord>();
  let page = s.records(appId, { limit: 2 });
  let { changed } = page;
  for (;;) {
    for (const each of page.records) held.set(each.id, each);
    between();
    if (page.next === null) break;
    page = s.records(appId, { limit: 2, after: page.next });
  }
  for (;;) {
    const read = s.changes(appId, changed);
    if (read.reset) throw new Error("reset");
    for (const each of read.records) held.set(each.id, each);
    for (const id of read.removed) held.delete(id);
    if (read.changed === changed) break;
    changed = read.changed;
  }
  return [...held.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

describe("catching up", () => {
  it("#6634: gives what changed since, as it is now, and what was removed", async () => {
    const s = await appSetUp();
    const appId = s.make();
    for (const id of ["a", "b", "c"]) s.add(appId, id);
    s.write(appId, set("a", { reps: 1 }, { reps: null }));
    s.write(appId, set("a", { reps: 2 }, { reps: 1 }));
    s.write(appId, { op: "remove", id: "b", revision: 1 });
    const read = s.changes(appId, 3) as Exclude<AppChangesRead, { reset: true }>;
    expect(read).toMatchObject({ removed: ["b"], changed: 6 });
    expect(read.records.map(({ id, values }) => [id, values.reps])).toEqual([["a", 2]]);
    expect(s.changes(appId, 6)).toEqual({ records: [], removed: [], changed: 6 });
    s.reopen();
    expect(s.changes(appId, 3)).toEqual(read);
    // From another record of the engine's, such as one put back from a copy.
    expect(s.changes(appId, 7)).toEqual({ reset: true });
    for (const after of [-1, 1.5, "3", undefined])
      expect(s.answer("app.changes", { appId, after })).toEqual({ refused: "Bad read." });
  });

  it("#6634: ends up right when entries change while the pages are read", async () => {
    const s = await appSetUp();
    const appId = s.make();
    for (const id of ["b", "d", "f", "h", "j"]) s.add(appId, id);
    let step = 0;
    const between = [
      // Behind the page read, ahead of it, and one that comes and goes.
      () => s.write(appId, add("a"), set("b", { reps: 9 }, { reps: null })),
      () => s.write(appId, { op: "remove", id: "d", revision: 1 }, add("e"), add("z")),
      () => s.write(appId, { op: "remove", id: "z", revision: 1 }, add("c")),
    ];
    const held = followed(s, appId, () => void between[step++]?.());
    expect(step).toBeGreaterThanOrEqual(3);
    expect(held).toEqual(s.records(appId).records);
    expect(held.map(({ id }) => id)).toEqual(["a", "b", "c", "e", "f", "h", "j"]);
  });

  it("#6634: comes in parts when much changed, none of them past what it holds", async () => {
    const s = await appSetUp();
    const appId = s.make();
    for (let part = 0; part < 500 / MAX_APP_OPS; part += 1)
      s.write(appId, ...Array.from({ length: MAX_APP_OPS }, (_, i) => add(`r${part}-${i}`)));
    const first = s.changes(appId, 0) as Exclude<AppChangesRead, { reset: true }>;
    expect(first.records).toHaveLength(200);
    expect(first.changed).toBe(200);
    expect(followed(s, appId)).toHaveLength(500);
  });

  it("#6634: stops a page near 1 MB", async () => {
    const s = await appSetUp();
    const text = (key: string) => ({ key, label: key, type: "text" });
    const fields = ["a", "b", "c"].map(text);
    const appId = s.make({ collections: [{ key: "big", label: "Big", one: "one", fields }] });
    const long = "x".repeat(4000);
    for (let part = 0; part < 200 / MAX_APP_OPS; part += 1) {
      const ops = Array.from({ length: MAX_APP_OPS }, (_, i) => ({
        ...{ op: "add", id: `r${part}-${i}`, collection: "big" },
        values: { a: long, b: long, c: long },
      }));
      expect(s.write(appId, ...ops).error).toBeNull();
    }
    const page = s.records(appId);
    expect(page.next).not.toBeNull();
    expect(JSON.stringify(page).length).toBeLessThan(1.1 * 1024 * 1024);
    const read = s.changes(appId, 0) as Exclude<AppChangesRead, { reset: true }>;
    expect(read.changed).toBe(read.records.length);
    expect(followed(s, appId)).toHaveLength(200);
  });

  it("#6634: only undo can bring back a removed id, even after changes expire", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.add(appId, "a");
    s.ok("app.undo", { appId, change: 1 });
    s.ok("apps.expire", { before: s.clock.now });
    s.reopen();
    expect(s.activity(appId).changes).toEqual([]);
    expect(s.write(appId, add("a")).error).toBe(APP_ENTRY_REMOVED);
    s.add(s.make(), "a");
    s.ok("app.remove", { appId });
    s.ok("app.purge", { appId, removedAt: s.clock.now });
    expect(s.db.prepare("SELECT * FROM app_removed_records").all()).toEqual([]);
  });

  it("#6634: starts over once its place is further back than the changes kept", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.ok("app.write", { appId, ops: [add("gone"), { op: "remove", id: "gone", revision: 1 }] });
    for (let part = 0; part <= MAX_APP_CHANGES / MAX_APP_OPS; part += 1)
      s.write(appId, ...Array.from({ length: MAX_APP_OPS }, (_, i) => add(`r${part}-${i}`)));
    expect(s.write(appId, add("gone")).error).toBe(APP_ENTRY_REMOVED);
    const total = 2 + MAX_APP_CHANGES + MAX_APP_OPS;
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM app_changes").get()).toEqual({
      n: MAX_APP_CHANGES,
    });
    expect(s.changes(appId, total - MAX_APP_CHANGES - 1)).toEqual({ reset: true });
    expect(s.changes(appId, total - MAX_APP_CHANGES)).not.toEqual({ reset: true });
    s.ok("apps.expire", { before: s.clock.now });
    expect(s.changes(appId, total - 1)).toEqual({ reset: true });
    expect(s.changes(appId, total)).toEqual({ records: [], removed: [], changed: total });
    expect(s.records(appId).records).toHaveLength(200);
  });
});

describe("a bot's use of an app", () => {
  it("#6634: is its own bot's always, and another's as a person allows, asked at every call", async () => {
    const s = await appSetUp();
    const appId = s.make();
    const by = (botId: string, id: string) =>
      s.send("app.write.bot", { botId, appId, ops: [add(id)] }).error;
    const level = (value: string) => s.ok("app.access.set", { appId, botId: "june", level: value });
    expect(by("pip", "a")).toBeNull();
    expect(by("june", "b")).toBe(APP_GONE);
    level("read");
    expect(s.shell().apps).toMatchObject([{ id: appId, updatedAt: s.clock.now }]);
    expect(by("june", "b")).toBe(APP_READ_ONLY);
    level("change");
    expect(by("june", "b")).toBeNull();
    expect(s.get(appId).access).toEqual([{ botId: "june", level: "change" }]);
    level("none");
    expect(s.shell().apps).toMatchObject([{ id: appId, updatedAt: s.clock.now }]);
    expect(by("june", "c")).toBe(APP_GONE);
    expect(s.get(appId).access).toEqual([]);
    expect(s.records(appId).records.map(({ createdBy }) => createdBy)).toEqual([
      { kind: "bot", botId: "pip", name: "Pip" },
      { kind: "bot", botId: "june", name: "June" },
    ]);
    for (const bad of [
      { botId: "june", level: "all" },
      { botId: "nobody", level: "read" },
      { botId: "pip", level: "none" },
    ])
      expect(s.send("app.access.set", { appId, ...bad }).status).toBe("refused");
  });

  it("#6634: ends with the bot, and a later bot with its name gets none of it", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.ok("app.access.set", { appId, botId: "june", level: "change" });
    s.send("app.write.bot", { botId: "june", appId, ops: [add("a")] });
    await s.settled("bot.remove", { botId: "june" });
    expect(s.get(appId).access).toEqual([]);
    expect(s.send("app.write.bot", { botId: "june", appId, ops: [add("b")] }).error).toBe(APP_GONE);
    await s.settled("bot.purge", { botId: "june" });
    s.clock.now += 1000;
    await s.settled("bot.create", { name: "June", job: "Another.", agent: "codex" });
    s.ok("bot.rename", { botId: "june", name: "Junia" });
    expect(s.send("app.write.bot", { botId: "june", appId, ops: [add("b")] }).error).toBe(APP_GONE);
    // What the first June wrote stays in its name.
    expect(s.records(appId).records[0]!.createdBy).toEqual({
      ...{ kind: "bot", botId: "june", name: "June" },
    });
  });
});

describe("what goes with an app's chat and bot", () => {
  it("#7342: deleting a chat waits for a warning about every unsaved app", async () => {
    const s = await appSetUp();
    const taskId = s.taskId;
    const appId = s.make();
    s.add(appId, "a");
    expect(s.send("task.delete", { taskId }).error).toContain("Update Clawtrate");
    s.make();
    expect(s.send("task.delete", { taskId, reviewedApps: 1 }).status).toBe("refused");
    expect(s.records(appId).records).toHaveLength(1);
    s.ok("task.delete", { taskId, reviewedApps: 2 });
    expect(s.shell().apps).toEqual([]);
  });

  it("#7342: a bot's entries survive an older device's purge and return on restore", async () => {
    const s = await appSetUp();
    const botId = "pip";
    const appId = s.make();
    s.ok("app.save", { appId });
    s.add(appId, "a");
    const hidden = s.make();
    s.ok("app.remove", { appId: hidden });
    expect(s.record().readers()["bot.teams"]!({ botId, deleting: true })).toMatchObject({
      value: { appCount: 1 },
    });
    await s.settled("bot.remove", { botId });
    expect(s.send("bot.purge", { botId }).error).toContain("Update Clawtrate");
    expect(s.send("bot.purge", { botId, reviewedApps: 2 }).status).toBe("refused");
    await s.settled("bot.restore", { botId });
    expect(s.records(appId).records).toHaveLength(1);
    await s.settled("bot.remove", { botId });
    await s.settled("bot.purge", { botId, reviewedApps: 1 });
    expect(s.db.prepare("SELECT id FROM apps").all()).toEqual([{ id: appId }]);
    expect(s.records(appId).records).toHaveLength(1);
  });

  /** What a paired device's command is told; `iPhone`: whether the engine knows it as one. */
  const asks = (
    s: AppSetUp,
    kind: string,
    payload: Record<string, unknown>,
    iPhone: boolean,
    theirs = false,
  ) =>
    s.record().commit({
      ...{ id: randomUUID(), kind, payload, at: ++s.clock.now, deviceId: "phone", iPhone },
      from: {
        allowed: "manage",
        owner: !theirs,
        device: "phone",
        ...(theirs && { person: "sam" }),
      },
    }).receipt.error;
  const MAC = process.platform === "darwin" ? "your Mac" : "a computer";

  it("#7342: an iPhone is told where to delete a chat or a bot whose apps it can't name, and any other device how to go on", async () => {
    const s = await appSetUp();
    s.make();
    const { taskId } = s;
    const one = "This would delete 1 unsaved app and its entries. Saved apps stay in Apps.";
    const update = "Update Clawtrate on this device to see what will be deleted";
    expect(asks(s, "task.delete", { taskId }, true)).toBe(
      `${one} Delete the chat in Clawtrate on ${MAC}.`,
    );
    // One the engine doesn't know as an iPhone can be one that was given another name.
    expect(asks(s, "task.delete", { taskId }, false)).toBe(
      `${one} ${update}, or delete the chat in Clawtrate on ${MAC}.`,
    );
    // The app on the engine's own computer.
    expect(s.send("task.delete", { taskId }).error).toBe(`${one} ${update}.`);
    s.make();
    expect(asks(s, "task.delete", { taskId }, true)).toBe(
      `This would delete 2 unsaved apps and their entries. Saved apps stay in Apps. Delete the chat in Clawtrate on ${MAC}.`,
    );
    await s.settled("bot.remove", { botId: "pip" });
    expect(asks(s, "bot.purge", { botId: "pip" }, true)).toBe(
      `This would delete 2 unsaved apps and their entries. Saved apps stay in Apps. Delete the bot in Clawtrate on ${MAC}.`,
    );
    expect(s.db.prepare("SELECT count(*) AS n FROM apps").get()).toEqual({ n: 2 });
  });

  it("#7342: of somebody else on a shared engine nobody knows that they have a Mac", async () => {
    const s = await appSetUp();
    s.make();
    addPerson(s.db, "sam");
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    onTestFinished(() => void Object.defineProperty(process, "platform", platform));
    const says = (value: NodeJS.Platform, theirs: boolean) => {
      Object.defineProperty(process, "platform", { ...platform, value });
      return asks(s, "task.delete", { taskId: s.taskId }, true, theirs);
    };
    expect(says("darwin", false)).toContain("in Clawtrate on your Mac.");
    expect(says("darwin", true)).toContain("in Clawtrate on a computer.");
    // Nor does an engine on another kind of computer.
    expect(says("linux", false)).toContain("in Clawtrate on a computer.");
  });

  it.each([
    ["a chat with no app", "task.delete"],
    ["a chat whose app was saved", "task.delete"],
    ["a bot with no app, folder and all", "bot.purge"],
    ["a bot with an app, its folder kept", "bot.remove"],
  ])("#7342: an iPhone still deletes %s as before", async (what, kind) => {
    const s = await appSetUp();
    if (what.includes("saved")) s.ok("app.save", { appId: s.make() });
    if (kind === "bot.remove") s.make();
    if (kind === "bot.purge") await s.settled("bot.remove", { botId: "pip" });
    const payload = kind === "task.delete" ? { taskId: s.taskId } : { botId: "pip" };
    expect(asks(s, kind, payload, true)).toBeNull();
  });

  it("#7342: an iPhone that says how many apps go deletes the chat, and the bot with its folder", async () => {
    const s = await appSetUp();
    s.make();
    expect(asks(s, "task.delete", { taskId: s.taskId, reviewedApps: 1 }, true)).toBeNull();
    s.make({ taskId: s.task("pip") });
    expect(
      asks(s, "bot.remove", { botId: "pip", stopWork: true, reviewedApps: 1 }, true),
    ).toBeNull();
    await s.drain();
    expect(asks(s, "bot.purge", { botId: "pip", reviewedApps: 1 }, true)).toBeNull();
    await s.drain();
    expect(s.db.prepare("SELECT * FROM apps").all()).toEqual([]);
  });

  it("#7342: a bot that got another app since the question stays on the list, whole", async () => {
    const s = await appSetUp();
    s.make();
    s.make();
    for (const reviewedApps of [0, 1, 3])
      expect(s.send("bot.remove", { botId: "pip", stopWork: true, reviewedApps }).error).toBe(
        "The apps that would go with it have changed. Check what goes, then delete again.",
      );
    expect(s.shell().bots.find(({ id }) => id === "pip")?.status).toBe("ready");
    await s.settled("bot.remove", { botId: "pip", stopWork: true, reviewedApps: 2 });
    expect(s.shell().bots.find(({ id }) => id === "pip")?.status).toBe("removed");
  });

  it("#7342: as many apps as the question showed, but another one, hold the delete of a chat and of a bot", async () => {
    const s = await appSetUp();
    const shown = s.make();
    s.ok("app.save", { appId: shown });
    const other = s.make();
    const CHANGED =
      "The apps that would go with it have changed. Check what goes, then delete again.";
    const before = { reviewedApps: 1, reviewedAppIds: [shown] };
    const now = { reviewedApps: 1, reviewedAppIds: [other] };
    expect(s.send("task.delete", { taskId: s.taskId, ...before }).error).toBe(CHANGED);
    const remove = { botId: "pip", stopWork: true };
    expect(s.send("bot.remove", { ...remove, ...before }).error).toBe(CHANGED);
    await s.settled("bot.remove", { ...remove, ...now });
    expect(s.send("bot.purge", { botId: "pip", ...before }).error).toBe(CHANGED);
    await s.settled("bot.restore", { botId: "pip" });
    s.ok("task.delete", { taskId: s.taskId, ...now });
    expect(s.db.prepare("SELECT id FROM apps").all()).toEqual([{ id: shown }]);
  });

  it("#7342: the engine can still delete a chat itself", async () => {
    const s = await appSetUp();
    s.make();
    const result = s.record().commit({
      id: "internal-delete",
      kind: "task.delete",
      payload: { taskId: s.taskId },
      at: ++s.clock.now,
    });
    expect(result.receipt.error).toBeNull();
    expect(s.shell().apps).toEqual([]);
  });

  it("#6634: a deleted chat takes an unsaved app, and leaves a saved one; an archived one takes neither", async () => {
    const s = await appSetUp();
    const unsaved = s.make();
    const saved = s.make();
    s.ok("app.save", { appId: saved });
    s.add(saved, "a");
    s.ok("task.archive", { taskId: s.taskId });
    const ids = () => s.shell().apps!.map(({ id }) => id);
    expect(ids()).toEqual([unsaved, saved]);
    s.ok("task.delete", { taskId: s.taskId, reviewedApps: 1 });
    expect(ids()).toEqual([saved]);
    expect(s.get(saved)).toMatchObject({ taskId: null, recordCount: 1 });
  });

  it("#7785: Undo brings unsaved apps back with their entries and saved apps survive deletion for good", async () => {
    const s = await appSetUp();
    const unsaved = s.make();
    s.add(unsaved, "draft");
    const draft = s.read("app.export", { appId: unsaved });
    const appId = s.make();
    s.ok("app.save", { appId });
    s.ok("app.pin", { appId, pinned: true });
    s.ok("app.access.set", { appId, botId: "june", level: "change" });
    s.add(appId, "a");
    revise(s, appId);
    const before = s.get(appId);
    const who = { ...OWNER, kinds: new Set(["codex"]) };
    await s.settled("bot.remove", { botId: "pip" });
    expect(s.shell().apps).toMatchObject([{ id: appId, botId: "", taskId: null }]);
    expect(s.read("app.get", { appId }, who)).toEqual({ ...before, botId: "", taskId: null });
    expect(s.answer("app.get", { appId: unsaved })).toEqual({ refused: APP_GONE });
    expect(s.record().view((state) => state.appsFor("pip"))).toEqual([]);
    await s.settled("bot.restore", { botId: "pip" });
    expect(s.get(appId)).toEqual(before);
    expect(s.read("app.export", { appId: unsaved })).toEqual(draft);
    await s.settled("bot.remove", { botId: "pip" });
    await s.settled("bot.purge", { botId: "pip", reviewedApps: 1 });
    await s.settled("bot.create", { name: "Pip", job: "Another.", agent: "codex" });
    expect(s.record().view((state) => state.bot("pip")?.status)).toBe("ready");
    expect(s.record().view((state) => state.hasApps("pip"))).toBe(false);
    expect(s.answer("app.get", { appId: unsaved })).toEqual({ refused: APP_GONE });
    expect(revise(s, appId).error).toBe(APP_GONE);
    expect(s.send("app.write.bot", { botId: "pip", appId, ops: [add("b")] }).error).toBe(APP_GONE);
    expect(s.read("app.get", { appId }, who)).toEqual({ ...before, botId: "", taskId: null });
    s.ok("app.version.use", { appId, n: 2 });
    s.ok("app.version.use", { appId, n: 1 });
    s.ok("app.write.bot", { botId: "june", appId, ops: [add("b")] });
    s.ok("app.write", { appId, ops: [set("a", { weight: 65 }, { weight: null })] });
    expect(s.activity(appId).changes).toHaveLength(3);
    s.ok("app.undo", { appId, change: 3 });
    expect(s.read("app.export", { appId }, who)).toMatchObject({
      records: [{ id: "a", values: { exercise: "Squat" } }, { id: "b" }],
    });
  });

  it("#7785: deleting a bot leaves a removed app's deadline and pending design alone", async () => {
    const s = await appSetUp();
    const appId = s.make();
    s.ok("app.save", { appId });
    revise(s, appId);
    s.ok("app.remove", { appId });
    const removedAt = s.clock.now;
    const who = { ...OWNER, kinds: new Set(["codex"]) };
    await s.settled("bot.remove", { botId: "pip" });
    await s.settled("bot.purge", { botId: "pip" });
    expect(s.read("apps.removed", {}, who)).toMatchObject({
      apps: [
        { id: appId, botId: "", taskId: null, removedAt, purgedAt: removedAt + 30 * 86_400_000 },
      ],
    });
    s.ok("app.restore", { appId });
    s.ok("app.version.setAside", { appId, n: 2 });
    expect(s.get(appId).proposed).toBeNull();
    s.ok("app.remove", { appId });
    s.ok("app.purge", { appId, removedAt: s.clock.now });
    expect(s.read("apps.removed", {})).toEqual({ apps: [] });
  });

  it("#6634: a copy of a bot has none of its apps", async () => {
    const s = await appSetUp();
    s.ok("app.save", { appId: s.make() });
    await s.settled("bot.duplicate", { botId: "pip", name: "Pip two" });
    expect(s.shell().bots).toHaveLength(3);
    expect(s.shell().apps).toMatchObject([{ botId: "pip" }]);
  });
});

describe("a page kept as an app", () => {
  it("#8450: Recently deleted identifies a saved page without sending what it keeps", async () => {
    const s = await appSetUp();
    const appId = s.ok("app.save-page", {
      taskId: s.taskId,
      fileId: s.page(),
      source: "<p>Shopping</p>",
      values: [["list", "Bread"]],
    });
    s.ok("app.remove", { appId });
    const removed = s.read("apps.removed", {});
    expect(removed).toMatchObject({ apps: [{ id: appId, page: true }] });
    expect(removed).not.toHaveProperty("apps.0.values");
  });

  it("#7850: a removed page stays read-only outside its person's chat when its bot is gone", async () => {
    const s = await appSetUp();
    const id = s.ok("app.save-page", {
      taskId: s.taskId,
      fileId: s.page(),
      source: "<p>Budget</p>",
    });
    s.ok("app.remove", { appId: id });
    addPerson(s.db, "sam");
    await s.settled("bot.remove", { botId: "pip" });
    const other = { viewer: { owner: false, person: "sam" } };
    expect(s.read("apps.removed", {}, other)).toMatchObject({
      apps: [{ id, botId: "", taskId: null, readOnly: true }],
    });
    expect(s.read("apps.removed", {})).not.toHaveProperty("apps.0.readOnly");
  });

  it("#7785: a saved page still loads, takes values and exports them after its bot and folder go", async () => {
    const s = await appSetUp();
    const fileId = s.page();
    const source = '<input name="rent"><input name="food">';
    const appId = s.ok("app.save-page", { taskId: s.taskId, fileId, source });
    s.ok("app.values.set", { appId, was: [], set: [["rent", "900"]] });
    await s.settled("bot.remove", { botId: "pip" });
    await s.settled("bot.purge", { botId: "pip" });
    expect(s.record().view((state) => state.storedFile(fileId))).toBeUndefined();
    expect(s.read("app.source", { appId })).toMatchObject({ kind: "html", source });
    expect(s.get(appId).values).toEqual([["rent", "900"]]);
    const values = [
      ["rent", "900"],
      ["food", "250"],
    ];
    s.ok("app.values.set", { appId, was: [], set: [["food", "250"]] });
    expect(s.read("app.export", { appId })).toMatchObject({ app: { source, values } });
    s.ok("app.remove", { appId });
    s.ok("app.restore", { appId });
    expect(s.get(appId).values).toEqual(values);
  });

  it("#6634: making an app or saving a page carries the chat's Google mark in the same commit", async () => {
    const s = await appSetUp();
    s.record().markGmailRead("pip", s.taskId);
    const page = { taskId: s.taskId, fileId: s.page("Budget.html"), source: "<p>Budget</p>" };
    const ids = [s.make(), s.ok("app.save-page", page)];
    expect(s.record().view((state) => ids.map((id) => state.googleReadIn(id)))).toEqual([
      ["mail"],
      ["mail"],
    ]);
  });

  it("#7032: a saved page reads the last value of a repeated key and can edit it", async () => {
    const s = await appSetUp();
    const appId = s.ok("app.save-page", {
      taskId: s.taskId,
      fileId: s.page("Packing.html"),
      source: "<p>Packing</p>",
      values: [
        ["bag", "red"],
        ["bag", "blue"],
      ],
    });
    expect(s.get(appId).values).toEqual([["bag", "blue"]]);
    s.ok("app.values.set", { appId, was: [["bag", "blue"]], set: [["bag", "green"]] });
    expect(s.get(appId).values).toEqual([["bag", "green"]]);
  });

  it("#7032: renaming a page in the same millisecond keeps its update ahead of the write", async () => {
    const s = await appSetUp();
    const appId = s.ok("app.save-page", {
      taskId: s.taskId,
      fileId: s.page("Packing.html"),
      source: "<p>Packing</p>",
    });
    const at = s.clock.now;
    s.clock.now--;
    s.ok("app.values.set", { appId, was: [], set: [["bag", "red"]] });
    s.clock.now--;
    s.ok("app.rename", { appId, name: "Bags" });
    expect(s.shell().apps).toMatchObject([{ id: appId, updatedAt: at + 2 }]);
  });

  it("#7032: a whole page from an older device cannot erase a more recent edit", async () => {
    const s = await appSetUp();
    const values = [["list", "[true]"]];
    const appId = s.ok("app.save-page", {
      taskId: s.taskId,
      fileId: s.page("Packing.html"),
      source: "<p>Packing</p>",
      values,
    });
    expect(s.send("app.values.set", { appId, values: [] }).error).toContain(
      "Update Clawtrate on this device",
    );
    expect(s.get(appId).values).toEqual(values);
  });

  it("#7032: saved pages compare edits and removals and merge only independent changes", async () => {
    const s = await appSetUp();
    const appId = s.ok("app.save-page", {
      taskId: s.taskId,
      fileId: s.page("Packing.html"),
      source: "<p>Packing</p>",
      values: [
        ["list", "[false,false]"],
        ["note", "home"],
      ],
    });
    const edit = (was: unknown, set: unknown) =>
      s.send("app.values.set", { appId, was, set }).error;
    const start = [["list", "[false,false]"]];
    expect(edit(start, [["list", "[true,false]"]])).toBeNull();
    expect(
      edit(start, [
        ["list", "[false,true]"],
        ["bag", "blue"],
      ]),
    ).toBeNull();
    expect(edit([["note", "home"]], [])).toBeNull();
    const kept = [
      ["list", "[true,true]"],
      ["bag", "blue"],
    ];
    expect(s.get(appId).values).toEqual(kept);
    for (const set of [
      [],
      [
        ["bag", "green"],
        ["other", "new"],
      ],
    ]) {
      expect(edit([["bag", "red"]], set)).toContain("changed elsewhere");
      expect(s.get(appId).values).toEqual(kept);
    }
    expect(edit([["note", "home"]], [["note", "away"]])).toContain("changed elsewhere");
    expect(edit([], [["k", "x".repeat(32767)]])).toBe(APP_VALUES_BAD);
    expect(edit([["bag"]], [])).toBe(APP_VALUES_BAD);
    expect(s.get(appId).values).toEqual(kept);
  });

  it("#6634: is saved with what it holds, and its last values stay", async () => {
    const s = await appSetUp();
    const fileId = s.page("Budget.html");
    const page = { taskId: s.taskId, fileId, source: "<p>Budget</p>" };
    const appId = s.ok("app.save-page", { ...page, values: [["rent", "900"]] });
    expect(s.get(appId)).toMatchObject({
      ...{ name: "Budget", saved: true, botId: "pip", taskId: s.taskId, collections: [] },
      values: [["rent", "900"]],
    });
    expect(s.read("app.source", { appId })).toMatchObject({ kind: "html", source: page.source });
    const file = () => s.record().view((state) => state.messages(s.taskId).at(-1)!.file);
    expect(file()).toMatchObject({ id: fileId, app: appId });
    expect(s.send("app.save-page", page).error).toBe(APP_PAGE_KEPT);

    s.ok("app.values.set", { appId, was: [["rent", "900"]], set: [["rent", "950"]] });
    s.ok("app.values.set", { appId, was: [["rent", "950"]], set: [] });
    expect(s.get(appId).values).toEqual([]);
    const large = [["k", "é".repeat(16 * 1024)]];
    for (const values of [large, [["k"]], [["k", 1]], { k: "v" }, undefined])
      expect(s.send("app.values.set", { appId, was: [], set: values }).error).toBe(APP_VALUES_BAD);
    expect(s.send("app.values.set", { appId: s.make(), was: [], set: [] }).status).toBe("refused");
    expect(s.write(appId, add("a")).status).toBe("refused");

    // Deleted for good, the page can be kept again.
    s.ok("app.remove", { appId });
    addPerson(s.db, "sam");
    expect(s.read("apps.removed", {}, { viewer: { owner: false, person: "sam" } })).toMatchObject({
      apps: [{ id: appId, readOnly: true }],
    });
    s.ok("app.purge", { appId, removedAt: s.clock.now });
    expect(file()).not.toHaveProperty("app");
    expect(s.send("app.save-page", page).error).toBeNull();
  });

  it("#6634: deleting an older app leaves the page linked to the one it was saved as since", async () => {
    const s = await appSetUp();
    const page = { taskId: s.taskId, fileId: s.page(), source: "<p>" };
    const first = s.ok("app.save-page", page);
    s.ok("app.remove", { appId: first });
    const removedAt = s.clock.now;
    const second = s.ok("app.save-page", page);
    const before = s.record().snapshot(s.taskId).sequence;
    s.ok("app.purge", { appId: first, removedAt });
    expect(s.record().eventsAfter(before, { taskId: s.taskId })).toEqual([]);
    expect(s.record().snapshot(s.taskId).messages.at(-1)!.file?.app).toBe(second);
    s.ok("app.remove", { appId: second });
    const third = s.ok("app.save-page", page);
    s.ok("app.remove", { appId: third });
    s.ok("app.restore", { appId: second });
    s.ok("apps.expire", { before: s.clock.now });
    expect(s.record().snapshot(s.taskId).messages.at(-1)!.file?.app).toBe(second);
  });

  it("#6634: is only a page handed over in that chat", async () => {
    const s = await appSetUp();
    const other = s.task("pip");
    const fileId = s.page();
    const notes = s.page("Notes.md", "text/markdown");
    for (const bad of [
      { fileId: notes },
      { fileId: "none" },
      { fileId, taskId: other },
      { fileId, source: undefined },
    ])
      expect(
        s.send("app.save-page", { taskId: s.taskId, source: "<p>", ...bad }).status,
        JSON.stringify(bad),
      ).toBe("refused");
  });
});

it("#6634: an entry with several writers stays marked when its author edits it again", async () => {
  const s = await appSetUp();
  const appId = s.make();
  addPerson(s.db, "alice");
  addPerson(s.db, "sam");
  const write = (person: string, op: object) => {
    const at = ++s.clock.now;
    const { receipt } = s.record().commit({
      id: `write-${at}`,
      kind: "app.write",
      at,
      payload: { appId, ops: [op] },
      from: { allowed: "operate", owner: false, person },
    });
    expect(receipt.error).toBeNull();
  };
  const entry = () => s.record().view((state) => state.appRecord(appId, "a"));
  write("alice", add("a", { weight: 80 }));
  write("sam", set("a", { exercise: "Press" }, { exercise: "Squat" }));
  write("alice", set("a", { weight: 85 }, { weight: 80 }));
  expect(entry()).toMatchObject({
    mixed: true,
    createdBy: { person: "alice" },
    updatedBy: { person: "alice" },
  });
  expect(s.records(appId).records[0]).not.toHaveProperty("mixed");
});

it("#6634: undoing the first edit by someone else keeps the entry marked", async () => {
  const s = await appSetUp();
  const appId = s.make();
  addPerson(s.db, "sam");
  s.add(appId, "a", { weight: 80 });
  const ops = [set("a", { weight: 85 }, { weight: 80 })];
  s.ok("app.write.bot", { botId: "pip", appId, asked: "sam", ops });
  const entry = () => s.record().view((state) => state.appRecord(appId, "a"));
  expect(entry()).toMatchObject({ mixed: true, updatedBy: { asked: "sam" } });
  s.ok("app.undo", { appId, change: 2 });
  expect(entry()).toMatchObject({ mixed: true, values: { weight: 80 } });
  s.ok("app.write", { appId, ops: [{ op: "remove", id: "a", revision: 3 }] });
  s.ok("app.undo", { appId, change: 4 });
  expect(entry()?.mixed).toBe(true);
});

it("#6634: the owner and a bot working for them count as one writer with or without a team", async () => {
  const s = await appSetUp();
  const appId = s.make();
  for (const id of ["solo", "team"]) {
    if (id === "team") addPerson(s.db, "sam");
    s.ok("app.write.bot", { botId: "pip", appId, asked: null, ops: [add(id, { weight: 80 })] });
    s.ok("app.write", { appId, ops: [set(id, { weight: 85 }, { weight: 80 })] });
    expect(s.record().view((state) => state.appRecord(appId, id)?.mixed)).toBe(false);
  }
});

it("#6634: with a team, each person is named to the others, and told what is theirs", async () => {
  const s = await appSetUp();
  const appId = s.make();
  s.add(appId, "a");
  addPerson(s.db, "sam");
  const from = { allowed: "read" as const, owner: false };
  const write = (id: string, who: object) =>
    s.record().commit({
      ...{ id, kind: "app.write", payload: { appId, ops: [add(id)] }, at: 9_000 },
      from: { ...from, ...who } as never,
    });
  write("b", { person: "sam" });
  // A device nobody said is theirs is not taken for the owner's.
  write("c", { device: "phone" });
  const by = (viewer: { owner: boolean; person: string | null }) =>
    s
      .read<{ records: AppRecord[] }>("app.records", { appId }, { viewer })
      .records.map(({ createdBy }) => createdBy);
  expect(by({ owner: false, person: "sam" })).toEqual([
    { kind: "person" },
    { kind: "person", name: "sam", you: true },
    { kind: "person" },
  ]);
  expect(by(OWNER.viewer)).toEqual([
    { kind: "person", you: true },
    { kind: "person", name: "sam" },
    { kind: "person" },
  ]);
});

it("#6634: an app of a bot the reader's app can't show isn't there", async () => {
  const s = await appSetUp();
  const appId = s.make();
  const who = { ...OWNER, kinds: new Set(["claude"]) };
  expect(s.answer("app.get", { appId }, who)).toEqual({ refused: APP_GONE });
  s.ok("app.remove", { appId });
  expect(s.read("apps.removed", {}, who)).toEqual({ apps: [] });
});

it("#6984: export pages follow creation time and break ties by id, leaving record pages by id", async () => {
  const s = await appSetUp();
  const appId = s.make();
  s.add(appId, "z");
  s.write(appId, add("b"), add("a"));
  s.add(appId, "c");
  s.write(appId, set("z", { weight: 80 }, { weight: null }));
  const first = s.read<AppExport>("app.export", { appId, limit: 2 });
  const second = s.read<AppExport>("app.export", { appId, after: first.next, limit: 2 });
  expect(first.records.map((r) => r.id)).toEqual(["z", "a"]);
  expect(second.records.map((r) => r.id)).toEqual(["b", "c"]);
  expect(second.next).toBeNull();
  expect(s.records(appId, { after: "a" }).records.map((r) => r.id)).toEqual(["b", "c", "z"]);
});

it("#6634: an export has the app with its first page, and every entry", async () => {
  const s = await appSetUp();
  const appId = s.make();
  for (let part = 0; part < 300 / MAX_APP_OPS; part += 1)
    s.write(appId, ...Array.from({ length: MAX_APP_OPS }, (_, i) => add(`r${part}-${i}`)));
  const first = s.read<{ next: string; records: unknown[] }>("app.export", { appId });
  expect(first).toMatchObject({
    app: { name: "Lifts", collections: [SETS], source: JSX, kind: "jsx", version: 1 },
  });
  const second = s.read<{ records: unknown[] }>("app.export", { appId, after: first.next });
  expect(second).not.toHaveProperty("app");
  expect(first.records.length + second.records.length).toBe(300);
});

it("#6634: a record from before apps opens, and takes one", async () => {
  const s = await appSetUp();
  recordAt(s.db, APPS_MIGRATION - 1);
  s.reopen();
  expect(s.shell().apps).toEqual([]);
  s.add(s.make(), "a");
});

it("#6634: a write and a page stay quick in an app with every entry it can hold", async () => {
  const s = await appSetUp();
  const appId = s.make();
  s.db.exec(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${MAX_APP_RECORDS - 1})
     INSERT INTO app_records SELECT '${appId}', printf('r%06d', i), 'sets',
       '{"exercise":"Squat","weight":80,"reps":5,"done":true,"day":"2024-01-01","at":0,"side":"Left"}',
       1, 1, '{"person":null}', 1, '{"person":null}', 0 FROM n`,
  );
  s.db.exec(`UPDATE apps SET record_count = ${MAX_APP_RECORDS - 1}`);
  const median = (run: (i: number) => void) => {
    const took = Array.from({ length: 30 }, (_, i) => {
      const from = performance.now();
      run(i);
      return performance.now() - from;
    });
    return took.sort((a, b) => a - b)[15]!;
  };
  const write = median((i) =>
    expect(s.write(appId, set(`r0100${10 + i}`, { reps: 6 }, { reps: 5 })).error).toBeNull(),
  );
  const page = median(() =>
    expect(s.records(appId, { after: "r010000" }).records).toHaveLength(200),
  );
  // Far above what they take, so only one that reads the whole app fails.
  expect(write).toBeLessThan(50);
  expect(page).toBeLessThan(50);
});
