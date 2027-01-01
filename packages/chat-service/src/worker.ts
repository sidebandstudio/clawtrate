// The service on Cloudflare: a Worker in front of one Durable Object for each room. An engine's
// socket stays open while its object rests, and everything an object must remember then is in its
// store or with the socket.
import type {
  ObjectNamespace,
  ObjectState,
  ObjectStorage,
  RateLimit,
  WorkerSocket,
} from "./cloudflare.ts";
import { createSeal } from "./crypto.ts";
import {
  Awake,
  createHandler,
  createInstallationRoom,
  createSocketLimit,
  DAY_REQUESTS,
  DayMeter,
  DayRoom,
  EngineRoom,
  engineIdOf,
  ListenerRoom,
  networkOf,
  type DayPort,
  type EnginePort,
  type Handler,
  type InstallationPort,
  type Kept,
  type ListenerPort,
  type Parts,
  type RoomHost,
  type RoomSocket,
  type SocketState,
} from "./handler.ts";
import { LISTENER_PATH, PING, PONG } from "./listener/protocol.ts";
import type { CallAnswer } from "./slack.ts";
import { SlackRoom } from "./slack-room.ts";

/** The host's settings, by name. Only the host holds a value. */
export interface Env {
  CHAT_ORIGIN: string;
  CHAT_SEAL_KEY: string;
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  SLACK_SIGNING_SECRET?: string;
  /** `on`: a bot may read its linked channel, where its person lets it. Anything else is off. */
  SLACK_READ_CHANNEL?: string;
  DISCORD_APPLICATION_ID?: string;
  DISCORD_PUBLIC_KEY?: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_LISTENER_KEY?: string;
  /** What the host allows in a day, when that isn't the free plan's. */
  CHAT_DAY_REQUESTS?: string;
  DAYS: ObjectNamespace;
  ENGINES: ObjectNamespace;
  INSTALLATIONS: ObjectNamespace;
  LISTENER: ObjectNamespace;
  /** The sockets of one address in a minute, over all instances of this Worker in a data center. */
  SOCKETS: RateLimit;
}

const ROOM = "x-clawtrate-room";
const FILE = "x-clawtrate-file";
/** The listener's one room. */
const LISTENER = "listener";
const DAY_CALLS = ["full", "report"] as const satisfies (keyof DayPort)[];
const ENGINE_CALLS = [
  "beginFileSend",
  "deliver",
  "endFileSend",
  "ended",
  "fileOf",
  "openLink",
  "placeSeen",
  "readOver",
  "returned",
  "revoked",
  "takeBack",
  "unrevoked",
] as const satisfies (keyof EnginePort)[];
const LISTENER_CALLS = ["call"] as const satisfies (keyof ListenerPort)[];
const INSTALLATION_CALLS = [
  "away",
  "discordDeleted",
  "discordFile",
  "discordHeard",
  "discordInteraction",
  "end",
  "face",
  "fileArrived",
  "fileSource",
  "fileTarget",
  "gone",
  "heardFile",
  "heardFileSent",
  "held",
  "install",
  "hold",
  "link",
  "read",
  "readOff",
  "readOn",
  "release",
  "removed",
  "send",
  "slackAction",
  "slackEvent",
] as const satisfies (keyof InstallationPort)[];

const requestsOf = (env: Env): number => Number(env.CHAT_DAY_REQUESTS) || DAY_REQUESTS;
let counting: DayMeter | undefined;
/** This instance's own count. Made at its first request: before one it may make nothing random. */
const meterOf = (env: Env): DayMeter =>
  (counting ??= new DayMeter(
    requestsOf(env),
    Date.now,
    // It counts itself what telling costs.
    far<DayPort>(env.DAYS, "day", DAY_CALLS, () => {}),
  ));

/** A room of another object. Its calls go as JSON: only the Worker and the objects can make one. */
function far<T extends object>(
  rooms: ObjectNamespace,
  id: string,
  calls: readonly string[],
  count: () => void,
): T {
  const call =
    (name: string) =>
    async (...given: unknown[]) => {
      count();
      const answer = await rooms.get(rooms.idFromName(id)).fetch("https://room/call", {
        method: "POST",
        headers: { [ROOM]: id },
        body: JSON.stringify({ name, given }),
      });
      if (answer.status !== 200) throw new Error("A room didn't answer.");
      return ((await answer.json()) as { value?: unknown }).value;
    };
  return Object.fromEntries(calls.map((name) => [name, call(name)])) as T;
}
/** The listener's room. A file goes to it as a stream, beside its own few words. */
function listenerOf(rooms: ObjectNamespace, count: () => void): ListenerPort {
  return {
    ...far<Pick<ListenerPort, "call">>(rooms, LISTENER, LISTENER_CALLS, count),
    async file(given, body) {
      count();
      const answer = await rooms.get(rooms.idFromName(LISTENER)).fetch("https://room/file", {
        method: "POST",
        headers: { [ROOM]: LISTENER, [FILE]: encodeURIComponent(JSON.stringify(given)) },
        body,
        duplex: "half",
      } as RequestInit);
      if (answer.status !== 200) throw new Error("A room didn't answer.");
      return (await answer.json()) as CallAnswer;
    },
  };
}
async function answerCall(room: object, calls: readonly string[], request: Request) {
  const { name, given } = (await request.json()) as { name: string; given: unknown[] };
  if (!calls.includes(name)) return new Response(null, { status: 404 });
  const work = (room as Record<string, (...given: unknown[]) => Promise<unknown>>)[name]!(...given);
  return Response.json({ value: await work });
}

function partsOf(env: Env): Parts {
  const {
    SLACK_CLIENT_ID: clientId,
    SLACK_CLIENT_SECRET: clientSecret,
    SLACK_SIGNING_SECRET: signingSecret,
    SLACK_READ_CHANNEL: readChannel,
    DISCORD_APPLICATION_ID: applicationId,
    DISCORD_PUBLIC_KEY: publicKey,
    DISCORD_CLIENT_SECRET: discordSecret,
    DISCORD_LISTENER_KEY: listenerKey,
  } = env;
  const day = meterOf(env);
  const count = () => day.count("rooms");
  return {
    day,
    settings: {
      origin: new URL(env.CHAT_ORIGIN).origin,
      ...(clientId && clientSecret && signingSecret
        ? {
            slack: {
              clientId,
              clientSecret,
              signingSecret,
              ...(readChannel === "on" && { reads: true as const }),
            },
          }
        : {}),
      ...(applicationId && publicKey && discordSecret
        ? {
            discord: {
              applicationId,
              publicKey,
              clientSecret: discordSecret,
              ...(listenerKey && { listenerKey }),
            },
          }
        : {}),
    },
    seal: createSeal(env.CHAT_SEAL_KEY),
    // The runtime's own `fetch` refuses to be called as a method of anything.
    fetch: (input, init) => fetch(input, init),
    now: Date.now,
    log: (line) => console.log(line),
    engine: (id) => far<EnginePort>(env.ENGINES, id, ENGINE_CALLS, count),
    installation: (id) => far<InstallationPort>(env.INSTALLATIONS, id, INSTALLATION_CALLS, count),
    listener: listenerOf(env.LISTENER, count),
  };
}

/** The room's name goes in with the first thing it keeps: a room that keeps nothing leaves nothing. */
const keptIn = (storage: ObjectStorage, id: string): Kept => ({
  get: <T>(key: string) => storage.kv.get(key) as T | undefined,
  put: (key, value) => {
    if (storage.kv.get("room") === undefined) storage.kv.put("room", id);
    storage.kv.put(key, value);
  },
  delete: (key) => void storage.kv.delete(key),
  list: <T>(prefix: string) => [...storage.kv.list({ prefix })] as [string, T][],
  wakeAt: (time) => void storage.setAlarm(time),
});

/** An object knows its room from its first request, and from its store when it wakes by itself. */
abstract class RoomObject<Room extends { wake(): Promise<void> }> {
  protected readonly state: ObjectState;
  readonly #env: Env;
  protected readonly awake: Awake;
  #room: Room | undefined;

  constructor(state: ObjectState, env: Env) {
    this.state = state;
    this.#env = env;
    // Told here too: after a timer nothing else may come for a long time.
    this.awake = new Awake(Date.now, (seconds) => {
      meterOf(env).count("awake", seconds);
      this.tally(0);
    });
  }

  protected abstract make(id: string, parts: Parts, host: RoomHost): Room;

  protected room(given?: string | null): Room | undefined {
    if (this.#room) return this.#room;
    const { storage } = this.state;
    const id = given ?? (storage.kv.get("room") as string | undefined);
    if (!id) return undefined;
    const kept = meterOf(this.#env).counted(keptIn(storage, id));
    const background = (work: Promise<unknown>) =>
      this.state.waitUntil(
        this.awake
          .during(() => work)
          .catch(() => console.log("Work failed."))
          .finally(() => this.tally(0)),
      );
    const after: RoomHost["after"] = (ms, then) => this.awake.after(ms, then);
    this.#room = this.make(id, partsOf(this.#env), { kept, background, after });
    return this.#room;
  }

  /**
   * After each thing it did: adds the requests nobody else counted, and tells the day's room once
   * there is enough.
   */
  protected tally(requests: number): void {
    const meter = meterOf(this.#env);
    meter.count("rooms", requests);
    const report = meter.report();
    if (report) this.state.waitUntil(report);
  }

  async alarm(): Promise<void> {
    await this.awake.during(() => this.room()?.wake());
    this.tally(1);
    const { storage } = this.state;
    for (const [key] of storage.kv.list({ prefix: "" })) if (key !== "room") return;
    await storage.deleteAll();
  }
}

/** What stays with a socket: whose room it is in, since the store may not know yet, and its state. */
const attached = (socket: WorkerSocket) =>
  socket.deserializeAttachment() as { room: string; state: SocketState } | null;

interface SocketRoom {
  wake(): Promise<void>;
  opened(socket: RoomSocket): void;
  message(socket: RoomSocket, data: unknown): Promise<void>;
  closed?(socket: RoomSocket): void;
}
/** An object at the far end of sockets, for the calls of other rooms too. */
abstract class SocketObject<Room extends SocketRoom> extends RoomObject<Room> {
  protected abstract readonly calls: readonly string[];
  /** One wrapper for each socket, so that a room can tell them apart. */
  readonly #sockets = new WeakMap<WorkerSocket, RoomSocket>();

  protected sockets(): RoomSocket[] {
    return this.state.getWebSockets().map((socket) => this.#wrap(socket));
  }
  #wrap(socket: WorkerSocket, room?: string): RoomSocket {
    let made = this.#sockets.get(socket);
    if (!made) {
      made = {
        get state() {
          return attached(socket)?.state ?? null;
        },
        set state(state) {
          socket.serializeAttachment({ room: attached(socket)?.room ?? room, state });
        },
        send: (data) => socket.send(data),
        close: (code, reason) => socket.close(code, reason),
      };
      this.#sockets.set(socket, made);
    }
    return made;
  }

  async fetch(request: Request): Promise<Response> {
    const id = request.headers.get(ROOM)!;
    const room = this.room(id)!;
    if (new URL(request.url).pathname !== "/socket") {
      const answer = await this.awake.during(() => answerCall(room, this.calls, request));
      this.tally(0);
      return answer;
    }
    const { WebSocketPair } = globalThis as unknown as {
      WebSocketPair: new () => Record<0 | 1, WorkerSocket>;
    };
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1]);
    room.opened(this.#wrap(pair[1], id));
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }
  async webSocketMessage(socket: WorkerSocket, data: unknown): Promise<void> {
    const room = this.room(attached(socket)?.room);
    await this.awake.during(() => room?.message(this.#wrap(socket), data));
    // Twenty of them count as one request.
    this.tally(1 / 20);
  }
  async webSocketClose(socket: WorkerSocket): Promise<void> {
    this.room(attached(socket)?.room)?.closed?.(this.#wrap(socket));
    socket.close();
  }
}

export class EngineObject extends SocketObject<EngineRoom> {
  protected readonly calls = ENGINE_CALLS;
  protected make(id: string, parts: Parts, host: RoomHost): EngineRoom {
    return new EngineRoom(id, parts, { ...host, sockets: () => this.sockets() });
  }
}

export class ListenerObject extends SocketObject<ListenerRoom> {
  protected readonly calls = LISTENER_CALLS;
  protected make(_: string, parts: Parts, host: RoomHost): ListenerRoom {
    // Answered by the runtime itself, so the object can rest between two messages.
    const { WebSocketRequestResponsePair: Pair } = globalThis as unknown as {
      WebSocketRequestResponsePair: new (request: string, response: string) => unknown;
    };
    this.state.setWebSocketAutoResponse(new Pair(PING, PONG));
    return new ListenerRoom(parts, { ...host, sockets: () => this.sockets() });
  }
  override async fetch(request: Request): Promise<Response> {
    const given = request.headers.get(FILE);
    if (given === null || !request.body) return super.fetch(request);
    const file = JSON.parse(decodeURIComponent(given)) as Parameters<ListenerPort["file"]>[0];
    const { body } = request;
    const room = this.room(request.headers.get(ROOM))!;
    const answer = await this.awake.during(() => room.file(file, body));
    this.tally(0);
    return Response.json(answer);
  }
}

export class InstallationObject extends RoomObject<ReturnType<typeof createInstallationRoom>> {
  protected make(id: string, parts: Parts, host: RoomHost) {
    return createInstallationRoom(id, parts, host);
  }
  async fetch(request: Request): Promise<Response> {
    const room = this.room(request.headers.get(ROOM))!;
    if (room instanceof SlackRoom) room.expire();
    const answer = await this.awake.during(() => answerCall(room, INSTALLATION_CALLS, request));
    this.tally(0);
    return answer;
  }
}

/** The one that holds everybody's count of the day. */
export class DayObject {
  readonly #room: DayRoom;
  constructor(state: ObjectState, env: Env) {
    this.#room = new DayRoom(requestsOf(env), Date.now, keptIn(state.storage, "day"));
  }
  async fetch(request: Request): Promise<Response> {
    return answerCall(this.#room, DAY_CALLS, request);
  }
}

let handler: Handler | undefined;
const sockets = createSocketLimit(Date.now);

export default {
  async fetch(
    request: Request,
    env: Env,
    context: { waitUntil(work: Promise<unknown>): void },
  ): Promise<Response> {
    const meter = meterOf(env);
    meter.count("worker");
    try {
      return await answered(request, env);
    } finally {
      const report = meter.report();
      if (report) context.waitUntil(report);
    }
  },
};

async function answered(request: Request, env: Env): Promise<Response> {
  sockets.expire();
  const { origin, pathname } = new URL(request.url);
  // The page in front has addresses of its own as well, one for each time it was put up.
  if (origin !== new URL(env.CHAT_ORIGIN).origin) {
    handler?.expire();
    return new Response(null, { status: 404 });
  }
  const listens = pathname === LISTENER_PATH && Boolean(env.DISCORD_LISTENER_KEY);
  const id = listens ? LISTENER : engineIdOf(pathname);
  if (id !== null) {
    handler?.expire();
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response(null, { status: 426 });
    const network = networkOf(request.headers.get("cf-connecting-ip") ?? "");
    if (!sockets(network) || !(await env.SOCKETS.limit({ key: network })).success)
      return new Response(null, { status: 429 });
    meterOf(env).count("rooms");
    const rooms = listens ? env.LISTENER : env.ENGINES;
    return rooms.get(rooms.idFromName(id)).fetch("https://room/socket", {
      headers: { upgrade: "websocket", [ROOM]: id },
    });
  }
  handler ??= createHandler(partsOf(env));
  return handler(request, request.headers.get("cf-connecting-ip") ?? "");
}
