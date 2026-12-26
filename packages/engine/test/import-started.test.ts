// An import.start whose answer never reached its app, found and settled by the start's own id:
// `import.started` reads what became of it, `import.settle` decides it once. Each case goes through
// real sockets, the start and the settle on connections of their own, as two apps' would.
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { ENGINE_PROTOCOL, EVENT_RETENTION_MS, type EngineRecord } from "../src/index.ts";
import type { Decider } from "../src/types.ts";
import { NOT_SETTLEABLE, SETTLED_LINE } from "../src/import/started.ts";
import { settleIdOf } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Peer } from "./socket.ts";

// A credential that may read and operate, never manage.
const OPERATOR = "operator-secret-6d1f-42a8-b0c7-93e5";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === OPERATOR
        ? ["read", "operate"]
        : real.credentialScopes(credential, ownerSecret),
  };
});

const START = { home: "hermes-0123456789abcdef", bots: ["x"], agent: "codex" };
/** A start's own id, as an app makes one for each press. */
const startId = () => `import-start:${randomBytes(16).toString("hex")}`;

let frames = 0;
/** One frame and its answer: a read's value, a command's `made`, or `{ refused }`. */
async function ask(peer: Peer, t: "read" | "command", kind: string, payload: object, id?: string) {
  const frameId = id ?? `frame-${++frames}`;
  peer.send({ t, id: frameId, kind, payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.id !== frameId) continue;
    if (frame.ok !== true) return { refused: frame.reason };
    return t === "read" ? frame.value : frame.made;
  }
}
const read = (peer: Peer, commandId: string) => ask(peer, "read", "import.started", { commandId });
/** A settle of the start `commandId`, under the one id made from it unless `id` is given. */
const settle = (peer: Peer, commandId: string, id = settleIdOf(commandId)) =>
  ask(peer, "command", "import.settle", { commandId }, id);
const start = (peer: Peer, id: string, payload: object = START) =>
  ask(peer, "command", "import.start", payload, id);

/** A record and its server; `deciders` only for the record as first opened, an older engine's. */
async function engine(deciders?: Record<string, Decider>) {
  const path = recordPath();
  let record: EngineRecord = testRecord(path, deciders === undefined ? {} : { deciders });
  let { port } = await serve(record);
  const rows = (sql: string, ...values: string[]) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db.prepare(sql).all(...values);
    } finally {
      db.close();
    }
  };
  return {
    peer: () => owner(port),
    async operator() {
      const peer = await connect(port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
      expect(await peer.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
      return peer;
    },
    imports: () => rows("SELECT id, status FROM imports"),
    /** Every row of the tables a start could touch. */
    facts: () =>
      ["imports", "effects", "events", "receipts"].map((t) => rows(`SELECT * FROM ${t}`)),
    events: () => Number(rows("SELECT count(*) AS n FROM events")[0]?.n),
    receipt: (id: string) => rows("SELECT * FROM receipts WHERE command_id = ?", id)[0],
    record: () => record,
    async reopen() {
      record.close();
      record = testRecord(path);
      ({ port } = await serve(record));
    },
    prune: () => record.prune(Date.now() + EVENT_RETENTION_MS + 1),
  };
}

describe("import.started, a read", () => {
  it("says a start taken, with its import; refused, with its words; and no receipt yet", async () => {
    const e = await engine();
    const app = await e.peer();
    const taken = startId();
    const [importId] = (await start(app, taken)) as string[];
    const refused = startId();
    expect(await start(app, refused, { ...START, agent: "nobody" })).toEqual({
      refused: "Choose an agent for the bots.",
    });
    const other = await e.peer();
    expect(await read(other, taken)).toEqual({ state: "started", importId });
    expect(await read(other, refused)).toEqual({
      state: "refused",
      refused: "Choose an agent for the bots.",
    });
    expect(await read(other, startId())).toEqual({ state: "no-receipt" });
  });

  it("reads an older app's start under its own id; another kind's id reads as no receipt", async () => {
    const e = await engine();
    const app = await e.peer();
    const [importId] = (await start(app, "c1a2b3:7")) as string[];
    expect(await read(app, "c1a2b3:7")).toEqual({ state: "started", importId });
    await ask(app, "command", "task.create", { botId: "bot-1" }, "c1a2b3:8");
    expect(e.receipt("c1a2b3:8")).toBeDefined();
    expect(await read(app, "c1a2b3:8")).toEqual({ state: "no-receipt" });
  });

  it("answers the same after a restart and after events are pruned", async () => {
    const e = await engine();
    const taken = startId();
    const [importId] = (await start(await e.peer(), taken)) as string[];
    await e.reopen();
    expect(await read(await e.peer(), taken)).toEqual({ state: "started", importId });
    expect(e.prune()).toBeGreaterThan(0);
    expect(e.events()).toBe(0);
    await e.reopen();
    expect(await read(await e.peer(), taken)).toEqual({ state: "started", importId });
  });

  it("is refused without manage, and a bad id is a bad read", async () => {
    const e = await engine();
    const taken = startId();
    await start(await e.peer(), taken);
    const operator = await e.operator();
    expect(await read(operator, taken)).toEqual({ refused: "not allowed" });
    const app = await e.peer();
    for (const commandId of ["", 7, "x".repeat(257)]) {
      expect(await ask(app, "read", "import.started", { commandId })).toEqual({
        refused: "Bad read.",
      });
    }
  });
});

describe("import.settle, one decision", () => {
  it("the start first: it stands, reported with its import, and keeps running", async () => {
    const e = await engine();
    const id = startId();
    const [importId] = (await start(await e.peer(), id)) as string[];
    const events = e.events();
    const settler = await e.peer();
    expect(await settle(settler, id)).toEqual([importId]);
    expect(e.events()).toBe(events);
    expect(e.imports()).toEqual([{ id: importId, status: "running" }]);
    expect(await read(settler, id)).toEqual({ state: "started", importId });
  });

  it("a start refused first stands refused: settled with nothing made, the refusal still read", async () => {
    const e = await engine();
    const id = startId();
    await start(await e.peer(), id, { ...START, bots: [] });
    const settler = await e.peer();
    expect(await settle(settler, id)).toEqual([]);
    expect(await read(settler, id)).toEqual({
      state: "refused",
      refused: "Choose the bots to bring over.",
    });
    expect(e.receipt(id)?.kind).toBe("import.start");
  });

  it("the settle first: the start arriving later is given the settled refusal and never runs", async () => {
    const e = await engine();
    const id = startId();
    const settler = await e.peer();
    const events = e.events();
    expect(await settle(settler, id)).toEqual([]);
    expect(e.receipt(id)).toMatchObject({
      kind: "import.settled",
      status: "refused",
      error: SETTLED_LINE,
      made_json: "[]",
    });
    expect(await start(await e.peer(), id)).toEqual({ refused: SETTLED_LINE });
    expect(e.imports()).toEqual([]);
    expect(e.events()).toBe(events);
    // The record's repeat path answered it: nothing was decided for the start.
    const again = e.record().commit({ id, kind: "import.start", payload: START, at: 1 });
    expect(again.committed).toBe(false);
    expect(again.receipt).toMatchObject({ kind: "import.settled", status: "refused" });
    expect(await read(settler, id)).toEqual({ state: "settled" });
    // A fresh start takes another press, under another id.
    const fresh = startId();
    const [freshImport] = (await start(await e.peer(), fresh)) as string[];
    expect(await read(settler, fresh)).toEqual({ state: "started", importId: freshImport });
  });

  it("a lost settle answer: the same settle again gets its stored answer, and the read holds after pruning and a restart", async () => {
    const e = await engine();
    const id = startId();
    expect(await settle(await e.peer(), id)).toEqual([]);
    expect(await settle(await e.peer(), id)).toEqual([]);
    expect(e.receipt(settleIdOf(id))).toMatchObject({ kind: "import.settle", status: "accepted" });
    e.prune();
    await e.reopen();
    const later = await e.peer();
    expect(await settle(later, id)).toEqual([]);
    expect(await read(later, id)).toEqual({ state: "settled" });
    // A settle of a start that was taken: the same import, each time, and it keeps running.
    const taken = startId();
    const [importId] = (await start(later, taken)) as string[];
    expect(await settle(later, taken)).toEqual([importId]);
    await e.reopen();
    expect(await settle(await e.peer(), taken)).toEqual([importId]);
    expect(e.imports()).toEqual([{ id: importId, status: "running" }]);
  });

  it("a caller that lost manage gets the ordinary refusal on a repeat, never the stored answer", async () => {
    const e = await engine();
    const settled = startId();
    const taken = startId();
    const owner = await e.peer();
    await settle(owner, settled);
    const [importId] = (await start(owner, taken)) as string[];
    expect(await settle(owner, taken)).toEqual([importId]);
    const operator = await e.operator();
    for (const id of [settled, taken]) {
      expect(await settle(operator, id)).toEqual({ refused: "not allowed" });
      expect(await read(operator, id)).toEqual({ refused: "not allowed" });
    }
  });

  it("a settle's id reused for another target, or an id another kind took, gives nothing back", async () => {
    const e = await engine();
    const app = await e.peer();
    const first = startId();
    const [importId] = (await start(app, first)) as string[];
    expect(await settle(app, first)).toEqual([importId]);
    const stored = e.receipt(settleIdOf(first));
    // The same settle id, naming another start: refused before the record, nothing given back.
    const other = startId();
    expect(await settle(app, other, settleIdOf(first))).toEqual({ refused: NOT_SETTLEABLE });
    expect(e.receipt(settleIdOf(first))).toEqual(stored);
    expect(e.receipt(other)).toBeUndefined();
    // An id a command of another kind took: refused the same, its receipt neither given nor changed.
    await ask(app, "command", "task.create", { botId: "bot-1" }, "c0ffee:1");
    const created = e.receipt("c0ffee:1");
    expect(await settle(app, other, "c0ffee:1")).toEqual({ refused: NOT_SETTLEABLE });
    expect(e.receipt("c0ffee:1")).toEqual(created);
    // A settle's id is for import.settle alone.
    expect(await ask(app, "command", "task.create", { botId: "bot-1" }, settleIdOf(other))).toEqual(
      {
        refused: "reserved id",
      },
    );
    expect(e.receipt(settleIdOf(other))).toBeUndefined();
  });

  it("reads the start's own refusal apart from a settle's", async () => {
    const e = await engine();
    const app = await e.peer();
    const refused = startId();
    await start(app, refused, { ...START, bots: [] });
    const settled = startId();
    expect(await settle(app, refused)).toEqual([]);
    expect(await settle(app, settled)).toEqual([]);
    expect(await read(app, refused)).toEqual({
      state: "refused",
      refused: "Choose the bots to bring over.",
    });
    expect(await read(app, settled)).toEqual({ state: "settled" });
  });

  it("another manage app settles as the sender would; one without manage may not", async () => {
    const e = await engine();
    const id = startId();
    const operator = await e.operator();
    expect(await settle(operator, id)).toEqual({ refused: "not allowed" });
    expect(e.receipt(id)).toBeUndefined();
    expect(await settle(await e.peer(), id)).toEqual([]);
    expect(await start(await e.peer(), id)).toEqual({ refused: SETTLED_LINE });
  });

  it("refuses every other target in the same words, reading and changing nothing kept under it", async () => {
    const e = await engine();
    const app = await e.peer();
    // An older app's start, a command of another kind, and an id the next command would take.
    await start(app, "c9d8e7:1");
    await ask(app, "command", "task.create", { botId: "bot-1" }, "c9d8e7:2");
    const kept = ["c9d8e7:1", "c9d8e7:2"].map((id) => e.receipt(id));
    const targets = [
      "c9d8e7:1",
      "c9d8e7:2",
      "c9d8e7:3",
      "effect:abc",
      "import-start:ABCDEF0123456789abcdef0123456789",
      "import-start:0123",
      settleIdOf(startId()),
      "",
      42,
    ];
    for (const commandId of targets) {
      const asked = `settle-${++frames}`;
      expect(await ask(app, "command", "import.settle", { commandId }, asked)).toEqual({
        refused: NOT_SETTLEABLE,
      });
      expect(e.receipt(asked)).toBeUndefined();
    }
    expect(["c9d8e7:1", "c9d8e7:2"].map((id) => e.receipt(id))).toEqual(kept);
    expect(e.receipt("c9d8e7:3")).toBeUndefined();
    // The id the next command would take is still its own.
    await ask(app, "command", "task.create", { botId: "bot-1" }, "c9d8e7:3");
    expect(e.receipt("c9d8e7:3")).toMatchObject({ kind: "task.create", status: "accepted" });
    // Its own id as its target, or a start id as its own id: refused, nothing kept.
    const own = settleIdOf(startId());
    expect(await settle(app, own, own)).toEqual({ refused: NOT_SETTLEABLE });
    const startFormat = startId();
    expect(await settle(app, startFormat, startFormat)).toEqual({ refused: "reserved id" });
    expect(e.receipt(startFormat)).toBeUndefined();
  });

  it("a start id is for import.start alone: another kind under one is refused before the record", async () => {
    const e = await engine();
    const app = await e.peer();
    const id = startId();
    expect(await ask(app, "command", "task.create", { botId: "bot-1" }, id)).toEqual({
      refused: "reserved id",
    });
    expect(e.receipt(id)).toBeUndefined();
    // Not a start: nothing to report, so it is settled like any start that never came.
    expect(await settle(app, id)).toEqual([]);
    expect(await read(app, id)).toEqual({ state: "settled" });
  });

  it("only import.settle can settle: another kind's decision that names one fails, writing nothing", () => {
    const path = recordPath();
    const target = startId();
    const record = testRecord(path, {
      deciders: { "other.kind": () => ({ events: [], effects: [], seal: target }) },
    });
    expect(() => record.commit({ id: "other-1", kind: "other.kind", payload: {}, at: 1 })).toThrow(
      "other.kind can't settle a command",
    );
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      expect(db.prepare("SELECT command_id FROM receipts").all()).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("a record from before these id formats", () => {
  // A command of another kind kept under an id that now has a start's or a settle's form, as an
  // engine from before these formats could have taken it: never answered from, never changed.
  for (const under of ["the settle's id", "the start's id", "the settle's target"] as const) {
    it(`never gives back another kind's receipt kept under ${under}`, async () => {
      const e = await engine();
      const target = startId();
      const occupied = under === "the settle's id" ? settleIdOf(target) : target;
      const old = e.record().commit({
        id: occupied,
        kind: "task.create",
        payload: { botId: "bot-1" },
        at: 1,
      });
      expect(old.receipt).toMatchObject({ kind: "task.create", status: "accepted" });
      expect(old.receipt.made.length).toBeGreaterThan(0);
      await e.reopen();
      const kept = e.receipt(occupied);
      const app = await e.peer();
      const answer =
        under === "the start's id" ? await start(app, target) : await settle(app, target);
      expect(answer).toEqual({ refused: NOT_SETTLEABLE });
      expect(e.receipt(occupied)).toEqual(kept);
      expect(await read(app, target)).toEqual({ state: "no-receipt" });
      expect(e.imports()).toEqual([]);
      // Asked again: the same, and still nothing of it given back or changed.
      const again =
        under === "the start's id" ? await start(app, target) : await settle(app, target);
      expect(again).toEqual({ refused: NOT_SETTLEABLE });
      expect(e.receipt(occupied)).toEqual(kept);
    });
  }
});

describe("a start under an older app's ordinary id", () => {
  /** The whole result frame a command is answered with. */
  async function result(peer: Peer, id: string, kind: string, payload: object) {
    peer.send({ t: "command", id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.id === id) return frame;
    }
  }

  // A receipt of another kind kept under an ordinary id, taken or refused, as an older record may
  // hold one: a start under that id never gives back its ids, its words or what it was for.
  for (const kept of ["taken", "refused"] as const) {
    it(`never answers from another kind's ${kept} receipt under that id`, async () => {
      const e = await engine({
        "older.refusal": () => ({ refused: "An older refusal.", refusedFor: "task-of-another" }),
      });
      const id = "older-app:17";
      const old =
        kept === "taken"
          ? e.record().commit({ id, kind: "task.create", payload: { botId: "bot-1" }, at: 1 })
          : e.record().commit({ id, kind: "older.refusal", payload: {}, at: 1 });
      expect(old.receipt.status).toBe(kept === "taken" ? "accepted" : "refused");
      await e.reopen();
      const before = e.facts();
      const app = await e.peer();
      for (let n = 0; n < 2; n++) {
        expect(await result(app, id, "import.start", START)).toEqual({
          t: "result",
          id,
          ok: false,
          reason: NOT_SETTLEABLE,
        });
        expect(await read(app, id)).toEqual({ state: "no-receipt" });
        expect(e.facts()).toEqual(before);
      }
    });
  }

  // An older app's own start, taken or refused, after pruning and a restart: asked again, the
  // same answer each time, and nothing changes.
  for (const was of ["taken", "refused"] as const) {
    it(`gives an older app's ${was} start its own answer again, after pruning and a restart`, async () => {
      const e = await engine();
      const id = "older-app:53";
      const first = e.record().commit({
        id,
        kind: "import.start",
        payload: was === "taken" ? START : { ...START, bots: [] },
        at: 1000,
      });
      expect(first.receipt.status).toBe(was === "taken" ? "accepted" : "refused");
      // A refused start wrote no event: there is nothing to prune then.
      expect(e.prune() > 0).toBe(was === "taken");
      await e.reopen();
      const before = e.facts();
      const app = await e.peer();
      for (let n = 0; n < 2; n++) {
        const frame = await result(app, id, "import.start", START);
        if (was === "taken") {
          expect(frame).toMatchObject({ t: "result", id, ok: true, committed: false });
          expect(frame.made).toEqual(first.receipt.made);
          expect(await read(app, id)).toEqual({
            state: "started",
            importId: first.receipt.made[0],
          });
        } else {
          expect(frame).toEqual({ t: "result", id, ok: false, reason: first.receipt.error });
          expect(await read(app, id)).toEqual({ state: "refused", refused: first.receipt.error });
        }
        expect(e.facts()).toEqual(before);
      }
    });
  }
});
