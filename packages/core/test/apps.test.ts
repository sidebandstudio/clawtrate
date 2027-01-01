import { describe, expect, it } from "vitest";
import {
  APP_NAME_MAX_CHARS,
  APP_TEXT_MAX_CHARS,
  appExportParts,
  type AppExport,
  type AppRecord,
  appOpsOf,
  enforceState,
  initialState,
  MAX_APP_OPS,
  parseBridgeCommand,
  type AppSummary,
} from "../src/index.ts";

const stamp = { gatewayId: "g", target: 1 };
const add = { op: "add", id: "r1", collection: "sets", values: { reps: 8 } };

describe("apps", () => {
  it("#7317: the bridge keeps an update's list and refuses a malformed one", () => {
    const edit = { op: "update", id: "a", set: { reps: 2 }, was: { reps: 1 } };
    const ops = [edit, { ...edit, collection: "sets" }];
    const write = { type: "writeApp", appId: "app-1", writeId: "w1", ops, stamp };
    expect(parseBridgeCommand(write)).toEqual(write);
    for (const collection of [null, "Not a key", 5])
      expect(appOpsOf([{ ...edit, collection }])).toBeNull();
  });

  it("#6634: the bridge takes a write of records whole, and refuses one of another shape", () => {
    const ops = [
      { ...add, values: { exercise: "Squat", reps: 8, kg: 82.5, warmup: false, note: null } },
      { op: "update", id: "r2", set: { reps: 6 }, was: { reps: 5 } },
      { op: "remove", id: "r3", revision: 4 },
      { op: "remove", id: "r4", revision: 3, collection: "sets" },
    ];
    const write = { type: "writeApp", appId: "app-1", writeId: "w1", ops, stamp };
    expect(parseBridgeCommand(write)).toEqual(write);
    const full = Array.from({ length: MAX_APP_OPS }, (_, n) => ({ ...add, id: `r${n}` }));
    expect(appOpsOf(full)).toEqual(full);
    const refused: unknown[] = [
      [],
      [...full, { ...add, id: "extra" }],
      [{ ...add, op: "drop" }],
      [{ ...add, id: "" }],
      [{ ...add, id: "a\nb" }],
      [{ ...add, collection: "Sets" }],
      [{ op: "remove", id: "r4", revision: 3, collection: "Sets" }],
      [{ ...add, values: null }],
      [{ ...add, values: { reps: Number.NaN } }],
      [{ ...add, values: { reps: { nested: 1 } } }],
      [{ ...add, values: { createdAt: 1 } }],
      [{ ...add, values: { id: "x" } }],
      [{ ...add, values: { note: "n".repeat(APP_TEXT_MAX_CHARS + 1) } }],
      [
        {
          ...add,
          values: Object.fromEntries("abcdef".split("").map((k) => [k, "é".repeat(4000)])),
        },
      ],
      [{ op: "update", id: "r1", set: { reps: 1 } }],
      [{ op: "remove", id: "r1" }],
      "ops",
    ];
    for (const each of refused) expect(() => parseBridgeCommand({ ...write, ops: each })).toThrow();
  });

  it("the bridge keeps the pairing with both kinds of app entry", () => {
    for (const pairingId of [null, "device-a"]) {
      const entry = { appId: "app-1", writeId: "w1", pairingId, stamp };
      const record = { type: "writeApp", ...entry, ops: [add] };
      const page = { type: "setAppValues", ...entry, was: [], set: [["note", "one"]] };
      expect(parseBridgeCommand(record)).toEqual(record);
      expect(parseBridgeCommand(page)).toEqual(page);
    }
  });

  it("#6634: a write keeps nothing beside what a change has", () => {
    expect(appOpsOf([{ ...add, appId: "another", by: "me" }])).toEqual([add]);
  });

  it("#6634: the bridge refuses an icon, a colour and a level that there are none of", () => {
    const tint = { type: "renameApp", appId: "a", tint: "green", stamp };
    expect(parseBridgeCommand(tint)).toEqual(tint);
    const rename = { type: "renameApp", appId: "a", name: "Gym", icon: "dumbbell", tint: "blue" };
    expect(parseBridgeCommand({ ...rename, stamp })).toEqual({ ...rename, stamp });
    expect(() => parseBridgeCommand({ ...rename, icon: "skull", stamp })).toThrow();
    expect(() => parseBridgeCommand({ ...rename, tint: "black", stamp })).toThrow();
    const access = { type: "setAppAccess", appId: "a", botId: "pip", level: "owner", stamp };
    expect(() => parseBridgeCommand(access)).toThrow();
  });

  it("#6634: an app with the longest name is kept whole in the state", () => {
    const app: AppSummary = {
      ...{ id: "app-1", botId: "pip", icon: "dumbbell", tint: "blue", saved: true, taskId: null },
      name: '"\\\n\u0001'.repeat(APP_NAME_MAX_CHARS).slice(0, APP_NAME_MAX_CHARS),
      ...{ pinnedAt: null, openedAt: 5, version: 2, proposed: 3, changed: 40, updatedAt: 6 },
    };
    expect(enforceState({ ...initialState, apps: [app] }).apps).toEqual([app]);
  });
});

it("#6634: export keeps Unicode and every page, quoting spreadsheet text but leaving numbers alone", async () => {
  const app: AppExport["app"] = {
    name: "Lifts",
    icon: "book",
    tint: "blue",
    kind: "html",
    source: "",
    version: 1,
    collections: [
      {
        key: "sets",
        label: "Sets",
        one: "set",
        fields: [
          { key: "note", label: "+Note", type: "text" },
          { key: "kg", label: "Weight", type: "number" },
        ],
      },
    ],
  };
  const by = { kind: "person" } as const;
  const records: AppRecord[] = [' é,"\n雪', "  =2+2", "@x", "-1", "\tcmd"].map((note, i) => ({
    id: String(i),
    collection: "sets",
    values: { note, kg: -2.5 },
    revision: 1,
    createdAt: 0,
    createdBy: by,
    updatedAt: 0,
    updatedBy: by,
  }));
  const read = async (after?: string) =>
    after === undefined
      ? { app, records: records.slice(0, 2), changed: 5, next: "1" }
      : { records: records.slice(Number(after) + 1), changed: 5, next: null };
  const exportText = async (key: string | null) => {
    let text = "";
    for await (const part of appExportParts(key, read)) text += part;
    return text;
  };
  expect(JSON.parse(await exportText(null))).toEqual({ app, records });
  expect(await exportText("sets")).toBe(
    '\uFEFF"id","\'+Note","Weight"\r\n"0"," é,""\n雪",-2.5\r\n"1","\'  =2+2",-2.5\r\n' +
      '"2","\'@x",-2.5\r\n"3","\'-1",-2.5\r\n"4","\'\tcmd",-2.5\r\n',
  );
});
