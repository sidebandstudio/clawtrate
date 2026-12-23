import { generateKeyPairSync } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { CHAT_PROTOCOL, chatFilePath } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { readSettings, sessionFile } from "../../src/listener/main.ts";
import { createPosts } from "../../src/listener/posts.ts";
import { callOf, heardOf } from "../../src/listener/protocol.ts";
import { LINES } from "../../src/words.ts";
import { engineKey } from "../stand-ins.ts";
import { LOGIN } from "./gateway-stand-in.ts";
import { BEA, CHANNEL, createServer, DIRECT, soon, type Server } from "./server.ts";

let server: Server;
beforeEach(async () => {
  server = await createServer();
});
afterEach(() => server.close());

const say = (text: string) => server.gateway.happen("MESSAGE_CREATE", server.direct(text));

describe("The listener and the service", () => {
  it("#4187: only the listener's own key gets in, and one that has it takes the other's place", async () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const stranger = server.listen({ key: privateKey });
    await soon(() => expect(server.world.lines.join()).toContain("connection ended (4401)"));
    expect(stranger.health()).toContain("service=0");
    stranger.stop();
    const first = server.listen();
    await server.ready(first);
    const second = server.listen();
    await soon(() => expect(second.health()).toContain("service=1"));
    await soon(() => expect(server.world.lines.join()).toContain("connection ended (4409)"));
  });

  it("#4187: what is said while the service is away comes when it is back, once", async () => {
    const engine = await server.engine();
    await server.link(engine, "direct");
    const listener = server.listen();
    await server.ready(listener);
    say("before");
    await soon(() => expect(engine.deliveries).toHaveLength(1));
    await server.world.host.close();
    say("while it was away");
    await soon(() => expect(listener.health()).toContain("service=0"));
    await soon(() => expect(listener.health()).toContain("waiting=1"));
    await server.world.restart();
    await soon(() => expect(listener.health()).toMatch(/service=1 .*waiting=0/));
    // The engine wasn't back yet, so its person was told. Nothing goes to the engine again.
    await soon(() => expect(server.gateway.texts(DIRECT)).toContain(LINES.unreachable("Otto")));
    expect(engine.deliveries).toHaveLength(1);
  });

  it("#4187: a new start goes on where the service had taken everything", async () => {
    const engine = await server.engine();
    await server.link(engine, "direct");
    const first = server.listen();
    await server.ready(first);
    say("one");
    await soon(() => expect(engine.deliveries).toHaveLength(1));
    await server.world.host.close();
    await soon(() => expect(first.health()).toContain("service=0"));
    say("two");
    say("three");
    await soon(() => expect(first.health()).toContain("waiting=2"));
    const session = first.session();
    first.stop();
    await first.done;
    await server.world.restart();
    const second = server.listen({ session });
    await soon(() => expect(second.health()).toMatch(/service=1 heard=2 .*waiting=0/));
    expect(server.gateway.said.filter(({ op }) => op === 2)).toHaveLength(1);
  });

  it("#4187: a flood leaves the newest messages waiting and no more than a few of them", async () => {
    const listener = server.listen();
    await server.ready(listener);
    await server.world.host.close();
    await soon(() => expect(listener.health()).toContain("service=0"));
    for (let one = 0; one < 260; one += 1)
      server.gateway.happen(
        "MESSAGE_CREATE",
        server.direct("again", { author: { id: `80000000000000${1_000 + one}` } }),
      );
    await soon(() => expect(listener.health()).toMatch(/waiting=200 dropped=60/));
    // One person can't fill it.
    for (let one = 0; one < 60; one += 1) say("mine");
    await soon(() => expect(listener.health()).toMatch(/heard=300/));
    await server.world.restart();
  });

  it("#4187: neither side takes a call or a message that isn't on the list", async () => {
    const at = { channel: CHANNEL, message: "1" };
    expect(callOf({ call: "remove", ...at, extra: "x" })).toEqual({ call: "remove", ...at });
    for (const call of [
      { call: "ban", ...at },
      { call: "post", channel: "../guilds", content: "x" },
      { call: "post", channel: CHANNEL, content: "x".repeat(2_001) },
      { call: "post", channel: CHANNEL, content: " " },
      { call: "post", channel: CHANNEL, content: "x", button: { press: "post", id: "a" } },
      { call: "edit", channel: CHANNEL, message: "1/../2", content: "x" },
      { call: "thread", ...at, name: "" },
      { call: "file", channel: CHANNEL, name: 'a"b', size: 1 },
      { call: "file", channel: CHANNEL, name: "a", size: 21 * 1024 * 1024 },
    ])
      expect(callOf(call)).toBeNull();
    expect(await server.world.host.listener.call({ call: "ban", ...at } as never)).toEqual({
      ok: false,
      why: "refused",
    });
    const heard = { id: "1", user: BEA, channel: DIRECT, server: null, text: "x", files: [] };
    expect(heardOf({ ...heard, more: 1 })).toEqual(heard);
    expect(heardOf({ ...heard, user: "someone" })).toBeNull();
    expect(heardOf({ ...heard, text: "x".repeat(4_001) })).toBeNull();
  });

  it("#4187: a service that was taken over gets no other call, and no signature for another place", async () => {
    const taken = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    try {
      await new Promise((resolve) => taken.once("listening", resolve));
      const { port } = taken.address() as AddressInfo;
      const said: Record<string, unknown>[] = [];
      let origin = "https://elsewhere.example.com";
      const at = { channel: CHANNEL, message: "1" };
      const calls = [
        { call: "ban", ...at },
        { call: "remove", channel: `${CHANNEL}/../../guilds/1`, message: "1" },
        { call: "post", channel: CHANNEL, content: "x", button: { press: "post", id: "card-1" } },
        { call: "post", channel: CHANNEL, content: "x", embeds: [{ image: { url: "https://x" } }] },
      ];
      taken.on("connection", (socket) => {
        socket.on("error", () => {});
        socket.on("message", (data) => {
          if (data.toString() === "ping") return;
          const frame = JSON.parse(data.toString()) as Record<string, unknown>;
          said.push(frame);
          if (frame.t !== "listener") return;
          socket.send(JSON.stringify({ t: "ready" }));
          calls.forEach((call, id) => {
            socket.send(JSON.stringify({ t: "call", id: `c${id}`, call }));
          });
        });
        const hello = { t: "hello", protocol: CHAT_PROTOCOL, origin, nonce: "nonce" };
        origin = "https://chat.example.com";
        socket.send(JSON.stringify(hello));
      });
      server.listen({ port });
      await soon(() => expect(said).toHaveLength(1 + calls.length));
      // The first connection named another place, so nothing was signed there.
      expect(said.filter(({ t }) => t === "listener")).toHaveLength(1);
      expect(server.world.lines.filter((line) => line.includes("connection ended"))).toHaveLength(
        1,
      );
      for (const id of ["c0", "c1", "c2"])
        expect(said).toContainEqual({ t: "answer", id, answer: { ok: false, why: "refused" } });
      expect(server.gateway.asked).toEqual([
        {
          call: `POST /channels/${CHANNEL}/messages`,
          body: { content: "x", allowed_mentions: { parse: [] }, flags: 4, components: [] },
        },
      ]);
    } finally {
      for (const one of taken.clients) one.terminate();
      await new Promise((resolve) => taken.close(resolve));
    }
  });

  it("#4187: Discord's limits are kept, and a refused login is never used again", async () => {
    let now = 0;
    const answers: Response[] = [];
    const asked: string[] = [];
    const posts = createPosts({
      login: LOGIN,
      now: () => now,
      fetch: (async (url: string) => {
        asked.push(url);
        return answers.shift() ?? Response.json({ id: "5" });
      }) as typeof fetch,
    });
    const post = (channel = "1") => posts.call({ call: "post", channel, content: "x" });
    const spent = { "x-ratelimit-remaining": "0", "x-ratelimit-reset-after": "2" };
    answers.push(Response.json({ id: "5" }, { headers: spent }));
    expect(await post()).toEqual({ ok: true, value: { id: "5" } });
    expect(await post()).toEqual({ ok: false, why: "slow-down", retryAfterMs: 2_000 });
    expect(await post("2")).toMatchObject({ ok: true });
    now = 2_000;
    expect(await post()).toMatchObject({ ok: true });
    const global = { "retry-after": "3", "x-ratelimit-global": "true" };
    answers.push(new Response("{}", { status: 429, headers: global }));
    expect(await post()).toMatchObject({ why: "slow-down", retryAfterMs: 3_000 });
    expect(await post("2")).toMatchObject({ why: "slow-down" });
    now = 6_000;
    answers.push(new Response("{}", { status: 401 }));
    expect(await post()).toMatchObject({ ok: false });
    const before = asked.length;
    expect(await post("2")).toMatchObject({ ok: false });
    expect(await posts.gateway()).toBe("refused");
    expect(asked).toHaveLength(before);
  });

  it("#4187: a file of a reply goes through in pieces, whole or not at all", async () => {
    const own = engineKey();
    const engine = await server.world.engine({}, own);
    await server.link(engine, "direct");
    await server.ready(server.listen());
    say("send it");
    const delivery = await engine.seen("event");
    const size = 3 * 1024 * 1024 + 7;
    const given = (sendId: string, threadId = delivery.threadId) => ({
      name: "plan.pdf",
      size: String(size),
      send: JSON.stringify({ sendId, at: server.world.now(), threadId }),
    });
    const path = chatFilePath("link-1");
    const post = async (sendId: string, bytes = size, threadId?: string) => {
      const answer = await server.world.file(
        own,
        "POST",
        path,
        given(sendId, threadId),
        new Uint8Array(bytes).fill(7),
      );
      return { status: answer.status, value: answer.ok ? await answer.json() : null };
    };
    expect(await post("send-1")).toEqual({ status: 200, value: { outcome: "posted" } });
    expect(server.gateway.files).toEqual([
      { channel: DIRECT, name: "plan.pdf", size, sum: 7 * size },
    ]);
    expect(await post("send-1")).toEqual({ status: 200, value: { outcome: "posted" } });
    // Nowhere but where its person was heard.
    expect((await post("send-2", size, CHANNEL)).status).toBe(400);
    expect(await post("send-3", size - 9)).toEqual({
      status: 200,
      value: { outcome: "uncertain" },
    });
    expect(server.gateway.files).toHaveLength(1);
    // Another one goes through after the one that was cut.
    expect(await post("send-4")).toEqual({ status: 200, value: { outcome: "posted" } });
    expect(server.gateway.files).toHaveLength(2);
  });

  it("#4187: a file that waits its turn isn't posted once its link is over", async () => {
    const own = engineKey();
    const engine = await server.world.engine({}, own);
    await server.link(engine, "direct");
    const listener = server.listen();
    await server.ready(listener);
    say("send it");
    const { threadId } = await engine.seen("event");
    const body = () =>
      new ReadableStream<Uint8Array>({ start: (out) => out.enqueue(new Uint8Array(9)) });
    const given = {
      installationId: `discord:${BEA}`,
      engineId: engine.id,
      linkId: "link-1",
      threadId,
      name: "plan.pdf",
      size: 9,
    };
    await soon(() => expect(listener.health()).toContain("asked=1"));
    const service = server.world.host.listener;
    const [first, second] = [
      service.file({ ...given, size: 18 }, body()),
      service.file(given, body()),
    ];
    await soon(() => expect(listener.health()).toContain("asked=2"));
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    // The first one never ends by itself. It goes with the listener's connection.
    listener.stop();
    expect(await first).toEqual({ ok: null });
    expect(await second).toEqual({ ok: false, why: "not-linked" });
    expect(server.gateway.files).toEqual([]);
  });
});

describe("The listener's settings", () => {
  it("#4187: each secret is a file that only its user may read, and no line says what is in it", () => {
    const folder = mkdtempSync(join(tmpdir(), "listener-"));
    try {
      const login = join(folder, "login");
      const key = join(folder, "key");
      const { privateKey, publicKey } = generateKeyPairSync("ed25519");
      writeFileSync(login, `${LOGIN}\n`, { mode: 0o600 });
      writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
      const env = {
        CHAT_ORIGIN: "https://chat.example.com/",
        CHAT_LISTENER_LOGIN_FILE: login,
        CHAT_LISTENER_KEY_FILE: key,
      };
      const settings = readSettings(env);
      expect(settings).toMatchObject({ origin: "https://chat.example.com", login: LOGIN });
      expect(settings.publicKey).toBe(publicKey.export({ format: "jwk" }).x);
      expect(() => readSettings({ ...env, CHAT_ORIGIN: "http://chat.example.com" })).toThrow(
        "https",
      );
      expect(() => readSettings({ ...env, CHAT_LISTENER_KEY_FILE: login })).toThrow(
        /^(?!.*canary)/,
      );
      chmodSync(login, 0o640);
      expect(() => readSettings(env)).toThrow("others may read");
      expect(() => readSettings({})).toThrow("CHAT_ORIGIN is not set");

      const file = sessionFile(folder);
      expect(file.load()).toBeNull();
      const session = { id: "session-1", url: "wss://again.discord.gg", seq: 4, me: "9" };
      file.save(session);
      expect(sessionFile(folder).load()).toEqual(session);
      file.save(null);
      expect(file.load()).toBeNull();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
