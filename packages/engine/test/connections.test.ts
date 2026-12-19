import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { COMMAND_SCOPES, READ_SCOPES, type Payload } from "../src/index.ts";
import { memoryKeychain } from "../src/connections/keychain.ts";
import { shellForKinds } from "../src/kinds-view.ts";
import { BEFORE_CONNECTIONS, createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";

const account = {
  id: "desk",
  provider: "google",
  address: "desk@example.invalid",
  state: "connected",
  scopes: ["gmail.readonly", "gmail.compose", "calendar.events.readonly", "calendar.events"],
  connectedAt: 500,
};
const other = { ...account, id: "club", address: "club@example.invalid" };
const read = { botId: "bot-1", capability: "read", mode: "allow" };
const access = {
  botId: "bot-1",
  connectionId: account.id,
  capability: "read",
  outcome: "blocked",
  count: 0,
  itemIds: [],
} as const;

function setup() {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  let next = 0;
  const commit = (kind: string, payload: Payload) =>
    record.commit({ id: `test-${++next}`, kind, payload, at: 1000 + next });
  const save = (value: Payload) => commit("connection.record", value);
  const grant = (fields: Payload = {}) =>
    commit("grant.set", { connectionId: account.id, ...read, ...fields });
  const grants = (id = account.id) => record.shell().connections?.find((c) => c.id === id)?.grants;
  const log = (fields: Payload = {}) =>
    record.readers()["connection.log"]!({ connectionId: account.id, ...fields });
  return { path, record, db, commit, save, grant, grants, log };
}

it("migrates an existing record with its tasks intact and every account grant off", () => {
  const path = recordPath();
  const before = testRecord(path);
  const task = taskIdOf(createTask(before));
  before.close();
  const db = new DatabaseSync(path);
  db.exec(`${BEFORE_CONNECTIONS} UPDATE meta SET value = '65' WHERE key = 'schema_version';`);
  db.close();
  const after = testRecord(path);
  expect(after.shell().tasks.map((t) => t.id)).toContain(task);
  expect(after.shell().connections).toEqual([]);
  after.commit({ kind: "connection.record", payload: account, at: 500, id: "add" });
  expect(after.shell().connections).toEqual([{ ...account, grants: [] }]);
});

it("keeps only the named bot's grants on the named account, including after reopening", () => {
  const { path, record, db, save, grant, grants } = setup();
  save(account);
  save(other);
  expect(grants()).toEqual([]);
  const first = grant();
  expect(first.receipt.status).toBe("accepted");
  expect(grant().events).toEqual([]);
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES ('maple', 'Maple', 'null', 'claude', 'full', 0, 'ready')`);
  expect(grants()).toEqual([read]);
  expect(grants(other.id)).toEqual([]);
  grant({ botId: "maple", mode: "ask" });
  grant({ connectionId: other.id });
  grant({ mode: "off" });
  const shell = record.shell();
  expect(grants()).toEqual([{ ...read, botId: "maple", mode: "ask" }]);
  expect(grants(other.id)).toEqual([read]);
  const filtered = shellForKinds(shell, new Set(["codex"]));
  expect(filtered.connections?.find((c) => c.id === account.id)?.grants).toEqual([]);
  record.close();
  expect(testRecord(path).shell().connections).toEqual(shell.connections);
});

it("refuses unknown or mismatched accounts, missing bots, malformed grants and absent scopes", () => {
  const { save, grant, grants } = setup();
  save({ ...account, scopes: ["gmail.compose"] });
  for (const fields of [
    {},
    { connectionId: "elsewhere" },
    { botId: "missing" },
    { capability: "calendar-read" },
    { capability: "constructor" },
    { mode: "always" },
    { mode: ["allow"] },
    { capability: "draft", extra: true },
  ])
    expect(grant(fields).receipt.status).toBe("refused");
  for (const fields of [
    { provider: "unknown" },
    { scopes: ["all"] },
    { state: "else" },
    { connectedAt: -1 },
    { address: other.address },
    { id: other.id },
    { address: "two lines\n@example.invalid" },
  ])
    expect(save({ ...account, ...fields }).receipt.status).toBe("refused");
  expect(grants()).toEqual([]);
});

it("sending and calendar changes require review, and turning off drafts turns off sending", () => {
  const { save, grant, grants } = setup();
  save(account);
  for (const capability of ["send", "calendar-change"]) {
    expect(grant({ capability }).receipt.status).toBe("refused");
    expect(grant({ capability, mode: "ask" }).receipt.status).toBe("accepted");
  }
  expect(grants()).toEqual(
    ["calendar-change", "draft", "send"].map((capability) => ({
      ...read,
      capability,
      mode: "ask",
    })),
  );
  grant({ capability: "draft", mode: "off" });
  expect(grants()).toEqual([{ ...read, capability: "calendar-change", mode: "ask" }]);
  grant({ capability: "draft" });
  grant({ capability: "send", mode: "ask" });
  grant({ capability: "send", mode: "off" });
  expect(grants()).toContainEqual({ ...read, capability: "draft" });
});

it("losing a scope drops its grants for all bots in the same commit and adding it back restores none", () => {
  const { db, record, save, grant, grants } = setup();
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES ('reed', 'Reed', 'null', 'codex', 'full', 0, 'ready')`);
  save(account);
  save(other);
  grant();
  grant({ capability: "send", mode: "ask" });
  grant({ botId: "reed", capability: "draft" });
  grant({ connectionId: other.id, capability: "draft" });
  const seen: unknown[] = [];
  const stop = record.subscribe(() => seen.push(grants()));
  save({ ...account, scopes: ["gmail.readonly"] });
  stop();
  expect(seen).toEqual([[read]]);
  expect(grants(other.id)).toEqual([{ ...read, capability: "draft" }]);
  save(account);
  expect(grants()).toEqual([read]);
  grant({ capability: "calendar-read" });
  save({ ...account, scopes: ["calendar.events"] });
  expect(grants()).toEqual([]);
});

it("a disconnected account or a removed bot cannot regain access on return", () => {
  const { save, grant, grants, commit } = setup();
  for (const state of ["needs-reconnect", "disconnected"]) {
    save(account);
    grant();
    save({ ...account, state });
    expect(grants()).toEqual([]);
    expect(grant().receipt.status).toBe("refused");
    save(account);
    expect(grants()).toEqual([]);
  }
  grant();
  const botId = "bot-1";
  commit("bot.settle", { botId, work: "remove", ok: true, entry: "old" });
  expect(grants()).toEqual([]);
  expect(grant().receipt.status).toBe("refused");
  commit("bot.settle", { botId, work: "restore", ok: true });
  expect(grants()).toEqual([]);
  expect(grant().receipt.status).toBe("accepted");
  commit("bot.settle", { botId, work: "purge", ok: true });
  expect(grants()).toEqual([]);
});

it("only the owner can set grants or read the log and no client records accounts", () => {
  expect(COMMAND_SCOPES["grant.set"]).toBe("owner");
  expect(READ_SCOPES["connection.log"]).toBe("owner");
  expect(COMMAND_SCOPES["connection.record"]).toBeUndefined();
});

it("keeps only account metadata, grants and access counts and ids in storage, events and frames", () => {
  const { record, db, save, grant, log } = setup();
  const unexpected = Object.fromEntries(
    ["token", "password", "cookie", "session", "body"].map((key) => [key, null]),
  );
  expect(save({ ...account, ...unexpected }).receipt.status).toBe("refused");
  save(account);
  expect(grant(unexpected).receipt.status).toBe("refused");
  grant();
  const entry = { ...access, outcome: "ok", count: 1, itemIds: ["item-1"], ...unexpected } as const;
  record.logConnectionAccess(entry);
  expect(record.eventsAfter(0).map((e) => e.payload)).toEqual([
    account,
    { ...read, connectionId: account.id },
  ]);
  expect(record.shell().connections).toEqual([{ ...account, grants: [read] }]);
  expect(log()).toEqual({
    value: {
      entries: [
        { ...access, id: 1, at: expect.any(Number), outcome: "ok", count: 1, itemIds: ["item-1"] },
      ],
    },
  });
  for (const table of [
    "connections",
    "connection_grants",
    "connection_log",
    "events",
    "receipts",
  ]) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all();
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(/token|password|cookie|session|body/i);
  }
});

it("bounds the log across accounts, pages ties by id, and removes expired entries even on a quiet account", () => {
  const { record, db, save, log } = setup();
  save(account);
  save(other);
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  onTestFinished(() => now.mockRestore());
  record.logConnectionAccess({ ...access, connectionId: other.id });
  for (let i = 0; i < 1000; i++) record.logConnectionAccess(access);
  const count = () => db.prepare("SELECT count(*) AS n FROM connection_log").get()?.n;
  expect(count()).toBe(1000);
  expect(log({ connectionId: other.id })).toEqual({ value: { entries: [] } });
  expect(log()).toMatchObject({
    value: {
      entries: expect.arrayContaining([expect.objectContaining({ id: 1001 })]),
      before: 902,
    },
  });
  const next = log({ before: 902 });
  expect(next).toMatchObject({ value: { before: 802 } });
  if ("value" in next) {
    const { entries } = next.value as { entries: { id: number }[] };
    expect(entries.map((e) => e.id)).toEqual(Array.from({ length: 100 }, (_, i) => 901 - i));
  }
  for (const before of [-1, "a", 0.5]) expect(log({ before })).toHaveProperty("refused");
  now.mockReturnValue(1001 + 30 * 86400000);
  expect(log()).toEqual({ value: { entries: [] } });
  record.logConnectionAccess({ ...access, connectionId: other.id });
  expect(count()).toBe(1);
  record.prune(Date.now() + 30 * 86400000 + 1);
  expect(count()).toBe(0);
});

it("does not log invalid counts, content in place of item ids or unbounded item lists", () => {
  const { record, save, log } = setup();
  save(account);
  for (const fields of [
    { count: -1 },
    { count: 1.5 },
    { count: 1, itemIds: ["mail text"] },
    { count: 1, itemIds: ["x".repeat(257)] },
    { count: 51, itemIds: Array(51).fill("item") },
    { botId: "missing" },
    { connectionId: "missing" },
  ])
    expect(() => record.logConnectionAccess({ ...access, ...fields })).toThrow();
  expect(log()).toEqual({ value: { entries: [] } });
});

it("the in-memory keychain keeps opaque values apart by connection and forgets just one", async () => {
  const store = memoryKeychain<symbol>();
  const first = Symbol();
  const second = Symbol();
  await store.set(account.id, first);
  await store.set(other.id, second);
  expect(await store.get(account.id)).toBe(first);
  await store.delete(account.id);
  expect(await store.get(account.id)).toBeUndefined();
  expect(await store.get(other.id)).toBe(second);
});
