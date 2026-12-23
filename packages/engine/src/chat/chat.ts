// Slack and Discord messages to a linked bot, from receipt to one reply at most (#4187). Off
// unless told otherwise, and reached by nothing yet: the post and the notifications are given to
// it, and only stand-ins are.
//
// One thread is one chat is one task: a message is an ordinary one in its thread's task
// (`chat_threads`, `chat/commands.ts`), and its turn only answers (`chat/limited.ts`). What this
// keeps is where a message came from and what became of its reply, never its words: those are read
// from the task. So what waits, for Start or an approval, still waits after a restart, while a reply
// handed over by then is never sent again.
//
// Whose a link is comes from the record: the original owner, with or without a team, or an Owner of
// the team (`people`). A message from the service is theirs, but holding someone's chat account
// proves little, so it is allowed `operate` at most, the original owner's own too. Linking and
// approving are done in Clawtrate alone, by the same person.
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { localPerson } from "../connections/record.ts";
import type { EngineRecord } from "../record.ts";
import { ENGINE_ID, readMeta, transaction } from "../schema.ts";
import type { ServerClock } from "../server.ts";
import { stateView } from "../state.ts";
import { titleFrom } from "../tasks/commands.ts";
import type { From } from "../turns/speaker.ts";
import type { CommitResult, Payload, StateView, StoredEvent } from "../types.ts";
import type { ChatService } from "../wire/frames.ts";
import { forgetRemovedPeople } from "./tables.ts";

/** An event leaves the record this long after it came, and a message this old is never taken. */
export const EVENTS_KEPT_MS = 30 * 24 * 60 * 60_000;
/** A message later than this waits for its person to press Start. */
export const LATE_MS = 10 * 60_000;
/** Discord takes no reply later than this after its message. */
export const DISCORD_REPLY_MS = 15 * 60_000;
/** Without threads, a private Discord chat this long with no message is over: the next is a new one. */
export const DISCORD_CHAT_MS = 8 * 60 * 60_000;
/** A post with no answer by now may have gone, so what became of it is uncertain. */
export const POST_MS = 60_000;

/** The engine's own bounds on what a service hands it, so it needn't be trusted to hold back. */
export const TEXT_MAX_BYTES = 8 * 1024;
/** At most this many messages of a link, and of all its person's links, that aren't settled. */
export const LINK_OPEN_MAX = 5;
export const PERSON_OPEN_MAX = 20;
/** At most this many messages of a link in any hour, however soon each is settled. */
export const LINK_HOUR_MAX = 60;

/**
 * A message whose reply has not been handed over. Only these can still end. In the words of the
 * index `chat_events_open`, which SQLite takes for nothing worded otherwise.
 */
const OPEN = "state <> 'settled' AND state <> 'claimed'";

/** One place at a service and the one person heard there, each by the service's stable id. */
export interface ChatPlace {
  service: ChatService;
  installationId: string;
  workspaceId: string;
  placeId: string;
  /**
   * The one thread linked, or null for the whole place. A message names the thread it is in or, in
   * Slack, starts: each is a chat of its own.
   */
  threadId: string | null;
  senderId: string;
  /** `private` only where the service itself guarantees that the sender alone sees a reply. */
  audience: "private" | "shared";
}

export interface ChatLink extends ChatPlace {
  id: string;
  personId: string;
  botId: string;
  /** What the place is called. */
  name: string;
  linkedAt: number;
}

/** A verified message, as the service's authenticated link hands it over. */
export interface ChatMessage extends ChatPlace {
  engineId: string;
  linkId: string;
  /** The provider's own id for the event, never one the service or a client made. */
  eventId: string;
  text: string;
  /** When the provider says it was sent. */
  sentAt?: number;
  /** With no exact time, the earliest the provider proves. With neither, it is refused. */
  sentAfter?: number;
  /** When the reply's authority ends. A Discord message always has one. */
  replyUntil?: number;
}

export interface ChatReply extends ChatPlace {
  linkId: string;
  eventId: string;
  text: string;
  previews: false;
  mentions: false;
}
/** True once the service has it, false when it surely doesn't. Anything else is uncertain. */
export type ChatPost = (reply: ChatReply) => Promise<boolean>;

/**
 * What became of a message's reply. `ended`: there was none, or its link or a right behind it
 * ended first. `expired`: the service stopped waiting for it, so the answer is only in Clawtrate,
 * as one that `failed` is. `uncertain`: it may have been posted, and is never sent again.
 */
export type ChatOutcome = "posted" | "failed" | "uncertain" | "ended" | "expired";

export type ChatReceived =
  /** `full`: too many are open or came lately. Nothing is kept, so it can come again later. */
  | { result: "refused" | "duplicate" | "full" }
  /** `waiting`: it came late, and waits for Start. */
  | { result: "running" | "waiting"; seq: number };

/** What waits for its person: a late message for Start, or a shared reply for approval. */
export interface ChatWaiting extends ChatPlace {
  seq: number;
  botId: string;
  taskId: string;
  messageId: string;
  question: string;
  /** The exact reply, and what an approval of it must name. */
  reply?: { text: string; digest: string };
}

/**
 * What the message's person is told of: that it waits for Start or its reply for an approval, or
 * that an answer is only in Clawtrate. Nothing of a reply that was posted: they have it there.
 */
export interface ChatNotice {
  what: "start" | "approval" | "here";
  taskId: string;
  messageId: string;
}

export interface ChatOptions {
  record: EngineRecord;
  /** The record's own. */
  db: DatabaseSync;
  /** Whether an agent, by its id, can be held to only answering (`AgentCapabilities.answersOnly`). */
  onlyAnswers: (agent: string) => boolean;
  post: ChatPost;
  notify: (notice: ChatNotice) => void;
  clock: ServerClock;
  /** Read at each step. Off when left out. */
  on?: () => boolean;
}

/** An open message whose link, person, bot, task and times all still hold. */
interface Live {
  link: ChatLink;
  /** Where its reply goes. */
  place: ChatPlace;
  eventId: string;
  state: string;
  messageId: string;
  turnId: string | null;
  digest: string | null;
  replyUntil: number | null;
}

const STABLE_ID = /^[\w.:-]{1,128}$/;
const stable = (id: unknown): boolean => typeof id === "string" && STABLE_ID.test(id);

const toLink = (row: Record<string, unknown>): ChatLink => ({
  id: String(row.id),
  service: row.service as ChatLink["service"],
  installationId: String(row.installation_id),
  workspaceId: String(row.workspace_id),
  placeId: String(row.place_id),
  threadId: row.thread_id === null ? null : String(row.thread_id),
  senderId: String(row.sender_id),
  audience: row.audience as ChatLink["audience"],
  personId: String(row.person_id),
  botId: String(row.bot_id),
  name: String(row.name),
  linkedAt: Number(row.linked_at),
});

/** Whether `place` is the link's own, for the link's own sender. */
const linked = (link: ChatLink, place: ChatPlace): boolean =>
  place.service === link.service &&
  place.installationId === link.installationId &&
  place.workspaceId === link.workspaceId &&
  place.placeId === link.placeId &&
  (link.threadId === null || place.threadId === link.threadId) &&
  place.senderId === link.senderId &&
  place.audience === link.audience;

/** Which of a link's chats a thread is. A private Discord place has one, whatever it says. */
const chatIn = ({ service, audience }: ChatPlace, threadId: string | null): string =>
  service === "discord" && audience === "private" ? "" : (threadId ?? "");

/** What an approval binds: this person, link, turn, place and thread, and these exact words. */
const digestOf = ({ link, place, eventId, turnId }: Live, text: string): string =>
  createHash("sha256")
    .update(
      JSON.stringify([
        link.personId,
        link.id,
        link.botId,
        eventId,
        turnId,
        place.service,
        place.installationId,
        place.workspaceId,
        place.placeId,
        place.threadId,
        text,
      ]),
    )
    .digest("hex");

/** Not the person's to link, the place is taken, or the bot isn't there. Undoes the move it was in. */
class NotLinked extends Error {}
/** The record refused the message. Undoes what was written with it. */
class NotTaken extends Error {}

export class Chat {
  readonly #record: EngineRecord;
  readonly #db: DatabaseSync;
  readonly #state: StateView;
  readonly #options: ChatOptions;
  readonly #on: () => boolean;
  readonly #unsubscribe: () => void;
  /** What ends the wait for each post under way. */
  readonly #waits = new Set<() => void>();

  /**
   * One for a record. What an earlier process handed over is never sent again. `on` must answer as
   * it will by then: while it says no, the first sweep here ends all that waited over the restart.
   */
  constructor(options: ChatOptions) {
    const { record, db, on = () => false } = options;
    this.#record = record;
    this.#db = db;
    this.#state = stateView(db);
    this.#options = options;
    this.#on = on;
    this.#unsubscribe = record.subscribe((event) => this.#heard(event));
    const left = db
      .prepare(
        `UPDATE chat_events SET state = 'settled', outcome = 'uncertain' WHERE state = 'claimed'
         RETURNING message_id`,
      )
      .all();
    for (const row of left) this.#tell("here", String(row.message_id));
    // A turn that ended as the process did, before its answer was dealt with.
    const running = db.prepare("SELECT turn_id FROM chat_events WHERE state = 'running'").all();
    for (const row of running) this.#ended(String(row.turn_id));
    this.prune();
  }

  close(): void {
    this.#unsubscribe();
    for (const stop of this.#waits) stop();
  }

  /** Whose command it is; undefined for a device that is nobody's. */
  #personOf({ owner, person }: From): string | undefined {
    return (owner ? this.#state.ownerPerson() : person) ?? undefined;
  }

  /** Whether the person may have a link now: the original owner, or an Owner of the team. */
  #mayLink(personId: string): boolean {
    if (personId === this.#state.ownerPerson()) return true;
    const found = this.#db.prepare(
      "SELECT 1 FROM people WHERE id = ? AND role = 'owner' AND removed_at IS NULL",
    );
    return found.get(personId) !== undefined;
  }

  /**
   * Links the bot to the place, called `name`, for the person whose command this is. `senderId` is
   * the service's verified answer. `replaces`, a link of the same person, ends in the same commit:
   * a move the person confirmed. Undefined when it is refused, and then nothing has changed. Only
   * a bot that runs here, on an agent that can be held to only answering, is linked.
   */
  link(
    from: From,
    botId: string,
    place: ChatPlace,
    name: string,
    replaces?: string,
  ): ChatLink | undefined {
    const title = titleFrom(name);
    const bot = this.#state.bot(botId);
    if (
      !this.#on() ||
      bot?.status !== "ready" ||
      bot.worksOn !== null ||
      !this.#options.onlyAnswers(bot.agent) ||
      from.allowed === "operate" ||
      ![place.installationId, place.workspaceId, place.placeId, place.senderId].every(stable) ||
      (place.threadId !== null && !stable(place.threadId))
    )
      return undefined;
    const db = this.#db;
    let made: ChatLink;
    try {
      made = transaction(db, () => {
        const personId = from.owner ? localPerson(db) : from.person;
        if (personId === undefined || !this.#mayLink(personId)) throw new NotLinked();
        if (replaces !== undefined) {
          const mine = db.prepare("SELECT 1 FROM chat_links WHERE id = ? AND person_id = ?");
          if (mine.get(replaces, personId) === undefined) throw new NotLinked();
          db.prepare("DELETE FROM chat_links WHERE id = ?").run(replaces);
        }
        const row = db
          .prepare(
            `INSERT INTO chat_links (id, service, installation_id, workspace_id, place_id,
               thread_id, sender_id, person_id, bot_id, audience, name, linked_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *`,
          )
          .get(
            randomUUID(),
            place.service,
            place.installationId,
            place.workspaceId,
            place.placeId,
            place.threadId,
            place.senderId,
            personId,
            botId,
            place.audience,
            title,
            this.#options.clock.now(),
          );
        if (row === undefined) throw new NotLinked();
        return toLink(row);
      });
    } catch (error) {
      if (error instanceof NotLinked) return undefined;
      throw error;
    }
    this.sweep();
    return made;
  }

  /** The person who linked it ends it, whatever their role is now. */
  unlink(from: From, linkId: string): void {
    const personId = this.#personOf(from);
    if (personId !== undefined) this.#drop("id = ? AND person_id = ?", linkId, personId);
  }

  /** The app was removed at the service. */
  installationRemoved(service: ChatPlace["service"], installationId: string): void {
    this.#drop("service = ? AND installation_id = ?", service, installationId);
  }

  #drop(where: string, ...values: string[]): void {
    this.#db.prepare(`DELETE FROM chat_links WHERE ${where}`).run(...values);
    this.sweep();
  }

  /** One of the engine's own commands, with this record's rows in the same write. */
  #commit(kind: string, payload: Payload, alsoInside: (result: CommitResult) => void = () => {}) {
    const command = { id: `chat:${randomUUID()}`, kind, payload, at: this.#options.clock.now() };
    return this.#record.commitWith(command, alsoInside);
  }

  /**
   * Takes a message once, into its thread's task, or a new one when that has none. What isn't the
   * link's own, is too long, or can't be proved to be from after it was linked, is refused with
   * nothing kept. A late one, or one of no exact time, waits for Start.
   */
  receive(message: ChatMessage): ChatReceived {
    if (!this.#on()) return { result: "refused" };
    this.prune();
    const db = this.#db;
    const now = this.#options.clock.now();
    const { sentAt } = message;
    const provedAt = sentAt ?? message.sentAfter;
    const row = db.prepare("SELECT * FROM chat_links WHERE id = ?").get(message.linkId);
    const link = row && toLink(row);
    let { replyUntil } = message;
    // Never later than Discord takes one, whatever the service says.
    if (link?.service === "discord")
      replyUntil = Math.min(replyUntil ?? Number.NaN, (provedAt ?? Number.NaN) + DISCORD_REPLY_MS);
    if (
      link === undefined ||
      message.engineId !== readMeta(db, ENGINE_ID) ||
      !linked(link, message) ||
      (message.threadId !== null && !stable(message.threadId)) ||
      !stable(message.eventId) ||
      typeof message.text !== "string" ||
      message.text.trim() === "" ||
      Buffer.byteLength(message.text) > TEXT_MAX_BYTES ||
      provedAt === undefined ||
      !Number.isSafeInteger(provedAt) ||
      provedAt < link.linkedAt ||
      provedAt <= now - EVENTS_KEPT_MS ||
      // A clock this far ahead proves nothing.
      provedAt > now + LATE_MS ||
      (replyUntil !== undefined && !(now < replyUntil)) ||
      !this.#mayLink(link.personId)
    )
      return { result: "refused" };
    // Whatever link it names: a place and a thread in it can each have one.
    const had = db
      .prepare("SELECT 1 FROM chat_events WHERE workspace_id = ? AND event_id = ?")
      .get(link.workspaceId, message.eventId);
    if (had !== undefined) return { result: "duplicate" };
    const open = db
      .prepare(
        `SELECT count(*) AS persons, count(*) FILTER (WHERE l.id = ?) AS links
         FROM chat_events e JOIN chat_links l ON l.id = e.link_id
         WHERE e.state <> 'settled' AND l.person_id = ?`,
      )
      .get(link.id, link.personId)!;
    const lately = db
      .prepare("SELECT count(*) AS n FROM chat_events WHERE link_id = ? AND received_at > ?")
      .get(link.id, now - 60 * 60_000)!;
    if (
      Number(open.persons) >= PERSON_OPEN_MAX ||
      Number(open.links) >= LINK_OPEN_MAX ||
      Number(lately.n) >= LINK_HOUR_MAX
    )
      return { result: "full" };
    const waits = sentAt === undefined || now - sentAt > LATE_MS;
    const { botId, personId: person, service: via } = link;
    const thread = chatIn(link, message.threadId);
    const chat = db
      .prepare("SELECT task_id, last_at FROM chat_threads WHERE link_id = ? AND thread_id = ?")
      .get(link.id, thread);
    const over =
      via === "discord" &&
      link.audience === "private" &&
      now - Number(chat?.last_at) >= DISCORD_CHAT_MS;
    const taskId = over ? undefined : chat?.task_id;
    const payload = { botId, taskId, person, text: message.text, via, waits };
    let kept: { seq: number; messageId: string } | undefined;
    try {
      this.#commit("chat.message", payload, ({ events }) => {
        const sent = events.find((event) => event.kind === "message.sent");
        if (sent === undefined) throw new NotTaken();
        const { messageId, startsTurn } = sent.payload;
        db.prepare(
          `INSERT INTO chat_threads (link_id, thread_id, task_id, last_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (link_id, thread_id)
             DO UPDATE SET task_id = excluded.task_id, last_at = excluded.last_at`,
        ).run(link.id, thread, sent.taskId, now);
        const { seq } = db
          .prepare(
            `INSERT INTO chat_events (link_id, workspace_id, event_id, received_at, provider_at,
               reply_until, thread_id, message_id, turn_id, state)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
          )
          .get(
            link.id,
            link.workspaceId,
            message.eventId,
            now,
            provedAt,
            replyUntil ?? null,
            message.threadId,
            String(messageId),
            waits ? null : String(startsTurn),
            waits ? "waiting" : "running",
          )!;
        kept = { seq: Number(seq), messageId: String(messageId) };
      });
    } catch (error) {
      if (!(error instanceof NotTaken)) throw error;
    }
    if (kept === undefined) return { result: "refused" };
    if (waits) this.#tell("start", kept.messageId);
    return { result: waits ? "waiting" : "running", seq: kept.seq };
  }

  /**
   * Ends the chat of a thread, or of a place without threads: its next message starts a new one. It
   * stops nothing. The task stays, and what runs or waits there goes on. The caller has checked who
   * asks.
   */
  newChat(linkId: string, threadId: string | null): void {
    const row = this.#db.prepare("SELECT * FROM chat_links WHERE id = ?").get(linkId);
    if (row === undefined) return;
    this.#db
      .prepare("DELETE FROM chat_threads WHERE link_id = ? AND thread_id = ?")
      .run(linkId, chatIn(toLink(row), threadId));
  }

  /** What waits for the person whose command this is, oldest first. */
  waiting(from: From): ChatWaiting[] {
    this.sweep();
    const personId = this.#personOf(from);
    return this.#open().flatMap((seq) => {
      const live = this.#live(seq);
      if (live === undefined || live.link.personId !== personId || live.state === "running")
        return [];
      const { digest, link, messageId, place } = live;
      const message = this.#state.message(messageId)!;
      const text = this.#answerOf(live.turnId);
      return [
        {
          ...place,
          seq,
          botId: link.botId,
          taskId: message.taskId,
          messageId,
          question: message.text,
          ...(text !== undefined && digest !== null && { reply: { text, digest } }),
        },
      ];
    });
  }

  /** Start on a message that waits. False when it is refused. */
  start(from: From, seq: number): boolean {
    const live = this.#theirs(from, seq);
    if (live?.state !== "waiting") return false;
    let started = false;
    this.#commit("chat.start", { messageId: live.messageId }, ({ events }) => {
      const turn = events.find((event) => event.kind === "turn.queued");
      if (turn === undefined) return;
      this.#db
        .prepare("UPDATE chat_events SET state = 'running', turn_id = ? WHERE seq = ?")
        .run(String(turn.payload.turnId), seq);
      started = true;
    });
    return started;
  }

  /**
   * A message that waits goes, never run. A reply that waits is not posted, and its answer stays in
   * its task. A turn is stopped as any other is.
   */
  dismiss(from: From, seq: number): void {
    const live = this.#theirs(from, seq);
    if (live !== undefined && live.state !== "running") this.#end(seq);
  }

  /**
   * Posts a shared reply its person approved, naming the digest they were shown. Undefined when
   * this approval posted nothing.
   */
  approve(from: From, seq: number, digest: string): Promise<ChatOutcome | undefined> {
    return this.#deliver(seq, { from, digest });
  }

  /** What became of an event; undefined while it is open, and once it has left the record. */
  outcome(seq: number): ChatOutcome | undefined {
    const row = this.#db.prepare("SELECT outcome FROM chat_events WHERE seq = ?").get(seq);
    return (row?.outcome ?? undefined) as ChatOutcome | undefined;
  }

  /**
   * Ends open work that no longer holds. After every event of the record, and for whatever ends a
   * right with none: a role lost, chat switched off. A person removed from the team loses their
   * links too; one who only lost the role keeps them, unusable. Nothing depends on it to be safe,
   * as every step reads the same again.
   */
  sweep(): void {
    forgetRemovedPeople(this.#db);
    for (const seq of this.#open()) {
      const live = this.#live(seq);
      if (live === undefined) this.#end(seq);
      else if (live.state === "asking" && this.#expired(live)) this.#settle(seq, "expired");
    }
  }

  /**
   * Forgets events past their time. By the provider's time too, so none leaves the record while
   * the same message, come again, could still be taken.
   */
  prune(): void {
    this.sweep();
    const before = this.#options.clock.now() - EVENTS_KEPT_MS;
    this.#db
      .prepare(
        "DELETE FROM chat_events WHERE state = 'settled' AND received_at <= ? AND provider_at <= ?",
      )
      .run(before, before);
  }

  #open(): number[] {
    return this.#db
      .prepare(`SELECT seq FROM chat_events WHERE ${OPEN} ORDER BY seq`)
      .all()
      .map((row) => Number(row.seq));
  }

  #tell(what: ChatNotice["what"], messageId: string): void {
    const taskId = this.#state.message(messageId)?.taskId;
    if (taskId === undefined) return;
    try {
      this.#options.notify({ what, taskId, messageId });
    } catch {
      // What it was to tell of is kept, and shown in Clawtrate all the same.
    }
  }

  #heard({ kind, payload }: StoredEvent): void {
    if (kind === "turn.ended") this.#ended(String(payload.turnId));
    this.sweep();
  }

  /** The words a finished turn answered with; undefined for one that has not, or said nothing. */
  #answerOf(turnId: string | null): string | undefined {
    const turn = turnId === null ? undefined : this.#state.turn(turnId);
    if (turn?.status !== "finished") return undefined;
    const said = this.#state
      .messages(turn.taskId)
      .filter((each) => each.role === "bot" && each.turnId === turn.id && each.progress !== true)
      .map((each) => each.text.trim());
    return said.filter((text) => text !== "").join("\n\n") || undefined;
  }

  /** A turn ended: the answer to a message that came through a service goes on from here. */
  #ended(turnId: string): void {
    const turn = this.#state.turn(turnId);
    if (turn?.status === "queued" || turn?.status === "running") return;
    const row = this.#db
      .prepare(`SELECT seq FROM chat_events WHERE ${OPEN} AND state = 'running' AND turn_id = ?`)
      .get(turnId);
    if (row === undefined) return;
    const seq = Number(row.seq);
    const text = this.#answerOf(turnId);
    const live = this.#live(seq);
    if (turn === undefined || text === undefined || live === undefined)
      return this.#settle(seq, "ended");
    if (this.#expired(live)) {
      this.#settle(seq, "expired");
      return this.#tell("here", turn.messageId);
    }
    if (live.link.audience === "private") {
      // A failure to write what became of it leaves it claimed, and so uncertain.
      void this.#deliver(seq).catch(() => {});
      return;
    }
    this.#db
      .prepare("UPDATE chat_events SET state = 'asking', answer_digest = ? WHERE seq = ?")
      .run(digestOf(live, text), seq);
    this.#tell("approval", turn.messageId);
  }

  #expired({ replyUntil }: Live): boolean {
    return replyUntil !== null && !(this.#options.clock.now() < replyUntil);
  }

  /** Everything that must hold, read now. Synchronous, so a claim made with it can rest on it. */
  #live(seq: number): Live | undefined {
    if (!this.#on()) return undefined;
    const row = this.#db
      .prepare(
        `SELECT l.*, e.event_id, e.message_id, e.turn_id, e.state, e.answer_digest, e.provider_at,
           e.reply_until, e.thread_id AS to_thread
         FROM chat_events e
         JOIN chat_links l ON l.id = e.link_id
         JOIN bots b ON b.id = l.bot_id AND b.status = 'ready'
         JOIN messages m ON m.id = e.message_id
         JOIN tasks t ON t.id = m.task_id AND t.archived_at IS NULL
         WHERE e.seq = ? AND ${OPEN}`,
      )
      .get(seq);
    if (row === undefined) return undefined;
    const link = toLink(row);
    const place: ChatPlace = {
      service: link.service,
      installationId: link.installationId,
      workspaceId: link.workspaceId,
      placeId: link.placeId,
      threadId: row.to_thread === null ? null : String(row.to_thread),
      senderId: link.senderId,
      audience: link.audience,
    };
    const tooOld = Number(row.provider_at) <= this.#options.clock.now() - EVENTS_KEPT_MS;
    if (tooOld || !this.#mayLink(link.personId)) return undefined;
    return {
      link,
      place,
      eventId: String(row.event_id),
      state: String(row.state),
      messageId: String(row.message_id),
      turnId: row.turn_id === null ? null : String(row.turn_id),
      digest: row.answer_digest === null ? null : String(row.answer_digest),
      replyUntil: row.reply_until === null ? null : Number(row.reply_until),
    };
  }

  /** The work, when it still holds and the command is its person's. */
  #theirs(from: From, seq: number): Live | undefined {
    const live = this.#live(seq);
    if (live === undefined) this.#end(seq);
    return live?.link.personId === this.#personOf(from) ? live : undefined;
  }

  #settle(seq: number, outcome: ChatOutcome): void {
    this.#db
      .prepare(`UPDATE chat_events SET state = 'settled', outcome = ? WHERE seq = ? AND ${OPEN}`)
      .run(outcome, seq);
  }

  /** Ends open work: a message its bot never had goes, and a turn is stopped. */
  #end(seq: number): void {
    const row = this.#db
      .prepare(`SELECT state, message_id, turn_id FROM chat_events WHERE seq = ? AND ${OPEN}`)
      .get(seq);
    if (row === undefined) return;
    this.#settle(seq, "ended");
    if (row.state === "waiting")
      this.#commit("chat.dismiss", { messageId: String(row.message_id) });
    if (row.state === "running") this.#commit("turn.stop", { turnId: String(row.turn_id) });
  }

  /**
   * Takes the one claim an event has and hands its reply over. The last check, the claim and the
   * hand-over are one synchronous step. A claim is never given back, so nothing is posted twice.
   */
  async #deliver(
    seq: number,
    approval?: { from: From; digest: string },
  ): Promise<ChatOutcome | undefined> {
    const db = this.#db;
    const claimed = transaction(db, () => {
      const live = this.#live(seq);
      const text = live && this.#answerOf(live.turnId);
      if (live === undefined || text === undefined || this.#expired(live)) return undefined;
      const shared = live.link.audience === "shared";
      if (
        shared &&
        (approval === undefined ||
          approval.from.allowed === "operate" ||
          this.#personOf(approval.from) !== live.link.personId ||
          approval.digest !== live.digest ||
          digestOf(live, text) !== live.digest)
      )
        return undefined;
      db.prepare("UPDATE chat_events SET state = 'claimed' WHERE seq = ?").run(seq);
      const { eventId, link, messageId, place } = live;
      const reply = { ...place, linkId: link.id, eventId, text, previews: false, mentions: false };
      return { messageId, reply: reply as ChatReply };
    });
    if (claimed === undefined) {
      this.sweep();
      return undefined;
    }
    const sent = await this.#posted(claimed.reply);
    const outcome = sent === true ? "posted" : sent === false ? "failed" : "uncertain";
    db.prepare(
      "UPDATE chat_events SET state = 'settled', outcome = ? WHERE seq = ? AND state = 'claimed'",
    ).run(outcome, seq);
    if (outcome !== "posted") this.#tell("here", claimed.messageId);
    return outcome;
  }

  /** What the service answered to the post; undefined when it may have gone, or for no answer. */
  async #posted(reply: ChatReply): Promise<boolean | undefined> {
    let stop = (): void => {};
    const late = new Promise<undefined>((resolve) => {
      stop = this.#options.clock.after(POST_MS, () => resolve(undefined));
    });
    this.#waits.add(stop);
    try {
      return await Promise.race([this.#options.post(reply), late]);
    } catch {
      return undefined;
    } finally {
      stop();
      this.#waits.delete(stop);
    }
  }
}
