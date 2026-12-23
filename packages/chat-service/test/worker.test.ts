import { sign } from "node:crypto";
import { chatEnginePath, chatSignInText, type ChatFromService } from "@clawtrate/core";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ObjectNamespace, ObjectState, WorkerSocket } from "../src/cloudflare.ts";
import worker, { EngineObject, InstallationObject, type Env } from "../src/worker.ts";
import { createSlackStandIn, engineKey, SIGNING_SECRET, slackRequest } from "./stand-ins.ts";

const ORIGIN = "https://chat.example.com";

/** A socket as an object sees it. What it sends is kept for the test to read. */
class Socket implements WorkerSocket {
  readonly frames: ChatFromService[] = [];
  closed = false;
  #kept: unknown = null;
  send(text: string) {
    this.frames.push(JSON.parse(text) as ChatFromService);
  }
  close() {
    this.closed = true;
  }
  serializeAttachment(value: unknown) {
    this.#kept = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.#kept);
  }
}

type RoomObject = EngineObject | InstallationObject;
/** One class of objects: each has its own store and sockets, which outlive the object. */
function namespace(make: (state: ObjectState) => RoomObject) {
  const objects = new Map<
    string,
    { state: ObjectState; sockets: Socket[]; alarm: number | null }
  >();
  const awake = new Map<string, RoomObject>();
  const working: Promise<unknown>[] = [];
  const one = (name: string): RoomObject => {
    let kept = objects.get(name);
    if (!kept) {
      const values = new Map<string, unknown>();
      const sockets: Socket[] = [];
      const made: { state: ObjectState; sockets: Socket[]; alarm: number | null } = {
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
          },
          waitUntil: (work) => void working.push(work),
          acceptWebSocket: (socket) => void sockets.push(socket as Socket),
          getWebSockets: () => sockets.filter((socket) => !socket.closed),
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
let env: Env;
let engines: ReturnType<typeof namespace>;
let installations: ReturnType<typeof namespace>;
beforeEach(() => {
  slack = createSlackStandIn();
  engines = namespace((state) => new EngineObject(state, env));
  installations = namespace((state) => new InstallationObject(state, env));
  env = {
    CHAT_ORIGIN: ORIGIN,
    CHAT_SEAL_KEY: Buffer.alloc(32, 7).toString("base64url"),
    SLACK_CLIENT_ID: "stand-in-client",
    SLACK_CLIENT_SECRET: "stand-in-client-secret",
    SLACK_SIGNING_SECRET: SIGNING_SECRET,
    ENGINES: engines.stub,
    INSTALLATIONS: installations.stub,
  };
  vi.stubGlobal("fetch", slack.fetch);
  vi.stubGlobal("WebSocketPair", function (this: Record<number, Socket>) {
    this[0] = new Socket();
    this[1] = new Socket();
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
afterEach(() => vi.unstubAllGlobals());

const ask = (path: string, init: RequestInit = {}) =>
  worker.fetch(new Request(`${ORIGIN}${path}`, init), env);

describe("the service on Cloudflare", () => {
  it("#4187: links, rests, wakes for a message and brings the answer back", async () => {
    const own = engineKey();
    expect((await ask(chatEnginePath(own.id))).status).toBe(426);
    await ask(chatEnginePath(own.id), { headers: { upgrade: "websocket" } });
    const [socket] = engines.objects.get(own.id)!.sockets;
    const say = (frame: object) =>
      (engines.one(own.id) as EngineObject).webSocketMessage(socket!, JSON.stringify(frame));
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
    slack.codes.set("code-1", { team: "T0", name: "Team", user: "U0ANA", token: "xoxb-1" });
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
    engines.rest();
    installations.rest();

    const event = {
      type: "message",
      channel_type: "im",
      channel: "D0ANA",
      user: "U0ANA",
      text: "hello",
      ts: "1700000001.000100",
    };
    slack.joined.add(event.channel);
    const { path, init } = slackRequest(
      "/slack/events",
      { team_id: "T0", event_id: "Ev1", event_time: Date.now() / 1000, event },
      Date.now(),
    );
    expect((await ask(path, init)).status).toBe(200);
    await vi.waitFor(() => expect(socket!.frames.at(-1)).toMatchObject({ text: "hello" }));
    await say({ t: "got", linkId: "link-1", eventId: "Ev1", result: "running" });
    await installations.settled();
    expect(slack.of("agents.sessions.setStatus")).toHaveLength(1);
    engines.rest();
    installations.rest();
    const what = { as: "post", text: "hi" };
    const send = {
      kind: "send",
      sendId: "s1",
      linkId: "link-1",
      threadId: event.ts,
      at: Date.now(),
    };
    expect(await call({ ...send, what })).toEqual({ outcome: "posted" });
    expect(await call({ ...send, what })).toEqual({ outcome: "posted" });
    expect(slack.of("chat.postMessage")).toHaveLength(1);
    // Both objects have a time to wake at, for what they keep only for a while.
    expect(engines.objects.get(own.id)!.alarm).toBeGreaterThan(Date.now());
    expect(installations.objects.get("slack:T0")!.alarm).toBeGreaterThan(Date.now());
  });

  it("#4187: a service without all its settings isn't offered", async () => {
    const { SLACK_SIGNING_SECRET: _, ...rest } = env;
    const { path, init } = slackRequest("/slack/events", { type: "url_verification" }, Date.now());
    const { default: fresh } = await import("../src/worker.ts?without" as "../src/worker.ts");
    const answer = await fresh.fetch(new Request(`${ORIGIN}${path}`, init), rest);
    expect(answer.status).toBe(401);
  });

  it("#4187: nothing it runs needs Node", () => {
    const folder = join(import.meta.dirname, "../src");
    for (const file of readdirSync(folder)) {
      const text = readFileSync(join(folder, file), "utf8");
      expect(text, file).not.toMatch(/from "node:|\bBuffer\b|\bprocess\b/);
    }
  });
});
