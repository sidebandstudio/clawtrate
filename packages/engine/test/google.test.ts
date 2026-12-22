import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  googleHost,
  signInGoogle,
  disconnectGoogle,
} from "../../../apps/desktop/src/host/google.ts";
import { googleConfiguration, macKeychain } from "../src/connections/mac.ts";
import { googleAccounts } from "../src/connections/accounts.ts";
import { ENGINE_PROTOCOL, googleScopes, scopeUrl, type GoogleGroup } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";
import { googleServer } from "./google-server.ts";

const connectAll = { kind: "connection.connect", groups: ["mail", "calendar"] } as const;
const local = { remote: false } as const;
async function setup(configured = true, groups?: readonly GoogleGroup[]) {
  const remote = await googleServer();
  onTestFinished(remote.close);
  const path = recordPath();
  const record = testRecord(path);
  const accounts = googleAccounts(record, {
    ...remote.google,
    groups: groups ?? remote.google.groups,
    clientId: configured ? remote.google.clientId : "",
  });
  onTestFinished(accounts.close);
  const server = await serve(record, { callers: accounts.callers });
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
          if (typeof answer === "number") throw new Error("Socket closed.");
          if (answer.id !== id) continue;
          if (!answer.ok)
            throw Object.assign(new Error(String(answer.reason)), { kind: answer.kind });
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
  return {
    grantReceipt,
    ...remote,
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
    expect(googleConfiguration("{}")).toEqual({ clientId: "", groups: [] });
    expect(
      googleConfiguration(
        JSON.stringify({ clientId: "packaged", groups: ["calendar", "unknown"] }),
      ),
    ).toEqual({ clientId: "packaged", groups: ["calendar"] });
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
  expect(await disconnectGoogle(s.engine, id, async () => false)).toBe(false);
  expect(s.fake.revocations).toBe(0);
  let present = false;
  s.fake.beforeRevoke = async () => {
    present = !!(await s.keychain.get(id));
  };
  s.fake.revokeStatus = 503;
  await expect(disconnectGoogle(s.engine, id, confirm)).rejects.toThrow();
  expect(confirm).toHaveBeenCalledOnce();
  expect(present).toBe(true);
  expect(s.current()).toMatchObject({ state: "needs-reconnect", grants: [] });
  expect(await s.keychain.get(id)).toBeDefined();
  s.fake.revokeStatus = 200;
  vi.spyOn(s.keychain, "delete").mockRejectedValueOnce(new Error("locked"));
  await expect(disconnectGoogle(s.engine, id, confirm)).rejects.toThrow();
  expect(s.current()).toMatchObject({ state: "needs-reconnect", grants: [] });
  s.fake.revokeStatus = 400;
  expect(await disconnectGoogle(s.engine, id, confirm)).toBe(true);
  expect(await s.keychain.get(id)).toBeUndefined();
  expect(s.current()).toMatchObject({ state: "disconnected", scopes: [], grants: [] });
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
    "disconnect",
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
      await disconnectGoogle(s.engine, connectionId, async () => true);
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
  expect((await s.sign()).kind).toBe("failed");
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
  const store = macKeychain(() => ({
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
  }));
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
});
