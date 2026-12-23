// A small stand-in of the channel service (#4187), true to `@clawtrate/core/chat-service`: it signs
// an engine in, links, delivers and posts. A test can have it cut, repeat, delay, reorder and lie.
// And an engine to stand it before: a whole one, on a scripted agent and a clock a test can move.
import {
  CHAT_FRAME_MAX_BYTES,
  chatEngineId,
  chatFileText,
  chatEnginePath,
  chatSignInText,
  type ChatAnswer,
  type ChatCall,
  type ChatDelivery,
  type ChatEnded,
  type ChatFileSend,
  type ChatGot,
  type ChatSend,
  type ChatSendOutcome,
  type ChatServicePlace,
} from "@clawtrate/core/chat-service";
import {
  ScriptedAgent,
  type AgentAdapter,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, onTestFinished, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import type { ChatServiceConfig } from "../src/chat/service-config.ts";
import { startEngine, type ServerClock } from "../src/index.ts";
import type { Snapshot } from "../src/types.ts";
import type { ServiceWaiting, ShellServiceLinks } from "../src/wire/frames.ts";
import { ENGINE_PROTOCOL } from "../src/wire/frames.ts";
import { connect, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** Waits for what a test expects of the other side, less than a test's own time so it says what. */
export const soon = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: 12_000, interval: 5 });

export const DIRECT: ChatServicePlace = {
  service: "slack",
  installationId: "slack:W1",
  workspaceId: "W1",
  placeId: "U1",
  senderId: "U1",
  audience: "private",
};
export const CHANNEL: ChatServicePlace = { ...DIRECT, placeId: "C1", audience: "shared" };

/** A person's own conversation on Discord goes by their own id, and by the server it began in. */
export const DISCORD_DIRECT: ChatServicePlace = {
  service: "discord",
  installationId: "discord:100000000000000001",
  workspaceId: "200000000000000002",
  placeId: "100000000000000001",
  senderId: "100000000000000001",
  audience: "private",
};
export const DISCORD_CHANNEL: ChatServicePlace = {
  ...DISCORD_DIRECT,
  placeId: "300000000000000003",
  audience: "shared",
};

/** Discord as far as an engine can tell: what it signs, with a key made for the test. */
export function discord() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  let made = 0;
  const signed = (body: string) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString("hex");
    return { body, signature, timestamp };
  };
  return {
    key: raw.toString("hex"),
    signed,
    /** A command or a press as it comes from the service, for the link's own person. */
    interaction(over: Record<string, unknown> = {}, at = Date.now()) {
      const id = String((BigInt(at - 1_420_070_400_000) << 22n) + BigInt(++made));
      const token = `token-${made}`;
      const body = JSON.stringify({
        id,
        token,
        type: 2,
        channel_id: DISCORD_CHANNEL.placeId,
        guild_id: DISCORD_CHANNEL.workspaceId,
        member: { user: { id: DISCORD_CHANNEL.senderId } },
        data: { name: "ask", options: [{ name: "question", value: "Is the light on?" }] },
        ...over,
      });
      return {
        eventId: id,
        threadId: id,
        reply: { token, until: at + 15 * 60_000 },
        signed: signed(body),
      };
    },
  };
}

type Refusal = { refused: Extract<ChatAnswer, { ok: false }>["why"] };
type Fields<T> = T extends unknown ? Partial<Omit<T, "t" | "linkId">> : never;

export async function chatService() {
  const http = createServer((request, response) => {
    fileAsked(request, response).catch(() => response.destroy());
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: CHAT_FRAME_MAX_BYTES });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  let events = 0;
  let requests = 0;
  const s = {
    origin,
    /** Says no to every connection, as while it is away. */
    away: false,
    /** What it says first instead of the truth. */
    hello: {} as Record<string, unknown>,
    ready: {} as Record<string, unknown>,
    /** Every connection tried, and the engine ids that signed in, in order. */
    tried: 0,
    signedIn: [] as string[],
    socket: undefined as WebSocket | undefined,
    links: new Map<string, ChatServicePlace>(),
    faces: new Map<string, string>(),
    ended: [] as { linkId: string; why: ChatEnded }[],
    calls: [] as ChatCall[],
    gots: [] as ChatGot[],
    /** Each send in the order it came, and the ones it passed on: a `sendId` once, for ever. */
    sends: [] as ChatSend[],
    posted: [] as ChatSend[],
    consumed: new Map<string, ChatSendOutcome>(),
    /** What becomes of a send; `lost` cuts the line after Slack took it, `silent` never answers. */
    sending: (_send: ChatSend): ChatSendOutcome | "lost" | "silent" | Promise<ChatSendOutcome> => ({
      outcome: "posted",
    }),
    /** Refuses a call, or holds it until the promise ends. */
    calling: (_call: ChatCall): Refusal | undefined | Promise<undefined> => undefined,
    /** The places a finished sign-in may link. */
    places: [{ place: DIRECT, name: "" }] as { place: ChatServicePlace; name: string }[],
    frame: (frame: unknown) => s.socket?.send(JSON.stringify(frame)),
    cut: () => s.socket?.terminate(),
    /** Hands the engine one thing that happened in the link's place, and gives its event's id. */
    deliver(linkId: string, over: Fields<ChatDelivery> = {}): string {
      const eventId = (over.eventId as string | undefined) ?? `Ev${++events}`;
      const place = s.links.get(linkId) ?? DIRECT;
      s.frame({
        t: "event",
        ...place,
        linkId,
        eventId,
        sentAt: Date.now(),
        threadId: `100.${events}`,
        kind: "message",
        text: "Is the light on?",
        files: [],
        ...over,
      });
      return eventId;
    },
    got: (eventId: string) =>
      soon(() => {
        const got = s.gots.find((each) => each.eventId === eventId);
        if (got === undefined) throw new Error(`No word of ${eventId}.`);
        return got.result;
      }),
    /** The words posted for everyone in the place, in order. */
    texts: () => s.posted.flatMap(({ what }) => (what.as === "post" ? [what.text] : [])),
    cards: () => s.posted.flatMap(({ what }) => (what.as === "card" ? [what] : [])),
    /** A person's files by their id, and those an engine handed over, with what each was for. */
    files: new Map<string, string>(),
    handed: [] as { linkId: string; id: string; name: string; text: string; send?: ChatFileSend }[],
    /** How it answers a request for a file, or a file handed over, instead of taking it. */
    filing: (_method: string): number | undefined | Promise<undefined> => undefined,
  };

  const fileAsked = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { headers, method = "", url = "" } = request;
    const of = (name: string) => String(headers[`x-clawtrate-${name}`] ?? "");
    const pieces: Buffer[] = [];
    for await (const piece of request) pieces.push(piece as Buffer);
    const [, , linkId = "", fileId] = url.split("/");
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: of("key") },
      format: "jwk",
    });
    const said = chatFileText({
      origin,
      method: method as "GET" | "POST",
      path: url,
      at: Number(of("at")),
      name: of("name"),
      size: of("size"),
      send: of("send"),
    });
    const known = verify(null, Buffer.from(said), key, Buffer.from(of("signature"), "base64url"));
    if (!known || !s.links.has(linkId)) return void response.writeHead(401).end();
    const refused = await s.filing(method);
    if (refused !== undefined) return void response.writeHead(refused).end();
    if (method === "GET") {
      const bytes = s.files.get(fileId ?? "");
      return void response.writeHead(bytes === undefined ? 404 : 200).end(bytes);
    }
    const text = Buffer.concat(pieces).toString();
    if (Buffer.byteLength(text) !== Number(of("size"))) return void response.writeHead(400).end();
    const id = `F-out-${s.handed.length + 1}`;
    const send = of("send") === "" ? undefined : (JSON.parse(of("send")) as ChatFileSend);
    s.handed.push({
      linkId,
      id,
      name: decodeURIComponent(of("name")),
      text,
      ...(send && { send }),
    });
    response.end(JSON.stringify(send ? { outcome: "posted" } : { id }));
  };

  const answer = async (socket: WebSocket, call: ChatCall): Promise<void> => {
    s.calls.push(call);
    const { id } = call;
    const say = (value: unknown) =>
      socket.readyState === socket.OPEN &&
      socket.send(JSON.stringify({ t: "answer", id, ok: true, value }));
    const refused = await s.calling(call);
    if (refused)
      return socket.send(JSON.stringify({ t: "answer", id, ok: false, why: refused.refused }));
    switch (call.kind) {
      case "start": {
        const request = `${s.signedIn.at(-1)}.r${++requests}`;
        return void say({ request, url: `${origin}/link/${request}`, until: Date.now() + 600_000 });
      }
      case "finish":
        if (call.code !== "good")
          return socket.send(JSON.stringify({ t: "answer", id, ok: false, why: "refused" }));
        return void say({ workspace: "Harbour", person: "", places: s.places });
      case "link": {
        const place = [...s.places.map((each) => each.place), CHANNEL, DISCORD_CHANNEL].find(
          (each) => each.placeId === call.placeId,
        )!;
        // The person's place goes to its newer link.
        for (const [linkId, each] of s.links)
          if (each.placeId === place.placeId) s.links.delete(linkId);
        s.links.set(call.linkId, place);
        s.faces.set(call.linkId, call.face.name);
        return void say(null);
      }
      case "face":
        s.faces.set(call.linkId, call.face.name);
        return void say(null);
      case "end":
        s.links.delete(call.linkId);
        return void say(null);
      case "cancel":
        return void say(null);
      case "send": {
        s.sends.push(call);
        const before = s.consumed.get(call.sendId);
        if (before) return void say(before);
        s.consumed.set(call.sendId, { outcome: "uncertain" });
        if (!s.links.has(call.linkId))
          return void say({ outcome: "failed", why: "not-linked" } satisfies ChatSendOutcome);
        const sent = await s.sending(call);
        if (sent === "lost" || sent === "silent") {
          s.posted.push(call);
          return void (sent === "lost" && socket.terminate());
        }
        if (sent.outcome === "posted") s.posted.push(call);
        s.consumed.set(call.sendId, sent);
        return void say(sent);
      }
    }
  };

  http.on("upgrade", (request, tcp, head) => {
    s.tried++;
    if (s.away) return tcp.destroy();
    wss.handleUpgrade(request, tcp, head, (socket) => {
      const nonce = randomBytes(24).toString("base64url");
      let engineId: string | undefined;
      socket.on("error", () => {});
      socket.send(JSON.stringify({ t: "hello", protocol: 1, origin, nonce, ...s.hello }));
      socket.on("message", (data) => {
        const frame = JSON.parse(String(data)) as Record<string, unknown>;
        if (engineId !== undefined) {
          if (frame.t === "got") return void s.gots.push(frame as unknown as ChatGot);
          return void answer(socket, frame as unknown as ChatCall);
        }
        const key = String(frame.key);
        const known = verify(
          null,
          Buffer.from(chatSignInText({ origin, nonce })),
          createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key }, format: "jwk" }),
          Buffer.from(String(frame.signature), "base64url"),
        );
        if (!known || request.url !== chatEnginePath(chatEngineId(key)!)) return socket.terminate();
        engineId = chatEngineId(key)!;
        s.signedIn.push(engineId);
        s.socket = socket;
        const { ended } = s;
        s.ended = [];
        const links = [...s.links.keys()];
        socket.send(JSON.stringify({ t: "ready", engineId, links, ended, ...s.ready }));
      });
    });
  });
  onTestFinished(() => {
    for (const each of wss.clients) each.terminate();
    http.closeAllConnections();
    http.close();
  });
  return s;
}

export type ChatStandIn = Awaited<ReturnType<typeof chatService>>;

/** The real time and timers, and any step ahead of them a test takes. */
export function steppedClock(): ServerClock & { advance(ms: number): void } {
  let ahead = 0;
  const timers = new Set<{ at: number; fire: () => void }>();
  const now = () => Date.now() + ahead;
  return {
    now,
    after(ms, fn) {
      const timer = {
        at: now() + ms,
        fire: () => {
          clearTimeout(real);
          if (timers.delete(timer)) fn();
        },
      };
      const real = setTimeout(timer.fire, Math.min(ms, 2 ** 31 - 1)).unref();
      timers.add(timer);
      return () => {
        clearTimeout(real);
        timers.delete(timer);
      };
    },
    advance(ms) {
      ahead += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at))
        if (timer.at <= now()) timer.fire();
    },
  };
}

/** A client's side of its socket: the newest shell it was sent, and what it asks. */
function talk(peer: Peer) {
  let shell: Frame = {};
  let ids = 0;
  const answers = new Map<string, (frame: Frame) => void>();
  void (async () => {
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "shell") shell = frame;
      else if (frame.t === "task.snapshot") answers.get(`task ${String(frame.taskId)}`)?.(frame);
      else if (typeof frame.id === "string") answers.get(frame.id)?.(frame);
    }
  })();
  peer.send({ t: "follow", stream: "shell" });
  return {
    shell: () => shell,
    /** The tasks made since, without the main one each bot has. */
    tasks: () =>
      (
        (shell.tasks ?? []) as { id: string; botId: string; title: string; isMain: boolean }[]
      ).filter(({ isMain }) => !isMain),
    /** A task as it is now. */
    snapshot: (taskId: string) =>
      new Promise<Pick<Snapshot, "messages" | "turns">>((resolve) => {
        answers.set(`task ${taskId}`, (frame) => resolve(frame as never));
        peer.send({ t: "follow", stream: "task", taskId });
        peer.send({ t: "unfollow", stream: "task", taskId });
      }),
    ask: (t: "call" | "command" | "read", kind: string, payload: object = {}) =>
      new Promise<Frame>((resolve) => {
        const id = `ask-${++ids}`;
        answers.set(id, resolve);
        peer.send({ t, id, kind, payload });
      }),
  };
}

/** A whole engine before the stand-in, with two ready bots, Maple and Cedar. */
export async function chatEngine(
  service: ChatStandIn,
  {
    home = tempDir("chat-service-"),
    clock = steppedClock(),
    config,
    pushUrl,
    answer = () => "The light is on.",
  }: {
    home?: string;
    clock?: ReturnType<typeof steppedClock>;
    config?: ChatServiceConfig | null;
    pushUrl?: string;
    answer?: (given: string) => string | readonly ScriptStep[];
  } = {},
) {
  const opened: OpenSessionInput[] = [];
  const agent: AgentAdapter = {
    kind: "codex",
    capabilities: () => ({
      ...new ScriptedAgent({ turns: [] }).capabilities(),
      answersOnly: true as const,
    }),
    async openSession(input) {
      opened.push(input);
      // Each turn's script is made as it starts, from what the turn is given.
      const turns: (readonly ScriptStep[])[] = [];
      const session = await new ScriptedAgent({
        turns,
        sessionId: `s${opened.length}`,
        clock: { sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()) },
      }).openSession(input);
      const start = session.startTurn.bind(session);
      return Object.assign(session, {
        startTurn: (given: Parameters<typeof start>[0]) => {
          const said = answer(JSON.stringify(given));
          turns.push(typeof said === "string" ? [{ type: "say", pieces: [said] }] : said);
          return start(given);
        },
      });
    },
  };
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", agent]]),
    env: {},
    clock,
    ...(pushUrl !== undefined && { pushUrl }),
    ...(config !== null && { chat: config ?? { origin: service.origin } }),
  });
  let closed = false;
  const close = async () => {
    if (!closed) await engine.close();
    closed = true;
  };
  onTestFinished(close);
  const { ask, shell, snapshot, tasks } = talk(await owner(engine.port));
  const call = async <T = null>(kind: string, payload: object = {}): Promise<T> => {
    const answered = await ask("call", `serviceLinks.${kind}`, payload);
    if (answered.ok !== true) throw new Error(String(answered.reason));
    return answered.value as T;
  };
  const f = {
    home,
    clock,
    engine,
    close,
    opened,
    ask,
    call,
    shell,
    snapshot,
    tasks,
    /** A phone paired with the owner's code, which nobody said is theirs. */
    async device() {
      const made = await ask("call", "device.code.create");
      const { code } = made.value as { code: string };
      const peer = await connect(engine.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
      const welcome = await peer.next();
      expect(welcome).toMatchObject({ t: "welcome" });
      return {
        ...talk(peer),
        deviceId: String((welcome.device as Frame).id),
        leave: () => peer.socket.close(),
      };
    },
    links: () => shell().serviceLinks as ShellServiceLinks | undefined,
    waiting: () => call<ServiceWaiting[]>("waiting"),
    /** Links the bot to `placeId`, step by step as a person does, and gives the link's id. */
    async link(placeId = DIRECT.placeId, botId = "maple", replaces: string | null = null) {
      const place = [CHANNEL, DISCORD_DIRECT, DISCORD_CHANNEL].find(
        (each) => each.placeId === placeId,
      );
      const { request } = await call<{ request: string; url: string }>("start", {
        service: place?.service ?? "slack",
      });
      if (place?.service === "discord") service.places = [{ place: DISCORD_DIRECT, name: "" }];
      await call("finish", { request, code: "good" });
      if (place?.audience === "shared")
        service.frame({ t: "place", request, place, name: "#boats", at: Date.now() });
      await soon(() => expect(f.links()?.linking).toMatchObject({ step: "confirm", placeId }));
      const made = await call<{ linkId: string }>("confirm", { request, placeId, botId, replaces });
      return made.linkId;
    },
  };
  await soon(() => expect(shell().t).toBe("shell"));
  const made = (shell().bots as unknown[] | undefined) ?? [];
  if (made.length === 0)
    for (const name of ["Maple", "Cedar"])
      await ask("command", "bot.create", { name, job: `Is ${name}.`, agent: "codex" });
  await soon(() =>
    expect((shell().bots as { status: string }[]).map((bot) => bot.status)).toEqual([
      "ready",
      "ready",
    ]),
  );
  return f;
}
