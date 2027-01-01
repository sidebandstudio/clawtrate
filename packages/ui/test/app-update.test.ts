// The page worker and the display that passes its writes to the host.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

it("#7317: both forms of update send the list the page used, even for another list's entry", () => {
  const worker = readFileSync(new URL("../../engine/pages/worker.js", import.meta.url), "utf8");
  const display = readFileSync(new URL("../../engine/pages/display.js", import.meta.url), "utf8");
  const parse = runInNewContext(
    display.slice(display.indexOf("  const MAX_APP_OPS"), display.indexOf("  const body =")) +
      "\nappWriteOf",
    { TextEncoder },
  ) as (data: object) => unknown;
  const messages: unknown[] = [];
  const { told, app } = runInNewContext(
    worker.slice(worker.indexOf("let told ="), worker.indexOf("const rectOf =")) +
      "\n({ told, app: env.app })",
    {
      asApp: { connected: true },
      env: {},
      invalidate() {},
      send: ({ appWrite }: { appWrite: object }) => messages.push(parse(appWrite)),
    },
  ) as {
    told(message: object): void;
    app: {
      records(key: string): {
        items: { id: string }[];
        update(entry: object | string, set: object): Promise<unknown>;
      };
    };
  };
  const walk = { id: "row", collection: "walks", values: { note: "early" } };
  told({ appRecords: { changed: [walk], removed: [] } });
  const entry = app.records("walks").items[0]!;
  const meals = app.records("meals");
  const set = { note: "later" };
  void meals.update(entry, set);
  void meals.update(entry.id, set);
  const edit = { op: "update", id: entry.id, set };
  expect(messages).toEqual([
    { n: 1, ops: [{ ...edit, collection: "meals", seen: walk.values }] },
    { n: 2, ops: [{ ...edit, collection: "meals" }] },
  ]);
  const earlier = { n: 3, ops: [edit] };
  expect(parse(earlier)).toEqual(earlier);
  expect(parse({ n: 4, ops: [{ ...edit, collection: null }] })).toBeNull();
});

it("#7317: an app design check refuses the wrong list before changing the sample", () => {
  const host = readFileSync(new URL("../../engine/pages/check-host.js", import.meta.url), "utf8");
  const replies: unknown[] = [];
  const said = { writes: [] };
  const write = runInNewContext(
    host.slice(host.indexOf("  const shown ="), host.indexOf("  window.addEventListener")) +
      "\nwrite",
    { collections: [], said },
  ) as (view: object, request: object) => void;
  const walk = { id: "a", collection: "walks", values: { note: "early" } };
  const kept = new Map([[walk.id, walk]]);
  const contentWindow = { postMessage: (message: object) => replies.push(message) };
  const view = { kept, element: { contentWindow } };
  const edit = { op: "update", collection: "meals", id: "a", set: { note: "later" } };
  for (const op of [edit, { ...edit, seen: walk.values }]) {
    write(view, { n: 1, ops: [op] });
    expect(replies.pop()).toMatchObject({
      appReply: { n: 1, error: "That entry belongs to another list." },
    });
    expect(kept.get("a")).toBe(walk);
    expect(said.writes).toEqual([]);
  }
});
