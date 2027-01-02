// Slack and Discord on this engine (#4187), through the channel service the build names: linking a
// bot, what comes in, and what goes out. The service passes things on; who may link, what a message
// may start and what may be posted is decided here, from the record. An engine with no link and
// none being made never contacts it.
import type {
  ChatBegun,
  ChatDeclined,
  ChatFailed,
  ChatFinished,
  ChatGot,
  ChatLinked,
  ChatPlaceSeen,
  ChatRead,
  ChatReadOf,
  ChatReadsOn,
  ChatSend,
  ChatSendOutcome,
  ChatServiceFile,
  ChatServicePlace,
  ChatStarted,
  ChatRevoked,
  ChatRevoking,
  ChatUnrevoked,
} from "@clawtrate/core/chat-service";
import {
  CHAT_CARD_MAX,
  CHAT_KEPT_MS,
  CHAT_SEND_MAX_AGE_MS,
  CHAT_SERVER_PATH,
  CHAT_TEXT_MAX_BYTES,
  chatFileIsTheirs,
  chatLength,
  chatPostWords,
  wantsNewChat,
} from "@clawtrate/core/chat-service";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Caller } from "../devices/devices.ts";
import type { EngineRecord } from "../record.ts";
import { readMeta } from "../schema.ts";
import type { DirectCall, ServerClock } from "../server.ts";
import { stateView } from "../state.ts";
import { SERVICE_NAMES, type From } from "../turns/speaker.ts";
import type { Payload, StateView } from "../types.ts";
import type {
  ChatService,
  ServiceLink,
  ServiceLinking,
  ServiceLinkPlace,
  ServiceWaiting,
  ShellServiceLinks,
  TaskFile,
  Turn,
} from "../wire/frames.ts";
import {
  calledAt,
  Chat,
  EVENTS_KEPT_MS,
  isRead,
  stable,
  stableWorkspace,
  USE_REFUSED,
  type ChatLink,
  type ChatNotice,
  type ChatPlace,
  type ChatReceived,
  type ChatWaiting,
  type ChatWorks,
} from "./chat.ts";
import { saidNames } from "./file-names.ts";
import { messagesOf, writtenAfter, type ChannelRead, type ChannelReads } from "./reading.ts";
import { offeredServices, type ChatServiceConfig } from "./service-config.ts";
import { ChatFiles, filesGoing, staysLine, type ChatFilesOptions } from "./service-files.ts";
import {
  deliveredOf,
  discordChecked,
  isChatEnded,
  slackWords,
  type Delivered,
} from "./service-in.ts";
import { chatKey, type ChatKey } from "./service-key.ts";
import { CHAT_HOLD_MS, ChatOut, headOf, postedOf, type ReplyToken } from "./service-out.ts";
import {
  ChatSocket,
  type ChatCallResult,
  type ChatHeard,
  type ChatReadyHeard,
} from "./service-socket.ts";
import { withoutTables } from "./service-tables.ts";
import { NOT_AS_IT_IS } from "./work.ts";

/** Longer than any answer's posts can take, waiting for the service included. */
const POSTING_MS = 6 * CHAT_HOLD_MS;
const NAME_MAX = 80;
/** How long the engine waits to hear that a sign-in at Slack has ended, and then says it never did. */
const REVOKED_MS = 24 * 60 * 60_000;

const NOT_YOURS = "Only an Owner can link a bot, on their own device.";
const NOT_OFFERED = "This engine doesn't offer that service.";
/** Before its work has begun (`chatCallers`). */
const STARTING = "Clawtrate is still starting. Try again in a moment.";
const BUSY = "A bot is being linked right now. Try again in a moment.";
const OVER = "This can't be finished any more. Start again.";
const CHANGED = "That link has changed. Look at it again.";
const REFUSED = "Nothing was linked.";
const cantLink = (bot: string | undefined): string =>
  `${bot ?? "That bot"} can't be linked any more. Choose another bot.`;
const CANT_READ = "A bot can't read that channel.";
const NOT_READING = "Read channel is still off.";
const SETTLED = "This was already settled.";
const REWORDED = "The answer has changed. Look at it again.";
const NOT_OPENED =
  "Clawtrate couldn't open this bot's settings file, so nothing was posted. Close any program using it, then try again.";

/** One person's linking, in memory: with the process it is over, at the service soon after. */
interface Attempt {
  /** What a Cancel names it by. */
  id: string;
  service: ChatService;
  /** The device it began on: no other can finish it. */
  device: string | null;
  request: string;
  /** Null while the service is asked whether it can link a channel without a sign-in. */
  step: ServiceLinking | null;
  /**
   * The person's own link that this goes by, and ends with: their direct messages, or with `reads`
   * the channel its bot is to read, which links nothing.
   */
  through?: ChatLink;
  reads?: true;
  places: { place: ChatServicePlace; name: string; at: number | null }[];
  /** They used the app in another place after the first. */
  later: boolean;
  /** The place that another engine has. */
  elsewhere?: string;
  workspace: string | null;
  person: string | null;
  /** The app's own id at the service, for the card once it is linked. In memory, as that card is. */
  appId?: string;
  /** What ends it when nobody goes on with it, and when that is, by the service's clock. */
  stop: () => void;
  until: number;
}

/** The thread a line of the service's own is in. */
interface Sign {
  linkId: string;
  threadId: string;
  /** What it is about: the service has that as running until it hears what came of it. */
  eventId?: string;
  reply?: string;
  /** Only the address that came with it may be used. */
  alone?: true;
  /** What stands there says that its run waits in Clawtrate. */
  paused?: true;
  /** What stands there says that it won't run, and its person started it in Clawtrate. */
  late?: true;
  /** When its card first went, while nobody knows whether that arrived. */
  unsure?: number;
}

/** Only the timed address book keeps a running command's reply token. */
type WorkingSign = Omit<Sign, "reply"> & { reply?: never };

export interface ChatServicesOptions {
  config: ChatServiceConfig;
  home: string;
  record: EngineRecord;
  /** The record's own. */
  db: DatabaseSync;
  clock: ServerClock;
  onlyAnswers: (agent: string) => boolean;
  /** `ChatOptions.works`. */
  works?: (agent: string) => ChatWorks;
  /** `ChatOptions.look`. */
  look?: (botId: string) => void;
  uploads: ChatFilesOptions["uploads"];
  /** The bytes of a file in a task. */
  bytes: ChatFilesOptions["bytes"];
  notify: (notice: ChatNotice, personId: string | undefined) => void;
  /** What an Owner is shown has changed. */
  changed: () => void;
  log?: (line: string) => void;
  /** The computer the engine runs on, as its sentences name it; none when it wasn't told. */
  computerName?: () => string | undefined;
  network?: () => string;
}

const CALLS = [
  "serviceLinks.start",
  "serviceLinks.channel",
  "serviceLinks.finish",
  "serviceLinks.confirm",
  "serviceLinks.cancel",
  "serviceLinks.bot",
  "serviceLinks.use",
  "serviceLinks.read",
  "serviceLinks.unlink",
  "serviceLinks.retry",
  "serviceLinks.waiting",
  "serviceLinks.run",
  "serviceLinks.post",
  "serviceLinks.dismiss",
  "serviceLinks.again",
] as const;
type ChatCallKind = (typeof CALLS)[number];

/** The calls of an engine that offers a service, before its work has begun. */
export const chatCallers = (
  services: () => ChatServices | undefined,
): Record<ChatCallKind, DirectCall> =>
  Object.fromEntries(
    CALLS.map((kind): [string, DirectCall] => [
      kind,
      async (...given) => services()?.callers[kind](...given) ?? { refused: STARTING },
    ]),
  ) as Record<ChatCallKind, DirectCall>;

const isPlace = (value: unknown, service: ChatService): value is ChatServicePlace => {
  const { audience, installationId, placeId, senderId, ...rest } = (value ?? {}) as Payload;
  return (
    rest.service === service &&
    (audience === "private" || audience === "shared") &&
    [installationId, placeId, senderId].every(stable) &&
    stableWorkspace(service, rest.workspaceId)
  );
};
/** How the event of a link's end is named: what the service forgets that end by. */
const CHAT_ENDED = "ended-";
/** A card's line about its files, whole; the service cuts a longer one. */
const NOTE_MAX = 500;

/** A name the service gave, on one line; null for none. */
const named = (value: unknown): string | null =>
  (typeof value === "string" &&
    value
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
      .trim()
      .slice(0, 200)) ||
  null;
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** The id of what is said of a message once: the same each time, also after a restart. */
const fixedId = (
  what: "card" | "last" | "new chat" | "result",
  { eventId, linkId }: Sign,
): string => createHash("sha256").update(`${what} ${linkId} ${eventId}`).digest("hex");
const addressOf = ({ eventId, linkId, reply, threadId }: Sign) => ({
  linkId,
  threadId,
  ...(eventId !== undefined && { eventId }),
  ...(reply !== undefined && { reply }),
});

/**
 * What the person of a run that ended with no answer can do, and nothing of what the program said.
 * `cantRun`: its bot can't run now, as it is set up.
 */
function failedOf(turn: Turn, now: number, cantRun: boolean): ChatFailed {
  const { failureDetail, failureKind, failureMessage, resetsAt } = turn;
  switch (failureKind) {
    case "usage-limit":
      if (resetsAt === null) return { why: "limit" };
      return resetsAt > now ? { why: "limit", until: resetsAt } : { why: "again" };
    case "not-signed-in":
      return { why: "signed-out" };
    case "model-refused":
      return { why: "model" };
    case "not-found":
    case "home-changed":
    case "auth-required":
    case "choice-needed":
      return { why: "look" };
    default:
      // A line that says what to change has a detail beside it. Those of `NOT_AS_IT_IS`, and why a
      // bot can't run, say it too and have none.
      return {
        why:
          failureKind === "other" &&
          (failureDetail !== undefined || NOT_AS_IT_IS.has(failureMessage) || cantRun)
            ? "look"
            : "again",
      };
  }
}

export class ChatServices {
  readonly chat: Chat;
  readonly #options: ChatServicesOptions;
  readonly #db: DatabaseSync;
  readonly #state: StateView;
  readonly #socket: ChatSocket;
  readonly #out: ChatOut;
  readonly #unsubscribe: () => void;
  readonly #attempts = new Map<string, Attempt>();
  /** Each open event's reply address. Never written down. */
  readonly #tokens = new Map<number, ReplyToken>();
  /** The addresses each card was shown at after "See it". Never written down either. */
  readonly #copies = new Map<number, (ReplyToken & { sendId: string })[]>();
  readonly #results = new Set<string>();
  #retryResults: (() => void) | undefined;
  readonly #recovering = new Set<string>();
  #copyOver = (): void => {};
  /** What forgets the next address whose time is over. */
  #addressOver = (): void => {};
  /** What waits for anyone, as last told, and what looks again when a yes would come too late. */
  #waits = "[]";
  #waitOver = (): void => {};
  #listened = (): void => {};
  /** The face each link was last given, and the links whose end is being told. */
  readonly #faces = new Map<string, string>();
  readonly #ending = new Set<string>();
  /** Whether the service, as it was last there, lets a bot read its linked Slack channel. */
  #canRead = false;
  /** Why the last try to turn reading on changed nothing, by link, until the next. */
  readonly #readEnded = new Map<string, NonNullable<ServiceLink["readEnded"]>>();
  /** The links being made: the service may have one before the record does. */
  readonly #making = new Set<string>();
  /** Each event whose thread says that its bot works, or that it waits, as `chat_signs` has them. */
  readonly #signs = new Map<number, WorkingSign>();
  #key: ChatKey | undefined;
  /** How far the service's clock is ahead of this one, as the last connection began. */
  #ahead = 0;
  /** While it reads what ended there: nothing is said before it knows all of that. */
  #hushed = false;
  #closed = false;

  constructor(options: ChatServicesOptions) {
    const { bytes, clock, config, db, home, record, uploads } = options;
    this.#options = options;
    this.#db = db;
    this.#state = stateView(db);
    const key = () => (this.#key ??= chatKey(home));
    this.#socket = new ChatSocket({
      origin: config.origin,
      key,
      clock,
      wanted: () =>
        this.#attempts.size > 0 ||
        this.#ending.size > 0 ||
        this.#db
          .prepare("SELECT 1 FROM chat_service_links WHERE held = 1 OR gone_at IS NOT NULL")
          .get() !== undefined,
      ready: (ready) => this.#ready(ready),
      heard: (frame) => this.#heard(frame),
      changed: options.changed,
      log: options.log,
      ...(options.network && { network: options.network }),
    });
    const files = new ChatFiles({
      origin: config.origin,
      key,
      clock,
      at: () => this.#served(),
      uploads,
      bytes,
      reach: (ms) => this.#socket.within(ms),
    });
    this.#out = new ChatOut({
      db,
      clock,
      at: () => this.#served(),
      socket: this.#socket,
      files,
      token: (seq) => this.#tokens.get(seq),
      alone: (seq) => this.#alone(seq),
      failed: (linkId, why) => {
        // A refusal can close the last connection before the reply as a whole settles.
        if (isChatEnded(why) && this.#socket.reachable) this.#takeCards();
        if (why === "permission-missing" || isChatEnded(why)) this.#over(linkId, why);
      },
      went: (linkId) => {
        const { changes } = this.#db
          .prepare(
            "UPDATE chat_service_links SET trouble = NULL WHERE id = ? AND trouble = 'permission-missing'",
          )
          .run(linkId);
        if (changes > 0) this.#options.changed();
      },
      written: (seq) => this.#written(seq),
      head: (seq) => this.#head(seq),
    });
    // An address at Discord is in memory alone, so an answer that would need a yes to go there no
    // longer can. Whoever looks at it reads that, in place of a Post that fails.
    db.exec(
      `UPDATE chat_events SET reply_until = 0
       WHERE reply_until > 0 AND EXISTS (
         SELECT 1 FROM chat_links l WHERE l.id = link_id AND l.service = 'discord'
           AND (answer_digest IS NOT NULL OR ifnull(chat_events.audience, l.audience) = 'shared'))`,
    );
    // What the engine before this one left there.
    const signs = db
      .prepare(
        `SELECT seq, link_id, thread_id, event_id, reply_until,
           iif(c.seq IS NULL, NULL, provider_at) AS unsure
         FROM chat_signs JOIN chat_events USING (seq) LEFT JOIN chat_cards c USING (seq)`,
      )
      .all();
    for (const row of signs)
      this.#signs.set(Number(row.seq), {
        linkId: String(row.link_id),
        threadId: String(row.thread_id ?? ""),
        eventId: String(row.event_id),
        ...(row.reply_until !== null && { alone: true }),
        ...(row.unsure !== null && { unsure: Number(row.unsure) }),
      });
    for (const { card } of db
      .prepare(
        "SELECT card FROM chat_offers JOIN chat_cards USING (seq) WHERE gone = 0 AND line = 'post'",
      )
      .all())
      this.#recovering.add(String(card));
    this.chat = new Chat({
      record,
      db,
      onlyAnswers: options.onlyAnswers,
      ...(options.works && { works: options.works }),
      offer: (turnId, line) => this.offerNewChat(turnId, line),
      ...(options.look && { look: options.look }),
      // What became of it is in the record a moment after: the thread's sign goes then.
      post: (reply, how) =>
        this.#out.post(reply, how).finally(() => void setImmediate(() => this.#settle())),
      postMs: POSTING_MS,
      left: (seq) => this.#out.left(seq),
      there: (seq) => this.#out.there(seq),
      files,
      notify: options.notify,
      clock,
      on: () => !this.#closed && offeredServices(config).length > 0,
    });
    // After the record's rows: what ended there is told to the service from here.
    this.#unsubscribe = record.subscribe(() => this.#settle());
    this.#listen();
    this.#settle();
  }

  close(): void {
    this.#unsubscribe();
    for (const { stop } of this.#attempts.values()) stop();
    this.#attempts.clear();
    this.#copyOver();
    this.#retryResults?.();
    this.#addressOver();
    this.#waitOver();
    this.#listened();
    this.chat.close();
    this.#socket.close();
    this.#closed = true;
  }

  /** What the service's clock reads: it takes nothing that says it is from another time. */
  #served(): number {
    return this.#options.clock.now() + this.#ahead;
  }

  /** The links the service may have. */
  #held(): string[] {
    return this.#db
      .prepare("SELECT id FROM chat_service_links WHERE held = 1")
      .all()
      .map((row) => String(row.id));
  }

  #ready(ready: ChatReadyHeard): void {
    const { at, ended, late = [], links, reading = [], reads, requests = [], stopped } = ready;
    this.#results.clear();
    const { proved = -Infinity } = this.#socket;
    const away = at - (proved + this.#ahead);
    this.#ahead = at - this.#options.clock.now();
    // The service takes this engine, so no update is needed to link.
    for (const [device, step] of this.#ended)
      if (step.step === "ended" && step.why === "outdated") this.#ended.delete(device);
    this.chat.setRight();
    this.#canRead = reads === true;
    // Before anything else, as anything else may send. Nothing goes until all of it is read.
    this.#hushed = true;
    try {
      // First, as an answer that waits again with its card isn't stopped, and one on its way is.
      for (const each of late as unknown[]) {
        const { eventId, linkId } = (each ?? {}) as Payload;
        if (stable(linkId) && stable(eventId)) this.#late(linkId, eventId);
      }
      for (const each of stopped as unknown[]) {
        const { linkId, threadId } = (each ?? {}) as Payload;
        if (stable(linkId) && typeof threadId === "string") this.#stopped(linkId, threadId);
      }
      // So long that the service may have forgotten a Stop.
      if (away >= CHAT_KEPT_MS) this.chat.outlived(at - CHAT_KEPT_MS, this.#ahead);
    } finally {
      this.#hushed = false;
    }
    // Of a linking that went with an engine before this one: what its person writes in a place is
    // for their bot again.
    const live = new Set([...this.#attempts.values()].map(({ request }) => request));
    for (const request of requests)
      if (typeof request === "string" && !live.has(request))
        this.#socket.call({ kind: "cancel", request }, () => {});
    // First, as once nothing is left here the engine leaves when each of these is answered.
    const known = new Set(this.#held());
    for (const id of links) if (!known.has(id)) this.#end(id);
    const over = (ended as unknown[]).flatMap((each) => {
      const { linkId, why } = (each ?? {}) as Payload;
      return stable(linkId) && isChatEnded(why) ? [{ linkId, why }] : [];
    });
    // Each is told until the engine says it has it. That goes first: with its last link over the
    // engine leaves.
    for (const { linkId } of over)
      this.#socket.got({ t: "got", linkId, eventId: `${CHAT_ENDED}${linkId}`, result: "gone" });
    for (const { linkId, why } of over) this.#over(linkId, why);
    // One unlinked here, whose answer was lost, is asked for again: the service may still be at it.
    const there = new Set(links);
    for (const { id } of this.chat.links())
      if (!there.has(id) && known.has(id)) this.#over(id, "ended");
    // What only one of the two has as readable is so at neither.
    for (const link of this.chat.links())
      if (isRead(link) !== reading.includes(link.id)) {
        this.chat.setReads(link.id, false);
        this.#unread(link.id);
      }
    // The service may have said meanwhile that this computer can't be reached.
    for (const [seq, { paused: _, ...sign }] of this.#signs) this.#signs.set(seq, sign);
    this.#settle();
  }

  /** Stop was pressed there while this engine was away. The service has taken its lines away. */
  #stopped(linkId: string, threadId: string): void {
    const theirs = [...this.#signs].filter(
      ([, sign]) => sign.linkId === linkId && sign.threadId === threadId,
    );
    // First, so that nothing is said of them on the way.
    for (const [seq] of theirs) this.#signs.delete(seq);
    this.chat.stopped(linkId, threadId);
    for (const [seq, sign] of theirs)
      if (this.chat.outcome(seq) === undefined) this.#signs.set(seq, sign);
      else this.#signOver(seq);
  }

  /**
   * Its person read there that it won't run. Of one that goes on no more is said there. The answer a
   * press was about waits again, and so does its card there.
   */
  #late(linkId: string, eventId: string): void {
    const seq = this.chat.late(linkId, eventId, this.#ahead);
    const sign = seq !== undefined && this.#signs.get(seq);
    if (sign) this.#signs.set(seq, { ...sign, late: true });
  }

  /** The service no longer has the link, or it can't be used there. */
  #over(linkId: string, why: NonNullable<ServiceLink["trouble"]>): void {
    const held = why === "permission-missing" ? 1 : 0;
    // One unlinked here has nothing more to say. One that ended before says why until it is taken
    // off, however often it is told.
    if (held === 0)
      this.#db
        .prepare(
          `DELETE FROM chat_service_links
           WHERE id = ? AND (held = 1 OR trouble IS NULL) AND id NOT IN (SELECT id FROM chat_links)`,
        )
        .run(linkId);
    this.#db
      .prepare("UPDATE chat_service_links SET trouble = ?, held = ? WHERE id = ?")
      .run(why, held, linkId);
    if (held === 0) this.chat.ended(linkId);
    this.#settle();
    this.#options.changed();
  }

  #end(linkId: string): void {
    if (this.#ending.has(linkId) || !this.#socket.reachable) return;
    this.#ending.add(linkId);
    this.#socket.call({ kind: "end", linkId }, (result) => {
      this.#ending.delete(linkId);
      if (typeof result === "string") return;
      if (!result.ok) return this.#socket.update();
      this.#gone(linkId, valueOf<ChatRevoking>(result)?.revoking === true);
      this.#socket.update();
      this.#options.changed();
    });
  }

  /**
   * The link is gone at the service too. While that is still ending the app's sign-in in the
   * workspace, which only the last link's end begins, it stays on the list.
   */
  #gone(linkId: string, revoking: boolean): void {
    const change = revoking
      ? this.#db.prepare(
          `UPDATE chat_service_links SET held = 0, trouble = NULL, gone_at = ?2
           WHERE id = ?1 AND held = 1`,
        )
      : this.#db.prepare("DELETE FROM chat_service_links WHERE id = ?1 AND held = 1");
    change.run(linkId, ...(revoking ? [this.#options.clock.now()] : []));
    this.#listen();
  }

  /** One nobody told the end of for a day says that, and there is nothing more to wait for. */
  #listen(): void {
    const { clock } = this.#options;
    const before = clock.now() - REVOKED_MS;
    this.#db
      .prepare(
        "UPDATE chat_service_links SET trouble = 'unrevoked', gone_at = NULL WHERE gone_at <= ?",
      )
      .run(before);
    const next = this.#db.prepare("SELECT min(gone_at) AS at FROM chat_service_links").get()!.at;
    this.#listened();
    this.#listened =
      next === null
        ? () => {}
        : clock.after(Number(next) - before, () => {
            this.#listen();
            this.#socket.update();
            this.#options.changed();
          });
  }

  /**
   * The sign-in there has ended, or never will by itself: said until its person takes it off. The
   * second also for a link unlinked here whose end the service hasn't answered yet: it tells of a
   * sign-in before it answers, and then has nothing more to say.
   */
  #revoked({ service, t, workspaceId }: ChatRevoked | ChatUnrevoked): void {
    const { changes } = this.#db
      .prepare(
        `${
          t === "revoked"
            ? "DELETE FROM chat_service_links"
            : "UPDATE chat_service_links SET trouble = 'unrevoked', gone_at = NULL, held = 0"
        } WHERE service = ?1 AND workspace_id = ?2 AND (gone_at IS NOT NULL OR (?3 = 'unrevoked'
           AND held = 1 AND id NOT IN (SELECT id FROM chat_links)
           AND id NOT IN (SELECT value FROM json_each(?4))))`,
      )
      .run(text(service), text(workspaceId), t, JSON.stringify([...this.#making]));
    if (changes === 0) return;
    this.#listen();
    this.#socket.update();
    this.#options.changed();
  }

  /** Brings the service in line with the record: links that ended here, faces, cards. */
  #settle(): void {
    if (this.#closed || this.#hushed) return;
    const linked = new Set(this.chat.links().map(({ id }) => id));
    for (const [personId, attempt] of this.#attempts)
      if (attempt.through && !linked.has(attempt.through.id) && attempt.step?.step !== "linking")
        this.#give(personId, attempt, "refused");
    const held = this.#held();
    if (held.length > 0) {
      for (const id of held) if (!linked.has(id) && !this.#making.has(id)) this.#end(id);
      this.#cards();
      this.#pauses();
      this.#unsign();
      this.#retireAddresses();
      this.#dress();
    }
    this.#socket.update();
    this.#told();
  }

  /** Tells each person's apps when what waits for them has changed, also by its time running out. */
  #told(): void {
    const { changed, clock } = this.#options;
    const waits = this.chat.waits();
    const now = JSON.stringify(waits);
    if (now === this.#waits) return;
    this.#waits = now;
    const untils = waits.flatMap(({ until }) => until ?? []);
    this.#waitOver();
    this.#waitOver =
      untils.length === 0
        ? () => {}
        : clock.after(Math.max(Math.min(...untils) - clock.now(), 0), () => {
            // Also when nothing changed, as with a timer a little early.
            this.#waits = "";
            this.chat.sweep();
            this.#settle();
          });
    changed();
  }

  /** The bot's name on its replies, whenever it is another than the service was last given. */
  #dress(): void {
    if (!this.#socket.reachable) return;
    for (const { botId, id } of this.chat.links()) {
      const name = this.#nameOf(botId);
      if (this.#faces.get(id) === name) continue;
      this.#faces.set(id, name);
      this.#socket.call({ kind: "face", linkId: id, face: { name, picture: null } }, (result) => {
        if (typeof result === "string" || !result.ok) this.#faces.delete(id);
        // The service hands outstanding presses over just after ready, before it answers
        // the first call. Until then a post interrupted by a restart may still go.
        if (this.#recovering.size && this.#socket.reachable) {
          this.#recovering.clear();
          this.#takeCards();
        }
      });
    }
  }

  /** The service can't be reached, and where to look: nothing is known of Slack or Discord then. */
  #unreachable(): string {
    const computer = this.#options.computerName?.() ?? "This computer";
    return `${computer} can't reach Clawtrate's server right now. Check its internet connection, then try again.`;
  }

  /** `then`: what it was called, where that is kept. */
  #nameOf(botId: string, then?: string): string {
    const name = then ?? this.#state.bot(botId)?.name ?? "";
    return (
      name
        .replace(/[\p{Cc}\p{Cf}<>&]/gu, "")
        .trim()
        .slice(0, NAME_MAX) || "Clawtrate"
    );
  }

  #heard(frame: ChatHeard): void {
    if (frame.t === "place") return this.#seen(frame);
    if (frame.t === "revoked" || frame.t === "unrevoked") return this.#revoked(frame);
    if (frame.t === "read-over") {
      this.chat.setReads(text(frame.linkId), false);
      return this.#options.changed();
    }
    if (frame.t === "declined") return this.#declined(frame);
    const { eventId, linkId } = frame;
    if (!stable(linkId) || !stable(eventId)) return;
    if (frame.t === "late") {
      this.#late(linkId, eventId);
      return this.#settle();
    }
    const given = deliveredOf(frame);
    const checked =
      given?.place.service === "discord"
        ? this.#options.config.discordKey === undefined
          ? undefined
          : discordChecked(this.#options.config.discordKey, frame, given)
        : given;
    // Its person reads that it won't run, or has. This goes by the service's clock, whatever this one
    // says. One set ahead since the connection began drops good presses until the next connection,
    // and what that took to arrive isn't counted. Only the service's own refusal of what a press
    // posts is exact.
    const { until = Infinity } = checked?.what.kind === "press" ? checked.what : {};
    if (this.#options.clock.now() + this.#ahead >= until) return;
    // By this computer's clock, as everything here compares it with that.
    const reply = checked?.reply && {
      ...checked.reply,
      until: checked.reply.until - this.#ahead,
    };
    if (checked?.placeName !== undefined) this.#called(linkId, checked.placeName);
    const result =
      checked === undefined ? "refused" : this.#take({ ...checked, ...(reply && { reply }) });
    this.#socket.got({ t: "got", linkId, eventId, result });
    // After that word of it, as with its last link over the engine leaves.
    if (checked?.what.kind === "removed") this.#over(linkId, checked.what.why);
  }

  #take({
    direct,
    eventId,
    follows,
    linkId,
    place,
    reply,
    sentAt,
    what,
  }: Delivered): ChatGot["result"] {
    switch (what.kind) {
      case "removed":
        return "gone";
      case "stop":
        return this.chat.stop(place, linkId) ? "refused" : "duplicate";
      case "press": {
        if (what.press === "new-chat")
          return this.#pressed(eventId, linkId, place, sentAt, what.card, reply);
        if (what.press === "see") return this.#see(linkId, place, what.card, reply);
        this.#recovering.delete(eventId);
        const taken = this.chat.press(place, linkId, what.card, what.press === "post", eventId);
        this.#settle();
        return taken;
      }
      case "message":
      case "ask": {
        const [files, theirs] = [
          what.files.filter((file) => chatFileIsTheirs(what, file)),
          what.files.filter((file) => !chatFileIsTheirs(what, file)),
        ];
        // The name of someone else's file is their words too.
        const others = (what.kind === "ask" && !what.own) || theirs.length > 0;
        const said = wordsOf(place.service, what);
        const text = [said, notGiven(theirs)].filter(Boolean).join("\n\n");
        const carries = what.files.some((file) => !file.unreadable);
        if (what.kind === "message" && !carries && wantsNewChat(what.text))
          return this.#asksNew(eventId, linkId, place, reply);
        const came = { linkId, eventId, place, sentAt, reply, direct, ...(follows && { follows }) };
        return this.#receive(came, text, files, others);
      }
    }
  }

  #receive(
    {
      direct,
      eventId,
      follows,
      linkId,
      place,
      reply,
      sentAt,
    }: Omit<Delivered, "what" | "reply"> & { reply: ReplyToken | undefined },
    text: string,
    files: readonly ChatServiceFile[],
    others = false,
  ): ChatGot["result"] {
    if (Buffer.byteLength(text) > CHAT_TEXT_MAX_BYTES) return "refused";
    const received: ChatReceived = this.chat.receive({
      ...place,
      engineId: this.#options.record.engineId,
      linkId,
      eventId,
      text,
      files,
      others,
      direct,
      ...(follows && { follows }),
      sentAt,
      ahead: this.#ahead,
      ...(reply && { replyUntil: reply.until, alone: true }),
    });
    if ("seq" in received) {
      if (reply) {
        this.#tokens.set(received.seq, reply);
        this.#addresses();
      }
      const { threadId } = place;
      const sign: WorkingSign = { linkId, threadId, eventId, ...(reply && { alone: true }) };
      this.#signs.set(received.seq, sign);
      if (received.lost) {
        const line = `Your last chat was ${received.lost} in Clawtrate, so this is a new one.`;
        const to = this.#address(received.seq, sign);
        queueMicrotask(() => this.#tell(to, true, eventId, line));
      }
      this.#db.prepare("INSERT INTO chat_signs (seq) VALUES (?)").run(received.seq);
      // Its sign took the place of one there that waits for its person in Clawtrate.
      if (!reply)
        queueMicrotask(() =>
          this.#standsAgain(
            (one) => one.linkId === linkId && one.threadId === threadId && !one.alone,
          ),
        );
    }
    // After that word of it. An "Ask" at Slack shows no sign, and has read what was said since.
    if (received.result === "duplicate" && !(reply && place.service === "slack"))
      queueMicrotask(() => this.#standsAgain((one) => one.eventId === eventId));
    return received.result;
  }

  /** Their place shows them as at work, also while one waits for its person: that is said again. */
  #standsAgain(is: (sign: Sign) => boolean): void {
    if (this.#closed) return;
    for (const [seq, { paused: _, ...sign }] of this.#signs)
      if (is(sign)) this.#signs.set(seq, sign);
    this.#pauses();
  }

  /**
   * One line to the person alone. In a place others read, only an offer can be that. Cut off on the
   * way it may not have arrived, so it goes once more as the same one, while its address holds.
   */
  #tell(to: Sign, alone: boolean, card: string, text: string, until?: number): void {
    const what: ChatSend["what"] = alone ? { as: "post", text } : { as: "offer", card, text };
    const at = this.#served();
    const now = this.#options.clock.now();
    const send = () => this.#send(to, what, fixedId("new chat", to), at);
    void send().then(async () => {
      if (this.#closed || this.#socket.reachable) return;
      const over = until ?? now + CHAT_HOLD_MS;
      if (await this.#socket.within(over - this.#options.clock.now())) void send();
    });
  }

  #offer(card: string, to: Sign, line: string, seq: number | null): boolean {
    const { clock } = this.#options;
    this.#db.prepare("DELETE FROM chat_offers WHERE at < ?").run(clock.now() - EVENTS_KEPT_MS);
    const { changes } = this.#db
      .prepare("INSERT OR IGNORE INTO chat_offers VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(card, to.linkId, to.threadId, seq, line, seq === null ? 1 : 0, clock.now());
    return changes === 1;
  }

  /** The person typed "new chat". */
  #asksNew(
    eventId: string,
    linkId: string,
    place: Delivered["place"],
    reply: ReplyToken | undefined,
  ): ChatGot["result"] {
    const link = this.chat.hears(place, linkId);
    if (link === undefined) return this.#held().includes(linkId) ? "refused" : "gone";
    const to = { linkId, threadId: place.threadId, eventId, ...(reply && { reply: reply.token }) };
    const line = `New chat. What should ${this.#nameOf(link.botId)} do?`;
    const had = this.#db.prepare("SELECT 1 FROM chat_offers WHERE card = ?").get(eventId);
    if (had === undefined && this.chat.hourFull(linkId)) return "full";
    // Kept by the event, so one handed over twice counts once.
    if (this.#offer(eventId, to, line, null)) this.chat.newChat(linkId, place.threadId);
    const alone = link.audience === "private" || (place.service === "slack" && reply !== undefined);
    // After this engine's word of it: before that it would count as one that runs. Each time, as it
    // may not have arrived.
    queueMicrotask(() => this.#tell(to, alone, eventId, line, reply?.until));
    // Nothing runs, so its place shows no sign of work.
    return "duplicate";
  }

  /**
   * Says in the thread of a turn's message why its chat is closed to the person's accounts, with a
   * button that begins a new chat with the same request. Once for a message.
   */
  offerNewChat(turnId: string, line: string): void {
    const row = this.#db
      .prepare("SELECT seq, link_id, thread_id, event_id FROM chat_events WHERE turn_id = ?")
      .get(turnId);
    if (row === undefined || row.thread_id === null) return;
    const seq = Number(row.seq);
    const reply = this.#tokens.get(seq)?.token;
    const to = {
      linkId: String(row.link_id),
      threadId: String(row.thread_id),
      eventId: String(row.event_id),
      ...(reply !== undefined && { reply }),
    };
    const card = `new-chat-${seq}`;
    if (this.#offer(card, to, line, seq)) void this.#send(to, { as: "offer", card, text: line });
  }

  /** "Start a new chat": once, with the person's own request and nothing else of the old chat. */
  #pressed(
    eventId: string,
    linkId: string,
    place: Delivered["place"],
    sentAt: number,
    card: string,
    reply: ReplyToken | undefined,
  ): ChatGot["result"] {
    if (this.chat.hears(place, linkId) === undefined)
      return this.#held().includes(linkId) ? "refused" : "gone";
    const row = this.#db
      .prepare(
        "UPDATE chat_offers SET used = 1 WHERE card = ? AND link_id = ? AND used = 0 RETURNING *",
      )
      .get(card, linkId);
    if (row === undefined) return "duplicate";
    const threadId = String(row.thread_id);
    this.chat.newChat(linkId, threadId);
    const asked = this.chat.request(Number(row.seq));
    const result =
      asked &&
      this.#receive(
        {
          ...{ linkId, eventId, sentAt, reply, place: { ...place, threadId } },
          direct: asked.direct,
        },
        asked.text,
        asked.files,
      );
    if (result === "full") {
      // Nothing began, so the button is still theirs to press.
      this.#db.prepare("UPDATE chat_offers SET used = 0 WHERE card = ?").run(card);
      return result;
    }
    const text = asked ? String(row.line) : "New chat. Ask again here.";
    const to = { linkId, threadId, ...(reply && { reply: reply.token }) };
    void this.#send(to, { as: "card-gone", card, text });
    if (result !== undefined) return result;
    // Nothing runs. That goes after the word that the press was taken.
    queueMicrotask(() => this.#say({ ...to, eventId }, "done"));
    return "running";
  }

  /** Whether the reply to an event only goes back by the address that came with it. */
  #alone(seq: number): boolean {
    const row = this.#db.prepare("SELECT reply_until FROM chat_events WHERE seq = ?").get(seq);
    return row !== undefined && row.reply_until !== null;
  }

  // --- The card a person sees first -------------------------------------------------------------

  /**
   * Shows each reply that waits for a yes once, and takes back those that are settled. One whose
   * line was cut goes again as the same one, which the service puts up once.
   */
  #cards(): void {
    this.#addresses();
    if (this.#socket.reachable) {
      this.#showCards();
      this.#takeCards();
    }
  }

  /** Lets go of each address that has nothing more to take. */
  #retireAddresses(): void {
    for (const seq of [...this.#tokens.keys(), ...this.#copies.keys()]) {
      const outcome = this.chat.outcome(seq);
      if (outcome === undefined) continue;
      // A press needs its addresses until the service answers, even after the post went.
      if (this.chat.pressed(seq) === undefined) this.#forget(seq);
    }
    this.#addresses();
  }

  /** Forgets each address whose time is over, by itself too: nothing else may happen by then. */
  #addresses(): void {
    const { clock } = this.#options;
    const now = clock.now();
    for (const [seq, { until }] of this.#tokens) if (until <= now) this.#tokens.delete(seq);
    for (const [seq, all] of this.#copies) {
      const left = all.filter(({ until }) => until > now);
      if (left.length > 0) this.#copies.set(seq, left);
      else this.#copies.delete(seq);
    }
    const kept = [...this.#tokens.values(), ...[...this.#copies.values()].flat()];
    const next = Math.min(...kept.map(({ until }) => until));
    this.#addressOver();
    this.#addressOver =
      kept.length === 0 ? () => {} : clock.after(next - now, () => this.#addresses());
  }

  /**
   * Nothing more goes to an answer's addresses, once its last line is there. What failed can still
   * go from Clawtrate, by the address it came with.
   */
  #forget(seq: number): void {
    if (this.#db.prepare("SELECT 1 FROM chat_signs WHERE seq = ?").get(seq) !== undefined) return;
    this.#copies.delete(seq);
    if (!this.chat.goesAgain(seq)) this.#tokens.delete(seq);
  }

  #showCards(): void {
    const db = this.#db;
    for (const { digest, files, link, place, seq, text } of this.chat.asking()) {
      const had = db.prepare("SELECT 1 FROM chat_cards WHERE seq = ?").get(seq);
      const { threadId } = place;
      const { unsure, ...sign } = this.#signs.get(seq) ?? { linkId: link.id, threadId: "" };
      if (threadId === null || (had !== undefined && unsure === undefined)) continue;
      if (unsure !== undefined) this.#signs.set(seq, sign);
      db.prepare("INSERT OR IGNORE INTO chat_cards (seq) VALUES (?)").run(seq);
      const reply = this.#tokens.get(seq)?.token;
      const to: Sign = { linkId: link.id, threadId, ...(reply !== undefined && { reply }) };
      if (sign.eventId !== undefined) to.eventId = sign.eventId;
      const answer = { digest, files, text };
      const card = cardOf(link.service, answer, this.#written(seq), this.#head(seq));
      // Never a part of the words, or of what goes with them: what is pressed is exactly what is
      // posted.
      const long =
        chatLength(link.service, card.text) > CHAT_CARD_MAX[link.service] ||
        (card.note ?? "").length > NOTE_MAX;
      // In a place that is the person's own, a card can't say who else would read it.
      const what: ChatSend["what"] =
        link.audience !== "shared"
          ? { as: "status", status: "waiting" }
          : long
            ? { as: "status", status: "waiting", why: "too-long" }
            : card;
      // The same id and time each time it goes, so it stands there once.
      const at = unsure ?? this.#served();
      const sendId = fixedId("card", { ...to, eventId: digest });
      void this.#send(to, what, sendId, at).then((sent) => {
        const signed = this.#signs.get(seq);
        // Settled meanwhile, its sign is gone already.
        if (this.#closed || signed === undefined) return;
        // Cut off on the way, it may not have arrived.
        if (!this.#socket.reachable) return void this.#signs.set(seq, { ...signed, unsure: at });
        if (what !== card) return;
        const failed = sent !== "unsent" && sent.outcome === "failed";
        // The card in Clawtrate is there all the same: only this place has no sign of it.
        if (failed && sent.why === "too-long") return this.#tooLong(to);
        if (failed && (sent.why !== "away" || !this.#elsewhere(link)))
          return this.#say(to, "waiting");
        // The card takes the working line's place at Discord. At Slack that line is still there.
        this.#signOver(seq);
        if (link.service === "slack") this.#say(to, "done");
        this.#signNext(to);
      });
    }
  }

  /** What a person reads with an answer that was written after a read in its place. */
  #written(seq: number): string {
    const of = this.chat.readFor(seq);
    const row = this.#db
      .prepare(
        `SELECT place FROM chat_events e JOIN chat_service_links l ON l.id = e.link_id
         WHERE e.seq = ?`,
      )
      .get(seq);
    return of === undefined ? "" : writtenAfter(of, named(row?.place));
  }

  /** What stands over an answer that others in Discord read; empty for any other. */
  #head(seq: number): string {
    const row = this.#db
      .prepare(
        `SELECT e.message_id, e.others FROM chat_events e JOIN chat_links l ON l.id = e.link_id
         WHERE e.seq = ? AND l.service = 'discord' AND l.audience = 'shared'`,
      )
      .get(seq);
    const message = row && this.#state.message(String(row.message_id));
    const task = message && this.#state.task(message.taskId);
    if (task === undefined) return "";
    // A mention stands there itself, and what someone else wrote is not what was asked.
    const unseen = this.#alone(seq) && row!.others === 0;
    return headOf(
      this.#nameOf(task.botId, readMeta(this.#db, calledAt(seq))),
      unseen ? message!.text : "",
    );
  }

  /** Takes back each card that is settled, and each whose copy ran out with no answer. */
  #takeCards(): void {
    const { clock } = this.#options;
    const [db, now] = [this.#db, clock.now()];
    const over = db
      .prepare(
        `SELECT c.seq, e.link_id, e.thread_id, e.answer_digest, e.state, l.service, l.held
         FROM chat_cards c JOIN chat_events e ON e.seq = c.seq
         LEFT JOIN chat_service_links l ON l.id = e.link_id
         WHERE c.gone = 0 AND (e.state <> 'asking' OR c.until <= ?)`,
      )
      .all(now);
    for (const row of over) {
      const seq = Number(row.seq);
      if (row.held !== 1) {
        db.prepare("UPDATE chat_cards SET gone = 1 WHERE seq = ?").run(seq);
        this.#forget(seq);
        continue;
      }
      const eventId = this.chat.pressed(seq);
      const missed = eventId === undefined ? undefined : this.#out.missed(seq);
      // A refusal ends the post at the first gap, even while the claim is still open.
      const outcome = this.chat.outcome(seq) ?? (missed?.why ? "failed" : undefined);
      if (eventId !== undefined && outcome === undefined) continue;
      const no =
        row.state === "asking" || (outcome === "ended" && !missed?.part) || outcome === "expired";
      const gone = { as: "card-gone", card: String(row.answer_digest), posted: !no } as const;
      const to = {
        linkId: String(row.link_id),
        threadId: String(row.thread_id ?? ""),
        ...(eventId !== undefined && { eventId }),
      };
      const address = this.#tokens.get(seq);
      const reply = address && now < address.until ? address.token : undefined;
      const copies = this.#copies.get(seq)?.filter(({ until }) => now < until) ?? [];
      if (eventId !== undefined && !no && outcome !== undefined) {
        if (this.#recovering.has(eventId) || this.#results.has(eventId)) continue;
        const targets: { sendId: string; reply?: string }[] = copies.map(({ token, sendId }) => ({
          sendId,
          reply: token,
        }));
        if (row.service === "slack" || reply !== undefined)
          targets.unshift({ sendId: fixedId("result", to), ...(reply !== undefined && { reply }) });
        // The line with "See it" is public. Only the copies get the result.
        else if (!this.#alone(seq)) void this.#send(to, gone);
        if (targets.length === 0) {
          db.prepare("UPDATE chat_cards SET gone = 1 WHERE seq = ?").run(seq);
          continue;
        }
        const { title, line } = chatPostWords(
          outcome,
          SERVICE_NAMES[row.service as ChatService],
          "this channel",
          missed,
        );
        const what = { ...gone, text: line === null ? title : `${title}. ${line}` };
        // A repeat uses the same id for each private copy.
        this.#results.add(eventId);
        const at = Number(db.prepare("SELECT at FROM chat_offers WHERE card = ?").get(eventId)!.at);
        let left = targets.length;
        let full = false;
        for (const target of targets) {
          const { sendId } = target;
          const then = at + this.#ahead;
          this.#socket.call({ kind: "send", ...to, what, ...target, at: then }, (sent) => {
            if (typeof sent === "string") return;
            if (--left === 0) this.#results.delete(eventId);
            if (this.chat.pressed(seq) !== eventId) return;
            if (!sent.ok && sent.why === "full" && clock.now() - at < CHAT_SEND_MAX_AGE_MS) {
              full = true;
              // The per-minute limit comes before the service takes the id. A quiet
              // engine may have no other reason to settle once that minute passes.
              this.#retryResults ??= clock.after(60_000, () => {
                this.#retryResults = undefined;
                this.#settle();
              });
              return;
            }
            const done = left === 0 && !full;
            if (done) db.prepare("UPDATE chat_cards SET gone = 1 WHERE seq = ?").run(seq);
            // A late press can leave the card waiting for a new press at the same address.
            if (outcome !== "posted" && valueOf<ChatSendOutcome>(sent)?.outcome !== "posted")
              return;
            if (done) this.#forget(seq);
            else {
              const pending = this.#copies.get(seq)?.filter((copy) => copy.sendId !== sendId);
              if (pending) this.#copies.set(seq, pending);
            }
          });
        }
        continue;
      }
      db.prepare("UPDATE chat_cards SET gone = 1 WHERE seq = ?").run(seq);
      void this.#send({ ...to, ...(reply !== undefined && { reply }) }, gone).then((sent) => {
        if (this.#closed || sent === "unsent" || sent.outcome !== "posted") return;
        if (this.chat.outcome(seq) !== undefined) this.#forget(seq);
      });
      for (const { token } of copies) void this.#send({ ...to, reply: token }, gone);
    }
    const next = db
      .prepare("SELECT min(until) AS at FROM chat_cards WHERE gone = 0 AND until > ?")
      .get(now)!.at;
    this.#copyOver();
    this.#copyOver =
      next === null ? () => {} : clock.after(Number(next) - now, () => this.#settle());
  }

  /** "See it": the same card at the address the press brought, as often as it is pressed. */
  #see(
    linkId: string,
    place: Delivered["place"],
    card: string,
    reply: ReplyToken | undefined,
  ): ChatGot["result"] {
    if (this.chat.hears(place, linkId) === undefined)
      return this.#held().includes(linkId) ? "refused" : "gone";
    const asked = this.chat
      .asking()
      .find((each) => each.link.id === linkId && each.digest === card);
    const shown =
      asked &&
      this.#db.prepare("SELECT 1 FROM chat_cards WHERE seq = ? AND gone = 0").get(asked.seq);
    if (asked === undefined || shown === undefined) return this.chat.stale(linkId, card);
    if (reply === undefined || reply.until <= this.#options.clock.now()) return "refused";
    const { link, seq } = asked;
    this.#copies.set(seq, [...(this.#copies.get(seq) ?? []), { ...reply, sendId: randomUUID() }]);
    this.#db.prepare("UPDATE chat_cards SET until = ? WHERE seq = ?").run(reply.until, seq);
    const to = { linkId, threadId: asked.place.threadId ?? "", reply: reply.token };
    const shows = cardOf(link.service, asked, this.#written(seq), this.#head(seq));
    void this.#send(to, shows).then((sent) => {
      if (this.#closed || this.chat.outcome(seq) !== undefined) return;
      // Something has to stand where they pressed.
      if (sent !== "unsent" && sent.outcome === "failed") this.#say(to, "waiting");
    });
    this.#settle();
    return "running";
  }

  /** The person isn't in the place to see their card: one line where they chat alone, if they do. */
  #elsewhere({ botId, id, personId, service, workspaceId }: ChatLink): boolean {
    const own = this.chat
      .links()
      .find(
        (link) =>
          link.audience === "private" &&
          link.personId === personId &&
          link.service === service &&
          link.workspaceId === workspaceId,
      );
    // At Discord a private answer only ever follows what the person sent.
    if (own === undefined || service !== "slack") return false;
    const row = this.#db.prepare("SELECT place FROM chat_service_links WHERE id = ?").get(id);
    const place = named(row?.place) ?? "a channel here";
    const text = `${this.#nameOf(botId)} has an answer for ${place}. It waits for you in Clawtrate.`;
    void this.#send({ linkId: own.id, threadId: "" }, { as: "post", text });
    return true;
  }

  /** Resolve the address only for this send. A sign waiting for a reconnect keeps none. */
  #address(seq: number, sign: WorkingSign): Sign {
    const reply = this.#tokens.get(seq);
    if (!reply || reply.until <= this.#options.clock.now()) return sign;
    const { alone: _, ...to } = sign;
    return { ...to, reply: reply.token };
  }

  /**
   * Says in the thread that a run waits for its person in Clawtrate, and that it goes on once they
   * answered. It still runs there, so neither names its event.
   */
  #pauses(): void {
    if (!this.#socket.reachable) return;
    for (const [seq, { paused = false, ...sign }] of this.#signs) {
      if (sign.late) continue;
      const now = this.chat.paused(seq);
      if (now === undefined || now === paused) continue;
      this.#signs.set(seq, { ...sign, ...(now && { paused: true }) });
      const { eventId: _, ...to } = this.#address(seq, sign);
      if (!to.alone) this.#say(to, now ? "waiting" : "working");
    }
  }

  /**
   * Takes away the working or waiting line of each message there is nothing more to come for, and
   * says why where there is no answer. While the service can't be reached it stays there, so that
   * waits.
   */
  #unsign(): void {
    if (!this.#socket.reachable) return;
    for (const [seq, sign] of this.#signs) {
      if (this.chat.outcome(seq) === undefined) continue;
      this.#signs.delete(seq);
      const to = this.#address(seq, sign);
      const what = this.#lastWord(seq, to);
      void this.#send(to, what, fixedId("last", sign)).then(() => {
        if (this.#closed) return;
        // Cut off on the way, it may not have arrived.
        if (!this.#socket.reachable) return void this.#signs.set(seq, sign);
        this.#signOver(seq);
        this.#signNext(sign);
        this.#retireAddresses();
      });
    }
  }

  /** A thread has one sign, and what is over took it from the message that runs there next. */
  #signNext({ linkId, threadId }: Sign): void {
    for (const [seq, sign] of this.#signs) {
      if (sign.linkId !== linkId || sign.threadId !== threadId || sign.alone || sign.late) continue;
      const paused = this.chat.paused(seq);
      if (paused === undefined) continue;
      return this.#say({ linkId, threadId }, paused ? "waiting" : "working");
    }
  }

  #signOver(seq: number): void {
    this.#signs.delete(seq);
    this.#db.prepare("DELETE FROM chat_signs WHERE seq = ?").run(seq);
  }

  /** What is said last of a message in its place. */
  #lastWord(seq: number, { alone, eventId }: Sign): ChatSend["what"] {
    const event = alone && eventId !== undefined && { alone: eventId };
    const why = this.chat.unanswered(seq);
    if (why === undefined) return { as: "status", status: "done", ...event };
    if (typeof why !== "string" && why.failureKind === "engine-restarted")
      return { as: "status", status: "restarted", ...event };
    const failed =
      typeof why === "string"
        ? { why }
        : failedOf(why, this.#options.clock.now(), this.chat.cantRun(why));
    return { as: "status", status: "failed", ...failed, ...event };
  }

  #send(to: Sign, what: ChatSend["what"], sendId: string = randomUUID(), at = this.#served()) {
    const send = { sendId, at, what };
    return this.#out.send({ ...addressOf(to), ...send });
  }

  #say(to: Sign, status: "working" | "waiting" | "done"): void {
    void this.#send(to, { as: "status", status });
  }

  /** An answer waits in Clawtrate because no card there can hold it whole. */
  #tooLong(to: Sign): void {
    void this.#send(to, { as: "status", status: "waiting", why: "too-long" });
  }

  readonly channel: ChannelReads = {
    from: (turnId) => this.chat.fromChannel(turnId),
    read: (turnId, of, signal) => this.#read(turnId, of, signal),
  };

  /** One read for one message, or why there is none. `signal` ends the wait for it. */
  async #read(turnId: string, of: ChatReadOf, signal: AbortSignal): Promise<ChannelRead> {
    const stopped = new Promise<"lost">((resolve) => {
      if (signal.aborted) resolve("lost");
      signal.addEventListener("abort", () => resolve("lost"), { once: true });
    });
    const reached = await Promise.race([this.#socket.within(10_000), stopped]);
    // Asked after that wait, as what may be read is what may be now.
    const reading = this.chat.reading(turnId, of);
    if (typeof reading === "string") return { of, why: reading };
    if (reached !== true) return { of, why: "no-answer" };
    const { after, before, link, threadId } = reading;
    const linkId = link.id;
    const result = await Promise.race([
      this.#socket.ask({
        kind: "read",
        ...{ linkId, of, threadId, before },
        ...(after !== undefined && { after }),
      }),
      stopped,
    ]);
    const answer = valueOf<ChatRead>(result);
    if (answer?.messages === null && answer.why === "off") {
      this.chat.setReads(linkId, false);
      this.#options.changed();
    }
    if (answer?.messages === null && answer.why === "slow-down") return { of, why: "slow-down" };
    const given = messagesOf(answer);
    if (given === undefined)
      return { of, why: this.chat.reading(turnId, of) === "off" ? "off" : "no-answer" };
    if (!this.chat.keepRead(turnId, reading, given.messages)) return { of, why: "off" };
    const name = this.#placeOf(linkId) ?? "it was sent in";
    return { of, name, later: after !== undefined, ...given };
  }

  #placeOf(linkId: string): string | null {
    const row = this.#db.prepare("SELECT place FROM chat_service_links WHERE id = ?").get(linkId);
    return named(row?.place);
  }

  /** Tells the service that nothing of the link's channel may be read, where it could be. */
  #unread(linkId: string): void {
    if (this.#canRead) this.#socket.call({ kind: "read-off", linkId }, () => {});
  }

  /** Off at once, also what was to turn it on. The answer of a read on its way is dropped. */
  #stopReading(linkId: string): void {
    for (const [personId, attempt] of this.#attempts)
      if (attempt.reads && attempt.through?.id === linkId)
        this.#give(personId, attempt, "cancelled");
    this.#readEnded.delete(linkId);
    this.chat.setReads(linkId, false);
    this.#unread(linkId);
  }

  /** Whether a bot may read its linked channel. Slack is asked, by the person who linked it. */
  #changeRead: DirectCall = async ({ linkId, on }, signal, caller) => {
    const from = caller?.from;
    if (from === undefined || from.allowed === "operate") return { refused: NOT_YOURS };
    const personId = this.chat.personOf(from);
    const link = this.chat.links().find((each) => each.id === linkId && each.personId === personId);
    if (personId === undefined || link === undefined || typeof on !== "boolean")
      return { refused: CHANGED };
    if (!on) {
      this.#stopReading(link.id);
      this.#options.changed();
      return { value: null };
    }
    if (this.#who(caller) === undefined) return { refused: NOT_YOURS };
    if (!this.#canRead || !this.chat.readable(link)) return { refused: CANT_READ };
    if (isRead(link)) return { value: null };
    this.#readEnded.delete(link.id);
    const attempt = this.#attempt(personId, caller, link.service, null, link, true);
    if (attempt === undefined) return { refused: BUSY };
    return this.#start(personId, attempt, signal);
  };

  /** The person is back from Slack: it is on once the service says so of this very link. */
  async #finishRead(personId: string, attempt: Attempt, code: string): ReturnType<DirectCall> {
    const { id } = attempt.through!;
    const result = await new Promise<true | ChatCallResult>((resolve) =>
      this.#socket.call(
        { kind: "finish", request: attempt.request, code },
        // In the same step as the answer: that it is over can be the very next frame.
        (answered) => {
          const { name, reading } = valueOf<ChatReadsOn>(answered) ?? {};
          if (reading !== id) return resolve(answered);
          if (this.#attempts.get(personId) !== attempt) {
            this.#unread(id);
            return resolve(answered);
          }
          this.chat.setReads(id, true);
          const place = named(name)?.slice(0, NAME_MAX);
          if (place)
            this.#db
              .prepare("UPDATE chat_service_links SET place = ? WHERE id = ?")
              .run(`#${place}`, id);
          resolve(true);
        },
      ),
    );
    if (this.#attempts.get(personId) !== attempt) return { refused: OVER };
    if (result === true) {
      attempt.stop();
      this.#attempts.delete(personId);
      this.#settle();
      this.#options.changed();
      return { value: null };
    }
    const other = typeof result !== "string" && !result.ok && result.why === "not-yours";
    const why = whyOf(result);
    this.#readEnded.set(id, other ? "other-account" : readWhy(why));
    this.#give(personId, attempt, why);
    if (why === "expired") return { refused: OVER };
    return { refused: typeof result === "string" ? this.#unreachable() : NOT_READING };
  }

  /** The person a call is from, when they may link. */
  #who(caller: Caller | undefined): { from: From; personId: string } | undefined {
    const from = caller?.from;
    const personId = from && this.chat.linker(from);
    return from && personId !== undefined ? { from, personId } : undefined;
  }

  #step(personId: string, attempt: Attempt, step: ServiceLinking): void {
    if (this.#attempts.get(personId) !== attempt) return;
    attempt.step = step;
    this.#options.changed();
  }

  /** It ends, with nothing linked. What the service still holds of it goes too. */
  #give(
    personId: string,
    attempt: Attempt,
    why: "cancelled" | "expired" | "admin" | "refused" | "outdated" | "unsure",
  ): void {
    if (this.#attempts.get(personId) !== attempt) return;
    attempt.stop();
    this.#attempts.delete(personId);
    if (!attempt.reads)
      this.#ended.set(endedAt(personId, attempt.device), {
        step: "ended",
        service: attempt.service,
        why,
      });
    else if (why === "expired") this.#readEnded.set(attempt.through!.id, why);
    if (attempt.request !== "" && this.#socket.reachable)
      this.#socket.call({ kind: "cancel", request: attempt.request }, () => this.#socket.update());
    else this.#socket.update();
    this.#options.changed();
  }

  /** How each device's last linking ended (`endedAt`), until its person begins another there. */
  readonly #ended = new Map<string, ServiceLinking>();

  #begin: DirectCall = async ({ service }, signal, caller) => {
    const who = this.#who(caller);
    if (who === undefined) return { refused: NOT_YOURS };
    const known = offeredServices(this.#options.config).find((each) => each === service);
    if (known === undefined) return { refused: NOT_OFFERED };
    const { personId } = who;
    const attempt = this.#attempt(personId, caller, known, { step: "browser", service: known });
    if (attempt === undefined) return { refused: BUSY };
    return this.#start(personId, attempt, signal);
  };

  /**
   * One at a time: the newer one takes the place of the older. None while a link is being made: only
   * what comes of it says whether anything changed.
   */
  #attempt(
    personId: string,
    caller: Caller | undefined,
    service: ChatService,
    step: Attempt["step"],
    through?: ChatLink,
    reads = false,
  ): Attempt | undefined {
    const before = this.#attempts.get(personId);
    if (before?.step?.step === "linking") return undefined;
    if (before) this.#give(personId, before, "cancelled");
    const device = caller?.deviceId ?? null;
    this.#ended.delete(endedAt(personId, device));
    const attempt: Attempt = {
      id: randomUUID(),
      service,
      device,
      request: "",
      step,
      ...(through && { through }),
      ...(reads && { reads }),
      places: [],
      later: false,
      workspace: null,
      person: null,
      stop: () => {},
      until: 0,
    };
    this.#attempts.set(personId, attempt);
    this.#options.changed();
    this.#socket.retry();
    return attempt;
  }

  /**
   * A channel at a service where the person's direct messages are linked: they only mention the app
   * there, or use its command. Where the channel service can't do it, they sign in once more, as for
   * a first link.
   */
  #channel: DirectCall = async ({ linkId }, signal, caller) => {
    const who = this.#who(caller);
    if (who === undefined) return { refused: NOT_YOURS };
    const { personId } = who;
    const link = this.chat
      .links()
      .find(
        (each) => each.id === linkId && each.personId === personId && each.audience === "private",
      );
    if (link === undefined) return { refused: CHANGED };
    if (!offeredServices(this.#options.config).includes(link.service))
      return { refused: NOT_OFFERED };
    const attempt = this.#attempt(personId, caller, link.service, null, link);
    if (attempt === undefined) return { refused: BUSY };
    const row = this.#db
      .prepare("SELECT workspace FROM chat_service_links WHERE id = ?")
      .get(link.id);
    attempt.workspace = named(row?.workspace);
    const reached = await this.#socket.within(10_000);
    if (this.#attempts.get(personId) !== attempt) return { refused: OVER };
    const result = await new Promise<ChatCallResult>((resolve) => {
      if (!reached) return resolve("unsent");
      this.#socket.call({ kind: "channel", linkId: link.id }, (answered) => {
        const { request, until } = valueOf<ChatBegun>(answered) ?? {};
        const live = this.#attempts.get(personId) === attempt && !signal.aborted;
        // In the same step as the answer: the place can be the very next frame.
        if (live && lasting(request, until)) {
          attempt.request = request;
          this.#lasts(personId, attempt, until!);
          this.#choose(personId, attempt);
        } else if (typeof request === "string")
          this.#socket.call({ kind: "cancel", request }, () => {});
        resolve(answered);
      });
    });
    if (attempt.request !== "") return { value: { request: attempt.request } };
    if (this.#attempts.get(personId) !== attempt || signal.aborted) {
      this.#give(personId, attempt, "cancelled");
      return { refused: OVER };
    }
    if (typeof result !== "string" && !result.ok && result.why === "refused") {
      delete attempt.through;
      this.#step(personId, attempt, { step: "browser", service: link.service });
      return this.#start(personId, attempt, signal);
    }
    this.#give(personId, attempt, "refused");
    return { refused: typeof result === "string" ? this.#unreachable() : REFUSED };
  };

  /** Asks for the page the person signs in on, or lets the app read their channel. */
  async #start(personId: string, attempt: Attempt, signal: AbortSignal): ReturnType<DirectCall> {
    const reached = await this.#socket.within(10_000);
    if (this.#attempts.get(personId) !== attempt) return { refused: OVER };
    const result: ChatCallResult = reached
      ? await this.#socket.ask(
          attempt.reads
            ? { kind: "read-on", linkId: attempt.through!.id }
            : { kind: "start", service: attempt.service },
        )
      : "unsent";
    const { request, until, url } = valueOf<ChatStarted>(result) ?? {};
    if (this.#attempts.get(personId) !== attempt || signal.aborted) {
      if (typeof request === "string") this.#socket.call({ kind: "cancel", request }, () => {});
      this.#give(personId, attempt, "cancelled");
      return { refused: OVER };
    }
    // Ending the only attempt also ends the connection that reported the version.
    if (!reached && !attempt.reads && this.#socket.outdated) {
      this.#give(personId, attempt, "outdated");
      return { refused: REFUSED };
    }
    // Only an address of the service's own is ever opened.
    if (
      !lasting(request, until) ||
      typeof url !== "string" ||
      !URL.canParse(url) ||
      new URL(url).origin !== this.#options.config.origin
    ) {
      this.#give(personId, attempt, "refused");
      const no = attempt.reads ? NOT_READING : REFUSED;
      return { refused: typeof result === "string" ? this.#unreachable() : no };
    }
    attempt.request = request;
    this.#lasts(personId, attempt, until!);
    return { value: { request, url } };
  }

  /** `until` is by the service's clock. */
  #lasts(personId: string, attempt: Attempt, until: number): void {
    const { clock } = this.#options;
    const ms = Math.min(Math.max(until - this.#ahead - clock.now(), 0), 15 * 60_000);
    attempt.stop();
    attempt.until = until;
    attempt.stop = clock.after(ms, () => this.#give(personId, attempt, "expired"));
  }

  /** The person's own linking, on the device it began on. */
  #theirs(caller: Caller | undefined, request: unknown) {
    const who = this.#who(caller);
    const attempt = who && this.#attempts.get(who.personId);
    return attempt !== undefined &&
      attempt.request !== "" &&
      attempt.request === request &&
      attempt.device === (caller?.deviceId ?? null)
      ? { ...who!, attempt }
      : undefined;
  }

  #finish: DirectCall = async ({ code, request }, _signal, caller) => {
    const theirs = this.#theirs(caller, request);
    if (theirs?.attempt.reads && stable(code))
      return this.#finishRead(theirs.personId, theirs.attempt, code);
    if (theirs === undefined || theirs.attempt.step?.step !== "browser" || !stable(code))
      return { refused: OVER };
    const { attempt, personId } = theirs;
    const result = await this.#socket.ask({ kind: "finish", request: attempt.request, code });
    if (this.#attempts.get(personId) !== attempt) return { refused: OVER };
    const done = valueOf<ChatFinished>(result);
    const places = Array.isArray(done?.places)
      ? done.places.filter((each) => isPlace(each?.place, attempt.service))
      : [];
    if (done === undefined) {
      const why = whyOf(result);
      this.#give(personId, attempt, why);
      if (why === "expired" || why === "cancelled") return { refused: OVER };
      return { refused: typeof result === "string" ? this.#unreachable() : REFUSED };
    }
    attempt.workspace = named(done.workspace);
    attempt.person = named(done.person);
    if (stable(done.appId)) attempt.appId = done.appId;
    // A place seen while this was answered stays the one the person chose.
    attempt.places.push(
      ...places.map(({ name, place }) => ({ place, name: text(name), at: null })),
    );
    this.#lasts(personId, attempt, this.#options.clock.now() + this.#ahead + 10 * 60_000);
    this.#choose(personId, attempt);
    return { value: null };
  };

  /** A linked channel's name, as it is now: Slack says it with a press there, and not before. */
  #called(linkId: string, name: string): void {
    const place = named(name);
    const { changes } = this.#db
      .prepare(
        `UPDATE chat_service_links SET place = ?1
         WHERE id = ?2 AND audience = 'shared' AND ?1 IS NOT NULL AND place IS NOT ?1`,
      )
      .run(place, linkId);
    if (changes > 0) this.#options.changed();
  }

  /** Nothing was allowed in the browser: it is over here too, before anyone presses a button there. */
  #declined({ request, why: said }: ChatDeclined): void {
    const why = said === "admin" ? said : said === "declined" ? "cancelled" : "refused";
    for (const [personId, attempt] of this.#attempts) {
      if (attempt.request !== request) continue;
      if (attempt.reads) this.#readEnded.set(attempt.through!.id, readWhy(why));
      else if (attempt.step?.step !== "browser") return;
      return this.#give(personId, attempt, why);
    }
  }

  /** The first place the person used the app in. It stays that one while they decide. */
  #seen({ at, later, name, place, request }: ChatPlaceSeen): void {
    for (const [personId, attempt] of this.#attempts) {
      if (attempt.request !== request || !isPlace(place, attempt.service)) continue;
      const { through } = attempt;
      if (through && (place.audience !== "shared" || !samePerson(through, place))) return;
      const first = attempt.places.find((each) => each.at !== null);
      if (first === undefined) {
        const when = Number.isFinite(at) ? Math.floor(at) : this.#options.clock.now();
        attempt.places.unshift({ place, name: text(name), at: when });
        // One seen only after the engine was away can say it already.
        attempt.later = later === true;
      } else {
        const names =
          named(name) !== null &&
          named(first.name) === null &&
          first.place.placeId === place.placeId;
        if (!names && (attempt.later || later !== true)) return;
        if (names) first.name = text(name);
        if (later === true) attempt.later = true;
      }
      if (attempt.step?.step !== "browser" && attempt.step?.step !== "linking")
        this.#choose(personId, attempt);
      return;
    }
  }

  /**
   * Shows the place to confirm: the one the person chose, or their private one, unless linked. A link
   * that lacks a permission is asked about again: a sign-in is what repairs it.
   */
  #choose(personId: string, attempt: Attempt): void {
    const { person, places, request, service } = attempt;
    const lacking = this.#db
      .prepare("SELECT id FROM chat_service_links WHERE trouble = 'permission-missing'")
      .all()
      .map(({ id }) => id);
    const mine = this.chat
      .links()
      .filter((link) => link.personId === personId && !lacking.includes(link.id));
    const chosen = places.find(
      ({ at, place }) => at !== null || !mine.some((link) => same(link, place)),
    );
    if (chosen === undefined)
      return this.#step(personId, attempt, { step: "command", service, person });
    const { at, place } = chosen;
    this.#step(personId, attempt, {
      step: "confirm",
      request,
      ...(person !== null && { person }),
      chosenAt: at,
      laterIgnored: attempt.later,
      ...(attempt.elsewhere === place.placeId && { elsewhere: true as const }),
      ...this.#shownPlace(place, attempt.workspace, named(chosen.name)),
    });
  }

  #shownPlace(
    place: Pick<ChatServicePlace, "service" | "workspaceId" | "placeId" | "audience">,
    workspace: string | null,
    name: string | null,
  ): ServiceLinkPlace {
    const { audience, placeId, service, workspaceId } = place;
    const direct = audience === "private";
    return {
      service,
      workspaceId,
      workspace,
      placeId,
      place: direct ? null : name,
      direct,
      audience,
    };
  }

  /** `was` is the bot the person saw there, with `replaces`; `instead` their yes to `elsewhere`. */
  #confirm: DirectCall = async (
    { botId, instead, placeId, replaces, request, was },
    _signal,
    caller,
  ) => {
    const theirs = this.#theirs(caller, request);
    const chosen = theirs?.attempt.places.find(({ place }) => place.placeId === placeId);
    const asked = theirs?.attempt.step;
    if (theirs === undefined || chosen === undefined || asked?.step !== "confirm")
      return { refused: OVER };
    if (typeof botId !== "string" || !this.chat.linkable(botId))
      return { refused: cantLink(this.#state.bot(text(botId))?.name) };
    const { attempt, from, personId } = theirs;
    const { place } = chosen;
    const there = this.chat.links().find((link) => same(link, place));
    if ((there?.id ?? null) !== (replaces ?? null) || (there?.botId ?? null) !== (was ?? null))
      return { refused: CHANGED };
    if (there !== undefined && there.personId !== personId) return { refused: REFUSED };
    // The service has it for this account: it stays the same link, and its bot answers until this
    // engine has written down which one does now. Another account's there is another link.
    const stands = there?.senderId === place.senderId;
    const linkId = stands ? there.id : randomUUID();
    const name = named(chosen.name);
    const shown = this.#shownPlace(place, attempt.workspace, name);
    const title =
      shown.place ?? [SERVICE_NAMES[place.service], attempt.workspace].filter(Boolean).join(" · ");
    if (!stands) {
      this.#making.add(linkId);
      // Written first: whatever happens next, the engine knows of it and can end it at the service.
      this.#db
        .prepare(
          `INSERT INTO chat_service_links (id, service, workspace_id, workspace, place_id, place,
             audience, person_id, bot_id, linked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          linkId,
          place.service,
          place.workspaceId,
          shown.workspace,
          place.placeId,
          shown.place,
          place.audience,
          personId,
          botId,
          this.#options.clock.now(),
        );
    }
    // The answer ends it from here on, and always comes (`CHAT_CALL_MS`).
    attempt.stop();
    this.#step(personId, attempt, { step: "linking", service: place.service, botId });
    const face = { name: this.#nameOf(botId), picture: null };
    const moves = asked.elsewhere === true && instead === true;
    const linked = await new Promise<true | ChatCallResult>((resolve) =>
      this.#socket.call(
        {
          kind: "link",
          linkId,
          request: attempt.request,
          placeId: place.placeId,
          face,
          ...(stands && { keeps: true as const }),
          ...(moves && { instead: true as const }),
        },
        // In the same step as the answer: a message there can be the very next frame.
        (result) => {
          if (typeof result === "string" || !result.ok || this.#attempts.get(personId) !== attempt)
            return resolve(result);
          const server = named(valueOf<ChatLinked>(result)?.server);
          if (stands) {
            const moved =
              this.chat.links().some((link) => link.id === linkId && link.botId === was) &&
              this.chat.move(from, linkId, botId, title);
            if (moved) {
              this.#db
                .prepare(
                  `UPDATE chat_service_links SET bot_id = ?, linked_at = ?, trouble = NULL,
                     workspace = coalesce(?, workspace), place = coalesce(?, place) WHERE id = ?`,
                )
                .run(
                  botId,
                  this.#options.clock.now(),
                  server ?? shown.workspace,
                  shown.place,
                  linkId,
                );
              this.#stopReading(linkId);
            }
            return resolve(moved || result);
          }
          if (server !== null)
            this.#db
              .prepare("UPDATE chat_service_links SET workspace = ? WHERE id = ?")
              .run(server, linkId);
          const to: ChatPlace = { ...place, threadId: null };
          // The service may have said by now that the one before is over.
          const before = this.chat.links().find(({ id }) => id === there?.id)?.id;
          const made = this.chat.link(from, botId, to, title, before, linkId);
          this.#faces.set(linkId, face.name);
          resolve(made !== undefined || result);
        },
      ),
    );
    this.#making.delete(linkId);
    if (linked !== true) {
      const no = typeof linked === "string" || linked.ok ? undefined : linked.why;
      const elsewhere = no === "elsewhere";
      if (!stands && (linked === "unsent" || elsewhere))
        this.#db.prepare("DELETE FROM chat_service_links WHERE id = ?").run(linkId);
      this.#settle();
      if (elsewhere && this.#attempts.get(personId) === attempt) {
        attempt.elsewhere = place.placeId;
        this.#choose(personId, attempt);
        this.#lasts(personId, attempt, attempt.until);
        return { value: null };
      }
      // The service may have ended the one there all the same, and the person has to know.
      const unsure = moves && linked !== "unsent" && (no === undefined || no === "unsure");
      const why = unsure ? "unsure" : whyOf(linked);
      this.#give(personId, attempt, why);
      if (why === "expired") return { refused: OVER };
      return { refused: linked === "unsent" ? this.#unreachable() : REFUSED };
    }
    // What ended in this place before is answered by this link, and so is a sign-in there.
    this.#db
      .prepare(
        `DELETE FROM chat_service_links WHERE id <> ? AND held = 0 AND service = ? AND workspace_id = ?
           AND ((person_id = ? AND place_id = ?) OR gone_at IS NOT NULL OR trouble = 'unrevoked')`,
      )
      .run(linkId, place.service, place.workspaceId, personId, place.placeId);
    this.#listen();
    attempt.stop();
    this.#attempts.delete(personId);
    this.#ended.set(endedAt(personId, attempt.device), {
      step: "linked",
      service: place.service,
      linkId,
      ...(shown.direct && attempt.appId !== undefined && { appId: attempt.appId }),
    });
    this.#settle();
    this.#options.changed();
    return { value: { linkId } };
  };

  /**
   * Ends the one linking it was pressed beside, on the device that shows it. One that is being made
   * goes on: only what comes of it says whether there is a link.
   */
  #cancel: DirectCall = async ({ linkingId }, _signal, caller) => {
    const who = this.#who(caller);
    if (who === undefined) return { refused: NOT_YOURS };
    const { personId } = who;
    const device = caller?.deviceId ?? null;
    const attempt = this.#attempts.get(personId);
    if (attempt?.id !== linkingId || attempt?.device !== device || !attempt.step)
      return { refused: OVER };
    if (attempt.step.step === "linking") return { value: null };
    this.#give(personId, attempt, "cancelled");
    this.#ended.delete(endedAt(personId, device));
    this.#options.changed();
    return { value: null };
  };

  /** `was` is the bot the person saw there. */
  #changeBot: DirectCall = async ({ botId, linkId, was }, _signal, caller) => {
    const who = this.#who(caller);
    if (who === undefined) return { refused: NOT_YOURS };
    if (!this.chat.links().some((link) => link.id === linkId && link.botId === was))
      return { refused: CHANGED };
    if (typeof botId !== "string" || !this.chat.linkable(botId))
      return { refused: cantLink(this.#state.bot(text(botId))?.name) };
    if (!this.chat.move(who.from, text(linkId), botId)) return { refused: CHANGED };
    this.#db
      .prepare("UPDATE chat_service_links SET bot_id = ? WHERE id = ?")
      .run(botId, text(linkId));
    if (botId !== was) this.#stopReading(text(linkId));
    this.#settle();
    this.#options.changed();
    return { value: null };
  };

  /** Real work from the person's own private chat, on or off (`chat/work.ts`). */
  #changeUse: DirectCall = async ({ linkId, on }, _signal, caller) => {
    if (caller?.from === undefined) return { refused: NOT_YOURS };
    if (typeof on !== "boolean") return { refused: CHANGED };
    const why = this.chat.setUse(caller.from, text(linkId), on);
    this.#settle();
    this.#options.changed();
    return why === undefined ? { value: null } : { refused: USE_REFUSED[why] };
  };

  /** Also takes one that ended off the list. Whatever their role is now, it is theirs to end. */
  #unlink: DirectCall = async ({ linkId }, _signal, caller) => {
    const from = caller?.from;
    const personId = from && this.chat.personOf(from);
    const row = this.#db
      .prepare("SELECT held FROM chat_service_links WHERE id = ? AND person_id = ?")
      .get(text(linkId), personId ?? "");
    if (from === undefined || row === undefined) return { refused: CHANGED };
    this.chat.unlink(from, text(linkId));
    this.#db.prepare("UPDATE chat_service_links SET trouble = NULL WHERE id = ?").run(text(linkId));
    // One whose sign-in is still being ended stays until that is over.
    this.#db
      .prepare("DELETE FROM chat_service_links WHERE id = ? AND held = 0 AND gone_at IS NULL")
      .run(text(linkId));
    this.#settle();
    this.#options.changed();
    return { value: null };
  };

  #retry: DirectCall = async (_payload, _signal, caller) => {
    if (this.#who(caller) === undefined) return { refused: NOT_YOURS };
    this.#socket.retry();
    return { value: null };
  };

  /** The calls on the engine's socket. No tool of a bot's reaches one. */
  readonly callers: Readonly<Record<ChatCallKind, DirectCall>> = {
    "serviceLinks.start": (...given) => this.#begin(...given),
    "serviceLinks.channel": (...given) => this.#channel(...given),
    "serviceLinks.finish": (...given) => this.#finish(...given),
    "serviceLinks.confirm": (...given) => this.#confirm(...given),
    "serviceLinks.cancel": (...given) => this.#cancel(...given),
    "serviceLinks.bot": (...given) => this.#changeBot(...given),
    "serviceLinks.use": (...given) => this.#changeUse(...given),
    "serviceLinks.read": (...given) => this.#changeRead(...given),
    "serviceLinks.unlink": (...given) => this.#unlink(...given),
    "serviceLinks.retry": (...given) => this.#retry(...given),
    "serviceLinks.waiting": this.#on(async (from, _seq, { taskId }) => ({
      value: this.chat
        .waiting(from, typeof taskId === "string" ? taskId : undefined)
        .map((each) => this.#waiting(each)),
    })),
    "serviceLinks.run": this.#on(async (from, seq) =>
      this.chat.start(from, seq) ? { value: null } : { refused: SETTLED },
    ),
    "serviceLinks.dismiss": this.#on(async (from, seq) =>
      this.chat.dismiss(from, seq) ? { value: null } : { refused: SETTLED },
    ),
    "serviceLinks.post": this.#on(async (from, seq, { digest }) => {
      if (typeof digest !== "string") return { refused: SETTLED };
      const posting = this.chat.approve(from, seq, digest);
      this.#settle();
      const outcome = await posting;
      if (outcome !== undefined) return { value: { outcome } };
      if (this.chat.heldFor(from, seq)) return { refused: NOT_OPENED };
      const waits = this.chat.waiting(from).some((one) => one.seq === seq && one.reply);
      return { refused: waits ? REWORDED : SETTLED };
    }),
    "serviceLinks.again": this.#on(async (from, seq) => {
      const posting = this.chat.again(from, seq);
      this.#settle();
      const outcome = await posting;
      if (outcome !== undefined) return { value: { outcome } };
      return { refused: this.chat.heldFor(from, seq) ? NOT_OPENED : SETTLED };
    }),
  };

  /** What waits, as its person's apps show it. */
  #waiting({ audience, reply, ...one }: ChatWaiting): ServiceWaiting {
    const { botId, cameAt, linkId, messageId, sentAt, seq, service, stands, taskId, turnId } = one;
    const { readFirst } = one;
    const read = this.chat.readFor(seq);
    const written = this.#written(seq);
    const posted = reply && postedOf({ audience, service, ...reply }, this.#alone(seq), written);
    const { part, why } = this.#out.missed(seq);
    return {
      seq,
      linkId,
      service,
      place: this.#placeOf(linkId),
      botId,
      taskId,
      messageId,
      turnId,
      stands,
      sentAt,
      cameAt,
      ...(reply &&
        posted && {
          reply: {
            text: this.#head(seq) + posted.text,
            files: reply.files,
            stay: posted.stay.map(({ id }) => id),
            digest: reply.digest,
            ...(part && stands !== "posted" && { part: true as const }),
            ...(stands === "failed" && { why }),
            ...(reply.again && { again: true as const }),
            ...(reply.againMs !== undefined && { againMs: reply.againMs }),
          },
        }),
      ...(readFirst && { readFirst }),
      ...(read && { read }),
    };
  }

  /** A call on what waits for its person: `chat` holds each to whose it is. */
  #on(call: (from: From, seq: number, payload: Payload) => ReturnType<DirectCall>): DirectCall {
    return async (payload, _signal, caller) => {
      const { seq } = payload;
      if (caller?.from === undefined) return { refused: NOT_YOURS };
      const answered = await call(
        caller.from,
        Number.isSafeInteger(seq) ? Number(seq) : -1,
        payload,
      );
      this.#settle();
      return answered;
    };
  }

  /** What the person may see of it: undefined for anyone who can't link. */
  shown(from: From | undefined): ShellServiceLinks | undefined {
    const personId = from && this.chat.linker(from);
    if (personId === undefined) return undefined;
    const live = new Map(this.chat.links().map((link) => [link.id, link]));
    const attempt = this.#attempts.get(personId);
    const links = this.#db
      .prepare("SELECT * FROM chat_service_links ORDER BY linked_at, id")
      .all()
      .flatMap((row): ServiceLink[] => {
        const id = String(row.id);
        const link = live.get(id);
        const mine = row.person_id === personId;
        const { trouble } = row;
        // One being made is in `linking`. What ended is its own person's to see.
        if (link === undefined && !mine) return [];
        const making = attempt?.step?.step === "linking";
        if (link === undefined && trouble === null && making) return [];
        const at = {
          service: row.service as ChatService,
          workspaceId: String(row.workspace_id),
          placeId: String(row.place_id),
          audience: row.audience as ServiceLink["audience"],
        };
        const { placeId, ...place } = this.#shownPlace(at, named(row.workspace), named(row.place));
        // One that is on can be turned off, also before the service is there.
        const reads =
          link !== undefined && this.chat.readable(link) && (this.#canRead || isRead(link));
        const readEnded = this.#readEnded.get(id);
        return [
          {
            id,
            ...place,
            // Of a private conversation it is that person's own id.
            ...(mine && { placeId }),
            // Discord names a channel to whoever links it, also one that others there can't see.
            ...(!mine && { place: null, ...(at.service === "discord" && { workspace: null }) }),
            botId: link?.botId ?? String(row.bot_id),
            by: mine ? null : this.#personName(String(row.person_id)),
            linkedAt: link?.linkedAt ?? Number(row.linked_at),
            offers:
              link === undefined
                ? []
                : [...this.chat.offersOf(link), ...(reads ? (["read"] as const) : [])],
            use: link === undefined ? null : this.chat.useOf(link),
            ...(link !== undefined &&
              this.chat.needsUpdate(link) && { needsUpdate: true as const }),
            read: reads
              ? isRead(link)
                ? "on"
                : attempt?.reads && attempt.through?.id === id
                  ? "asking"
                  : "off"
              : null,
            ...(reads && mine && readEnded && { readEnded }),
            trouble: (trouble as ServiceLink["trouble"]) ?? (link === undefined ? "cleanup" : null),
          },
        ];
      });
    const device = from?.device ?? null;
    // Only where it began: no other device can go on with it.
    const here = attempt?.device === device && attempt.step ? attempt : undefined;
    const offered = offeredServices(this.#options.config);
    // One this build no longer offers stays while a link to it does, so it can be unlinked.
    const kept = links.map(({ service }) => service).filter((each) => !offered.includes(each));
    return {
      offered: [...offered, ...new Set(kept)],
      reachable: this.#socket.reachable,
      ...(this.#socket.outdated && { outdated: true as const }),
      ...(offered.includes("discord") && {
        addToServer: `${this.#options.config.origin}${CHAT_SERVER_PATH}`,
      }),
      links,
      cannotLink: this.#state.bots().flatMap(({ id: botId }) => {
        const why = this.chat.notLinkable(botId);
        return why === undefined ? [] : [{ botId, why }];
      }),
      linking: here?.step ?? this.#ended.get(endedAt(personId, device)) ?? null,
      ...(here && { linkingId: here.id }),
      waiting: this.chat
        .waits()
        .filter((each) => each.personId === personId)
        .map(({ at, botId, linkId, seq, stands, taskId }) => ({
          seq,
          linkId,
          botId,
          taskId,
          stands,
          at,
        })),
    };
  }

  #personName(personId: string): string {
    return this.#state.person(personId)?.name ?? "The owner";
  }
}

const endedAt = (personId: string, device: string | null): string =>
  JSON.stringify([personId, device]);

const same = (
  link: ChatPlace,
  place: Pick<ChatServicePlace, "service" | "workspaceId" | "placeId" | "audience">,
): boolean =>
  link.service === place.service &&
  link.workspaceId === place.workspaceId &&
  link.placeId === place.placeId &&
  link.audience === place.audience;

/**
 * The same person, by the same installation of the app: in Slack in the same workspace, in Discord
 * in any server, as their own conversation there is in none.
 */
const samePerson = (link: ChatPlace, place: ChatServicePlace): boolean =>
  link.service === place.service &&
  link.installationId === place.installationId &&
  link.senderId === place.senderId &&
  (link.service === "discord"
    ? place.workspaceId !== "@me"
    : link.workspaceId === place.workspaceId);

/** The id of a linking at the service, with the time it lasts until. */
const lasting = (request: unknown, until: unknown): request is string =>
  typeof request === "string" && stable(request) && Number.isSafeInteger(until);

/** How a linking ends that the service didn't go on with. */
const whyOf = (result: ChatCallResult): "cancelled" | "expired" | "admin" | "refused" => {
  const why = typeof result === "string" || result.ok ? undefined : result.why;
  if (why === "declined") return "cancelled";
  return why === "expired" || why === "admin" ? why : "refused";
};
/** Reading stays off, and the card says only that it couldn't be turned on. */
const readWhy = <Why extends string>(why: Why) =>
  why === "cancelled" ? "refused" : (why as Exclude<Why, "cancelled">);

/** What an answer gave; undefined for a refusal, or for no answer. */
function valueOf<T>(result: ChatCallResult): Partial<T> | undefined {
  if (typeof result === "string" || !result.ok || typeof result.value !== "object")
    return undefined;
  return (result.value ?? undefined) as Partial<T> | undefined;
}

/** The person's words. One they asked about comes after what they asked, and says whose it is. */
function wordsOf(
  service: ChatService,
  what: Extract<Delivered["what"], { kind: "message" | "ask" }>,
): string {
  const said = service === "slack" ? slackWords(what.text) : what.text;
  if (what.kind === "message") return said;
  const whose = `[Someone else wrote this in ${SERVICE_NAMES[service]}, and the person asks about it.]`;
  return [what.question.trim(), what.own ? "" : whose, said].filter(Boolean).join("\n\n");
}

/** What the person and the bot are told of files someone else attached: they are never fetched. */
function notGiven(files: readonly ChatServiceFile[]): string {
  if (files.length === 0) return "";
  const names = saidNames(files.map(({ name }) => name));
  return `[${names} ${files.length === 1 ? "is" : "are"} someone else's, so the bot isn't given ${files.length === 1 ? "it" : "them"}.]`;
}

/** The card for a reply: its exact words and head, as they are posted, and what goes with them. */
function cardOf(
  service: ChatService,
  { digest, files, text }: { digest: string; files: readonly TaskFile[]; text: string },
  written: string,
  head: string,
) {
  const note = [written, noteOf(service, files)].filter(Boolean).join(" ");
  return {
    as: "card",
    card: digest,
    text: head + withoutTables(text),
    ...(note && { note }),
  } as const;
}

/** What a card says of the answer's files. */
function noteOf(service: ChatService, files: readonly TaskFile[]): string {
  const { go, stay } = filesGoing(service, false, files);
  return [
    go.length > 0 ? `With ${go.map(({ name }) => name).join(", ")}.` : "",
    stay.length > 0 ? staysLine(stay) : "",
  ]
    .filter(Boolean)
    .join(" ");
}
