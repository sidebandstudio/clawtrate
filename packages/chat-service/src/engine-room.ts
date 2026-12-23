// One engine's room: its socket, its links, the requests it began and the sends it asked for. The
// engine alone decides what a message starts and what is posted. This room keeps ids, hashes and
// outcomes, never a word anyone wrote.
import {
  CHAT_FRAME_MAX_BYTES,
  CHAT_GOT_MS,
  CHAT_PROTOCOL,
  CHAT_SEND_MAX_AGE_MS,
  chatEngineId,
  chatSignInText,
  utf8Length,
  type ChatAnswer,
  type ChatDelivery,
  type ChatEnded,
  type ChatFace,
  type ChatFileSend,
  type ChatFinished,
  type ChatFromService,
  type ChatGot,
  type ChatSend,
  type ChatSendOutcome,
  type ChatServiceName,
  type ChatServicePlace,
  type ChatStarted,
} from "@clawtrate/core";
import { digest, engineSigned, randomToken } from "./crypto.ts";
import { createDiscord } from "./discord.ts";
import { DAY, ENDED, KEEP_MS, MINUTE, minuteLimit, sweep } from "./room.ts";
import type { ChatRemoved, Delivered, EnginePort, LinkRequest, Parts, RoomHost } from "./room.ts";
import { createSlack, record, SLACK_SCOPES, stableId } from "./slack.ts";

/** What the host remembers with a socket, also while the room rests. */
export interface SocketState {
  id: string;
  nonce: string;
  signed: boolean;
  at: number;
  /** How many frames came on it since its engine signed in. */
  frames?: number;
}
export interface RoomSocket {
  state: SocketState | null;
  send(data: string | Uint8Array): void;
  close(code: number, reason: string): void;
}

export const REQUEST_MS = 10 * MINUTE;
/** A socket that hasn't said who it is by then is closed. */
export const SIGN_IN_MS = 10_000;
/** How long the engine may read a file a delivery named. */
export const FILE_MS = 10 * MINUTE;
const MAX_UNSIGNED = 4;
const MAX_REQUESTS = 5;
export const MAX_OPEN_DELIVERIES = 20;
export const CALLS_A_MINUTE = 120;
/** Everything an engine says. Above it the socket is closed: anyone can make an engine's key. */
export const FRAMES_A_MINUTE = 600;
export const FRAMES_A_DAY = 20_000;
/** The same for an engine nobody has linked anything to. Above it no socket of it stays that day. */
export const IDLE_FRAMES_A_DAY = 300;
/** Those are written down so many at a time. A new socket costs more than what it could hide. */
const IDLE_STEP = 50;
/** What one engine may ask for in a day that costs written rows, and the links it may begin. */
export const CALLS_A_DAY = 2_000;
export const STARTS_A_DAY = 40;
const A_DAY = { calls: CALLS_A_DAY, starts: STARTS_A_DAY, idle: IDLE_FRAMES_A_DAY };
/** The last calls of a day are for what already runs: from here on no question is taken. */
export const CALLS_KEPT = 50;
/** What only ends something goes on so far past the day's calls. */
export const ENDS_PAST = 200;
const MAX_TAKEN = 1_000;
const KEEPS = { "send:": KEEP_MS, "ended:": KEEP_MS, "left:": KEEP_MS };

/** Close codes the engine can tell apart. */
export const CLOSED = { refused: 4401, replaced: 4409, busy: 4429, frame: 4400 } as const;

interface Link {
  installationId: string;
}
interface Request {
  service: ChatServiceName;
  until: number;
  stage: "new" | "opened" | "returned" | "finished";
  /** Hashes of the one-use secrets, and Slack's or Discord's own code, sealed. */
  cookie?: string;
  state?: string;
  code?: string;
  sealed?: string;
  /** Slack said that an admin has to allow the app first. */
  admin?: boolean;
  private?: ChatServicePlace;
  shared?: { place: ChatServicePlace; at: number; later?: true };
}
/** What became of a workspace's sign-in after its last link, which was this engine's, went. */
interface Left {
  at: number;
  /** `revoking` answers `end` for the link it went with; the others are frames. */
  now: "revoking" | "revoked" | "unrevoked";
  service: ChatServiceName;
  workspaceId: string;
  linkId?: string;
}
interface Today {
  since: number;
  calls: number;
  starts: number;
  /** Frames while nothing was linked. */
  idle: number;
}
interface Sent {
  at: number;
  /** Absent while the call is under way: a room that finds it so can't know what came of it. */
  outcome?: ChatSendOutcome;
}

type Refusal = Extract<ChatAnswer, { ok: false }>["why"];
class Refused extends Error {
  readonly why: Refusal;
  constructor(why: Refusal) {
    super(why);
    this.why = why;
  }
}

const token = (value: unknown, max = 64): value is string =>
  typeof value === "string" && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
/** A bot's name as the service shows it, and a picture of Clawtrate's own or none. */
export function face(value: unknown): ChatFace | null {
  const { name, picture } = record(value) ?? {};
  if (typeof name !== "string") return null;
  const shown = name.replace(/[\p{Cc}\p{Cf}<>&]/gu, "").trim();
  if (shown === "" || shown.length > 80) return null;
  if (picture === null) return { name: shown, picture };
  if (typeof picture !== "string" || picture.length > 300) return null;
  const url = URL.parse(picture);
  return url?.origin === "https://clawtrate.dev" && !url.search && !url.hash
    ? { name: shown, picture: url.href }
    : null;
}

export class EngineRoom implements EnginePort {
  readonly #id: string;
  readonly #parts: Parts;
  readonly #host: RoomHost & { sockets(): RoomSocket[] };
  /** Deliveries whose `got` hasn't come, by link and event. */
  readonly #open = new Map<string, (result: ChatGot["result"]) => void>();
  /** What the engine has said it took, for a `got` that comes twice. */
  readonly #taken = new Set<string>();
  readonly #sending = new Map<string, Promise<ChatSendOutcome>>();
  readonly #calls: () => boolean;
  /** In memory: an engine that floods never lets its room rest. */
  readonly #frames: () => boolean;
  readonly #framesToday: () => boolean;
  /** What closes each socket that doesn't sign in. */
  readonly #late = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(id: string, parts: Parts, host: RoomHost & { sockets(): RoomSocket[] }) {
    this.#id = id;
    this.#parts = parts;
    this.#host = host;
    this.#calls = minuteLimit(CALLS_A_MINUTE, parts.now);
    this.#frames = minuteLimit(FRAMES_A_MINUTE, parts.now);
    this.#framesToday = minuteLimit(FRAMES_A_DAY, parts.now, DAY);
  }

  // --- The socket ----------------------------------------------------------------------------

  opened(socket: RoomSocket): void {
    const now = this.#parts.now();
    const unsigned = this.#host
      .sockets()
      .filter((one) => one.state && !one.state.signed)
      .sort((a, b) => a.state!.at - b.state!.at);
    // The oldest ones make room: sockets that never sign in can't keep the engine out.
    for (const one of unsigned.slice(0, Math.max(0, unsigned.length + 1 - MAX_UNSIGNED)))
      one.close(CLOSED.busy, "busy");
    const nonce = randomToken();
    socket.state = { id: randomToken(12), nonce, signed: false, at: now };
    this.#frame(socket, {
      t: "hello",
      protocol: CHAT_PROTOCOL,
      origin: this.#parts.settings.origin,
      nonce,
    });
    // In memory: nothing is written for a socket that may be anyone's.
    const { id } = socket.state;
    const late = setTimeout(() => {
      this.#late.delete(id);
      if (!socket.state?.signed) socket.close(CLOSED.refused, "no sign-in");
    }, SIGN_IN_MS);
    this.#late.set(id, late);
  }

  async message(socket: RoomSocket, data: unknown): Promise<void> {
    const { state } = socket;
    if (state?.signed) {
      const frames = (state.frames ?? 0) + 1;
      const busy =
        !(this.#frames() && this.#framesToday()) ||
        (frames % IDLE_STEP === 0 && this.#idled(IDLE_STEP));
      // The count goes with the socket, so a room that rests in between doesn't begin anew. Once
      // it is closed, what still comes on it is no engine's any more.
      socket.state = { ...state, frames, signed: !busy };
      if (busy) return socket.close(CLOSED.busy, "busy");
    }
    if (typeof data !== "string" || utf8Length(data) > CHAT_FRAME_MAX_BYTES)
      return socket.close(CLOSED.frame, "frame");
    let frame: Record<string, unknown> | null = null;
    try {
      frame = record(JSON.parse(data));
    } catch {
      // Refused below.
    }
    if (!frame) return socket.close(CLOSED.frame, "frame");
    if (!socket.state?.signed) return this.#signIn(socket, frame);
    if (frame.t === "got") return this.#got(socket, frame);
    if (frame.t !== "call" || !token(frame.id)) return socket.close(CLOSED.frame, "frame");
    const { id } = frame;
    let answer: ChatAnswer;
    try {
      if (!this.#calls()) throw new Refused("full");
      answer = { t: "answer", id, ok: true, value: await this.#call(frame) };
    } catch (error) {
      if (!(error instanceof Refused)) this.#parts.log("A call of an engine's failed.");
      answer = {
        t: "answer",
        id,
        ok: false,
        why: error instanceof Refused ? error.why : "refused",
      };
    }
    this.#frame(socket, answer);
  }

  async #signIn(socket: RoomSocket, frame: Record<string, unknown>): Promise<void> {
    const { state } = socket;
    // One try for each nonce, whatever comes of it.
    if (!state?.nonce) return socket.close(CLOSED.refused, "sign-in");
    socket.state = { ...state, nonce: "" };
    const { key, signature } = frame;
    const known =
      frame.t === "engine" &&
      frame.protocol === CHAT_PROTOCOL &&
      typeof key === "string" &&
      typeof signature === "string" &&
      chatEngineId(key) === this.#id &&
      (await engineSigned(
        key,
        signature,
        chatSignInText({ origin: this.#parts.settings.origin, nonce: state.nonce }),
      ));
    if (!known) return socket.close(CLOSED.refused, "sign-in");
    if (this.#idled()) return socket.close(CLOSED.busy, "busy");
    for (const one of this.#host.sockets())
      if (one.state?.signed && one.state.id !== state.id) {
        one.state = { ...one.state, signed: false };
        one.close(CLOSED.replaced, "replaced");
      }
    socket.state = { id: state.id, nonce: "", signed: true, at: this.#parts.now() };
    // Left alone it would keep the room awake for the rest of its time, after each connection.
    clearTimeout(this.#late.get(state.id));
    this.#late.delete(state.id);
    this.#tidy();
    const ended = this.#host.kept.list<{ why: ChatEnded }>("ended:");
    this.#frame(socket, {
      t: "ready",
      engineId: this.#id,
      links: this.#host.kept.list("link:").map(([name]) => name.slice("link:".length)),
      ended: ended.map(([name, { why }]) => ({ linkId: name.slice("ended:".length), why })),
    });
    for (const [name, request] of this.#host.kept.list<Request>("request:"))
      if (request.shared) this.#sendPlace(name.slice("request:".length), request.shared);
    for (const [, { now, service, workspaceId }] of this.#host.kept.list<Left>("left:"))
      if (now !== "revoking") this.#frame(socket, { t: now, service, workspaceId });
  }

  /**
   * Counts one call that writes. In the store, since a room that rests forgets. Ending something is
   * never counted, so it is never refused.
   */
  #count(what: "calls" | "starts" | "idle", most = A_DAY[what], n = 1): boolean {
    const today = this.#today();
    if (today[what] >= most) return false;
    this.#host.kept.put("today", { ...today, [what]: today[what] + n } satisfies Today);
    this.#wake(today.since + DAY);
    return true;
  }
  #today(): Today {
    const now = this.#parts.now();
    const before = this.#host.kept.get<Today>("today");
    return before && now - before.since < DAY
      ? before
      : { since: now, calls: 0, starts: 0, idle: 0 };
  }
  /**
   * Whether an engine that nobody has linked has said all it may today, with `more` that it said
   * now. Only a sign-in at Slack or Discord makes a request count: beginning one costs nothing.
   */
  #idled(more = 0): boolean {
    const { kept } = this.#host;
    if (more === 0 && this.#today().idle < IDLE_FRAMES_A_DAY) return false;
    if (kept.list("link:").length > 0) return false;
    if (kept.list<Request>("request:").some(([, one]) => one.stage === "finished")) return false;
    if (more > 0) this.#count("idle", IDLE_FRAMES_A_DAY, more);
    return this.#today().idle >= IDLE_FRAMES_A_DAY;
  }

  #frame(socket: RoomSocket, frame: ChatFromService): boolean {
    try {
      socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }
  #socket(): RoomSocket | undefined {
    return this.#host.sockets().find((one) => one.state?.signed);
  }

  // --- In ------------------------------------------------------------------------------------

  async deliver(delivery: ChatDelivery): Promise<Delivered> {
    const { linkId, eventId } = delivery;
    if (!this.#host.kept.get(`link:${linkId}`)) return "not-linked";
    const socket = this.#socket();
    if (!socket) return "away";
    if (this.#open.size >= MAX_OPEN_DELIVERIES) return "full";
    // Its answer might not be posted any more. A stop and a press still go through.
    if ("text" in delivery && this.#today().calls >= CALLS_A_DAY - CALLS_KEPT) return "spent";
    const name = `${linkId} ${eventId}`;
    if ("files" in delivery)
      for (const { id } of delivery.files) {
        this.#host.kept.put(`file:${linkId}:${id}`, { until: this.#parts.now() + FILE_MS });
        this.#wake(this.#parts.now() + FILE_MS);
      }
    return new Promise((resolve) => {
      const settle = (result: Delivered) => {
        clearTimeout(timer);
        this.#open.delete(name);
        resolve(result);
      };
      // From here on it won't run: whatever the engine says later is answered with `late`.
      const timer = setTimeout(() => settle("silent"), CHAT_GOT_MS);
      this.#open.set(name, settle);
      if (!this.#frame(socket, delivery)) settle("away");
    });
  }

  #got(socket: RoomSocket, frame: Record<string, unknown>): void {
    const { linkId, eventId, result } = frame;
    if (typeof linkId !== "string" || typeof eventId !== "string") return;
    if (eventId.startsWith(ENDED)) {
      const { kept } = this.#host;
      if (kept.get(`ended:${linkId}`)) kept.delete(`ended:${linkId}`);
      return;
    }
    const name = `${linkId} ${eventId}`;
    const results = ["running", "waiting", "refused", "duplicate", "full", "gone"] as const;
    const known = results.find((one) => one === result);
    const settle = this.#open.get(name);
    if (settle) {
      if (known) {
        if (this.#taken.size >= MAX_TAKEN) this.#taken.clear();
        this.#taken.add(name);
        settle(known);
      }
      // The engine stops what a `late` names, and a duplicate may be of something that runs.
    } else if (known !== "duplicate" && !this.#taken.has(name))
      this.#frame(socket, { t: "late", linkId, eventId });
  }

  async unrevoked(service: ChatServiceName, workspaceId: string): Promise<void> {
    this.#left({ now: "unrevoked", service, workspaceId });
  }
  async revoked(service: ChatServiceName, workspaceId: string): Promise<void> {
    this.#left({ now: "revoked", service, workspaceId });
  }
  /** One for each workspace: the newest is what holds. */
  #left(left: Omit<Left, "at">): void {
    const at = this.#parts.now();
    const { now, service, workspaceId } = left;
    this.#host.kept.put(`left:${workspaceId}`, { ...left, at } satisfies Left);
    this.#wake(at + KEEP_MS);
    const socket = this.#socket();
    if (socket && now !== "revoking") this.#frame(socket, { t: now, service, workspaceId });
  }

  async ended(removed: ChatRemoved): Promise<void> {
    const { kept } = this.#host;
    const { linkId, why } = removed;
    if (!kept.get(`link:${linkId}`)) return;
    kept.delete(`link:${linkId}`);
    // Until the engine says it has it: `ready` tells one that is away now.
    kept.put(`ended:${linkId}`, { why, at: this.#parts.now() });
    this.#wake(this.#parts.now() + KEEP_MS);
    const socket = this.#socket();
    if (socket) this.#frame(socket, removed);
  }

  // --- Calls ---------------------------------------------------------------------------------

  async #call(frame: Record<string, unknown>): Promise<Extract<ChatAnswer, { ok: true }>["value"]> {
    this.#tidy();
    const { kept } = this.#host;
    switch (frame.kind) {
      case "start":
        return this.#start(frame.service);
      case "finish":
        return this.#finish(frame.request, frame.code);
      case "link": {
        const { linkId, placeId } = frame;
        const shown = face(frame.face);
        const request = this.#request(frame.request);
        if (!token(linkId) || typeof placeId !== "string" || !shown) throw new Refused("refused");
        const place = [request.private, request.shared?.place].find(
          (one) => one?.placeId === placeId,
        );
        if (request.stage !== "finished" || !place) throw new Refused("refused");
        if (kept.get(`link:${linkId}`)) throw new Refused("used");
        if (!this.#count("calls")) throw new Refused("full");
        // Here first: from the moment the installation has it, a message can come.
        kept.put(`link:${linkId}`, { installationId: place.installationId } satisfies Link);
        const linked: boolean | null = await this.#parts
          .installation(place.installationId)
          .link({
            linkId,
            engineId: this.#id,
            request: frame.request as string,
            placeId,
            face: shown,
          })
          .catch(() => null);
        if (!linked) {
          kept.delete(`link:${linkId}`);
          // It may have it and only the answer was lost: then it ends there too.
          if (linked === null) {
            kept.put(`ending:${linkId}`, { installationId: place.installationId } satisfies Link);
            this.#wake(this.#parts.now() + MINUTE);
          }
          throw new Refused("refused");
        }
        kept.delete(`request:${this.#secret(frame.request)}`);
        // That was of the sign-in before this one.
        const old = `left:${place.workspaceId}`;
        if (kept.get<Left>(old)?.now === "unrevoked") kept.delete(old);
        return null;
      }
      case "face": {
        const shown = face(frame.face);
        const link = kept.get<Link>(`link:${String(frame.linkId)}`);
        if (!link || !shown) throw new Refused("refused");
        if (!this.#count("calls")) throw new Refused("full");
        await this.#parts
          .installation(link.installationId)
          .face(this.#id, frame.linkId as string, shown);
        return null;
      }
      case "end": {
        const linkId = String(frame.linkId);
        const link = kept.get<Link>(`link:${linkId}`);
        if (link) {
          // Nothing is delivered from now on, also when the installation can't be told yet.
          kept.put(`ending:${linkId}`, link);
          kept.delete(`link:${linkId}`);
          this.#wake(this.#parts.now() + MINUTE);
        }
        await this.#end(linkId);
        const left = kept.list<Left>("left:").map(([, one]) => one);
        return left.some((one) => one.now === "revoking" && one.linkId === linkId)
          ? { revoking: true }
          : null;
      }
      case "cancel": {
        const secret = this.#secret(frame.request);
        const request = kept.get<Request>(`request:${secret}`);
        if (request) await this.#drop(secret, request);
        return null;
      }
      case "send":
        return this.#send(frame);
      default:
        throw new Refused("refused");
    }
  }

  /** Tells the installation that a link is over, and keeps that in mind until it has it. */
  async #end(linkId: string): Promise<void> {
    const { kept } = this.#host;
    const ending = kept.get<Link>(`ending:${linkId}`);
    if (!ending) return;
    const left = await this.#parts.installation(ending.installationId).end(this.#id, linkId);
    kept.delete(`ending:${linkId}`);
    if (left) this.#left({ now: "revoking", service: "slack", workspaceId: left.revoking, linkId });
  }

  #start(service: unknown): ChatStarted {
    const { settings, now } = this.#parts;
    if ((service !== "slack" && service !== "discord") || !settings[service])
      throw new Refused("refused");
    if (this.#host.kept.list("request:").length >= MAX_REQUESTS || !this.#count("starts"))
      throw new Refused("full");
    const secret = randomToken(24);
    const until = now() + REQUEST_MS;
    this.#host.kept.put(`request:${secret}`, {
      service,
      until,
      stage: "new",
    } satisfies Request);
    this.#wake(until);
    const request = `${this.#id}.${secret}`;
    return { request, url: `${settings.origin}/link/${request}`, until };
  }

  /** A request's own part, when it is this engine's. */
  #secret(request: unknown): string {
    if (typeof request !== "string") throw new Refused("refused");
    const [engineId, secret, more] = request.split(".");
    if (engineId !== this.#id) throw new Refused("not-yours");
    if (!token(secret) || more !== undefined) throw new Refused("refused");
    return secret;
  }
  #request(request: unknown): Request {
    const found = this.#host.kept.get<Request>(`request:${this.#secret(request)}`);
    if (!found) throw new Refused("expired");
    return found;
  }
  async #drop(secret: string, request: Request): Promise<void> {
    this.#host.kept.delete(`request:${secret}`);
    if (request.private)
      await this.#parts
        .installation(request.private.installationId)
        .release(this.#id, `${this.#id}.${secret}`);
  }

  async openLink(name: string, cookie: string | null): Promise<LinkRequest | null> {
    this.#tidy();
    const secret = name.split(".")[1] ?? "";
    const request = this.#host.kept.get<Request>(`request:${secret}`);
    if (!request) return null;
    // Once, in one browser. That browser may load it again until it has come back.
    const again =
      request.stage === "opened" && cookie !== null && digest(cookie) === request.cookie;
    if (request.stage !== "new" && !again) return null;
    const own = again ? cookie! : randomToken();
    const state = randomToken();
    this.#host.kept.put(`request:${secret}`, {
      ...request,
      stage: "opened",
      cookie: digest(own),
      state: digest(state),
    } satisfies Request);
    const { settings } = this.#parts;
    const back = `${settings.origin}/${request.service}/return`;
    const url =
      request.service === "slack"
        ? `https://slack.com/oauth/v2/authorize?${new URLSearchParams({
            client_id: settings.slack!.clientId,
            scope: SLACK_SCOPES.join(","),
            redirect_uri: back,
            state: `${name}.${state}`,
          })}`
        : `https://discord.com/oauth2/authorize?${new URLSearchParams({
            client_id: settings.discord!.applicationId,
            response_type: "code",
            scope: "identify applications.commands",
            // For the person themselves, wherever they are, and not for a server.
            integration_type: "1",
            redirect_uri: back,
            state: `${name}.${state}`,
          })}`;
    return { service: request.service, url, cookie: own };
  }

  async returned(
    name: string,
    given: { state: string; cookie: string | null; code: string | null; admin?: boolean },
  ): Promise<{ code: string } | "refused" | null> {
    this.#tidy();
    const secret = name.split(".")[1] ?? "";
    // Slack's code is used only once the engine that began this asks: until then nobody holds a
    // sign-in, and a request given up leaves none behind.
    const sealed =
      given.code !== null && (await this.#parts.seal.close(given.code, `request ${secret}`));
    const request = this.#host.kept.get<Request>(`request:${secret}`);
    if (
      request?.stage !== "opened" ||
      given.cookie === null ||
      digest(given.cookie) !== request.cookie ||
      digest(given.state) !== request.state
    )
      return null;
    const admin = sealed === false && given.admin === true;
    if (sealed === false && !admin) {
      this.#host.kept.delete(`request:${secret}`);
      return "refused";
    }
    const code = randomToken();
    this.#host.kept.put(`request:${secret}`, {
      service: request.service,
      until: request.until,
      stage: "returned",
      code: digest(code),
      ...(sealed === false ? { admin } : { sealed }),
    } satisfies Request);
    return { code };
  }

  async #finish(name: unknown, code: unknown): Promise<ChatFinished> {
    const secret = this.#secret(name);
    const request = this.#request(name);
    if (request.stage === "finished") throw new Refused("used");
    if (request.stage !== "returned" || typeof code !== "string" || digest(code) !== request.code)
      throw new Refused("refused");
    if (request.sealed === undefined) {
      this.#host.kept.delete(`request:${secret}`);
      throw new Refused(request.admin === true ? "admin" : "refused");
    }
    const until = this.#parts.now() + REQUEST_MS;
    const { service } = request;
    this.#host.kept.put(`request:${secret}`, {
      service,
      until,
      stage: "finished",
    } satisfies Request);
    this.#wake(until);
    const theirs = await this.#parts.seal.open(request.sealed, `request ${secret}`);
    const finished =
      theirs !== null &&
      (await (service === "slack"
        ? this.#finishSlack(name as string, theirs, until)
        : this.#finishDiscord(name as string, theirs, until)));
    if (!finished || finished === "admin") {
      this.#host.kept.delete(`request:${secret}`);
      throw new Refused(finished || "refused");
    }
    const place = finished.places[0]!.place;
    // Given up while Slack was answering: what was just made goes too.
    const still = this.#host.kept.get<Request>(`request:${secret}`);
    if (!still) {
      await this.#parts.installation(place.installationId).release(this.#id, name as string);
      throw new Refused("expired");
    }
    this.#host.kept.put(`request:${secret}`, { ...still, private: place } satisfies Request);
    return finished;
  }

  async #finishSlack(
    request: string,
    code: string,
    until: number,
  ): Promise<ChatFinished | "admin" | null> {
    const { settings } = this.#parts;
    const { clientId, clientSecret } = settings.slack!;
    const slack = createSlack(this.#parts.fetch);
    const answer = await slack(
      "oauth.v2.access",
      { code, redirect_uri: `${settings.origin}/slack/return` },
      { basic: { id: clientId, secret: clientSecret } },
    );
    if (!answer.ok)
      return answer.ok === false && answer.why === "permission-missing" ? "admin" : null;
    const { access_token, bot_user_id, team, authed_user, is_enterprise_install } = answer.value;
    const workspaceId = stableId(record(team)?.id);
    const senderId = stableId(record(authed_user)?.id);
    const botUserId = stableId(bot_user_id);
    // One sign-in for each workspace: an installation for a whole organization has no workspace.
    if (
      typeof access_token !== "string" ||
      !workspaceId ||
      !senderId ||
      !botUserId ||
      is_enterprise_install === true
    ) {
      // Nobody will use it, so it doesn't stay alive at Slack either.
      const ended =
        typeof access_token !== "string" ||
        (await slack("auth.revoke", {}, { token: access_token })).ok;
      if (!ended) this.#parts.log("A Slack sign-in wasn't revoked.");
      return null;
    }
    const place = await this.#parts.installation(`slack:${workspaceId}`).install({
      token: access_token,
      botUserId,
      senderId,
      workspaceId,
      engineId: this.#id,
      request,
      until,
    });
    const workspace = record(team)?.name;
    return (
      place && {
        workspace: typeof workspace === "string" ? workspace.slice(0, 200) : "",
        person: "",
        places: [{ place, name: "" }],
      }
    );
  }

  /** Who it is, asked once. The sign-in that told us is given back in the same step. */
  async #finishDiscord(request: string, code: string, until: number): Promise<ChatFinished | null> {
    const { settings } = this.#parts;
    const { applicationId: id, clientSecret: secret } = settings.discord!;
    const discord = createDiscord(this.#parts.fetch);
    const basic = { id, secret };
    const answer = await discord("token", {
      basic,
      form: {
        grant_type: "authorization_code",
        code,
        redirect_uri: `${settings.origin}/discord/return`,
      },
    });
    const bearer = answer.ok ? answer.value.access_token : null;
    if (typeof bearer !== "string") return null;
    const me = await discord("me", { bearer });
    const revoked = await discord("revoke", {
      basic,
      form: { token: bearer, token_type_hint: "access_token" },
    });
    if (!revoked.ok) this.#parts.log("A Discord sign-in wasn't revoked.");
    const senderId = me.ok ? stableId(me.value.id) : null;
    if (!me.ok || !senderId) return null;
    const place = await this.#parts.installation(`discord:${senderId}`).install({
      senderId,
      workspaceId: "@me",
      engineId: this.#id,
      request,
      until,
    });
    const person = me.value.global_name ?? me.value.username;
    return (
      place && {
        workspace: "",
        person: typeof person === "string" ? person.slice(0, 200) : "",
        places: [{ place, name: "" }],
      }
    );
  }

  async placeSeen(
    name: string,
    place: ChatServicePlace,
    at: number,
    later: boolean,
  ): Promise<void> {
    const secret = name.split(".")[1] ?? "";
    const request = this.#host.kept.get<Request>(`request:${secret}`);
    if (request?.stage !== "finished") return;
    if (request.shared && (request.shared.later || !later)) return;
    const shared: NonNullable<Request["shared"]> = { place, at, ...(later && { later }) };
    this.#host.kept.put(`request:${secret}`, { ...request, shared } satisfies Request);
    this.#sendPlace(secret, shared);
  }
  #sendPlace(secret: string, shared: NonNullable<Request["shared"]>): void {
    const socket = this.#socket();
    if (socket)
      this.#frame(socket, { t: "place", request: `${this.#id}.${secret}`, name: "", ...shared });
  }

  // --- Out -----------------------------------------------------------------------------------

  #send(frame: Record<string, unknown>): ChatSendOutcome | Promise<ChatSendOutcome> {
    const { sendId, linkId, threadId, at } = frame;
    if (
      !token(sendId) ||
      !token(linkId) ||
      typeof threadId !== "string" ||
      typeof at !== "number" ||
      !record(frame.what)
    )
      throw new Refused("refused");
    const under = this.#sending.get(sendId);
    if (under) return under;
    // It names its card, so said again it changes nothing. Any other one could: a "done" said late
    // would end the next question of its thread.
    const { as, status } = record(frame.what)!;
    const keep = as !== "card-gone";
    // Refused, a "Working on it" or a card would stand there for hours.
    const most = CALLS_A_DAY + (!keep || (as === "status" && status === "done") ? ENDS_PAST : 0);
    const link = this.#consume({ sendId, at }, linkId, keep, most);
    if ("outcome" in link) return link;
    const work = this.#parts
      .installation(link.installationId)
      .send(this.#id, frame as unknown as ChatSend)
      .catch((): ChatSendOutcome => ({ outcome: "uncertain" }))
      .then((outcome) => {
        if (keep) this.#settle(sendId, outcome);
        this.#sending.delete(sendId);
        return outcome;
      });
    this.#sending.set(sendId, work);
    this.#host.background(work);
    return work;
  }

  /** Uses up a send's id, before anything leaves. Else what became of it, or why it may not go. */
  #consume(
    { sendId, at }: { sendId: string; at: number },
    linkId: string,
    keep = true,
    most = CALLS_A_DAY,
  ): Link | ChatSendOutcome {
    const { kept } = this.#host;
    const before = kept.get<Sent>(`send:${sendId}`);
    // The room stopped while this one was under way, so what came of it is unknown for ever.
    if (before) return before.outcome ?? { outcome: "uncertain" };
    const now = this.#parts.now();
    // Before the link: an id this old may have been used and forgotten.
    if (!(Math.abs(now - at) <= CHAT_SEND_MAX_AGE_MS))
      return { outcome: "failed", why: "too-late" };
    const link = kept.get<Link>(`link:${linkId}`);
    if (!link) return { outcome: "failed", why: "not-linked" };
    if (!this.#count("calls", most)) return { outcome: "failed", why: "slow-down" };
    if (!keep) return link;
    kept.put(`send:${sendId}`, { at: now } satisfies Sent);
    this.#wake(now + KEEP_MS);
    return link;
  }
  #settle(sendId: string, outcome: ChatSendOutcome): void {
    const { kept } = this.#host;
    const { at } = kept.get<Sent>(`send:${sendId}`) ?? { at: this.#parts.now() };
    kept.put(`send:${sendId}`, { at, outcome } satisfies Sent);
  }

  // --- Files -----------------------------------------------------------------------------------

  async fileOf(linkId: string, fileId: string | null): Promise<string | null> {
    const { kept } = this.#host;
    const link = kept.get<Link>(`link:${linkId}`);
    if (!link || fileId === null) return link?.installationId ?? null;
    const named = kept.get<{ until: number }>(`file:${linkId}:${fileId}`);
    return named && named.until > this.#parts.now() ? link.installationId : null;
  }
  async beginFileSend(linkId: string, send: ChatFileSend): Promise<ChatSendOutcome | null> {
    if (!token(send.sendId) || typeof send.at !== "number")
      return { outcome: "failed", why: "refused" };
    const link = this.#consume(send, linkId);
    return "outcome" in link ? link : null;
  }
  async endFileSend(send: ChatFileSend, outcome: ChatSendOutcome): Promise<void> {
    this.#settle(send.sendId, outcome);
  }

  // --- What goes in time ----------------------------------------------------------------------

  #wake(time: number, anew = false): void {
    const { kept } = this.#host;
    const planned = kept.get<number>("wake");
    if (!anew && planned !== undefined && planned > this.#parts.now() && planned <= time) return;
    kept.put("wake", time);
    kept.wakeAt(time);
  }

  /** A request that is over is gone, whether or not `wake` came on time. */
  #tidy(): void {
    const now = this.#parts.now();
    for (const [name, request] of this.#host.kept.list<Request>("request:"))
      if (request.until <= now)
        this.#host.background(this.#drop(name.slice("request:".length), request).catch(() => {}));
  }

  async wake(): Promise<void> {
    const { kept } = this.#host;
    const now = this.#parts.now();
    this.#tidy();
    for (const socket of this.#host.sockets())
      if (!socket.state?.signed && now - (socket.state?.at ?? 0) >= SIGN_IN_MS)
        socket.close(CLOSED.refused, "no sign-in");
    let next = sweep(kept, KEEPS, now);
    const today = kept.get<{ since: number }>("today");
    if (today && today.since + DAY <= now) kept.delete("today");
    else if (today) next = Math.min(next, today.since + DAY);
    for (const [name, { until }] of kept.list<{ until: number }>("file:"))
      if (until <= now) kept.delete(name);
      else next = Math.min(next, until);
    for (const [, { until }] of kept.list<Request>("request:")) next = Math.min(next, until);
    for (const [name] of kept.list("ending:")) {
      next = Math.min(next, now + 5 * MINUTE);
      this.#host.background(this.#end(name.slice("ending:".length)).catch(() => {}));
    }
    if (next < Infinity) this.#wake(Math.max(next, now + 1_000), true);
    else kept.delete("wake");
  }
}
