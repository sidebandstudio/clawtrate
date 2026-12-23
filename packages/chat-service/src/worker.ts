// The service on Cloudflare: a Worker in front of one Durable Object for each room. An engine's
// socket stays open while its object rests, and everything an object must remember then is in its
// store or with the socket.
import type { ObjectNamespace, ObjectState, ObjectStorage, WorkerSocket } from "./cloudflare.ts";
import { createSeal } from "./crypto.ts";
import {
  createHandler,
  createInstallationRoom,
  createSocketLimit,
  DAY_REQUESTS,
  DayMeter,
  DayRoom,
  EngineRoom,
  engineIdOf,
  type DayPort,
  type EnginePort,
  type Handler,
  type InstallationPort,
  type Kept,
  type Parts,
  type RoomHost,
  type RoomSocket,
  type SocketState,
} from "./handler.ts";

/** The host's settings, by name. Only the host holds a value. */
export interface Env {
  CHAT_ORIGIN: string;
  CHAT_SEAL_KEY: string;
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  SLACK_SIGNING_SECRET?: string;
  DISCORD_APPLICATION_ID?: string;
  DISCORD_PUBLIC_KEY?: string;
  DISCORD_CLIENT_SECRET?: string;
  /** What the host allows in a day, when that isn't the free plan's. */
  CHAT_DAY_REQUESTS?: string;
  DAYS: ObjectNamespace;
  ENGINES: ObjectNamespace;
  INSTALLATIONS: ObjectNamespace;
}

const ROOM = "x-clawtrate-room";
const DAY_CALLS = ["full", "report"] as const satisfies (keyof DayPort)[];
const ENGINE_CALLS = [
  "beginFileSend",
  "deliver",
  "endFileSend",
  "ended",
  "fileOf",
  "openLink",
  "placeSeen",
  "returned",
  "unrevoked",
] as const satisfies (keyof EnginePort)[];
const INSTALLATION_CALLS = [
  "discordFile",
  "discordInteraction",
  "end",
  "face",
  "fileArrived",
  "fileSource",
  "fileTarget",
  "install",
  "link",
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
    DISCORD_APPLICATION_ID: applicationId,
    DISCORD_PUBLIC_KEY: publicKey,
    DISCORD_CLIENT_SECRET: discordSecret,
  } = env;
  const day = meterOf(env);
  const count = () => day.count("rooms");
  return {
    day,
    settings: {
      origin: new URL(env.CHAT_ORIGIN).origin,
      ...(clientId && clientSecret && signingSecret
        ? { slack: { clientId, clientSecret, signingSecret } }
        : {}),
      ...(applicationId && publicKey && discordSecret
        ? { discord: { applicationId, publicKey, clientSecret: discordSecret } }
        : {}),
    },
    seal: createSeal(env.CHAT_SEAL_KEY),
    // The runtime's own `fetch` refuses to be called as a method of anything.
    fetch: (input, init) => fetch(input, init),
    now: Date.now,
    log: (line) => console.log(line),
    engine: (id) => far<EnginePort>(env.ENGINES, id, ENGINE_CALLS, count),
    installation: (id) => far<InstallationPort>(env.INSTALLATIONS, id, INSTALLATION_CALLS, count),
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
  #room: Room | undefined;

  constructor(state: ObjectState, env: Env) {
    this.state = state;
    this.#env = env;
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
        work.catch(() => console.log("Work failed.")).finally(() => this.tally(0)),
      );
    this.#room = this.make(id, partsOf(this.#env), { kept, background });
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
    await this.room()?.wake();
    this.tally(1);
    const { storage } = this.state;
    for (const [key] of storage.kv.list({ prefix: "" })) if (key !== "room") return;
    await storage.deleteAll();
  }
}

/** What stays with a socket: whose room it is in, since the store may not know yet, and its state. */
const attached = (socket: WorkerSocket) =>
  socket.deserializeAttachment() as { room: string; state: SocketState } | null;

export class EngineObject extends RoomObject<EngineRoom> {
  /** One wrapper for each socket, so that a room can tell them apart. */
  readonly #sockets = new WeakMap<WorkerSocket, RoomSocket>();

  protected make(id: string, parts: Parts, host: RoomHost): EngineRoom {
    const sockets = () => this.state.getWebSockets().map((socket) => this.#wrap(socket));
    return new EngineRoom(id, parts, { ...host, sockets });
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
        send: (text) => socket.send(text),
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
      const answer = await answerCall(room, ENGINE_CALLS, request);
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
    await this.room(attached(socket)?.room)?.message(this.#wrap(socket), data);
    // Twenty of them count as one request.
    this.tally(1 / 20);
  }
  async webSocketClose(socket: WorkerSocket): Promise<void> {
    socket.close();
  }
}

export class InstallationObject extends RoomObject<ReturnType<typeof createInstallationRoom>> {
  protected make(id: string, parts: Parts, host: RoomHost) {
    return createInstallationRoom(id, parts, host);
  }
  async fetch(request: Request): Promise<Response> {
    const room = this.room(request.headers.get(ROOM))!;
    const answer = await answerCall(room, INSTALLATION_CALLS, request);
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
  const id = engineIdOf(new URL(request.url).pathname);
  if (id !== null) {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response(null, { status: 426 });
    if (!sockets(request.headers.get("cf-connecting-ip") ?? ""))
      return new Response(null, { status: 429 });
    meterOf(env).count("rooms");
    return env.ENGINES.get(env.ENGINES.idFromName(id)).fetch("https://room/socket", {
      headers: { upgrade: "websocket", [ROOM]: id },
    });
  }
  handler ??= createHandler(partsOf(env));
  return handler(request, request.headers.get("cf-connecting-ip") ?? "");
}
