// What a room needs from its host. A room is one engine's or one installation's part of the
// service: a Durable Object on Cloudflare, an object over one SQLite file on Node. Rooms call each
// other through these ports alone, with plain values.
import {
  CHAT_KEPT_MS,
  type ChatDelivery,
  type ChatEnded,
  type ChatFace,
  type ChatFileSend,
  type ChatGot,
  type ChatRead,
  type ChatReadCall,
  type ChatSend,
  type ChatSendOutcome,
  type ChatServiceName,
  type ChatServicePlace,
} from "@clawtrate/core";
import type { Seal } from "./crypto.ts";
import type { Deleted, Heard, ListenerCall } from "./listener/protocol.ts";
import type { CallAnswer } from "./slack.ts";

/** A room's own small store. Each call is done, and lasting, when it returns. */
export interface Kept {
  get<T>(key: string): T | undefined;
  put(key: string, value: unknown): void;
  delete(key: string): void;
  list<T>(prefix: string): [key: string, value: T][];
  /** Calls the room's `wake` at that time. One time for each room, the last one given. */
  wakeAt(time: number): void;
}

export interface Settings {
  /** The service's own origin, https on every real host. */
  origin: string;
  slack?: {
    clientId: string;
    clientSecret: string;
    signingSecret: string;
    /** A bot may read its linked channel, where its person lets it. Absent, nobody is offered it. */
    reads?: true;
  };
  discord?: {
    applicationId: string;
    publicKey: string;
    clientSecret: string;
    /** The listener's own public key. Without it Discord's mentions and messages aren't heard. */
    listenerKey?: string;
  };
}

export interface Parts {
  settings: Settings;
  seal: Seal;
  fetch: typeof fetch;
  now(): number;
  /** Fixed lines and numbers alone. */
  log(line: string): void;
  engine(id: string): EnginePort;
  installation(id: string): InstallationPort;
  listener: ListenerPort;
  /** For a test that can't wait as long as `CHAT_PRESS_MS`. */
  pressMs?: number | undefined;
  /** For a test of a service that is newer than its engines. Absent: `CHAT_PROTOCOL`. */
  protocol?: number | undefined;
  /** What everybody together has used of the host's day. */
  day: { full(): Promise<boolean> };
}

export interface RoomHost {
  kept: Kept;
  /** Work that goes on after the call that began it was answered. */
  background(work: Promise<unknown>): void;
  /** A timer, which keeps the room awake. Gives what stops it. */
  after(ms: number, then: () => void): () => void;
}

/**
 * What came of a delivery: the engine's own word, or why it has none. `spent`: the engine may ask
 * for nothing more today, so no answer could come. `held`: a question that waits for its computer
 * (`InstallationPort.held`). `ended` and `taken-back`: one that waited and won't run, because its
 * person stopped it or deleted it. `outdated`: its engine is too old to sign in.
 */
export type Delivered =
  | ChatGot["result"]
  | "away"
  | "silent"
  | "outdated"
  | "not-linked"
  | "spent"
  | "held"
  | "ended"
  | "taken-back";

export type ChatRemoved = Extract<ChatDelivery, { kind: "removed" }>;

export interface FileSource {
  url: string;
  token?: string;
  max: number;
}

export interface LinkRequest {
  service: ChatServiceName;
  /** Where the browser goes. */
  url: string;
  cookie: string;
}

/** Whether something runs once the engine took it. */
export const begins = (delivery: ChatDelivery): boolean =>
  "text" in delivery || (delivery.kind === "press" && delivery.press === "new-chat");
/** A press on Post or Don't post, which settles the answer on a card. */
export const settles = (delivery: ChatDelivery) =>
  delivery.kind === "press" && (delivery.press === "post" || delivery.press === "dont");
/** Something an engine is at work on: ids, and where its sign stands. Never a word of it. */
export interface Run {
  linkId: string;
  eventId: string;
  threadId: string;
  at: number;
  /** Its sign and its answer are at the address that came with it, and nowhere else. */
  alone?: true;
  /** Its person has read that the computer can't be reached. */
  told?: true;
  /** Its answer is there (`ChatSend.last`), and the engine hasn't said yet that it's over. */
  whole?: true;
}

/** One that waits for its computer, with the address it is answered at, which is in memory alone. */
export type HeldRun = Run & { reply?: string };
/** A question as its service names it when it is deleted: by its event, or by when it was sent. */
export type Question = { eventId: string } | { sentAt: number };

/** What Slack or Discord said in place of a code: an admin has to allow the app, or the person declined. */
export type NotAllowed = "admin" | "declined";

export interface EnginePort {
  deliver(delivery: ChatDelivery): Promise<Delivered>;
  /**
   * The link is over at its installation. What still waited for its computer, which won't run, and
   * what runs there where it `moved`. Told again later, it comes with its reason alone.
   */
  ended(removed: ChatRemoved | Pick<ChatRemoved, "linkId" | "why">): Promise<HeldRun[]>;
  /**
   * Its person deleted a question there. One that waits for its computer won't run, nor one that
   * comes only now, within two minutes and two seconds. One the engine has goes on.
   */
  takeBack(linkId: string, question: Question): Promise<void>;
  /** Slack never confirmed the end of this workspace's sign-in, whose last link was this engine's. */
  unrevoked(service: ChatServiceName, workspaceId: string): Promise<void>;
  /** It has, or the sign-in is someone else's now, after `end` said that it hadn't yet. */
  revoked(service: ChatServiceName, workspaceId: string): Promise<void>;
  /**
   * The first place of a request. `later`: the person has mentioned the app in another one since.
   * `name` is passed on and kept nowhere here.
   */
  placeSeen(
    request: string,
    place: ChatServicePlace,
    at: number,
    later: boolean,
    name: string,
  ): Promise<void>;
  /** Slack doesn't let the app read this link's channel any more. */
  readOver(linkId: string): Promise<void>;
  openLink(request: string, cookie: string | null): Promise<LinkRequest | null>;
  /** The installation a file of this link is read from or goes to, or null. */
  fileOf(linkId: string, fileId: string | null): Promise<string | null>;
  /** Uses up the id of a file's own post: null means go on, anything else is what became of it. */
  beginFileSend(linkId: string, send: ChatFileSend): Promise<ChatSendOutcome | null>;
  endFileSend(send: ChatFileSend, outcome: ChatSendOutcome): Promise<void>;
  /**
   * The one-use code for the device, or null when this return isn't taken. With `no` there is one
   * too, so that the device hears why nothing was linked.
   */
  returned(
    request: string,
    given: { state: string; cookie: string | null; code: string | null; no?: NotAllowed },
  ): Promise<{ code: string } | "refused" | null>;
}

export interface InstallationPort {
  /** Keeps a new sign-in and holds it for one request. Null when it can't be used. */
  install(given: {
    /** Slack's sign-in. Discord gives none that is kept. */
    token?: string;
    botUserId?: string;
    appId?: string | null;
    senderId: string;
    workspaceId: string;
    engineId: string;
    request: string;
    until: number;
    /** To turn Read channel on, and not to link a place. */
    reads?: true;
  }): Promise<ChatServicePlace | null>;
  /** Holds it for one more request of someone whose own link here is this engine's; else false. */
  hold(given: {
    linkId: string;
    engineId: string;
    request: string;
    until: number;
  }): Promise<boolean>;
  /**
   * Makes the link that `request` is for. With `keeps` it is there already and stays as it is.
   * `elsewhere`: another engine has that place, and keeps it without `instead`. Neither that nor
   * false changes anything, and the request can still be used.
   */
  link(given: {
    linkId: string;
    engineId: string;
    request: string;
    placeId: string;
    face: ChatFace;
    keeps?: true;
    instead?: true;
  }): Promise<boolean | "elsewhere">;
  face(engineId: string, linkId: string, face: ChatFace): Promise<boolean>;
  /** Null while this link is there. Else why it is over, where that is known. */
  gone(engineId: string, linkId: string): Promise<{ why?: ChatEnded } | null>;
  /**
   * The workspace whose sign-in went with this link, while its service hasn't confirmed that. The
   * signs of what still ran end too.
   */
  end(engineId: string, linkId: string, runs: Run[]): Promise<{ revoking: string } | null>;
  release(engineId: string, request: string): Promise<void>;
  /**
   * Lets this link's channel be read, after `senderId` allowed it. The channel's name, null when it
   * isn't a public channel the app is in, or false when this isn't the link's own person.
   */
  readOn(engineId: string, linkId: string, senderId: string): Promise<string | false | null>;
  /** At once, also for a read whose answer isn't there yet. */
  readOff(engineId: string, linkId: string): Promise<void>;
  read(engineId: string, call: ChatReadCall): Promise<ChatRead>;
  send(engineId: string, send: ChatSend): Promise<ChatSendOutcome>;
  /** The engine can't be reached: a line in the place of this one's sign. */
  away(engineId: string, run: Run): Promise<void>;
  /**
   * What to show of a question that waits for its computer. `held`: that it does, once that takes a
   * while. `running`: the sign that its bot works. Anything else is what came of it.
   */
  held(engineId: string, run: HeldRun, now: Delivered): Promise<void>;
  /** Taken once it returns; the work goes on after. `full`: everybody's day is used up. */
  slackEvent(envelope: unknown, full: boolean): Promise<void>;
  /** What Slack is answered, where that isn't nothing: what is wrong in a window of ours. */
  slackAction(payload: unknown, full: boolean): Promise<object | void>;
  /** What Discord is answered at once. `signed` is what it sent, byte for byte. */
  discordInteraction(
    interaction: unknown,
    signed: { body: string; signature: string; timestamp: string },
    full: boolean,
  ): Promise<object | null>;
  /** A mention or a direct message, from the listener. Taken once it returns. */
  discordHeard(message: Heard, full: boolean): Promise<void>;
  /** One of those was deleted, says the listener. */
  discordDeleted(message: Deleted): Promise<void>;
  /** The person took the app away at the service, at this time. */
  removed(at: number): Promise<void>;
  /** Where a file named by a delivery is read, for the one request that asks. */
  fileSource(engineId: string, linkId: string, fileId: string): Promise<FileSource | null>;
  /** Slack: where a file goes, and then that it is there. */
  fileTarget(
    engineId: string,
    linkId: string,
    name: string,
    size: number,
  ): Promise<{ url: string; id: string } | null>;
  fileArrived(engineId: string, linkId: string, id: string): Promise<boolean>;
  /** The thread or direct conversation a file with no address of its own goes to, or null. */
  heardFile(engineId: string, linkId: string, threadId: string): Promise<string | null>;
  /** That file is there, or may be. */
  heardFileSent(engineId: string, linkId: string, threadId: string): Promise<void>;
  /** Discord: where a file goes together with its post. */
  discordFile(
    engineId: string,
    linkId: string,
    send: ChatFileSend,
    name: string,
    size: number,
  ): Promise<{ url: string; payload: string } | null>;
}

/** Discord through the bot login, which only the listener holds. */
/** Where it goes is read once its turn comes, as the link may have ended by then. */
export interface HeardFileSend {
  installationId: string;
  engineId: string;
  linkId: string;
  threadId: string;
  name: string;
  size: number;
}
export interface ListenerPort {
  call(call: ListenerCall): Promise<CallAnswer>;
  /** A post of one file and nothing else, streamed through. */
  file(given: HeardFileSend, body: ReadableStream<Uint8Array>): Promise<CallAnswer>;
}

/** The page behind "Open Clawtrate" under a line that says a bot waits. */
export const WAITING_PATH = "/open";
/** Fixed pages for linking a bot. Neither takes any details of the conversation. */
export const SLACK_LINK_PATH = "/open/slack";
export const DISCORD_LINK_PATH = "/open/discord";
export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
/**
 * How long a question waits for its computer, from when it was asked. Its words are in memory
 * meanwhile and nowhere else, so its room stays awake that long. On its way from Discord it waits at
 * the listener no longer than that either.
 */
export const HOLD_MS = 2 * MINUTE;
/** How the id of a link's last event begins, whichever room makes it. */
export const ENDED = "ended-";
/** How long an id and its outcome are kept. */
export const KEEP_MS = CHAT_KEPT_MS;
const MAX_KEYS = 10_000;

/**
 * Deletes what each kind of kept id has outlived, and says when to come back. A kind is read again
 * only once its oldest one is due, and at most two dozen times in its life.
 */
export function sweep(kept: Kept, keeps: Record<string, number>, now: number): number {
  const due = kept.get<Record<string, number>>("due") ?? {};
  for (const [prefix, keep] of Object.entries(keeps)) {
    if (due[prefix] !== undefined && due[prefix] > now) continue;
    let oldest = Infinity;
    for (const [name, { at }] of kept.list<{ at: number }>(prefix))
      if (at + keep <= now) kept.delete(name);
      else oldest = Math.min(oldest, at + keep);
    // A newer one of this kind can't be due before this one, nor before `keep` when there is none.
    due[prefix] = oldest === Infinity ? 0 : Math.max(oldest, now + keep / 24);
  }
  const next = Object.values(due).filter((time) => time > now);
  if (next.length > 0) kept.put("due", due);
  else kept.delete("due");
  return Math.min(Infinity, ...next);
}

/**
 * Work that is given up after `ms`. The limit goes with the work: a timer that stays behind keeps
 * its room awake, and the host counts that time.
 */
export async function within<T>(ms: number, work: (over: AbortSignal) => Promise<T>): Promise<T> {
  const limit = new AbortController();
  const timer = setTimeout(() => limit.abort(), ms);
  try {
    return await work(limit.signal);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * At most `max` in each minute, or each `ms`. Kept in memory: a room that rested starts at none.
 */
export function minuteLimit(max: number, now: () => number, ms = MINUTE) {
  let start = now();
  const counts = new Map<string, number>();
  // Releasing old keys spends no allowance and leaves the next window to its first request.
  const expire = (at = now()) => {
    if (counts.size && at - start >= ms) counts.clear();
  };
  const limit = (key = "") => {
    const at = now();
    // A flood of new keys costs a new start, never the memory.
    if (at - start >= ms || counts.size >= MAX_KEYS) {
      start = at;
      counts.clear();
    }
    const count = counts.get(key) ?? 0;
    if (count >= max) return false;
    counts.set(key, count + 1);
    return true;
  };
  return Object.assign(limit, { expire });
}
