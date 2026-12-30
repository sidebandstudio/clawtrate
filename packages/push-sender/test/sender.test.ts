// The push sender against a stand-in APNs: registering, each kind's alert, a gone address, the
// limits, the Node entry's settings, and what it logs.
import { createECDH, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { request } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { BRIEF_MAX_BYTES, BRIEF_MAX_CHARS, sealBrief } from "../../engine/src/devices/brief.ts";
import { APNS_TOKEN_MS, createApns } from "../src/apns.ts";
import {
  apnsPayload,
  APPROVAL_CATEGORY,
  createHandler,
  GONE_LINE,
  MAX_BODY_BYTES,
  MAX_BRIEF_CHARS,
  MAX_ID_CHARS,
  PUSH_WINDOW_MS,
  PUSH_WORDS,
  PUSHES_PER_ADDRESS,
  REGISTER_WINDOW_MS,
  REGISTERS_PER_CLIENT,
  REGISTERS_PER_WINDOW,
} from "../src/handler.ts";
import { clientOf, REQUIRED_SETTINGS, startSender } from "../src/main.ts";
import { openStore } from "../src/store.ts";
import { standInApns } from "./apns-stand-in.ts";

const TOKEN = "a1".repeat(32);
const NEW_TOKEN = "b2".repeat(32);
const CLIENT = "198.51.100.7";
const ADDRESS = /^[A-Za-z0-9_-]{43}$/;

async function setUp() {
  const apnsStandIn = await standInApns();
  let time = 1_000_000;
  const now = () => time;
  const apns = createApns({ key: apnsStandIn.key, origins: apnsStandIn.origins, now });
  const store = openStore(join(tempDir("push-sender-"), "push.db"), now);
  const lines: string[] = [];
  const handler = createHandler({ store, apns, now, log: (line) => lines.push(line) });
  onTestFinished(async () => {
    apns.close();
    store.close();
    await apnsStandIn.close();
  });
  const post = (path: string, body: unknown, client = CLIENT) =>
    handler(
      new Request(`http://sender.invalid${path}`, {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      client,
    );
  const register = async (body: object, client?: string) => {
    const answer = await post("/register", body, client);
    expect(answer.status).toBe(200);
    return ((await answer.json()) as { address: string }).address;
  };
  const moment = (address: string, kind = "finished") => ({
    address,
    kind,
    engineId: "engine-1",
    botId: "bot-1",
    taskId: "task-1",
  });
  const push = (address: string, kind?: string, more: object = {}) =>
    post("/", { ...moment(address, kind), ...more });
  return {
    apnsStandIn,
    lines,
    post,
    register,
    push,
    moment,
    handler,
    pass: (ms: number) => (time += ms),
  };
}

describe("the push sender", () => {
  it("#7457: old addresses stay alerts and a token alone cannot retrieve a widget", async () => {
    const path = join(tempDir("push-sender-"), "push.db");
    const old = new DatabaseSync(path);
    old.exec(
      "CREATE TABLE devices (address TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, environment TEXT NOT NULL)",
    );
    old.prepare("INSERT INTO devices VALUES (?, ?, ?)").run("old", TOKEN, "production");
    old.close();
    const store = openStore(path);
    onTestFinished(() => store.close());
    expect(store.find("old")).toEqual({
      token: TOKEN,
      environment: "production",
      purpose: "alerts",
    });
    const device = { token: TOKEN, environment: "production", purpose: "widgets" } as const;
    const address = store.register(device, "old")!;
    expect(address).not.toBe("old");
    store.keep(address, "engine", "abcd");
    const rollback = new DatabaseSync(path);
    try {
      rollback
        .prepare("DELETE FROM devices WHERE token = ? AND address != ?")
        .run(TOKEN, "replacement");
      rollback
        .prepare(
          "INSERT INTO devices (address, token, environment) VALUES (?, ?, ?) ON CONFLICT (address) DO UPDATE SET token = excluded.token, environment = excluded.environment",
        )
        .run("replacement", TOKEN, "production");
      expect(store.find("replacement")?.purpose).toBe("alerts");
      expect(store.widgets(address)).toEqual(["abcd"]);
    } finally {
      rollback.close();
    }
    const fresh = store.register(device)!;
    expect(fresh).not.toBe(address);
    expect(store.widgets(fresh)).toEqual([]);
    expect(store.widgets(address)).toEqual([]);
    expect(store.find("replacement")?.purpose).toBe("alerts");
  });

  it("#7457: evicts the oldest snapshot first across addresses, preserving recent replacements", () => {
    const store = openStore(":memory:", () => 1);
    onTestFinished(() => store.close());
    const addresses = Array.from({ length: 1025 }, (_, n) =>
      store.register({ token: String(n), environment: "production", purpose: "widgets" })!,
    );
    for (const address of addresses.slice(0, -1)) store.keep(address, "engine", "abcd");
    store.keep(addresses[0]!, "engine", "updated");
    store.keep(addresses.at(-1)!, "engine", "last");
    expect(store.widgets(addresses[1]!)).toEqual([]);
    expect(store.widgets(addresses[0]!)).toEqual(["updated"]);
    expect(store.widgets(addresses[2]!)).toEqual(["abcd"]);
    expect(store.widgets(addresses.at(-1)!)).toEqual(["last"]);
  });

  it("#7457: a client's widget read limit counts unknown addresses too", async () => {
    const { post, register, pass } = await setUp();
    const address = await register({ apnsToken: TOKEN, environment: "production", for: "widgets" });
    for (let n = 0; n < 20; n++)
      expect((await post("/widgets", { address: String(n) })).status).toBe(410);
    expect((await post("/widgets", { address })).status).toBe(429);
    expect((await post("/widgets", { address }, "another")).status).toBe(204);
    pass(PUSH_WINDOW_MS);
    expect((await post("/widgets", { address })).status).toBe(204);
  });

  it("#7457: a later engine start wins even after restore and delayed snapshots cannot replace it", () => {
    const store = openStore(":memory:");
    const address = store.register({
      token: TOKEN,
      environment: "production",
      purpose: "widgets",
    })!;
    store.keep(address, "engine", "old");
    store.keep(address, "engine", "before", { startedAt: 1, revision: 500 });
    store.keep(address, "engine", "after", { startedAt: 2, revision: 10 });
    store.keep(address, "engine", "late", { startedAt: 1, revision: 501 });
    store.keep(address, "engine", "older", { startedAt: 2, revision: 9 });
    store.keep(address, "engine", "same", { startedAt: 2, revision: 10 });
    store.keep(address, "engine", "legacy");
    expect(store.widgets(address)).toEqual(["after"]);
    store.close();
  });

  it("#7457: keeps only the latest sealed widgets, for a week, and sends just a reload", async () => {
    const { post, register, pass, apnsStandIn, lines, moment } = await setUp();
    const phone = { apnsToken: TOKEN, environment: "development" };
    const address = await register({ ...phone, for: "widgets" });
    const read = () => post("/widgets", { address });
    const engineId = "engine-1";
    const sealed = randomBytes(48 * 1024).toString("base64url");
    expect((await post("/register", { ...phone, for: "unknown" })).status).toBe(400);
    expect((await post("/widgets", {})).status).toBe(400);
    expect((await post("/widgets", { address: TOKEN })).status).toBe(410);
    expect((await read()).status).toBe(204);
    for (const body of [
      moment(address),
      { address, sealed: "abcd" },
      { address, engineId, sealed: "x" },
      { address, engineId, sealed: sealed + "AA" },
      { address, engineId, sealed: "a/b=" },
    ])
      expect((await post("/", body)).status).toBe(400);
    expect((await post("/", { address, engineId, sealed })).status).toBe(200);
    expect(await (await read()).json()).toEqual({ sealed: [sealed] });
    expect(apnsStandIn.pushed[0]?.payload).toEqual({ aps: { "content-changed": true } });
    expect(apnsStandIn.pushed[0]?.headers).toMatchObject({
      "apns-topic": "dev.clawtrate.mobile.push-type.widgets",
      "apns-push-type": "widgets",
      "apns-priority": "5",
    });
    expect((await post("/", { address, engineId, sealed: "abcd" })).status).toBe(200);
    // Another computer's list stands beside it.
    expect((await post("/", { address, engineId: "engine-2", sealed: "efgh" })).status).toBe(200);
    expect((await post("/", { address, engineId })).status).toBe(200);
    expect((await post("/", { address, engineId })).status).toBe(429);
    pass(PUSH_WINDOW_MS);
    expect((await post("/", { address, engineId })).status).toBe(200);
    expect(await (await read()).json()).toEqual({ sealed: ["abcd", "efgh"] });
    pass(7 * 86400_000 - PUSH_WINDOW_MS);
    expect((await read()).status).toBe(204);
    apnsStandIn.answerNext(410, "Unregistered");
    expect((await post("/", { address, engineId, sealed })).status).toBe(410);
    expect((await read()).status).toBe(410);
    expect(lines).toEqual([GONE_LINE]);
  });

  it("#108: registering activities cannot spend the allowance for alerts or renewals", async () => {
    const { register, post } = await setUp();
    const phone = { apnsToken: TOKEN, environment: "production" };
    const activity = { ...phone, for: "activity" };
    for (let n = 0; n < REGISTERS_PER_CLIENT; n++) await register(activity);
    expect((await post("/register", activity)).status).toBe(429);
    const address = await register(phone);
    expect(await register({ ...phone, address, for: "alerts" })).toBe(address);
    for (let n = REGISTERS_PER_CLIENT; n < REGISTERS_PER_WINDOW; n++)
      await register(activity, String(n));
    expect((await post("/register", activity, "next")).status).toBe(429);
    expect(await register({ ...phone, address })).toBe(address);
  });

  it("#108: a refused activity start can be retried after throttling or unavailability", async () => {
    const { register, post, apnsStandIn } = await setUp();
    const address = await register({
      apnsToken: TOKEN,
      environment: "production",
      for: "activity-start",
    });
    const body = {
      address,
      route: "sealed",
      state: "working",
      event: "start",
      since: 0,
    };
    for (const [status, reason] of [
      [429, "TooManyRequests"],
      [503, "ServiceUnavailable"],
    ] as const) {
      apnsStandIn.answerNext(status, reason);
      expect((await post("/", body)).status).toBe(status);
    }
    expect((await post("/", body)).status).toBe(200);
  });

  it("#7457: every final Live Activity leaves the Lock Screen after thirty seconds", async () => {
    const { register, post, apnsStandIn } = await setUp();
    const address = await register({
      apnsToken: TOKEN,
      environment: "development",
      for: "activity",
    });
    for (const state of ["done", "failed", "stopped"]) {
      const end = { address, event: "end", state, since: 898, route: "sealed" };
      expect((await post("/", end)).status).toBe(200);
      expect(apnsStandIn.pushed.at(-1)!.payload).toMatchObject({
        aps: { timestamp: 1000, "dismissal-date": 1030 },
      });
    }
  });

  it("#108: only starts with a start token, alerts when waiting and ends with the final state", async () => {
    const { register, post, apnsStandIn, pass } = await setUp();
    const phone = { apnsToken: TOKEN, environment: "development" };
    const start = await register({ ...phone, for: "activity-start" });
    const address = await register({ ...phone, for: "activity" });
    const attributes = { route: "sealed" };
    const update = { address, event: "update", state: "working", since: 900.5, ...attributes };
    for (const bad of [
      { address: start },
      { event: "start" },
      { event: "end" },
      { state: "done" },
      { state: "words" },
      { since: -1 },
      { since: "soon" },
      { route: "" },
      { route: undefined },
      { route: "x".repeat(2305) },
      { alert: "words" },
    ])
      expect((await post("/", { ...update, ...bad })).status).toBe(400);
    for (const [event, state] of [
      ["start", "working"],
      ["update", "needsYou"],
      ["update", "working"],
      ["end", "done"],
    ]) {
      const at = event === "start" ? start : address;
      expect((await post("/", { ...update, event, state, address: at })).status).toBe(200);
      const { headers, payload } = apnsStandIn.pushed.at(-1)!;
      expect(headers).toMatchObject({
        "apns-topic": "dev.clawtrate.mobile.push-type.liveactivity",
        "apns-push-type": "liveactivity",
        "apns-priority": state === "needsYou" ? "10" : "5",
      });
      expect(payload).toEqual({
        aps: {
          event,
          timestamp: 999 + apnsStandIn.pushed.length,
          ...(event === "end"
            ? { "dismissal-date": 1029 + apnsStandIn.pushed.length }
            : { "stale-date": 4599 + apnsStandIn.pushed.length }),
          "content-state": { state, since: 900.5 },
          ...(event === "start" && {
            "attributes-type": "BotActivity",
            attributes,
            "input-push-token": 1,
            alert: { title: "Clawtrate", body: "Working" },
          }),
          ...(state === "needsYou" && { alert: { title: "Clawtrate", body: "Needs you" } }),
        },
      });
      pass(1000);
    }
  });

  it("turns a token into an address, and keeps the address when the phone brings a new token", async () => {
    const { apnsStandIn, register, push } = await setUp();
    const address = await register({ apnsToken: TOKEN, environment: "production" });
    expect(address).toMatch(ADDRESS);
    expect((await push(address)).status).toBe(200);
    expect(apnsStandIn.pushed.at(-1)?.token).toBe(TOKEN);

    expect(await register({ apnsToken: NEW_TOKEN, environment: "development", address })).toBe(
      address,
    );
    expect((await push(address)).status).toBe(200);
    expect(apnsStandIn.pushed.at(-1)?.token).toBe(NEW_TOKEN);

    // An address it doesn't know gets a new one; the same token without its address replaces it.
    const fresh = await register({
      apnsToken: NEW_TOKEN,
      environment: "development",
      address: "x",
    });
    expect(fresh).not.toBe(address);
    expect(fresh).toMatch(ADDRESS);
    expect((await push(address)).status).toBe(410);
    expect((await push(fresh)).status).toBe(200);
  });

  it("refuses a registration that is not a hex token and an environment", async () => {
    const { post } = await setUp();
    for (const body of [
      {},
      { apnsToken: TOKEN },
      { apnsToken: "zz".repeat(32), environment: "production" },
      { apnsToken: "a1", environment: "production" },
      { apnsToken: TOKEN, environment: "sandbox" },
      { apnsToken: TOKEN, environment: "production", address: "has space" },
      [TOKEN],
      "not json",
    ]) {
      expect((await post("/register", body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("F-709: keeps fixed alerts and routing ids with or without a sealed brief", async () => {
    const { apnsStandIn, register, push } = await setUp();
    const address = await register({ apnsToken: TOKEN, environment: "production" });
    expect(Object.keys(PUSH_WORDS)).toEqual([
      "finished",
      "approval",
      "question",
      "failed",
      "routine",
      "disconnected",
    ]);
    for (const kind of Object.keys(PUSH_WORDS)) {
      expect((await push(address, kind)).status).toBe(200);
      expect(apnsStandIn.pushed.at(-1)?.payload).toEqual({
        aps: {
          alert: { title: "Clawtrate", body: PUSH_WORDS[kind as keyof typeof PUSH_WORDS] },
          sound: "default",
        },
        engineId: "engine-1",
        botId: "bot-1",
        taskId: "task-1",
        kind,
      });
    }
    expect(PUSH_WORDS.routine).toBe("Finished a routine.");
    const { headers, claims } = apnsStandIn.pushed.at(-1)!;
    expect(headers).toMatchObject({
      ":path": `/3/device/${TOKEN}`,
      "apns-topic": "dev.clawtrate.mobile",
      "apns-push-type": "alert",
      "apns-priority": "10",
    });
    expect(claims).toEqual({ iss: apnsStandIn.key.teamId, iat: 1000 });

    // The brief goes as the engine sealed it, byte for byte; a bot name from an older engine goes nowhere.
    const brief = "Otto".padEnd(MAX_BRIEF_CHARS, "A");
    expect((await push(address, "question", { brief, botName: "Otto" })).status).toBe(200);
    const sent = apnsStandIn.pushed.at(-1)!.payload as Record<string, unknown>;
    expect(sent.brief).toBe(brief);
    expect(sent.aps).toMatchObject({ "mutable-content": 1 });
    expect(JSON.stringify({ ...sent, brief: undefined })).not.toContain("Otto");
    expect(Buffer.byteLength(JSON.stringify(sent))).toBeLessThanOrEqual(4096);
  });

  it("#2532: says a run its machine cut off is unconfirmed, never that it failed", async () => {
    const { apnsStandIn, register, push } = await setUp();
    const address = await register({ apnsToken: TOKEN, environment: "production" });
    expect((await push(address, "disconnected")).status).toBe(200);
    expect(apnsStandIn.pushed.at(-1)?.payload).toMatchObject({
      aps: { alert: { body: "Disconnected. We couldn't confirm how this run ended." } },
      kind: "disconnected",
    });
  });

  it("F-709: the largest sealed brief fits APNs even when every id needs JSON escaping", async () => {
    const { apnsStandIn, register, push } = await setUp();
    const address = await register({ apnsToken: TOKEN, environment: "production" });
    const phone = createECDH("prime256v1");
    const key = {
      p256dh: phone.generateKeys().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    };
    const text = "é".repeat(BRIEF_MAX_BYTES - BRIEF_MAX_CHARS).padEnd(BRIEF_MAX_CHARS, "a");
    const brief = sealBrief(key, text);
    expect(brief).toHaveLength(MAX_BRIEF_CHARS);
    const id = '"'.repeat(MAX_ID_CHARS);
    for (const kind of Object.keys(PUSH_WORDS)) {
      const response = await push(address, kind, { engineId: id, botId: id, taskId: id, brief });
      expect(response.status).toBe(200);
      const { payload } = apnsStandIn.pushed.at(-1)!;
      expect(payload.brief).toBe(brief);
      expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThanOrEqual(4096);
    }
  });

  it("#3754: gives an approval its answer category and ids, only with both ids, and never at the brief's cost", async () => {
    const { apnsStandIn, register, push } = await setUp();
    const address = await register({ apnsToken: TOKEN, environment: "production" });
    const ids = { turnId: "turn-1", requestId: "call-1" };
    expect((await push(address, "approval", ids)).status).toBe(200);
    expect(apnsStandIn.pushed.at(-1)?.payload).toEqual({
      aps: {
        alert: { title: "Clawtrate", body: PUSH_WORDS.approval },
        sound: "default",
        category: APPROVAL_CATEGORY,
      },
      engineId: "engine-1",
      botId: "bot-1",
      taskId: "task-1",
      kind: "approval",
      ...ids,
    });
    // A device the engine gives no ids, one that can't approve, gets the notification as before.
    expect((await push(address, "approval")).status).toBe(200);
    expect(apnsStandIn.pushed.at(-1)?.payload).toEqual({
      aps: { alert: { title: "Clawtrate", body: PUSH_WORDS.approval }, sound: "default" },
      engineId: "engine-1",
      botId: "bot-1",
      taskId: "task-1",
      kind: "approval",
    });
    for (const more of [
      { turnId: "turn-1" },
      { requestId: "call-1" },
      { ...ids, requestId: "" },
      { ...ids, turnId: 7 },
      { ...ids, requestId: "x".repeat(MAX_ID_CHARS + 1) },
    ]) {
      expect((await push(address, "approval", more)).status).toBe(400);
    }
    expect((await push(address, "question", ids)).status).toBe(400);
    expect(apnsStandIn.pushed).toHaveLength(2);

    // At the largest brief and ids, the brief stays and the notification only opens the task.
    const id = '"'.repeat(MAX_ID_CHARS);
    const brief = "A".repeat(MAX_BRIEF_CHARS);
    const largest = { kind: "approval", engineId: id, botId: id, taskId: id, brief } as const;
    const payload = apnsPayload({ ...largest, approval: { turnId: id, requestId: id } });
    expect(payload).toEqual(apnsPayload(largest));
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeLessThanOrEqual(4096);
  });

  it("refuses an engine body it can't read, and an unknown kind", async () => {
    const { apnsStandIn, register, post, moment } = await setUp();
    const address = await register({ apnsToken: TOKEN, environment: "production" });
    for (const body of [
      { ...moment(address), kind: "hello" },
      { ...moment(address), kind: "toString" },
      { ...moment(address), taskId: "" },
      { ...moment(address), botId: 7 },
      { ...moment(address), engineId: "x".repeat(257) },
      { ...moment(address), brief: "" },
      { ...moment(address), brief: 7 },
      { ...moment(address), brief: "not base64url!" },
      { ...moment(address), brief: "A".repeat(MAX_BRIEF_CHARS + 1) },
      "nope",
    ]) {
      expect((await post("/", body)).status).toBe(400);
    }
    expect(apnsStandIn.pushed).toEqual([]);
    // A field it doesn't know, such as option B's, is let be.
    expect((await post("/", { ...moment(address), sealed: "abc" })).status).toBe(200);
  });

  it("answers 404 and 405 beside its two routes", async () => {
    const { handler } = await setUp();
    expect(
      (await handler(new Request("http://sender.invalid/other", { method: "POST" }), CLIENT))
        .status,
    ).toBe(404);
    expect((await handler(new Request("http://sender.invalid/register"), CLIENT)).status).toBe(405);
  });

  it("answers 410 for an address it doesn't know, and drops one APNs calls gone", async () => {
    const { apnsStandIn, register, push, lines } = await setUp();
    expect((await push("never-registered")).status).toBe(410);
    expect(apnsStandIn.pushed).toEqual([]);

    for (const [status, reason] of [
      [410, "Unregistered"],
      [400, "BadDeviceToken"],
    ] as const) {
      const address = await register({ apnsToken: TOKEN, environment: "production" });
      apnsStandIn.answerNext(status, reason);
      expect((await push(address)).status).toBe(410);
      const sent = apnsStandIn.pushed.length;
      expect((await push(address)).status).toBe(410);
      expect(apnsStandIn.pushed.length).toBe(sent);
    }
    expect(lines).toEqual([GONE_LINE, GONE_LINE]);
  });

  it("keeps an address APNs refuses for another reason, and answers 502 so the engine tries once more", async () => {
    const { apnsStandIn, register, push, lines } = await setUp();
    const address = await register({ apnsToken: TOKEN, environment: "production" });
    apnsStandIn.answerNext(400, "BadTopic");
    expect((await push(address)).status).toBe(502);
    apnsStandIn.answerNext(503, "ServiceUnavailable");
    expect((await push(address)).status).toBe(502);
    expect((await push(address)).status).toBe(200);
    expect(lines).toEqual([
      "APNs did not take a notification: 400 BadTopic.",
      "APNs did not take a notification: 503 ServiceUnavailable.",
    ]);
  });

  it("limits how often an address is pushed", async () => {
    const { apnsStandIn, register, push, pass } = await setUp();
    const address = await register({ apnsToken: TOKEN, environment: "production" });
    const other = await register({ apnsToken: NEW_TOKEN, environment: "production" });
    for (let sent = 0; sent < PUSHES_PER_ADDRESS; sent += 1) {
      expect((await push(address)).status).toBe(200);
    }
    expect((await push(address)).status).toBe(429);
    expect(apnsStandIn.pushed.length).toBe(PUSHES_PER_ADDRESS);
    expect((await push(other)).status).toBe(200);
    pass(PUSH_WINDOW_MS);
    expect((await push(address)).status).toBe(200);
  });

  it("limits registrations from one client, and from all of them", async () => {
    const { post, pass } = await setUp();
    const body = { apnsToken: TOKEN, environment: "production" };
    for (let made = 0; made < REGISTERS_PER_CLIENT; made += 1) {
      expect((await post("/register", body)).status).toBe(200);
    }
    expect((await post("/register", body)).status).toBe(429);
    expect((await post("/register", body, "203.0.113.9")).status).toBe(200);
    pass(REGISTER_WINDOW_MS);
    expect((await post("/register", body)).status).toBe(200);

    pass(REGISTER_WINDOW_MS);
    for (let made = 0; made < REGISTERS_PER_WINDOW; made += 1) {
      expect((await post("/register", body, `client-${made}`)).status).toBe(200);
    }
    expect((await post("/register", body, "203.0.113.10")).status).toBe(429);
  });

  it("spends none of the shared registrations on what one client's own limit refuses", async () => {
    const { post } = await setUp();
    for (let made = 0; made < REGISTERS_PER_WINDOW; made += 1) await post("/register", "");
    expect((await post("/register", "")).status).toBe(429);
    const body = { apnsToken: TOKEN, environment: "production" };
    expect((await post("/register", body, "203.0.113.9")).status).toBe(200);
  });

  it("makes the APNs token again only once it is old", async () => {
    const { apnsStandIn, register, push, pass } = await setUp();
    const address = await register({ apnsToken: TOKEN, environment: "production" });
    await push(address);
    pass(APNS_TOKEN_MS - 1);
    await push(address);
    pass(1);
    await push(address);
    const [first, second, third] = apnsStandIn.pushed.map((each) => each.headers.authorization);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
    expect(apnsStandIn.pushed.every((each) => each.claims !== undefined)).toBe(true);
  });

  it("never logs a token, an address, a brief or a body", async () => {
    const { apnsStandIn, register, push, post, lines } = await setUp();
    const sealed = { brief: randomBytes(48).toString("base64url") };
    const address = await register({ apnsToken: TOKEN, environment: "production" });
    await push(address, "finished", sealed);
    apnsStandIn.answerNext(400, `${TOKEN}${address}`);
    await push(address, "failed", sealed);
    apnsStandIn.answerNext(500, "InternalServerError");
    await push(address, "failed", sealed);
    apnsStandIn.answerNext(410, "Unregistered");
    await push(address, "question", sealed);
    await push(address);
    await post("/", "{ not json");
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      for (const secret of [TOKEN, address, sealed.brief, "engine-1", "bot-1", "task-1", "{"]) {
        expect(line).not.toContain(secret);
      }
    }
  });
});

describe("the push sender on Node", () => {
  const settings = () => {
    const dir = tempDir("push-sender-node-");
    const keyFile = join(dir, "key.p8");
    return { dir, keyFile };
  };

  it("refuses to start without each setting, naming it", async () => {
    const { dir } = settings();
    const full: NodeJS.ProcessEnv = {
      CLAWTRATE_PUSH_APNS_KEY_FILE: join(dir, "key.p8"),
      CLAWTRATE_PUSH_APNS_KEY_ID: "KEY",
      CLAWTRATE_PUSH_APNS_TEAM_ID: "TEAM",
      CLAWTRATE_PUSH_DATABASE: join(dir, "push.db"),
    };
    for (const name of REQUIRED_SETTINGS) {
      await expect(startSender({ ...full, [name]: " " }, () => {})).rejects.toThrow(
        `${name} is not set`,
      );
    }
    await expect(startSender(full, () => {})).rejects.toThrow(
      "CLAWTRATE_PUSH_APNS_KEY_FILE names no readable .p8 key.",
    );
    await expect(
      startSender({ ...full, CLAWTRATE_PUSH_APNS_ORIGIN: "http://example.invalid" }, () => {}),
    ).rejects.toThrow("must be https, or http to a loopback address");
  });

  it("serves both routes over HTTP and sends to the APNs it is pointed at", async () => {
    const apnsStandIn = await standInApns();
    onTestFinished(() => apnsStandIn.close());
    const { dir, keyFile } = settings();
    writeFileSync(keyFile, apnsStandIn.key.pem);
    const lines: string[] = [];
    const sender = await startSender(
      {
        CLAWTRATE_PUSH_APNS_KEY_FILE: keyFile,
        CLAWTRATE_PUSH_APNS_KEY_ID: apnsStandIn.key.keyId,
        CLAWTRATE_PUSH_APNS_TEAM_ID: apnsStandIn.key.teamId,
        CLAWTRATE_PUSH_DATABASE: join(dir, "push.db"),
        CLAWTRATE_PUSH_APNS_ORIGIN: apnsStandIn.origin,
        CLAWTRATE_PUSH_PORT: "0",
      },
      (line) => lines.push(line),
    );
    onTestFinished(() => sender.close());
    const base = `http://127.0.0.1:${sender.port}`;
    const registered = await fetch(`${base}/register`, {
      method: "POST",
      body: JSON.stringify({ apnsToken: TOKEN, environment: "development" }),
    });
    const { address } = (await registered.json()) as { address: string };
    expect(address).toMatch(ADDRESS);
    const pushed = await fetch(base, {
      method: "POST",
      body: JSON.stringify({
        address,
        kind: "approval",
        engineId: "e",
        botId: "b",
        taskId: "t",
      }),
    });
    expect(pushed.status).toBe(200);
    expect(apnsStandIn.pushed[0]?.payload).toMatchObject({
      aps: { alert: { body: "Needs your approval." } },
    });
    expect(
      (await fetch(base, { method: "POST", body: "x".repeat(MAX_BODY_BYTES + 1) })).status,
    ).toBe(400);
    // `Request` can't hold a TRACE; it's refused, and the sender goes on answering.
    const traced = await new Promise<number | undefined>((done, fail) => {
      request(base, { method: "TRACE" }, (answer) => {
        answer.resume();
        done(answer.statusCode);
      })
        .on("error", fail)
        .end();
    });
    expect(traced).toBe(405);
    expect((await fetch(`${base}/register`, { method: "POST", body: "{}" })).status).toBe(400);
    expect(lines).toEqual([`The push sender listens on port ${sender.port}.`]);
  });

  it("takes the client from the proxy's X-Forwarded-For only on loopback", () => {
    expect(clientOf("127.0.0.1", "198.51.100.7")).toBe("198.51.100.7");
    expect(clientOf("::1", "203.0.113.1, 198.51.100.7")).toBe("198.51.100.7");
    expect(clientOf("::ffff:127.0.0.1", ["203.0.113.1", "198.51.100.7"])).toBe("198.51.100.7");
    expect(clientOf("127.0.0.1", undefined)).toBe("127.0.0.1");
    expect(clientOf("127.0.0.1", " ")).toBe("127.0.0.1");
    expect(clientOf("203.0.113.5", "198.51.100.7")).toBe("203.0.113.5");
  });

  it("counts each phone behind the proxy on its own", async () => {
    const apnsStandIn = await standInApns();
    onTestFinished(() => apnsStandIn.close());
    const { dir, keyFile } = settings();
    writeFileSync(keyFile, apnsStandIn.key.pem);
    const sender = await startSender(
      {
        CLAWTRATE_PUSH_APNS_KEY_FILE: keyFile,
        CLAWTRATE_PUSH_APNS_KEY_ID: apnsStandIn.key.keyId,
        CLAWTRATE_PUSH_APNS_TEAM_ID: apnsStandIn.key.teamId,
        CLAWTRATE_PUSH_DATABASE: join(dir, "push.db"),
        CLAWTRATE_PUSH_APNS_ORIGIN: apnsStandIn.origin,
        CLAWTRATE_PUSH_PORT: "0",
      },
      () => {},
    );
    onTestFinished(() => sender.close());
    const register = (phone: string) =>
      fetch(`http://127.0.0.1:${sender.port}/register`, {
        method: "POST",
        headers: { "x-forwarded-for": phone },
        body: JSON.stringify({ apnsToken: TOKEN, environment: "production" }),
      }).then((answer) => answer.status);
    for (let made = 0; made < REGISTERS_PER_CLIENT; made += 1) {
      expect(await register(CLIENT)).toBe(200);
    }
    expect(await register(CLIENT)).toBe(429);
    expect(await register("203.0.113.9")).toBe(200);
  });
});
