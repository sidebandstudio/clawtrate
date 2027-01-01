import { generateKeyPairSync, sign } from "node:crypto";
import { chatEnginePath, chatSignInText, type ChatFromService } from "@clawtrate/core";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ObjectNamespace, ObjectState, WorkerSocket } from "../src/cloudflare.ts";
import {
  LISTENER_PATH,
  listenerSignInText,
  PING,
  PONG,
  type ToListener,
} from "../src/listener/protocol.ts";
import { SOCKETS_A_MINUTE } from "../src/handler.ts";
import { LINES } from "../src/words.ts";
import type * as Started from "../src/worker.ts";
import {
  createDiscordStandIn,
  createSlackStandIn,
  engineKey,
  SIGNING_SECRET,
  slackRequest,
} from "./stand-ins.ts";

const ORIGIN = "https://chat.example.com";
const APP = "900000000000000001";
const discord = createDiscordStandIn();
const listenerKey = generateKeyPairSync("ed25519");

/** A socket as an object sees it. What it sends is kept for the test to read. */
class Socket implements WorkerSocket {
  readonly frames: ChatFromService[] = [];
  closed = false;
  code: number | undefined;
  #kept: unknown = null;
  send(data: string | Uint8Array) {
    if (typeof data !== "string") throw new TypeError("No file goes here.");
    this.frames.push(JSON.parse(data) as ChatFromService);
  }
  close(code?: number) {
    this.closed = true;
    this.code ??= code;
  }
  serializeAttachment(value: unknown) {
    this.#kept = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.#kept);
  }
}

/** One class of objects: each has its own store and sockets, which outlive the object. */
function namespace<Made extends { fetch(request: Request): Promise<Response> }>(
  make: (state: ObjectState) => Made,
) {
  const objects = new Map<
    string,
    {
      state: ObjectState;
      sockets: Socket[];
      alarm: number | null;
      values: Map<string, unknown>;
      says?: unknown;
    }
  >();
  const awake = new Map<string, Made>();
  const working: Promise<unknown>[] = [];
  const one = (name: string): Made => {
    let kept = objects.get(name);
    if (!kept) {
      const values = new Map<string, unknown>();
      const sockets: Socket[] = [];
      const made: NonNullable<ReturnType<typeof objects.get>> = {
        values,
        sockets,
        alarm: null,
        state: {
          storage: {
            kv: {
              get: (key) => structuredClone(values.get(key)),
              put: (key, value) => void values.set(key, structuredClone(value)),
              delete: (key) => values.delete(key),
              list: ({ prefix }) =>
                [...values].filter(([key]) => key.startsWith(prefix)).toSorted(),
            },
            setAlarm: async (time) => void (made.alarm = time),
            deleteAll: async () => {
              values.clear();
              made.alarm = null;
            },
          },
          waitUntil: (work) => void working.push(work),
          acceptWebSocket: (socket) => void sockets.push(socket as Socket),
          getWebSockets: () => sockets.filter((socket) => !socket.closed),
          setWebSocketAutoResponse: (pair) => void (made.says = pair),
        },
      };
      kept = made;
      objects.set(name, made);
    }
    let object = awake.get(name);
    if (!object) awake.set(name, (object = make(kept.state)));
    return object;
  };
  const stub: ObjectNamespace = {
    idFromName: (name) => name,
    get: (id) => ({
      fetch: (url, init) => one(id as string).fetch(new Request(url, init)),
    }),
  };
  return {
    stub,
    one,
    objects,
    /** Memory goes, as when an object rests; its store and its sockets stay. */
    rest: () => awake.clear(),
    settled: () => Promise.all(working),
  };
}

let slack: ReturnType<typeof createSlackStandIn>;
let env: Started.Env;
let started: typeof Started;
let engines: ReturnType<typeof namespace<Started.EngineObject>>;
let installations: ReturnType<typeof namespace<Started.InstallationObject>>;
let listeners: ReturnType<typeof namespace<Started.ListenerObject>>;
let days: ReturnType<typeof namespace<Started.DayObject>>;
beforeEach(async () => {
  // It keeps the settings, the rooms and the count of its first request, so each test starts one of
  // its own.
  vi.resetModules();
  started = await import("../src/worker.ts");
  slack = createSlackStandIn(discord.fetch);
  engines = namespace((state) => new started.EngineObject(state, env));
  installations = namespace((state) => new started.InstallationObject(state, env));
  listeners = namespace((state) => new started.ListenerObject(state, env));
  days = namespace((state) => new started.DayObject(state, env));
  env = {
    CHAT_ORIGIN: ORIGIN,
    CHAT_SEAL_KEY: Buffer.alloc(32, 7).toString("base64url"),
    SLACK_CLIENT_ID: "stand-in-client",
    SLACK_CLIENT_SECRET: "stand-in-client-secret",
    SLACK_SIGNING_SECRET: SIGNING_SECRET,
    DISCORD_APPLICATION_ID: APP,
    DISCORD_PUBLIC_KEY: discord.publicKey,
    DISCORD_CLIENT_SECRET: "stand-in-discord-secret",
    DISCORD_LISTENER_KEY: listenerKey.publicKey.export({ format: "jwk" }).x!,
    DAYS: days.stub,
    ENGINES: engines.stub,
    INSTALLATIONS: installations.stub,
    LISTENER: listeners.stub,
    SOCKETS: { limit: async () => ({ success: true }) },
  };
  vi.stubGlobal("fetch", slack.fetch);
  vi.stubGlobal("WebSocketPair", function (this: Record<number, Socket>) {
    this[0] = new Socket();
    this[1] = new Socket();
  });
  vi.stubGlobal("WebSocketRequestResponsePair", function (this: object, ...pair: string[]) {
    Object.assign(this, { pair });
  });
  // Node refuses to make an answer with status 101, which only a real upgrade has.
  const Plain = Response;
  vi.stubGlobal(
    "Response",
    class extends Plain {
      constructor(body?: ConstructorParameters<typeof Response>[0], init?: ResponseInit) {
        super(body, init?.status === 101 ? { status: 200 } : init);
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const waited: Promise<unknown>[] = [];
const context = { waitUntil: (work: Promise<unknown>) => void waited.push(work) };
const ask = (path: string, init: RequestInit = {}) =>
  started.default.fetch(new Request(`${ORIGIN}${path}`, init), env, context);

/** The listener, signed in at the service. */
const listens = async (keys = listenerKey) => {
  expect((await ask(LISTENER_PATH)).status).toBe(426);
  await ask(LISTENER_PATH, { headers: { upgrade: "websocket" } });
  const { sockets, says } = listeners.objects.get("listener")!;
  // Answered without waking the object.
  expect(says).toEqual({ pair: [PING, PONG] });
  const socket = sockets.at(-1);
  const frames = () => socket!.frames as unknown as ToListener[];
  const say = (frame: object) =>
    listeners.one("listener").webSocketMessage(socket!, JSON.stringify(frame));
  const [hello] = frames();
  if (hello?.t !== "hello") throw new Error("The service speaks first.");
  listeners.rest();
  const signature = sign(null, Buffer.from(listenerSignInText(hello)), keys.privateKey);
  await say({
    t: "listener",
    protocol: hello.protocol,
    signature: signature.toString("base64url"),
  });
  expect(frames().at(-1)).toEqual({ t: "ready" });
  listeners.rest();
  return { frames, say, socket: socket! };
};

describe("the service on Cloudflare", () => {
  it("#4187: links, rests, wakes for a message and brings the answer back", async () => {
    const own = engineKey();
    expect((await ask(chatEnginePath(own.id))).status).toBe(426);
    await ask(chatEnginePath(own.id), { headers: { upgrade: "websocket" } });
    const [socket] = engines.objects.get(own.id)!.sockets;
    const say = (frame: object) =>
      engines.one(own.id).webSocketMessage(socket!, JSON.stringify(frame));
    const call = async (body: object) => {
      const id = `c${socket!.frames.length}`;
      await say({ t: "call", id, ...body });
      const answer = socket!.frames.find((frame) => frame.t === "answer" && frame.id === id);
      expect(answer).toMatchObject({ ok: true });
      return (answer as unknown as { value: never }).value as Record<string, string>;
    };
    const [hello] = socket!.frames;
    if (hello?.t !== "hello") throw new Error("The service speaks first.");
    const signature = sign(null, Buffer.from(chatSignInText(hello)), own.privateKey);
    // Everything from here on also works for an object that has forgotten all it held in memory.
    engines.rest();
    await say({
      t: "engine",
      protocol: hello.protocol,
      key: own.key,
      signature: signature.toString("base64url"),
    });
    expect(socket!.frames.at(-1)).toMatchObject({ t: "ready", engineId: own.id });
    engines.rest();

    const { request, url } = await call({ kind: "start", service: "slack" });
    const opened = await ask(new URL(url!).pathname);
    const cookie = opened.headers.get("set-cookie")!.split(";")[0]!;
    const state = new URL(opened.headers.get("location")!).searchParams.get("state")!;
    const marker = "worker.canary";
    slack.codes.set("code-1", {
      team: "T0",
      name: `${marker} Team`,
      user: "U0ANA",
      token: `xoxb-${marker}`,
    });
    const back = await ask(`/slack/return?${new URLSearchParams({ code: "code-1", state })}`, {
      headers: { cookie },
    });
    const code = /code=([A-Za-z0-9_-]+)"/.exec(await back.text())![1]!;
    engines.rest();
    await call({ kind: "finish", request, code });
    engines.rest();
    installations.rest();
    const face = { name: "Otto", picture: null };
    await call({ kind: "link", linkId: "link-1", request, placeId: "U0ANA", face });
    await installations.settled();
    expect(slack.of("chat.postMessage").map(({ body }) => body.text)).toEqual([
      LINES.hello("Otto"),
    ]);
    engines.rest();
    installations.rest();

    const event = {
      type: "message",
      channel_type: "im",
      channel: "D0ANA",
      user: "U0ANA",
      text: `${marker}-text`,
      ts: "1700000001.000100",
    };
    slack.joined.add(event.channel);
    const { path, init } = slackRequest(
      "/slack/events",
      { team_id: "T0", event_id: "Ev1", event_time: Date.now() / 1000, event },
      Date.now(),
    );
    expect((await ask(path, init)).status).toBe(200);
    await vi.waitFor(() => expect(socket!.frames.at(-1)).toMatchObject({ text: event.text }));
    await say({ t: "got", linkId: "link-1", eventId: "Ev1", result: "running" });
    await installations.settled();
    expect(slack.of("agents.sessions.setStatus")).toHaveLength(1);
    engines.rest();
    installations.rest();
    const what = { as: "post", text: `${marker}-answer` };
    const send = {
      kind: "send",
      sendId: "s1",
      linkId: "link-1",
      threadId: event.ts,
      at: Date.now(),
    };
    expect(await call({ ...send, what })).toEqual({ outcome: "posted" });
    expect(await call({ ...send, what })).toEqual({ outcome: "posted" });
    expect(slack.of("chat.postMessage")).toHaveLength(2);
    // Both objects have a time to wake at, for what they keep only for a while.
    expect(engines.objects.get(own.id)!.alarm).toBeGreaterThan(Date.now());
    expect(installations.objects.get("slack:T0")!.alarm).toBeGreaterThan(Date.now());
    const kept = () =>
      JSON.stringify(
        [engines, installations].map(({ objects }) =>
          [...objects.values()].map(({ values }) => [...values]),
        ),
      );
    expect(kept()).toContain("link-1");
    expect(kept()).not.toContain(marker);

    // The last link goes, and a day later nothing says that anyone was ever here.
    await call({ kind: "end", linkId: "link-1" });
    expect(kept()).not.toContain("link-1");
    engines.rest();
    installations.rest();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 25 * 60 * 60_000 });
    await engines.one(own.id).alarm();
    await installations.one("slack:T0").alarm();
    expect(kept()).toBe("[[[]],[[]]]");
  });

  it("#4187: an invented engine keeps nothing, and one address opens only so many sockets", async () => {
    const open = (client: string) =>
      ask(chatEnginePath(engineKey().id), {
        headers: { upgrade: "websocket", "cf-connecting-ip": client },
      });
    for (let i = 0; i < SOCKETS_A_MINUTE; i += 1)
      expect((await open(`2001:db8:1:2:${i}::1`)).status).not.toBe(429);
    expect((await open("2001:db8:1:2:ffff::1")).status).toBe(429);
    expect((await open("2001:db8:1:3::1")).status).not.toBe(429);
    expect(engines.objects.size).toBe(SOCKETS_A_MINUTE + 1);
    for (const { values, alarm } of engines.objects.values())
      expect([values.size, alarm]).toEqual([0, null]);
  });

  it("#5896: the next request releases expired page, file and socket counts, even on another route", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.resetModules();
    const room = await import("../src/room.ts");
    const made = vi.spyOn(room, "minuteLimit");
    try {
      started = await import("../src/worker.ts");
      await ask("/open");
      const limits = made.mock.results.map(
        ({ value }) => value as ReturnType<typeof room.minuteLimit>,
      );
      expect(limits).toHaveLength(6);
      const start = Date.now();
      for (const [i, count] of limits.entries()) {
        const [max] = made.mock.calls[i]!;
        for (let n = 0; n < max; n += 1) count("one");
        expect(count("one")).toBe(false);
      }
      // Turn the clock back before asking each counter, so that lookup itself expires nothing.
      vi.setSystemTime(start + room.MINUTE);
      await ask(chatEnginePath(engineKey().id));
      vi.setSystemTime(start);
      for (const [i, count] of limits.entries())
        expect(count("one")).toBe(made.mock.calls[i]![2] !== room.DAY);
      vi.setSystemTime(start + room.DAY);
      await ask("/nowhere");
      vi.setSystemTime(start);
      for (const count of limits) expect(count("one")).toBe(true);
    } finally {
      made.mockRestore();
    }
  });

  it("#5896: an unrelated call releases both expired counts of people in a Slack room", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const room = await import("../src/room.ts");
    const made = vi.spyOn(room, "minuteLimit");
    try {
      const call = () =>
        installations.one("slack:T0").fetch(
          new Request("https://room/call", {
            method: "POST",
            headers: { "x-clawtrate-room": "slack:T0" },
            body: JSON.stringify({ name: "slackEvent", given: [{}, false] }),
          }),
        );
      await call();
      const limits = made.mock.results
        .slice(-2)
        .map(({ value }) => value as ReturnType<typeof room.minuteLimit>);
      expect(limits).toHaveLength(2);
      const start = Date.now();
      for (const count of limits) {
        for (let i = 0; i < 300; i += 1) count("one");
        expect(count("one")).toBe(false);
      }
      vi.setSystemTime(start + room.DAY);
      await call();
      vi.setSystemTime(start);
      for (const count of limits) expect(count("one")).toBe(true);
    } finally {
      made.mockRestore();
    }
  });

  it("#5896: link pages and both returns share minute and day limits on one network", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const paths = [`/link/${engineKey().id}.start`, "/slack/return", "/discord/return"];
    const visit = async (i: number, client = `2001:db8:1:2::${i}`) =>
      (await ask(paths[i % paths.length]!, { headers: { "cf-connecting-ip": client } })).status;
    for (let i = 0; i < 200; i += 1) {
      if (i > 0 && i % 60 === 0) {
        expect(await visit(i + 200)).toBe(429);
        vi.setSystemTime(Date.now() + 60_000);
      }
      expect(await visit(i)).toBe(410);
    }
    expect(await visit(200)).toBe(429);
    expect(await visit(201, "2001:db8:1:3::1")).toBe(410);
    expect(await visit(202, "127.0.0.1")).toBe(410);
    vi.setSystemTime(Date.now() + 24 * 60 * 60_000);
    expect(await visit(203)).toBe(410);
  });

  it("#5324: the sockets of one address count together in every instance, and one too many reaches no room", async () => {
    const asked = new Map<string, number>();
    env.SOCKETS = {
      limit: async ({ key }) => {
        asked.set(key, (asked.get(key) ?? 0) + 1);
        return { success: asked.get(key)! <= SOCKETS_A_MINUTE };
      },
    };
    const open = (client: string) =>
      ask(chatEnginePath(engineKey().id), {
        headers: { upgrade: "websocket", "cf-connecting-ip": client },
      });
    for (let i = 0; i < SOCKETS_A_MINUTE; i += 1)
      expect((await open(`2001:db8:1:2:${i}::1`)).status).not.toBe(429);
    // Another instance of the Worker, with nothing in its own memory.
    vi.resetModules();
    started = await import("../src/worker.ts");
    expect((await open("2001:db8:1:2:ffff::1")).status).toBe(429);
    expect((await open("2001:db8:1:3::1")).status).not.toBe(429);
    expect([...asked.keys()]).toEqual(["2001:db8:1:2", "2001:db8:1:3"]);
    expect(engines.objects.size).toBe(SOCKETS_A_MINUTE + 1);
  });

  it.each(["wrangler.jsonc", "page/wrangler.jsonc"])(
    "#5896: nothing of a person's request is logged in any environment of %s",
    (file) => {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
      const { config, error } = ts.parseConfigFileTextToJson(file, source);
      expect(error).toBeUndefined();
      const settings = config as { env?: Record<string, object> };
      for (const [name, scope] of [
        ["default", settings],
        ...Object.entries(settings.env ?? {}),
      ] as const) {
        expect(scope, name).not.toHaveProperty("logpush");
        expect(scope, name).not.toHaveProperty("tail_consumers");
        if ("observability" in scope) {
          expect(scope.observability, name).toMatchObject({ enabled: false });
          expect(scope.observability, name).not.toHaveProperty("logs.enabled", true);
          expect(scope.observability, name).not.toHaveProperty("traces.enabled", true);
        }
      }
    },
  );

  it("#5324: the settings Cloudflare gets name the same limit, and the page in front hands on what came as it came", async () => {
    const at = (name: string) => new URL(`../${name}`, import.meta.url);
    const settings = readFileSync(at("wrangler.jsonc"), "utf8");
    expect(/"name": "SOCKETS",.+"limit": (\d+), "period": 60 /.exec(settings)?.[1]).toBe(
      String(SOCKETS_A_MINUTE),
    );
    const name = /"name": "([\w-]+)"/.exec(settings)![1]!;
    expect(readFileSync(at("page/wrangler.jsonc"), "utf8")).toContain(`"service": "${name}"`);
    const { default: page } = (await import(at("page/public/_worker.js").href)) as {
      default: { fetch(request: Request, env: object): Response };
    };
    const request = new Request(`${ORIGIN}/slack/events`, { method: "POST", body: "as sent" });
    const said = new Response("as answered");
    const heard: Request[] = [];
    const service = { fetch: (given: Request) => (heard.push(given), said) };
    expect(page.fetch(request, { SERVICE: service })).toBe(said);
    expect(heard[0]).toBe(request);
  });

  it("#5324: the closed page hands on nothing, and the service answers at its own address alone", async () => {
    const at = new URL("../page/closed/_worker.js", import.meta.url).href;
    const { default: closed } = (await import(at)) as {
      default: { fetch(request: Request, env: { SERVICE: { fetch(): Response } }): Response };
    };
    let handedOn = 0;
    const SERVICE = { fetch: () => (handedOn++, new Response(null)) };
    expect(closed.fetch(new Request(ORIGIN), { SERVICE }).status).toBe(503);
    expect(handedOn).toBe(0);

    const own = engineKey();
    const { path, init } = slackRequest(
      "/slack/events",
      { type: "url_verification", challenge: "hello" },
      Date.now(),
    );
    const upgrade = { headers: { upgrade: "websocket" } };
    const there = (origin: string, to: string, given: RequestInit) =>
      started.default.fetch(new Request(`${origin}${to}`, given), env, context);
    const older = "https://85c018e8.chat.example.com";
    expect((await there(older, path, init)).status).toBe(404);
    expect((await there(older, chatEnginePath(own.id), upgrade)).status).toBe(404);
    expect(engines.objects.size).toBe(0);
    expect((await there(ORIGIN, path, init)).status).toBe(200);
    expect((await there(ORIGIN, chatEnginePath(own.id), upgrade)).status).toBe(200);
    expect(engines.objects.size).toBe(1);
  });

  it("#4187: a command on Discord from someone with no link is answered and leaves nothing", async () => {
    const { path, init } = discord.request(
      "/discord/interactions",
      {
        id: "700000000000000001",
        application_id: APP,
        type: 2,
        token: "canary-token",
        channel_id: "600000000000000001",
        user: { id: "800000000000000001", username: "canary-name" },
        data: { type: 1, name: "ask", options: [{ type: 3, name: "question", value: "hi" }] },
      },
      Date.now(),
    );
    const answer = (await (await ask(path, init)).json()) as { data: { content: string } };
    expect(answer.data.content).toBe(LINES.notLinked());
    await installations.settled();
    expect(installations.objects.get("discord:800000000000000001")!.values.size).toBe(0);
  });

  it("#4187: a direct message goes from the listener to its person's room, and the answer back", async () => {
    const { frames, say } = await listens();
    const [user, channel] = ["800000000000000001", "610000000000000001"];
    const message = { id: "1", user, channel, server: null, text: "hello", files: [] };
    await say({ t: "heard", message });
    expect(frames()).toContainEqual({ t: "taken", id: "1" });
    await vi.waitFor(() => expect(frames().some(({ t }) => t === "call")).toBe(true));
    const asked = frames().find((frame) => frame.t === "call")!;
    expect(asked).toMatchObject({ call: { call: "post", channel, content: LINES.notLinked() } });
    await say({ t: "answer", id: asked.id, answer: { ok: true, value: { id: "2" } } });
    await installations.settled();
    // Neither object has kept a word of it.
    expect([...installations.objects.keys()]).toEqual([`discord:${user}`]);
    for (const { objects } of [installations, listeners])
      for (const { values, alarm } of objects.values())
        expect([values.size, alarm]).toEqual([0, null]);
  });

  describe("a listener's connection that the host hands on to a changed service", () => {
    const [user, channel] = ["800000000000000001", "610000000000000001"];
    const ids = { id: "1", user, channel, server: null };
    const other = generateKeyPairSync("ed25519");
    type Listens = Awaited<ReturnType<typeof listens>>;
    /** What it signed for, as the host keeps it with the socket. */
    const signed = ({ socket }: Listens, change: (listener: string) => string | undefined) => {
      const kept = socket.deserializeAttachment() as { state: { listener?: string } };
      const listener = change(kept.state.listener!);
      const { listener: _, ...state } = kept.state;
      socket.serializeAttachment({ ...kept, state: { ...state, ...(listener && { listener }) } });
    };
    const changes: [string, (at: Listens) => void][] = [
      [
        "names another key",
        () => void (env.DISCORD_LISTENER_KEY = other.publicKey.export({ format: "jwk" }).x!),
      ],
      ["names no key", () => void delete env.DISCORD_LISTENER_KEY],
      ["is at another address", () => void (env.CHAT_ORIGIN = "https://other.example.com")],
      ["speaks another version", (at) => signed(at, (one) => one.replace(/ \d+ /, " 1 "))],
      ["kept no word of what it signed for", (at) => signed(at, () => undefined)],
    ];
    const post = async () => {
      const call = { call: "post", channel, content: "canary-answer" };
      const init = {
        method: "POST",
        headers: { "x-clawtrate-room": "listener" },
        body: JSON.stringify({ name: "call", given: [call] }),
      };
      const answer = await listeners.one("listener").fetch(new Request("https://room/call", init));
      return ((await answer.json()) as { value: unknown }).value;
    };

    it.each(changes)("#6435: isn't heard any more when that %s", async (_, change) => {
      for (const t of ["heard", "deleted"]) {
        const at = await listens();
        const { DISCORD_LISTENER_KEY, CHAT_ORIGIN } = env;
        change(at);
        await at.say({
          t,
          message: { ...ids, ...(t === "heard" && { text: "hello", files: [] }) },
        });
        expect(at.socket.code).toBe(4401);
        expect(at.frames().at(-1)).toEqual({ t: "ready" });
        Object.assign(env, { DISCORD_LISTENER_KEY, CHAT_ORIGIN });
        listeners.rest();
      }
      expect(installations.objects.size).toBe(0);
    });

    it.each(changes)("#6435: is asked to post nothing when that %s", async (_, change) => {
      const at = await listens();
      change(at);
      expect(await post()).toEqual({ ok: false, why: "slow-down" });
      expect(at.socket.code).toBe(4401);
      expect(at.frames().at(-1)).toEqual({ t: "ready" });
    });

    it("#6435: goes on when nothing changed, and one with the new key is let in beside an old one", async () => {
      const first = await listens();
      const posted = post();
      await vi.waitFor(() => expect(first.frames().at(-1)).toMatchObject({ t: "call" }));
      const asked = first.frames().at(-1) as Extract<ToListener, { t: "call" }>;
      await first.say({ t: "answer", id: asked.id, answer: { ok: true, value: { id: "2" } } });
      expect(await posted).toMatchObject({ ok: true });
      env.DISCORD_LISTENER_KEY = other.publicKey.export({ format: "jwk" }).x!;
      listeners.rest();
      const second = await listens(other);
      // Not told that another took its place: with the right key it may come back.
      expect(first.socket.code).toBe(4401);
      await second.say({ t: "deleted", message: ids });
      expect(second.frames().at(-1)).toEqual({ t: "taken", id: "deleted-1" });
      // The old one's end, heard later, costs the new one no answer.
      const next = post();
      await vi.waitFor(() => expect(second.frames().at(-1)).toMatchObject({ t: "call" }));
      await listeners.one("listener").webSocketClose(first.socket);
      const { id } = second.frames().at(-1) as Extract<ToListener, { t: "call" }>;
      await second.say({ t: "answer", id, answer: { ok: true, value: { id: "3" } } });
      expect(await next).toMatchObject({ ok: true });
    });
  });

  it("#4187: what everybody uses comes together in one room, against the host's own allowance", async () => {
    env.CHAT_DAY_REQUESTS = "60";
    const use = async (times: number) => {
      for (let i = 0; i < times; i += 1) await ask("/nowhere");
      await Promise.all(waited);
      const init = { method: "POST", body: JSON.stringify({ name: "full", given: [] }) };
      const answer = await days.one("day").fetch(new Request("https://room/call", init));
      return ((await answer.json()) as { value: boolean }).value;
    };
    expect(await use(30)).toBe(false);
    const { worker: asked } = days.objects.get("day")!.values.get("today") as { worker: number };
    expect(Math.abs(asked - 30)).toBeLessThan(1);
    expect(await use(30)).toBe(true);
  });

  it("#4187: what the listener hears and is asked to post counts for everybody's day", async () => {
    env.CHAT_DAY_REQUESTS = "10000";
    const { frames, say } = await listens();
    const calls = () => frames().filter((frame) => frame.t === "call");
    const message = { user: "800000000000000001", channel: "610000000000000001", server: null };
    for (let one = 1; one <= 40; one += 1) {
      await say({ t: "heard", message: { ...message, id: `${one}`, text: "hello", files: [] } });
      await vi.waitFor(() => expect(calls()).toHaveLength(one));
      await say({ t: "answer", id: calls().at(-1)!.id, answer: { ok: true, value: { id: "2" } } });
    }
    for (const { settled } of [installations, listeners]) await settled();
    const { rooms } = days.objects.get("day")!.values.get("today") as { rooms: number };
    // For each: its person's room, the listener's and two frames. They are told ten at a time.
    expect(rooms).toBeGreaterThan(70);
    expect(rooms).toBeLessThan(110);
  });

  it("#5847: the time an engine's room is awake counts for everybody's day, also for one that never signs in", async () => {
    vi.useFakeTimers();
    env.CHAT_DAY_REQUESTS = "1000";
    const upgrade = { headers: { upgrade: "websocket" } };
    for (let i = 0; i < 3; i += 1) await ask(chatEnginePath(engineKey().id), upgrade);
    // Each is closed after ten seconds. Nothing else happens there.
    await vi.advanceTimersByTimeAsync(20_000);
    await engines.settled();
    for (const { sockets } of engines.objects.values()) expect(sockets[0]!.closed).toBe(true);
    const { awake } = days.objects.get("day")!.values.get("today") as { awake: number };
    expect(Math.abs(awake - 30)).toBeLessThan(2);
  });

  it("#5847: the time a room works after its alarm counts for everybody's day", async () => {
    vi.useFakeTimers();
    env.CHAT_DAY_REQUESTS = "1000";
    const { EngineRoom } = await import("../src/engine-room.ts");
    vi.spyOn(EngineRoom.prototype, "wake").mockImplementation(
      () => new Promise((done) => setTimeout(done, 40_000)),
    );
    const { id } = engineKey();
    const room = engines.one(id);
    engines.objects.get(id)!.values.set("room", id);
    const woken = room.alarm();
    await vi.advanceTimersByTimeAsync(40_000);
    await woken;
    await engines.settled();
    const { awake } = days.objects.get("day")!.values.get("today") as { awake: number };
    expect(Math.abs(awake - 40)).toBeLessThan(2);
  });

  it("#4187: a service without all its settings isn't offered", async () => {
    const { SLACK_SIGNING_SECRET: _, ...rest } = env;
    const { path, init } = slackRequest("/slack/events", { type: "url_verification" }, Date.now());
    const answer = await started.default.fetch(
      new Request(`${ORIGIN}${path}`, init),
      rest,
      context,
    );
    expect(answer.status).toBe(401);
  });

  it("#4187: a bot may read its linked channel only where the setting says so", async () => {
    for (const [setting, reads] of [
      [undefined, undefined],
      ["off", undefined],
      ["true", undefined],
      ["on", true],
    ] as const) {
      vi.resetModules();
      started = await import("../src/worker.ts");
      if (setting !== undefined) env.SLACK_READ_CHANNEL = setting;
      engines.rest();
      const own = engineKey();
      await ask(chatEnginePath(own.id), { headers: { upgrade: "websocket" } });
      const [socket] = engines.objects.get(own.id)!.sockets;
      const [hello] = socket!.frames;
      if (hello?.t !== "hello") throw new Error("The service speaks first.");
      const signature = sign(null, Buffer.from(chatSignInText(hello)), own.privateKey);
      const frame = { t: "engine", protocol: hello.protocol, key: own.key };
      const said = JSON.stringify({ ...frame, signature: signature.toString("base64url") });
      await engines.one(own.id).webSocketMessage(socket!, said);
      const ready = socket!.frames.at(-1) as { t: string; reads?: true };
      expect([ready.t, ready.reads], setting).toEqual(["ready", reads]);
    }
  });

  it("#4187: nothing it runs needs Node", () => {
    const folder = join(import.meta.dirname, "../src");
    const listener = ["listener-room.ts", "mentions.ts", "protocol.ts"];
    for (const file of [
      ...readdirSync(folder).filter((name) => name.endsWith(".ts")),
      ...listener.map((name) => join("listener", name)),
    ]) {
      const text = readFileSync(join(folder, file), "utf8");
      expect(text, file).not.toMatch(/from "node:|\bBuffer\b|\bprocess\b/);
    }
  });
});
