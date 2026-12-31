// The apps open in a window (packages/ui/src/apps/open-apps.ts): which places share a session, when
// one is made anew, and what lasts when the last place goes.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  mergePageValues,
  type AppSummary,
  type AppSource,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { extraEntry, keepEntry } from "../src/apps/entry-copy.ts";
import {
  appWritesToDelete,
  drawApp,
  forgetConfirmedWrites,
  openAlready,
  openApp,
  pendingAppWrites,
  sendKeptEntries,
} from "../src/apps/open-apps.ts";
import { forgetAppWrites } from "../src/kept-drafts.ts";

import { AppSurface } from "../src/apps/AppSurface.tsx";
import { BridgeProvider } from "../src/bridge.tsx";

vi.mock("../src/work/InteractivePage.tsx", () => ({ PageSurface: () => null }));

const kept = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  },
});

let id = "";
let apps = 0;
let engine = "eng";
let pairing = "";
let listed = true;
let refuse = false;
let interrupt = false;
let onWrite: (() => void) | undefined;
let sent: BridgeCommand[] = [];
let values: [string, string][] | undefined;
const listeners = new Set<(state: ClawtrateState) => void>();
const state = (connected = true) =>
  ({
    connection: {
      status: connected ? "connected" : "reconnecting",
      ...{ gatewayId: engine, target: 1, ...(pairing && { pairingId: pairing }) },
    },
    discovery: { botsRead: listed ? { gatewayId: engine } : null },
    apps: Array.from({ length: 100 }, (_, n) => ({ id: `app-${n}`, version: 1, changed: 0 })),
  }) as unknown as ClawtrateState;
let now = state();
const go = (connected: boolean) => {
  now = state(connected);
  for (const listener of listeners) listener(now);
};
const bridge = {
  getState: () => now,
  subscribe(listener: (state: ClawtrateState) => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  async invoke(command: BridgeCommand) {
    if (interrupt && command.type === "writeApp") {
      interrupt = false;
      go(false);
      return { outcome: "unknown" };
    }
    sent.push(command);
    if (command.type === "writeApp" || command.type === "setAppValues") onWrite?.();
    switch (command.type) {
      case "readAppSource":
        return { n: command.n!, source: `v${command.n}`, collections: [] } satisfies AppSource;
      case "readApp":
        return { ...(values && { values }) };
      case "readAppRecords":
        return { records: [], next: null, changed: 0 };
      case "readAppChanges": {
        const records = sent.flatMap((write) =>
          write.type === "writeApp" && write.appId === command.appId
            ? write.ops.map((op) => ({ ...op, updatedBy: { kind: "person", you: true } }))
            : [],
        );
        return { records: records.slice(command.after), removed: [], changed: records.length };
      }
      default:
        if (refuse && (command.type === "writeApp" || command.type === "setAppValues"))
          return { outcome: "refused", why: "Changed." };
        return { outcome: "taken" };
    }
  },
} as unknown as ClawtrateBridge;

const open = (n = 1, trial = false) => openApp(bridge, "eng", id, n, trial);
const settled = () => new Promise((resolve) => setTimeout(resolve));
const add = { n: 1, ops: [{ op: "add", collection: "sets", values: { reps: 5 } }] };

beforeEach(() => {
  listeners.clear();
  onWrite = undefined;
  kept.clear();
  refuse = false;
  interrupt = false;
  [engine, pairing, listed] = ["eng", "", true];
  id = `app-${apps++}`;
  sent = [];
  values = undefined;
  go(true);
});

describe("the apps open in a window", () => {
  it("#7139: reopening a refused deletion offers Discard without Try again", async () => {
    const change = { ops: [{ op: "remove", id: "set", collection: "sets", revision: 1 }] };
    kept.set(
      `clawtrate.app-writes.eng.${id}:delete`,
      JSON.stringify({ id: "delete", change, refused: "The entry changed." }),
    );
    const app = await open();
    await settled();
    const summary = { id, version: 1, name: "Sets", saved: true } as AppSummary;
    const bar = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(AppSurface, { app: summary }),
      }),
    );
    expect(bar).toContain("The entry changed");
    expect(bar).toContain("Discard");
    expect(bar).not.toContain("Try again");
    app.session.retry();
    await settled();
    expect(sent.some((command) => command.type === "writeApp")).toBe(false);
    app.session.discard();
    expect(kept.size).toBe(0);
  });

  it("#7139: a refused deletion shows Discard before a different missing edit offers Undo", async () => {
    const change = { ops: [{ op: "remove", id: "set", collection: "sets", revision: 1 }] };
    kept.set(
      `clawtrate.app-writes.eng.${id}:delete`,
      JSON.stringify({ id: "delete", change, refused: "The entry changed." }),
    );
    now = { ...now, connection: { ...now.connection, canOperate: true } };
    const app = await open();
    await settled();
    const page = app.session.open(() => {});
    page.receive({
      appWrite: { n: 1, ops: [{ op: "update", id: "gone", set: { reps: 2 }, seen: { reps: 1 } }] },
    });
    const summary = { id, version: 1, name: "Sets", saved: true } as AppSummary;
    const bar = () =>
      renderToStaticMarkup(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(AppSurface, { app: summary }),
        }),
      );
    expect(app.session.state.unsaved).toBe(2);
    const deletion = bar();
    expect(deletion).toContain("Discard this change");
    expect(deletion).not.toContain("Try again");
    expect(deletion).not.toContain("What changed for Undo");
    app.session.retry();
    await settled();
    expect(sent.some((command) => command.type === "writeApp")).toBe(false);
    app.session.discard();
    const edit = bar();
    expect(edit).toContain("What changed for Undo");
    expect(edit).not.toContain("Discard this change");
    expect(edit).not.toContain("Try again");
    page.close();
    app.stop();
  });

  it("#6634: two places that open an app at once share its session, and a new version keeps it", async () => {
    const [one, other] = await Promise.all([open(), open()]);
    expect(other).toBe(one);
    expect(sent.filter(({ type }) => type === "readAppSource")).toHaveLength(1);
    expect(await open(2)).toBe(one);
    expect([...one.sources.keys()]).toEqual([1, 2]);
  });

  it("#7959: a new pairing on return opens its own session before the old form leaves", async () => {
    pairing = "first";
    go(true);
    const app = await open();
    const leave = drawApp(app, engine, id);
    await settled();
    engine = "other";
    go(true);
    sent = [];
    engine = "eng";
    pairing = "";
    go(true);
    expect(app.session.state.connected).toBe(false);
    pairing = "replacement";
    go(true);
    expect(app.session.state.status).toBe("closed");
    expect(sent).toEqual([]);
    const fresh = await open();
    leave();
    await settled();
    expect(fresh.session.state.status).toBe("ready");
  });

  it("#6634: a trial has a session of its own, which goes with its place", async () => {
    const real = await open();
    const trial = await open(1, true);
    expect(trial).not.toBe(real);
    trial.session.open(() => {}).receive({ appWrite: add });
    const leave = drawApp(trial, "eng", id);
    leave();
    await settled();
    expect(trial.session.state.status).toBe("closed");
    expect(real.session.state.status).toBe("ready");
    expect(sent.some(({ type }) => type === "writeApp")).toBe(false);
  });

  it("#6634: a place drawn anew at once keeps its session", async () => {
    const trial = await open(1, true);
    drawApp(trial, "eng", id)();
    drawApp(trial, "eng", id);
    await settled();
    expect(trial.session.state.status).not.toBe("closed");
  });

  it("#6634: an entry that isn't in keeps its app open, and outlasts the window", async () => {
    const app = await open();
    await settled();
    const leave = drawApp(app, "eng", id);
    go(false);
    app.session.open(() => {}).receive({ appWrite: add });
    leave();
    const mine = id;
    for (let n = 0; n < 8; n++) {
      id = `app-${apps++}`;
      drawApp(await open(), "eng", id)();
      await settled();
    }
    expect(openAlready("eng", mine, 1)).toBe(app);
    expect(app.session.state.unsaved).toBe(1);
    const [key] = kept.keys();
    expect(key).toMatch(`clawtrate.app-writes.eng.${mine}:`);
    app.session.discard();
    expect(kept.size).toBe(0);
  });

  it("#7032: a full queue never discards another window's waiting edit", async () => {
    values = [];
    const prefix = `clawtrate.app-writes.eng.${id}:`;
    for (let n = 0; n <= 200; n++) {
      const entry = { id: String(n), change: { values: [["name", String(n)]] } };
      kept.set(prefix + n, JSON.stringify(entry));
    }
    const app = await open();
    await settled();
    expect(app.session.state.unsaved).toBe(200);
    expect(kept.size).toBe(201);
    app.stop();
  });

  it("#6634: before the page opens, Export counts only restorable writes for this app and engine", () => {
    const prefix = `clawtrate.app-writes.eng.${id}:`;
    const entry = JSON.stringify({ id: "one", change: { values: [["name", "A"]] } });
    kept.set(prefix + "one", entry);
    kept.set(prefix + "broken", JSON.stringify({ id: "broken", change: {} }));
    expect(pendingAppWrites("eng", id)).toBe(1);
    expect(pendingAppWrites("other", id)).toBe(0);
    expect(pendingAppWrites("eng", "other")).toBe(0);
    expect(kept.size).toBe(2);
  });

  it("#6634: a reopened app sends its offline entries in order even if storage returns them backwards", async () => {
    const app = await open();
    await settled();
    go(false);
    const frame = app.session.open(() => {});
    frame.receive({ appWrite: add });
    frame.receive({ appWrite: { n: 2, ops: [{ ...add.ops[0], values: { reps: 7 } }] } });
    app.stop();
    const [first, second] = [...kept];
    kept.clear();
    for (const [key, value] of [second!, first!]) kept.set(key, value);
    go(true);
    await open();
    await settled();
    expect(sent.filter(({ type }) => type === "writeApp")).toMatchObject([
      { ops: [{ values: { reps: 5 } }] },
      { ops: [{ values: { reps: 7 } }] },
    ]);
    expect(kept.size).toBe(0);
  });

  it.each(["discard", "replace"])(
    "#6634: another window can %s a restored write before this window reconnects",
    async (action) => {
      if (action === "replace") values = [["a", "1"]];
      const app = await open();
      go(false);
      app.session.open(() => {}).receive(values ? { kept: [["a", "2"]] } : { appWrite: add });
      app.stop();
      const other = await open();
      await settled();
      expect(other.session.state.unsaved).toBe(1);
      const [key, raw] = [...kept][0]!;
      if (values) kept.set(key, raw.replace('"2"', '"3"'));
      else kept.delete(key);
      go(true);
      await settled();
      expect(sent.filter(({ type }) => type === "writeApp" || type === "setAppValues")).toEqual([]);
      expect(other.session.state.unsaved).toBe(0);
      expect(kept.size).toBe(values ? 1 : 0);
      kept.clear();
    },
  );

  it("#6634: another window's refusal still holds the later edit to that record", async () => {
    const app = await open();
    await settled();
    const frame = app.session.open(() => {});
    frame.receive({ appWrite: add });
    await settled();
    const first = sent.find((command) => command.type === "writeApp")!;
    const record = first.ops[0]!.id;
    go(false);
    for (const reps of [6, 7]) {
      const ops = [{ op: "update", id: record, set: { reps } }];
      frame.receive({ appWrite: { n: reps, ops } });
    }
    expect(kept.size).toBe(2);
    const [key, raw] = [...kept][0]!;
    kept.set(key, JSON.stringify({ ...JSON.parse(raw), refused: "Changed elsewhere." }));
    sent = [];
    go(true);
    await settled();
    expect(sent.filter(({ type }) => type === "writeApp")).toEqual([]);
    expect(app.session.state).toMatchObject({ unsaved: 2, why: "Changed elsewhere." });
    app.session.discard();
    expect(kept.size).toBe(1);
    app.session.discard();
    expect(kept.size).toBe(0);
  });

  it("#6634: a refusal kept only in memory cannot replay a write discarded in another window", async () => {
    const app = await open();
    await settled();
    go(false);
    app.session.open(() => {}).receive({ appWrite: add });
    const [key, original] = [...kept][0]!;
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    refuse = true;
    go(true);
    await settled();
    full.mockRestore();
    expect(app.session.state.why).toBe("Changed.");
    expect(kept.get(key)).toBe(original);
    kept.delete(key);
    app.session.retry();
    await settled();
    expect(sent.filter(({ type }) => type === "writeApp")).toHaveLength(1);
    expect(app.session.state.unsaved).toBe(0);
  });

  it("#6634: discard removes the same write after another window records a refusal", async () => {
    const app = await open();
    go(false);
    app.session.open(() => {}).receive({ appWrite: add });
    const [key, raw] = [...kept][0]!;
    const entry = JSON.parse(raw);
    kept.set(key, JSON.stringify({ ...entry, refused: "Changed." }));
    const other = key.replace(entry.id, "other");
    kept.set(other, JSON.stringify({ ...entry, id: "other" }));
    app.session.discard();
    app.stop();
    expect([...kept.keys()]).toEqual([other]);
    expect((await open()).session.state.unsaved).toBe(1);
  });

  it("#6634: a full store keeps only the entry it couldn’t save when another window discards the first", async () => {
    const app = await open();
    await settled();
    go(false);
    const frame = app.session.open(() => {});
    frame.receive({ appWrite: add });
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    frame.receive({ appWrite: { n: 2, ops: [{ ...add.ops[0], values: { reps: 7 } }] } });
    full.mockRestore();
    expect(kept.size).toBe(1);
    kept.clear();
    go(true);
    await settled();
    expect(sent.filter(({ type }) => type === "writeApp")).toMatchObject([
      { ops: [{ values: { reps: 7 } }] },
    ]);
    expect(app.session.state.unsaved).toBe(0);
  });

  it("#6634: a replacement that cannot fit leaves no stale value to send on a restart", async () => {
    values = [["a", "1"]];
    const app = await open();
    await settled();
    go(false);
    const frame = app.session.open(() => {});
    frame.receive({ kept: [["a", "2"]] });
    expect(kept.size).toBe(1);
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("Full");
    });
    frame.receive({ kept: [["a", "3"]] });
    full.mockRestore();
    expect(kept.size).toBe(0);
    app.stop();
    go(true);
    await open();
    await settled();
    expect(sent.filter(({ type }) => type === "setAppValues")).toMatchObject([
      { was: [["a", "1"]], set: [["a", "3"]] },
    ]);
  });

  it("#6634: only the apps drawn last stay open", async () => {
    const mine = id;
    const app = await open();
    drawApp(app, "eng", id)();
    for (let n = 0; n < 6; n++) {
      id = `app-${apps++}`;
      drawApp(await open(), "eng", id)();
    }
    await settled();
    expect(openAlready("eng", mine, 1)).toBeNull();
    expect(app.session.state.status).toBe("closed");
  });

  it("#6634: an app that was a page starts with what is set on it now, wherever it was set", async () => {
    values = [["deposit", "off"]];
    const app = await open();
    drawApp(app, "eng", id)();
    values = [["deposit", "on"]];
    const again = await open();
    expect(again.session.values()).toEqual([["deposit", "on"]]);
    expect(app.session.state.status).toBe("closed");
  });
});

it("#6940: entries waiting for a purged app or a removed computer go, and no others", () => {
  const key = (app: string) => `clawtrate.app-writes.${app}:write-1`;
  for (const app of ["eng.app", "eng.app-2", "eng-2.app"]) kept.set(key(app), '{"id":"write-1"}');
  forgetAppWrites("eng", "app");
  expect([...kept.keys()]).toEqual([key("eng.app-2"), key("eng-2.app")]);
  forgetAppWrites("eng");
  expect([...kept.keys()]).toEqual([key("eng-2.app")]);
});

describe("the entries an earlier start left waiting", () => {
  /** Make all entries in one offline session. Reopening online would send the first. */
  const leave = async (entries = [5]) => {
    const before = new Set(kept.keys());
    const app = await open();
    await settled();
    go(false);
    const frame = app.session.open(() => {});
    for (const [index, reps] of entries.entries()) {
      frame.receive({
        appWrite: { n: index + 1, ops: [{ op: "add", collection: "sets", values: { reps } }] },
      });
    }
    app.stop();
    go(true);
    sent = [];
    return [...kept.keys()].find((key) => !before.has(key))!;
  };
  const writes = () => sent.filter((each) => each.type === "writeApp");

  it("#7832: go in order and once, without their app being opened", async () => {
    await leave([5, 7]);
    const [first, second] = [...kept.keys()];
    await Promise.all([sendKeptEntries(bridge), sendKeptEntries(bridge)]);
    expect(writes()).toMatchObject([
      { appId: id, writeId: first!.split(":")[1], ops: [{ values: { reps: 5 } }] },
      { appId: id, writeId: second!.split(":")[1], ops: [{ values: { reps: 7 } }] },
    ]);
    await vi.waitFor(() => expect(kept.size).toBe(0));
    await sendKeptEntries(bridge);
    expect(writes()).toHaveLength(2);
  });

  it("#7832: go once when the app is opened at that moment", async () => {
    await leave();
    const all = sendKeptEntries(bridge);
    const app = await open();
    await all;
    await vi.waitFor(() => expect(kept.size).toBe(0));
    expect(writes()).toHaveLength(1);
    expect(app.session.state).toMatchObject({ status: "ready", pending: 0 });
  });

  it("#7832: go from two windows under the one id the engine takes once", async () => {
    const key = await leave();
    vi.resetModules();
    const other = await import("../src/apps/open-apps.ts");
    expect(other.sendKeptEntries).not.toBe(sendKeptEntries);
    await Promise.all([sendKeptEntries(bridge), other.sendKeptEntries(bridge)]);
    await vi.waitFor(() => expect(kept.size).toBe(0));
    expect(writes()).toHaveLength(2);
    expect(new Set(writes().map(({ writeId }) => writeId))).toEqual(new Set([key.split(":")[1]]));
  });

  it("#7832: one the engine refuses stays, isn't sent again, and shows once the app is opened", async () => {
    await leave();
    refuse = true;
    await sendKeptEntries(bridge);
    expect(writes()).toHaveLength(1);
    expect(kept.size).toBe(1);
    const app = await open();
    expect(app.session.state).toMatchObject({ unsaved: 1, why: "Changed." });
    app.stop();
    sent = [];
    await sendKeptEntries(bridge);
    expect(sent).toEqual([]);
    expect(kept.size).toBe(1);
  });

  it.each(["earlier", "current"])(
    "#7961: at start a refused entry holds only edits to its record (%s version)",
    async (version) => {
      const first = await leave([5, 6, 7]);
      const [, second, third] = [...kept.keys()];
      const earlier = JSON.parse(kept.get(first)!);
      if (version === "earlier") delete earlier.pairing;
      const record = earlier.change.ops[0].id;
      const edit = { op: "update", id: record, was: { reps: 5 }, set: { reps: 6 } };
      const refused = JSON.stringify({ ...earlier, refused: "Changed." });
      kept.set(first, refused);
      const later = JSON.parse(kept.get(second!)!);
      kept.set(second!, JSON.stringify({ ...later, change: { ops: [edit] } }));

      await sendKeptEntries(bridge);
      await vi.waitFor(() => expect(kept.size).toBe(2));
      expect(writes()).toMatchObject([
        { writeId: third!.split(":")[1], ops: [{ values: { reps: 7 } }] },
      ]);
      expect(kept.get(first)).toBe(refused);
      expect([...kept.keys()]).toEqual([first, second]);
      const { session } = await open();
      expect(session.state).toMatchObject({ pending: 2, unsaved: 2, why: "Changed." });
      session.discard();
      await settled();
      expect(writes()).toHaveLength(1);
      expect(session.state.review?.items).toMatchObject([{ op: edit }]);
    },
  );

  it("#7961: an earlier entry still waiting to go keeps the app for opening", async () => {
    const first = await leave([5, 7]);
    const { pairing: _made, ...earlier } = JSON.parse(kept.get(first)!);
    kept.set(first, JSON.stringify(earlier));
    const before = [...kept];
    await sendKeptEntries(bridge);
    expect(sent).toEqual([]);
    expect([...kept]).toEqual(before);
    await open();
    await vi.waitFor(() => expect(kept.size).toBe(0));
    expect(writes()).toHaveLength(2);
  });

  it("#7961: a record and a page setting wait together until the app opens", async () => {
    values = [["a", "1"]];
    const app = await open();
    await settled();
    go(false);
    const frame = app.session.open(() => {});
    frame.receive({ kept: [["a", "2"]] });
    frame.receive({ appWrite: add });
    const waiting = [...kept];
    expect(waiting).toHaveLength(2);
    app.stop();
    go(true);
    sent = [];
    await sendKeptEntries(bridge);
    await settled();
    expect(sent).toEqual([]);
    expect([...kept]).toEqual(waiting);
    await open();
    await vi.waitFor(() => expect(kept.size).toBe(0));
    expect(writes()).toHaveLength(1);
    expect(sent.filter((each) => each.type === "setAppValues")).toMatchObject([
      { was: values, set: [["a", "2"]] },
    ]);
  });

  it("#7832: go one app after the other, and only once the engine has said its apps", async () => {
    const one = id;
    await leave();
    const two = (id = `app-${apps++}`);
    await leave();
    listed = false;
    go(true);
    await sendKeptEntries(bridge);
    expect(sent).toEqual([]);
    listed = true;
    go(true);
    await sendKeptEntries(bridge);
    const order = sent.flatMap((each) =>
      each.type === "readAppSource" || each.type === "writeApp" ? [[each.type, each.appId]] : [],
    );
    expect(order).toEqual([
      ["readAppSource", one],
      ["writeApp", one],
      ["readAppSource", two],
      ["writeApp", two],
    ]);
  });

  it("#7832: stay when someone else made them, on another engine, or before entries said whose they are", async () => {
    pairing = "device-a";
    go(true);
    const key = await leave();
    pairing = "device-b";
    go(true);
    await sendKeptEntries(bridge);
    [engine, pairing] = ["other", "device-a"];
    go(true);
    await sendKeptEntries(bridge);
    engine = "eng";
    go(true);
    const entry = kept.get(key)!;
    const { pairing: _made, ...before } = JSON.parse(entry);
    kept.set(key, JSON.stringify(before));
    await sendKeptEntries(bridge);
    expect(sent).toEqual([]);
    kept.set(key, entry);
    await sendKeptEntries(bridge);
    expect(writes()).toHaveLength(1);
  });

  it.each(["open", "start"])("a kept entry waits for its pairing on %s", async (when) => {
    pairing = "device-a";
    go(true);
    await leave();
    const before = [...kept];
    pairing = "device-b";
    go(true);
    const start = when === "start" ? sendKeptEntries(bridge) : undefined;
    const app = await open();
    await start;
    await settled();
    expect(writes()).toEqual([]);
    expect(app.session.state.pending).toBe(0);
    app.session.open(() => {}).receive({ appWrite: add });
    await settled();
    expect(writes()).toMatchObject([{ pairingId: "device-b" }]);
    expect([...kept]).toEqual(before);
    app.stop();
    pairing = "device-a";
    go(true);
    await open();
    await settled();
    expect(writes().map((write) => write.pairingId)).toEqual(["device-b", "device-a"]);
    expect(kept.size).toBe(0);
  });

  it("startup resumes only this pairing’s entries in the same app", async () => {
    pairing = "device-a";
    go(true);
    const first = await leave([5, 7]);
    const [, second] = [...kept.keys()];
    const entry = JSON.parse(kept.get(second!)!);
    kept.set(second!, JSON.stringify({ ...entry, pairing: "device-b" }));
    const waiting = kept.get(second!);
    await sendKeptEntries(bridge);
    await vi.waitFor(() => expect(kept.has(first)).toBe(false));
    expect(writes()).toMatchObject([{ pairingId: "device-a", ops: [{ values: { reps: 5 } }] }]);
    expect(kept.get(second!)).toBe(waiting);
    pairing = "device-b";
    go(true);
    await sendKeptEntries(bridge);
    await vi.waitFor(() => expect(kept.size).toBe(0));
    expect(writes().map((write) => write.pairingId)).toEqual(["device-a", "device-b"]);
  });

  it("a drawn app reopens with a fresh session while a reply is on its way", async () => {
    pairing = "device-a";
    go(true);
    await leave([5, 7]);
    const before = [...kept];
    go(false);
    const app = await open();
    const release = drawApp(app, engine, id);
    const frame = app.session.open(() => {});
    onWrite = () => {
      onWrite = undefined;
      pairing = "device-b";
      go(true);
    };
    go(true);
    await settled();
    expect(app.session.state.status).toBe("closed");
    frame.receive({ appWrite: add });
    release();
    const next = await open();
    await settled();
    expect(next.session.state.pending).toBe(0);
    expect(writes()).toMatchObject([{ pairingId: "device-a", ops: [{ values: { reps: 5 } }] }]);
    expect([...kept]).toEqual(before);
    pairing = "device-a";
    go(true);
    await sendKeptEntries(bridge);
    await vi.waitFor(() => expect(kept.size).toBe(0));
    expect(writes()).toMatchObject([
      { pairingId: "device-a", ops: [{ values: { reps: 5 } }] },
      { pairingId: "device-a", ops: [{ values: { reps: 7 } }] },
    ]);
  });

  it("a discarded entry stays gone when this window cannot read storage", async () => {
    const app = await open();
    await settled();
    go(false);
    const unavailable = () => {
      throw new Error("Unavailable");
    };
    const read = vi.spyOn(localStorage, "getItem").mockImplementation(unavailable);
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(unavailable);
    try {
      app.session.open(() => {}).receive({ appWrite: add });
      expect(app.atRisk()).toBe(1);
      app.session.discard();
      app.stop();
      expect((await open()).session.state.pending).toBe(0);
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
    go(true);
    await settled();
    expect(writes()).toEqual([]);
  });

  it("#8059: a session waits for its pairing even if the app opens again", async () => {
    pairing = "device-a";
    go(true);
    const app = await open();
    await settled();
    go(false);
    pairing = "";
    go(true);
    expect(app.session.state.status).not.toBe("closed");
    await expect(open()).rejects.toThrow();
    pairing = "device-a";
    go(true);
    expect(await open()).toBe(app);
  });

  it("a new pairing starts a fresh read while the previous one finishes", async () => {
    pairing = "device-a";
    go(true);
    const first = open();
    pairing = "device-b";
    go(true);
    const next = open();
    await expect(first).rejects.toThrow();
    expect((await next).session.state.status).not.toBe("closed");
    expect(sent.filter((each) => each.type === "readApp")).toHaveLength(2);
  });

  it("opening an app resumes an earlier entry under its original write id", async () => {
    const key = await leave();
    const { pairing: _made, ...entry } = JSON.parse(kept.get(key)!);
    kept.set(key, JSON.stringify(entry));
    await sendKeptEntries(bridge);
    expect(sent).toEqual([]);
    await open();
    await settled();
    expect(writes()).toMatchObject([{ writeId: entry.id }]);
    expect(kept.size).toBe(0);
  });

  it("#7832: a send interrupted by a disconnect resumes only for the same pairing", async () => {
    pairing = "device-a";
    go(true);
    const first = await leave([5, 7]);
    interrupt = true;
    await sendKeptEntries(bridge);
    expect(now.connection.status).toBe("reconnecting");
    expect(kept.size).toBe(2);

    pairing = "device-b";
    go(true);
    await sendKeptEntries(bridge);
    await settled();
    expect(writes()).toEqual([]);
    expect(kept.size).toBe(2);

    go(false);
    pairing = "device-a";
    go(true);
    await sendKeptEntries(bridge);
    await vi.waitFor(() => expect(kept.size).toBe(0));
    expect(writes()).toMatchObject([
      { writeId: first.split(":")[1], ops: [{ values: { reps: 5 } }] },
      { ops: [{ values: { reps: 7 } }] },
    ]);
  });

  it("#7832: an app still on screen accepts entries in its new session after pairing again", async () => {
    pairing = "device-a";
    go(true);
    const app = await open();
    const release = drawApp(app, engine, id);
    await settled();
    pairing = "device-b";
    go(true);
    expect(app.session.state.status).toBe("closed");
    release();
    const next = await open();
    next.session.open(() => {}).receive({ appWrite: add });
    await settled();
    expect(writes()).toMatchObject([{ pairingId: "device-b" }]);
    expect(next.session.state.pending).toBe(0);
  });

  it("#7832: pairing again closes the drawn session and keeps its waiting entries", async () => {
    pairing = "device-a";
    go(true);
    const app = await open();
    const release = drawApp(app, engine, id);
    await settled();
    go(false);
    app.session.open(() => {}).receive({ appWrite: add });
    expect(kept.size).toBe(1);
    const waiting = [...kept];
    pairing = "device-b";
    go(true);
    release();
    await settled();
    expect(app.session.state.status).toBe("closed");
    expect(writes()).toEqual([]);
    expect([...kept]).toEqual(waiting);
  });

  it.each(["computer", "pairing"])(
    "#7032: a held page change is reviewed only on its original %s",
    async (switching) => {
      pairing = "first";
      values = [["note", "saved"]];
      go(true);
      const app = await open();
      const leave = drawApp(app, engine, id);
      await settled();
      refuse = true;
      app.session.open(() => {}).receive({ kept: [["note", "mine"]] });
      await settled();
      const shown = app.session.state;
      expect(shown.review?.canRetry).toBe(true);
      const held = [...kept];
      refuse = false;
      sent = [];
      if (switching === "computer") engine = "other";
      else pairing = "next";
      go(true);
      await sendKeptEntries(bridge);
      const other = await openApp(bridge, engine, id, 1, false);
      await settled();
      expect(other.session.state.pending).toBe(0);
      expect(other.session.values()).toEqual(values);
      app.session.retry(shown);
      expect([...kept]).toEqual(held);
      other.stop();
      engine = "eng";
      pairing = "first";
      values = [["note", "newer"]];
      go(true);
      const { session } = await open();
      await settled();
      expect(session.values()).toEqual([["note", "mine"]]);
      expect(session.state.review?.page?.before).toEqual(values);
      expect(sent.some(({ type }) => type === "setAppValues")).toBe(false);
      session.retry(session.state);
      await settled();
      expect(sent.filter(({ type }) => type === "setAppValues")).toMatchObject([
        { pairingId: "first", was: values, set: [["note", "mine"]] },
      ]);
      expect(kept.size).toBe(0);
      leave();
    },
  );

  it("#7832: a whole page from an older app waits until it is opened", async () => {
    const entry = { id: "old", pairing, change: { values: [["a", "2"]] }, refused: null };
    kept.set(`clawtrate.app-writes.eng.${id}:old`, JSON.stringify(entry));
    await sendKeptEntries(bridge);
    expect(sent).toEqual([]);
    expect(kept.size).toBe(1);
  });

  it("#7032: editing offline cannot overwrite a retry another window started", async () => {
    values = [["fruit", "Pear"]];
    const app = await open();
    await settled();
    go(false);
    const frame = app.session.open(() => {});
    frame.receive({ kept: [["fruit", "Plum"]] });
    const [key, raw] = [...kept][0]!;
    const retry = JSON.stringify({ ...JSON.parse(raw), attempt: "other" });
    kept.set(key, retry);
    frame.receive({ kept: [["fruit", "Apple"]] });
    expect(kept.get(key)).toBe(retry);
    expect(kept.size).toBe(2);
    app.stop();
  });

  it.each(["retry", "second retry", "discard", "stale discard", "delivery"])(
    "#7032: two windows keep the correction after the original edit (%s)",
    async (action) => {
      const apple: [string, string][] = [["fruit", "Apple"]];
      const plum: [string, string][] = [["fruit", "Plum"]];
      values = [["fruit", "Pear"]];
      let deliver = true;
      const receipts: string[] = [];
      const shared = {
        ...bridge,
        async invoke(command: BridgeCommand) {
          if (command.type !== "setAppValues") return bridge.invoke(command);
          receipts.push(command.writeId);
          if (!deliver) return new Promise(() => {});
          const result = mergePageValues(values!, command.was, command.set);
          if ("refused" in result) return { outcome: "refused", why: result.refused };
          values = result;
          return { outcome: "taken" };
        },
      } as ClawtrateBridge;
      const a = await openApp(shared, engine, id, 1, false);
      await settled();
      const frame = a.session.open(() => {});
      values = apple;
      frame.receive({ kept: plum });
      await settled();
      frame.receive({ kept: apple });
      expect(a.session.state.unsaved).toBe(2);

      vi.resetModules();
      const other = await import("../src/apps/open-apps.ts");
      const b = await other.openApp(shared, engine, id, 1, false);
      await settled();
      if (action === "second retry") {
        values = [["fruit", "Pear"]];
        a.session.retry();
        await settled();
        expect(a.session.state.unsaved).toBe(2);
      }
      deliver = action === "delivery";
      if (action === "discard") a.session.discard();
      else a.session.retry();
      await settled();
      a.stop();

      deliver = true;
      const attempt = receipts.at(-1);
      if (action === "stale discard") b.session.discard();
      else if (action !== "delivery") b.session.retry();
      await settled();
      if (action === "discard") {
        expect(b.session.state.why).toBe("An earlier change was discarded. Check this one.");
        b.session.retry();
      } else if (action !== "delivery") {
        expect(b.session.state.unsaved).toBe(2);
        expect(b.session.state.review?.id).toBe(attempt);
        expect(kept.size).toBe(2);
        if (action === "second retry") b.session.retry();
      }
      if (action === "delivery" || action === "stale discard") {
        go(false);
        go(true);
      }
      await settled();
      if (action !== "retry") expect(b.session.state.pending).toBe(0);
      b.stop();

      const restarted = await openApp(shared, engine, id, 1, false);
      await settled();
      if (action !== "delivery" && action !== "discard") expect(receipts.at(-2)).toBe(attempt);
      expect(values).toEqual(apple);
      expect(restarted.session.state.pending).toBe(0);
      expect(kept.size).toBe(0);
      restarted.stop();
    },
  );

  it.each(["full", "read-only"])(
    "#8163: Discard only lets go of a retry when %s storage keeps its receipt",
    async (storage) => {
      go(false);
      values = [["note", "a".repeat(1000)]];
      const key = `clawtrate.app-writes.eng.${id}:one`;
      const change = { before: [], values: [["note", "mine"]] };
      const entry = { id: "one", attempt: "retry", order: 1, change, refused: null, pairing };
      const raw = JSON.stringify(entry);
      kept.set(key, raw);
      const app = await open();
      const limited = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
        if (storage === "read-only" || value.length > raw.length) throw new Error("Full");
        kept.set(key, value);
      });
      app.session.discard();
      limited.mockRestore();
      if (storage === "read-only") {
        expect(kept.get(key)).toBe(raw);
        expect(app.session.values()).toEqual(change.values);
        expect(app.session.state).toMatchObject({ pending: 1, unsaved: 1 });
        expect(app.session.state.why).toContain("discard");
        app.session.discard();
      }
      expect(JSON.parse(kept.get(key)!)).toEqual({ ...entry, change: { discarded: true } });
      expect(app.session.state).toMatchObject({ pending: 0, unsaved: 0, why: null });
      expect(app.session.values()).toEqual(values);
      app.stop();
    },
  );

  it.each(["restart", "other window", "already saved", "already refused", "lost reply"])(
    "#8163: Discard offline restores the saved page while the retry settles (%s)",
    async (when) => {
      const apple: [string, string][] = [["fruit", "Apple"]];
      const plum: [string, string][] = [["fruit", "Plum"]];
      values = apple;
      go(false);
      const key = `clawtrate.app-writes.eng.${id}:one`;
      const change = { before: apple, values: plum };
      kept.set(
        key,
        JSON.stringify({ id: "one", attempt: "retry", pairing, change, refused: null }),
      );
      const other = when === "other window" ? await open() : null;
      vi.resetModules();
      const tab = await import("../src/apps/open-apps.ts");
      const app = await tab.openApp(bridge, engine, id, 1, false);
      const refresh = vi.fn();
      app.session.open(() => {}, refresh);
      expect(app.session.values()).toEqual(plum);
      app.session.discard();
      expect(app.session.values()).toEqual(apple);
      expect(refresh).toHaveBeenCalledWith(null);
      expect(app.session.state).toMatchObject({ pending: 0, unsaved: 0 });
      expect(app.session.state.review).toBeUndefined();
      app.stop();
      expect(tab.pendingAppWrites(engine, id)).toBe(0);
      const back = other ?? (await open());
      if (!other) {
        expect(back.session.values()).toEqual(apple);
        expect(back.session.state).toMatchObject({ pending: 0, unsaved: 0 });
      }
      refuse = when === "already refused";
      if (when === "already saved") onWrite = () => void (values = plum);
      if (when === "lost reply")
        onWrite = () => {
          throw new Error("No reply");
        };
      go(true);
      await settled();
      if (when === "lost reply") {
        expect(back.session.state).toMatchObject({ status: "failed", pending: 0, unsaved: 0 });
        onWrite = undefined;
        back.session.retry();
        await settled();
      }
      const writes = sent.filter(({ type }) => type === "setAppValues");
      expect(writes).toHaveLength(when === "lost reply" ? 3 : 1);
      for (const write of writes)
        expect(write).toMatchObject({ writeId: "retry", was: [], set: [] });
      expect(back.session.values()).toEqual(when === "already saved" ? plum : apple);
      expect(back.session.state).toMatchObject({ pending: 0, unsaved: 0 });
      expect(kept.size).toBe(0);
      back.stop();
    },
  );

  it("#7032: a refused page edit stays held after a restart", async () => {
    const change = { before: [["a", "1"]], values: [["a", "2"]] };
    const entry = { id: "held", pairing, change, refused: "Changed." };
    kept.set(`clawtrate.app-writes.eng.${id}:held`, JSON.stringify(entry));
    await sendKeptEntries(bridge);
    expect(sent).toEqual([]);
    expect([...kept.values()]).toEqual([JSON.stringify(entry)]);
  });

  it.each([1, 2])(
    "#7032: an offline page edit and undo go in order under their original ids (%i windows)",
    async (windows) => {
      values = [["a", "1"]];
      const app = await open();
      await settled();
      go(false);
      const frame = app.session.open(() => {});
      const changed = [["a", "2"]];
      frame.receive({ kept: changed });
      frame.receive({ kept: values });
      app.stop();
      const [first, second] = [...kept];
      kept.clear();
      for (const [key, value] of [second!, first!]) kept.set(key, value);
      go(true);
      sent = [];
      const senders = [sendKeptEntries];
      if (windows === 2) {
        vi.resetModules();
        senders.push((await import("../src/apps/open-apps.ts")).sendKeptEntries);
      }
      await Promise.all(senders.map((send) => send(bridge)));
      const writes = sent.filter((command) => command.type === "setAppValues");
      expect([...new Map(writes.map((write) => [write.writeId, write])).values()]).toMatchObject([
        { writeId: first![0].split(":")[1], was: values, set: changed },
        { writeId: second![0].split(":")[1], was: changed, set: values },
      ]);
      expect(kept.size).toBe(0);
      if (windows === 1) expect(writes).toHaveLength(2);
    },
  );
});

it("#7132: only a saved app with changes allowed points to What changed for a deleted entry", async () => {
  const app = await open();
  await settled();
  app.session
    .open(() => {})
    .receive({
      appWrite: { n: 1, ops: [{ op: "update", id: "gone", set: { reps: 2 }, seen: { reps: 1 } }] },
    });
  const bar = (saved: boolean, canOperate: boolean) => {
    now = { ...now, connection: { ...now.connection, canOperate } };
    const summary = { id, version: 1, name: "Sets", saved } as AppSummary;
    return renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(AppSurface, { app: summary }),
      }),
    );
  };
  expect(bar(true, true)).toContain("What changed");
  expect(bar(true, true)).not.toContain("Try again");
  expect(bar(true, true)).toContain("Discard");
  expect(bar(false, true)).not.toContain("What changed");
  expect(bar(true, false)).not.toContain("What changed");
});

it("#8450: Delete for good forgets the saved entry it counted, also beside an unsaved edit of it", () => {
  const key = "clawtrate.app-writes.eng.purged:1";
  const entry = (text: string) => JSON.stringify({ id: "1", change: { values: [["note", text]] } });
  keepEntry(key, entry("mine"), entry("first"));
  localStorage.setItem(key, entry("theirs"));
  const counted = appWritesToDelete("eng", "purged");
  expect([...counted.values()]).toEqual([entry("theirs")]);
  forgetConfirmedWrites(counted);
  expect(localStorage.getItem(key)).toBeNull();
  expect(extraEntry(key)?.value).toBe(entry("mine"));
});
