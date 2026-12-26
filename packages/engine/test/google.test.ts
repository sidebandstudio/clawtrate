import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  googleHost,
  signInGoogle,
  disconnectGoogle,
  forgetGoogle,
} from "../../../apps/desktop/src/host/google.ts";
import {
  EARLY_GOOGLE_FILE,
  earlyGoogle,
  googleConfiguration,
  hasLoginKeychain,
  macKeychain,
} from "../src/connections/mac.ts";
import { googleAccounts, offeredGroups, type GoogleOptions } from "../src/connections/accounts.ts";
import { ConnectionPerson, grantSet } from "../src/connections/record.ts";
import { ENGINE_PROTOCOL, googleScopes, scopeUrl, type GoogleGroup } from "../src/wire/frames.ts";
import { openTestRecord, recordPath, testRecord } from "./helpers.ts";
import { connect, markOwn, owner, SECRET, serve, type Frame, type Peer } from "./socket.ts";
import { googleServer } from "./google-server.ts";
import { EARLY_BUILD, googleFrom } from "./google-module.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { OutcomeUnknownError } from "../../engine-client/src/errors.ts";

const connectAll = { kind: "connection.connect", groups: ["mail", "calendar"] } as const;
const local = { remote: false } as const;
async function setup(configured = true, groups?: readonly GoogleGroup[]) {
  const remote = await googleServer();
  onTestFinished(remote.close);
  const path = recordPath();
  const options = {
    ...remote.google,
    groups: groups ?? remote.google.groups,
    clientId: configured ? remote.google.clientId : "",
  };
  // Grants are decided as the engine's start assembles them.
  let stopping: (id: string) => boolean = () => false;
  const record = testRecord(path, {
    deciders: { "grant.set": grantSet(offeredGroups(options), (id) => stopping(id)) },
  });
  const accounts = googleAccounts(record, options);
  stopping = accounts.stopping;
  onTestFinished(accounts.close);
  const server = await serve(record, { callers: accounts.callers, google: accounts.offered });
  const me = await owner(server.port);
  const frames: Frame[] = [];
  function calls(peer: Peer) {
    return {
      async call(kind: string, payload: Frame) {
        const id = "call-" + frames.length;
        const frame = { t: "call", kind, payload, id };
        frames.push(frame);
        peer.send(frame);
        for (;;) {
          const answer = await Promise.race([peer.next(), peer.closed]);
          // As the app's client says of a call that went and whose socket closed unanswered.
          if (typeof answer === "number") throw new OutcomeUnknownError();
          if (answer.id !== id) continue;
          if (!answer.ok)
            throw Object.assign(new Error(String(answer.reason)), {
              kind: answer.kind,
              connectionId: answer.connectionId,
            });
          return answer.value;
        }
      },
    };
  }
  const engine = calls(me);
  const keychain = remote.google.keychain;
  const current = () => record.shell().connections![0]!;
  const sign = (request: Parameters<typeof signInGoogle>[1] = connectAll) =>
    signInGoogle(engine, request, local, new AbortController().signal, remote.browser);
  const grantReceipt = (capability: string) =>
    record.commit({
      id: "set-" + capability,
      kind: "grant.set",
      at: 1000,
      payload: {
        botId: "bot-1",
        connectionId: current().id,
        reviewed: record.shell().sequence,
        capability,
        mode: "allow",
      },
    }).receipt;
  const grant = (capability: string) => grantReceipt(capability).status;
  /**
   * The engine stopped and started again on the same record, keychain and stand-in Google. With
   * `cut`, what it was doing never gets to finish, as when its process is killed.
   */
  async function restart(cut = false) {
    if (!cut) await accounts.close();
    await server.close();
    record.close();
    let leaving: (id: string) => boolean = () => false;
    // Reopen the same events without restarting the fixture's counting IDs at one.
    const again = openTestRecord(path, {
      deciders: { "grant.set": grantSet(offeredGroups(options), (id) => leaving(id)) },
    });
    const next = googleAccounts(again, options);
    leaving = next.stopping;
    onTestFinished(next.close);
    const started = await serve(again, { callers: next.callers, google: next.offered });
    return { record: again, accounts: next, engine: calls(await owner(started.port)) };
  }
  return {
    grantReceipt,
    ...remote,
    accounts,
    engine,
    record,
    current,
    grant,
    keychain,
    sign,
    frames,
    me,
    path,
    server,
    calls,
    restart,
  };
}

it("#4146: new local sign-ins share one private person after a restart without sharing account IDs", async () => {
  const s = await setup();
  await s.sign();
  const first = s.current().id;
  s.fake.address = "again@example.com";
  s.fake.subject = randomUUID();
  await s.sign();
  const rows = s.record.shell().connections!;
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map((row) => row.id)).size).toBe(2);
  const db = new DatabaseSync(s.path, { readOnly: true });
  try {
    const person = db.prepare("SELECT value FROM meta WHERE key = 'local_person'").get()?.value;
    expect(person).toEqual(expect.any(String));
    const owners = db.prepare("SELECT connected_by FROM connections").all();
    expect(owners.map((row) => row.connected_by)).toEqual([person, person]);
    const events = db.prepare("SELECT payload_json FROM events").all();
    expect(JSON.stringify([events, rows, s.frames, s.me.texts])).not.toContain(String(person));
  } finally {
    db.close();
  }
  await s.server.close();
  s.record.close();
  const again = testRecord(s.path);
  expect(again.view((view) => view.connectedHere(first))).toBe(true);
  expect(again.shell().connections).toEqual(rows);
  expect(again.pendingMail.size).toBe(0);
});

it("#3633: startup and reading settings leave the browser closed until the owner starts sign-in", async () => {
  const s = await setup();
  const open = vi.spyOn(s.browser, "open");
  const host = googleHost(s.engine, s.browser);
  s.me.send({ t: "follow", stream: "shell" });
  const shell = await s.me.next();
  expect(shell.t).toBe("shell");
  expect(shell.settings).toBeDefined();
  expect(s.frames).toEqual([]);
  expect(s.fake.paths).toEqual([]);
  expect(open).not.toHaveBeenCalled();
  const result = await host.signIn(connectAll, local, new AbortController().signal);
  expect(result.kind).toBe("connected");
  expect(open).toHaveBeenCalledOnce();
});

it("#3633: exchanges a browser return once on its owner's socket and keeps credentials out of every row and frame", async () => {
  const s = await setup();
  const confirmHandover = vi.fn(async () => true);
  const other = s.calls(await owner(s.server.port));
  const host = {
    async call(kind: string, payload: Frame) {
      if (kind === "connection.finish") await expect(other.call(kind, payload)).rejects.toThrow();
      return s.engine.call(kind, payload);
    },
  };
  s.me.send({ t: "follow", stream: "shell" });
  const connected = await signInGoogle(
    host,
    connectAll,
    { remote: true, confirmHandover },
    new AbortController().signal,
    s.browser,
  );
  expect(connected.kind).toBe("connected");
  expect(confirmHandover).toHaveBeenCalledTimes(1);
  expect(s.current()).toMatchObject({
    address: s.fake.address,
    state: "connected",
    scopes: googleScopes,
    grants: [],
  });
  expect(s.fake.authorizations[0]!.get("scope")).toBe(
    ["openid", "email", ...googleScopes.map(scopeUrl)].join(" "),
  );
  expect((await s.keychain.get(s.current().id))?.refresh).toBeTruthy();
  const finish = s.frames.at(-1)!;
  await expect(s.engine.call("connection.finish", finish.payload as Frame)).rejects.toThrow();
  expect(s.fake.exchanges).toBe(1);
  expect(s.server.lastError).toBeUndefined();
  const db = new DatabaseSync(s.path, { readOnly: true });
  try {
    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((row) => db.prepare('SELECT * FROM "' + String(row.name) + '"').all());
    const visible = JSON.stringify([
      s.record.shell(),
      s.record.eventsAfter(0),
      rows,
      s.frames,
      s.me.texts,
    ]);
    expect(s.fake.secrets.length).toBe(5);
    for (const secret of s.fake.secrets) expect(visible.includes(secret)).toBe(false);
  } finally {
    db.close();
  }
});

it("#3633: ignores wrong and duplicate state and spends a matching loopback callback once", async () => {
  const s = await setup();
  const statuses: number[] = [];
  const browser = {
    ...s.browser,
    async open(url: string) {
      const correct = await s.redirect(url);
      const wrong = new URL(correct);
      wrong.searchParams.set("state", "wrong");
      const duplicate = new URL(correct);
      duplicate.searchParams.append("state", correct.searchParams.get("state")!);
      for (const address of [wrong, duplicate, correct, correct])
        statuses.push((await fetch(address)).status);
    },
  };
  const result = await signInGoogle(
    s.engine,
    connectAll,
    local,
    new AbortController().signal,
    browser,
  );
  expect(statuses).toEqual([400, 400, 200, 400]);
  expect(result.kind).toBe("connected");
  expect(s.fake.exchanges).toBe(1);
});

it("#3633: cancellation, denial and a declined handover spend no code and leave no pending account", async () => {
  const s = await setup();
  const stop = new AbortController();
  const browser = {
    ...s.browser,
    async open() {
      stop.abort();
    },
  };
  expect((await signInGoogle(s.engine, connectAll, local, stop.signal, browser)).kind).toBe(
    "cancelled",
  );
  s.fake.consent = false;
  expect((await s.sign()).kind).toBe("cancelled");
  s.fake.consent = true;
  const confirmHandover = vi.fn(async () => false);
  expect(
    (
      await signInGoogle(
        s.engine,
        connectAll,
        { remote: true, confirmHandover },
        new AbortController().signal,
        s.browser,
      )
    ).kind,
  ).toBe("cancelled");
  expect(confirmHandover).toHaveBeenCalledOnce();
  expect(s.fake.exchanges).toBe(0);
  expect(s.record.shell().connections).toEqual([]);
}, 20000);

it("#3633: a short reconnect clears only grants that lost scope and keeps the reason after reopening", async () => {
  const s = await setup();
  await s.sign();
  expect(s.grant("read")).toBe("accepted");
  expect(s.grant("draft")).toBe("accepted");
  const id = s.current().id;
  s.fake.granted = ["gmail.readonly"];
  const request = {
    kind: "connection.reconnect",
    connectionId: id,
    groups: ["mail", "calendar"],
  } as const;
  expect((await s.sign(request)).kind).toBe("connected");
  expect(s.current()).toMatchObject({
    id,
    scopes: s.fake.granted,
    grants: [{ capability: "read" }],
    scopeLoss: [
      { scope: "gmail.compose", reason: "not-granted" },
      { scope: "calendar.events.readonly", reason: "not-granted" },
    ],
  });
  const kept = s.current();
  const token = await s.keychain.get(id);
  s.fake.subject = randomUUID();
  s.fake.address = "different@example.com";
  expect((await s.sign(request)).kind).toBe("account-mismatch");
  expect(s.current()).toEqual(kept);
  expect(await s.keychain.get(id)).toEqual(token);
  s.record.close();
  expect(testRecord(s.path).shell().connections).toEqual([kept]);
}, 20000);

it("#3633: adding and dropping a scope replaces consent without bringing any grant back", async () => {
  const s = await setup();
  s.fake.granted = ["gmail.readonly"];
  await s.sign({ kind: "connection.connect", groups: ["mail"] });
  s.fake.granted = undefined;
  const connectionId = s.current().id;
  const choice = { connectionId, scope: "gmail.compose" } as const;
  await s.sign({ kind: "connection.scope.add", ...choice });
  expect(s.current().scopes).toEqual(["gmail.readonly", "gmail.compose"]);
  expect(s.grant("draft")).toBe("accepted");
  await s.sign({ kind: "connection.scope.remove", ...choice });
  expect(s.fake.authorizations.at(-1)?.get("scope")).toBe(
    "openid email " + scopeUrl("gmail.readonly"),
  );
  expect(s.current()).toMatchObject({
    grants: [],
    scopeLoss: [{ scope: choice.scope, reason: "removed" }],
  });
  await s.sign({ kind: "connection.scope.add", ...choice });
  expect(s.current().scopeLoss).toBeUndefined();
  expect(s.current().grants).toEqual([]);
}, 20000);

it("#3633: a Mac without packaged configuration stays off even with runtime environment variables", () => {
  vi.stubEnv("CLAWTRATE_GOOGLE_CLIENT_ID", "desktop");
  vi.stubEnv("CLAWTRATE_GOOGLE_GROUPS", "mail");
  vi.stubEnv("CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID", "desktop");
  vi.stubEnv("CLAWTRATE_RELEASE_GOOGLE_GROUPS", "calendar");
  try {
    expect(googleConfiguration("{}")).toEqual({ clientId: "", clientSecret: "", groups: [] });
    expect(
      googleConfiguration(
        JSON.stringify({
          clientId: "packaged",
          clientSecret: "made-up",
          groups: ["calendar", "unknown"],
        }),
      ),
    ).toEqual({ clientId: "packaged", clientSecret: "made-up", groups: ["calendar"] });
  } finally {
    vi.unstubAllEnvs();
  }
});

function refusals(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db
      .prepare("SELECT kind, refused_kind FROM receipts WHERE status = 'refused' ORDER BY rowid")
      .all();
  } finally {
    db.close();
  }
}

const calendarOnly = { kind: "connection.connect", groups: ["calendar"] } as const;

it("#3633: an empty Calendar connects through OpenID without opening mail or events", async () => {
  const s = await setup(true, ["calendar"]);
  expect((await s.sign(calendarOnly)).kind).toBe("connected");
  expect(s.fake.paths).toEqual(["/authorize", "/token", "/keys"]);
  expect(s.current()).toMatchObject({
    address: s.fake.address,
    scopes: ["calendar.events.readonly"],
  });
  expect(s.fake.authorizations[0]?.get("scope")).toBe(
    "openid email " + scopeUrl("calendar.events.readonly"),
  );
});

it("#3633: a new verified address for the same subject keeps the connection id and grants", async () => {
  const s = await setup();
  await s.sign(calendarOnly);
  expect(s.grant("calendar-read")).toBe("accepted");
  const before = s.current();
  s.fake.address = "changed@example.com";
  const connectionId = before.id;
  const result = await s.sign({ kind: "connection.reconnect", connectionId, groups: ["calendar"] });
  expect(result).toEqual({ kind: "connected", connectionId });
  expect(s.current()).toMatchObject({
    id: connectionId,
    address: s.fake.address,
    grants: before.grants,
  });
  expect((await s.keychain.get(connectionId))?.address).toBe(s.fake.address);
  s.fake.address = "updated@example.com";
  expect((await s.sign({ kind: "connection.scope.add", connectionId, group: "mail" })).kind).toBe(
    "connected",
  );
  expect(s.current()).toMatchObject({
    id: connectionId,
    address: s.fake.address,
    grants: before.grants,
  });
}, 20000);

it("#3633: a reassigned address starts with a new connection and no inherited grants", async () => {
  const s = await setup();
  const oldAddress = s.fake.address;
  await s.sign(calendarOnly);
  expect(s.grant("calendar-read")).toBe("accepted");
  const connectionId = s.current().id;
  s.fake.address = "moved@example.com";
  await s.sign({ kind: "connection.reconnect", connectionId, groups: ["calendar"] });
  s.fake.subject = randomUUID();
  s.fake.address = oldAddress;
  const result = await s.sign(calendarOnly);
  expect(result.kind).toBe("connected");
  const rows = s.record.shell().connections!;
  expect(rows).toHaveLength(2);
  expect(rows.find((row) => row.address === oldAddress)).toMatchObject({
    id: expect.not.stringMatching(connectionId),
    grants: [],
  });
  expect(rows.find((row) => row.id === connectionId)).toMatchObject({
    address: "moved@example.com",
    grants: [{ capability: "calendar-read" }],
  });
}, 20000);

it("#3633: another subject with the same address cannot claim an account on connect, reconnect or addition", async () => {
  const s = await setup();
  await s.sign(calendarOnly);
  expect(s.grant("calendar-read")).toBe("accepted");
  const before = s.current();
  const connectionId = before.id;
  const value = await s.keychain.get(connectionId);
  const writes = vi.spyOn(s.keychain, "set");
  s.fake.subject = randomUUID();
  for (const request of [
    calendarOnly,
    { kind: "connection.reconnect", connectionId, groups: ["calendar"] },
    { kind: "connection.scope.add", connectionId, group: "mail" },
  ] as const) {
    expect(await s.sign(request)).toEqual({ kind: "account-mismatch" });
    expect(s.record.shell().connections).toEqual([before]);
    expect(await s.keychain.get(connectionId)).toEqual(value);
  }
  expect(writes).not.toHaveBeenCalled();
  expect(s.fake.revocations).toBe(0);
}, 20000);

for (const [name, claims] of [
  ["an unverified email", { email_verified: false }],
  ["an absent email", { email: undefined }],
  ["an absent subject", { sub: undefined }],
  ["another audience", { aud: "other" }],
  ["another issuer", { iss: "https://example.com" }],
  ["another nonce", { nonce: "wrong" }],
  ["an expired ID token", { exp: 1 }],
  ["a bad signature", {}],
  ["no ID token", {}],
] as const) {
  it(`#3633: reconnect with ${name} leaves the existing credential and grants alone`, async () => {
    const s = await setup();
    await s.sign(calendarOnly);
    expect(s.grant("calendar-read")).toBe("accepted");
    const before = s.current();
    const prior = await s.keychain.get(before.id);
    const writes = vi.spyOn(s.keychain, "set");
    s.fake.claims = claims;
    s.fake.badSignature = name === "a bad signature";
    s.fake.noIdToken = name === "no ID token";
    const result = await s.sign({
      kind: "connection.reconnect",
      connectionId: before.id,
      groups: ["calendar"],
    });
    expect(result).toEqual({ kind: "identity-unavailable" });
    expect(writes).not.toHaveBeenCalled();
    expect(await s.keychain.get(before.id)).toEqual(prior);
    expect(s.current()).toEqual(before);
    expect(s.fake.revocations).toBe(0);
  }, 15000);
}

it("#3633: the subject digest stays in the account row alone and the ID token is discarded", async () => {
  const s = await setup();
  s.me.send({ t: "follow", stream: "shell" });
  await s.sign();
  const connectionId = s.current().id;
  expect(s.grant("read")).toBe("accepted");
  s.record.beginConnectionAccess({ connectionId, botId: "bot-1", capability: "read" })({
    outcome: "blocked",
    count: 0,
    itemIds: [],
  });
  // Wait for the shell follower to receive the change before inspecting all socket traffic.
  await s.engine.call("connection.refresh", { connectionId });
  const db = new DatabaseSync(s.path, { readOnly: true });
  try {
    const key = createHash("sha256")
      .update("https://accounts.google.com\0" + s.fake.subject)
      .digest("hex");
    expect(
      db.prepare("SELECT subject_key FROM connections WHERE id=?").get(connectionId)?.subject_key,
    ).toBe(key);
    const rows = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name!='connections'")
      .all()
      .map((row) => db.prepare('SELECT * FROM "' + String(row.name) + '"').all());
    const visible = JSON.stringify([
      rows,
      s.record.shell(),
      s.record.eventsAfter(0),
      s.me.texts,
      s.frames,
    ]);
    const stored = JSON.stringify(await s.keychain.get(connectionId));
    expect(visible).not.toContain(key);
    expect(stored).not.toContain(key);
    expect(stored).not.toContain(s.fake.subject);
    expect(visible).not.toContain(s.fake.subject);
    expect(stored).not.toContain(s.fake.secrets.at(-1));
    expect(visible).not.toContain(s.fake.secrets.at(-1));
  } finally {
    db.close();
  }
});

it("#3633: Calendar alone connects and keeps calendar access when the record refuses mail grants", async () => {
  const s = await setup(true, ["calendar"]);
  expect((await s.sign({ kind: "connection.connect", groups: ["calendar"] })).kind).toBe(
    "connected",
  );
  expect(s.fake.authorizations[0]?.get("scope")).toBe(
    "openid email " + scopeUrl("calendar.events.readonly"),
  );
  expect(s.current().address).toBe(s.fake.address);
  expect(s.grant("calendar-read")).toBe("accepted");
  const before = s.current();
  for (const capability of ["read", "draft"]) {
    expect(s.grantReceipt(capability)).toMatchObject({
      status: "refused",
      refusedKind: "group-unavailable",
    });
  }
  expect(s.current()).toEqual(before);
  expect(refusals(s.path)).toEqual(
    Array(2).fill({ kind: "grant.set", refused_kind: "group-unavailable" }),
  );
});

it("#3633: adding Mail asks for both groups and keeps the calendar grant on the same account", async () => {
  const s = await setup();
  await s.sign({ kind: "connection.connect", groups: ["calendar"] });
  const connectionId = s.current().id;
  expect(s.grant("calendar-read")).toBe("accepted");
  const added = await s.sign({ kind: "connection.scope.add", connectionId, group: "mail" });
  expect(added).toEqual({ kind: "connected", connectionId });
  expect(s.fake.authorizations[1]?.get("scope")).toBe(
    ["openid", "email", ...googleScopes.map(scopeUrl)].join(" "),
  );
  expect(s.current()).toMatchObject({
    scopes: googleScopes,
    grants: [{ capability: "calendar-read" }],
  });
  expect(s.grant("read")).toBe("accepted");
  await s.sign({ kind: "connection.scope.remove", connectionId, group: "mail" });
  expect(s.current()).toMatchObject({
    scopes: ["calendar.events.readonly"],
    grants: [{ capability: "calendar-read" }],
  });
}, 20000);

it("#3633: adding Mail hints the calendar address and refuses a different account before writing a credential", async () => {
  const s = await setup();
  s.fake.expires = 1;
  await s.sign({ kind: "connection.connect", groups: ["calendar"] });
  expect(s.grant("calendar-read")).toBe("accepted");
  const before = s.current();
  const connectionId = before.id;
  const prior = await s.keychain.get(connectionId);
  const writes = vi.spyOn(s.keychain, "set");
  s.fake.subject = randomUUID();
  s.fake.address = "another@example.com";
  const result = await s.sign({ kind: "connection.scope.add", group: "mail", connectionId });
  expect(s.fake.authorizations[1]?.get("login_hint")).toBe(before.address);
  expect(result).toEqual({ kind: "account-mismatch" });
  expect(writes).not.toHaveBeenCalled();
  expect(s.record.shell().connections).toEqual([before]);
  expect(await s.keychain.get(connectionId)).toEqual(prior);
  await s.engine.call("connection.refresh", { connectionId });
  expect(s.fake.refreshes).toBe(1);
  expect(s.current()).toEqual(before);
});

it("#3633: a partial Mail consent keeps Calendar and records just the mail permission returned", async () => {
  const s = await setup();
  await s.sign({ kind: "connection.connect", groups: ["calendar"] });
  expect(s.grant("calendar-read")).toBe("accepted");
  const connectionId = s.current().id;
  s.fake.granted = ["calendar.events.readonly", "gmail.readonly"];
  expect((await s.sign({ kind: "connection.scope.add", group: "mail", connectionId })).kind).toBe(
    "connected",
  );
  expect(s.current()).toMatchObject({
    id: connectionId,
    scopes: ["gmail.readonly", "calendar.events.readonly"],
    scopeLoss: [{ scope: "gmail.compose", reason: "not-granted" }],
    grants: [{ capability: "calendar-read" }],
  });
  expect(s.grant("read")).toBe("accepted");
  expect(s.grant("draft")).toBe("refused");
});

it("#3633: cancelling or failing a Mail addition cannot replace the calendar credential or its grant", async () => {
  const s = await setup();
  await s.sign({ kind: "connection.connect", groups: ["calendar"] });
  expect(s.grant("calendar-read")).toBe("accepted");
  const before = s.current();
  const previous = await s.keychain.get(before.id);
  const add = () =>
    s.sign({ kind: "connection.scope.add", group: "mail", connectionId: before.id });
  s.fake.consent = false;
  expect((await add()).kind).toBe("cancelled");
  s.fake.consent = true;
  s.fake.granted = ["gmail.readonly"];
  expect((await add()).kind).toBe("failed");
  s.fake.granted = undefined;
  vi.spyOn(s.keychain, "set").mockRejectedValueOnce(new Error());
  expect((await add()).kind).toBe("failed");
  expect(await s.keychain.get(before.id)).toEqual(previous);
  expect(s.current()).toEqual(before);
  s.fake.granted = ["calendar.events.readonly"];
  expect((await add()).kind).toBe("connected");
  expect(s.current()).toMatchObject({
    state: "connected",
    grants: before.grants,
    scopes: before.scopes,
    scopeLoss: [
      { scope: "gmail.readonly", reason: "not-granted" },
      { scope: "gmail.compose", reason: "not-granted" },
    ],
  });
}, 20000);

it("#3633: a calendar-only build records a disabled mail request before opening the browser", async () => {
  const s = await setup(true, ["calendar"]);
  const opened = vi.spyOn(s.browser, "open");
  expect((await s.sign()).kind).toBe("group-unavailable");
  expect(opened).not.toHaveBeenCalled();
  await s.sign({ kind: "connection.connect", groups: ["calendar"] });
  const connectionId = s.current().id;
  expect((await s.sign({ kind: "connection.scope.add", connectionId, group: "mail" })).kind).toBe(
    "group-unavailable",
  );
  expect(
    (await s.sign({ kind: "connection.scope.add", connectionId, scope: "gmail.compose" })).kind,
  ).toBe("group-unavailable");
  expect(
    (await s.sign({ kind: "connection.reconnect", connectionId, groups: ["mail"] })).kind,
  ).toBe("group-unavailable");
  expect(opened).toHaveBeenCalledTimes(1);
  expect(s.fake.authorizations.map((q) => q.get("scope"))).toEqual([
    "openid email " + scopeUrl("calendar.events.readonly"),
  ]);
  expect(refusals(s.path)).toEqual(
    Array(4).fill({ kind: "connection.unavailable", refused_kind: "group-unavailable" }),
  );
});

it("#3633: a client id with no enabled groups cannot open a browser", async () => {
  const s = await setup(true, []);
  const opened = vi.spyOn(s.browser, "open");
  expect((await s.sign()).kind).toBe("group-unavailable");
  expect(opened).not.toHaveBeenCalled();
  expect(s.current()).toBeUndefined();
  expect(refusals(s.path)).toEqual([
    { kind: "connection.unavailable", refused_kind: "group-unavailable" },
  ]);
});

it("#3633: adding Calendar keeps only the mail scope the owner granted", async () => {
  const s = await setup(true, ["mail", "calendar"]);
  s.fake.granted = ["gmail.readonly"];
  await s.sign({ kind: "connection.connect", groups: ["mail"] });
  expect(s.fake.authorizations[0]?.get("scope")).toBe(
    ["openid", "email", scopeUrl("gmail.readonly"), scopeUrl("gmail.compose")].join(" "),
  );
  s.fake.granted = undefined;
  const connectionId = s.current().id;
  await s.sign({ kind: "connection.scope.add", connectionId, group: "calendar" });
  expect(s.current().scopes).toEqual(["gmail.readonly", "calendar.events.readonly"]);
  expect(s.current().scopeLoss).toEqual([{ scope: "gmail.compose", reason: "not-granted" }]);
});

it("#3633: refresh keeps the offline credential, drops lost scopes and does not retry after a refusal", async () => {
  const s = await setup();
  s.fake.expires = 1;
  await s.sign();
  const connectionId = s.current().id;
  const before = await s.keychain.get(connectionId);
  const refresh = () => s.engine.call("connection.refresh", { connectionId });
  await refresh();
  const updated = await s.keychain.get(connectionId);
  expect(updated?.access).not.toBe(before?.access);
  expect(updated?.refresh).toBe(before?.refresh);
  expect(s.current().scopes).toEqual(googleScopes);
  expect(s.grant("draft")).toBe("accepted");
  s.fake.granted = ["gmail.readonly"];
  await refresh();
  expect(s.current().grants).toEqual([]);
  expect(s.current().scopeLoss?.[0]?.reason).toBe("not-granted");
  s.fake.refreshStatus = 503;
  await expect(refresh()).rejects.toThrow();
  expect(s.current().state).toBe("connected");
  s.fake.refreshStatus = 400;
  await expect(refresh()).rejects.toThrow("Reconnect");
  expect(s.current().state).toBe("needs-reconnect");
  await expect(refresh()).rejects.toThrow();
  expect(s.fake.refreshes).toBe(4);
  expect(s.server.lastError).toBeUndefined();
  for (const secret of s.fake.secrets) expect(s.me.texts.join("").includes(secret)).toBe(false);
});

it("#3633: provider revocation stops access and reconnect retains only the returned permissions", async () => {
  const s = await setup();
  s.fake.expires = 1;
  await s.sign();
  expect(s.grant("read")).toBe("accepted");
  const connectionId = s.current().id;
  s.fake.refreshStatus = 401;
  await expect(s.engine.call("connection.refresh", { connectionId })).rejects.toThrow("Reconnect");
  expect(s.current()).toMatchObject({ state: "needs-reconnect", grants: [] });
  s.fake.granted = ["gmail.compose"];
  await s.sign({ kind: "connection.reconnect", connectionId, groups: ["mail", "calendar"] });
  expect(s.current()).toMatchObject({ state: "connected", scopes: s.fake.granted, grants: [] });
});

it("#3633: disconnect asks once, revokes before deleting and clears the grants even if the keychain is locked", async () => {
  const s = await setup();
  await s.sign();
  expect(s.grant("read")).toBe("accepted");
  const id = s.current().id;
  const confirm = vi.fn(async () => true);
  const disconnect = () => disconnectGoogle(s.engine, id, s.record.shell().sequence, confirm);
  expect(
    await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => false),
  ).toEqual({ kind: "cancelled" });
  expect(s.fake.revocations).toBe(0);
  let present = false;
  s.fake.beforeRevoke = async () => {
    present = !!(await s.keychain.get(id));
  };
  s.fake.revokeStatus = 503;
  expect(await disconnect()).toEqual({ kind: "google-unconfirmed" });
  expect(confirm).toHaveBeenCalledOnce();
  expect(present).toBe(true);
  expect(s.current()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  expect(await s.keychain.get(id)).toBeDefined();
  s.fake.revokeStatus = 200;
  vi.spyOn(s.keychain, "delete").mockRejectedValueOnce(new Error("locked"));
  expect(await disconnect()).toEqual({ kind: "credential-kept" });
  expect(s.current()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  // Google already ended it, but its answer now is only that this sign-in is invalid.
  s.fake.revokeStatus = 400;
  expect(await disconnect()).toEqual({ kind: "removed-here" });
  expect(await s.keychain.get(id)).toBeUndefined();
  expect(s.current()).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
  expect(s.current()).not.toHaveProperty("revokePending");
});

it("#3633: a paired manager cannot start, finish, change, refresh or disconnect an account", async () => {
  const s = await setup();
  const { code } = (await s.engine.call("device.code.create", {})) as { code: string };
  const peer = await connect(s.server.port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Paired" } });
  expect((await peer.next()).t).toBe("welcome");
  for (const op of [
    "connect",
    "reconnect",
    "finish",
    "cancel",
    "scope.add",
    "scope.remove",
    "refresh",
    "disconnect.ask",
    "disconnect",
    "forget",
  ])
    await expect(s.calls(peer).call("connection." + op, {})).rejects.toThrow("not allowed");
  await expect(
    s.engine.call("connection.connect", { port: 12534, scopes: ["calendar.events"] }),
  ).rejects.toThrow();
});

it("#3633: an engine without a client id refuses sign-in and keeps serving its owner", async () => {
  const s = await setup(false);
  await expect(s.engine.call("connection.connect", {})).rejects.toThrow(
    "Connections cannot sign in yet",
  );
  expect((await s.sign()).kind).toBe("group-unavailable");
  expect(s.fake.authorizations).toHaveLength(0);
  expect(await s.engine.call("device.code.create", {})).toHaveProperty("code");
});

it("#3633: a wider reply or a failed keychain write cannot publish a connected account", async () => {
  const s = await setup();
  s.fake.granted = [...googleScopes];
  expect((await s.sign({ kind: "connection.connect", groups: ["mail"] })).kind).toBe("failed");
  expect(s.current()).toBeUndefined();
  vi.spyOn(s.keychain, "set").mockImplementationOnce(async (_, value) => {
    throw new Error(value.access);
  });
  expect((await s.sign()).kind).toBe("failed");
  expect(s.current()).toBeUndefined();
  expect(s.server.lastError).toBeUndefined();
  for (const secret of s.fake.secrets) expect(s.me.texts.join("").includes(secret)).toBe(false);
});

it("#3633: a late return cannot undo a disconnect made while the browser was open", async () => {
  const s = await setup();
  await s.sign();
  const connectionId = s.current().id;
  const browser = {
    ...s.browser,
    async open(url: string) {
      await disconnectGoogle(s.engine, connectionId, s.record.shell().sequence, async () => true);
      await s.browser.open(url);
    },
  };
  const result = await signInGoogle(
    s.engine,
    { kind: "connection.reconnect", connectionId, groups: ["mail"] },
    local,
    new AbortController().signal,
    browser,
  );
  expect(result.kind).toBe("failed");
  expect(s.current().state).toBe("disconnected");
  expect(s.fake.exchanges).toBe(1);
  expect(await s.keychain.get(connectionId)).toBeUndefined();
});

it("#3633: losing the owner socket during a keychain write removes the unpublished credential", async () => {
  const s = await setup();
  const set = s.keychain.set;
  const deleted = Promise.withResolvers<string>();
  const remove = s.keychain.delete;
  vi.spyOn(s.keychain, "set").mockImplementationOnce(async (id, value) => {
    await set(id, value);
    await s.server.close();
  });
  vi.spyOn(s.keychain, "delete").mockImplementationOnce(async (id) => {
    await remove(id);
    deleted.resolve(id);
  });
  // The answer never came, so the host says neither connected nor failed.
  expect((await s.sign()).kind).toBe("unknown");
  expect(await s.keychain.get(await deleted.promise)).toBeUndefined();
  expect(s.current()).toBeUndefined();
});

it("#3633: a refresh that returns no usable scope disables access and explains every loss", async () => {
  const s = await setup();
  s.fake.expires = 1;
  await s.sign();
  expect(s.grant("read")).toBe("accepted");
  s.fake.granted = [];
  await expect(
    s.engine.call("connection.refresh", { connectionId: s.current().id }),
  ).rejects.toThrow("Reconnect");
  expect(s.current()).toMatchObject({
    state: "needs-reconnect",
    scopes: [],
    grants: [],
    scopeLoss: googleScopes.map((scope) => ({ scope, reason: "not-granted" })),
  });
});

it("#3633: cancelling while the handover question is open releases the listener without a reply", async () => {
  const s = await setup();
  const stop = new AbortController();
  const result = await signInGoogle(
    s.engine,
    connectAll,
    {
      remote: true,
      confirmHandover() {
        stop.abort();
        return new Promise<boolean>(() => {});
      },
    },
    stop.signal,
    s.browser,
  );
  expect(result.kind).toBe("cancelled");
  expect(s.fake.exchanges).toBe(0);
  expect(s.frames.map((frame) => frame.kind)).toEqual(["connection.connect", "connection.cancel"]);
});

it("#3633: the Mac store uses one entry per connection and clears its transfer buffers", async () => {
  const entries = new Map<string, Buffer>();
  const transfers: Buffer[] = [];
  let searched = true;
  const store = macKeychain(
    () => ({
      item(action, id, data) {
        if (action === 1 && data) {
          transfers.push(data);
          entries.set(id, Buffer.from(data));
        } else if (action === 2) entries.delete(id);
        else if (entries.has(id)) {
          const copy = Buffer.from(entries.get(id)!);
          transfers.push(copy);
          return copy;
        }
        return undefined;
      },
    }),
    async () => searched,
  );
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  const value = (await s.keychain.get(id))!;
  await store.set(id, value);
  expect(await store.get("another")).toBeUndefined();
  expect(await store.get(id)).toEqual(value);
  expect(transfers.length).toBe(2);
  expect(transfers.every((data) => data.every((byte) => byte === 0))).toBe(true);
  await store.delete(id);
  expect(entries.size).toBe(0);
  // Where the login keychain isn't searched, one that isn't found may be there all the same.
  searched = false;
  await expect(store.get(id)).rejects.toThrow();
});

const SYSTEM_KEYCHAIN = "/Library/Keychains/System.keychain";
it.each([
  [true, ["/Volumes/Homes/someone/Library/Keychains/login.keychain-db", SYSTEM_KEYCHAIN]],
  [true, ["/Volumes/Homes/someone/Library/Keychains/login.keychain"]],
  [false, [SYSTEM_KEYCHAIN]],
  // A copy kept elsewhere, an older one, and another person's.
  [false, ["/Volumes/Archive/login.keychain-db"]],
  [false, ["/Volumes/Homes/someone/Library/Keychains/login.keychain-old"]],
  [false, ["/Volumes/Homes/another/Library/Keychains/login.keychain-db"]],
  [false, []],
])("#5940: whether the person's login keychain is searched is %s for %j", (has, paths) => {
  const list = paths.map((path) => `    "${path}"\n`).join("");
  expect(hasLoginKeychain(list, "/Volumes/Homes/someone")).toBe(has);
});

/** The welcome `peer` gets for a hello with `credential`. */
async function welcomeOf(peer: Peer, credential: string) {
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
  const frame = await peer.next();
  expect(frame.t).toBe("welcome");
  return frame;
}

it("#3683: only the local owner is told the offered groups and Disconnect, even with no account", async () => {
  const remote = await googleServer();
  onTestFinished(remote.close);
  const record = testRecord();
  const offered = async (options?: Parameters<typeof googleAccounts>[1]) => {
    const accounts = googleAccounts(record, options);
    onTestFinished(accounts.close);
    const server = await serve(record, { callers: accounts.callers, google: accounts.offered });
    return (await welcomeOf(await connect(server.port), SECRET)).google;
  };
  expect(await offered(remote.google)).toEqual({ groups: ["mail", "calendar"], disconnect: true });
  expect(await offered({ ...remote.google, groups: ["calendar"] })).toEqual({
    groups: ["calendar"],
    disconnect: true,
  });
  // A build without sign-in offers nothing new, and can still disconnect a saved account.
  expect(await offered({ ...remote.google, clientId: "" })).toEqual({
    groups: [],
    disconnect: true,
  });
  expect(await offered()).toEqual({ groups: [], disconnect: false });
  expect(remote.fake.paths).toEqual([]);

  // A paired device, even one marked as the owner's, and the owner through another host.
  const s = await setup();
  const { code } = (await s.engine.call("device.code.create", {})) as { code: string };
  const phone = await connect(s.server.port);
  phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
  const paired = await phone.next();
  expect(paired).toMatchObject({ t: "welcome" });
  expect(paired).not.toHaveProperty("google");
  const deviceId = s.record.deviceRows().all()[0]!.id;
  await markOwn(s.me, phone, deviceId);
  await expect(
    s.calls(phone).call("connection.disconnect.ask", { connectionId: "x", reviewed: 0 }),
  ).rejects.toThrow("not allowed");
  const host = "engine.example.com";
  const accounts = googleAccounts(s.record, remote.google);
  onTestFinished(accounts.close);
  const away = await serve(s.record, {
    callers: accounts.callers,
    google: accounts.offered,
    allowedHosts: [host],
  });
  const forwarded = await connect(away.port, { host });
  const welcome = await welcomeOf(forwarded, SECRET);
  expect(welcome).toMatchObject({ connections: true });
  expect(welcome).not.toHaveProperty("google");
  await expect(
    s.calls(forwarded).call("connection.disconnect.ask", { connectionId: "x", reviewed: 0 }),
  ).rejects.toThrow();
});

it("#3683: an account with no confirmed identity can only lose access, and signing in again cannot claim it", async () => {
  const s = await setup();
  const address = "legacy@example.com";
  s.record.commit({
    id: "legacy",
    kind: "connection.record",
    at: 600,
    payload: {
      provider: "google",
      address,
      state: "connected",
      scopes: [...googleScopes],
      connectedAt: 600,
      connectedBy: new ConnectionPerson(),
    },
  });
  const legacy = s.current();
  expect(legacy).toMatchObject({ confirmed: false, grants: [] });
  expect(s.grant("read")).toBe("refused");
  expect(s.grant("calendar-read")).toBe("refused");
  const off = s.record.commit({
    id: "legacy-off",
    kind: "grant.set",
    at: 1000,
    payload: {
      botId: "bot-1",
      connectionId: legacy.id,
      reviewed: s.record.shell().sequence,
      capability: "read",
      mode: "off",
    },
  });
  expect(off.receipt.status).toBe("accepted");
  const opened = vi.spyOn(s.browser, "open");
  for (const request of [
    { kind: "connection.reconnect", connectionId: legacy.id, groups: ["mail"] },
    { kind: "connection.scope.add", connectionId: legacy.id, group: "calendar" },
  ] as const)
    expect((await s.sign(request)).kind).toBe("failed");
  expect(opened).not.toHaveBeenCalled();
  await expect(s.engine.call("connection.refresh", { connectionId: legacy.id })).rejects.toThrow(
    "This account can only be disconnected.",
  );
  // A verified sign-in for that address is another person's until proven, and takes nothing.
  s.fake.address = address;
  expect((await s.sign()).kind).toBe("account-mismatch");
  expect(s.record.shell().connections).toHaveLength(1);
  // It has no sign-in here to revoke, so nothing says Google confirmed.
  expect(
    await disconnectGoogle(s.engine, legacy.id, s.record.shell().sequence, async () => true),
  ).toEqual({ kind: "removed-here" });
  expect(s.fake.revocations).toBe(0);
  expect(s.current()).toMatchObject({ id: legacy.id, state: "disconnected", grants: [] });
});

it("#3683: Cancel, another account, no confirmation, another socket, a future sequence and a changed grant leave the account alone", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  expect(s.grant("read")).toBe("accepted");
  const token = await s.keychain.get(id);
  s.fake.address = "second@example.com";
  s.fake.subject = randomUUID();
  await s.sign();
  const second = s.record.shell().connections!.find((row) => row.id !== id)!.id;
  const row = (connectionId: string) =>
    s.record.shell().connections!.find((each) => each.id === connectionId)!;
  const ask = async (engine = s.engine, reviewed = s.record.shell().sequence) =>
    (
      (await engine.call("connection.disconnect.ask", {
        connectionId: id,
        reviewed,
        action: "disconnect",
      })) as { confirmation: string }
    ).confirmation;
  const answer = (confirmation: string, more: Frame = {}, engine = s.engine) =>
    engine.call("connection.disconnect", {
      connectionId: id,
      reviewed: s.record.shell().sequence,
      confirmation,
      confirmed: true,
      ...more,
    });

  expect(
    await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => false),
  ).toEqual({ kind: "cancelled" });
  await expect(ask(s.engine, s.record.shell().sequence + 1)).rejects.toThrow(
    "The account has changed.",
  );
  await expect(
    s.engine.call("connection.disconnect.ask", { connectionId: id, action: "disconnect" }),
  ).rejects.toThrow("The account has changed.");
  await expect(answer(await ask(), { confirmed: false })).rejects.toThrow();
  const once = await ask();
  await expect(answer(once, { connectionId: second })).rejects.toThrow();
  await expect(answer(once)).rejects.toThrow();
  // Changing the question's sequence makes this a different confirmation.
  await expect(answer(await ask(), { reviewed: s.record.shell().sequence + 1 })).rejects.toThrow(
    "The account could not be updated.",
  );
  const other = s.calls(await owner(s.server.port));
  await expect(answer(await ask(), {}, other)).rejects.toThrow();
  await expect(answer(await ask(other))).rejects.toThrow();
  // A grant changed after the owner reviewed the account needs a new question.
  const confirmation = await ask();
  const reviewed = s.record.shell().sequence;
  const changed = s.record.commit({
    id: "changed",
    kind: "grant.set",
    at: 1000,
    payload: { botId: "bot-1", connectionId: id, reviewed, capability: "read", mode: "off" },
  });
  expect(changed.receipt.status).toBe("accepted");
  await expect(answer(confirmation, { reviewed })).rejects.toThrow("The account has changed.");

  expect(s.fake.revocations).toBe(0);
  expect(await s.keychain.get(id)).toEqual(token);
  expect(row(id).state).toBe("connected");
  expect(row(second).state).toBe("connected");
  expect(await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true)).toEqual(
    { kind: "disconnected" },
  );
  expect(s.fake.revocations).toBe(1);
  expect(row(id)).toMatchObject({ state: "disconnected", grants: [] });
  expect(row(second).state).toBe("connected");
});

it("#3683: while Google answers a disconnect, no grant, sign-in or refresh takes the account back, and Off still goes", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  s.fake.beforeRevoke = async () => {
    entered.resolve();
    await finish.promise;
  };
  const leaving = disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true);
  await entered.promise;
  try {
    expect(s.grant("read")).toBe("refused");
    const off = s.record.commit({
      id: "stopping-off",
      kind: "grant.set",
      at: 1000,
      payload: {
        botId: "bot-1",
        connectionId: id,
        reviewed: s.record.shell().sequence,
        capability: "draft",
        mode: "off",
      },
    });
    expect(off.receipt.status).toBe("accepted");
    const other = s.calls(await owner(s.server.port));
    const request = { kind: "connection.reconnect", connectionId: id, groups: ["mail"] } as const;
    const stop = new AbortController().signal;
    expect((await signInGoogle(other, request, local, stop, s.browser)).kind).toBe("failed");
    await expect(
      other.call("connection.reconnect", { connectionId: id, port: 12534, groups: ["mail"] }),
    ).rejects.toThrow("This account is being disconnected. Try again once that ends.");
    await expect(other.call("connection.refresh", { connectionId: id })).rejects.toThrow();
  } finally {
    finish.resolve();
  }
  expect(await leaving).toEqual({ kind: "disconnected" });
  expect(s.current()).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
  expect(await s.keychain.get(id)).toBeUndefined();
  expect(s.fake.authorizations).toHaveLength(1);
});

it("#3683: a Disconnect question keeps the sequence it was asked with, so a later one can't revive it after a grant change", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  expect(s.grant("read")).toBe("accepted");
  const first = s.record.shell().sequence;
  const { confirmation } = (await s.engine.call("connection.disconnect.ask", {
    connectionId: id,
    reviewed: first,
    action: "disconnect",
  })) as { confirmation: string };
  const changed = s.record.commit({
    id: "after-question",
    kind: "grant.set",
    at: 1000,
    payload: { botId: "bot-1", connectionId: id, reviewed: first, capability: "read", mode: "off" },
  });
  expect(changed.receipt.status).toBe("accepted");
  const now = s.record.shell().sequence;
  expect(now).toBeGreaterThan(first);
  // The account as it is now, with the old question's confirmation: refused, and spent.
  await expect(
    s.engine.call("connection.disconnect", {
      connectionId: id,
      reviewed: now,
      confirmation,
      confirmed: true,
    }),
  ).rejects.toThrow();
  expect(s.fake.revocations).toBe(0);
  expect(s.current().state).toBe("connected");
  expect(await disconnectGoogle(s.engine, id, now, async () => true)).toEqual({
    kind: "disconnected",
  });
  expect(s.fake.revocations).toBe(1);
});

it("#3683: only the local owner can grant access and a marked phone cannot change it", async () => {
  const s = await setup();
  await s.sign();
  const connectionId = s.current().id;
  let n = 0;
  const command = async (peer: Peer, kind: string, payload: Frame) => {
    const id = `grant-${++n}`;
    peer.send({ t: "command", id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "result" && frame.id === id) return frame;
    }
  };
  const grant = (peer: Peer, capability: string, mode: string) =>
    command(peer, "grant.set", {
      connectionId,
      botId: "bot-1",
      capability,
      mode,
      reviewed: s.record.shell().sequence,
    });
  const remove = (peer: Peer) =>
    command(peer, "grant.remove", {
      connectionId,
      botId: "bot-1",
      reviewed: s.record.shell().sequence,
    });
  const host = "engine.example.com";
  const forwarded = await connect((await serve(s.record, { allowedHosts: [host] })).port, { host });
  expect(await welcomeOf(forwarded, SECRET)).toMatchObject({
    scopes: expect.arrayContaining(["owner"]),
  });
  const ownerSecret = SECRET + randomUUID();
  const everywhere = await connect((await serve(s.record, { host: "0.0.0.0", ownerSecret })).port);
  expect(await welcomeOf(everywhere, ownerSecret)).toMatchObject({
    scopes: expect.arrayContaining(["owner"]),
  });
  const { code } = (await s.engine.call("device.code.create", {})) as { code: string };
  const phone = await connect(s.server.port);
  phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
  expect(await phone.next()).toMatchObject({ t: "welcome" });
  const deviceId = s.record.deviceRows().all()[0]!.id;
  await markOwn(s.me, phone, deviceId);

  for (const peer of [forwarded, everywhere, phone]) {
    for (const [capability, mode] of [
      ["read", "allow"],
      ["draft", "ask"],
      ["send", "ask"],
    ] as const)
      expect(await grant(peer, capability, mode)).toMatchObject({
        ok: false,
        reason: "not allowed",
      });
  }
  expect(s.current().grants).toEqual([]);
  expect(await grant(s.me, "read", "allow")).toMatchObject({ ok: true });
  expect(await grant(s.me, "calendar-read", "allow")).toMatchObject({ ok: true });
  expect(await grant(forwarded, "read", "off")).toMatchObject({ ok: true });
  expect(await remove(everywhere)).toMatchObject({ ok: true });
  expect(s.current().grants).toEqual([]);
  expect(await remove(phone)).toMatchObject({ ok: false, reason: "not allowed" });
});

it("#4018: a Disconnect stopped before Google answers stays stopped after a restart, nothing reads the kept sign-in, and only a fresh confirmation tries again", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  expect(s.grant("read")).toBe("accepted");
  const token = await s.keychain.get(id);
  const entered = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  s.fake.beforeRevoke = async () => {
    entered.resolve();
    await held.promise;
  };
  const leaving = disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true).catch(
    () => {},
  );
  await entered.promise;
  const reviewed = s.record.shell().sequence;
  const other = s.calls(await owner(s.server.port));
  const { confirmation } = (await other.call("connection.disconnect.ask", {
    connectionId: id,
    reviewed,
    action: "disconnect",
  })) as { confirmation: string };
  expect(confirmation).toBeTruthy();
  const read = vi.spyOn(s.keychain, "get");
  const revocations = s.fake.revocations;
  // The engine stops while Google still holds the revocation.
  const again = await s.restart().finally(() => held.resolve());
  await leaving;
  const row = () => again.record.shell().connections![0]!;
  expect(row()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  const signal = new AbortController().signal;
  await expect(again.accounts.use!.access(id, signal)).rejects.toThrow();
  await again.accounts.use!.recheck(id, signal, token!.access);
  await expect(again.engine.call("connection.refresh", { connectionId: id })).rejects.toThrow(
    "The account has changed.",
  );
  await expect(
    again.engine.call("connection.scope.add", { connectionId: id, group: "calendar", port: 12534 }),
  ).rejects.toThrow();
  const allow = again.record.commit({
    id: "after-restart",
    kind: "grant.set",
    at: 1000,
    payload: {
      botId: "bot-1",
      connectionId: id,
      reviewed: again.record.shell().sequence,
      capability: "read",
      mode: "allow",
    },
  });
  expect(allow.receipt.status).toBe("refused");
  expect(read).not.toHaveBeenCalled();
  expect(s.fake.revocations).toBe(revocations);
  expect(s.fake.refreshes).toBe(0);
  // Even a genuine confirmation from the previous engine cannot authorize a retry.
  await expect(
    again.engine.call("connection.disconnect", {
      connectionId: id,
      reviewed,
      confirmation,
      confirmed: true,
    }),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(s.fake.revocations).toBe(revocations);
  expect(await s.keychain.get(id)).toEqual(token);
  expect(
    await disconnectGoogle(again.engine, id, again.record.shell().sequence, async () => true),
  ).toEqual({ kind: "disconnected" });
  expect(s.fake.revocations).toBe(revocations + 1);
  expect(await s.keychain.get(id)).toBeUndefined();
  expect(row()).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
  expect(row()).not.toHaveProperty("revokePending");
});

it("#4283: an engine stopped while a confirmed Disconnect waits its turn to ask Google leaves no access after a restart, and the owner can try again", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  expect(s.grant("read")).toBe("accepted");
  // Google holds the answer to another account's sign-in.
  const exchanging = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  onTestFinished(() => answered.resolve());
  s.fake.beforeExchange = async () => {
    exchanging.resolve();
    await answered.promise;
  };
  s.fake.address = "second@example.com";
  s.fake.subject = randomUUID();
  const signing = s.sign();
  await exchanging.promise;
  const other = s.calls(await owner(s.server.port));
  const leaving = disconnectGoogle(other, id, s.record.shell().sequence, async () => true).catch(
    () => {},
  );
  await vi.waitFor(() => expect(s.current().revokePending).toBe(true));
  expect(s.fake.revocations).toBe(0);

  const again = await s.restart();
  await Promise.all([signing, leaving]);
  expect(s.fake.revocations).toBe(0);
  expect(again.record.shell().connections).toEqual([
    expect.objectContaining({ id, state: "needs-reconnect", revokePending: true, grants: [] }),
  ]);
  expect(await s.keychain.get(id)).toBeDefined();
  await expect(again.accounts.use!.access(id, new AbortController().signal)).rejects.toThrow();
  await expect(again.engine.call("connection.refresh", { connectionId: id })).rejects.toThrow();

  const reviewed = again.record.shell().sequence;
  expect(await disconnectGoogle(again.engine, id, reviewed, async () => true)).toEqual({
    kind: "disconnected",
  });
  expect(s.fake.revocations).toBe(1);
  expect(await s.keychain.get(id)).toBeUndefined();
});

/** Once the next sign-in is in the keychain, the engine hears so only on `release`. */
function heldWrite(keychain: Awaited<ReturnType<typeof setup>>["keychain"]) {
  const written = Promise.withResolvers<string>();
  const released = Promise.withResolvers<void>();
  onTestFinished(() => released.resolve());
  const set = keychain.set;
  vi.spyOn(keychain, "set").mockImplementationOnce(async (id, value) => {
    await set(id, value);
    written.resolve(id);
    await released.promise;
  });
  return { written: written.promise, release: () => released.resolve() };
}

it("#4283: an engine killed between keeping a new account's sign-in and recording it leaves no sign-in behind after a restart", async () => {
  const s = await setup();
  const write = heldWrite(s.keychain);
  void s.sign();
  const id = await write.written;
  expect(await s.keychain.get(id)).toBeDefined();
  expect(s.record.shell().connections).toEqual([]);

  // The keychain is locked at the first start: nothing shows or uses the sign-in, and it is
  // deleted before the next sign-in.
  const remove = vi.spyOn(s.keychain, "delete").mockRejectedValueOnce(new Error("locked"));
  const again = await s.restart(true);
  await vi.waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
  expect(again.record.shell().connections).toEqual([]);
  await expect(again.accounts.use!.access(id, new AbortController().signal)).rejects.toThrow();
  expect(again.record.signInsUnfinished()).toEqual([id]);
  const stop = new AbortController().signal;
  const signed = await signInGoogle(again.engine, connectAll, local, stop, s.browser);
  expect(signed.kind).toBe("connected");
  expect(await s.keychain.get(id)).toBeUndefined();
  expect(again.record.signInsUnfinished()).toEqual([]);
  const [row] = again.record.shell().connections!;
  expect(row!.id).not.toBe(id);
  expect(await s.keychain.get(row!.id)).toBeDefined();
});

for (const end of ["the engine is killed", "Clawtrate closes"] as const)
  it(`#4283: when ${end} as a disconnected account signs in again, no bot can use it and the owner can remove the new sign-in`, async () => {
    const s = await setup();
    await s.sign();
    const id = s.current().id;
    expect(s.grant("read")).toBe("accepted");
    await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true);
    expect(s.fake.revocations).toBe(1);
    const write = heldWrite(s.keychain);
    void s.sign({ kind: "connection.reconnect", connectionId: id, groups: ["mail"] });
    await write.written;

    // Closing it ends the sign-in, which is tidied up before the engine stops in its own time.
    if (end === "Clawtrate closes") {
      await s.server.close();
      write.release();
    }
    const now = await s.restart(end === "the engine is killed");
    const row = () => now.record.shell().connections![0]!;
    expect(row()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
    expect(await s.keychain.get(id)).toBeDefined();
    await expect(now.accounts.use!.access(id, new AbortController().signal)).rejects.toThrow();
    expect(s.fake.revocations).toBe(1);

    const reviewed = now.record.shell().sequence;
    expect(await disconnectGoogle(now.engine, id, reviewed, async () => true)).toEqual({
      kind: "disconnected",
    });
    expect(s.fake.revocations).toBe(2);
    expect(row()).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
    expect(await s.keychain.get(id)).toBeUndefined();
  });

it("#4283: when the keychain is locked as a disconnected account signs in again, the account says its removal is pending and never that Google confirmed it", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  const remove = () => disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true);
  await remove();
  const locked = (["get", "set", "delete"] as const).map((use) =>
    vi.spyOn(s.keychain, use).mockRejectedValue(new Error("locked")),
  );
  const again = { kind: "connection.reconnect", connectionId: id, groups: ["mail"] } as const;
  expect((await s.sign(again)).kind).toBe("failed");
  for (const use of locked) use.mockRestore();
  expect(s.current()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  expect(await s.keychain.get(id)).toBeUndefined();
  expect(await remove()).toEqual({ kind: "removed-here" });
  expect(s.fake.revocations).toBe(1);
});

it("#4283: an engine killed after recording a new account keeps its sign-in at the next start", async () => {
  const s = await setup();
  vi.spyOn(s.record, "signInEnded").mockImplementation(() => {});
  await s.sign();
  const id = s.current().id;
  expect(s.record.signInsUnfinished()).toEqual([id]);
  const again = await s.restart(true);
  await vi.waitFor(() => expect(again.record.signInsUnfinished()).toEqual([]));
  const kept = await s.keychain.get(id);
  expect(kept).toBeDefined();
  expect(await again.accounts.use!.access(id, new AbortController().signal)).toBe(kept!.access);
});

it("#4283: while a Disconnect waits behind another account's sign-in no account's token is renewed, and once Google is asked to revoke another account's is", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  // Another account, whose token has run out.
  s.fake.address = "second@example.com";
  s.fake.subject = randomUUID();
  s.fake.expires = 1;
  await s.sign();
  s.fake.expires = 3600;
  const second = s.record.shell().connections!.find((row) => row.id !== id)!.id;
  const renewed = () => s.accounts.use!.access(second, new AbortController().signal);

  const held = {
    beforeExchange: Promise.withResolvers<void>(),
    beforeRevoke: Promise.withResolvers<void>(),
  };
  const reached = {
    beforeExchange: Promise.withResolvers<void>(),
    beforeRevoke: Promise.withResolvers<void>(),
  };
  for (const at of ["beforeExchange", "beforeRevoke"] as const) {
    onTestFinished(() => held[at].resolve());
    s.fake[at] = async () => {
      reached[at].resolve();
      await held[at].promise;
    };
  }
  s.fake.address = "third@example.com";
  s.fake.subject = randomUUID();
  const signing = s.sign();
  await reached.beforeExchange.promise;
  const other = s.calls(await owner(s.server.port));
  const leaving = disconnectGoogle(other, id, s.record.shell().sequence, async () => true);
  await vi.waitFor(() =>
    expect(s.record.shell().connections!.find((row) => row.id === id)?.revokePending).toBe(true),
  );
  await expect(renewed()).rejects.toThrow();
  expect(s.fake.refreshes).toBe(0);

  held.beforeExchange.resolve();
  expect((await signing).kind).toBe("connected");
  await reached.beforeRevoke.promise;
  expect(await renewed()).toEqual(expect.any(String));
  expect(s.fake.refreshes).toBe(1);
  held.beforeRevoke.resolve();
  expect((await leaving).kind).toBe("disconnected");
});

it("#4283: a sign-in to the account Google answers after its Disconnect brings no access back, and the newest sign-in is the one kept to revoke", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  expect(s.grant("read")).toBe("accepted");
  const first = await s.keychain.get(id);
  const exchanging = Promise.withResolvers<void>();
  const answered = Promise.withResolvers<void>();
  onTestFinished(() => answered.resolve());
  s.fake.beforeExchange = async () => {
    exchanging.resolve();
    await answered.promise;
  };
  const signing = s.sign({ kind: "connection.reconnect", connectionId: id, groups: ["mail"] });
  await exchanging.promise;
  s.fake.revokeStatus = 503;
  const other = s.calls(await owner(s.server.port));
  const remove = () => disconnectGoogle(other, id, s.record.shell().sequence, async () => true);
  const leaving = remove();
  await vi.waitFor(() => expect(s.current().revokePending).toBe(true));
  expect(s.fake.revocations).toBe(0);
  answered.resolve();

  expect((await signing).kind).toBe("failed");
  expect((await leaving).kind).toBe("google-unconfirmed");
  expect(s.current()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  const kept = await s.keychain.get(id);
  expect(kept).toBeDefined();
  expect(kept!.refresh).not.toBe(first!.refresh);
  await expect(s.accounts.use!.access(id, new AbortController().signal)).rejects.toThrow();

  s.fake.revokeStatus = 200;
  expect((await remove()).kind).toBe("disconnected");
  expect(s.fake.revocations).toBe(2);
  expect(s.current()).toMatchObject({ state: "disconnected", grants: [] });
  expect(await s.keychain.get(id)).toBeUndefined();
});

it("#4018: a sign-in Google revoked but this computer couldn't delete stays pending across a restart until the owner removes it here, which never asks Google, and another account is untouched", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  s.fake.address = "second@example.com";
  s.fake.subject = randomUUID();
  await s.sign();
  const second = s.record.shell().connections!.find((row) => row.id !== id)!.id;
  const kept = await s.keychain.get(second);
  vi.spyOn(s.keychain, "delete").mockRejectedValueOnce(new Error("locked"));
  expect(await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true)).toEqual(
    { kind: "credential-kept" },
  );
  const again = await s.restart();
  const row = (connectionId: string) =>
    again.record.shell().connections!.find((each) => each.id === connectionId)!;
  expect(row(id)).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  const revocations = s.fake.revocations;
  vi.spyOn(s.keychain, "delete").mockRejectedValueOnce(new Error("locked"));
  expect(
    await forgetGoogle(again.engine, id, again.record.shell().sequence, async () => true),
  ).toEqual({ kind: "credential-kept" });
  expect(row(id)).toMatchObject({ state: "needs-reconnect", revokePending: true });
  expect(await s.keychain.get(id)).toBeDefined();
  expect(
    await forgetGoogle(again.engine, id, again.record.shell().sequence, async () => false),
  ).toEqual({ kind: "cancelled" });
  expect(
    await forgetGoogle(again.engine, id, again.record.shell().sequence, async () => true),
  ).toEqual({ kind: "removed-here" });
  expect(s.fake.revocations).toBe(revocations);
  expect(await s.keychain.get(id)).toBeUndefined();
  expect(row(id)).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
  expect(row(id)).not.toHaveProperty("revokePending");
  expect(row(second)).toMatchObject({ state: "connected" });
  expect(row(second)).not.toHaveProperty("revokePending");
  expect(await s.keychain.get(second)).toEqual(kept);
});

it("#4018: a confirmation works only for the action it was asked for, so Disconnect's can't remove here and removal's can't ask Google", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  const reviewed = () => s.record.shell().sequence;
  const ask = async (action?: string) =>
    (
      (await s.engine.call("connection.disconnect.ask", {
        connectionId: id,
        reviewed: reviewed(),
        ...(action && { action }),
      })) as { confirmation: string }
    ).confirmation;
  const answer = (kind: string, confirmation: string) =>
    s.engine.call(kind, { connectionId: id, reviewed: reviewed(), confirmation, confirmed: true });
  await expect(ask()).rejects.toThrow("The account could not be updated.");
  s.fake.revokeStatus = 503;
  expect(await disconnectGoogle(s.engine, id, reviewed(), async () => true)).toEqual({
    kind: "google-unconfirmed",
  });
  const token = await s.keychain.get(id);
  await expect(answer("connection.disconnect", await ask("forget"))).rejects.toThrow();
  await expect(answer("connection.forget", await ask("disconnect"))).rejects.toThrow();
  expect(s.fake.revocations).toBe(1);
  expect(await s.keychain.get(id)).toEqual(token);
  expect(s.current()).toMatchObject({ state: "needs-reconnect", revokePending: true });
  s.fake.revokeStatus = 200;
  expect(await answer("connection.disconnect", await ask("disconnect"))).toEqual({
    outcome: "disconnected",
  });
  expect(s.fake.revocations).toBe(2);
});

it("#4018: signing in again while a revocation is pending replaces the sign-in and ends it, with grants still off, and an older confirmation can't revoke the new one", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  expect(s.grant("read")).toBe("accepted");
  s.fake.revokeStatus = 503;
  expect(await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true)).toEqual(
    { kind: "google-unconfirmed" },
  );
  const old = await s.keychain.get(id);
  const before = s.record.shell().sequence;
  const { confirmation } = (await s.engine.call("connection.disconnect.ask", {
    connectionId: id,
    reviewed: before,
    action: "disconnect",
  })) as { confirmation: string };
  s.fake.revokeStatus = 200;
  const result = await s.sign({ kind: "connection.reconnect", connectionId: id, groups: ["mail"] });
  expect(result).toEqual({ kind: "connected", connectionId: id });
  expect(s.current()).toMatchObject({ id, state: "connected", confirmed: true, grants: [] });
  expect(s.current()).not.toHaveProperty("revokePending");
  const fresh = await s.keychain.get(id);
  expect(fresh?.refresh).not.toBe(old?.refresh);
  await expect(
    s.engine.call("connection.disconnect", {
      connectionId: id,
      reviewed: before,
      confirmation,
      confirmed: true,
    }),
  ).rejects.toThrow();
  expect(s.fake.revocations).toBe(1);
  expect(await s.keychain.get(id)).toEqual(fresh);
  expect(s.current().grants).toEqual([]);
});

it("#4018: a renewal Google answers after an unconfirmed Disconnect never reads or replaces the kept sign-in", async () => {
  const s = await setup();
  s.fake.expires = 1;
  await s.sign();
  const id = s.current().id;
  const token = await s.keychain.get(id);
  const entered = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  s.fake.beforeRefresh = async () => {
    entered.resolve();
    await held.promise;
  };
  const using = s.accounts.use!.access(id, new AbortController().signal);
  const refused = expect(using).rejects.toThrow();
  await entered.promise;
  s.fake.revokeStatus = 503;
  expect(await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true)).toEqual(
    { kind: "google-unconfirmed" },
  );
  const read = vi.spyOn(s.keychain, "get");
  const write = vi.spyOn(s.keychain, "set");
  held.resolve();
  await refused;
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(await s.keychain.get(id)).toEqual(token);
  expect(s.current()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
});

for (const next of ["try again", "sign in again"] as const)
  it(`#4018: an engine stopped after a new sign-in reached the keychain but not the record stays pending with no access, and the owner can ${next}`, async () => {
    const s = await setup();
    await s.sign();
    const id = s.current().id;
    expect(s.grant("read")).toBe("accepted");
    s.fake.revokeStatus = 503;
    expect(
      await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true),
    ).toEqual({ kind: "google-unconfirmed" });
    s.fake.revokeStatus = 200;
    const old = await s.keychain.get(id);
    const again = { kind: "connection.reconnect", connectionId: id, groups: ["mail"] } as const;
    s.fake.address = "renamed@example.com";
    // The new sign-in is kept, and nothing after it happens: what a stop at that moment leaves.
    const set = s.keychain.set;
    vi.spyOn(s.keychain, "set").mockImplementationOnce(async (connectionId, value) => {
      await set(connectionId, value);
      throw new Error("stopped");
    });
    expect((await s.sign(again)).kind).toBe("failed");
    const replaced = await s.keychain.get(id);
    expect(replaced?.refresh).not.toBe(old?.refresh);
    const started = await s.restart();
    const row = () => started.record.shell().connections![0]!;
    expect(row()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
    const read = vi.spyOn(s.keychain, "get");
    await expect(started.accounts.use!.access(id, new AbortController().signal)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect(s.fake.revocations).toBe(1);
    if (next === "try again") {
      const reviewed = started.record.shell().sequence;
      expect(await disconnectGoogle(started.engine, id, reviewed, async () => true)).toEqual({
        kind: "disconnected",
      });
      expect(s.fake.revocations).toBe(2);
      expect(await s.keychain.get(id)).toBeUndefined();
      expect(row()).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
    } else {
      const { signal } = new AbortController();
      expect(await signInGoogle(started.engine, again, local, signal, s.browser)).toEqual({
        kind: "connected",
        connectionId: id,
      });
      expect(s.fake.revocations).toBe(1);
      expect((await s.keychain.get(id))?.refresh).not.toBe(replaced?.refresh);
      expect(row()).toMatchObject({ state: "connected", grants: [] });
    }
    expect(row()).not.toHaveProperty("revokePending");
  });

it("#4018: an engine stopped after the sign-in was deleted but before the record says so ends without claiming Google confirmed", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  s.fake.revokeStatus = 503;
  expect(await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true)).toEqual(
    { kind: "google-unconfirmed" },
  );
  s.fake.revokeStatus = 200;
  const remove = s.keychain.delete;
  vi.spyOn(s.keychain, "delete").mockImplementationOnce(async (connectionId) => {
    await remove(connectionId);
    throw new Error("stopped");
  });
  await forgetGoogle(s.engine, id, s.record.shell().sequence, async () => true);
  expect(await s.keychain.get(id)).toBeUndefined();
  const started = await s.restart();
  const row = () => started.record.shell().connections![0]!;
  expect(row()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  expect(
    await disconnectGoogle(started.engine, id, started.record.shell().sequence, async () => true),
  ).toEqual({ kind: "removed-here" });
  expect(s.fake.revocations).toBe(1);
  expect(row()).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
  expect(row()).not.toHaveProperty("revokePending");
});

it("#4018: another person's sign-in while a revocation is pending changes nothing, and the kept sign-in can still be revoked", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  s.fake.revokeStatus = 503;
  expect(await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true)).toEqual(
    { kind: "google-unconfirmed" },
  );
  const kept = await s.keychain.get(id);
  s.fake.subject = randomUUID();
  const again = { kind: "connection.reconnect", connectionId: id, groups: ["mail"] } as const;
  expect((await s.sign(again)).kind).toBe("account-mismatch");
  expect(await s.keychain.get(id)).toEqual(kept);
  expect(s.current()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  s.fake.revokeStatus = 200;
  expect(await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true)).toEqual(
    { kind: "disconnected" },
  );
  expect(await s.keychain.get(id)).toBeUndefined();
});

it("#4018: the record takes a pending revocation, and the emails an account closes, only as the account stops", async () => {
  const s = await setup();
  await s.sign();
  const { id, address, scopes, connectedAt } = s.current();
  const reported = () => s.record.view((state) => state.connectionReport(id));
  const before = reported();
  const report = (state: string, more: Frame) =>
    s.record.commit({
      id: randomUUID(),
      kind: "connection.record",
      at: 1000,
      payload: {
        provider: "google",
        id,
        address,
        scopes,
        connectedAt,
        state,
        ifChange: before,
        ...more,
      },
    }).receipt.status;
  expect(report("connected", { revokePending: true })).toBe("refused");
  expect(report("disconnected", { revokePending: true })).toBe("refused");
  expect(report("needs-reconnect", { revokePending: false })).toBe("refused");
  expect(report("connected", { closes: [] })).toBe("refused");
  expect(report("disconnected", { closes: [] })).toBe("refused");
  expect(report("needs-reconnect", { revokePending: true, closes: [{ turnId: "t" }] })).toBe(
    "refused",
  );
  expect(reported()).toBe(before);
  expect(s.current()).toMatchObject({ state: "connected" });
  // Even a large snapshot of cards that already closed must not prevent taking access away.
  const closes = Array.from({ length: 1_001 }, (_, i) => ({
    turnId: `turn-${i}`,
    requestId: `mail-${i}`,
  }));
  expect(report("needs-reconnect", { revokePending: true, closes })).toBe("accepted");
  expect(s.current()).toMatchObject({ state: "needs-reconnect", revokePending: true });
});

type Refused = Error & { kind?: string; connectionId?: string };
/** The engine's refusals of a host's calls, kept as the host got them. */
function watched(engine: { call(kind: string, payload: Frame): Promise<unknown> }) {
  const refusals: { kind: string; message: string; refusal?: string; connectionId?: string }[] = [];
  return {
    refusals,
    call: (kind: string, payload: Frame) =>
      engine.call(kind, payload).catch((error: Refused) => {
        refusals.push({
          kind,
          message: error.message,
          ...(error.kind !== undefined && { refusal: error.kind }),
          ...(error.connectionId !== undefined && { connectionId: error.connectionId }),
        });
        throw error;
      }),
  };
}

it("#4249: a browser that cannot open gives its own result and leaves no sign-in waiting", async () => {
  const s = await setup();
  const result = await signInGoogle(s.engine, connectAll, local, new AbortController().signal, {
    ...s.browser,
    async open() {
      throw new Error("private browser detail");
    },
  });
  expect(result).toEqual({ kind: "browser-unavailable" });
  expect(s.fake.exchanges).toBe(0);
  expect(s.record.shell().connections).toEqual([]);
  expect((await s.sign()).kind).toBe("connected");
  expect(s.fake.exchanges).toBe(1);
});

it("#4249: a browser that reports a failure after its return came still signs in", async () => {
  const s = await setup();
  const result = await signInGoogle(s.engine, connectAll, local, new AbortController().signal, {
    ...s.browser,
    async open(url: string) {
      await s.browser.open(url);
      throw new Error("private browser detail");
    },
  });
  expect(result).toEqual({ kind: "connected", connectionId: s.current().id });
});

it("#4249: the first of Cancel and the sign-in deadline decides the result even if both arrive together", async () => {
  const s = await setup();
  for (const action of ["expire", "cancel"] as const) {
    const deadline = manualDeadline();
    const person = new AbortController();
    try {
      const result = await signInGoogle(s.engine, connectAll, local, person.signal, {
        ...s.browser,
        async open() {
          if (action === "expire") deadline.expire();
          person.abort();
          if (action === "cancel") deadline.expire();
        },
      });
      expect(result).toEqual({ kind: action === "expire" ? "timed-out" : "cancelled" });
    } finally {
      deadline.restore();
    }
    expect(s.fake.exchanges).toBe(0);
    expect(s.record.shell().connections).toEqual([]);
  }
  expect((await s.sign()).kind).toBe("connected");
  expect(s.fake.exchanges).toBe(1);
});

it("#4249: Connect with an account already connected names its row and leaves its grants and credential alone", async () => {
  const s = await setup();
  expect((await s.sign()).kind).toBe("connected");
  expect(s.grant("read")).toBe("accepted");
  const previous = s.current();
  const credential = await s.keychain.get(previous.id);
  const writes = vi.spyOn(s.keychain, "set");
  const host = watched(s.engine);
  const result = await signInGoogle(
    host,
    connectAll,
    local,
    new AbortController().signal,
    s.browser,
  );
  expect(result).toEqual({ kind: "already-connected", connectionId: previous.id });
  // The same sentence an older host already read, and the row by its id alone.
  expect(host.refusals[0]).toEqual({
    kind: "connection.finish",
    message: "The account has changed.",
    refusal: "already-connected",
    connectionId: previous.id,
  });
  expect(writes).not.toHaveBeenCalled();
  expect(await s.keychain.get(previous.id)).toEqual(credential);
  expect(s.record.shell().connections).toEqual([previous]);
  expect(s.fake.revocations).toBe(0);
  expect(s.fake.exchanges).toBe(2);

  // Google's own id decides, never the address: the same account under a new one is still this row.
  s.fake.address = "renamed@example.com";
  expect(await s.sign()).toEqual({ kind: "already-connected", connectionId: previous.id });
  expect(writes).not.toHaveBeenCalled();
  expect(s.record.shell().connections).toEqual([previous]);
  s.fake.address = previous.address;

  // An answer that names no row can't point to one.
  const unnamed = {
    call: (kind: string, payload: Frame) =>
      host.call(kind, payload).catch((error: Refused) => {
        throw Object.assign(new Error(error.message), { kind: error.kind });
      }),
  };
  expect(
    await signInGoogle(unnamed, connectAll, local, new AbortController().signal, s.browser),
  ).toEqual({ kind: "failed" });

  // Another Google identity: no account, address or identity comes back, and nothing changes.
  const subject = s.fake.subject;
  s.fake.subject = randomUUID();
  const reconnect = {
    kind: "connection.reconnect",
    connectionId: previous.id,
    groups: ["mail", "calendar"],
  } as const;
  for (const request of [connectAll, reconnect])
    expect(await s.sign(request)).toEqual({ kind: "account-mismatch" });
  expect(writes).not.toHaveBeenCalled();
  expect(s.record.shell().connections).toEqual([previous]);
  for (const secret of [...s.fake.secrets, subject, s.fake.subject])
    expect(s.me.texts.join("").includes(secret)).toBe(false);

  // Nothing is left waiting: the intended account signs in again on the same row.
  s.fake.subject = subject;
  expect(await s.sign(reconnect)).toEqual({ kind: "connected", connectionId: previous.id });
  expect(s.record.shell().connections).toHaveLength(1);
});

it("#4249: consent with no usable permission has its own result, and partial consent connects with only what came back", async () => {
  const s = await setup();
  const host = watched(s.engine);
  const sign = (request: Parameters<typeof signInGoogle>[1] = connectAll) =>
    signInGoogle(host, request, local, new AbortController().signal, s.browser);
  s.fake.granted = [];
  expect(await sign()).toEqual({ kind: "nothing-granted" });
  // The same sentence an older host already read.
  expect(host.refusals[0]).toEqual({
    kind: "connection.finish",
    message: "The account could not be updated.",
    refusal: "nothing-granted",
  });
  expect(s.record.shell().connections).toEqual([]);

  s.fake.granted = ["gmail.readonly"];
  const partial = await sign();
  expect(partial).toEqual({ kind: "connected", connectionId: s.current().id });
  expect(s.current()).toMatchObject({
    state: "connected",
    scopes: ["gmail.readonly"],
    scopeLoss: [
      { scope: "gmail.compose", reason: "not-granted" },
      { scope: "calendar.events.readonly", reason: "not-granted" },
    ],
    grants: [],
  });

  // Any change to it that comes back with nothing keeps the account and its credential as they were.
  expect(s.grant("read")).toBe("accepted");
  const { id: connectionId } = s.current();
  const keeps = async (request: Parameters<typeof signInGoogle>[1]) => {
    const before = s.current();
    const credential = await s.keychain.get(connectionId);
    s.fake.granted = [];
    expect(await sign(request)).toEqual({ kind: "nothing-granted" });
    expect(s.current()).toEqual(before);
    expect(await s.keychain.get(connectionId)).toEqual(credential);
  };
  const again = {
    kind: "connection.reconnect",
    connectionId,
    groups: ["mail", "calendar"],
  } as const;
  await keeps({ kind: "connection.scope.add", connectionId, group: "calendar" });
  await keeps(again);
  s.fake.granted = undefined;
  expect((await sign(again)).kind).toBe("connected");
  await keeps({ kind: "connection.scope.remove", connectionId, group: "calendar" });
});

it("#4249: an answer lost after the finishing call went is unknown, never connected or failed", async () => {
  const s = await setup();
  const losing = (forward: boolean) => ({
    async call(kind: string, payload: Frame) {
      if (kind !== "connection.finish") return s.engine.call(kind, payload);
      if (forward) await s.engine.call(kind, payload);
      throw new OutcomeUnknownError();
    },
  });
  const sign = (forward: boolean) =>
    signInGoogle(losing(forward), connectAll, local, new AbortController().signal, s.browser);

  // Lost before the engine took it: nothing was kept, and nothing is left waiting.
  expect(await sign(false)).toEqual({ kind: "unknown" });
  expect(s.record.shell().connections).toEqual([]);

  // Lost after the engine kept it: reading the account again tells.
  expect(await sign(true)).toEqual({ kind: "unknown" });
  const kept = s.current();
  expect(kept).toMatchObject({ state: "connected", grants: [] });
  expect(await s.sign()).toEqual({ kind: "already-connected", connectionId: kept.id });
  expect(s.record.shell().connections).toEqual([kept]);
});

/** `AbortSignal.timeout` for the host's five minutes, as a deadline the test ends by hand. */
function manualDeadline() {
  const deadline = new AbortController();
  const original = AbortSignal.timeout.bind(AbortSignal);
  const time = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => (ms === 300_000 ? deadline.signal : original(ms)));
  return {
    expire: () => deadline.abort(new DOMException("Timed out", "TimeoutError")),
    restore: () => time.mockRestore(),
  };
}

for (const [ending, kind] of [
  ["the time limit", "timed-out"],
  ["Cancel", "cancelled"],
] as const) {
  it(`#4249: a start left unanswered past ${ending} ends the sign-in, and its late attempt is ended without touching a later one`, async () => {
    const s = await setup();
    const deadline = manualDeadline();
    const person = new AbortController();
    const release = Promise.withResolvers<void>();
    const taken = Promise.withResolvers<{ id: string }>();
    const disposed = Promise.withResolvers<unknown>();
    const engine = {
      call(kind: string, payload: Frame) {
        const answer = s.engine.call(kind, payload);
        if (kind === "connection.cancel") disposed.resolve(answer);
        if (kind !== "connection.connect") return answer;
        // The engine takes the start at once; its answer reaches the host only when released.
        void answer.then((start) => taken.resolve(start as { id: string }));
        return release.promise.then(() => answer);
      },
    };
    const open = vi.fn(async () => {});
    const signing = signInGoogle(engine, connectAll, local, person.signal, {
      ...s.browser,
      open,
    });
    const { id } = await taken.promise;
    if (kind === "cancelled") person.abort();
    else deadline.expire();
    try {
      expect(await signing).toEqual({ kind });
    } finally {
      deadline.restore();
    }
    expect(open).not.toHaveBeenCalled();

    // The late answer's attempt is cancelled by its own id as soon as it comes.
    release.resolve();
    expect(await disposed.promise).toEqual({});
    expect(s.fake.exchanges).toBe(0);
    expect(s.record.shell().connections).toEqual([]);

    // The same cancel coming again, late, cannot end the attempt that follows.
    const result = await signInGoogle(s.engine, connectAll, local, new AbortController().signal, {
      ...s.browser,
      async open(url: string) {
        await expect(s.engine.call("connection.cancel", { id })).rejects.toThrow();
        await s.browser.open(url);
      },
    });
    expect(result).toEqual({ kind: "connected", connectionId: s.current().id });
  });
}

it("#4249: a finishing answer withheld past Cancel or the time limit is unknown, whether or not the account was kept", async () => {
  const s = await setup();
  for (const [ending, kept] of [
    ["cancel", false],
    ["expire", true],
  ] as const) {
    const deadline = manualDeadline();
    const person = new AbortController();
    const engine = {
      async call(kind: string, payload: Frame) {
        if (kind !== "connection.finish") return s.engine.call(kind, payload);
        // The engine takes the finish only when `kept`. Either way its answer never comes back.
        if (kept) await s.engine.call(kind, payload);
        if (ending === "expire") deadline.expire();
        else person.abort();
        return new Promise(() => {});
      },
    };
    try {
      expect(await signInGoogle(engine, connectAll, local, person.signal, s.browser)).toEqual({
        kind: "unknown",
      });
    } finally {
      deadline.restore();
    }
    expect(s.record.shell().connections).toHaveLength(kept ? 1 : 0);
  }
  // Reading the account again tells what happened: it was kept, as it stands.
  const kept = s.current();
  expect(kept).toMatchObject({ state: "connected", grants: [] });
  expect(await s.sign()).toEqual({ kind: "already-connected", connectionId: kept.id });
  expect(s.fake.exchanges).toBe(2);
});

it("#4249: Connect with a disconnected account names its row, which no bot can use until signed in again", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  expect(s.grant("read")).toBe("accepted");
  await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true);
  expect(s.current()).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
  expect(await s.sign()).toEqual({ kind: "already-connected", connectionId: id });
  expect(s.current()).toMatchObject({ state: "needs-reconnect", scopes: [], grants: [] });
  await expect(s.accounts.use!.access(id, new AbortController().signal)).rejects.toThrow();
  // Signing in again on that row is what connects it, with every bot still off.
  const again = { kind: "connection.reconnect", connectionId: id, groups: ["mail"] } as const;
  expect(await s.sign(again)).toEqual({ kind: "connected", connectionId: id });
  expect(s.current()).toMatchObject({ state: "connected", grants: [] });
  expect(s.current()).not.toHaveProperty("revokePending");
  expect(s.record.shell().connections).toHaveLength(1);
});

it("#4283: after Connect with a disconnected account the owner can end what Google kept, at Google or only on this computer, and Google is asked only when chosen", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  const remove = (how: typeof disconnectGoogle | typeof forgetGoogle) =>
    how(s.engine, id, s.record.shell().sequence, async () => true);
  await remove(disconnectGoogle);
  expect(s.fake.revocations).toBe(1);

  expect((await s.sign()).kind).toBe("already-connected");
  expect(s.current()).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  const kept = await s.keychain.get(id);
  expect(kept).toBeDefined();
  expect(s.fake.revocations).toBe(1);
  expect(await remove(disconnectGoogle)).toEqual({ kind: "disconnected" });
  expect(s.fake.revoked.at(-1)).toBe(kept!.refresh);
  expect(s.fake.revocations).toBe(2);

  await s.sign();
  expect(await s.keychain.get(id)).toBeDefined();
  expect(await remove(forgetGoogle)).toEqual({ kind: "removed-here" });
  expect(s.fake.revocations).toBe(2);
  expect(s.current()).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
  expect(s.current()).not.toHaveProperty("revokePending");
  expect(await s.keychain.get(id)).toBeUndefined();

  // The keychain can't keep it: the account still says Google lists Clawtrate, and removing it
  // never claims that Google confirmed.
  vi.spyOn(s.keychain, "set").mockRejectedValueOnce(new Error("locked"));
  expect(await s.sign()).toEqual({ kind: "already-connected", connectionId: id });
  expect(s.current()).toMatchObject({ state: "needs-reconnect", revokePending: true });
  expect(await remove(disconnectGoogle)).toEqual({ kind: "removed-here" });
  expect(s.fake.revocations).toBe(2);
});

it("#4283: Disconnect says Google confirmed only when Google ended the access, never because the sign-in here was already invalid", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  const remove = () => disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true);
  // As after a changed password: this one is dead, and Google may still list Clawtrate.
  s.fake.revokeStatus = 400;
  expect(await remove()).toEqual({ kind: "removed-here" });
  expect(s.current()).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
  expect(s.current()).not.toHaveProperty("revokePending");
  expect(await s.keychain.get(id)).toBeUndefined();
  s.fake.revokeStatus = 200;
  await s.sign({ kind: "connection.reconnect", connectionId: id, groups: ["mail"] });
  expect(await remove()).toEqual({ kind: "disconnected" });
  expect(s.fake.revocations).toBe(2);
});

for (const [how, remove] of [
  ["Disconnect", disconnectGoogle],
  ["removing it only on this computer", forgetGoogle],
] as const)
  it(`#4283: ${how} confirmed while Google answers a Connect of the same account ends the newest sign-in with it`, async () => {
    const s = await setup();
    await s.sign();
    const id = s.current().id;
    const first = await s.keychain.get(id);
    const exchanging = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<void>();
    onTestFinished(() => answered.resolve());
    s.fake.beforeExchange = async () => {
      exchanging.resolve();
      await answered.promise;
    };
    const signing = s.sign();
    await exchanging.promise;
    const other = s.calls(await owner(s.server.port));
    const removing = remove(other, id, s.record.shell().sequence, async () => true);
    await vi.waitFor(() => expect(s.current().revokePending).toBe(true));
    answered.resolve();
    expect((await signing).kind).toBe("already-connected");
    expect((await removing).kind).toBe(remove === forgetGoogle ? "removed-here" : "disconnected");
    // Google is asked once, for the newest one, or never.
    expect(s.fake.revoked).toHaveLength(remove === forgetGoogle ? 0 : 1);
    expect(s.fake.revoked).not.toContain(first!.refresh);
    expect(s.current()).toMatchObject({ state: "disconnected", grants: [] });
    expect(await s.keychain.get(id)).toBeUndefined();
  });

it("#4283: choosing another account that is disconnected here while signing in again on one lets the owner end that one too", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true);
  const { address, subject } = s.fake;
  s.fake.address = "second@example.com";
  s.fake.subject = randomUUID();
  await s.sign();
  const row = (one: boolean) =>
    s.record.shell().connections!.find((each) => (each.id === id) === one)!;
  const second = row(false);
  Object.assign(s.fake, { address, subject });
  const again = {
    kind: "connection.reconnect",
    connectionId: second.id,
    groups: ["mail"],
  } as const;
  expect(await s.sign(again)).toEqual({ kind: "account-mismatch" });
  expect(row(false)).toEqual(second);
  expect(row(true)).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  const kept = await s.keychain.get(id);
  expect(await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true)).toEqual(
    { kind: "disconnected" },
  );
  expect(s.fake.revoked.at(-1)).toBe(kept!.refresh);
});

it("#4283: Connect with an account that needs signing in again leaves its row as it was, and only the owner's Disconnect reads the newest sign-in, which asks Google to end it", async () => {
  const s = await setup();
  s.fake.expires = 1;
  await s.sign();
  const id = s.current().id;
  const first = await s.keychain.get(id);
  s.fake.refreshStatus = 401;
  await expect(s.engine.call("connection.refresh", { connectionId: id })).rejects.toThrow();
  const listed = s.current();
  expect(listed.state).toBe("needs-reconnect");
  s.fake.refreshStatus = 200;
  expect(await s.sign()).toEqual({ kind: "already-connected", connectionId: id });
  expect(s.current()).toEqual(listed);
  const newest = await s.keychain.get(id);
  expect(newest?.refresh).not.toBe(first?.refresh);

  // No bot's use, refresh or start of the engine reads it.
  const read = vi.spyOn(s.keychain, "get");
  const refreshes = s.fake.refreshes;
  const unused = async (on: Pick<typeof s, "accounts" | "engine">) => {
    const { signal } = new AbortController();
    await expect(on.accounts.use!.access(id, signal)).rejects.toThrow();
    await on.accounts.use!.recheck(id, signal, newest!.access);
    await expect(on.engine.call("connection.refresh", { connectionId: id })).rejects.toThrow();
  };
  await unused(s);
  const again = await s.restart();
  await unused(again);
  expect(read).not.toHaveBeenCalled();
  expect(s.fake.refreshes).toBe(refreshes);
  expect(again.record.shell().connections).toEqual([listed]);
  expect(s.fake.revoked).toEqual([]);

  const reviewed = again.record.shell().sequence;
  expect(await disconnectGoogle(again.engine, id, reviewed, async () => true)).toEqual({
    kind: "disconnected",
  });
  expect(s.fake.revoked).toEqual([newest?.refresh]);
  expect(await s.keychain.get(id)).toBeUndefined();
});

it("#4249: Connect finds a pending removal without reviving access, and the retry ends the newest sign-in", async () => {
  const s = await setup();
  await s.sign();
  const id = s.current().id;
  expect(s.grant("read")).toBe("accepted");
  s.fake.revokeStatus = 503;
  expect(await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true)).toEqual(
    {
      kind: "google-unconfirmed",
    },
  );
  const kept = await s.keychain.get(id);
  expect(kept).toBeDefined();
  const pending = s.current();
  expect(pending).toMatchObject({ state: "needs-reconnect", revokePending: true, grants: [] });
  expect(await s.sign()).toEqual({ kind: "already-connected", connectionId: id });
  expect(s.current()).toEqual(pending);
  const newest = await s.keychain.get(id);
  expect(newest?.refresh).not.toBe(kept?.refresh);
  expect(s.fake.revocations).toBe(1);
  s.fake.revokeStatus = 200;
  expect(await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true)).toEqual(
    { kind: "disconnected" },
  );
  expect(s.fake.revoked.at(-1)).toBe(newest?.refresh);
});

it("#4249: a build's early client counts only while the home asks, and the build's own client always wins", () => {
  const early = {
    clientId: " early-client ",
    clientSecret: " made-up-early ",
    groups: ["mail", "drive", 7, "calendar"],
  };
  const off = { clientId: "", clientSecret: "", groups: [] };
  const second = JSON.stringify({ ...off, early });
  expect(googleConfiguration(second)).toEqual(off);
  expect(googleConfiguration(second, true)).toEqual({
    clientId: "early-client",
    clientSecret: "made-up-early",
    groups: ["mail", "calendar"],
  });
  const own = { clientId: "own-client", clientSecret: "made-up-own", groups: ["calendar"] };
  for (const asked of [false, true]) {
    expect(googleConfiguration(JSON.stringify({ ...own, early }), asked)).toEqual(own);
    // Its own client wins even with no group to offer.
    expect(googleConfiguration(JSON.stringify({ ...own, groups: [], early }), asked)).toEqual({
      ...own,
      groups: [],
    });
    // A build that carries no early client gives what it always gave.
    expect(googleConfiguration(JSON.stringify(off), asked)).toEqual(off);
    expect(googleConfiguration(JSON.stringify(own), asked)).toEqual(own);
  }
  for (const junk of [
    null,
    1,
    "early-client",
    [],
    {},
    { clientId: 1, clientSecret: 2, groups: "mail" },
  ])
    expect(googleConfiguration(JSON.stringify({ ...off, early: junk }), true)).toEqual(off);
});

it("#4249: only a regular file in the engine's own home asks for the early client", () => {
  const home = tempDir("early-google-");
  const file = join(home, EARLY_GOOGLE_FILE);
  const groups = () => offeredGroups(googleFrom(EARLY_BUILD, home).google);
  expect(earlyGoogle(join(home, "missing"))).toBe(false);
  expect(earlyGoogle(home)).toBe(false);
  expect(groups()).toEqual([]);
  mkdirSync(file);
  expect(earlyGoogle(home)).toBe(false);
  rmSync(file, { recursive: true });
  const elsewhere = join(home, "elsewhere");
  writeFileSync(elsewhere, "");
  symlinkSync(elsewhere, file);
  expect(earlyGoogle(home)).toBe(false);
  expect(groups()).toEqual([]);
  rmSync(file);
  for (const content of ["", "off"]) {
    writeFileSync(file, content);
    expect(earlyGoogle(home)).toBe(true);
    expect(groups()).toEqual(["calendar"]);
  }
});

it("#4249: no environment variable asks for the early client", () => {
  const names = ["GOOGLE_EARLY", "EARLY_GOOGLE", "RELEASE_GOOGLE_EARLY_CLIENT_ID"];
  for (const name of names) vi.stubEnv("CLAWTRATE_" + name, "early-client");
  vi.stubEnv("CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS", "mail,calendar");
  try {
    expect(googleFrom(EARLY_BUILD, tempDir("early-google-")).google).toMatchObject({
      clientId: "",
      groups: [],
    });
  } finally {
    vi.unstubAllEnvs();
  }
});

/** The engine started again on `s`'s record and keychain with other sign-in settings. */
async function startedWith(
  s: Awaited<ReturnType<typeof setup>>,
  settings: Pick<GoogleOptions, "clientId" | "groups">,
) {
  await s.accounts.close();
  await s.server.close();
  const accounts = googleAccounts(s.record, { ...s.google, ...settings });
  onTestFinished(accounts.close);
  const server = await serve(s.record, { callers: accounts.callers, google: accounts.offered });
  return { accounts, engine: s.calls(await owner(server.port)) };
}

it("#4249: with the early client taken away a saved account signs in no more, and Off, Remove access and Disconnect still work", async () => {
  const s = await setup();
  await s.sign();
  expect(s.grant("read")).toBe("accepted");
  expect(s.grant("calendar-read")).toBe("accepted");
  const { id } = s.current();
  const asked = s.fake.paths.length;
  const get = vi.spyOn(s.keychain, "get");
  const { accounts, engine } = await startedWith(s, { clientId: "", groups: [] });
  expect(accounts.offered).toEqual({ groups: [], disconnect: true });
  expect(accounts.use).toBeUndefined();
  const reconnect = { kind: "connection.reconnect", connectionId: id, groups: ["mail"] } as const;
  for (const request of [connectAll, reconnect])
    expect(
      await signInGoogle(engine, request, local, new AbortController().signal, s.browser),
    ).toEqual({ kind: "group-unavailable" });
  await expect(engine.call("connection.refresh", { connectionId: id })).rejects.toThrow();
  expect(s.fake.paths).toHaveLength(asked);
  expect(get).not.toHaveBeenCalled();
  expect(s.current()).toMatchObject({ id, state: "connected" });

  const change = (kind: string, more: Frame) =>
    s.record.commit({
      id: randomUUID(),
      kind,
      at: 1000,
      payload: { botId: "bot-1", connectionId: id, reviewed: s.record.shell().sequence, ...more },
    }).receipt.status;
  expect(change("grant.set", { capability: "read", mode: "off" })).toBe("accepted");
  expect(s.current().grants).toHaveLength(1);
  expect(change("grant.remove", {})).toBe("accepted");
  expect(s.current().grants).toEqual([]);
  const reviewed = s.record.shell().sequence;
  expect(await disconnectGoogle(engine, id, reviewed, async () => true)).toEqual({
    kind: "disconnected",
  });
  expect(s.current().state).toBe("disconnected");
  expect(await s.keychain.get(id)).toBeUndefined();
});

it("#4249: a sign-in made with another client id needs signing in again from the start, and is never renewed or used", async () => {
  const s = await setup();
  await s.sign();
  expect(s.grant("read")).toBe("accepted");
  const { id, scopes } = s.current();
  const early = { ...(await s.keychain.get(id))!, clientId: "early-client" };
  await s.keychain.set(id, early);
  const asked = s.fake.paths.length;
  const { accounts, engine } = await startedWith(s, s.google);
  await vi.waitFor(() => expect(s.current().state).toBe("needs-reconnect"));
  expect(s.current()).toMatchObject({ id, scopes, grants: [] });
  await expect(accounts.use!.access(id, new AbortController().signal)).rejects.toThrow();
  await expect(engine.call("connection.refresh", { connectionId: id })).rejects.toThrow();
  expect(s.fake.paths).toHaveLength(asked);
  expect(await s.keychain.get(id)).toEqual(early);

  // Signing in again keeps the account and holds this build's own sign-in.
  const again = {
    kind: "connection.reconnect",
    connectionId: id,
    groups: ["mail", "calendar"],
  } as const;
  expect(
    await signInGoogle(engine, again, local, new AbortController().signal, s.browser),
  ).toMatchObject({ kind: "connected" });
  expect(s.current()).toMatchObject({ id, state: "connected", grants: [] });
  expect((await s.keychain.get(id))?.clientId).toBe(s.google.clientId);
});

it("#4249: a sign-in from another client id that the keychain couldn't read at the start is refused at its first use, and the account needs signing in again", async () => {
  const s = await setup();
  await s.sign();
  const { id } = s.current();
  await s.keychain.set(id, { ...(await s.keychain.get(id))!, clientId: "early-client" });
  const asked = s.fake.paths.length;
  const get = vi.spyOn(s.keychain, "get").mockRejectedValueOnce(new Error("locked"));
  const { accounts } = await startedWith(s, s.google);
  await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
  expect(s.current().state).toBe("connected");
  await expect(accounts.use!.access(id, new AbortController().signal)).rejects.toThrow();
  expect(s.current().state).toBe("needs-reconnect");
  expect(s.fake.paths).toHaveLength(asked);
});

it("#5940: an account whose sign-in is gone at a start needs signing in again, and one the keychain can't read stays", async () => {
  const s = await setup();
  await s.sign();
  expect(s.grant("read")).toBe("accepted");
  const before = s.current();
  const { id, scopes } = before;
  const asked = s.fake.paths.length;
  const get = vi.spyOn(s.keychain, "get").mockRejectedValueOnce(new Error("locked"));
  const locked = await startedWith(s, s.google);
  await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
  await locked.accounts.close();
  expect(s.current()).toEqual(before);

  await s.keychain.delete(id);
  const accounts = googleAccounts(s.record, s.google);
  onTestFinished(accounts.close);
  await vi.waitFor(() => expect(s.current().state).toBe("needs-reconnect"));
  expect(s.current()).toMatchObject({ id, scopes, grants: [] });
  await expect(accounts.use!.access(id, new AbortController().signal)).rejects.toThrow();
  expect(s.fake.paths).toHaveLength(asked);
});

it("#4249: a start leaves an account signed in with this build's own client id as it was", async () => {
  const s = await setup();
  s.fake.expires = 1;
  await s.sign();
  expect(s.grant("read")).toBe("accepted");
  const before = s.current();
  const asked = s.fake.paths.length;
  const get = vi.spyOn(s.keychain, "get");
  await startedWith(s, s.google);
  await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
  await get.mock.results[0]!.value;
  expect(s.current()).toEqual(before);
  expect(s.fake.paths).toHaveLength(asked);
});

it("#4249: Google gets the client secret with a code and a refresh alone, and it reaches no address, account, event or frame", async () => {
  const s = await setup();
  s.fake.expires = 1;
  const sent: { url: string; body: string }[] = [];
  const real = globalThis.fetch;
  const watched = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    sent.push({ url: String(input), body: String(init?.body ?? "") });
    return real(input, init);
  });
  onTestFinished(() => watched.mockRestore());
  const { clientSecret } = s.google;
  await s.sign();
  const { id } = s.current();
  await s.engine.call("connection.refresh", { connectionId: id });
  expect(s.fake.refreshes).toBe(1);
  const kept = JSON.stringify(await s.keychain.get(id));
  expect(
    await disconnectGoogle(s.engine, id, s.record.shell().sequence, async () => true),
  ).toMatchObject({ kind: "disconnected" });
  const tokens = sent.filter(({ url }) => url.endsWith("/token"));
  expect(tokens.map(({ body }) => new URLSearchParams(body).get("grant_type"))).toEqual([
    "authorization_code",
    "refresh_token",
  ]);
  // Compared as true or false, so a failure prints no value.
  const holds = (text: string) => text.includes(clientSecret);
  expect(tokens.every(({ body }) => holds(body))).toBe(true);
  const others = sent.filter((request) => !tokens.includes(request));
  expect(others.some(({ url }) => url.endsWith("/revoke"))).toBe(true);
  expect(others.some(({ body }) => holds(body))).toBe(false);
  expect(sent.some(({ url }) => holds(url))).toBe(false);
  expect(s.fake.authorizations.some((query) => holds(String(query)))).toBe(false);
  expect(holds(kept)).toBe(false);
  expect(holds(s.me.texts.join("") + JSON.stringify(s.frames))).toBe(false);
  const db = new DatabaseSync(s.path, { readOnly: true });
  onTestFinished(() => db.close());
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
    expect(holds(JSON.stringify(db.prepare(`SELECT * FROM "${String(name)}"`).all()))).toBe(false);
});

it("#4249: without the client secret Google refuses the code and the refresh, and neither changes an account", async () => {
  const s = await setup();
  s.fake.expires = 1;
  await s.sign();
  const before = s.current();
  await s.accounts.close();
  await s.server.close();
  const accounts = googleAccounts(s.record, { ...s.google, clientSecret: "" });
  onTestFinished(accounts.close);
  const server = await serve(s.record, { callers: accounts.callers, google: accounts.offered });
  const engine = s.calls(await owner(server.port));
  await expect(engine.call("connection.refresh", { connectionId: before.id })).rejects.toThrow(
    "The account could not be updated.",
  );
  expect(s.fake.refreshes).toBe(0);
  const again = {
    kind: "connection.reconnect",
    connectionId: before.id,
    groups: ["mail", "calendar"],
  } as const;
  expect(await signInGoogle(engine, again, local, new AbortController().signal, s.browser)).toEqual(
    { kind: "failed" },
  );
  expect(s.fake.exchanges).toBe(1);
  expect(s.current()).toEqual(before);
});
