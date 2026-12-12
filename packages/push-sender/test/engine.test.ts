// End to end: a real engine, given the sender by CLAWTRATE_ENGINE_PUSH_URL, notifies a closed
// phone through the sender to the stand-in APNs. The engine takes only an https address from that
// setting, so the sender sits behind TLS on loopback, as it would behind a proxy, with a
// certificate made for this run that Node is told to trust; fetch refuses it before that.
import { execFileSync } from "node:child_process";
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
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
  owner,
  SECRET,
  type Frame,
  type Peer,
} from "../../engine/test/socket.ts";
import { startSender } from "../src/main.ts";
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

describe("the engine through the push sender", () => {
  it("F-697: notifies a closed phone at the stand-in APNs with the sentence, the ids and the brief only the phone opens", async () => {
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
        ["codex", new ScriptedAgent({ turns: [[{ type: "say", pieces: ["Done"] }]] })],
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
    const taskId = await command(me, "task.create", { botId, title: "Plan" });

    // A phone pairs, keeps the sender's address, and closes its socket.
    const { value } = (await ask(me, "call", "device.code.create")) as { value: { code: string } };
    const phone = await connectPeer(engine.port);
    phone.send({
      t: "hello",
      protocol: ENGINE_PROTOCOL,
      pair: { code: value.code, name: "Phone" },
    });
    expect(await phone.next()).toMatchObject({ t: "welcome" });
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

    await command(me, "message.send", { taskId, text: "Hi" });
    await vi.waitFor(() => expect(apnsStandIn.pushed).toHaveLength(1), { timeout: 10_000 });
    expect(apnsStandIn.pushed[0]).toMatchObject({
      token: TOKEN,
      headers: { "apns-topic": "dev.clawtrate.mobile", "apns-push-type": "alert" },
      payload: {
        aps: { alert: { body: "Finished." }, "mutable-content": 1 },
        engineId: engine.engineId,
        botId,
        taskId,
        kind: "finished",
      },
    });
    // RFC 8291's receiving side, as the phone's extension opens it.
    const body = Buffer.from(String(apnsStandIn.pushed[0]!.payload.brief), "base64url");
    const [salt, theirs, record] = [body.subarray(0, 16), body.subarray(21, 86), body.subarray(86)];
    const info = Buffer.concat([Buffer.from("WebPush: info\0"), own.getPublicKey(), theirs]);
    const ikm = Buffer.from(hkdfSync("sha256", own.computeSecret(theirs), auth, info, 32));
    const derive = (label: string, length: number) =>
      Buffer.from(hkdfSync("sha256", ikm, salt, `Content-Encoding: ${label}\0`, length));
    const decipher = createDecipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
    decipher.setAuthTag(record.subarray(-16));
    const opened = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
    expect(opened.toString("utf8")).toBe("Done\u0002");
    expect(JSON.stringify(apnsStandIn.pushed[0])).not.toContain("Ada");
  });
});
