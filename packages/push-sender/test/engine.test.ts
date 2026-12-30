// End to end: a real engine, given the sender by CLAWTRATE_ENGINE_PUSH_URL, notifies a closed
// phone through the sender to the stand-in APNs. The engine takes only an https address from that
// setting, so the sender sits behind TLS on loopback, as it would behind a proxy, with a
// certificate made for this run that Node is told to trust; fetch refuses it before that.
import { execFileSync } from "node:child_process";
import { createECDH, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import {
  createServer as createTlsServer,
  getCACertificates,
  setDefaultCACertificates,
} from "node:tls";
import { ScriptedAgent } from "@clawtrate/agents";
import { ENGINE_PROTOCOL, pushUrlFrom, startEngine } from "@clawtrate/engine";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  connect as connectPeer,
  markOwn,
  owner,
  SECRET,
  serve,
  manualClock,
  type Frame,
  type Peer,
} from "../../engine/test/socket.ts";
import { testRecord } from "../../engine/test/helpers.ts";
import { openBrief } from "../../engine/test/open-brief.ts";
import { createApns } from "../src/apns.ts";
import { createHandler } from "../src/handler.ts";
import { openStore } from "../src/store.ts";
import { serve as serveSender, startSender } from "../src/main.ts";
import { standInApns } from "./apns-stand-in.ts";

const TOKEN = "c3".repeat(32);

/** The sender behind TLS on loopback, with a certificate for 127.0.0.1 that Node now trusts. */
async function overTls(port: number, dir: string): Promise<string> {
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      key,
      "-out",
      cert,
      "-days",
      "1",
      "-subj",
      "/CN=push-sender-test",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-batch",
    ],
    { stdio: "ignore" },
  );
  const certPem = readFileSync(cert, "utf8");
  const before = getCACertificates("default");
  setDefaultCACertificates([...before, certPem]);
  onTestFinished(() => setDefaultCACertificates(before));
  const proxy = createTlsServer({ key: readFileSync(key), cert: certPem }, (socket) => {
    const inner = connect(port, "127.0.0.1");
    socket.pipe(inner).pipe(socket);
    socket.on("error", () => inner.destroy());
    inner.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => proxy.close(() => resolve())));
  return `https://127.0.0.1:${(proxy.address() as { port: number }).port}/`;
}

let ids = 0;
async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}
async function ask(peer: Peer, t: "call" | "read", kind: string, payload: Frame = {}) {
  const id = `ask-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => frame.t === "answer" && frame.id === id);
}
async function command(peer: Peer, kind: string, payload: Frame): Promise<string> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const result = await until(peer, (frame) => frame.t === "result" && frame.id === id);
  expect(result).toMatchObject({ ok: true });
  return (result.made as string[])[0]!;
}

const TITLE = "Shed plan";
const MESSAGE = "Tidy the shed by the roses";
const REPLY = "The shed is tidy";

async function senderForTest() {
  const dir = tempDir("push-sender-engine-");
  const apnsStandIn = await standInApns();
  onTestFinished(() => apnsStandIn.close());
  writeFileSync(join(dir, "key.p8"), apnsStandIn.key.pem);
  const sender = await startSender(
    {
      CLAWTRATE_PUSH_APNS_KEY_FILE: join(dir, "key.p8"),
      CLAWTRATE_PUSH_APNS_KEY_ID: apnsStandIn.key.keyId,
      CLAWTRATE_PUSH_APNS_TEAM_ID: apnsStandIn.key.teamId,
      CLAWTRATE_PUSH_DATABASE: join(dir, "push.db"),
      CLAWTRATE_PUSH_APNS_ORIGIN: apnsStandIn.origin,
      CLAWTRATE_PUSH_PORT: "0",
    },
    () => {},
  );
  onTestFinished(() => sender.close());
  const url = await overTls(sender.port, dir);

  return { dir, apnsStandIn, url };
}

async function registerFor(url: string, purpose: string) {
  const answer = await fetch(url + "register", {
    method: "POST",
    body: JSON.stringify({ apnsToken: TOKEN, environment: "development", for: purpose }),
  });
  return ((await answer.json()) as { address: string }).address;
}

async function pair(port: number, me: Peer) {
  const { value } = (await ask(me, "call", "device.code.create")) as { value: { code: string } };
  const phone = await connectPeer(port);
  phone.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code: value.code, name: "Phone" } });
  const welcome = await phone.next();
  expect(welcome).toMatchObject({ t: "welcome", pushActivities: true });
  return { phone, welcome, ...(welcome.device as { id: string; token: string }) };
}

describe("the engine through the push sender", () => {
  it("#7457: one sealed snapshot per phone per minute always ends with the latest list", async () => {
    const clock = manualClock();
    const apnsStandIn = await standInApns();
    const apns = createApns({ key: apnsStandIn.key, origins: apnsStandIn.origins });
    const store = openStore(":memory:", clock.now);
    const sender = await serveSender(createHandler({ store, apns, now: clock.now }), 0);
    onTestFinished(async () => {
      await sender.close();
      store.close();
      apns.close();
      await apnsStandIn.close();
    });
    const url = `http://127.0.0.1:${sender.port}/`;
    const record = testRecord(undefined, {
      deciders: {
        change: (_, command) => ({
          events: [{ kind: String(command.payload.event), payload: {} }],
          effects: [],
        }),
      },
      projectors: {
        "widget.made": () => {},
        "widget.changed": () => {},
        "widget.removed": () => {},
      },
    });
    const item = (id: string, name: string) => ({
      id,
      botId: "bot-1",
      taskId: "task",
      widget: {
        name,
        tint: "green" as const,
        fill: "plain" as const,
        asOf: clock.now(),
        moments: [],
      },
    });
    let kept = [item("a", "Private"), item("b", "Also private")];
    const server = await serve(record, { clock, push: { url, widgets: () => kept } });
    const me = await owner(server.port);
    const { phone, id, welcome } = await pair(server.port, me);
    expect(welcome.pushWidgets).toBe(true);
    await markOwn(me, phone, id);
    const own = createECDH("prime256v1");
    own.generateKeys();
    const auth = randomBytes(16);
    const key = {
      p256dh: own.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    };
    const address = await registerFor(url, "widgets");
    expect(
      await ask(phone, "call", "device.push.set", { address: "alerts", widgets: address, key }),
    ).toMatchObject({ ok: true });
    const change = (event: string) =>
      record.commit({ id: String(++ids), kind: "change", payload: { event }, at: clock.now() });
    const snapshot = async (count: number) => {
      await vi.waitFor(() => expect(apnsStandIn.pushed).toHaveLength(count));
      const response = await fetch(url + "widgets", {
        method: "POST",
        body: JSON.stringify({ address }),
      });
      const [sealed] = ((await response.json()) as { sealed: string[] }).sealed;
      const raw = Buffer.from(sealed!, "base64url");
      expect(raw.readUInt32BE(16)).toBeGreaterThan(raw.length - 86);
      expect(JSON.parse(openBrief(sealed!, own.getPrivateKey(), auth, true))).toEqual({
        engineId: record.engineId,
        sequence: record.sequence(),
        startedAt: 0,
        asOf: clock.now(),
        revision: expect.any(Number),
        widgets: kept,
        working: [],
      });
    };
    change("widget.made");
    await snapshot(1);
    clock.advance(10_000);
    kept = [item("a", "Intermediate")];
    change("widget.removed");
    clock.advance(49_999);
    kept = [item("a", "Private".repeat(800))];
    change("widget.changed");
    expect(apnsStandIn.pushed).toHaveLength(1);
    clock.advance(1);
    await snapshot(2);
    kept = [];
    change("widget.removed");
    clock.advance(60_000);
    await snapshot(3);
    expect(JSON.stringify(apnsStandIn.pushed)).not.toContain("Private");
  });

  it("#108: a closed phone starts after 30 seconds, waits, continues and ends", async () => {
    const { url, apnsStandIn } = await senderForTest();
    const clock = manualClock();
    const record = testRecord();
    const { port } = await serve(record, { clock, push: { url } });
    const me = await owner(port);
    const { phone, token, welcome } = await pair(port, me);
    expect(welcome).toMatchObject({ pushWidgets: true, pushActivities: true });
    const activityStart = await registerFor(url, "activity-start");
    const address = await registerFor(url, "activity");
    const own = createECDH("prime256v1");
    own.generateKeys();
    const auth = randomBytes(16);
    const key = {
      p256dh: own.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    };
    expect(await ask(phone, "call", "device.push.set", { activityStart, key })).toMatchObject({
      ok: true,
    });
    const taskId = await command(me, "task.create", { botId: "bot-1" });
    const commit = (kind: string, payload: Frame) => {
      const { receipt } = record.commit({ id: String(++ids), kind, payload, at: clock.now() });
      expect(receipt.status, receipt.error ?? kind).toBe("accepted");
    };
    commit("message.send", { taskId, text: MESSAGE });
    const turnId = record.snapshot(taskId).turns[0]!.id;
    commit("turn.begin", { turnId });
    phone.socket.close();
    await phone.closed;
    await vi.waitFor(async () => {
      const listed = (await ask(me, "read", "devices.list")) as { value: { connected: boolean }[] };
      expect(listed.value.some((device) => device.connected)).toBe(false);
    });
    clock.advance(29_999);
    expect(apnsStandIn.pushed).toHaveLength(0);
    const after = vi.spyOn(clock, "after");
    apnsStandIn.answerNext(503, "ServiceUnavailable");
    clock.advance(1);
    await vi.waitFor(() => expect(after).toHaveBeenCalledWith(1000, expect.any(Function)));
    expect(apnsStandIn.pushed).toHaveLength(1);
    clock.advance(1000);
    const check = async (n: number, event: string, state: string) => {
      await vi.waitFor(() => expect(apnsStandIn.pushed).toHaveLength(n));
      expect(apnsStandIn.pushed.at(-1)?.payload).toMatchObject({
        aps: {
          event,
          "content-state": { state, since: 0 },
          ...(event === "start" && { attributes: { route: expect.any(String) } }),
        },
      });
      clock.advance(1_000);
    };
    await check(2, "start", "working");
    const again = await connectPeer(port);
    again.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    expect(await again.next()).toMatchObject({ t: "welcome", pushActivities: true });
    const requestId = "choice";
    commit("turn.request", {
      turnId,
      requestId,
      kind: "question",
      prompt: "Private",
      options: [],
      status: "open",
    });
    expect(await ask(me, "call", "device.activity.set", { turnId, address })).toMatchObject({
      ok: false,
    });
    expect(await ask(again, "call", "device.activity.set", { turnId, address })).toMatchObject({
      ok: true,
    });
    await check(3, "update", "needsYou");
    commit("request.answer", { turnId, requestId, answer: { text: "Yes" } });
    await check(4, "update", "working");
    commit("turn.end", { turnId, status: "finished" });
    await check(5, "end", "done");
    expect(JSON.stringify(apnsStandIn.pushed)).not.toContain("Private");
  });

  it("F-207 F-709: sends the fixed alert, task ids and a brief only the device can open", async () => {
    const { dir, apnsStandIn, url } = await senderForTest();

    // The phone registers its token, as the app will.
    const registered = await fetch(`${url}register`, {
      method: "POST",
      body: JSON.stringify({ apnsToken: TOKEN, environment: "development" }),
    });
    const { address } = (await registered.json()) as { address: string };

    const pushUrl = pushUrlFrom({ CLAWTRATE_ENGINE_PUSH_URL: url }).url;
    expect(pushUrl).toBe(url);
    const engine = await startEngine({
      home: join(dir, "home"),
      ownerSecret: SECRET,
      agents: new Map([
        ["codex", new ScriptedAgent({ turns: [[{ type: "say", pieces: [REPLY] }]] })],
      ]),
      env: {},
      pushUrl: pushUrl!,
    });
    onTestFinished(() => engine.close());
    const me = await owner(engine.port);

    me.send({ t: "follow", stream: "shell" });
    const botId = await command(me, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    await until(
      me,
      (frame) =>
        frame.t === "shell" &&
        (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
    );
    const taskId = await command(me, "task.create", { botId, title: TITLE });

    // A phone pairs, keeps the sender's address, and closes its socket.
    const { phone } = await pair(engine.port, me);
    // The phone's key pair, made for this run.
    const own = createECDH("prime256v1");
    own.generateKeys();
    const auth = randomBytes(16);
    const key = {
      p256dh: own.getPublicKey().toString("base64url"),
      auth: auth.toString("base64url"),
    };
    expect(await ask(phone, "call", "device.push.set", { address, key })).toMatchObject({
      ok: true,
    });
    phone.socket.close();
    await phone.closed;
    await vi.waitFor(async () => {
      const listed = (await ask(me, "read", "devices.list")) as { value: { connected: boolean }[] };
      expect(listed.value.some((device) => device.connected)).toBe(false);
    });

    await command(me, "message.send", { taskId, text: MESSAGE });
    await vi.waitFor(() => expect(apnsStandIn.pushed).toHaveLength(1), { timeout: 10_000 });
    const { token, headers, payload } = apnsStandIn.pushed[0]!;
    expect(token).toBe(TOKEN);
    expect(headers).toMatchObject({
      "apns-topic": "dev.clawtrate.mobile",
      "apns-push-type": "alert",
    });
    expect(payload).toEqual({
      aps: {
        alert: { title: "Clawtrate", body: "Finished." },
        sound: "default",
        "mutable-content": 1,
      },
      engineId: engine.engineId,
      botId,
      taskId,
      kind: "finished",
      brief: expect.any(String),
    });
    expect(openBrief(String(payload.brief), own.getPrivateKey(), auth)).toBe(REPLY);
  });
});
