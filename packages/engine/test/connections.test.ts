import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import { ConnectionPerson } from "../src/connections/record.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  COMMAND_SCOPES,
  READ_SCOPES,
  type EngineRecord,
  type Payload,
} from "../src/index.ts";
import { ConnectionItem, type AccessReport } from "../src/connections/log.ts";
import { memoryKeychain } from "../src/connections/keychain.ts";
import { answerForKinds, shellForKinds } from "../src/kinds-view.ts";
import { BEFORE_CONNECTIONS, createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";

const account = {
  provider: "google",
  address: "desk@example.invalid",
  state: "connected",
  scopes: ["gmail.readonly", "gmail.compose", "calendar.events.readonly", "calendar.events"],
  connectedAt: 500,
};
const other = { ...account, address: "club@example.invalid" };
const read = { botId: "bot-1", capability: "read", mode: "allow" };
function idOf(record: EngineRecord, address = account.address) {
  const id = record.shell().connections?.find((c) => c.address === address)?.id;
  if (!id) throw new Error("Missing test account");
  return id;
}

const accessFor = (record: EngineRecord) =>
  ({
    botId: "bot-1",
    connectionId: idOf(record),
    capability: "read",
    outcome: "blocked",
    count: 0,
    itemIds: [],
  }) as const;

function setup() {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  let next = 0;
  const commit = (kind: string, payload: Payload) =>
    record.commit({ id: `test-${++next}`, kind, payload, at: 1000 + next });
  const connector = new ConnectionPerson();
  const report = (value: Payload) => {
    const known = record.view((s) => s.connectionFor(String(value.address)));
    return {
      ...(known ? { id: known.id, ifChange: known.reported } : { connectedBy: connector }),
      ...value,
    };
  };
  const save = (value: Payload) => commit("connection.record", report(value));
  const grant = (fields: Payload = {}) =>
    commit("grant.set", {
      connectionId: idOf(record),
      reviewed: record.shell().sequence,
      ...read,
      ...fields,
    });
  const grants = (id = idOf(record)) =>
    record.shell().connections?.find((c) => c.id === id)?.grants;
  const log = (fields: Payload = {}) =>
    record.readers()["connection.log"]!({ connectionId: idOf(record), ...fields });
  return { path, record, db, commit, save, grant, grants, log, connector, report };
}

it("#3616: migrates an existing record with its tasks intact and every account grant off", () => {
  const path = recordPath();
  const before = testRecord(path);
  const task = taskIdOf(createTask(before));
  before.close();
  const db = new DatabaseSync(path);
  db.exec(`${BEFORE_CONNECTIONS} UPDATE meta SET value = '65' WHERE key = 'schema_version';`);
  db.close();
  const after = testRecord(path, { newId: randomUUID });
  expect(after.shell().tasks.map((t) => t.id)).toContain(task);
  expect(after.shell().connections).toEqual([]);
  after.commit({
    kind: "connection.record",
    payload: { ...account, connectedBy: new ConnectionPerson() },
    at: 500,
    id: "add",
  });
  expect(after.shell().connections).toEqual([{ ...account, id: idOf(after), grants: [] }]);
});

it("#3616: keeps only the named bot's grants on the named account, including after reopening", () => {
  const { path, record, db, save, grant, grants } = setup();
  save(account);
  save(other);
  expect(grants()).toEqual([]);
  const first = grant();
  expect(first.receipt.status).toBe("accepted");
  expect(grant().receipt.status).toBe("accepted");
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES ('maple', 'Maple', 'null', 'claude', 'full', 0, 'ready')`);
  expect(grants()).toEqual([read]);
  expect(grants(idOf(record, other.address))).toEqual([]);
  grant({ botId: "maple", mode: "ask" });
  grant({ connectionId: idOf(record, other.address) });
  grant({ mode: "off" });
  const shell = record.shell();
  expect(grants()).toEqual([{ ...read, botId: "maple", mode: "ask" }]);
  expect(grants(idOf(record, other.address))).toEqual([read]);
  const filtered = shellForKinds(shell, new Set(["codex"]));
  expect(filtered.connections?.find((c) => c.id === idOf(record))?.grants).toEqual([]);
  record.close();
  expect(testRecord(path).shell().connections).toEqual(shell.connections);
});

it("#3616: refuses unknown or mismatched accounts, missing bots, malformed grants and absent scopes", () => {
  const { save, grant, grants, record } = setup();
  save({ ...account, scopes: ["gmail.compose"] });
  for (const fields of [
    {},
    { connectionId: "elsewhere" },
    { botId: "missing", capability: "draft" },
    { capability: "calendar-read" },
    { capability: "constructor" },
    { capability: "draft", mode: "always" },
    { capability: "draft", mode: ["allow"] },
    { capability: "draft", extra: true },
    { capability: "draft", reviewed: record.shell().sequence + 1 },
  ])
    expect(grant(fields).receipt.status).toBe("refused");
  for (const fields of [
    { provider: "unknown" },
    { scopes: ["all"] },
    { state: "else" },
    { connectedAt: -1 },
    { address: other.address, id: idOf(record) },
    { id: "wrong-id" },
    { address: "two lines\n@example.invalid" },
  ])
    expect(save({ ...account, ...fields }).receipt.status).toBe("refused");
  expect(grants()).toEqual([]);
});

it("#3616: sending and calendar changes require review, and turning off drafts turns off sending", () => {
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

it("#3616: losing a scope drops its grants for all bots in the same commit and adding it back restores none", () => {
  const { db, record, save, grant, grants } = setup();
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES ('reed', 'Reed', 'null', 'codex', 'full', 0, 'ready')`);
  save(account);
  save(other);
  grant();
  grant({ capability: "send", mode: "ask" });
  grant({ botId: "reed", capability: "draft" });
  grant({ connectionId: idOf(record, other.address), capability: "draft" });
  expect(grants()).toEqual([
    { ...read, capability: "draft", mode: "ask" },
    read,
    { ...read, capability: "send", mode: "ask" },
    { ...read, botId: "reed", capability: "draft" },
  ]);
  const seen: unknown[] = [];
  const stop = record.subscribe(() => seen.push(grants()));
  save({ ...account, scopes: ["gmail.readonly"] });
  stop();
  expect(seen).toEqual([[read]]);
  expect(grants(idOf(record, other.address))).toEqual([{ ...read, capability: "draft" }]);
  save(account);
  expect(grants()).toEqual([read]);
  expect(grant({ capability: "calendar-read" }).receipt.status).toBe("accepted");
  expect(grants()).toContainEqual({ ...read, capability: "calendar-read" });
  save({ ...account, scopes: ["calendar.events"] });
  expect(grants()).toEqual([]);
});

it("#3616: a disconnected account or a removed bot cannot regain access on return", async () => {
  const { save, grant, grants, run, botId } = lifecycle();
  await run("bot.create");
  for (const state of ["needs-reconnect", "disconnected"]) {
    save(account);
    expect(grant({ botId }).receipt.status).toBe("accepted");
    expect(grants()).toEqual([{ ...read, botId }]);
    expect(save({ ...account, state }).receipt.status).toBe("accepted");
    expect(grants()).toEqual([]);
    expect(grant({ botId }).receipt.status).toBe("refused");
    save(account);
    expect(grants()).toEqual([]);
  }
  expect(grant({ botId }).receipt.status).toBe("accepted");
  expect(grants()).toEqual([{ ...read, botId }]);
  await run("bot.remove");
  expect(grants()).toEqual([]);
  expect(grant({ botId }).receipt.status).toBe("refused");
  await run("bot.restore");
  expect(grants()).toEqual([]);
  expect(grant({ botId }).receipt.status).toBe("accepted");
  await run("bot.remove");
  await run("bot.purge");
  expect(grants()).toEqual([]);
});

it("#3616: only the owner can set grants or read the log and no client records accounts", () => {
  expect(COMMAND_SCOPES["grant.set"]).toBe("owner");
  expect(READ_SCOPES["connection.log"]).toBe("owner");
  expect(COMMAND_SCOPES["connection.record"]).toBeUndefined();
});

it("#3616: keeps only account metadata, grants and access counts and ids in storage, events and frames", () => {
  const { record, db, save, grant, log } = setup();
  const unexpected = Object.fromEntries(
    ["token", "password", "cookie", "session", "body"].map((key) => [key, null]),
  );
  expect(save({ ...account, ...unexpected }).receipt.status).toBe("refused");
  save(account);
  expect(grant(unexpected).receipt.status).toBe("refused");
  grant();
  const item = new ConnectionItem();
  const entry = {
    ...accessFor(record),
    outcome: "ok",
    count: 1,
    itemIds: [item],
    ...unexpected,
  } as const;
  record.beginConnectionAccess(entry)(entry);
  expect(record.eventsAfter(0).map((e) => e.payload)).toEqual([
    { ...account, id: idOf(record), connectedBy: expect.any(String) },
    { ...read, connectionId: idOf(record) },
  ]);
  expect(record.shell().connections).toEqual([{ ...account, id: idOf(record), grants: [read] }]);
  expect(log()).toEqual({
    value: {
      entries: [
        {
          ...accessFor(record),
          id: 1,
          at: expect.any(Number),
          agent: "codex",
          botSequence: 0,
          outcome: "ok",
          count: 1,
          itemIds: [ConnectionItem.idOf(item)],
        },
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

it("#3616: bounds the log across accounts, pages ties by id, and removes expired entries even on a quiet account", () => {
  const { record, db, save, log } = setup();
  save(account);
  save(other);
  const access = accessFor(record);
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  onTestFinished(() => now.mockRestore());
  record.beginConnectionAccess({ ...access, connectionId: idOf(record, other.address) })(access);
  for (let i = 0; i < 1000; i++) record.beginConnectionAccess(access)(access);
  const count = () => db.prepare("SELECT count(*) AS n FROM connection_log").get()?.n;
  expect(count()).toBe(1000);
  expect(log({ connectionId: idOf(record, other.address) })).toEqual({ value: { entries: [] } });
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
  record.beginConnectionAccess({ ...access, connectionId: idOf(record, other.address) })(access);
  expect(count()).toBe(1);
  record.prune(Date.now() + 30 * 86400000 + 1);
  expect(count()).toBe(0);
});

it("#3616: does not log invalid counts, content in place of item ids or unbounded item lists", () => {
  const { record, save, log } = setup();
  save(account);
  const finish = record.beginConnectionAccess(accessFor(record));
  for (const fields of [
    { count: -1 },
    { count: 1.5 },
    { count: 1, itemIds: ["mail text"] },
    { count: 1, itemIds: ["x".repeat(257)] },
    { count: 51, itemIds: Array(51).fill(new ConnectionItem()) },
  ])
    expect(() => finish({ ...accessFor(record), ...fields } as AccessReport)).toThrow();
  for (const fields of [{ botId: "missing" }, { connectionId: "missing" }])
    expect(() => record.beginConnectionAccess({ ...accessFor(record), ...fields })).toThrow();
  finish(accessFor(record));
  expect(log()).toMatchObject({ value: { entries: [{ count: 0, itemIds: [] }] } });
});

it("#3616: the in-memory keychain keeps opaque values apart by connection and forgets just one", async () => {
  const store = memoryKeychain<symbol>();
  const first = Symbol();
  const second = Symbol();
  await store.set("desk", first);
  await store.set("club", second);
  expect(await store.get("desk")).toBe(first);
  await store.delete("desk");
  expect(await store.get("desk")).toBeUndefined();
  expect(await store.get("club")).toBe(second);
});

const day = 86_400_000;

it("#3616: a reused command id can only repeat the same grant decision after event pruning", () => {
  const { path, record, save, grants } = setup();
  save(account);
  const first = {
    id: "same",
    kind: "grant.set",
    payload: { ...read, connectionId: idOf(record), reviewed: record.shell().sequence },
    at: 2000,
  };
  const accepted = record.commit(first);
  expect(accepted.receipt.status).toBe("accepted");
  record.prune(3 * day);
  expect(record.eventsAfter(0)).toEqual([]);
  expect(record.commit({ ...first, at: 3000 })).toMatchObject({
    committed: false,
    receipt: accepted.receipt,
  });
  const other = record.commit({ ...first, payload: { ...first.payload, mode: "off" } });
  expect(other.receipt.status).toBe("refused");
  expect(grants()).toEqual([read]);
  record.close();
  expect(testRecord(path).commit(first)).toMatchObject({
    committed: false,
    receipt: accepted.receipt,
  });
});

it("#3616: a case change in an address cannot suppress a scope loss or disconnect", () => {
  const { save, grant, grants } = setup();
  save(account);
  for (const fields of [{ scopes: [] }, { state: "disconnected" }]) {
    expect(grant().receipt.status).toBe("accepted");
    expect(grants()).toEqual([read]);
    expect(save({ ...account, ...fields, address: "desk@EXAMPLE.INVALID" }).receipt.status).toBe(
      "accepted",
    );
    expect(grants()).toEqual([]);
    expect(save(account).receipt.status).toBe("accepted");
  }
});

it("#3616: a delayed first grant fails after the scope is lost and regained", () => {
  const { save, grant, grants, record } = setup();
  save(account);
  const reviewed = record.shell().sequence;
  expect(save({ ...account, scopes: [] }).receipt.status).toBe("accepted");
  expect(save(account).receipt.status).toBe("accepted");
  expect(grant({ reviewed }).receipt.status).toBe("refused");
  expect(grants()).toEqual([]);
  expect(grant().receipt.status).toBe("accepted");
});

function lifecycle() {
  const f = setup();
  const worker = f.record.startWorker({
    handlers: botEffectHandlers(f.record, tempDir("connection-bots-")),
  });
  const botId = "maple";
  const run = async (kind: string, agent = "codex") => {
    const payload =
      kind === "bot.create" ? { name: "Maple", job: "Files notes", agent } : { botId };
    const result = f.commit(kind, payload);
    expect(result.receipt.error, kind).toBeNull();
    await worker.drain();
    const status = f.record.view((s) => s.bot(botId)?.status);
    expect(status, kind).toBe(
      kind === "bot.remove" ? "removed" : kind === "bot.purge" ? undefined : "ready",
    );
  };
  return { ...f, botId, run };
}

for (const change of ["restore", "replace"]) {
  it(`#3616: a delayed first grant fails after ${change} of a removed bot`, async () => {
    const { run, save, grant, grants, botId, record } = lifecycle();
    save(account);
    await run("bot.create");
    const reviewed = record.shell().sequence;
    await run("bot.remove");
    if (change === "replace") {
      await run("bot.purge");
      await run("bot.create");
    } else await run("bot.restore");
    expect(grant({ botId, reviewed }).receipt.status).toBe("refused");
    expect(grants()).toEqual([]);
    expect(grant({ botId }).receipt.status).toBe("accepted");
  });
}

it("#3616: the access log retains and filters the original bot after its id is reused", async () => {
  const { run, record, save, botId, log } = lifecycle();
  save(account);
  await run("bot.create");
  record.beginConnectionAccess({ ...accessFor(record), botId })(accessFor(record));
  await run("bot.remove");
  await run("bot.purge");
  await run("bot.create", "claude");
  record.beginConnectionAccess({ ...accessFor(record), botId })(accessFor(record));
  const { value } = log() as { value: { entries: { botSequence: number }[] } };
  expect(value.entries).toHaveLength(2);
  const filtered = answerForKinds(
    "connection.log",
    value,
    new Set(["codex"]),
    () => new Set([botId]),
  );
  expect(filtered).toEqual({ entries: [value.entries[1]] });
  expect(value.entries[0]?.botSequence).not.toEqual(value.entries[1]?.botSequence);
  expect(value.entries).toMatchObject([{ agent: "claude" }, { agent: "codex" }]);
});

it("#3616: a raw string cannot choose an account id", () => {
  const { commit, record } = setup();
  expect(
    commit("connection.record", { ...account, id: "UnrelatedText", ifChange: 0 }).receipt.status,
  ).toBe("refused");
  expect(record.shell().connections).toEqual([]);
  expect(record.eventsAfter(0)).toEqual([]);
});

it("#3616: a URL cannot be recorded as a mailbox", () => {
  const { save, record } = setup();
  expect(save({ ...account, address: "https://desk@example.invalid" }).receipt.status).toBe(
    "refused",
  );
  expect(record.eventsAfter(0)).toEqual([]);
});

it("#3616: plain words and untrusted identifiers cannot become log item ids", () => {
  const { save, record, log } = setup();
  save(account);
  const finish = record.beginConnectionAccess(accessFor(record));
  for (const text of ["Confidential", "12345678-1234-1234-1234-123456789abc"]) {
    expect(() =>
      finish({
        ...accessFor(record),
        count: 1,
        itemIds: [text],
      } as unknown as AccessReport),
    ).toThrow();
  }
  expect(log()).toMatchObject({ value: { entries: [{ outcome: "pending", itemIds: [] }] } });
});

for (const action of ["idle", "reopen"]) {
  it(`#3616: expired history leaves the database on ${action} without further access`, () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { path, record, save, db } = setup();
    save(account);
    record.beginConnectionAccess(accessFor(record))(accessFor(record));
    const count = () => db.prepare("SELECT count(*) AS n FROM connection_log").get()?.n;
    expect(count()).toBe(1);
    if (action === "reopen") record.close();
    vi.advanceTimersByTime(30 * day + 1);
    if (action === "reopen") testRecord(path);
    expect(count()).toBe(0);
  });
}

it("#3616: a grant without the shell reviewed by its owner is refused", () => {
  const { record, save } = setup();
  save(account);
  const payload = { connectionId: idOf(record), ...read };
  expect(record.commit({ id: "blind", kind: "grant.set", payload, at: 1000 }).receipt.status).toBe(
    "refused",
  );
});

it("#3616: a delayed grant cannot undo a newer revocation", () => {
  const { record, save, grant, grants } = setup();
  save(account);
  expect(grant().receipt.status).toBe("accepted");
  const reviewed = record.shell().sequence;
  expect(grant({ mode: "off" }).receipt.status).toBe("accepted");
  expect(grant({ reviewed }).receipt.status).toBe("refused");
  expect(grants()).toEqual([]);
});

it("#3616: refuses to create an account without a person or with a caller-supplied identity", () => {
  const { commit } = setup();
  for (const fields of [{}, { connectedBy: "owner" }, { connectedBy: {} }])
    expect(commit("connection.record", { ...account, ...fields }).receipt.status).toBe("refused");
});

it("#3616: keeps the connecting person through scope changes and reopening and never treats Ask as approval", () => {
  const { db, path, record, save, grant, connector } = setup();
  const person = () =>
    db.prepare("SELECT * FROM connections WHERE address = ?").get(account.address)?.connected_by;
  const created = save(account);
  const original = person();
  expect(original).toEqual(expect.any(String));
  expect(original).toBe(ConnectionPerson.idOf(connector));
  expect(save({ ...account, connectedBy: new ConnectionPerson() }).receipt.status).toBe("refused");
  expect(save({ ...other, connectedBy: new ConnectionPerson() }).receipt.status).toBe("accepted");
  expect(
    db.prepare("SELECT connected_by FROM connections WHERE address = ?").get(other.address)
      ?.connected_by,
  ).not.toBe(original);
  expect(created.events[0]?.payload.connectedBy).toBe(original);
  expect(save({ ...account, state: "needs-reconnect" }).receipt.status).toBe("accepted");
  expect(save(account).receipt.status).toBe("accepted");
  const ask = { capability: "send", mode: "ask" };
  expect(grant({ ...ask, approved: true }).receipt.status).toBe("refused");
  expect(grant(ask).events.map((event) => event.kind)).toEqual(["grant.changed"]);
  record.close();
  const reopened = testRecord(path);
  expect(reopened.shell().connections?.[0]).not.toHaveProperty("connectedBy");
  expect(person()).toBe(original);
});

for (const [off, late] of [
  ["read", "read"],
  ["draft", "send"],
]) {
  it(`#3616: confirming ${off} Off cancels an outstanding ${late} choice even without a grant row`, () => {
    const { save, grant, grants, record } = setup();
    save(account);
    const reviewed = record.shell().sequence;
    expect(grant({ capability: off, mode: "off" }).receipt.status).toBe("accepted");
    const mode = late === "read" ? "allow" : "ask";
    expect(grant({ capability: late, mode, reviewed }).receipt.status).toBe("refused");
    expect(grants()).toEqual([]);
  });
}

it("#3616: a disconnect cannot borrow another receipt or be replaced under its own id", () => {
  const { record, save, grant, grants, commit, report: prepare } = setup();
  save(account);
  grant();
  const taken = commit("settings.set", { turnLimitMinutes: 50 }).receipt.commandId;
  const payload = prepare({ ...account, state: "disconnected" });
  const report = { kind: "connection.record", payload, at: 500, id: "report" };
  expect(record.commit({ ...report, id: taken }).receipt.error).toBe("Command id conflict.");
  expect(grants()).toEqual([read]);
  const result = record.commit(report);
  expect(result.receipt.status).toBe("accepted");
  expect(grants()).toEqual([]);
  record.prune(3 * day);
  expect(record.commit(report)).toMatchObject({ committed: false, receipt: result.receipt });
  expect(
    record.commit({ ...report, payload: { ...payload, state: "connected" } }).receipt.error,
  ).toBe("Command id conflict.");
});

it("#3616: a late account report cannot restore lost scopes or undo a disconnect from the same sign-in", () => {
  const { save, grant, commit, report: prepare } = setup();
  save(account);
  const report = prepare(account);
  const loss = prepare({ ...account, scopes: [] });
  expect(grant().receipt.status).toBe("accepted");
  expect(commit("connection.record", loss).receipt.status).toBe("accepted");
  expect(commit("connection.record", report).receipt.status).toBe("refused");
  const beforeDisconnect = prepare(account);
  expect(save({ ...account, state: "disconnected" }).receipt.status).toBe("accepted");
  expect(commit("connection.record", beforeDisconnect).receipt.status).toBe("refused");
  expect(grant().receipt.status).toBe("refused");
});

for (const replace of [false, true]) {
  it(`#3616: a delayed refusal belongs to the original bot after ${replace ? "replacement" : "purge"}`, async () => {
    const { run, record, save, botId, log } = lifecycle();
    save(account);
    await run("bot.create");
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    onTestFinished(() => now.mockRestore());
    const attempt = { ...accessFor(record), botId };
    const finish = record.beginConnectionAccess(attempt);
    const sequence = () => record.shell().bots.find((b) => b.id === botId)?.botSequence;
    const botSequence = sequence();
    expect(botSequence).toBeGreaterThan(0);
    await run("bot.remove");
    await run("bot.purge");
    if (replace) await run("bot.create", "claude");
    now.mockReturnValue(2000);
    finish(attempt);
    finish({ ...attempt, outcome: "ok" });
    const entry = { at: 1000, outcome: "blocked", agent: "codex", botSequence };
    expect(log()).toMatchObject({ value: { entries: [entry] } });
    expect(sequence()).not.toBe(botSequence);
  });
}

it("#3616: an agent change settled from old file work invalidates a pending grant", () => {
  const { save, grant, record, commit } = setup();
  save(account);
  const reviewed = record.shell().sequence;
  expect(
    commit("bot.settle", { botId: read.botId, work: "change", ok: true, set: { agent: "claude" } })
      .receipt.status,
  ).toBe("accepted");
  expect(record.shell().bots[0]?.agent).toBe("claude");
  expect(grant({ reviewed }).receipt.status).toBe("refused");
  expect(grant().receipt.status).toBe("accepted");
});
