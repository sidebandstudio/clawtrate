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
import { ConnectionItem, MAX_ENTRIES, type AccessReport } from "../src/connections/log.ts";
import { memoryKeychain } from "../src/connections/keychain.ts";
import { answerForKinds, shellForKinds } from "../src/kinds-view.ts";
import { MAIL_HISTORY_MIGRATION, UNKNOWN_ACCOUNT_MIGRATION } from "../src/schema.ts";
import type { From } from "../src/turns/speaker.ts";
import type { BotAccess } from "../src/wire/frames.ts";
import {
  BEFORE_CONNECTIONS,
  BEFORE_UNKNOWN_ACCOUNTS,
  createTask,
  recordAt,
  recordPath,
  taskIdOf,
  testConnection,
  testRecord,
} from "./helpers.ts";

const account = {
  provider: "google",
  address: "desk@example.com",
  state: "connected",
  scopes: ["gmail.readonly", "gmail.compose", "calendar.events.readonly", "calendar.events"],
  connectedAt: 500,
};
const other = { ...account, address: "club@example.com" };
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

function setup(connected = true) {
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
  if (connected) save(account);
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
  const { account: added, connectionId } = testConnection(after);
  // Not confirmed, and said so: an engine from before sent nothing, meaning confirmed.
  expect(after.shell().connections).toEqual([
    { ...added, id: connectionId, confirmed: false, grants: [] },
  ]);
});

it("#4018: upgrading keeps saved Google accounts and grants without starting a removal", () => {
  const { path, record, db, grant, save } = setup();
  expect(grant().receipt.status).toBe("accepted");
  expect(save(other).receipt.status).toBe("accepted");
  expect(save({ ...other, state: "needs-reconnect" }).receipt.status).toBe("accepted");
  const before = record.shell().connections;
  record.close();
  recordAt(db, 80);
  const columns = db.prepare("PRAGMA table_info(connections)").all();
  expect(columns.map((column) => column.name)).not.toContain("revoke_pending");
  const after = testRecord(path);
  expect(after.shell().connections).toEqual(before);
  expect(db.prepare("SELECT revoke_pending FROM connections").all()).toEqual([
    { revoke_pending: 0 },
    { revoke_pending: 0 },
  ]);
});

it("#3616: keeps only the named bot's grants on the named account, including after reopening", () => {
  const { path, record, db, save, grant, grants } = setup();
  save(other);
  expect(grants()).toEqual([]);
  expect(grant().receipt.status).toBe("accepted");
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
    { address: "two lines\n@example.com" },
  ])
    expect(save({ ...account, ...fields }).receipt.status).toBe("refused");
  expect(grants()).toEqual([]);
});

it("#3616: sending and calendar changes require review, and turning off drafts turns off sending", () => {
  const { grant, grants } = setup();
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

it("#3616: a disconnected account cannot regain access on return", () => {
  const { save, grant, grants } = setup();
  for (const state of ["needs-reconnect", "disconnected"]) {
    expect(grant().receipt.status).toBe("accepted");
    expect(grants()).toEqual([read]);
    expect(save({ ...account, state }).receipt.status).toBe("accepted");
    expect(grants()).toEqual([]);
    expect(grant().receipt.status).toBe("refused");
    save(account);
    expect(grants()).toEqual([]);
  }
});

it("#3616: only the owner can set grants or read the log and no client records accounts", () => {
  expect(COMMAND_SCOPES["grant.set"]).toBe("owner");
  expect(COMMAND_SCOPES["bot.make.undo"]).toBe("manage");
  expect(COMMAND_SCOPES["bot.remove"]).toBe("manage");
  expect(READ_SCOPES["connection.log"]).toBe("owner");
  expect(COMMAND_SCOPES["connection.record"]).toBeUndefined();
});

it("#3616: keeps only account metadata, grants and access counts and ids in storage, events and frames", () => {
  const { record, db, save, grant, log } = setup(false);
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
  expect(record.shell().connections).toEqual([
    { ...account, id: idOf(record), confirmed: false, grants: [read] },
  ]);
  const logged = {
    ...accessFor(record),
    id: 1,
    at: expect.any(Number),
    agent: "codex",
    botSequence: 0,
    outcome: "ok",
    count: 1,
    itemIds: [ConnectionItem.idOf(item)],
  };
  expect(log()).toEqual({ value: { entries: [logged] } });
  const tables = ["connections", "connection_grants", "connection_log", "events", "receipts"];
  for (const table of tables) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all();
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toMatch(/token|password|cookie|session|body/i);
  }
});

it("#3616: bounds the log across accounts, pages ties by id, and removes expired entries even on a quiet account", () => {
  const { record, db, save, log } = setup();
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

it("#4249: tries on an account that isn't connected keep their newest 100 apart from the accounts' own history, for 30 days", () => {
  const { path, record, db, log } = setup();
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  onTestFinished(() => now.mockRestore());
  record.beginConnectionAccess(accessFor(record))(accessFor(record));
  for (let i = 0; i < 101; i++) record.logUnknownAccount("bot-1", "read");
  record.logUnknownAccount("missing", "read");
  const unknown = () => {
    const answer = log({ connectionId: undefined }) as { value: { entries: { id: number }[] } };
    return answer.value.entries;
  };
  expect(unknown().map((each) => each.id)).toEqual(Array.from({ length: 100 }, (_, i) => 101 - i));
  expect(unknown()[0]).toEqual({
    id: 101,
    at: 1000,
    botId: "bot-1",
    botSequence: 0,
    agent: "codex",
    capability: "read",
    outcome: "blocked",
  });
  expect(log()).toMatchObject({ value: { entries: [{ id: 1 }] } });
  expect(log({ connectionId: undefined, before: 5 })).toHaveProperty("refused");
  const count = () => db.prepare("SELECT count(*) AS n FROM unknown_account_log").get()?.n;
  now.mockReturnValue(1001 + 30 * day);
  expect(unknown()).toEqual([]);
  record.close();
  testRecord(path);
  expect(count()).toBe(0);
});

it("#4249: one bot refused the same thing again and again is one entry with its newest time, and pushes nothing else out", () => {
  const now = vi.spyOn(Date, "now");
  onTestFinished(() => now.mockRestore());
  const { record, db } = setup();
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
    VALUES ('bot-2', 'Other', 'null', 'codex', 'ask', 0, 'ready')`);
  const minute = 60_000;
  // Looked up once: reading the shell for it at each try took about half the time.
  const access = accessFor(record);
  const attempt = (at: number, fields: Payload = {}, target: Payload = {}) => {
    now.mockReturnValue(at);
    const finish = record.beginConnectionAccess({ ...access, ...target });
    const refused = { outcome: "blocked", count: 0, itemIds: [], atOnce: true };
    finish({ ...refused, ...fields } as AccessReport);
  };
  const entries = () => {
    const read = record.readers()["connection.log"]!({ connectionId: idOf(record) });
    const { value } = read as { value: { entries: Payload[] } };
    return value.entries.map(({ at, botId, capability, outcome }) =>
      [Number(at) / minute, botId, capability, outcome].join(" "),
    );
  };
  attempt(0, { outcome: "ok", count: 1, atOnce: undefined });
  // One more than the log keeps: as entries of their own, they would push the first out.
  for (let at = 2000 - MAX_ENTRIES; at <= 2000; at++) attempt(at * minute);
  expect(entries()).toEqual(["2000 bot-1 read blocked", "0 bot-1 read ok"]);
  // Another kind of access, another bot, and one that was under way are each their own.
  attempt(2001 * minute, {}, { capability: "draft" });
  attempt(2002 * minute, {}, { botId: "bot-2" });
  attempt(2003 * minute, { atOnce: undefined });
  attempt(2004 * minute);
  // So is the same again an hour later, and after one that worked.
  attempt(2064 * minute);
  attempt(2065 * minute, { outcome: "ok", count: 1, atOnce: undefined });
  attempt(2066 * minute);
  expect(entries()).toEqual([
    "2066 bot-1 read blocked",
    "2065 bot-1 read ok",
    "2064 bot-1 read blocked",
    "2004 bot-1 read blocked",
    "2003 bot-1 read blocked",
    "2002 bot-2 read blocked",
    "2001 bot-1 draft blocked",
    "2000 bot-1 read blocked",
    "0 bot-1 read ok",
  ]);
  expect(db.prepare("SELECT count(*) AS n FROM connection_log").get()?.n).toBe(9);
  expect(() => attempt(2067 * minute, { outcome: "ok" })).toThrow("Invalid account access.");
});

it("#4249: a quiet engine lets go of a try on an account that isn't connected after 30 days", () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const { record, db } = setup();
  record.logUnknownAccount("bot-1", "send");
  vi.advanceTimersByTime(30 * day + 1);
  expect(db.prepare("SELECT count(*) AS n FROM unknown_account_log").get()?.n).toBe(0);
});

it("#4249: a record from before keeps its accounts and their history, with no try on another yet", () => {
  const { path, record, db } = setup();
  record.beginConnectionAccess(accessFor(record))(accessFor(record));
  const kept = () =>
    ["connections", "connection_log"].map((table) => db.prepare(`SELECT * FROM ${table}`).all());
  const before = kept();
  record.close();
  db.exec(
    `${BEFORE_UNKNOWN_ACCOUNTS} UPDATE meta SET value = '${UNKNOWN_ACCOUNT_MIGRATION - 1}' WHERE key = 'schema_version';`,
  );
  const after = testRecord(path);
  expect(kept()).toEqual(before);
  expect(after.readers()["connection.log"]!({})).toEqual({ value: { entries: [] } });
});

/** Each kind of entry an account's log can hold, written in this order: its outcome, and its card. */
function writeEach(record: EngineRecord) {
  const send = { ...accessFor(record), capability: "send" } as const;
  const { botId, connectionId } = send;
  record.beginConnectionAccess(accessFor(record))(accessFor(record));
  for (const outcome of ["ok", "asked", "denied", "failed"] as const)
    record.beginConnectionAccess({ ...send, requestId: `mail-${outcome}` })({ ...send, outcome });
  record.beginConnectionAccess({ ...send, requestId: "mail-lost" })({
    ...send,
    outcome: "failed",
    unconfirmed: true,
  });
  const press = { botId, connectionId, requestId: "mail-asked" };
  record.logRefusedPress({ ...press, pressedBy: "device-1" });
  record.logRefusedPress({ ...press, pressedBy: "owner" });
  record.beginConnectionAccess({ ...send, requestId: "mail-open" });
}

it("#4177: an app from before reads every entry: what is new on one only adds to it", () => {
  const { record, log } = setup();
  writeEach(record);
  const { value } = log() as { value: { entries: BotAccess[] } };
  expect(
    value.entries.map(({ pressedBy, unconfirmed }) => pressedBy ?? unconfirmed ?? null),
  ).toEqual([null, "owner", "device-1", true, null, null, null, null, null]);
  for (const { pressedBy: _pressedBy, unconfirmed: _unconfirmed, ...known } of value.entries) {
    expect(Object.keys(known).sort()).toEqual(
      ["agent", "at", "botId", "botSequence", "capability", "connectionId", "count", "id"].concat([
        "itemIds",
        "outcome",
      ]),
    );
    expect(["pending", "ok", "blocked", "asked", "denied", "failed"]).toContain(known.outcome);
    expect(["read", "send"]).toContain(known.capability);
  }
});

it("#4177: only an email that failed can be one Gmail didn't confirm", () => {
  const { record } = setup();
  const send = { ...accessFor(record), capability: "send" } as const;
  const finish = record.beginConnectionAccess(send);
  expect(() => finish({ ...send, outcome: "ok", unconfirmed: true })).toThrow(
    "Invalid account access.",
  );
});

it("#4177: the same refused press is still one entry once its record was closed and opened again", () => {
  const { path, record, log } = setup();
  const { botId, connectionId } = accessFor(record);
  const press = { botId, connectionId, requestId: "mail-1", pressedBy: "device-1" };
  record.logRefusedPress(press);
  const before = log();
  record.close();
  const after = testRecord(path);
  after.logRefusedPress(press);
  const read = () => after.readers()["connection.log"]!({ connectionId });
  expect(read()).toEqual(before);
  after.logRefusedPress({ ...press, requestId: "mail-2" });
  after.logRefusedPress({ ...press, pressedBy: "device-2" });
  expect(read()).toMatchObject({
    value: { entries: [{ pressedBy: "device-2" }, { pressedBy: "device-1" }, { id: 1 }] },
  });
});

it("#4177: a record from before keeps its history's entries, their ids and their order, and one left under way stays so", () => {
  const { path, record, db, log } = setup();
  const send = { ...accessFor(record), capability: "send" } as const;
  record.beginConnectionAccess(accessFor(record))(accessFor(record));
  record.beginConnectionAccess(send)({ ...send, outcome: "failed" });
  record.beginConnectionAccess(send);
  const before = log() as { value: { entries: BotAccess[] } };
  expect(before.value.entries.map(({ id, outcome }) => [id, outcome])).toEqual([
    [3, "pending"],
    [2, "failed"],
    [1, "blocked"],
  ]);
  const { connectionId } = send;
  record.close();
  recordAt(db, MAIL_HISTORY_MIGRATION - 1);
  const columns = db.prepare("PRAGMA table_info(connection_log)").all();
  expect(columns.map((column) => column.name)).not.toContain("request_id");
  const after = testRecord(path);
  const read = () => after.readers()["connection.log"]!({ connectionId });
  expect(read()).toEqual(before);
  expect(after.sendsPending()).toBe(false);
  after.commit({ id: "restarted", kind: "mail.restarted", payload: {}, at: 9000 });
  expect(read()).toEqual(before);
  after.beginConnectionAccess(send);
  expect(read()).toMatchObject({
    value: { entries: [{ id: 4 }, { id: 3 }, { id: 2 }, { id: 1 }] },
  });
});

it("#4249: words a bot was handed before the update count as not known to be the owner's, and the owner's own words and routines stay theirs", () => {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  let at = 1000;
  const commit = (kind: string, payload: Payload, from?: From) => {
    const id = randomUUID();
    const { receipt, events } = record.commit({
      id,
      kind,
      payload,
      at: ++at,
      ...(from && { from }),
    });
    expect(receipt.status, `${kind}: ${receipt.error}`).toBe("accepted");
    return { events, made: receipt.made[0]! };
  };
  const own: From = { allowed: "owner", owner: true };
  const taskId = taskIdOf(createTask(record));
  const messageId = commit("message.send", { taskId, text: "Plan" }, own).made;
  const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
  commit("turn.begin", { turnId, subscriptionId: "codex" });
  const startedBy = { botId: "bot-1", taskId, turnId, tool: "start_task" };
  const { events } = commit("task.start", { botId: "bot-1", text: "Look", startedBy });
  const handed = String(events.find(({ kind }) => kind === "message.sent")!.taskId);
  const routine = { botId: "bot-1", name: "Tide", text: "Look", target: "new-task" };
  const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
  const owners = commit("checkin.create", { ...routine, schedule }, own).made;
  const bots = commit("checkin.schedule", { ...routine, taskId, turnId, schedule }).made;
  const known = (from: EngineRecord) =>
    from.view((state) => [
      ...[taskId, handed].map((id) => state.allFrom(id, state.ownerPerson()!)),
      ...[owners, bots].map((id) => state.checkInSpeaker(id).unproven !== true),
    ]);
  expect(known(record)).toEqual([true, true, true, true]);
  record.close();
  db.exec(
    `${BEFORE_UNKNOWN_ACCOUNTS} UPDATE meta SET value = '${UNKNOWN_ACCOUNT_MIGRATION - 1}' WHERE key = 'schema_version';`,
  );
  expect(known(testRecord(path))).toEqual([true, false, true, false]);
});

/** A call of a run from before: its tool where the engine kept it, else its title and work item. */
const CALLS_BEFORE: [
  string,
  boolean,
  { tool?: string; title: string; id?: string; file?: true },
][] = [
  ["another chat, by a call the engine kept", true, { tool: "read_task", title: "x" }],
  ["its list of chats", true, { tool: "list_tasks", title: "x" }],
  ["its routines", true, { tool: "list_routines", title: "x" }],
  ["what a brief is made from", true, { tool: "start_brief", title: "x" }],
  ["another chat, by its call's title", true, { title: "mcp__clawtrate__read_task" }],
  ["its routines, by its call's title", true, { title: "clawtrate: list_routines" }],
  ["something its call's title doesn't say", true, { title: "Look", id: ":tool:1" }],
  ["its bots", false, { tool: "list_bots", title: "x" }],
  ["its bots, by its call's title", false, { title: "clawtrate_list_bots", id: ":tool:1" }],
  ["a file", false, { title: "Read", id: ":tool:1", file: true }],
  ["a page, by its call's title", false, { title: "WebFetch" }],
];

it.each(CALLS_BEFORE)(
  "#4249: a chat whose run read %s before the update counts as holding words not known to be the owner's: %s",
  (_, counts, { tool = null, title, id = "", file }) => {
    const path = recordPath();
    const record = testRecord(path);
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    const from: From = { allowed: "owner", owner: true };
    const chat = (n: number) => {
      const taskId = taskIdOf(createTask(record, `create-${n}`));
      const payload = { taskId, text: "Plan" };
      const command = { id: `send-${n}`, kind: "message.send", payload, from, at: 2000 };
      const messageId = record.commit(command).receipt.made[0]!;
      return { taskId, turnId: record.view((state) => state.turnOfMessage(messageId))!.id };
    };
    const [read, other] = [chat(1), chat(2)];
    db.prepare(
      `INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal, engine_tool)
       VALUES (?, ?, ?, 'tool_call', 'completed', ?, ?, 1, ?)`,
    ).run(
      read.turnId,
      id === "" ? "call-1" : `${read.turnId}${id}`,
      read.taskId,
      title,
      JSON.stringify(file ? "notes.md" : null),
      tool,
    );
    record.close();
    db.exec(
      `${BEFORE_UNKNOWN_ACCOUNTS} UPDATE meta SET value = '${UNKNOWN_ACCOUNT_MIGRATION - 1}' WHERE key = 'schema_version';`,
    );
    const owners = testRecord(path).view((state) =>
      [read, other].map(({ taskId }) => state.allFrom(taskId, state.ownerPerson()!)),
    );
    expect(owners).toEqual([!counts, true]);
  },
);

it("#4249: a chat whose run was handed a brief before the update counts as holding words not known to be the owner's", () => {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const taskId = taskIdOf(createTask(record));
  const from: From = { allowed: "owner", owner: true };
  const send = { id: "send-1", kind: "message.send", payload: { taskId, text: "Plan" }, from };
  const messageId = record.commit({ ...send, at: 2000 }).receipt.made[0]!;
  const turnId = record.view((state) => state.turnOfMessage(messageId))!.id;
  db.prepare(
    `INSERT INTO brief_handoffs (turn_id, task_id, sources_json, read_json, created_at)
     VALUES (?, ?, '[]', '{}', 0)`,
  ).run(turnId, taskId);
  record.close();
  db.exec(
    `${BEFORE_UNKNOWN_ACCOUNTS} UPDATE meta SET value = '${UNKNOWN_ACCOUNT_MIGRATION - 1}' WHERE key = 'schema_version';`,
  );
  expect(testRecord(path).view((state) => state.allFrom(taskId, state.ownerPerson()!))).toBe(false);
});

it("#3616: does not log invalid counts, content in place of item ids or unbounded item lists", () => {
  const { record, log } = setup();
  const finish = record.beginConnectionAccess(accessFor(record));
  for (const fields of [
    { count: -1 },
    { count: 1.5 },
    { count: 1, itemIds: ["mail text"] },
    { count: 1, itemIds: ["Confidential"] },
    { count: 1, itemIds: ["12345678-1234-1234-1234-123456789abc"] },
    { count: 1, itemIds: ["x".repeat(257)] },
    { count: 51, itemIds: Array(51).fill(new ConnectionItem()) },
  ])
    expect(() => finish({ ...accessFor(record), ...fields } as AccessReport)).toThrow();
  for (const fields of [{ botId: "missing" }, { connectionId: "missing" }])
    expect(() => record.beginConnectionAccess({ ...accessFor(record), ...fields })).toThrow();
  expect(log()).toMatchObject({ value: { entries: [{ outcome: "pending", itemIds: [] }] } });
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
  const { path, record, grants } = setup();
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
  for (const fields of [{ scopes: [] }, { state: "disconnected" }]) {
    expect(grant().receipt.status).toBe("accepted");
    expect(grants()).toEqual([read]);
    expect(
      save({ ...account, ...fields, address: account.address.toUpperCase() }).receipt.status,
    ).toBe("accepted");
    expect(grants()).toEqual([]);
    expect(save(account).receipt.status).toBe("accepted");
  }
});

it("#3616: a delayed first grant fails after the scope is lost and regained", () => {
  const { save, grant, grants, record } = setup();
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
    const { run, grant, grants, botId, record } = lifecycle();
    await run("bot.create");
    expect(grant({ botId }).receipt.status).toBe("accepted");
    const reviewed = record.shell().sequence;
    await run("bot.remove");
    expect(grants()).toEqual([]);
    expect(grant({ botId }).receipt.status).toBe("refused");
    if (change === "replace") {
      await run("bot.purge");
      await run("bot.create");
    } else await run("bot.restore");
    expect(grant({ botId, reviewed }).receipt.status).toBe("refused");
    expect(grants()).toEqual([]);
    expect(grant({ botId }).receipt.status).toBe("accepted");
  });
}

for (const [field, value] of [
  ["id", { id: "UnrelatedText", ifChange: 0 }],
  ["mailbox URL", { connectedBy: new ConnectionPerson(), address: "https://desk@example.com" }],
  ["missing person", {}],
  ["role as person", { connectedBy: "owner" }],
  ["object as person", { connectedBy: {} }],
] as const) {
  it(`#3616: account creation rejects an untrusted ${field}`, () => {
    const { commit, record } = setup(false);
    expect(commit("connection.record", { ...account, ...value }).receipt.status).toBe("refused");
    expect(record.shell().connections).toEqual([]);
    expect(record.eventsAfter(0)).toEqual([]);
  });
}

for (const action of ["idle", "reopen"]) {
  it(`#3616: expired history leaves the database on ${action} without further access`, () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { path, record, db } = setup();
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
  const { record, commit } = setup();
  const payload = { connectionId: idOf(record), ...read };
  expect(commit("grant.set", payload).receipt.status).toBe("refused");
});

it("#3616: a delayed grant cannot undo a newer revocation", () => {
  const { record, grant, grants } = setup();
  expect(grant().receipt.status).toBe("accepted");
  const reviewed = record.shell().sequence;
  expect(grant({ mode: "off" }).receipt.status).toBe("accepted");
  expect(grant({ reviewed }).receipt.status).toBe("refused");
  expect(grants()).toEqual([]);
});

it("#3616: keeps the connecting person through scope changes and reopening and never treats Ask as approval", () => {
  const { db, path, record, save, grant, connector } = setup(false);
  const person = (address = account.address) =>
    db.prepare("SELECT connected_by FROM connections WHERE address = ?").get(address)?.connected_by;
  const created = save(account);
  const original = person();
  expect(original).toEqual(expect.any(String));
  expect(original).toBe(ConnectionPerson.idOf(connector));
  expect(save({ ...account, connectedBy: new ConnectionPerson() }).receipt.status).toBe("refused");
  expect(save({ ...other, connectedBy: new ConnectionPerson() }).receipt.status).toBe("accepted");
  expect(person(other.address)).not.toBe(original);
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
    const { grant, grants, record } = setup();
    const reviewed = record.shell().sequence;
    expect(grant({ capability: off, mode: "off" }).receipt.status).toBe("accepted");
    const mode = late === "read" ? "allow" : "ask";
    expect(grant({ capability: late, mode, reviewed }).receipt.status).toBe("refused");
    expect(grants()).toEqual([]);
  });
}

it("#3616: a disconnect cannot borrow another receipt or be replaced under its own id", () => {
  const { record, grant, grants, commit, report: prepare } = setup();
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
  it(`#3616: history and delayed refusals stay with the original bot after ${replace ? "replacement" : "purge"}`, async () => {
    const { run, record, botId, log } = lifecycle();
    await run("bot.create");
    const now = vi.spyOn(Date, "now").mockReturnValue(1000);
    onTestFinished(() => now.mockRestore());
    const attempt = { ...accessFor(record), botId };
    if (replace) record.beginConnectionAccess(attempt)(attempt);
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
    expect(sequence()).not.toBe(botSequence);
    if (replace) record.beginConnectionAccess(attempt)(attempt);
    const { value } = log() as { value: { entries: unknown[] } };
    const current = { agent: "claude", botSequence: sequence() };
    expect(value.entries).toMatchObject(replace ? [current, entry, entry] : [entry]);
    const visible = answerForKinds(
      "connection.log",
      value,
      new Set(["codex"]),
      () => new Set([botId]),
    );
    expect(visible).toMatchObject({ entries: replace ? [entry, entry] : [entry] });
  });
}

it("#3616: an agent change settled from old file work invalidates a pending grant", () => {
  const { grant, record, commit } = setup();
  const reviewed = record.shell().sequence;
  expect(
    commit("bot.settle", { botId: read.botId, work: "change", ok: true, set: { agent: "claude" } })
      .receipt.status,
  ).toBe("accepted");
  expect(record.shell().bots[0]?.agent).toBe("claude");
  expect(grant({ reviewed }).receipt.status).toBe("refused");
  expect(grant().receipt.status).toBe("accepted");
});

it("#3881 review: Remove takes every grant one bot holds on the account, whatever its value, and says which", () => {
  const { record, db, commit, grant, grants } = setup();
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES ('maple', 'Maple', 'null', 'claude', 'full', 0, 'ready')`);
  grant();
  grant({ capability: "calendar-read", mode: "ask" });
  grant({ capability: "send", mode: "ask" });
  grant({ botId: "maple", mode: "ask" });
  const remove = (fields: Payload = {}) =>
    commit("grant.remove", {
      connectionId: idOf(record),
      botId: "bot-1",
      reviewed: record.shell().sequence,
      ...fields,
    });
  // A look from before the last change is refused, and nothing goes.
  expect(remove({ reviewed: 1 }).receipt.status).toBe("refused");
  const removed = remove();
  expect(removed.receipt.status).toBe("accepted");
  expect([...removed.receipt.made].sort()).toEqual(["calendar-read", "draft", "read", "send"]);
  expect(grants()).toEqual([{ botId: "maple", capability: "read", mode: "ask" }]);
  // Nothing left to take: accepted, and it names none.
  expect(remove().receipt.made).toEqual([]);
  expect(remove({ extra: 1 }).receipt.status).toBe("refused");
});

it("#4026: a Remove that finds nothing still refuses an Allow made before it", () => {
  const { record, commit, grant, grants } = setup();
  const reviewed = record.shell().sequence;
  const removed = commit("grant.remove", {
    connectionId: idOf(record),
    botId: read.botId,
    reviewed,
  }).receipt;
  expect(removed).toMatchObject({ status: "accepted", made: [] });
  expect(grant({ reviewed }).receipt.status).toBe("refused");
  expect(grants()).toEqual([]);
  expect(grant().receipt.status).toBe("accepted");
});

it("#3881 review: the owner's Remove is no use of a bot another bot made, so its making can still be undone", () => {
  const { record, db, commit, grant } = setup();
  db.exec(`INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status)
     VALUES ('maple', 'Maple', 'null', 'claude', 'full', 0, 'ready')`);
  db.exec(`INSERT INTO bot_makes (id, bot_id, maker_id, task_id, turn_id, message_id, depth)
     VALUES ('make-1', 'maple', 'bot-1', 'task-x', 'turn-x', 'message-x', 1)`);
  const used = () => record.view((state) => state.usedByPerson("maple"));
  expect(grant({ botId: "maple", mode: "ask" }).receipt.status).toBe("accepted");
  expect(
    commit("grant.remove", {
      connectionId: idOf(record),
      botId: "maple",
      reviewed: record.shell().sequence,
    }).receipt.made,
  ).toEqual(["read"]);
  expect(used()).toBe(false);
});
