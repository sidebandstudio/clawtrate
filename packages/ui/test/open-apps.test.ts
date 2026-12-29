// The apps open in a window (packages/ui/src/apps/open-apps.ts): which places share a session, when
// one is made anew, and what lasts when the last place goes.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type {
  AppSummary,
  AppSource,
  BridgeCommand,
  ClawtrateBridge,
  ClawtrateState,
} from "@clawtrate/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { drawApp, openAlready, openApp, pendingAppWrites } from "../src/apps/open-apps.ts";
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
let refuse = false;
let sent: BridgeCommand[] = [];
let values: [string, string][] | undefined;
const listeners = new Set<(state: ClawtrateState) => void>();
const state = (connected = true) =>
  ({
    connection: { status: connected ? "connected" : "reconnecting", gatewayId: "eng", target: 1 },
    apps: Array.from({ length: 40 }, (_, n) => ({ id: `app-${n}`, changed: 0 })),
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
    sent.push(command);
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
        if (refuse && command.type === "writeApp") return { outcome: "refused", why: "Changed." };
        return { outcome: "taken" };
    }
  },
} as unknown as ClawtrateBridge;

const open = (n = 1, trial = false) => openApp(bridge, "eng", id, n, trial);
const settled = () => new Promise((resolve) => setTimeout(resolve));
const add = { n: 1, ops: [{ op: "add", collection: "sets", values: { reps: 5 } }] };

beforeEach(() => {
  kept.clear();
  refuse = false;
  id = `app-${apps++}`;
  sent = [];
  values = undefined;
  go(true);
});

describe("the apps open in a window", () => {
  it("#6634: two places that open an app at once share its session, and a new version keeps it", async () => {
    const [one, other] = await Promise.all([open(), open()]);
    expect(other).toBe(one);
    expect(sent.filter(({ type }) => type === "readAppSource")).toHaveLength(1);
    expect(await open(2)).toBe(one);
    expect([...one.sources.keys()]).toEqual([1, 2]);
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
      { values: [["a", "3"]] },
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
