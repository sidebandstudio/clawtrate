// Slack and Discord messages to a linked bot, from receipt to one reply at most (#4187). Off
// unless told otherwise, and reached by nothing yet: the post and the notifications are given to
// it, and only stand-ins are.
//
// One thread is one chat is one task: a message is an ordinary one in its thread's task
// (`chat_threads`, `chat/commands.ts`), and its turn only answers (`chat/limited.ts`), but for one
// from a private chat its person lets do real work (`chat/work.ts`). What this keeps is where a
// message came from and what became of its reply, never its words: those are read from the task. So
// what waits, for Start or an approval, still waits after a restart, while a reply handed over by
// then is never sent again.
//
// Whose a link is comes from the record: the original owner, with or without a team, or an Owner of
// the team (`people`). A message from the service is theirs, but holding someone's chat account
// proves little, so it is allowed `operate` at most, the original owner's own too. Linking and
// approving are done in Clawtrate alone, by the same person.
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_READ_EVERY_MS,
  type ChatReadMessage,
  type ChatReadOf,
  type ChatServiceFile,
} from "@clawtrate/core/chat-service";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { localPerson } from "../connections/record.ts";
import type { EngineRecord } from "../record.ts";
import { ENGINE_ID, readMeta, transaction, writeMeta } from "../schema.ts";
import type { ServerClock } from "../server.ts";
import { stateView } from "../state.ts";
import { titleFrom } from "../tasks/commands.ts";
import { whyTaskNotRunnable } from "../turns/commands.ts";
import { accountsClosedIn, type From } from "../turns/speaker.ts";
import type { CommitResult, Payload, StateView, StoredEvent } from "../types.ts";
import type { BotAgent, ChatService, ServiceLink, TaskFile, Turn } from "../wire/frames.ts";
import { AGENT_NAMES } from "../wire/subscription-name.ts";
import type { ChatFiles } from "./service-files.ts";
import { withMissing, withoutMissing } from "./commands.ts";
import type { FromChannel, NotRead } from "./reading.ts";
import { broughtIn, forgetRemovedPeople } from "./tables.ts";
import {
  ACCOUNT_CARD,
  ALLOW_REQUEST,
  ANSWER_FIRST,
  canAskFor,
  FILE_NOT_SENT,
  fileHeldBack,
  notOpenedLine,
  workLine,
} from "./work.ts";

/** Only in chat_files. A fresh request gets the original descriptors. */
type RecordedFile = ChatServiceFile & { missingFor?: string };

/** An event leaves the record this long after it came, and a message this old is never taken. */
export const EVENTS_KEPT_MS = 30 * 24 * 60 * 60_000;
/** A message later than this waits for its person to press Start. */
export const LATE_MS = 10 * 60_000;
/** Discord takes no reply later than this after its message. */
export const DISCORD_REPLY_MS = 15 * 60_000;
/**
 * A private chat this long with no message is over where its next one is in no thread of its own, as
 * all are at Discord and some at Slack: that one begins a new chat.
 */
export const PRIVATE_CHAT_MS = 8 * 60 * 60_000;
/** A post with no answer by now may have gone, so what became of it is uncertain. */
export const POST_MS = 60_000;

/** The engine's own bounds on what a service hands it, so it needn't be trusted to hold back. */
export const TEXT_MAX_BYTES = 8 * 1024;
/**
 * At most this many messages of a link, and of all its person's links, that wait or run. As many
 * answers of a link wait for Post.
 */
export const LINK_OPEN_MAX = 5;
export const PERSON_OPEN_MAX = 20;
/** At most this many messages of a link in any hour, however soon each is settled. */
export const LINK_HOUR_MAX = 60;
/** At most this many bytes of a link's files in any day. */
export const LINK_DAY_BYTES = 1024 ** 3;

// Use the exact condition of chat_events_open even when looking for only one state.
const UNSETTLED = "state <> 'settled'";
/** A message whose reply has not been handed over. Only these can still end. */
const OPEN = `${UNSETTLED} AND state <> 'claimed'`;

/**
 * What would go on by itself: a message whose turn runs or whose files are on their way, an answer on
 * its way, and one whose card its person hasn't seen.
 */
const GOES_ON = `(state IN ('running', 'claimed') OR (state = 'waiting' AND begun = 1)
  OR (state = 'asking' AND seq NOT IN (SELECT seq FROM chat_cards)))`;

/** The id of the command that writes a request's line, by its turn: written once. */
const LINE = "chat:line:";
/** The id of the command that ends a message because its link changed, by its number. */
const CHANGED = "chat:changed:";
/** The same of one ended because its bot's settings file couldn't be opened (`bots/folder-held.ts`). */
const HELD = "chat:held:";
/** What `chat_offers` has as the line of a press that settled a card: the button's own name. */
const PRESS = "line IN ('post', 'dont')";
/** The same of a no in Clawtrate, by the message's number. */
const NO = "chat:no:";

/** Why a press on a card settled nothing (`stale`), as the service hears it. */
export type StaleCard = "duplicate" | "waiting" | "let-go";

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
  /** Whether a message there may start real work (`setUse`). Off on every new link. */
  work: boolean;
  /** Goes up at each change of whether its bot may read the channel: it may while this is odd. */
  reads: number;
}
export const isRead = ({ reads }: ChatLink): boolean => reads % 2 === 1;

/** One read of a linked channel, or of a thread there: all of it from the link and the message. */
export interface Reading {
  seq: number;
  link: ChatLink;
  of: ChatReadOf;
  threadId: string | null;
  /** The message's own time, as Slack writes it. */
  before: string;
  /** The last message this chat was given of the thread before. */
  after?: string;
}

/** What a link's switch for real work shows: `codex` for a bot on Codex, which can't yet. */
export type ChatUse = "off" | "on" | "codex";

/**
 * Whether an agent can do real work from here, as its program was last looked at: `unknown` before
 * a look, when it may be tried, and `needs-update` for a program too old that a newer one replaces.
 */
export type ChatWorks = boolean | "unknown" | "needs-update";

/**
 * Why the switch wasn't changed. `gone`: no such link, or not theirs to change; `shared`: others
 * can see what is said there; `codex`, `agent` and `elsewhere`: its bot can't do this there yet;
 * `update`: it can once its program is updated.
 */
export type ChatUseRefused = "gone" | "shared" | "codex" | "agent" | "update" | "elsewhere";
export const USE_REFUSED: Readonly<Record<ChatUseRefused, string>> = {
  gone: "That chat isn't yours to change, or it isn't linked any more.",
  shared: "This is only possible in your own private conversation.",
  codex: "This isn't possible yet for a bot on Codex.",
  agent: "This isn't possible yet with this bot's agent.",
  update: "Claude Code on this bot's computer needs an update first.",
  elsewhere: "This isn't possible yet for a bot on another computer.",
};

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
  /** How far the clock of these times is ahead of this computer's, which may be wrong. */
  ahead?: number;
  /** When the reply's authority ends. A Discord command always has one, a plain message none. */
  replyUntil?: number;
  /** Its answer goes back by an address the service gave with it, which that person alone sees. */
  alone?: boolean;
  /** Files that came with it, which are fetched before its turn begins. */
  files?: readonly ChatServiceFile[];
  /** Its words or files are someone else's, as when the person asks about a message. */
  others?: boolean;
  /**
   * Sent in the person's own direct messages with the app: only one of those may start real work.
   * Not said: it was sent elsewhere, and its answer goes to them alone.
   */
  direct?: boolean;
  /** Written there in no thread, as Slack says: it goes on with the last chat there. */
  follows?: boolean;
}

export interface ChatReply extends ChatPlace {
  linkId: string;
  /** The message it answers, or the press on Post it goes by. */
  eventId: string;
  taskId: string;
  text: string;
  /** What its bot handed over with it. */
  files: TaskFile[];
  previews: false;
  mentions: false;
}
/**
 * True once the service has all of it, false when what is missing surely isn't there, `ended` when
 * the rest was held back as `holds` no longer did. Anything else is uncertain. `seq` is the event's.
 */
export type ChatPost = (
  reply: ChatReply,
  { seq, holds }: { seq: number; holds: () => boolean },
) => Promise<boolean | "ended">;

/**
 * What became of a message's reply. `ended`: there was none, or its link or a right behind it
 * ended first. `expired`: the service stopped waiting for it, so the answer is only in Clawtrate,
 * as one that `failed` is. `uncertain`: it may have been posted, and is never sent again.
 */
export type ChatOutcome = "posted" | "failed" | "uncertain" | "ended" | "expired";

export type ChatReceived =
  /**
   * `full`: too many are open or came lately. Nothing is kept, so it can come again later. `gone`:
   * there is no such link here. `changed`: it is from before the link was made or last changed.
   * `waiting`, with no `seq`: it came before, and still waits for Start.
   */
  | { result: "refused" | "changed" | "duplicate" | "waiting" | "full" | "gone" }
  /**
   * `waiting`: it came late, and waits for Start. `lost`: what became in Clawtrate of the private
   * Slack chat it would have gone on with, so it began a new one.
   */
  | { result: "running" | "waiting"; seq: number; lost?: "deleted" | "archived" };

/**
 * Where something its person decides on stands: a late message waits for Start, a shared reply waits
 * for approval or is going out, and after that what became of the reply.
 */
export type ChatStands = "start" | "post" | "posting" | ChatOutcome;

/** What waits for its person: a late message for Start, or a shared reply for approval. */
export interface ChatWaiting extends ChatPlace {
  seq: number;
  linkId: string;
  botId: string;
  taskId: string;
  messageId: string;
  /** The turn whose answer it is about; null before Start. */
  turnId: string | null;
  stands: ChatStands;
  /** When the message was sent, as far as the provider proves, and when it got here. */
  sentAt: number;
  cameAt: number;
  question: string;
  /**
   * The exact reply as it is now, and what an approval of it must name. `again`: what surely didn't
   * go would be taken once more, for `againMs` from now where that ends by itself.
   */
  reply?: { text: string; files: TaskFile[]; digest: string; again?: true; againMs?: number };
  /**
   * Why an answer nobody asked to read waits all the same: the accounts whose answers its person
   * asked to read first in this chat, by address. `canAllow`: each can still be allowed there for a
   * request, which ends that. A new chat always does.
   */
  readFirst?: { accounts: string[]; canAllow?: true };
}

/** One thing that waits for a person, or is going out for them, with no word of it. */
export interface ChatWaits {
  seq: number;
  personId: string;
  linkId: string;
  botId: string;
  taskId: string;
  stands: "start" | "post" | "posting";
  /** When its message got here. */
  at: number;
  /** When its approval is over by itself. */
  until: number | null;
}

/** At most this many of a task's events are told of, the settled ones last. */
const TOLD_MAX = 50;

/**
 * What the message's person is told of: that it waits for Start or its reply for an approval, or
 * that what came of it is only in Clawtrate, a run that finished without words too. Nothing of a
 * reply that was posted: they have it there.
 */
export interface ChatNotice {
  what: "start" | "approval" | "here";
  /** Only a phone with a key for sealed briefs receives these words. */
  brief?: string;
  taskId: string;
  messageId: string;
}

export interface ChatOptions {
  record: EngineRecord;
  /** The record's own. */
  db: DatabaseSync;
  /** Whether an agent, by its id, can be held to only answering (`AgentCapabilities.answersOnly`). */
  onlyAnswers: (agent: string) => boolean;
  /**
   * Whether one can do real work from here (`AgentCapabilities.asksEveryTime`, `ownFolderOnly`).
   * When left out, none does, and nothing offers it (`ChatServiceConfig.work`).
   */
  works?: (agent: string) => ChatWorks;
  post: ChatPost;
  /** How long a post may take in all; `POST_MS` when left out. */
  postMs?: number;
  /** What became of a reply an earlier process was posting; uncertain when left out. */
  left?: (seq: number) => ChatOutcome;
  /**
   * What is known of a reply's posts, whatever became of the reply: `all` of them are there, or it
   * is `unsure` of one whether it is. Undefined for any other, and when left out.
   */
  there?: (seq: number) => "all" | "unsure" | undefined;
  /** Brings a message's files into its task; without it none comes. */
  files?: Pick<ChatFiles, "take" | "drop">;
  /** `personId` is whose it is; undefined once their link is gone. */
  notify: (notice: ChatNotice, personId: string | undefined) => void;
  /**
   * Offers a new chat where the turn's message came from: it wanted an account its chat is closed
   * to, which `line` says with why. At most once a request.
   */
  offer?: (turnId: string, line: string) => void;
  /** Looks again whether the bot's settings file can be opened (`lookAtFolder`). */
  look?: (botId: string) => void;
  clock: ServerClock;
  /** Read at each step. Off when left out. */
  on?: () => boolean;
}

/** What a turn answered: its words, and the files its bot handed over. */
interface Answer {
  text: string;
  files: TaskFile[];
}

/** An open message whose link, person, bot, task and times all still hold. */
interface Live {
  link: ChatLink;
  /** Where its reply goes. */
  place: ChatPlace;
  eventId: string;
  state: string;
  outcome: ChatOutcome | null;
  messageId: string;
  turnId: string | null;
  digest: string | null;
  sentAt: number;
  cameAt: number;
  replyUntil: number | null;
  /** Its bot's settings file couldn't be opened (`bots/folder-held.ts`): it waits, and nothing goes. */
  held: boolean;
}

const STABLE_ID = /^[\w.:-]{1,128}$/;
export const stable = (id: unknown): id is string => typeof id === "string" && STABLE_ID.test(id);
/** A person's own conversation on Discord is in no server, for which Discord itself says "@me". */
export const stableWorkspace = (service: ChatService, id: unknown): id is string =>
  stable(id) || (service === "discord" && id === "@me");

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
  // The number goes up at each change (`WORK_MIGRATION`).
  work: Number(row.work) % 2 === 1,
  reads: Number(row.reads),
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

/** Where the record keeps which thread the last chat in a private Slack conversation is in. */
const lastIn = (linkId: string): string => `chat_last:${linkId}`;

/** Where the record keeps what its bot was called as an answer others read began to wait for a yes. */
const CALLED = "chat_name:";
export const calledAt = (seq: number): string => CALLED + seq;

/** Where the record keeps when a link's switch for real work last changed. */
const usedAt = (linkId: string): string => `chat_use_at:${linkId}`;

/** A link's work goes on or off, and the next message in each of its threads begins a chat. */
function flipWork(db: DatabaseSync, linkId: string, now: number): void {
  transaction(db, () => {
    db.prepare("UPDATE chat_links SET work = work + 1 WHERE id = ?").run(linkId);
    writeMeta(db, usedAt(linkId), now);
    db.prepare("DELETE FROM chat_threads WHERE link_id = ?").run(linkId);
  });
}

/**
 * Ends the work an earlier build was allowed, for one that offers none. Before any run starts, and
 * also with no channel service: a message goes by its link's number, so none left over does work.
 */
export function endWork(db: DatabaseSync, now: number): void {
  for (const { id } of db.prepare("SELECT id FROM chat_links WHERE work % 2 = 1").all())
    flipWork(db, String(id), now);
}

/** Who sees the reply to a message, or undefined when its place isn't one the link hears. */
function heardAs(link: ChatLink, message: ChatMessage): ChatLink["audience"] | undefined {
  if (!linked(link, { ...message, audience: link.audience })) return undefined;
  if (message.audience === "shared") return "shared";
  // In a place others read, only what goes back by its own address is that person's alone.
  return link.audience === "private" || message.alone === true ? "private" : undefined;
}

/** What an approval binds: this person, link, turn, place and thread, and these exact words. */
const digestOf = ({ link, place, eventId, turnId }: Live, { files, text }: Answer): string =>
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
        files.map(({ id }) => id),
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
  /** The last message of each thread that is getting its files. */
  readonly #coming = new Map<string, Promise<void>>();
  /** When its person last said here that a message is to start or its answer to go, while it is open. */
  readonly #byHand = new Map<number, number>();
  readonly #stop = new AbortController();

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
    record.serviceChoices = this.#choices;
    this.#unsubscribe = record.subscribe((event) => this.#heard(event));
    const left = db
      .prepare(
        `SELECT seq, message_id, answer_digest FROM chat_events WHERE ${UNSETTLED} AND state = 'claimed' ORDER BY seq`,
      )
      .all();
    for (const row of left) {
      const seq = Number(row.seq);
      const digest = row.answer_digest === null ? null : String(row.answer_digest);
      this.#delivered(seq, String(row.message_id), digest, options.left?.(seq) ?? "uncertain");
    }
    // A turn that ended as the process did, before its answer was dealt with.
    const running = db
      .prepare(`SELECT turn_id FROM chat_events WHERE ${UNSETTLED} AND state = 'running'`)
      .all();
    for (const row of running) this.#ended(String(row.turn_id));
    const worked = db
      .prepare(
        `SELECT turns.id FROM turns JOIN messages ON messages.id = turns.message_id
         WHERE messages.work IS NOT NULL AND turns.ended_at IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM receipts WHERE command_id = '${LINE}' || turns.id)`,
      )
      .all();
    for (const row of worked) this.#line(String(row.id));
    this.prune();
    const coming = db
      .prepare(
        `SELECT f.seq FROM chat_files f JOIN chat_events e ON e.seq = f.seq
         WHERE f.begun = 1 AND e.state = 'waiting' ORDER BY f.seq`,
      )
      .all();
    for (const row of coming) this.#bring(Number(row.seq));
  }

  close(): void {
    if (this.#record.serviceChoices === this.#choices) delete this.#record.serviceChoices;
    this.#unsubscribe();
    this.#stop.abort();
    for (const stop of this.#waits) stop();
  }

  /** Whose command it is; undefined for a device that is nobody's. */
  personOf({ owner, person }: From): string | undefined {
    return (owner ? this.#state.ownerPerson() : person) ?? undefined;
  }

  /** Whose link a command makes, when they may have one: the original owner or an Owner. */
  linker(from: From): string | undefined {
    if (from.allowed === "operate") return undefined;
    const personId = from.owner ? localPerson(this.#db) : from.person;
    return personId !== undefined && this.#mayLink(personId) ? personId : undefined;
  }

  /** Whether a place can be linked to the bot: it runs here, on an agent held to only answering. */
  linkable(botId: string): boolean {
    const bot = this.#state.bot(botId);
    return bot?.status === "ready" && bot.worksOn === null && this.#options.onlyAnswers(bot.agent);
  }

  /**
   * Why no place can be linked to the bot: the id of its agent, when that can't be held to only
   * answering, or `other`. Undefined when one can.
   */
  notLinkable(botId: string): BotAgent | "other" | undefined {
    const bot = this.#state.bot(botId);
    if (bot !== undefined && !this.#options.onlyAnswers(bot.agent)) return bot.agent;
    return this.linkable(botId) ? undefined : "other";
  }

  /** The agents whose bots can be linked. */
  programs(): BotAgent[] {
    return (Object.keys(AGENT_NAMES) as BotAgent[]).filter(this.#options.onlyAnswers);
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
    id: string = randomUUID(),
  ): ChatLink | undefined {
    const title = titleFrom(name);
    if (
      !this.#on() ||
      !this.linkable(botId) ||
      from.allowed === "operate" ||
      ![place.installationId, place.placeId, place.senderId].every(stable) ||
      !stableWorkspace(place.service, place.workspaceId) ||
      (place.threadId !== null && !stable(place.threadId))
    )
      return undefined;
    const db = this.#db;
    let made: ChatLink;
    try {
      made = transaction(db, () => {
        const personId = this.linker(from);
        if (personId === undefined) throw new NotLinked();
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
            id,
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
    const personId = this.personOf(from);
    if (personId !== undefined) this.#drop("id = ? AND person_id = ?", linkId, personId);
  }

  /**
   * The person who linked it gives the place to another bot. All that was open for the old one
   * ends in the same step, its chats stay its own, and nothing sent before now starts the new one.
   * Real work and reading are off for the new one, as on any new link. `name`: they linked that
   * place once more, and it is called this now. Then the same bot starts anew there too.
   */
  move(from: From, linkId: string, botId: string, name?: string): boolean {
    const link = this.#linkOf(linkId);
    if (!this.#on() || link === undefined || link.personId !== this.linker(from)) return false;
    if (!this.linkable(botId)) return false;
    if (link.botId === botId && name === undefined) return true;
    this.#endChanged(linkId);
    const title = name === undefined ? link.name : titleFrom(name);
    const db = this.#db;
    transaction(db, () => {
      db.prepare(
        `UPDATE chat_links SET bot_id = ?, name = ?, linked_at = ?, work = work + work % 2,
           reads = reads + reads % 2 WHERE id = ?`,
      ).run(botId, title, this.#options.clock.now(), linkId);
      db.prepare("DELETE FROM chat_threads WHERE link_id = ?").run(linkId);
    });
    this.sweep();
    return true;
  }

  /**
   * Turns real work on or off for a link, by the person who linked it, in Clawtrate alone. Only in
   * a private conversation, with a bot here whose agent can be held to it. A change ends every chat
   * of the link and what was under way there. Why not, when it is refused.
   */
  setUse(from: From, linkId: string, on: boolean): ChatUseRefused | undefined {
    const link = this.#linkOf(linkId);
    const personId = this.personOf(from);
    if (link === undefined || personId !== link.personId || from.allowed === "operate")
      return "gone";
    if (on) {
      const bot = this.#state.bot(link.botId);
      if (!this.#options.works || !this.#on() || !this.#mayLink(personId)) return "gone";
      if (bot?.status !== "ready") return "gone";
      if (link.audience !== "private") return "shared";
      if (bot.worksOn !== null) return "elsewhere";
      const can = this.#works(bot.agent);
      if (can === false) return bot.agent === "codex" ? "codex" : "agent";
      if (can === "needs-update") return "update";
    }
    if (link.work === on) return undefined;
    // First, so what ends by this is known to. What only answers goes on.
    this.#endChanged(linkId, "AND message_id IN (SELECT id FROM messages WHERE work IS NOT NULL)");
    flipWork(this.#db, linkId, this.#options.clock.now());
    this.sweep();
    return undefined;
  }

  /**
   * What the link's switch shows; null where there is none: a shared place, a bot elsewhere or
   * whose agent can't, or an engine that offers none. One that is on stays there to turn off.
   */
  useOf({ audience, botId, work }: ChatLink): ChatUse | null {
    if (!this.#options.works) return null;
    const bot = this.#state.bot(botId);
    if (audience !== "private" || bot?.status !== "ready" || bot.worksOn !== null) return null;
    if (this.#works(bot.agent) === false) {
      if (bot.agent === "codex") return "codex";
      return work ? "on" : null;
    }
    return work ? "on" : "off";
  }

  /** Whether the link has a switch, and its bot's program is too old for real work. */
  needsUpdate(link: ChatLink): boolean {
    const bot = this.#state.bot(link.botId);
    return (
      this.useOf(link) !== null && bot !== undefined && this.#works(bot.agent) === "needs-update"
    );
  }

  /** What its person can change of the link beside its bot: the switch, where it has one. */
  offersOf(link: ChatLink): ServiceLink["offers"] {
    return this.useOf(link) === null ? [] : ["use"];
  }

  /** Whether its bot could read there: a channel at Slack, and a bot that runs here. */
  readable({ audience, botId, service }: ChatLink): boolean {
    const bot = this.#state.bot(botId);
    const here = bot?.status === "ready" && bot.worksOn === null;
    return service === "slack" && audience === "shared" && here;
  }

  /** Turns reading on or off, for a caller who checked whose link it is. What runs there goes on. */
  setReads(linkId: string, on: boolean): void {
    this.#db
      .prepare("UPDATE chat_links SET reads = reads + 1 WHERE id = ? AND reads % 2 = ?")
      .run(linkId, on ? 0 : 1);
  }

  /** The message a turn answers, while its bot may read the channel it is from. */
  #mayRead(seq: number, turnId: string): Live | undefined {
    const live = this.#live(seq, "state = 'running'");
    if (live?.turnId !== turnId || !isRead(live.link) || !this.readable(live.link))
      return undefined;
    return this.#state.turn(turnId)?.stopRequested === false ? live : undefined;
  }

  /** `ChannelReads.from`. */
  fromChannel(turnId: string): FromChannel | undefined {
    const row = this.#db
      .prepare(
        `SELECT e.seq, e.thread_id, e.provider_at FROM turns t
           JOIN chat_events e ON e.message_id = t.message_id JOIN chat_links l ON l.id = e.link_id
         WHERE t.id = ? AND l.service = 'slack' AND l.audience = 'shared'`,
      )
      .get(turnId);
    return (
      row && {
        on: this.#mayRead(Number(row.seq), turnId) !== undefined,
        // A thread goes by its first message, which the message itself may be. One chosen with "Ask
        // my bot" is older than what was asked about it, so it always counts as in one.
        inThread: Number(row.thread_id) * 1000 < Number(row.provider_at),
      }
    );
  }

  /** What the turn may read, or why it may not: at most once, and as often as Slack allows. */
  reading(turnId: string, of: ChatReadOf): Reading | NotRead {
    const row = this.#db
      .prepare(
        `SELECT e.seq, e.workspace_id, e.read_at, m.task_id FROM chat_events e
           JOIN messages m ON m.id = e.message_id WHERE e.turn_id = ?`,
      )
      .get(turnId);
    const live = row && this.#mayRead(Number(row.seq), turnId);
    if (live === undefined) return "off";
    if (row!.read_at !== null) return "no-answer";
    const soon = this.#db.prepare(
      "SELECT 1 FROM chat_events WHERE workspace_id = ? AND read_of = ? AND read_at > ?",
    );
    const since = this.#options.clock.now() - CHAT_READ_EVERY_MS;
    if (soon.get(String(row!.workspace_id), of, since) !== undefined) return "slow-down";
    const last =
      of === "thread" &&
      this.#db
        .prepare(
          `SELECT e.read_last FROM chat_events e JOIN messages m ON m.id = e.message_id
           WHERE m.task_id = ? AND e.read_of = 'thread' AND e.read_last IS NOT NULL
           ORDER BY e.read_at DESC LIMIT 1`,
        )
        .get(String(row!.task_id))?.read_last;
    return {
      seq: Number(row!.seq),
      link: live.link,
      of,
      threadId: of === "thread" ? live.place.threadId : null,
      before: (live.sentAt / 1000).toFixed(6),
      ...(last && { after: String(last) }),
    };
  }

  /**
   * Lets what was read into the turn's chat, before its bot is given it: kept is that it was read
   * and nothing of it, and with someone else's words in it the chat is closed to its person's
   * accounts in the same commit. False when reading was turned off or the turn stopped meanwhile.
   */
  keepRead(
    turnId: string,
    { link, of, seq }: Reading,
    messages: readonly Pick<ChatReadMessage, "at">[],
  ): boolean {
    return transaction(this.#db, () => {
      const live = this.#mayRead(seq, turnId);
      if (live?.link.reads !== link.reads) return false;
      const last = of === "thread" ? (messages.at(-1)?.at ?? null) : null;
      this.#db
        .prepare(
          `UPDATE chat_events SET read_of = ?, read_at = ?, read_count = ?, read_last = ?
           WHERE seq = ?`,
        )
        .run(of, this.#options.clock.now(), messages.length, last, seq);
      if (messages.length > 0)
        broughtIn(this.#db, this.#state.message(live.messageId)!.taskId, "words");
      return true;
    });
  }

  /** What was read for a message's answer, once its bot was given any of it. */
  readFor(seq: number): ChatReadOf | undefined {
    const row = this.#db
      .prepare("SELECT read_of FROM chat_events WHERE seq = ? AND read_count > 0")
      .get(seq);
    return row && (row.read_of as ChatReadOf);
  }

  #works(agent: string): ChatWorks {
    return this.#options.works?.(agent) ?? false;
  }

  #linkOf(linkId: string): ChatLink | undefined {
    const row = this.#db.prepare("SELECT * FROM chat_links WHERE id = ?").get(linkId);
    return row && toLink(row);
  }

  /** Every link, oldest first. */
  links(): ChatLink[] {
    return this.#db.prepare("SELECT * FROM chat_links ORDER BY linked_at, id").all().map(toLink);
  }

  /**
   * No link was made or changed later than now, and no chat was written in. Such a time is from a
   * clock that was ahead and has been set right, and would turn questions away until then, or keep a
   * chat going for longer.
   */
  setRight(): void {
    const now = this.#options.clock.now();
    for (const { id, linkedAt } of this.links()) {
      if (linkedAt > now)
        this.#db.prepare("UPDATE chat_links SET linked_at = ? WHERE id = ?").run(now, id);
      if (Number(readMeta(this.#db, usedAt(id)) ?? 0) > now) writeMeta(this.#db, usedAt(id), now);
    }
    this.#db.prepare("UPDATE chat_threads SET last_at = ?1 WHERE last_at > ?1").run(now);
  }

  /** The service says the link is over there. */
  ended(linkId: string): void {
    this.#drop("id = ?", linkId);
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
  #commit(
    kind: string,
    payload: Payload,
    alsoInside: (result: CommitResult) => void = () => {},
    id = `chat:${randomUUID()}`,
  ) {
    const command = { id, kind, payload, at: this.#options.clock.now() };
    return this.#record.commitWith(command, alsoInside);
  }

  /**
   * Takes a message once, into its thread's task, or a new one when that has none. What isn't the
   * link's own, is too long, or can't be proved to be from after it was linked or last changed,
   * leaves nothing. A late one, or one of no exact time, waits for Start.
   */
  receive(message: ChatMessage): ChatReceived {
    if (!this.#on()) return { result: "refused" };
    this.prune();
    const db = this.#db;
    const now = this.#options.clock.now();
    const { ahead = 0, sentAt } = message;
    const given = sentAt ?? message.sentAfter;
    // By this computer's clock, to compare. What is kept is the provider's own.
    const provedAt = (given ?? Number.NaN) - ahead;
    const row = db.prepare("SELECT * FROM chat_links WHERE id = ?").get(message.linkId);
    if (row === undefined) return { result: "gone" };
    const link = toLink(row);
    const audience = heardAs(link, message);
    let { replyUntil } = message;
    // Never later than Discord takes one, whatever the service says.
    if (link.service === "discord" && replyUntil !== undefined)
      replyUntil = Math.min(replyUntil, provedAt + DISCORD_REPLY_MS);
    if (
      audience === undefined ||
      (message.alone === true && replyUntil === undefined) ||
      message.engineId !== readMeta(db, ENGINE_ID) ||
      (message.threadId !== null && !stable(message.threadId)) ||
      !stable(message.eventId) ||
      typeof message.text !== "string" ||
      (message.text.trim() === "" && !message.files?.length) ||
      Buffer.byteLength(message.text) > TEXT_MAX_BYTES ||
      given === undefined ||
      !Number.isSafeInteger(provedAt) ||
      provedAt <= now - EVENTS_KEPT_MS ||
      // A clock this far ahead proves nothing.
      provedAt > now + LATE_MS ||
      (replyUntil !== undefined && !(now < replyUntil)) ||
      !this.#mayLink(link.personId)
    )
      return { result: "refused" };
    // Whatever link it names: a place and a thread in it can each have one.
    const had = db
      .prepare("SELECT seq, state FROM chat_events WHERE workspace_id = ? AND event_id = ?")
      .get(link.workspaceId, message.eventId);
    if (had !== undefined) {
      const starts = had.state !== "waiting" || this.#filesOf(Number(had.seq))?.begun === true;
      return { result: starts ? "duplicate" : "waiting" };
    }
    // One that waited for this engine was asked under the old setting, or of another bot.
    if (provedAt < Math.max(link.linkedAt, Number(readMeta(db, usedAt(link.id)) ?? 0)))
      return { result: "changed" };
    const open = db
      .prepare(
        `SELECT count(*) AS persons, count(*) FILTER (WHERE l.id = ?) AS links
         FROM chat_events e JOIN chat_links l ON l.id = e.link_id
         WHERE ${OPEN} AND state <> 'asking' AND l.person_id = ?`,
      )
      .get(link.id, link.personId)!;
    if (
      Number(open.persons) >= PERSON_OPEN_MAX ||
      Number(open.links) >= LINK_OPEN_MAX ||
      this.hourFull(link.id)
    )
      return { result: "full" };
    const waits = sentAt === undefined || now - provedAt > LATE_MS;
    const files = message.files ?? [];
    const { botId, personId: person, service: via } = link;
    const thread = chatIn(link, message.threadId);
    const inSlack = via === "slack" && audience === "private" && message.direct === true;
    const chatOf = (id: string | undefined) =>
      db
        .prepare("SELECT task_id, last_at FROM chat_threads WHERE link_id = ? AND thread_id = ?")
        .get(link.id, id ?? null);
    const own = chatOf(thread);
    const follows = own === undefined && inSlack && message.follows === true;
    const from = follows ? readMeta(db, lastIn(link.id)) : thread;
    const chat = follows ? chatOf(from) : own;
    const over =
      (follows || (via === "discord" && link.audience === "private")) &&
      now - Number(chat?.last_at) >= PRIVATE_CHAT_MS;
    const taskId = over ? undefined : (chat?.task_id ?? undefined);
    const lost = inSlack && !over && chat ? this.#lost(taskId) : undefined;
    // Its files come before its turn, and so does what it follows in its chat.
    const later = !waits && (files.length > 0 || this.#bringing(link.id, thread, taskId));
    const held = waits || later;
    const others = message.others === true;
    const payload = {
      botId,
      taskId,
      person,
      text: message.text,
      via,
      waits: held,
      // Settled once, as it comes: what it may do never changes after, but to end.
      ...(message.direct === true &&
        audience === "private" &&
        this.useOf(link) === "on" && { work: Number(row.work) }),
      ...(others && { others }),
    };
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
        if (inSlack) writeMeta(db, lastIn(link.id), thread);
        const { seq } = db
          .prepare(
            `INSERT INTO chat_events (link_id, workspace_id, event_id, received_at, provider_at,
               reply_until, thread_id, message_id, turn_id, state, audience, others)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
          )
          .get(
            link.id,
            link.workspaceId,
            message.eventId,
            now,
            given,
            replyUntil ?? null,
            message.threadId,
            String(messageId),
            held ? null : String(startsTurn),
            held ? "waiting" : "running",
            audience,
            others ? 1 : 0,
          )!;
        if (later || files.length > 0)
          db.prepare("INSERT INTO chat_files (seq, files, begun) VALUES (?, ?, ?)").run(
            Number(seq),
            JSON.stringify(files),
            later ? 1 : 0,
          );
        kept = { seq: Number(seq), messageId: String(messageId) };
      });
    } catch (error) {
      if (!(error instanceof NotTaken)) throw error;
    }
    if (kept === undefined) return { result: "refused" };
    if (waits) this.#tell("start", kept.messageId);
    if (later) this.#bring(kept.seq);
    return { result: waits ? "waiting" : "running", seq: kept.seq, ...(lost && { lost }) };
  }

  /** What became in Clawtrate of a thread's chat, where it can't go on: with no task, it was deleted. */
  #lost(taskId: SQLOutputValue | undefined): "archived" | "deleted" | undefined {
    if (taskId === undefined) return "deleted";
    const task = this.#db.prepare("SELECT archived_at FROM tasks WHERE id = ?").get(String(taskId));
    return task?.archived_at === null ? undefined : "archived";
  }

  /** Whether a link has had all it may in an hour: its messages, and each "new chat" typed there. */
  hourFull(linkId: string): boolean {
    const after = this.#options.clock.now() - 60 * 60_000;
    const { n } = this.#db
      .prepare(
        `SELECT (SELECT count(*) FROM chat_events WHERE link_id = ? AND received_at > ?) +
           (SELECT count(*) FROM chat_offers WHERE link_id = ? AND at > ? AND seq IS NULL) AS n`,
      )
      .get(linkId, after, linkId, after)!;
    return Number(n) >= LINK_HOUR_MAX;
  }

  /** How many bytes of files a message may still bring, after those its link had in a day. */
  #room(link: ChatLink, seq: number): number {
    const had = this.#db
      .prepare(
        `SELECT files FROM chat_files JOIN chat_events USING (seq)
         WHERE link_id = ? AND seq < ? AND received_at > ?`,
      )
      .all(link.id, seq, this.#options.clock.now() - 24 * 60 * 60_000)
      .flatMap((row) => JSON.parse(String(row.files)) as ChatServiceFile[])
      // A larger one was never asked for.
      .filter(({ size }) => size <= CHAT_FILE_MAX_BYTES[link.service]);
    return LINK_DAY_BYTES - had.reduce((sum, { size }) => sum + size, 0);
  }

  /**
   * Ends the chat of a thread, or of a place without threads: its next message starts a new one, and
   * so does the next one in no thread of a private Slack conversation. It stops nothing. The task
   * stays, and what runs or waits there goes on. The caller has checked who asks.
   */
  newChat(linkId: string, threadId: string | null): void {
    const row = this.#db.prepare("SELECT * FROM chat_links WHERE id = ?").get(linkId);
    if (row === undefined) return;
    this.#db
      .prepare("DELETE FROM chat_threads WHERE link_id = ? AND thread_id = ?")
      .run(linkId, chatIn(toLink(row), threadId));
    this.#db.prepare("DELETE FROM meta WHERE key = ?").run(lastIn(linkId));
  }

  /**
   * What waits for the person whose command this is, oldest first. Of one task also each reply they
   * were asked about that is going out or settled, while its link and its bot are still the same.
   */
  waiting(from: From, taskId?: string): ChatWaiting[] {
    this.sweep();
    const personId = this.personOf(from);
    return (taskId === undefined ? this.#open() : this.#decided(taskId)).flatMap((seq) => {
      const live = this.#live(seq, "state <> 'running'");
      const stands = live && this.#stands(live, seq);
      if (live === undefined || stands === undefined || live.link.personId !== personId) return [];
      const { cameAt, link, messageId, place, sentAt, turnId } = live;
      const message = this.#state.message(messageId)!;
      const answer = stands === "start" ? undefined : this.#answerOf(turnId);
      const digest = answer && digestOf(live, answer);
      const again = stands === "failed" && digest === live.digest;
      const { replyUntil } = live;
      const readFirst = stands === "post" ? this.#whyItWaits(live, message.taskId) : undefined;
      return [
        {
          ...place,
          seq,
          linkId: link.id,
          botId: link.botId,
          taskId: message.taskId,
          messageId,
          turnId,
          stands,
          sentAt,
          cameAt,
          question: message.text,
          ...(answer &&
            digest !== undefined && {
              reply: {
                ...answer,
                digest,
                ...(again && { again: true as const }),
                ...(again &&
                  replyUntil !== null && { againMs: replyUntil - this.#options.clock.now() }),
              },
            }),
          ...(readFirst && { readFirst }),
        },
      ];
    });
  }

  /** What waits for anyone now or is going out for them, oldest first. Changes nothing. */
  waits(): ChatWaits[] {
    return this.#db
      .prepare("SELECT seq FROM chat_events WHERE state <> 'settled' ORDER BY seq")
      .all()
      .flatMap((row): ChatWaits[] => {
        const seq = Number(row.seq);
        const live = this.#live(seq, "state <> 'settled'");
        const stands = live && this.#stands(live, seq);
        if (live === undefined || (stands === "post" && this.#expired(live))) return [];
        if (stands !== "start" && stands !== "post" && stands !== "posting") return [];
        const { cameAt: at, link, messageId, replyUntil } = live;
        const { botId, id: linkId, personId } = link;
        const { taskId } = this.#state.message(messageId)!;
        const until = stands === "post" ? replyUntil : null;
        return [{ seq, personId, linkId, botId, taskId, stands, at, until }];
      });
  }

  // Once Post has been pressed, a delivery in progress no longer needs a decision.
  readonly #choices = () => {
    const choices = new Map<string, "start" | "post">();
    for (const { taskId, stands } of this.waits()) {
      if (stands !== "posting" && !choices.has(taskId)) choices.set(taskId, stands);
    }
    return choices;
  };

  /** The events of a task that aren't running: all that are open and the last settled, by age. */
  #decided(taskId: string): number[] {
    return this.#db
      .prepare(
        `SELECT e.seq FROM chat_events e JOIN messages m ON m.id = e.message_id
         WHERE m.task_id = ? AND (e.state IN ('waiting', 'asking', 'claimed')
           OR (e.state = 'settled' AND e.answer_digest IS NOT NULL))
         ORDER BY e.state = 'settled', e.seq DESC LIMIT ?`,
      )
      .all(taskId, TOLD_MAX)
      .map((row) => Number(row.seq))
      .sort((a, b) => a - b);
  }

  /** Where it stands for its person; undefined for what they decide nothing about. */
  #stands(live: Live, seq: number): ChatStands | undefined {
    const { digest, outcome, state } = live;
    // One that only waits for its files starts by itself.
    if (state === "waiting") return this.#filesOf(seq)?.begun === true ? undefined : "start";
    // A digest is only on what they were asked about: what others can see, or an answer to one that
    // they asked to read first.
    if (state === "running" || digest === null) return undefined;
    if (state === "asking") return "post";
    if (state === "claimed") return "posting";
    const became = outcome === null ? undefined : this.#became(digest, seq, outcome);
    // What isn't there by now never will be.
    return became === "failed" && this.#expired(live) ? "expired" : became;
  }

  /** Whether its person can send what failed of its reply once more. */
  goesAgain(seq: number): boolean {
    const live = this.#live(seq, "e.state = 'settled' AND e.outcome = 'failed'");
    return live !== undefined && this.#stands(live, seq) === "failed";
  }

  /**
   * What became of a reply its person was asked about, by its `digest`, as they are told of it: not
   * as gone wrong while one of its posts may be there, whatever the rest did. Any other is a private
   * one they can look at themselves.
   */
  #became(digest: string | null, seq: number, outcome: ChatOutcome): ChatOutcome {
    const there = digest === null ? undefined : this.#options.there?.(seq);
    return there === "unsure" ? "uncertain" : there === "all" ? "posted" : outcome;
  }

  /** Start on a message that waits. False when it is refused. */
  start(from: From, seq: number): boolean {
    const live = this.#theirs(from, seq);
    if (live?.state !== "waiting") return false;
    const files = this.#filesOf(seq);
    if (files?.begun) return false;
    this.#byHand.set(seq, this.#options.clock.now());
    if (files === undefined) return this.#start(live, seq);
    this.#db.prepare("UPDATE chat_files SET begun = 1 WHERE seq = ?").run(seq);
    this.#bring(seq);
    return true;
  }

  /**
   * The turn of a message that waited begins. With files, it is the same message again, now
   * carrying them, and saying which didn't come.
   */
  #start({ link, messageId }: Live, seq: number, files: string[] = [], missing: string[] = []) {
    const { botId, personId: person, service: via } = link;
    let started = false;
    // The same message, so real work goes on being that (`chat/work.ts`).
    const work = this.#db.prepare("SELECT work FROM messages WHERE id = ?").get(messageId)?.work;
    const payload = {
      ...{ messageId, botId, person, via, files, missing },
      ...(work != null && { work: Number(work) }),
    };
    this.#commit("chat.start", payload, ({ events }) => {
      const sent = events.find((event) => event.kind === "message.sent");
      const turn = sent
        ? sent.payload.startsTurn
        : events.find((event) => event.kind === "turn.queued")?.payload.turnId;
      if (turn === undefined) return;
      const db = this.#db;
      db.prepare(
        "UPDATE chat_events SET state = 'running', turn_id = ?, message_id = ? WHERE seq = ?",
      ).run(String(turn), String(sent?.payload.messageId ?? messageId), seq);
      if (missing.length) {
        // The download reports names in attachment order, including repeated names.
        let next = 0;
        const marked = this.#filesOf(seq)!.files.map((file) => {
          if (file.name !== missing[next]) return file;
          next++;
          return { ...file, missingFor: String(turn) };
        });
        db.prepare("UPDATE chat_files SET files = ?, begun = 2 WHERE seq = ?").run(
          JSON.stringify(marked),
          seq,
        );
      } else db.prepare("UPDATE chat_files SET begun = 2 WHERE seq = ?").run(seq);
      started = true;
    });
    return started;
  }

  /** The files a message came with, and whether they were asked for. */
  #filesOf(seq: number): { files: ChatServiceFile[]; begun: boolean } | undefined {
    const row = this.#db.prepare("SELECT files, begun FROM chat_files WHERE seq = ?").get(seq);
    if (!row) return undefined;
    const recorded = JSON.parse(String(row.files)) as RecordedFile[];
    return { files: recorded.map(({ missingFor: _, ...file }) => file), begun: row.begun !== 0 };
  }

  /** Whether a message of the thread, or of another one in the same chat, is still getting its files. */
  #bringing(linkId: string, chat: string, taskId: SQLOutputValue | undefined): boolean {
    return (
      this.#db
        .prepare(
          `SELECT 1 FROM chat_files f JOIN chat_events e ON e.seq = f.seq
           WHERE f.begun = 1 AND e.state = 'waiting' AND e.link_id = ?1
             AND (?2 IN ('', IFNULL(e.thread_id, '')) OR e.thread_id IN
               (SELECT thread_id FROM chat_threads WHERE link_id = ?1 AND task_id = ?3))`,
        )
        .get(linkId, chat, taskId ?? null) !== undefined
    );
  }

  /** Gets a message's files and then begins its turn, after what came before it in its chat. */
  #bring(seq: number): void {
    const row = this.#db.prepare("SELECT message_id FROM chat_events WHERE seq = ?").get(seq);
    const chat = this.#state.message(String(row?.message_id))?.taskId ?? "";
    const next = (this.#coming.get(chat) ?? Promise.resolve())
      .then(() => this.#brought(seq))
      .catch(() => {});
    this.#coming.set(chat, next);
    void next.then(() => {
      if (this.#coming.get(chat) === next) this.#coming.delete(chat);
    });
  }

  async #brought(seq: number): Promise<void> {
    const waiting = this.#stop.signal.aborted ? undefined : this.#live(seq);
    const held = this.#filesOf(seq);
    if (waiting?.state !== "waiting" || held === undefined) return;
    const { link, messageId } = waiting;
    const { taskId } = this.#state.message(messageId)!;
    const { files } = this.#options;
    const room = this.#room(link, seq);
    const holds = (): boolean => {
      const live = this.#live(seq);
      return live?.state === "waiting" && !live.held;
    };
    const from = { linkId: link.id, service: link.service, taskId, room, holds };
    // One whose bot can't be told to be itself brings none. Its turn looks for itself, and says so.
    const { ids, missing } =
      files === undefined || held.files.length === 0 || this.#isHeld(waiting)
        ? { ids: [], missing: held.files.map(({ name }) => name) }
        : await files.take(from, held.files, this.#stop.signal);
    // Closing: the next process begins again.
    if (this.#stop.signal.aborted) return files?.drop(ids);
    const live = this.#live(seq);
    if (live?.state === "waiting" && this.#start(live, seq, ids, missing)) return;
    files?.drop(ids);
    this.#end(seq);
  }

  /**
   * A message that waits goes, never run, and so does a task nothing else happened in. A reply that
   * waits is not posted, and its answer stays in its task. A turn is stopped as any other is. False
   * when it ended nothing, as when the reply is on its way already.
   */
  dismiss(from: From, seq: number): boolean {
    const live = this.#theirs(from, seq);
    if (live === undefined || live.state === "running") return false;
    this.#end(seq, { alone: this.#alone(live.messageId) });
    if (live.state === "asking") this.#press(seq, `${NO}${seq}`, "no");
    return true;
  }

  /**
   * Posts a reply its person approved in Clawtrate, one others can see or one they asked to read
   * first, naming the digest they were shown there (`waiting`): of the answer as it is now, also
   * when it changed since they were first asked. Undefined when this approval posted nothing.
   */
  approve(from: From, seq: number, digest: string): Promise<ChatOutcome | undefined> {
    return this.#deliver(seq, { from, digest });
  }

  /**
   * The linked person pressed Post or Don't post on the card only they were shown, in the place
   * itself. `card` is the digest: this one answer, in these words, for this thread. When it settled
   * nothing, as when Clawtrate was first, this says why (`stale`). An answer they asked to read first
   * has no card there, and is sent from Clawtrate alone. `eventId` is the press's own: the same one
   * again is taken once.
   */
  press(
    place: ChatPlace,
    linkId: string,
    card: string,
    post: boolean,
    eventId: string,
  ): "running" | StaleCard {
    const link = this.#linkOf(linkId);
    if (link === undefined || !linked(link, place)) return "duplicate";
    const had = this.#db
      .prepare(
        `SELECT seq, outcome FROM chat_events JOIN chat_offers o USING (seq)
         WHERE o.card = ? AND o.link_id = ? AND ${PRESS}`,
      )
      .get(eventId, linkId);
    // The service hands one over again as nothing of it arrived. What it made of its card goes again
    // too, and an engine that stopped meanwhile left the post undone.
    if (had?.outcome === "failed" || had?.outcome === "uncertain") this.#unpress(linkId, eventId);
    else if (had !== undefined) {
      this.#db.prepare("UPDATE chat_cards SET gone = 0 WHERE seq = ?").run(Number(had.seq));
      return "running";
    }
    const row = this.#db
      .prepare(
        "SELECT seq FROM chat_events WHERE link_id = ? AND answer_digest = ? AND state = 'asking'",
      )
      .get(linkId, card);
    const seq = Number(row?.seq);
    if (row === undefined || this.#live(seq)?.place.audience !== "shared")
      return this.stale(linkId, card);
    // The claim is made before this returns; what becomes of the post is written when it is known.
    if (post) void this.#deliver(seq, { pressed: card, eventId }).catch(() => {});
    else
      transaction(this.#db, () => {
        this.#press(seq, eventId, "dont");
        this.#settle(seq, "ended");
      });
    const { state } = this.#db.prepare("SELECT state FROM chat_events WHERE seq = ?").get(seq)!;
    return state === "asking" ? "waiting" : "running";
  }

  /**
   * What a press on a card nobody can answer there is told: `waiting` while the answer waits in
   * Clawtrate, `duplicate` once its person pressed, there or in Clawtrate, and else `let-go`.
   */
  stale(linkId: string, card: string): StaleCard {
    const row = this.#db
      .prepare(
        `SELECT state, outcome, EXISTS (SELECT 1 FROM chat_offers o
           WHERE o.seq = e.seq AND o.line IN ('post', 'dont', 'no')) AS pressed
         FROM chat_events e WHERE link_id = ? AND answer_digest = ?`,
      )
      .get(linkId, card);
    if (row?.state === "asking") return "waiting";
    const pressed = row?.outcome === "ended" ? row.pressed === 1 : row && row.outcome !== "expired";
    return pressed ? "duplicate" : "let-go";
  }

  /** The press an answer was settled by, or is going out by. */
  pressed(seq: number): string | undefined {
    const row = this.#db
      .prepare(`SELECT card FROM chat_offers WHERE seq = ? AND ${PRESS}`)
      .get(seq);
    return row && String(row.card);
  }

  /** The press that counts for an answer now. None: its person went by Clawtrate. */
  #press(seq: number, eventId?: string, line: "post" | "dont" | "no" = "post"): void {
    this.#db.prepare(`DELETE FROM chat_offers WHERE seq = ? AND ${PRESS}`).run(seq);
    if (eventId === undefined) return;
    this.#db
      .prepare(
        `INSERT INTO chat_offers (card, link_id, thread_id, seq, line, used, at)
         SELECT ?, link_id, ifnull(thread_id, ''), seq, ?, 1, ? FROM chat_events WHERE seq = ?`,
      )
      .run(eventId, line, this.#options.clock.now(), seq);
  }

  /**
   * The service took nothing that came of this press: its person was told that it won't run or said
   * no after it, either side started again meanwhile, or it was handed over again, as nothing of it
   * had arrived. Its answer waits for them again, with the card they pressed. False when it is no
   * press that counts.
   */
  #unpress(linkId: string, eventId: string): boolean {
    return transaction(this.#db, () => {
      const row = this.#db
        .prepare(
          `DELETE FROM chat_offers WHERE card = ? AND link_id = ? AND ${PRESS} RETURNING seq, line`,
        )
        .get(eventId, linkId);
      if (row === undefined) return false;
      const seq = Number(row.seq);
      const { changes } = this.#db
        .prepare(
          `UPDATE chat_events SET state = 'asking', outcome = NULL WHERE seq = ?
             AND (state = 'claimed' OR outcome IN ('failed', 'uncertain', ?))`,
        )
        .run(seq, row.line === "dont" ? "ended" : "failed");
      if (changes === 0) return true;
      this.#db.prepare("DELETE FROM chat_posts WHERE seq = ?").run(seq);
      this.#db.prepare("UPDATE chat_cards SET gone = 0 WHERE seq = ?").run(seq);
      return true;
    });
  }

  /**
   * The linked person's Stop in the thread: what runs there ends, as a turn stopped here does, and
   * so does what only waits for its files. Whoever else reads there changes nothing about it. False
   * when there was nothing to end, as with an answer that is on its way already.
   */
  stop(place: ChatPlace, linkId: string): boolean {
    const link = this.#linkOf(linkId);
    if (link === undefined || !linked(link, { ...place, audience: link.audience })) return false;
    const rows = this.#db
      .prepare(
        `SELECT seq FROM chat_events LEFT JOIN chat_files USING (seq)
         WHERE link_id = ? AND thread_id IS ?
           AND (state = 'running' OR (state = 'waiting' AND begun = 1))`,
      )
      .all(linkId, place.threadId);
    for (const row of rows) this.#end(Number(row.seq), { pressed: true });
    return rows.length > 0;
  }

  /**
   * The same Stop, pressed while this engine was away: an answer that is ready doesn't go either. One
   * whose card they have already seen still waits for them.
   */
  stopped(linkId: string, threadId: string): void {
    for (const { seq } of this.#db
      .prepare(
        `SELECT seq FROM chat_events LEFT JOIN chat_files USING (seq)
         WHERE link_id = ? AND thread_id IS ? AND ${GOES_ON}`,
      )
      .all(linkId, threadId))
      this.#stopAway(Number(seq));
  }

  /**
   * This engine was away for so long that the service may have forgotten a Stop. So nothing asked by
   * then goes on by itself, but for what its person began or approved here since. `before` is by the
   * service's clock, which is `ahead` of this one.
   */
  outlived(before: number, ahead: number): void {
    for (const row of this.#db
      .prepare(
        `SELECT seq FROM chat_events LEFT JOIN chat_files USING (seq)
         WHERE provider_at <= ? AND ${GOES_ON}`,
      )
      .all(before)) {
      const seq = Number(row.seq);
      if ((this.#byHand.get(seq) ?? -Infinity) + ahead <= before) this.#stopAway(seq);
    }
  }

  #stopAway(seq: number): void {
    this.#posting(seq, "ended");
    this.#end(seq, { pressed: true });
  }

  /** The link, when it is there, this is its place and its person's, and they may still have it. */
  hears(place: ChatPlace, linkId: string): ChatLink | undefined {
    const link = this.#on() ? this.#linkOf(linkId) : undefined;
    return link &&
      linked(link, { ...place, audience: link.audience }) &&
      this.#mayLink(link.personId)
      ? link
      : undefined;
  }

  /**
   * What a message asked, in its person's own words and with their own files; else undefined.
   * `direct`: it could start real work, so it was sent in their direct messages.
   */
  request(seq: number): { text: string; files: ChatServiceFile[]; direct: boolean } | undefined {
    const row = this.#db
      .prepare(
        `SELECT e.message_id, e.others, m.work FROM chat_events e
           LEFT JOIN messages m ON m.id = e.message_id WHERE e.seq = ?`,
      )
      .get(seq);
    const message = row && this.#state.message(String(row.message_id));
    if (message == null || row!.others !== 0) return undefined;
    return {
      text: withoutMissing(message.text),
      files: this.#filesOf(seq)?.files ?? [],
      direct: row!.work !== null,
    };
  }

  /**
   * The person was told that this message won't run, as the engine's word came too late. One that
   * waited for Start and that they started goes on, and is given back. Of a press on Post or Don't
   * post nothing is left. `ahead` is the message's (`ChatMessage`).
   */
  late(linkId: string, eventId: string, ahead = 0): number | undefined {
    if (this.#unpress(linkId, eventId)) return undefined;
    const row = this.#db
      .prepare(
        `SELECT seq, received_at + ? - provider_at > ? AND (state <> 'waiting' OR begun = 1) AS started
         FROM chat_events LEFT JOIN chat_files USING (seq)
         WHERE link_id = ? AND event_id = ? AND ${OPEN}`,
      )
      .get(ahead, LATE_MS, linkId, eventId);
    if (row === undefined) return undefined;
    const seq = Number(row.seq);
    if (row.started === 1) return seq;
    this.#end(seq);
    return undefined;
  }

  /** The replies that wait for their person's yes, oldest first. */
  asking(): ({ seq: number; link: ChatLink; place: ChatPlace; digest: string } & Answer)[] {
    return this.#open().flatMap((seq) => {
      const live = this.#live(seq);
      const answer = live?.state === "asking" ? this.#answerOf(live.turnId) : undefined;
      return live?.digest == null || live.held || answer === undefined
        ? []
        : [{ seq, link: live.link, place: live.place, digest: live.digest, ...answer }];
    });
  }

  /**
   * Posts what of a reply surely didn't go, for the person who linked it. An uncertain part never
   * goes again (`post`), and of a reply they were asked about nothing does while a part of it is
   * uncertain. Undefined when it is refused.
   */
  again(from: From, seq: number): Promise<ChatOutcome | undefined> {
    return this.#deliver(seq, { from });
  }

  /** Whether its run waits for its person in Clawtrate; undefined for what doesn't run. */
  paused(seq: number): boolean | undefined {
    const row = this.#db
      .prepare("SELECT turn_id FROM chat_events WHERE seq = ? AND state = 'running'")
      .get(seq);
    return (
      row &&
      this.#state.requestsOf(String(row.turn_id)).some((request) => request.status === "open")
    );
  }

  /** What became of an event; undefined while it is open, and once it has left the record. */
  outcome(seq: number): ChatOutcome | undefined {
    const row = this.#db
      .prepare("SELECT answer_digest, outcome FROM chat_events WHERE seq = ?")
      .get(seq);
    return row?.outcome
      ? this.#became(row.answer_digest as string | null, seq, row.outcome as ChatOutcome)
      : undefined;
  }

  /**
   * Why the person of a settled message reads no answer there, while its link is the one it came by.
   * `kept`: some of the answer is in Clawtrate alone. `changed`: its person changed the link while
   * it ran or waited, also when that gave the place another bot. `again`: its run was ended as the
   * bot's settings file couldn't be opened. Else its run ended without one, and not by a Stop.
   * Undefined for every other end.
   */
  unanswered(seq: number): "kept" | "changed" | "again" | Turn | undefined {
    const endedBy = (why: string): boolean =>
      this.#db
        .prepare(
          `SELECT 1 FROM chat_events e JOIN chat_links l ON l.id = e.link_id
             JOIN receipts ON command_id = ?
           WHERE e.seq = ?`,
        )
        .get(`${why}${seq}`, seq) !== undefined;
    if (endedBy(CHANGED)) return "changed";
    if (endedBy(HELD)) return "again";
    const row = this.#db
      .prepare(
        `SELECT e.outcome, e.turn_id, ifnull(e.audience, l.audience) AS heard_as
         FROM chat_events e JOIN chat_links l ON l.id = e.link_id AND l.linked_at <= e.received_at
         WHERE e.seq = ?`,
      )
      .get(seq);
    if (row === undefined || row.turn_id === null) return undefined;
    // One for a place others read was on its card.
    if (row.outcome === "failed" || row.outcome === "uncertain")
      return row.heard_as === "private" ? "kept" : undefined;
    const turn = this.#state.turn(String(row.turn_id));
    if (row.outcome !== "ended" || turn === undefined) return undefined;
    if (turn.failureKind === "engine-restarted") return turn;
    if (turn.stopRequested) return undefined;
    const answered = this.#answerOf(turn.id) !== undefined;
    return turn.status === "failed" || (turn.status === "finished" && !answered) ? turn : undefined;
  }

  /** Whether the turn's bot can't run now, whatever is asked of it, until something is changed. */
  cantRun({ taskId }: Turn): boolean {
    const bot = this.#state.bot(this.#state.task(taskId)?.botId ?? "");
    return bot?.status !== "ready" || whyTaskNotRunnable(this.#state, { taskId }) !== undefined;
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
      const turnNow = live?.turnId == null ? undefined : this.#state.turn(live.turnId);
      // What waits, waits on while its bot is held. A turn still to begin looks for itself.
      if (live === undefined) this.#end(seq);
      else if (live.held && turnNow?.status === "running")
        this.#stopHeld(turnNow, () => this.#end(seq, { why: HELD }));
      else if (this.#expired(live)) {
        if (live.state === "asking") this.#settle(seq, "expired");
        // Its time ran out between the end of its turn and its post.
        if (live.state === "running" && turnNow?.status === "finished") {
          this.#settle(seq, "expired");
          this.#tell("here", live.messageId);
        }
      }
      // An answer that was ready while the file couldn't be opened goes once it can be.
      else if (!live.held && live.state === "running" && turnNow?.status === "finished")
        this.#ended(turnNow.id);
    }
    // Every run of real work that may not go on, whatever became of its message: a retry's too.
    for (const { id, bot_id: botId } of this.#db
      .prepare(
        `SELECT turns.id, turns.status, turns.message_id, tasks.bot_id FROM turns
           JOIN messages ON messages.id = turns.message_id JOIN tasks ON tasks.id = turns.task_id
         WHERE turns.ended_at IS NULL AND turns.status IN ('queued', 'running')
           AND turns.stop_requested = 0 AND messages.work IS NOT NULL`,
      )
      .all()
      .filter(
        (row) =>
          this.#state.workOf(String(row.message_id))?.holds !== true &&
          (row.status === "running" || this.#state.folderHeld(String(row.bot_id)) === undefined),
      )) {
      const turn = this.#state.turn(String(id));
      // Taking one back looks again, which takes the next ones too.
      if (turn === undefined) continue;
      const stop = () => this.#takeOrStop(turn.id);
      if (this.#state.folderHeld(String(botId)) === undefined) stop();
      else this.#stopHeld(turn, stop);
    }
  }

  /** Stops a run whose bot's settings file was found closed, and says so in its chat, once. */
  #stopHeld({ id, taskId, stopRequested }: Turn, stop: () => void): void {
    stop();
    // One that was stopped already ended by that.
    if (stopRequested) return;
    const bot = this.#state.bot(this.#state.task(taskId)!.botId)!;
    const payload = { taskId, text: notOpenedLine(bot.name) };
    this.#commit("turn.line", payload, undefined, `${HELD}line:${id}`);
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
    this.#db
      .prepare(
        `DELETE FROM meta WHERE key GLOB '${CALLED}*' AND NOT EXISTS
           (SELECT 1 FROM chat_events WHERE seq = CAST(substr(key, ${CALLED.length + 1}) AS INTEGER))`,
      )
      .run();
  }

  #open(): number[] {
    return this.#db
      .prepare(`SELECT seq FROM chat_events WHERE ${OPEN} ORDER BY seq`)
      .all()
      .map((row) => Number(row.seq));
  }

  #tell(what: ChatNotice["what"], messageId: string, brief?: string): void {
    const taskId = this.#state.message(messageId)?.taskId;
    if (taskId === undefined) return;
    const link = this.#db
      .prepare(
        `SELECT l.person_id FROM chat_events e JOIN chat_links l ON l.id = e.link_id
         WHERE e.message_id = ?`,
      )
      .get(messageId);
    try {
      this.#options.notify(
        { what, taskId, messageId, ...(brief && { brief }) },
        link && String(link.person_id),
      );
    } catch {
      // What it was to tell of is kept, and shown in Clawtrate all the same.
    }
  }

  #heard({ kind, payload }: StoredEvent): void {
    if (kind === "turn.ended") {
      this.#ended(String(payload.turnId));
      this.#line(String(payload.turnId));
    }
    if (kind === "message.sent" && typeof payload.closed === "string")
      this.#offer(payload.closed, String(payload.text));
    this.sweep();
  }

  /** The one line a request of real work leaves in its chat, whenever its end is heard of. */
  #line(turnId: string): void {
    const turn = this.#state.turn(turnId);
    const work = turn && this.#state.workOf(turn.messageId);
    if (turn === undefined || work === undefined) return;
    const text = workLine(work.service, this.#state.requestsOf(turnId));
    const id = `${LINE}${turnId}`;
    const payload = { taskId: turn.taskId, text };
    this.#record.commit({ id, kind: "turn.line", payload, at: this.#options.clock.now() });
  }

  /** Offers a new chat for a request that wanted an account its chat is closed to, while it holds. */
  #offer(turnId: string, line: string): void {
    const turn = this.#state.turn(turnId);
    if (turn === undefined || this.#state.workOf(turn.messageId)?.holds !== true) return;
    this.#options.offer?.(turnId, line);
  }

  /**
   * The accounts whose answers the chat's person asked to read first there, and hasn't allowed for a
   * request since. What one gave may be in a later answer too, so while there is any, each waits.
   */
  #readFirst(taskId: string): string[] {
    // The last yes to each account: SQLite gives the row of the highest `rowid`.
    const yeses = this.#db
      .prepare(
        `SELECT id, json_extract(answer_json, '$.optionId') AS chosen, MAX(rowid) FROM requests
         WHERE task_id = ? AND id LIKE '${ACCOUNT_CARD}%' AND status = 'answered'
           AND json_extract(answer_json, '$.optionId') IN (?, ?)
         GROUP BY id`,
      )
      .all(taskId, ALLOW_REQUEST, ANSWER_FIRST);
    return yeses.flatMap(({ chosen, id }) =>
      chosen === ANSWER_FIRST ? [String(id).slice(ACCOUNT_CARD.length)] : [],
    );
  }

  /** What an answer waits for that its person didn't ask to read as its own request asked them. */
  #whyItWaits({ link, place, turnId }: Live, taskId: string): ChatWaiting["readFirst"] {
    if (place.audience !== "private" || turnId === null) return undefined;
    const asked = this.#state
      .requestsOf(turnId)
      .some(
        ({ answer, id }) =>
          id.startsWith(ACCOUNT_CARD) &&
          (answer as { optionId?: unknown } | null)?.optionId === ANSWER_FIRST,
      );
    const ids = asked ? [] : this.#readFirst(taskId);
    // A new chat has begun there since, where answers don't wait for this.
    const goesOn = this.#db
      .prepare("SELECT 1 FROM chat_threads WHERE link_id = ? AND task_id = ?")
      .get(link.id, taskId);
    if (ids.length === 0 || goesOn === undefined) return undefined;
    const canAllow =
      accountsClosedIn(this.#state, taskId, link.personId) === undefined &&
      ids.every((id) => canAskFor(this.#state, link.personId, link.botId, id));
    return {
      accounts: ids.flatMap((id) => this.#state.connection(id)?.address ?? []),
      ...(canAllow && { canAllow }),
    };
  }

  /** What a finished turn answered with; undefined for one that has not, or gave nothing. */
  #answerOf(turnId: string | null): Answer | undefined {
    const turn = turnId === null ? undefined : this.#state.turn(turnId);
    if (turn?.status !== "finished") return undefined;
    const said = this.#state
      .saidIn(turn)
      .filter((each) => each.role === "bot" && each.progress !== true);
    const files = said.flatMap(({ file }) => file ?? []);
    const words = said.map((each) => each.text.trim()).filter((text) => text !== "");
    if (fileHeldBack(this.#state, turn.id)) words.push(FILE_NOT_SENT);
    const text = words.join("\n\n") || files.map(({ name }) => name).join(", ");
    if (text === "") return undefined;
    // Build the same reply for review and delivery, leaving the task's words as the bot wrote them.
    const row = this.#db
      .prepare(
        "SELECT files FROM chat_events JOIN chat_files USING (seq) WHERE message_id = ? AND turn_id = ?",
      )
      .get(turn.messageId, turn.id);
    if (!row) return { text, files };
    const recorded = JSON.parse(String(row.files)) as RecordedFile[];
    const missing = recorded.flatMap((file) => (file.missingFor === turn.id ? [file.name] : []));
    const via = this.#state.message(turn.messageId)?.via;
    return { text: via && missing.length ? withMissing(text, missing, via) : text, files };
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
    const answer = this.#answerOf(turnId);
    const live = this.#live(seq);
    if (turn === undefined || answer === undefined || live === undefined) {
      this.#settle(seq, "ended");
      // It finished without words: they would wait there for an answer that doesn't come.
      if (live !== undefined && turn?.status === "finished") this.#tell("here", turn.messageId);
      return;
    }
    if (this.#expired(live)) {
      this.#settle(seq, "expired");
      return this.#tell("here", turn.messageId);
    }
    if (live.place.audience === "private" && this.#readFirst(turn.taskId).length === 0) {
      // A failure to write what became of it leaves it claimed, and so uncertain.
      void this.#deliver(seq).catch(() => {});
      return;
    }
    // The card and every post say the same name, whatever the bot is called by then.
    if (live.place.audience === "shared")
      writeMeta(this.#db, calledAt(seq), this.#state.bot(live.link.botId)?.name ?? "");
    this.#db
      .prepare("UPDATE chat_events SET state = 'asking', answer_digest = ? WHERE seq = ?")
      .run(digestOf(live, answer), seq);
    this.#letGo(live.link.id, seq);
    this.#tell("approval", turn.messageId);
  }

  /** Only the newest answers of a link wait for Post, this one among them. An older one stays here. */
  #letGo(linkId: string, seq: number): void {
    const older = this.#db
      .prepare(
        `SELECT seq FROM chat_events JOIN turns ON turns.id = turn_id
         WHERE link_id = ? AND state = 'asking' AND seq <> ?
         ORDER BY turns.ended_at DESC, seq DESC LIMIT -1 OFFSET ?`,
      )
      .all(linkId, seq, LINK_OPEN_MAX - 1);
    for (const row of older) this.#end(Number(row.seq));
  }

  #expired({ replyUntil }: Live): boolean {
    return replyUntil !== null && !(this.#options.clock.now() < replyUntil);
  }

  /**
   * Everything that must hold, read now. Synchronous, so a claim made with it can rest on it.
   * `where` is which events may: the open ones, unless a reply on its way is looked at again. None
   * from before its link went to the bot it is with now, also when that bot had it before.
   */
  #live(seq: number, where = OPEN): Live | undefined {
    if (!this.#on()) return undefined;
    const row = this.#db
      .prepare(
        `SELECT l.*, e.event_id, e.message_id, e.turn_id, e.state, e.outcome, e.answer_digest,
           e.provider_at, e.received_at, e.reply_until, e.thread_id AS to_thread,
           ifnull(e.audience, l.audience) AS heard_as
         FROM chat_events e
         JOIN chat_links l ON l.id = e.link_id AND l.linked_at <= e.received_at
         JOIN bots b ON b.id = l.bot_id AND b.status = 'ready'
         JOIN messages m ON m.id = e.message_id
         JOIN tasks t ON t.id = m.task_id AND t.archived_at IS NULL AND t.bot_id = l.bot_id
         WHERE e.seq = ? AND ${where}`,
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
      audience: row.heard_as as ChatPlace["audience"],
    };
    // By when it came, as the service's own time can't be told by a clock here that is wrong.
    const tooOld = Number(row.received_at) <= this.#options.clock.now() - EVENTS_KEPT_MS;
    if (tooOld || !this.#mayLink(link.personId)) return undefined;
    const held = this.#state.folderHeld(link.botId) !== undefined;
    // While it is held no work holds, and that alone ends nothing.
    if (!held && this.#state.workOf(String(row.message_id))?.holds === false) return undefined;
    return {
      link,
      held,
      place,
      eventId: String(row.event_id),
      state: String(row.state),
      outcome: row.outcome as ChatOutcome | null,
      messageId: String(row.message_id),
      turnId: row.turn_id === null ? null : String(row.turn_id),
      digest: row.answer_digest === null ? null : String(row.answer_digest),
      sentAt: Number(row.provider_at),
      cameAt: Number(row.received_at),
      replyUntil: row.reply_until === null ? null : Number(row.reply_until),
    };
  }

  /**
   * Whether nothing of an event of this person's goes now, as its bot's settings file can't be opened.
   * Anyone else is told no more than of one that isn't there.
   */
  heldFor(from: From, seq: number): boolean {
    const live = this.#live(seq, "1");
    return live?.held === true && live.link.personId === this.personOf(from);
  }

  /** Whether its bot's settings file can't be opened, looking now. The look can end its link. */
  #isHeld({ link }: Live): boolean {
    this.#options.look?.(link.botId);
    return this.#state.folderHeld(link.botId) !== undefined;
  }

  /** The work, when it still holds and the command is its person's. */
  #theirs(from: From, seq: number): Live | undefined {
    const live = this.#live(seq);
    if (live === undefined) this.#end(seq);
    return live?.link.personId === this.personOf(from) ? live : undefined;
  }

  #settle(seq: number, outcome: ChatOutcome): void {
    this.#byHand.delete(seq);
    this.#db
      .prepare(`UPDATE chat_events SET state = 'settled', outcome = ? WHERE seq = ? AND ${OPEN}`)
      .run(outcome, seq);
  }

  /**
   * True when its task was made for this message and only ever looked at since. Anything a person did
   * there keeps it: a name, a pin, a model, a file put in it, a call, the archive.
   */
  #alone(messageId: string): boolean {
    const happened = this.#db
      .prepare(
        `SELECT kind FROM events WHERE kind <> 'task.marked'
           AND task_id = (SELECT task_id FROM messages WHERE id = ?) ORDER BY sequence`,
      )
      .all(messageId);
    return happened.map(({ kind }) => kind).join() === "task.created,message.sent";
  }

  /** Ends a turn nobody pressed Stop on: one that waits goes with its message, any other is stopped. */
  #takeOrStop(turnId: string, inside?: () => void, id?: string): void {
    const turn = this.#state.turn(turnId);
    // Of a retry that waits only the retry goes, as with a Stop.
    if (turn?.status === "queued" && turn.retryOf === undefined)
      this.#commit("queued.cancel", { messageId: turn.messageId }, inside, id);
    else this.#commit("turn.stop", { turnId }, inside, id);
  }

  /**
   * Ends open work: a message its bot never had goes, and a turn is stopped, in the same write.
   * `pressed`: by their Stop in the thread, which leaves the message of a turn that waits in its
   * task. `why`: what ended it, which that write then says, but for one already stopped and one whose
   * bot has answered.
   */
  #end(
    seq: number,
    how: { alone?: boolean; why?: typeof CHANGED | typeof HELD; pressed?: boolean } = {},
  ): void {
    const { alone = false, why, pressed = false } = how;
    const row = this.#db
      .prepare(`SELECT state, message_id, turn_id FROM chat_events WHERE seq = ? AND ${OPEN}`)
      .get(seq);
    if (row === undefined) return;
    const settle = () => this.#settle(seq, "ended");
    const id = why && `${why}${seq}`;
    const dismissed = () => {
      settle();
      // Its task goes with it, and nobody deleted a chat.
      if (!alone) return;
      this.#db
        .prepare(
          `DELETE FROM chat_threads WHERE task_id IS NULL AND (link_id, thread_id) IN
             (SELECT link_id, IFNULL(thread_id, '') FROM chat_events WHERE seq = ?)`,
        )
        .run(seq);
    };
    if (row.state === "waiting")
      this.#commit("chat.dismiss", { messageId: String(row.message_id), alone }, dismissed, id);
    else if (row.state === "running") {
      const turnId = String(row.turn_id);
      const as = this.#state.turn(turnId)?.stopRequested === true ? undefined : id;
      if (pressed) this.#commit("turn.stop", { turnId }, settle, as);
      else this.#takeOrStop(turnId, settle, as);
    } else settle();
  }

  /** Ends what is open on a link, or `which` of it, because its person changes the link. */
  #endChanged(linkId: string, which = ""): void {
    for (const row of this.#db
      .prepare(`SELECT seq FROM chat_events WHERE link_id = ? AND ${OPEN} ${which} ORDER BY seq`)
      .all(linkId))
      this.#end(Number(row.seq), { why: CHANGED });
  }

  /** What became of a reply that was claimed. */
  #posting(seq: number, outcome: ChatOutcome): void {
    this.#byHand.delete(seq);
    this.#db
      .prepare(
        "UPDATE chat_events SET state = 'settled', outcome = ? WHERE seq = ? AND state = 'claimed'",
      )
      .run(outcome, seq);
  }

  /**
   * Takes the one claim an event has and hands its reply over. The last check, the claim and the
   * hand-over are one synchronous step. A claim is given back only with a press of which the service
   * took nothing (`#unpress`), so nothing is posted twice: with no `digest` or press, `from` asks
   * again for what `post` knows surely didn't go.
   */
  async #deliver(
    seq: number,
    approval?: { from: From; digest?: string } | { pressed: string; eventId: string },
  ): Promise<ChatOutcome | undefined> {
    const db = this.#db;
    const press = approval && "pressed" in approval ? approval.eventId : undefined;
    const retried = approval !== undefined && "from" in approval && approval.digest === undefined;
    const where = retried ? "e.state = 'settled' AND e.outcome = 'failed'" : undefined;
    const mayAsk = ({ link }: Live): boolean =>
      approval === undefined ||
      "pressed" in approval ||
      (approval.from.allowed !== "operate" && this.personOf(approval.from) === link.personId);
    // What a person sends looks at the file first, and what goes by itself does once it was closed.
    // The claim then reads all of it again, as the look can end the link.
    const due = this.#live(seq, where);
    if (due !== undefined && !mayAsk(due)) return undefined;
    if (due !== undefined && (approval !== undefined || due.held) && this.#isHeld(due))
      return undefined;
    const claimed = transaction(db, () => {
      const live = this.#live(seq, where);
      const answer = live && this.#answerOf(live.turnId);
      if (live === undefined || answer === undefined || this.#expired(live)) return undefined;
      const { digest, link, place } = live;
      if (retried && this.#became(digest, seq, "failed") !== "failed") return undefined;
      if (!mayAsk(live)) return undefined;
      const named =
        approval && ("pressed" in approval ? approval.pressed : (approval.digest ?? digest));
      const current = digestOf(live, answer);
      // A card in the place itself, and a reply sent again, are about the answer first asked about.
      const first = approval === undefined || "pressed" in approval || retried;
      // Others can see it, or its person asked to read it first.
      const asks = place.audience === "shared" || digest !== null;
      if (asks && (named !== current || (first && current !== digest))) return undefined;
      db.prepare("UPDATE chat_events SET state = 'claimed', outcome = NULL WHERE seq = ?").run(seq);
      if (approval !== undefined) this.#byHand.set(seq, this.#options.clock.now());
      this.#press(seq, press);
      const { eventId, messageId } = live;
      const { taskId } = this.#state.message(messageId)!;
      const reply: ChatReply = {
        ...place,
        linkId: link.id,
        eventId: press ?? eventId,
        taskId,
        ...answer,
        previews: false,
        mentions: false,
      };
      return { digest, messageId, reply };
    });
    if (claimed === undefined) {
      this.sweep();
      return undefined;
    }
    const sent = await this.#posted(claimed.reply, seq);
    // Closing: it stays claimed, and the next process asks what became of it (`left`).
    if (this.#stop.signal.aborted) return undefined;
    // Its press came too late. What the answer waits for now, or goes out by, isn't this one's.
    if (this.pressed(seq) !== press) return undefined;
    const outcome =
      sent === true ? "posted" : sent === false ? "failed" : sent === "ended" ? sent : "uncertain";
    return this.#delivered(seq, claimed.messageId, claimed.digest, outcome);
  }

  // The notification and the card agree, even if only part of a long reply may be there.
  #delivered(
    seq: number,
    messageId: string,
    digest: string | null,
    outcome: ChatOutcome,
  ): ChatOutcome {
    this.#posting(seq, outcome);
    const result = this.#became(digest, seq, outcome);
    if (result !== "posted") {
      // Private replies have no approval card. One part may be there even if the rest failed.
      const unsure =
        result === "uncertain" || (digest === null && this.#options.there?.(seq) === "unsure");
      this.#tell("here", messageId, unsure ? "Your reply may not have arrived." : undefined);
    }
    return result;
  }

  /**
   * What the service answered to the post; undefined when it may have gone, or for no answer. What
   * was held back only because the bot's settings file couldn't be opened failed: it can go again.
   */
  async #posted(reply: ChatReply, seq: number): Promise<boolean | "ended" | undefined> {
    let stop = (): void => {};
    const late = new Promise<undefined>((resolve) => {
      stop = this.#options.clock.after(this.#options.postMs ?? POST_MS, () => resolve(undefined));
    });
    this.#waits.add(stop);
    try {
      let held = false;
      const holds = (): boolean => {
        const live = this.#live(seq, "e.state = 'claimed'");
        const stands = live !== undefined && !this.#expired(live);
        held = stands && live.held;
        return stands && !live.held;
      };
      const sent = await Promise.race([this.#options.post(reply, { seq, holds }), late]);
      return sent === "ended" && held ? false : sent;
    } catch {
      return undefined;
    } finally {
      stop();
      this.#waits.delete(stop);
    }
  }
}
