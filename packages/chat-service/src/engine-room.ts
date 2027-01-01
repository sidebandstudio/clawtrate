// One engine's room: its socket, its links, the requests it began and the sends it asked for. The
// engine alone decides what a message starts and what is posted. This room keeps ids, hashes and
// outcomes, never a word anyone wrote.
import {
  CHAT_FRAME_MAX_BYTES,
  CHAT_GOT_MS,
  CHAT_OUTDATED,
  CHAT_PRESS_MS,
  CHAT_PROTOCOL,
  CHAT_SEND_MAX_AGE_MS,
  chatEngineId,
  chatFileIsTheirs,
  chatSignInText,
  utf8Length,
  wantsNewChat,
  type ChatAnswer,
  type ChatDelivery,
  type ChatEnded,
  type ChatFace,
  type ChatFileSend,
  type ChatFinished,
  type ChatFromService,
  type ChatGot,
  type ChatRead,
  type ChatReadCall,
  type ChatReadsOn,
  type ChatSend,
  type ChatSendOutcome,
  type ChatServiceName,
  type ChatServicePlace,
  type ChatBegun,
  type ChatStarted,
} from "@clawtrate/core";
import { digest, engineSigned, randomToken } from "./crypto.ts";
import { createDiscord } from "./discord.ts";
import {
  begins,
  DAY,
  ENDED,
  HOLD_MS,
  KEEP_MS,
  MINUTE,
  minuteLimit,
  settles,
  sweep,
} from "./room.ts";
import type {
  Delivered,
  EnginePort,
  HeldRun,
  InstallationPort,
  LinkRequest,
  NotAllowed,
  Parts,
  Question,
  RoomHost,
  Run,
} from "./room.ts";
import { createSlack, READ_SCOPES, record, SLACK_SCOPES, stableId } from "./slack.ts";

/** What the host remembers with a socket, also while the room rests. */
export interface SocketState {
  id: string;
  nonce: string;
  signed: boolean;
  at: number;
  /** The key, version and address the listener signed for, on a socket of its own. */
  listener?: string;
  /** The version its engine signed in with. */
  protocol?: number;
  /** How many frames came on it since its engine signed in. */
  frames?: number;
  /** What its engine is at work on: kept here it costs no row. */
  runs?: Run[];
  /** When to ask it whether it is still there. Only while its person could wait for a run. */
  check?: number;
  /** Its engine was told what was stopped while it was away, and hasn't said anything since. */
  stops?: true;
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
/** Questions that waited, each with the room awake for up to two minutes: a fifth of everybody's day. */
export const HELD_A_DAY = 150;
const A_DAY = {
  calls: CALLS_A_DAY,
  starts: STARTS_A_DAY,
  idle: IDLE_FRAMES_A_DAY,
  held: HELD_A_DAY,
};
/** The last calls of a day are for what already runs: from here on no question is taken. */
export const CALLS_KEPT = 50;
/** What only ends something goes on so far past the day's calls. */
export const ENDS_PAST = 200;
const MAX_TAKEN = 1_000;
/** The words for a run that is over. */
const ENDED_AS = new Set<unknown>(["done", "restarted", "failed"]);
const KEEPS = {
  "send:": KEEP_MS,
  "ended:": KEEP_MS,
  "left:": KEEP_MS,
  "stop:": KEEP_MS,
  "late:": KEEP_MS,
  away: KEEP_MS,
};
/** After this its person reads that it waits. */
export const SAY_MS = 10_000;
/**
 * How many may wait of one person and in one room. What runs in that chat counts for its person: the
 * engine takes no more open ones there, and would refuse one that was told to wait.
 */
export const MAX_HELD = { person: 5, room: 10 };
/** How long an engine may be gone while something runs before its person reads that. */
export const AWAY_MS = 2 * MINUTE;
/** One that is there says so within this. */
export const HERE_MS = 5_000;
/** One that didn't was gone before it was asked, so it gets only this long to come back by itself. */
export const BACK_MS = 30_000;
const MAX_RUNS = 30;
/** What was given up that one `ready` names, so that it stays far from too long. */
export const MAX_LATE = 300;

/** Close codes the engine can tell apart. */
export const CLOSED = {
  refused: 4401,
  silent: 4408,
  replaced: 4409,
  busy: 4429,
  frame: 4400,
  outdated: CHAT_OUTDATED,
} as const;

/**
 * What becomes of an engine of this version, which it has signed for. A service that goes on
 * speaking an older one takes it here.
 */
export const takes = (protocol: number, own: number): "in" | "outdated" | "refused" =>
  protocol === own ? "in" : protocol < own ? "outdated" : "refused";

interface Link {
  installationId: string;
  /** Its person lets the bot read its channel. The installation holds it too, and has to agree. */
  reads?: true;
}
/** A link that is over, until its installation knows. `held`: what waited there, by its ids. */
interface Ending extends Link {
  held?: Run[];
}
interface Request {
  service: ChatServiceName;
  until: number;
  /** `over`: given up, and nothing can be made of it. Its installation hasn't let go of it yet. */
  stage: "new" | "opened" | "returned" | "finished" | "over";
  /** Hashes of the one-use secrets, and Slack's or Discord's own code, sealed. */
  cookie?: string;
  state?: string;
  code?: string;
  sealed?: string;
  no?: NotAllowed;
  private?: ChatServicePlace;
  /** Begun without a new sign-in: the link that says who it is, and where that is. */
  through?: { linkId: string; installationId: string };
  shared?: { place: ChatServicePlace; at: number; later?: true };
  /** Begun to let this link's channel be read, and for nothing else. */
  read?: { linkId: string; installationId: string };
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
  /** Questions that waited for their computer. */
  held: number;
}
/** The files of one delivery, in one row however many they are. */
interface Named {
  until: number;
  ids: string[];
}
/** Where Stop was pressed while the engine was gone. */
interface Stopped {
  at: number;
  linkId: string;
  threadId: string;
}
/**
 * A question whose person read that it won't run, as no word of the engine's came in time. Or a press
 * on Post or Don't post the engine hasn't taken: kept from before it is handed over.
 */
interface Late {
  at: number;
  linkId: string;
  eventId: string;
}
interface Open {
  delivery: ChatDelivery;
  linkId: string;
  threadId: string;
  settle: (result: Delivered) => void;
  /** Of a question: hands it over once more, to an engine that connected anew. */
  again?: () => void;
  /** The engine may have had it before this, so its "duplicate" may be of what runs. */
  before: boolean;
  /** It isn't to wait for its computer, should no word of it come. */
  over?: Over;
  /**
   * A press on this card: whether it posts, what hands it over again once the engine connects anew,
   * and what gives it up for a no that came after it.
   */
  press?: { card: string; posts: boolean; again: () => void; giveUp: () => void };
}
/** What an installation says of a link it no longer has. */
type GoneThere = NonNullable<Awaited<ReturnType<InstallationPort["gone"]>>>;
/** Why a question no longer waits for its computer. */
type Over = "ended" | "taken-back";
/** A question that waits for its computer. The store has its ids alone (`"held"`). */
interface Held {
  delivery: ChatDelivery;
  /** It was handed over with no word of it, so the engine may have it. */
  handed: boolean;
}
/** What ran when the engine went, for as long as it is gone. */
interface Away {
  at: number;
  runs: Run[];
}
interface Sent {
  at: number;
  /** Absent while the call is under way: a room that finds it so can't know what came of it. */
  outcome?: ChatSendOutcome;
}

/** What Slack said after someone allowed the app there. */
interface SlackSignIn {
  token: string;
  botUserId: string;
  senderId: string;
  workspaceId: string;
  appId: string | null;
  workspace: string;
  scopes: string[];
}

type Refusal = Extract<ChatAnswer, { ok: false }>["why"];
class Refused extends Error {
  readonly why: Refusal;
  constructor(why: Refusal) {
    super(why);
    this.why = why;
  }
}

/** What has no word of the engine's. */
const UNHEARD = new Set<Delivered>(["away", "silent", "ended", "taken-back"]);
/** A question with one of these doesn't run. */
const WONT = new Set<Delivered>(["away", "silent", "full", "spent"]);
const named = ({ eventId, linkId }: { eventId: string; linkId: string }) => `${linkId} ${eventId}`;
const deletionKey = (linkId: string, question: Question) =>
  "eventId" in question
    ? `${linkId} event ${question.eventId}`
    : `${linkId} time ${question.sentAt}`;
/**
 * When its wait began. One that Discord's listener brought may have waited there already, and it says
 * itself when it was written.
 */
const askedAt = (delivery: ChatDelivery, now: number): number =>
  delivery.unsigned === undefined ? now : Math.min(now, delivery.sentAt);
const laneOf = ({ linkId, threadId }: { linkId: string; threadId: string }) =>
  `${linkId} ${threadId}`;
/** Those whose sign stands where this one's does. A command has a place of its own. */
const besides = (run: { linkId: string; threadId: string }) => (one: Run) =>
  laneOf(one) === laneOf(run) && !one.alone;
/** A new chat, typed or pressed for. */
const asksNew = (delivery: ChatDelivery): boolean =>
  delivery.kind === "press"
    ? delivery.press === "new-chat"
    : delivery.kind === "message" &&
      delivery.files.every((file) => file.unreadable) &&
      wantsNewChat(delivery.text);

const DONE = { as: "status", status: "done" } as const;
const signGone = ({ at, linkId, threadId }: Run): ChatSend => ({
  t: "call",
  id: "",
  kind: "send",
  sendId: "",
  at,
  linkId,
  threadId,
  what: DONE,
});
/** Whether its person still waits for it and hasn't heard that the engine is gone. */
const waits = ({ told }: Run): boolean => !told;
const token = (value: unknown, max = 64): value is string =>
  typeof value === "string" && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
const replyOf = (delivery?: ChatDelivery) =>
  delivery?.reply !== undefined && { reply: delivery.reply.token };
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
  readonly #open = new Map<string, Open>();
  /** What the engine has said it took, for a `got` that comes twice. */
  readonly #taken = new Set<string>();
  readonly #sending = new Map<string, Promise<ChatSendOutcome>>();
  /** What came of each question handed over, for one whose first answer was lost on its way back. */
  readonly #delivered = new Map<string, { answer: Promise<Delivered>; until: number }>();
  /** A deletion can reach this room before the question. It never keeps the room awake. */
  readonly #deleted = new Map<string, number>();
  /** The questions that wait for this computer, by link and event. A room that rests forgets them. */
  readonly #held = new Map<string, Held>();
  /** Their ids as they are in the store, once read: every question looks at them. */
  #ids: Run[] | undefined;
  /** Keeps the room awake while any does: one for all of them. */
  #rest: (() => void) | undefined;
  /** What each thread is being told of its questions. The engine's own sends there come after it. */
  readonly #tells = new Map<string, Promise<void>>();
  readonly #calls: () => boolean;
  /** In memory: an engine that floods never lets its room rest. */
  readonly #frames: () => boolean;
  readonly #framesToday: () => boolean;
  /** Called with every frame, while an engine is asked whether it is there. */
  #heard = (): void => {};
  /** What closes each socket that doesn't sign in. One that isn't here is no longer waited for. */
  readonly #late = new Map<string, () => void>();
  /** How many sign-ins began. A newer one takes the place of one that isn't done. */
  #signIns = 0;
  /**
   * What waited for a link that moved, for a day at most: its installation ends it for the person,
   * and may ask again, as the answer to that can be lost.
   */
  readonly #moved = new Map<string, HeldRun[]>();
  /** How many linkings the engine still waits for, and the socket that is closed after them. */
  #linking = 0;
  #toShut: string | undefined;

  constructor(id: string, parts: Parts, host: RoomHost & { sockets(): RoomSocket[] }) {
    this.#id = id;
    this.#parts = parts;
    this.#host = host;
    this.#calls = minuteLimit(CALLS_A_MINUTE, parts.now);
    this.#frames = minuteLimit(FRAMES_A_MINUTE, parts.now);
    this.#framesToday = minuteLimit(FRAMES_A_DAY, parts.now, DAY);
  }

  opened(socket: RoomSocket): void {
    const now = this.#parts.now();
    const unsigned = this.#host
      .sockets()
      .filter((one) => one.state && !one.state.signed)
      .sort((a, b) => a.state!.at - b.state!.at);
    // The oldest ones make room: sockets that never sign in can't keep the engine out.
    for (const one of unsigned.slice(0, Math.max(0, unsigned.length + 1 - MAX_UNSIGNED)))
      this.#dismiss(one, CLOSED.busy, "busy");
    const nonce = randomToken();
    socket.state = { id: randomToken(12), nonce, signed: false, at: now };
    this.#frame(socket, {
      t: "hello",
      protocol: this.#protocol,
      origin: this.#parts.settings.origin,
      nonce,
    });
    // In memory: nothing is written for a socket that may be anyone's.
    const { id } = socket.state;
    const late = this.#host.after(SIGN_IN_MS, () => {
      this.#late.delete(id);
      if (!socket.state?.signed) socket.close(CLOSED.refused, "no sign-in");
    });
    this.#late.set(id, late);
  }

  async message(socket: RoomSocket, data: unknown): Promise<void> {
    const { state } = socket;
    if (state?.signed) {
      if (!this.#speaks(socket)) return;
      const { stops, ...rest } = state;
      const frames = (state.frames ?? 0) + 1;
      const busy =
        !(this.#frames() && this.#framesToday()) ||
        (frames % IDLE_STEP === 0 && this.#idled(IDLE_STEP));
      // The count goes with the socket, so a room that rests in between doesn't begin anew. Once
      // it is closed, what still comes on it is no engine's any more.
      socket.state = { ...rest, frames };
      // It read `ready` before it said this.
      const { kept } = this.#host;
      if (stops) for (const [name] of kept.list("stop:")) kept.delete(name);
      if (busy) return this.#shut(socket, CLOSED.busy, "busy");
      this.#heard();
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
    if (frame.t === "here") return;
    if (frame.t === "got") return this.#got(socket, frame);
    if (frame.t !== "call" || !token(frame.id)) return socket.close(CLOSED.frame, "frame");
    const { id, kind } = frame;
    const links = kind === "finish" || kind === "link";
    if (links) this.#linking += 1;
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
    if (links) this.#linked();
  }
  /** Closes what a link's end left open for the answer to a linking. */
  #linked(): void {
    if ((this.#linking -= 1) > 0) return;
    const socket = this.#socket();
    if (socket && socket.state!.id === this.#toShut)
      this.#shut(socket, CLOSED.replaced, "replaced");
    this.#toShut = undefined;
  }

  async #signIn(socket: RoomSocket, frame: Record<string, unknown>): Promise<void> {
    const { state } = socket;
    // One try for each nonce, whatever comes of it.
    if (!state?.nonce) return this.#dismiss(socket, CLOSED.refused, "sign-in");
    socket.state = { ...state, nonce: "" };
    const { key, protocol, signature } = frame;
    const known =
      frame.t === "engine" &&
      typeof protocol === "number" &&
      typeof key === "string" &&
      typeof signature === "string" &&
      chatEngineId(key) === this.#id &&
      (await engineSigned(
        key,
        signature,
        chatSignInText({ origin: this.#parts.settings.origin, nonce: state.nonce }, protocol),
      ));
    const now = known ? takes(protocol, this.#protocol) : "refused";
    if (now === "refused") return socket.close(CLOSED.refused, "sign-in");
    if (now === "outdated") {
      this.#tooOld();
      return this.#dismiss(socket, CLOSED.outdated, "outdated");
    }
    if (this.#idled()) return this.#dismiss(socket, CLOSED.busy, "busy");
    const signIn = (this.#signIns += 1);
    const asked = new Map<string, GoneThere | null>();
    // Looked at anew after each wait: nothing else runs from the last look until all is handed over.
    for (let ask = this.#toAsk(asked); ask.length > 0; ask = this.#toAsk(asked)) {
      const known = await this.#ask(ask, asked);
      if (!this.#late.has(state.id)) return;
      if (signIn !== this.#signIns) return this.#dismiss(socket, CLOSED.replaced, "replaced");
      if (!known) return this.#dismiss(socket, CLOSED.busy, "busy");
    }
    this.#stopLate(state.id);
    const { kept } = this.#host;
    // Only now, as this connection is the one that hears of it.
    for (const [linkId, gone] of asked) if (gone) this.#over(linkId, gone.why);
    if (this.#isOutdated()) kept.delete("outdated");
    const away = kept.get<Away>("away");
    if (away) kept.delete("away");
    const runs = away?.runs ?? [];
    for (const one of this.#host.sockets())
      if (one.state?.signed && one.state.id !== state.id) {
        runs.push(...this.#off(one));
        one.close(CLOSED.replaced, "replaced");
      }
    // `ready` names these as late, so they are given up before anything goes to this one.
    this.#giveUp(this.#waiting().filter((one) => this.#isOver(one)));
    const stopped = kept.list<Stopped>("stop:");
    const stops = stopped.length > 0 && { stops: true as const };
    const at = this.#parts.now();
    const signed = { signed: true as const, protocol: protocol as number };
    socket.state = { id: state.id, nonce: "", at, ...signed, ...stops };
    if (runs.length > 0) this.#change(() => runs);
    this.#tidy();
    const ended = kept.list<{ why: ChatEnded }>("ended:");
    // It may have begun them, with its word lost on the connection before.
    const late = kept
      .list<Late>("late:")
      .map(([, one]) => one)
      .filter(({ eventId, linkId }) => !this.#open.has(`${linkId} ${eventId}`))
      .toSorted((a, b) => b.at - a.at)
      .slice(0, MAX_LATE)
      .map(({ eventId, linkId }) => ({ linkId, eventId }));
    const requests = kept.list<Request>("request:");
    const holding = requests.flatMap(([name, one]) =>
      (one.private ?? one.through) ? `${this.#id}.${name.slice("request:".length)}` : [],
    );
    this.#frame(socket, {
      t: "ready",
      engineId: this.#id,
      at: this.#parts.now(),
      links: kept.list("link:").map(([name]) => name.slice("link:".length)),
      ended: ended.map(([name, { why }]) => ({ linkId: name.slice("ended:".length), why })),
      stopped: stopped.map(([, { linkId, threadId }]) => ({ linkId, threadId })),
      ...(late.length > 0 && { late }),
      ...(holding.length > 0 && { requests: holding }),
      ...(this.#parts.settings.slack?.reads && {
        reads: true as const,
        reading: kept
          .list<Link>("link:")
          .flatMap(([name, { reads }]) => (reads ? name.slice("link:".length) : [])),
      }),
    });
    for (const [name, request] of requests)
      if (request.shared) this.#sendPlace(name.slice("request:".length), request.shared);
    for (const [, { now, service, workspaceId }] of kept.list<Left>("left:"))
      if (now !== "revoking") this.#frame(socket, { t: now, service, workspaceId });
    // For an engine that doesn't read them in `ready`.
    for (const one of late) this.#frame(socket, { t: "late", ...one });
    // In the order they were sent, and whatever comes from now on goes after them.
    const all = new Map<string, Held | Open>([...this.#held, ...this.#open]);
    for (const [name] of [...all].toSorted(
      ([, a], [, b]) => a.delivery.sentAt - b.delivery.sentAt,
    )) {
      const open = this.#open.get(name);
      if (open?.over) open.settle(open.over);
      else if (open?.press) open.press.again();
      else this.#pass(name);
    }
  }

  /** The links of what waits to be handed over, except those already asked about. */
  #toAsk(asked: ReadonlyMap<string, unknown>): string[] {
    const again = [...this.#open.values()].filter((one) => !one.over && (one.again ?? one.press));
    const links = [...this.#held.values(), ...again].map(({ delivery }) => delivery.linkId);
    return [...new Set(links)].filter((linkId) => !asked.has(linkId));
  }
  /**
   * Asks each link's installation whether it is still there, as the word that it isn't may not have
   * come yet. `asked` gets the answers. False when one of them can't be asked: then nothing is
   * handed over, and what waits goes on waiting for as long as it may.
   */
  async #ask(linkIds: string[], asked: Map<string, GoneThere | null>): Promise<boolean> {
    const { kept } = this.#host;
    const answers = await Promise.allSettled(
      linkIds.map(async (linkId) => {
        const link = kept.get<Link>(`link:${linkId}`);
        const gone = link
          ? await this.#parts.installation(link.installationId).gone(this.#id, linkId)
          : {};
        asked.set(linkId, gone);
      }),
    );
    return answers.every(({ status }) => status === "fulfilled");
  }
  /** Closes one that hasn't signed in, and waits for it no longer. */
  #dismiss(socket: RoomSocket, code: number, reason: string): void {
    if (socket.state) this.#stopLate(socket.state.id);
    socket.close(code, reason);
  }
  /** Left alone it would keep the room awake for the rest of its time, after each connection. */
  #stopLate(id: string): void {
    this.#late.get(id)?.();
    this.#late.delete(id);
  }

  get #protocol(): number {
    return this.#parts.protocol ?? CHAT_PROTOCOL;
  }
  /**
   * Whether this service takes the version that an open socket's engine signed in with. The host may
   * hand sockets on to another version of the service, and then one that isn't taken is closed.
   */
  #speaks(socket: RoomSocket): boolean {
    const { protocol } = socket.state!;
    const now = protocol === undefined ? "refused" : takes(protocol, this.#protocol);
    if (now === "in") return true;
    this.#shut(socket, CLOSED[now], now);
    if (now === "outdated") this.#tooOld();
    return false;
  }
  /** The engine is there, and can't be let in before it is updated. So nothing waits for it. */
  #tooOld(): void {
    const { kept } = this.#host;
    // Anyone can make an engine's key, so nothing is written for one that nobody has linked. Nor is
    // it again each time it comes back.
    if (!this.#isOutdated() && kept.list("link:").length > 0) kept.put("outdated", true);
    // The one that was there before it was updated downward.
    for (const one of this.#host.sockets())
      if (one.state?.signed) this.#shut(one, CLOSED.replaced, "replaced");
    this.#giveUp(this.#waiting(), "outdated");
    for (const open of [...this.#open.values()]) open.settle(open.over ?? "silent");
  }
  #isOutdated(): boolean {
    return this.#host.kept.get("outdated") !== undefined;
  }
  /** With the last link goes what is kept of an engine that is too old. */
  #unlink(linkId: string): void {
    const { kept } = this.#host;
    kept.delete(`link:${linkId}`);
    if (this.#isOutdated() && kept.list("link:").length === 0) kept.delete("outdated");
  }

  /** The socket is no engine's any more. What ran there. */
  #off(socket: RoomSocket): Run[] {
    const { check: _, runs = [], ...rest } = socket.state!;
    socket.state = { ...rest, signed: false };
    return runs;
  }
  #shut(socket: RoomSocket, code: number, reason: string, goneFor = 0): void {
    this.closed(socket, goneFor);
    socket.close(code, reason);
  }
  /** An engine went, whichever end closed it. What it was at work on stays, to be told of. */
  closed(socket: RoomSocket, goneFor = 0): void {
    if (socket.state) this.#stopLate(socket.state.id);
    if (!socket.state?.signed) return;
    const runs = this.#off(socket);
    if (runs.length === 0) return;
    const at = this.#parts.now() - goneFor;
    this.#host.kept.put("away", { at, runs } satisfies Away);
    this.#wake(at + KEEP_MS);
    this.#alarm();
  }

  #runs(): Run[] {
    const { state } = this.#socket() ?? {};
    return (state ? state.runs : this.#host.kept.get<Away>("away")?.runs) ?? [];
  }
  /** `check`: when to look next. Whoever gives one sets the alarm too. */
  #change(change: (runs: Run[]) => Run[], check?: number): void {
    const { kept } = this.#host;
    const socket = this.#socket();
    if (!socket) {
      const away = kept.get<Away>("away");
      if (!away) return;
      const runs = change(away.runs);
      if (runs.length > 0) kept.put("away", { ...away, runs } satisfies Away);
      else kept.delete("away");
      return this.#alarm();
    }
    const { check: before, runs: had = [], ...rest } = socket.state!;
    const runs = change(had);
    const next = runs.some(waits) ? (check ?? before ?? this.#parts.now() + AWAY_MS) : undefined;
    socket.state = {
      ...rest,
      ...(runs.length > 0 && { runs }),
      ...(next !== undefined && { check: next }),
    };
    if (next !== before && check === undefined) this.#alarm();
  }
  /** When this room has something to look at. */
  #due(): number {
    return Math.min(this.#dueRuns(), ...this.#waiting().map((one) => this.#dueHeld(one)));
  }
  /** When to look whether the engine is there, or to say that it isn't. */
  #dueRuns(): number {
    const { state } = this.#socket() ?? {};
    if (state) return state.check ?? Infinity;
    const away = this.#host.kept.get<Away>("away");
    return away?.runs.some(waits) ? away.at + AWAY_MS : Infinity;
  }
  /** The room has one alarm. What is planned beside it is in the store, and costs no more here. */
  #alarm(): void {
    const { kept } = this.#host;
    const time = Math.min(kept.get<number>("wake") ?? Infinity, this.#due());
    if (time < Infinity) kept.wakeAt(time);
  }

  /**
   * A computer that fell asleep says nothing, so the engine is asked, and then waited for. False
   * when it isn't time for either.
   */
  async #look(): Promise<boolean> {
    if (this.#dueRuns() > this.#parts.now()) return false;
    const { kept } = this.#host;
    const socket = this.#socket();
    if (socket) {
      const here = await this.#isHere(socket);
      const now = this.#parts.now();
      if (here) this.#change((runs) => runs.filter(({ at }) => at + KEEP_MS > now), now + AWAY_MS);
      else this.#shut(socket, CLOSED.silent, "silent", AWAY_MS - BACK_MS);
      return true;
    }
    const { at, runs } = kept.get<Away>("away")!;
    // Written down first, so that it is said once whatever comes of it.
    const told = runs.map((run): Run => (waits(run) ? { ...run, told: true } : run));
    kept.put("away", { at, runs: told } satisfies Away);
    // Of one thread the newest alone. One with its answer there says nothing beside others at work.
    const lines = new Map<string, Run>();
    const lineOf = (run: Run) => (run.alone ? named(run) : laneOf(run));
    for (const run of runs.filter(waits)) {
      const line = lineOf(run);
      const works = runs.findLast((one) => !one.whole && lineOf(one) === line);
      lines.set(line, works ?? run);
    }
    await Promise.allSettled(
      [...lines.values()].map(async (run) => {
        const link = kept.get<Link>(`link:${run.linkId}`);
        if (!link) return;
        const room = this.#parts.installation(link.installationId);
        if (!run.whole) await room.away(this.#id, run);
        // Beside its answer only the sign that it works may still stand, and none at an address. What
        // stands there of one that waits stays.
        else if (!run.alone && !this.#waiting().some(besides(run)))
          await room.send(this.#id, signGone(run));
      }),
    );
    return true;
  }
  #isHere(socket: RoomSocket): Promise<boolean> {
    return new Promise((resolve) => {
      const settle = (here: boolean) => {
        clearTimeout(timer);
        this.#heard = () => {};
        resolve(here);
      };
      const timer = setTimeout(() => settle(false), HERE_MS);
      this.#heard = () => settle(true);
      if (!this.#frame(socket, { t: "here" })) settle(false);
    });
  }

  // --- Questions that wait for their computer ----------------------------------------------------

  /** Their ids, as the store has them, the oldest first. `at` is when each was asked. */
  #waiting(): Run[] {
    return (this.#ids ??= this.#host.kept.get<Run[]>("held") ?? []);
  }
  #keepWaiting(runs: Run[]): void {
    const { kept } = this.#host;
    if (runs.length > 0) kept.put("held", runs);
    else kept.delete("held");
    this.#ids = runs;
    if (runs.length > 0) return;
    this.#rest?.();
    this.#rest = undefined;
  }
  /** When its person is told that it waits, and then that it won't run. */
  #dueHeld(run: Run): number {
    if (!run.told) return run.at + SAY_MS;
    // One the engine has just been given has the time any question has.
    return run.at + HOLD_MS + (this.#open.has(named(run)) ? CHAT_GOT_MS : 0);
  }
  /** Holds a question whose computer isn't there. False when it can't wait: then it won't run. */
  #hold(delivery: ChatDelivery, at: number, handed: boolean): boolean {
    if (!("text" in delivery) || !this.#host.kept.get(`link:${delivery.linkId}`)) return false;
    const name = named(delivery);
    // After a restart the id alone can remain. Its original wait ends in the usual way.
    const waiting = this.#waiting();
    if (waiting.some((one) => named(one) === name)) return true;
    if (at + HOLD_MS <= this.#parts.now()) return false;
    const all = [...this.#held.values()].map((one) => one.delivery);
    const { eventId, linkId, senderId, threadId } = delivery;
    const theirs = all.filter((one) => one.senderId === senderId).length;
    const running = this.#runs().filter((run) => run.linkId === linkId).length;
    if (all.length >= MAX_HELD.room || theirs + running >= MAX_HELD.person) return false;
    if (!this.#count("held")) return false;
    this.#held.set(name, { delivery, handed });
    const alone = delivery.reply !== undefined && { alone: true as const };
    this.#keepWaiting([...waiting, { linkId, eventId, threadId, at, ...alone }]);
    this.#alarm();
    this.#stay();
    // It connected while this was being said.
    if (!handed && this.#socket()) this.#pass(name);
    return true;
  }
  /**
   * The host lets a room rest that only waits for its alarm, and then its memory is gone. A timer
   * keeps it only from the compatibility date 2026-10-01 on (`wrangler.jsonc`).
   */
  #stay(): void {
    const last = Math.max(...this.#waiting().map(({ at }) => at)) + HOLD_MS + CHAT_GOT_MS;
    this.#rest ??= this.#host.after(Math.max(last - this.#parts.now(), 1_000), () => {
      this.#rest = undefined;
      if (this.#held.size > 0) this.#stay();
    });
  }
  /** Hands it to the engine that is there now, as any other delivery. */
  #pass(name: string): void {
    const open = this.#open.get(name);
    if (open) return open.again?.();
    const held = this.#held.get(name);
    if (!held) return;
    const given = this.#hand(held.delivery, held.handed);
    held.handed = true;
    void given.then((result) => {
      if (!UNHEARD.has(result)) this.#came(name, result);
    });
  }
  /** What came of one that waited. Its sign stands already, unless its person read that it waits. */
  #came(name: string, result: Delivered): void {
    const held = this.#held.get(name);
    if (!held) return;
    this.#held.delete(name);
    const waiting = this.#waiting();
    const run = waiting.find((one) => named(one) === name);
    this.#keepWaiting(waiting.filter((one) => one !== run));
    if (run && (result !== "running" || run.told))
      this.#tell({ ...run, ...replyOf(held.delivery) }, result);
  }
  /** Takes what is held off the list. Nothing of it runs, also when the engine has it. */
  #letGo(matches: (one: Run, delivery?: ChatDelivery) => boolean, why: Over): HeldRun[] {
    // One the engine was just given goes too, unless its word of it comes first.
    for (const [name, one] of this.#open) {
      const { delivery } = one;
      if ("text" in delivery && !this.#held.has(name) && matches({ ...delivery, at: 0 }, delivery))
        one.over = why;
    }
    const waiting = this.#waiting();
    const gone = waiting.filter((one) => matches(one, this.#held.get(named(one))?.delivery));
    if (gone.length === 0) return [];
    this.#keepWaiting(waiting.filter((one) => !gone.includes(one)));
    return gone.map((run) => this.#forget(run));
  }
  /** Its words go. From here on the engine may only end it. */
  #forget(run: Run): HeldRun {
    const name = named(run);
    const held = this.#held.get(name);
    this.#held.delete(name);
    this.#open.get(name)?.settle("ended");
    // With no words left, nobody knows whether it was handed over.
    if (held?.handed !== false) this.#tooLate(run);
    return { ...run, ...replyOf(held?.delivery) };
  }
  /** Whatever the engine says of it later is refused, and it ends what runs there. */
  #tooLate({ eventId, linkId }: { eventId: string; linkId: string }): void {
    this.#keepLate(linkId, eventId);
    // One that connected anew since has read its `ready`, and says nothing more of it.
    const socket = this.#socket();
    if (socket) this.#frame(socket, { t: "late", linkId, eventId });
  }
  /** Its two minutes are over, or its words went as this room stopped. */
  #isOver(run: Run): boolean {
    return (
      !this.#held.has(named(run)) || this.#dueHeld({ ...run, told: true }) <= this.#parts.now()
    );
  }
  /** Each person reads that it won't run. */
  #giveUp(runs: Run[], why: "away" | "outdated" = "away"): void {
    if (runs.length === 0) return;
    this.#keepWaiting(
      this.#waiting().filter((one) => !runs.some((run) => named(run) === named(one))),
    );
    for (const run of runs) void this.#tell(this.#forget(run), why);
  }
  /** Says what is due of them. False when nothing is. */
  #lookHeld(): boolean {
    const now = this.#parts.now();
    const waiting = this.#waiting();
    const over = waiting.filter((one) => this.#isOver(one));
    const say = waiting.filter((one) => !over.includes(one) && !one.told && one.at + SAY_MS <= now);
    this.#giveUp(over);
    // Written down first, so that it is said once whatever comes of it.
    if (say.length > 0)
      this.#keepWaiting(
        this.#waiting().map((one) =>
          say.some((run) => named(run) === named(one)) ? { ...one, told: true } : one,
        ),
      );
    // Of one thread the newest alone: they share its line.
    const lines = new Map(say.map((run) => [run.alone ? named(run) : laneOf(run), run]));
    for (const run of lines.values()) void this.#tellHeld(run);
    return over.length + say.length > 0;
  }
  #tellHeld(run: Run, now: Delivered = "held"): Promise<void> {
    return this.#tell({ ...run, ...replyOf(this.#held.get(named(run))?.delivery) }, now);
  }
  /** Shows it at the installation, after all that was said in that thread before. */
  #tell(run: HeldRun, now: Delivered): Promise<void> {
    const lane = laneOf(run);
    const told = (this.#tells.get(lane) ?? Promise.resolve())
      .then(async () => {
        const link = this.#host.kept.get<Link>(`link:${run.linkId}`);
        if (link) await this.#parts.installation(link.installationId).held(this.#id, run, now);
      })
      .catch(() => {})
      .then(() => {
        if (this.#tells.get(lane) === told) this.#tells.delete(lane);
        if (now !== "held" && now !== "running" && !run.alone) this.#signAgain(run);
      });
    this.#tells.set(lane, told);
    this.#host.background(told);
    return told;
  }
  /** The line of one that is over took the sign of whatever else waits or runs in its thread. */
  #signAgain(run: Run): void {
    const there = besides(run);
    const waits = this.#waiting().findLast(there);
    if (waits) return void this.#tellHeld(waits, waits.told ? "held" : "running");
    const runs = this.#runs().findLast((run) => there(run) && !run.whole);
    if (!runs) return;
    if (!runs.told) return void this.#tell(runs, "running");
    const link = this.#host.kept.get<Link>(`link:${run.linkId}`);
    if (link)
      this.#host.background(
        this.#parts
          .installation(link.installationId)
          .away(this.#id, runs)
          .catch(() => {}),
      );
  }
  #deletions(now: number): Map<string, number> {
    for (const [key, until] of this.#deleted) if (until <= now) this.#deleted.delete(key);
    return this.#deleted;
  }
  #takenBack(delivery: ChatDelivery, now: number): boolean {
    if (this.#deleted.size === 0 || !("text" in delivery)) return false;
    const { linkId, sentAt } = delivery;
    const deleted = this.#deletions(now);
    return (
      deleted.has(deletionKey(linkId, delivery)) ||
      (delivery.service === "slack" &&
        delivery.kind === "message" &&
        deleted.has(deletionKey(linkId, { sentAt })))
    );
  }
  async takeBack(linkId: string, question: Question): Promise<void> {
    const now = this.#parts.now();
    this.#deletions(now).set(deletionKey(linkId, question), now + HOLD_MS + CHAT_GOT_MS);
    const gone = this.#letGo(
      (one, delivery) =>
        one.linkId === linkId &&
        ("eventId" in question
          ? one.eventId === question.eventId
          : delivery?.kind === "message" && delivery.sentAt === question.sentAt),
      "taken-back",
    );
    // Slack or Discord may be slow to take a line away, and nobody waits for that.
    for (const run of gone) void this.#tell(run, "taken-back");
  }

  /**
   * Counts one call that writes. In the store, since a room that rests forgets. Ending something is
   * never counted, so it is never refused.
   */
  #count(what: "calls" | "starts" | "idle" | "held", most = A_DAY[what], n = 1): boolean {
    const today = this.#today();
    if (today[what] >= most) return false;
    this.#host.kept.put("today", { ...today, [what]: today[what] + n } satisfies Today);
    this.#wake(today.since + DAY);
    return true;
  }
  #today(): Today {
    const now = this.#parts.now();
    const before = this.#host.kept.get<Today>("today");
    if (!before || now - before.since >= DAY)
      return { since: now, calls: 0, starts: 0, idle: 0, held: 0 };
    // A room of an older version may have kept no count of these.
    return Number.isFinite(before.held) ? before : { ...before, held: 0 };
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
    const socket = this.#host.sockets().find((one) => one.state?.signed);
    return socket && this.#speaks(socket) ? socket : undefined;
  }

  async deliver(delivery: ChatDelivery): Promise<Delivered> {
    const at = this.#parts.now();
    if (!("text" in delivery)) return this.#deliver(delivery, at);
    for (const [name, { until }] of this.#delivered) if (until <= at) this.#delivered.delete(name);
    const name = named(delivery);
    // Whatever became of it since has been said, or will be.
    const before = this.#delivered.get(name);
    if (before) return before.answer;
    if (this.#takenBack(delivery, at)) return "taken-back";
    const answer = this.#deliver(delivery, askedAt(delivery, at));
    this.#delivered.set(name, { answer, until: at + HOLD_MS + CHAT_GOT_MS });
    return answer;
  }

  async #deliver(delivery: ChatDelivery, at: number): Promise<Delivered> {
    const { kind, linkId, threadId } = delivery;
    const waited =
      kind === "stop" && this.#waiting().some((run) => laneOf(run) === laneOf(delivery));
    const ended = kind === "stop" || asksNew(delivery) ? this.#endHeld(delivery) : [];
    const result = await this.#hand(delivery);
    const gone = result === "away" || result === "silent";
    if (result === "taken-back" || (gone && this.#takenBack(delivery, this.#parts.now()))) {
      if (result !== "away") this.#tooLate(delivery);
      // It takes the place of none of them in the thread now, so each is said to be over.
      for (const run of ended) void this.#tell(run, "ended");
      return "taken-back";
    }
    const outdated = gone && this.#isOutdated();
    if (gone && !outdated && this.#hold(delivery, at, result === "silent")) return "held";
    // It may run there all the same, so its answer has to be known from any other.
    if (UNHEARD.has(result) && result !== "away" && (begins(delivery) || settles(delivery)))
      this.#tooLate(delivery);
    // Its word would take the line of those that wait there. This room says both, that one last.
    if (
      WONT.has(result) &&
      "text" in delivery &&
      delivery.reply === undefined &&
      this.#waiting().some(besides(delivery))
    ) {
      void this.#tell({ linkId, eventId: delivery.eventId, threadId, at }, result);
      return "held";
    }
    // The engine alone knows all that runs there, so it hears of the Stop first once it is back. One
    // that is there and said nothing has to come back too: until then nothing of it is taken.
    if (kind === "stop" && gone) {
      const at = this.#parts.now();
      const stopped: Stopped = { at, linkId, threadId };
      this.#host.kept.put(`stop:${linkId}:${threadId}`, stopped);
      this.#wake(at + KEEP_MS);
      this.#change((runs) =>
        runs.filter((run) => run.linkId !== linkId || run.threadId !== threadId),
      );
      const socket = this.#socket();
      if (socket) this.#shut(socket, CLOSED.silent, "silent");
      return result;
    }
    // The engine didn't know of one that only waited here, and that one has ended.
    if (kind === "stop" && result === "duplicate" && waited) return "refused";
    return outdated ? "outdated" : result;
  }
  /**
   * Stop ends every wait in its thread. A new chat ends only earlier questions. Gives those of which
   * nothing is said, as a question typed in the same thread brings a sign of its own there.
   */
  #endHeld(delivery: ChatDelivery): HeldRun[] {
    const { audience, kind, linkId, service, threadId } = delivery;
    // A private conversation is one chat, whichever way or in which thread a question there came. In
    // Slack only what was written there is of it, and not an "Ask" about a message elsewhere.
    const whole = kind !== "stop" && audience === "private";
    const gone = this.#letGo(
      (one, pending) =>
        one.linkId === linkId &&
        (one.threadId === threadId ||
          (whole && (service === "discord" || pending?.direct === true))) &&
        (kind === "stop" || (pending !== undefined && pending.sentAt < delivery.sentAt)),
      "ended",
    );
    const covered = (run: HeldRun) => "text" in delivery && !run.alone && run.threadId === threadId;
    for (const run of gone) if (!covered(run)) void this.#tell(run, "ended");
    return gone.filter(covered);
  }
  #keepLate(linkId: string, eventId: string): void {
    const at = this.#parts.now();
    this.#host.kept.put(`late:${linkId} ${eventId}`, { at, linkId, eventId } satisfies Late);
    this.#wake(at + KEEP_MS);
  }
  /** `before`: the engine may have it already. */
  async #hand(delivery: ChatDelivery, before = false): Promise<Delivered> {
    const { linkId, eventId, threadId } = delivery;
    if (!this.#host.kept.get(`link:${linkId}`)) return "not-linked";
    const press = delivery.kind === "press" && settles(delivery) ? delivery : undefined;
    const card = press?.card;
    // The first press on a card is the one that counts. What comes of it is said once, for both. But
    // a no holds however late it comes: it gives up a Post that the engine hasn't taken.
    for (const open of this.#open.values()) {
      if (open.linkId !== linkId || open.press === undefined) continue;
      const same = card !== undefined && open.press.card === card;
      const no = same
        ? press?.press === "dont"
        : delivery.kind === "stop" && open.threadId === threadId;
      if (no && open.press.posts) open.press.giveUp();
      else if (same) return "running";
    }
    if (!this.#socket() && (card === undefined || this.#isOutdated())) return "away";
    if (!before && this.#open.size >= MAX_OPEN_DELIVERIES) return "full";
    // Its answer might not be posted any more. A stop and a press still go through.
    if (!before && "text" in delivery && this.#today().calls >= CALLS_A_DAY - CALLS_KEPT)
      return "spent";
    const name = `${linkId} ${eventId}`;
    // The engine can ask for no other.
    if ("files" in delivery) {
      const files = delivery.files.filter(
        (file) => chatFileIsTheirs(delivery, file) && !file.unreadable,
      );
      const until = this.#parts.now() + FILE_MS;
      if (files.length > 0) {
        const named: Named = { until, ids: files.map(({ id }) => id) };
        this.#host.kept.put(`file:${linkId}:${eventId}`, named);
        this.#wake(until);
      }
    }
    // Written down first: a room that stops before the engine's word can't know that it came.
    if (card !== undefined) this.#keepLate(linkId, eventId);
    const ms = card === undefined ? CHAT_GOT_MS : (this.#parts.pressMs ?? CHAT_PRESS_MS);
    const frame = card === undefined ? delivery : { ...delivery, until: this.#parts.now() + ms };
    const hands = () => {
      const socket = this.#socket();
      return socket !== undefined && this.#frame(socket, frame);
    };
    return new Promise((resolve) => {
      const settle = (result: Delivered) => {
        clearTimeout(timer);
        this.#open.delete(name);
        if (card !== undefined && !UNHEARD.has(result)) this.#host.kept.delete(`late:${name}`);
        // Here, as the engine's next word may be the end of it.
        if (!UNHEARD.has(result)) this.#has(delivery, result);
        resolve(result);
      };
      // From here on it waits for its computer, or it won't run: whatever the engine says of one
      // that doesn't wait is answered with `late`.
      const timer = setTimeout(() => settle(this.#open.get(name)?.over ?? "silent"), ms);
      // As after its time, but whoever pressed it reads no word of that: the no is theirs too.
      const giveUp = () => {
        clearTimeout(timer);
        this.#open.delete(name);
        const socket = this.#socket();
        if (socket) this.#frame(socket, { t: "late", linkId, eventId });
        resolve("running");
      };
      const pressed = press && {
        press: { card: press.card, posts: press.press === "post", again: hands, giveUp },
      };
      const again = () => {
        this.#open.get(name)!.before = true;
        hands();
      };
      const question = "text" in delivery && { again };
      this.#open.set(name, {
        ...{ delivery, linkId, threadId, settle, before },
        ...question,
        ...pressed,
      });
      if (!hands() && card === undefined) settle("away");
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
    const results = [
      "running",
      "waiting",
      "refused",
      "changed",
      "duplicate",
      "let-go",
      "full",
      "gone",
    ] as const;
    const known = results.find((one) => one === result);
    const open = this.#open.get(name);
    if (open || this.#held.has(name)) {
      if (known) this.#heardOf(name, known);
      // The engine stops what a `late` names, and a duplicate may be of something that runs.
    } else if (known !== "duplicate" && !this.#taken.has(name))
      this.#frame(socket, { t: "late", linkId, eventId });
  }
  /** The engine's word of what it was handed, whether or not that word came in time. */
  #heardOf(name: string, said: ChatGot["result"]): void {
    const open = this.#open.get(name);
    const held = this.#held.get(name);
    const delivery = open?.delivery ?? held?.delivery;
    if (!delivery) return;
    // It has it from before a cut, and the word of that was lost. What came of it follows, as the
    // engine says the last of each message until it knows that this arrived.
    const before = open?.before ?? true;
    const typed = "text" in delivery;
    const again = said === "duplicate" && before && typed && !asksNew(delivery);
    // Nothing runs for a typed "new chat", also when the line that says it began comes first.
    const began = said === "running" && typed && asksNew(delivery);
    const result = again ? "running" : began ? "duplicate" : said;
    if (open) open.settle(result);
    else this.#has(delivery, result);
  }
  /** The engine has it, and said what comes of it. */
  #has(delivery: ChatDelivery, result: Delivered): void {
    const name = named(delivery);
    // A `got` may still come after a send that said as much.
    if (this.#taken.size >= MAX_TAKEN) this.#taken.clear();
    this.#taken.add(name);
    const { eventId, linkId, reply, threadId } = delivery;
    const at = this.#parts.now();
    const alone = reply !== undefined && { alone: true as const };
    if (result === "running" && begins(delivery))
      this.#change((runs) =>
        [...runs, { linkId, eventId, threadId, at, ...alone }].slice(-MAX_RUNS),
      );
    this.#came(name, result);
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

  async ended(...[removed]: Parameters<EnginePort["ended"]>): Promise<HeldRun[]> {
    const { linkId, why } = removed;
    if (!this.#host.kept.get(`link:${linkId}`)) return this.#moved.get(linkId) ?? [];
    const held = this.#over(linkId, why);
    const socket = this.#socket();
    if (!socket) return held;
    if ("t" in removed) this.#frame(socket, removed);
    // Told again it names no place, so the engine hears it with its next `ready`.
    else if (this.#linking === 0) this.#shut(socket, CLOSED.replaced, "replaced");
    else this.#toShut = socket.state!.id;
    return held;
  }
  /** Nothing of this link is handed over from now on. What still waited for its computer. */
  #over(linkId: string, why: ChatEnded | undefined): HeldRun[] {
    this.#unlink(linkId);
    for (const open of this.#open.values())
      if (open.linkId === linkId && open.press) open.over = "ended";
    const held = this.#letGo((one) => one.linkId === linkId, "ended");
    if (why === "moved") {
      // What runs there is answered nowhere any more, so its sign goes as well.
      held.push(...this.#runs().filter((run) => run.linkId === linkId && !run.whole));
      if (held.length > 0) this.#moved.set(linkId, held);
    }
    this.#change((runs) => runs.filter((run) => run.linkId !== linkId));
    // Until the engine says it has it: `ready` tells one that is away now. With no reason that is
    // said by the links it names.
    if (why !== undefined) {
      this.#host.kept.put(`ended:${linkId}`, { why, at: this.#parts.now() });
      this.#wake(this.#parts.now() + KEEP_MS);
    }
    return held;
  }

  async #call(frame: Record<string, unknown>): Promise<Extract<ChatAnswer, { ok: true }>["value"]> {
    this.#tidy();
    const { kept } = this.#host;
    switch (frame.kind) {
      case "start":
        return this.#start(frame.service);
      case "channel":
        return this.#channel(frame.linkId);
      case "finish":
        return this.#finish(frame.request, frame.code);
      case "link": {
        const { keeps, linkId, place, shown } = this.#toLink(frame);
        if (!this.#count("calls")) throw new Refused("full");
        // Here first: an "end" finds it, and once the installation has it a message can come. So the
        // name is asked for before that, as a message could be there before the answer to this. One
        // it keeps stands all the while, whatever comes of this.
        const link: Link = { installationId: place.installationId };
        if (!keeps) kept.put(`link:${linkId}`, link);
        const server = await this.#serverName(place);
        const stood = keeps || kept.get(`link:${linkId}`) !== undefined;
        if (!keeps) this.#unlink(linkId);
        if (!stood) throw new Refused("expired");
        // What it is made of may have been given up meanwhile too.
        this.#toLink(frame);
        if (!keeps) kept.put(`link:${linkId}`, link);
        const linked = await this.#parts
          .installation(place.installationId)
          .link({
            linkId,
            engineId: this.#id,
            request: frame.request as string,
            placeId: place.placeId,
            face: shown,
            ...(keeps && { keeps: true as const }),
            ...(frame.instead === true && { instead: true as const }),
          })
          .catch(() => null);
        if (linked !== true) {
          if (!keeps) this.#unlink(linkId);
          // It may have it and only the answer was lost: then it ends there too.
          if (!keeps && linked === null) {
            kept.put(`ending:${linkId}`, link);
            this.#wake(this.#parts.now() + MINUTE);
          }
          if (linked === null && frame.instead === true) throw new Refused("unsure");
          throw new Refused(linked || "refused");
        }
        kept.delete(`request:${this.#secret(frame.request)}`);
        // That was of the sign-in before this one.
        const old = `left:${place.workspaceId}`;
        if (kept.get<Left>(old)?.now === "unrevoked") kept.delete(old);
        return server ? { server } : null;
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
          this.#unlink(linkId);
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
      case "read-on":
        return this.#readOn(frame.linkId);
      case "read-off": {
        const linkId = String(frame.linkId);
        for (const [name, { read }] of kept.list<Request>("request:"))
          if (read?.linkId === linkId) kept.delete(name);
        const link = kept.get<Link>(`link:${linkId}`);
        if (!link) return null;
        // Here first: from now on nothing that Slack still answers is passed on.
        this.#setReads(linkId, false);
        await this.#parts.installation(link.installationId).readOff(this.#id, linkId);
        return null;
      }
      case "read":
        return this.#read(frame);
      case "send":
        return this.#send(frame);
      default:
        throw new Refused("refused");
    }
  }

  /** What a `link` names, while it can still be linked. */
  #toLink({ face: given, linkId, placeId, request: name, ...asked }: Record<string, unknown>) {
    const { kept } = this.#host;
    const keeps = asked.keeps === true;
    const shown = face(given);
    const request = this.#request(name);
    if (!token(linkId) || !shown) throw new Refused("refused");
    if (request.through && !kept.get(`link:${request.through.linkId}`))
      throw new Refused("expired");
    const place = [request.private, request.shared?.place].find((one) => one?.placeId === placeId);
    if (request.stage !== "finished" || !place) throw new Refused("refused");
    const there = kept.get(`link:${linkId}`) !== undefined;
    if (there !== keeps) throw new Refused(there ? "used" : "refused");
    return { keeps, linkId, place, shown };
  }
  /** What a Discord server is called, where the app was added to it. Passed on and kept nowhere here. */
  async #serverName({ audience, service, workspaceId: server }: ChatServicePlace): Promise<string> {
    if (service !== "discord" || audience !== "shared") return "";
    const { listener } = this.#parts;
    const answer = await listener.call({ call: "server", server }).catch(() => null);
    const name = answer?.ok ? answer.value.name : "";
    return typeof name === "string" ? name.slice(0, 100) : "";
  }

  /** Tells the installation that a link is over, and keeps that in mind until it has it. */
  async #end(linkId: string): Promise<void> {
    const { kept } = this.#host;
    const ending = kept.get<Ending>(`ending:${linkId}`);
    if (!ending) return;
    const { held: before = [], installationId } = ending;
    const gone = this.#letGo((one) => one.linkId === linkId, "ended");
    // Kept until the installation has it: what stands there of them goes with the link.
    if (gone.length > 0) {
      const held = [...before, ...gone.map(({ reply: _, ...run }) => run)];
      kept.put(`ending:${linkId}`, { ...ending, held } satisfies Ending);
    }
    const theirs = [...this.#runs().filter((run) => run.linkId === linkId), ...before, ...gone];
    const left = await this.#parts.installation(installationId).end(this.#id, linkId, theirs);
    kept.delete(`ending:${linkId}`);
    this.#change((runs) => runs.filter((run) => run.linkId !== linkId));
    if (left) this.#left({ now: "revoking", service: "slack", workspaceId: left.revoking, linkId });
  }

  #start(service: unknown): ChatStarted {
    const { settings } = this.#parts;
    if ((service !== "slack" && service !== "discord") || !settings[service])
      throw new Refused("refused");
    return this.#withPage(this.#begin({ service, stage: "new" }));
  }
  #withPage({ request, until }: ChatBegun): ChatStarted {
    return { request, url: `${this.#parts.settings.origin}/link/${request}`, until };
  }
  #begin(given: Omit<Request, "until">): ChatBegun {
    if (this.#host.kept.list("request:").length >= MAX_REQUESTS || !this.#count("starts"))
      throw new Refused("full");
    const secret = randomToken(24);
    const until = this.#parts.now() + REQUEST_MS;
    this.#host.kept.put(`request:${secret}`, { ...given, until } satisfies Request);
    this.#wake(until);
    return { request: `${this.#id}.${secret}`, until };
  }
  /** Who the person is comes from the link the service holds, and never from the engine. */
  async #channel(linkId: unknown): Promise<ChatBegun> {
    const { kept } = this.#host;
    const link = token(linkId) ? kept.get<Link>(`link:${linkId}`) : undefined;
    if (!token(linkId) || !link) throw new Refused("refused");
    const { installationId } = link;
    const service = installationId.startsWith("slack:") ? "slack" : "discord";
    // The one before it was given up, and its hold goes with the new one.
    const before = kept
      .list<Request>("request:")
      .filter(([, request]) => request.through?.linkId === linkId);
    for (const [name] of before) kept.delete(name);
    const through = { linkId, installationId };
    let begun: ChatBegun;
    try {
      begun = this.#begin({ service, stage: "finished", through });
    } catch (refused) {
      // With no new one, that hold has to go by itself.
      for (const [name, request] of before)
        await this.#drop(name.slice("request:".length), request).catch(() => {});
      throw refused;
    }
    const held = await this.#parts
      .installation(installationId)
      .hold({ ...begun, linkId, engineId: this.#id })
      .catch(() => null);
    // It may have been given up meanwhile.
    const still = kept.get<Request>(`request:${this.#secret(begun.request)}`);
    if (held && still?.stage === "finished") return begun;
    await this.#drop(this.#secret(begun.request), {
      ...begun,
      service,
      stage: "finished",
      through,
    }).catch(() => {});
    throw new Refused("refused");
  }

  #setReads(linkId: string, on: boolean): boolean {
    const { kept } = this.#host;
    const link = kept.get<Link>(`link:${linkId}`);
    if (!link) return false;
    if ((link.reads === true) === on) return true;
    const { installationId } = link;
    kept.put(`link:${linkId}`, { installationId, ...(on && { reads: true }) } satisfies Link);
    return true;
  }
  #readOn(linkId: unknown): ChatStarted {
    const { slack } = this.#parts.settings;
    const { kept } = this.#host;
    const link = token(linkId) ? kept.get<Link>(`link:${linkId}`) : undefined;
    if (!slack?.reads || !token(linkId) || !link?.installationId.startsWith("slack:"))
      throw new Refused("refused");
    // The one before it was given up.
    for (const [name, { read }] of kept.list<Request>("request:"))
      if (read?.linkId === linkId) kept.delete(name);
    const read = { linkId, installationId: link.installationId };
    return this.#withPage(this.#begin({ service: "slack", stage: "new", read }));
  }
  /**
   * Only the link's own person, in its own workspace, with both permissions. The sign-in Slack gave
   * is that of the whole workspace, so it is taken in and held as any other: it takes the place of
   * the one before, and only one nobody needs is ended.
   */
  async #finishRead(
    name: string,
    { linkId, installationId }: NonNullable<Request["read"]>,
    until: number,
    signIn: SlackSignIn,
  ): Promise<ChatReadsOn> {
    const { senderId, scopes, workspaceId } = signIn;
    const room = this.#parts.installation(`slack:${workspaceId}`);
    const given = { ...signIn, engineId: this.#id, request: name, until, reads: true as const };
    if (!(await room.install(given))) throw new Refused("refused");
    try {
      if (installationId !== `slack:${workspaceId}`) throw new Refused("not-yours");
      const found = READ_SCOPES.every((one) => scopes.includes(one));
      const channel = found ? await room.readOn(this.#id, linkId, senderId) : null;
      if (channel === null) throw new Refused("refused");
      if (channel === false) throw new Refused("not-yours");
      // Given up, turned off or unlinked while Slack was answering.
      const stands = this.#host.kept.get(`request:${this.#secret(name)}`) !== undefined;
      if (stands && this.#setReads(linkId, true)) return { reading: linkId, name: channel };
      await room.readOff(this.#id, linkId);
      throw new Refused("expired");
    } finally {
      await room.release(this.#id, name).catch(() => {});
    }
  }
  #read(frame: Record<string, unknown>): Promise<ChatRead> {
    const { after, before, linkId, of, threadId } = frame;
    const { settings } = this.#parts;
    if (
      !settings.slack?.reads ||
      !token(linkId) ||
      (of !== "channel" && of !== "thread") ||
      (of === "thread" ? !stableId(threadId) : threadId !== null) ||
      !stableId(before) ||
      (after !== undefined && (of !== "thread" || !stableId(after)))
    )
      throw new Refused("refused");
    const link = this.#host.kept.get<Link>(`link:${linkId}`);
    if (!link?.reads) return Promise.resolve({ messages: null, why: "off" });
    if (!this.#count("calls")) throw new Refused("full");
    return this.#parts
      .installation(link.installationId)
      .read(this.#id, frame as unknown as ChatReadCall)
      .then((read): ChatRead =>
        this.#host.kept.get<Link>(`link:${linkId}`)?.reads ? read : { messages: null, why: "off" },
      );
  }
  async readOver(linkId: string): Promise<void> {
    if (!this.#host.kept.get<Link>(`link:${linkId}`)?.reads) return;
    this.#setReads(linkId, false);
    const socket = this.#socket();
    if (socket) this.#frame(socket, { t: "read-over", linkId });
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
    if (!found || found.stage === "over") throw new Refused("expired");
    return found;
  }
  /**
   * Over from now on. It is kept until its installation lets go of it, or its own time is over there
   * too, so the engine is told of it again and asks once more.
   */
  async #drop(secret: string, { shared: _, ...request }: Request): Promise<void> {
    const { kept } = this.#host;
    const name = `request:${secret}`;
    const { installationId } = request.private ?? request.through ?? {};
    if (installationId === undefined || request.until <= this.#parts.now()) kept.delete(name);
    else kept.put(name, { ...request, stage: "over" } satisfies Request);
    if (installationId === undefined) return;
    await this.#parts.installation(installationId).release(this.#id, `${this.#id}.${secret}`);
    kept.delete(name);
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
            scope: [...SLACK_SCOPES, ...(request.read ? READ_SCOPES : [])].join(","),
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
    given: { state: string; cookie: string | null; code: string | null; no?: NotAllowed },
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
    const code = randomToken();
    this.#host.kept.put(`request:${secret}`, {
      service: request.service,
      until: request.until,
      stage: "returned",
      code: digest(code),
      ...(sealed === false ? given.no && { no: given.no } : { sealed }),
      ...(request.read && { read: request.read }),
    } satisfies Request);
    const socket = sealed === false && this.#socket();
    if (socket) this.#frame(socket, { t: "declined", request: name, why: given.no ?? "refused" });
    return { code };
  }

  async #finish(name: unknown, code: unknown): Promise<ChatFinished | ChatReadsOn> {
    const secret = this.#secret(name);
    const request = this.#request(name);
    if (request.stage === "finished") throw new Refused("used");
    if (request.stage !== "returned" || typeof code !== "string" || digest(code) !== request.code)
      throw new Refused("refused");
    if (request.sealed === undefined) {
      this.#host.kept.delete(`request:${secret}`);
      throw new Refused(request.no ?? "refused");
    }
    const until = this.#parts.now() + REQUEST_MS;
    const { read, service } = request;
    this.#host.kept.put(`request:${secret}`, {
      service,
      until,
      stage: "finished",
      ...(read && { read }),
    } satisfies Request);
    this.#wake(until);
    const theirs = await this.#parts.seal.open(request.sealed, `request ${secret}`);
    if (read) {
      try {
        const signIn = theirs === null ? null : await this.#slackSignIn(theirs);
        if (!signIn || signIn === "admin") throw new Refused(signIn ?? "refused");
        return await this.#finishRead(name as string, read, until, signIn);
      } finally {
        this.#host.kept.delete(`request:${secret}`);
      }
    }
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

  /** The sign-in behind a code of Slack's, which works once. */
  async #slackSignIn(code: string): Promise<SlackSignIn | "admin" | null> {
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
    const { access_token, app_id, bot_user_id, scope, team, authed_user, is_enterprise_install } =
      answer.value;
    const appId = stableId(app_id);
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
    const workspace = record(team)?.name;
    return {
      token: access_token,
      botUserId,
      senderId,
      workspaceId,
      appId,
      workspace: typeof workspace === "string" ? workspace.slice(0, 200) : "",
      scopes: typeof scope === "string" ? scope.split(",") : [],
    };
  }

  async #finishSlack(
    request: string,
    code: string,
    until: number,
  ): Promise<ChatFinished | "admin" | null> {
    const signIn = await this.#slackSignIn(code);
    if (!signIn || signIn === "admin") return signIn;
    const { appId, workspace, workspaceId } = signIn;
    const place = await this.#parts
      .installation(`slack:${workspaceId}`)
      .install({ ...signIn, engineId: this.#id, request, until });
    return (
      place && {
        workspace,
        person: "",
        ...(appId && { appId }),
        places: [{ place, name: "" }],
      }
    );
  }

  /**
   * Who it is, asked once. The sign-in that told us is kept nowhere, and it isn't given back:
   * Discord counts that as the app being removed, which ends every link that person has.
   */
  async #finishDiscord(request: string, code: string, until: number): Promise<ChatFinished | null> {
    const { settings } = this.#parts;
    const { applicationId: id, clientSecret: secret } = settings.discord!;
    const discord = createDiscord(this.#parts.fetch);
    const answer = await discord("token", {
      basic: { id, secret },
      form: {
        grant_type: "authorization_code",
        code,
        redirect_uri: `${settings.origin}/discord/return`,
      },
    });
    const bearer = answer.ok ? answer.value.access_token : null;
    if (typeof bearer !== "string") return null;
    const me = await discord("me", { bearer });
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
        appId: id,
        places: [{ place, name: "" }],
      }
    );
  }

  async placeSeen(
    name: string,
    place: ChatServicePlace,
    at: number,
    later: boolean,
    called: string,
  ): Promise<void> {
    const secret = name.split(".")[1] ?? "";
    const request = this.#host.kept.get<Request>(`request:${secret}`);
    if (request?.stage !== "finished") return;
    if (request.shared && called && !later && request.shared.place.placeId === place.placeId)
      return this.#sendPlace(secret, request.shared, called);
    if (request.shared && (request.shared.later || !later)) return;
    const shared: NonNullable<Request["shared"]> = { place, at, ...(later && { later }) };
    this.#host.kept.put(`request:${secret}`, { ...request, shared } satisfies Request);
    this.#sendPlace(secret, shared, called);
  }
  #sendPlace(secret: string, shared: NonNullable<Request["shared"]>, name = ""): void {
    const socket = this.#socket();
    if (socket)
      this.#frame(socket, { t: "place", request: `${this.#id}.${secret}`, name, ...shared });
  }

  #send(frame: Record<string, unknown>): ChatSendOutcome | Promise<ChatSendOutcome> {
    const { kept } = this.#host;
    const { sendId, linkId, threadId, at, eventId } = frame;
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
    // Taking a card down twice changes nothing. Its result can be a new private message
    // after a restart, so it needs the same protection as a post.
    const { as, status, posted, text } = record(frame.what)!;
    const keep = as !== "card-gone" || (posted === true && typeof text === "string");
    // Refused, a "Working on it" or a card would stand there for hours.
    const ends = as === "card-gone" || (as === "status" && ENDED_AS.has(status));
    const name = `${linkId} ${eventId}`;
    // Its `got` was lost with the connection before, and this says as much.
    this.#heardOf(name, "running");
    const late = typeof eventId === "string" && kept.get(`late:${name}`);
    // Of a press, as nothing of a question's names a card that goes.
    if (late && as === "card-gone") return { outcome: "failed", why: "too-late" };
    let send = frame as unknown as ChatSend;
    const isIts = (run: Run) => run.linkId === linkId && run.eventId === eventId;
    // The engine never heard that all of it was posted.
    if (
      as === "status" &&
      status === "failed" &&
      this.#runs().some((run) => isIts(run) && run.whole)
    )
      send = {
        ...send,
        what: { ...("alone" in send.what && { alone: send.what.alone }), ...DONE },
      };
    // Nothing more comes for it by itself, whatever becomes of this.
    if (eventId !== undefined && (as === "card" || (as === "status" && status !== "working")))
      this.#change((runs) => runs.filter((run) => !isIts(run)));
    // What went before it was given up has its outcome, and keeps it.
    if (late && !kept.get(`send:${sendId}`)) {
      if (!ends) return { outcome: "failed", why: "too-late" };
      // The line at an address of its own already says that it won't run. Elsewhere a sign may still
      // stand, and goes with no other word, unless it is now that of another question.
      const others = [...this.#runs(), ...this.#open.values()].some(
        (one) => one.linkId === linkId && one.threadId === threadId,
      );
      if (others || send.reply !== undefined || "alone" in send.what) return { outcome: "posted" };
      send = { ...send, what: DONE };
    }
    const most = CALLS_A_DAY + (ends ? ENDS_PAST : 0);
    const link = this.#consume({ sendId, at }, linkId, keep, most);
    if ("outcome" in link) return link;
    // After what its thread is being told, or a sign shown late would stand there for ever.
    const work = this.#told(linkId, threadId)
      .then(() => this.#parts.installation(link.installationId).send(this.#id, send))
      .catch((): ChatSendOutcome => ({ outcome: "uncertain" }))
      .then((outcome) => {
        if (keep) this.#settle(sendId, outcome);
        // Looked at anew, as a line from before may still say that this comes later.
        if (send.last && outcome.outcome === "posted")
          this.#change((runs) =>
            runs.map((run) => {
              if (!isIts(run)) return run;
              const { told: _, ...rest } = run;
              return { ...rest, whole: true };
            }),
          );
        this.#sending.delete(sendId);
        return outcome;
      });
    this.#sending.set(sendId, work);
    this.#host.background(work);
    return work;
  }

  #told(linkId: string, threadId: string): Promise<void> {
    return this.#tells.get(laneOf({ linkId, threadId })) ?? Promise.resolve();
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

  async fileOf(linkId: string, fileId: string | null): Promise<string | null> {
    const { kept } = this.#host;
    const link = kept.get<Link>(`link:${linkId}`);
    if (!link || fileId === null) return link?.installationId ?? null;
    const now = this.#parts.now();
    const named = kept
      .list<Named>(`file:${linkId}:`)
      .some(([, { ids, until }]) => until > now && ids.includes(fileId));
    return named ? link.installationId : null;
  }
  async beginFileSend(linkId: string, send: ChatFileSend): Promise<ChatSendOutcome | null> {
    if (!token(send.sendId) || typeof send.at !== "number")
      return { outcome: "failed", why: "refused" };
    // As in `#send`, for what it names.
    const { eventId, sendId } = send;
    if (eventId !== undefined) {
      const { kept } = this.#host;
      this.#heardOf(`${linkId} ${eventId}`, "running");
      if (kept.get(`late:${linkId} ${eventId}`) && !kept.get(`send:${sendId}`))
        return { outcome: "failed", why: "too-late" };
    }
    const link = this.#consume(send, linkId);
    if ("outcome" in link) return link;
    await this.#told(linkId, send.threadId);
    return null;
  }
  async endFileSend(send: ChatFileSend, outcome: ChatSendOutcome): Promise<void> {
    this.#settle(send.sendId, outcome);
  }

  #wake(time: number, anew = false): void {
    const { kept } = this.#host;
    const planned = kept.get<number>("wake");
    if (!anew && planned !== undefined && planned > this.#parts.now() && planned <= time) return;
    kept.put("wake", time);
    kept.wakeAt(Math.min(time, this.#due()));
  }

  /** A request that is over is gone, whether or not `wake` came on time. */
  #tidy(): void {
    const now = this.#parts.now();
    for (const [name, request] of this.#host.kept.list<Request>("request:"))
      if (request.until <= now)
        this.#host.background(this.#drop(name.slice("request:".length), request).catch(() => {}));
    for (const [linkId, [held]] of this.#moved)
      if (held!.at + KEEP_MS <= now) this.#moved.delete(linkId);
  }

  async wake(): Promise<void> {
    const { kept } = this.#host;
    // Not after what is told of them: a slow answer there would hold up all else that is due.
    const held = this.#lookHeld();
    const looked = (await this.#look()) || held;
    const now = this.#parts.now();
    // The rest has its own time.
    if (looked && (kept.get<number>("wake") ?? 0) > now) return this.#alarm();
    this.#tidy();
    for (const socket of this.#host.sockets())
      if (!socket.state?.signed && now - (socket.state?.at ?? 0) >= SIGN_IN_MS)
        this.#dismiss(socket, CLOSED.refused, "no sign-in");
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
    if (next < Infinity) return this.#wake(Math.max(next, now + 1_000), true);
    kept.delete("wake");
    this.#alarm();
  }
}
