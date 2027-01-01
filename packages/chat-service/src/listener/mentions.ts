// One person's mentions in servers and their direct messages, as their Discord room answers them
// through the listener. Discord can show a person something alone only after they pressed a button.
// So a server sees fixed lines and nothing else until that person chose Post: that it works, that
// an answer is ready with "See it", or that there is none. Kept are the ids of those lines and of
// the threads the app opened, never a word or a name.
import {
  CHAT_FILES_MAX,
  CHAT_PART_MAX,
  CHAT_TEXT_MAX_BYTES,
  utf8Length,
  type ChatDelivery,
  type ChatPress,
  type ChatSend,
  type ChatSendOutcome,
  type ChatServiceFile,
} from "@clawtrate/core";
import { randomToken } from "../crypto.ts";
import { cardText, discordTime, PRIVATE, toDiscordText } from "../discord.ts";
import { cardId, isOver, outcome, pressOf, SAID, wait, type Link } from "../installation-room.ts";
import { HOLD_MS, KEEP_MS, MINUTE } from "../room.ts";
import type { Delivered, Parts, RoomHost } from "../room.ts";
import { record, stableId, type CallAnswer } from "../slack.ts";
import { failedLine, LINES } from "../words.ts";
import {
  CONTENT_MAX,
  madeAt,
  snowflake,
  type Button,
  type Deleted,
  type Heard,
  type ListenerCall,
} from "./protocol.ts";

/** A quick engine's own answer comes first, so nothing shows "working" that isn't. */
const QUICK_MS = 250;
/** Discord takes answers to a press this long, so the copy one person sees is over by then. */
const COPY_MS = 15 * MINUTE;
/** "Done" may come just before what it is about. */
export const REST_MS = 2_000;
/** The posts of an answer follow the word that it is posted, its files among them. */
const POSTS_MS = 30_000;
const MAX_THREADS = 500;
/** Discord knows a nonce again for "a few minutes". After this nobody asks for it any more. */
const NONCE_MS = 3 * MINUTE;

type Shows = "working" | "waiting" | "held" | "away";
/** What the app posted in a thread and takes away or changes later. */
interface Posted {
  linkId: string;
  thread: string;
  /** Null until Discord said which message it is. */
  message: string | null;
  /** Until then: the same nonce again gives that message. Kept before the post leaves. */
  asked?: { nonce: string; at: number };
}
/** The app's line in a thread that says something runs. One that says why nothing does stays. */
interface Line extends Posted {
  at: number;
  shows: Shows | "done";
  /** In the person's direct conversation, where a line that is over just goes. */
  direct: boolean;
  /** An answer was posted there under it, so it can't end as one with none. */
  posted?: boolean;
}
/** The line of an answer that waits for its person. */
interface Card extends Posted {
  at: number;
  /** When its person first saw it, and when its posts are too late to be expected. */
  seen?: number;
  settled?: number;
  dont?: boolean;
  /** Something was posted there since. */
  posted?: boolean;
  /** Its line says that there is no answer. One that is posted from Clawtrate still takes it away. */
  over?: boolean;
}
/** The last of a line: it goes, or says why the computer didn't answer, or that no answer comes. */
interface Last {
  remove?: true;
  away?: true | "outdated";
}
/** A line that still has to have its last. */
interface Untold extends Posted, Last {
  at: number;
}
/** A thread the app answers in, and the channel it stands in, or itself when that isn't known. */
interface Thread {
  placeId: string;
  opened?: true;
  told?: true;
  at: number;
}
/** The line that offers a new chat, in the person's direct conversation. */
interface Offer extends Posted {
  at: number;
}

/** What `DiscordRoom` lends of itself. */
export interface Room {
  parts: Parts;
  host: RoomHost;
  link(placeId: string, senderId: string): Link | undefined;
  links(): Link[];
  taken(user: string, id: string, full: boolean): "new" | "before" | "over" | "full";
  tellUsedUp(user: string, whose: "over" | "full"): boolean;
  events(linkId: string): boolean;
  named(files: unknown[], own: boolean): ChatServiceFile[];
  hand(link: Link, delivery: Omit<ChatDelivery, "service">): Promise<Delivered>;
  drop(link: Link): void;
  turn<T>(lane: string, work: () => Promise<T>): Promise<T>;
  once(link: Link | null, call: () => Promise<CallAnswer>): Promise<CallAnswer>;
  plan(time: number): void;
}
export interface Pressed {
  link: Link;
  threadId: string;
  what: { kind: "press"; card: string; press: ChatPress } | { kind: "stop" };
  /** To be called once it is passed on: one that is refused leaves the line as it is. */
  heeded?(): void;
}

const lineKey = (linkId: string, thread: string) => `line:${linkId}:${thread}`;
const cardKey = (card: string) => `card:${card}`;
const offerKey = (card: string) => `offer:${card}`;
const threadKey = (thread: string) => `thread:${thread}`;
/** Whether a link may answer in a thread: the thread's own does, and its channel's. */
const isOf = (link: Link, id: string, { placeId }: Thread) =>
  link.placeId === id || link.placeId === placeId;
const lane = (linkId: string, thread: string) => `${linkId} ${thread}`;
const untoldKey = (one: Posted) => `untold:${one.message ?? one.asked?.nonce}`;
/** Discord writes the person's name there. No post of the app's notifies anyone. */
const named = (user: string) => `<@${user}>`;
/** What Discord's clock and this one may be apart. */
const APART_MS = 5_000;
/** Whether a message is older than this link, so that a card on it belongs to one before. */
export const isBefore = (link: Link, message: unknown): boolean => {
  const id = record(message)?.id;
  // Every id Discord gives a message is this long.
  return snowflake(id) && id.length > 16 && madeAt(id) + APART_MS < link.at;
};
const failed = (why: Extract<ChatSendOutcome, { outcome: "failed" }>["why"]): ChatSendOutcome => ({
  outcome: "failed",
  why,
});

export class Mentions {
  readonly #room: Room;

  constructor(room: Room) {
    this.#room = room;
  }
  get #kept() {
    return this.#room.host.kept;
  }
  #now(): number {
    return this.#room.parts.now();
  }
  /** With a `link`, not once that is over: Discord may have asked to wait meanwhile. */
  #call(call: ListenerCall, link: Link | null = null): Promise<CallAnswer> {
    return this.#room.once(link, () =>
      this.#room.parts.listener.call(call).catch(() => ({ ok: null }) as const),
    );
  }

  #knownAt({ channel, server }: Deleted): Thread | undefined {
    return server === null ? undefined : this.#kept.get<Thread>(threadKey(channel));
  }
  /** Whose link a message is for. A thread's own comes before its channel's, as for a command. */
  linkOf(message: Deleted): Link | undefined {
    const { user, channel, server } = message;
    const known = this.#knownAt(message);
    const link =
      this.#room.link(server === null ? user : channel, user) ??
      (known && this.#room.link(known.placeId, user));
    return link && (server === null || link.workspaceId === server) ? link : undefined;
  }

  /** Taken once this returns; the work goes on after. `full`: everybody's day is used up. */
  heard(message: Heard, full: boolean): void {
    const { id, user, channel, server } = message;
    const room = this.#room;
    const known = this.#knownAt(message);
    const link = this.linkOf(message);
    // Nothing is kept of someone without a link, not even that they were here.
    if (!link) return room.host.background(this.#stranger(message));
    const came = room.taken(user, id, full);
    if (came === "new") room.host.background(this.#take(link, message, known));
    else if (came !== "before" && room.tellUsedUp(user, came)) {
      const theirs = came === "over" ? LINES.today() : LINES.full("Discord");
      const content = server === null ? theirs : LINES.serverCouldnt();
      room.host.background(this.#call({ call: "post", channel, content }));
    }
  }

  /** One line an hour for someone with no link here. In a server everyone can read it. */
  async #stranger({ user, channel, server }: Heard): Promise<void> {
    const content = server === null ? LINES.notLinked() : LINES.serverNotLinked(named(user));
    await this.#call({
      call: "post",
      channel,
      content,
      hourly: user,
      button: { press: "open", linkBot: true },
    });
  }

  async #take(link: Link, message: Heard, known?: Thread): Promise<void> {
    const { id, user, channel, server } = message;
    const { linkId } = link;
    const inThread = known !== undefined || message.thread === true;
    // A thread Discord opens under a message has that message's id.
    const thread = server === null || inThread ? channel : id;
    const bot = link.face.name;
    // It was too long on its way. What else runs there keeps its line.
    if (madeAt(id) + HOLD_MS <= this.#now()) {
      const content = LINES.serverCouldnt();
      return void (await this.#call({ call: "post", channel, content, hourly: user }));
    }
    // Nothing is opened or written for it, and more of them get no other line for an hour.
    if (!this.#room.events(linkId)) {
      const content = server === null ? LINES.busy(bot) : LINES.serverCouldnt();
      return void (await this.#call({ call: "post", channel, content, hourly: user }));
    }
    const namedFiles = () => this.#room.named(message.files, !message.forwarded);
    const attached = message.text.trim() === "" ? namedFiles() : undefined;
    // A file is a question too. A bare mention needs only a hint where it was written.
    if (attached?.length === 0 && !message.quoted?.files.length) {
      const content = LINES.askQuestion();
      return void (await this.#call({ call: "post", channel, content, hourly: user }, link));
    }
    let opened = false;
    if (server !== null && !inThread) {
      // Everyone reads its name too, so it says nothing of the bot.
      const name = LINES.threadName();
      const made = await this.#call({ call: "thread", channel, message: id, name });
      // Without a thread there is nowhere to answer, so nothing runs.
      if (made.ok === false) {
        const content =
          made.why === "permission-missing" ? LINES.noThread() : LINES.serverCouldnt();
        return void (await this.#call({ call: "post", channel, content }));
      }
      opened = idOf(made) === thread;
    }
    this.#keepThread(thread, known ?? { placeId: link.placeId, ...(opened && { opened: true }) });
    const says = async (content: string): Promise<void> =>
      void (await this.#room.turn(lane(linkId, thread), () => this.#say(link, thread, content)));
    if (utf8Length(message.text) > CHAT_TEXT_MAX_BYTES)
      return says(server === null ? LINES.tooLong(bot) : LINES.serverCouldnt());

    const { quoted } = message;
    const only = (quoted?.files ?? []).map(({ id, filename }): ChatServiceFile => {
      const others = !quoted?.own && { others: true as const };
      return { id, name: filename, type: "", size: 0, ...others, unreadable: true };
    });
    const files = [...(attached ?? namedFiles()), ...only].slice(0, CHAT_FILES_MAX);
    const words = { text: message.text, files };
    const delivery: Omit<ChatDelivery, "service"> = {
      t: "event",
      installationId: `discord:${user}`,
      workspaceId: link.workspaceId,
      placeId: link.placeId,
      senderId: user,
      audience: server === null ? "private" : "shared",
      linkId,
      eventId: id,
      sentAt: madeAt(id),
      threadId: thread,
      unsigned: server === null ? "direct" : "mention",
      ...(message.forwarded
        ? { kind: "ask", ...words, own: false, question: "" }
        : { kind: "message", ...words }),
    };
    // The line stands before anything the engine sends for it, however quick its bot is.
    const { answer, quick } = await this.#room.turn(lane(linkId, thread), async () => {
      const answer = this.#room.hand(link, delivery);
      const quick = await Promise.race([answer, wait(QUICK_MS).then(() => null)]);
      if (quick === null || quick === "running" || quick === "held")
        await this.#newLine(link, thread, "working");
      else if (quick === "waiting") await this.#newLine(link, thread, "waiting");
      return { answer, quick };
    });
    if (quick === "waiting") return;
    const result = quick ?? (await answer);
    // Of one that waits for its computer the engine's room tells more (`held`).
    if (result === "running" || result === "held") return;
    await this.#room.turn(lane(linkId, thread), () =>
      this.#came(link, thread, result, quick === null),
    );
  }
  /** What came of a question that isn't running. `signed`: a line stands there that says it works. */
  async #came(
    link: Link,
    thread: string,
    result: Exclude<Delivered, "running" | "held">,
    signed: boolean,
  ): Promise<void> {
    const { linkId } = link;
    if (result === "not-linked") this.#room.drop(link);
    if (result === "ended") return this.done(link, thread);
    // Its person deleted it, or the engine had it before or answered it by itself.
    if (isOver(result)) return signed ? this.#clear(linkId, thread) : undefined;
    if (result === "waiting") return this.#newLine(link, thread, "waiting");
    const key = lineKey(linkId, thread);
    const line = this.#kept.get<Line>(key);
    if ((result !== "away" && result !== "silent" && result !== "outdated") || !line)
      return void (await this.#say(link, thread, this.#no(link, result)));
    // In its place, and until it gets there: the listener may be away too.
    this.#kept.delete(key);
    await this.#lastly(line, { away: result === "outdated" ? result : true });
  }
  /** In a server, "see why in Clawtrate" is only for what the engine surely answered itself. */
  #no({ audience, face, senderId }: Link, result: keyof typeof SAID): string {
    if (audience === "private") return SAID[result](face.name);
    // Its person ended it by a change of their own: before others that reads as their Stop does.
    if (result === "changed") return LINES.noAnswer();
    return result === "refused" || result === "gone"
      ? LINES.serverNot(named(senderId))
      : LINES.serverCouldnt();
  }
  /** More of a question that waits for its computer. A server is told of nothing but the end. */
  async held(link: Link, thread: string, now: Delivered): Promise<void> {
    if (!this.goesTo(link, thread)) return;
    if (now !== "running" && now !== "held") return this.#came(link, thread, now, true);
    const waits = now === "held" && link.audience === "private";
    await this.#turnTo(link, thread, waits ? "held" : "working");
  }

  #keepThread(thread: string, where: Omit<Thread, "at">): void {
    this.#kept.put(threadKey(thread), { ...where, at: this.#now() } satisfies Thread);
    const all = this.#kept.list<Thread>("thread:");
    if (all.length <= MAX_THREADS) return;
    const [oldest] = all.toSorted(([, a], [, b]) => a.at - b.at);
    this.#kept.delete(oldest![0]);
  }

  /**
   * What a press is about when it is on one of these lines or copies. `not-yours` is for everyone
   * but the person who asked, `over` for a card or thread that is settled, and `ended` for a card
   * whose link is gone or was replaced.
   */
  pressed(action: Record<string, unknown>): Pressed | "not-yours" | "over" | "ended" | undefined {
    const custom = record(action.data)?.custom_id;
    if (action.type !== 3 || typeof custom !== "string") return undefined;
    const [name, id = ""] = custom.split(" ");
    const linkOf = (find: (link: Link) => boolean) => this.#room.links().find(find);
    if (name === "stop") {
      const thread = this.#kept.get<Thread>(threadKey(id));
      if (!thread) return "not-yours";
      const own = linkOf((one) => one.placeId === id);
      const above = linkOf((one) => one.placeId === thread.placeId);
      // Both may work there: it stops the one whose line it stands on.
      const line = own && above && this.#kept.get<Line>(lineKey(above.linkId, id));
      const isOnIt = line && line.message === record(action.message)?.id;
      const link = isOnIt ? above : (own ?? above);
      return link ? { link, threadId: id, what: { kind: "stop" } } : "over";
    }
    const press = pressOf(name);
    const card = this.#kept.get<Card>(cardKey(id));
    const { content, flags: shown } = record(action.message) ?? {};
    if (!press || !card) {
      // Post stands on a copy that only its person sees. On what a server sees it is nobody's.
      const open = action.guild_id !== undefined && typeof shown === "number" && !(shown & PRIVATE);
      const user = stableId(record(record(action.member)?.user)?.id);
      // The line of "See it" names its person, whose room this is.
      const theirs = press === "see" && user !== null && content === LINES.ready(named(user));
      if ((press === "see" || (press && open)) && !theirs) return "not-yours";
      // Only cards for a place others read are kept here, and none of those is an offer.
      if (!press || press === "new-chat") return undefined;
      // A thread can have a link of its own, and nothing is kept here of a command's card.
      if (user && this.#room.link(String(action.channel_id), user)) return undefined;
      const thread = this.#kept.get<Thread>(threadKey(String(action.channel_id)));
      const now = thread && linkOf((one) => one.placeId === thread.placeId);
      if (now) return isBefore(now, action.message) ? "ended" : "over";
      return theirs ? "ended" : undefined;
    }
    const link = linkOf((one) => one.linkId === card.linkId);
    if (!link) return "ended";
    // One whose line says that there was no answer too: only the engine knows whether it still waits.
    const message = record(action.message)?.id;
    const heeded = () => {
      if (press === "see") {
        const now = this.#now();
        // Discord may not have said which message it made of the line.
        const { asked, ...rest } = card;
        const line = card.message ?? (snowflake(message) ? message : null);
        const still = line === null && asked && { asked };
        this.#kept.put(cardKey(id), { ...rest, ...still, message: line, seen: now } satisfies Card);
        this.#room.plan(now + COPY_MS);
      } else if (press === "dont")
        this.#kept.put(cardKey(id), { ...card, dont: true } satisfies Card);
    };
    return { link, threadId: card.thread, what: { kind: "press", card: id, press }, heeded };
  }

  #text(link: Link, shows: Shows): string {
    if (link.audience === "private") return LINES[shows](link.face.name);
    if (shows === "waiting") return LINES.serverWaiting(named(link.senderId));
    return shows === "away" ? LINES.serverAway() : LINES.serverWorking();
  }

  #words(link: Link, thread: string, shows: Shows): Words {
    const button = buttonOf(link, thread, shows);
    return { content: this.#text(link, shows), ...(button && { button }) };
  }

  /** A line under what was said last. The one before it goes. */
  async #newLine(link: Link, thread: string, shows: Shows): Promise<void> {
    const { linkId } = link;
    await this.#clear(linkId, thread);
    const direct = link.audience === "private";
    const line: Line = { linkId, thread, at: this.#now(), message: null, shows, direct };
    await this.#post(lineKey(linkId, thread), line, link, this.#words(link, thread, shows));
  }
  /**
   * Posts what is changed or taken away later. It is kept before the post leaves, so it is found
   * again also when nobody here hears what Discord answers.
   */
  async #post(
    key: string,
    one: Line | Card | Offer,
    link: Link,
    words: Words,
  ): Promise<CallAnswer> {
    const now = this.#now();
    const before = this.#open(one);
    const asked = before ?? { nonce: randomToken(12), at: now };
    this.#kept.put(key, { ...one, message: null, asked });
    this.#room.plan(now + MINUTE);
    const answer = await this.#ask({ thread: one.thread, asked }, link, words);
    // One asked for before may stand there, whatever became of this one.
    if (answer.ok === false && !before) this.#kept.delete(key);
    this.#keepId(key, answer);
    await this.#denied(link, one.thread, answer);
    return answer;
  }
  /**
   * The channel reads it where Discord let the app open a thread and not write there: only for the
   * app's own thread, once, while the channel still has this link.
   */
  async #denied(link: Link, thread: string, answer: CallAnswer): Promise<void> {
    if (answer.ok !== false || answer.why !== "permission-missing") return;
    if (link.audience !== "shared") return;
    const key = threadKey(thread);
    const where = this.#kept.get<Thread>(key);
    if (!where?.opened || where.told || where.placeId !== link.placeId || thread === link.placeId)
      return;
    const live = this.#room.link(where.placeId, link.senderId);
    if (live?.linkId !== link.linkId || live.engineId !== link.engineId) return;
    this.#kept.put(key, { ...where, told: true } satisfies Thread);
    await this.#call(
      { call: "post", channel: where.placeId, content: LINES.noThreadWrite() },
      link,
    );
  }
  /** What to ask for a message with, while Discord still knows it. */
  #open({ message, asked }: Posted): Posted["asked"] {
    return message === null && asked && asked.at + NONCE_MS > this.#now() ? asked : undefined;
  }
  /**
   * Gives the message that was made with this nonce, or makes it where the first post never
   * arrived. By itself it says a fixed line with no name, for one that is changed or goes at once.
   */
  #ask(
    { thread, asked }: { thread: string; asked: { nonce: string } },
    link: Link | null,
    words: Words = { content: LINES.serverWorking() },
  ): Promise<CallAnswer> {
    return this.#call({ call: "post", channel: thread, ...words, nonce: asked.nonce }, link);
  }
  #keepId(key: string, answer: CallAnswer): void {
    const message = idOf(answer);
    const newest = message !== null && this.#kept.get<Line | Card | Offer>(key);
    if (!newest) return;
    const { asked: _, ...rest } = newest;
    this.#kept.put(key, { ...rest, message });
  }
  /** Asks which message something that goes on standing there is, if nobody said it yet. */
  async #learn(key: string, link: Link | null = null, words?: Words): Promise<void> {
    const one = this.#kept.get<Line | Card | Offer>(key);
    const asked = one && this.#open(one);
    if (!asked) return;
    this.#room.plan(this.#now() + MINUTE);
    this.#keepId(key, await this.#ask({ thread: one.thread, asked }, link, words));
  }
  /** Why nothing runs, or that a new chat began. It stays as it is. */
  async #say(link: Link, thread: string, content: string): Promise<CallAnswer> {
    await this.#clear(link.linkId, thread);
    const answer = await this.#call({ call: "post", channel: thread, content });
    await this.#denied(link, thread, answer);
    return answer;
  }
  /** Null when someone took the message away there. */
  async #edit(link: Link, channel: string, message: string, words: Words) {
    const answer = await this.#call({ call: "edit", channel, message, ...words }, link);
    return answer.ok === false && answer.why === "place-gone" ? null : answer;
  }
  async #clear(linkId: string, thread: string): Promise<void> {
    const line = this.#kept.get<Line>(lineKey(linkId, thread));
    if (!line) return;
    this.#kept.delete(lineKey(linkId, thread));
    await this.#remove(line);
  }
  async #remove(one: Posted): Promise<void> {
    await this.#lastly(one, { remove: true });
  }
  /** `key`: where it is kept on, as a late post still takes it away. */
  async #noAnswer(one: Posted, key?: string): Promise<void> {
    if (key !== undefined) await this.#learn(key);
    await this.#lastly((key !== undefined && this.#kept.get<Card>(key)) || one);
  }
  /** The last that is done to a line. */
  async #lastly(one: Posted, { remove, away }: Last = {}): Promise<void> {
    const { linkId, thread, message } = one;
    const last = { ...(remove && { remove }), ...(away && { away }) };
    if (message === null) return this.#findLast(one, last);
    const key = untoldKey(one);
    const before = this.#kept.get<Untold>(key);
    const at = { channel: thread, message };
    const link = away && this.#room.links().find((link) => link.linkId === linkId);
    const content = link ? this.#no(link, away === true ? "away" : away!) : LINES.noAnswer();
    const answer = await this.#call(
      remove ? { call: "remove", ...at } : { call: "edit", ...at, content },
    );
    if (answer.ok || (answer.ok === false && answer.why !== "slow-down")) {
      if (before) this.#kept.delete(key);
      return;
    }
    // Nobody took it, or nobody knows, so without another try the line would stay as it is. Each
    // wait is as long as all before it.
    const now = this.#now();
    const since = before?.at ?? now;
    if (!before || (remove && !before.remove))
      this.#kept.put(key, {
        linkId,
        thread,
        message,
        at: since,
        ...last,
      } satisfies Untold);
    this.#room.plan(now + Math.max(MINUTE, now - since));
  }
  /** The same for one whose message nobody said yet. It is kept until that is known. */
  async #findLast(one: Posted, last: Last): Promise<void> {
    const { linkId, thread } = one;
    const key = untoldKey(one);
    const asked = this.#open(one);
    if (!asked) return void (one.asked && this.#kept.delete(key));
    const now = this.#now();
    const untold: Untold = { linkId, thread, message: null, asked, at: now };
    this.#kept.put(key, { ...untold, ...last } satisfies Untold);
    this.#room.plan(now + MINUTE);
    const answer = await this.#ask({ thread, asked }, null);
    const message = idOf(answer);
    // Nobody took it, or nobody knows: it is asked for again.
    if (message === null && (answer.ok !== false || answer.why === "slow-down")) return;
    this.#kept.delete(key);
    if (message !== null) await this.#lastly({ linkId, thread, message }, last);
  }

  /** An engine posts nowhere but where its person was heard. */
  goesTo(link: Link, thread: string): boolean {
    const known = this.#kept.get<Thread>(threadKey(thread));
    return known !== undefined && isOf(link, thread, known);
  }
  /** A send with no address of its own: it goes to the thread or the direct conversation. */
  async post(link: Link, { threadId: thread, what }: ChatSend): Promise<ChatSendOutcome> {
    if (!this.goesTo(link, thread)) return failed("refused");
    const shared = link.audience === "shared";
    const { linkId } = link;
    switch (what.as) {
      case "post": {
        if (typeof what.text !== "string" || what.text.trim() === "") return failed("refused");
        if (what.text.length > CHAT_PART_MAX.discord) return failed("too-long");
        const content = toDiscordText(what.text);
        const answer = await this.#call({ call: "post", channel: thread, content }, link);
        if (answer.ok !== false) await this.posted(link, thread);
        return outcome(answer);
      }
      case "card": {
        if (!shared || !cardId(what.card) || typeof what.text !== "string")
          return failed("refused");
        if (cardText(what.text, what.note) === null) return failed("too-long");
        const now = this.#now();
        const key = cardKey(what.card);
        const line = this.#kept.get<Line>(lineKey(linkId, thread));
        const again = this.#kept.get<Card>(key);
        // Only one whose message is known can become the card.
        if (line?.message === null) await this.#clear(linkId, thread);
        const message = again?.message ?? line?.message ?? null;
        const card: Card = { linkId, thread, at: now, message };
        const words = readyWords(link, what.card);
        let answer: CallAnswer | null = null;
        if (message !== null) {
          this.#kept.put(key, card);
          this.#room.plan(now + KEEP_MS);
          answer = await this.#edit(link, thread, message, words);
          if (answer?.ok === false) this.#kept.delete(key);
        }
        const asked = again?.asked && { asked: again.asked };
        answer ??= await this.#post(key, { ...card, message: null, ...asked }, link, words);
        if (answer.ok !== false && line && line.message !== null)
          this.#kept.delete(lineKey(linkId, thread));
        return outcome(answer);
      }
      case "offer": {
        if (!cardId(what.card) || typeof what.text !== "string") return failed("refused");
        // Its line is for one person, and everyone reads this one.
        if (shared) return outcome(await this.#say(link, thread, LINES.serverNewChat()));
        if (what.text.length > CONTENT_MAX) return failed("too-long");
        const button = { press: "new-chat", id: what.card } as const;
        const offer: Offer = { linkId, thread, at: this.#now(), message: null };
        const words = { content: what.text, button };
        return outcome(await this.#post(offerKey(what.card), offer, link, words));
      }
      case "card-gone": {
        if (!cardId(what.card)) return failed("refused");
        if (shared) return this.gone(what);
        const key = offerKey(what.card);
        // Its message may still be unknown. Asked for, it is found, or made to be changed at once.
        await this.#learn(key);
        const offer = this.#kept.get<Offer>(key);
        if (!offer) return failed("too-late");
        this.#kept.delete(key);
        const { message } = offer;
        if (message === null) {
          await this.#remove(offer);
          return failed("too-late");
        }
        const at = { channel: offer.thread, message };
        return outcome(
          await this.#call(
            typeof what.text === "string" && what.text.trim() !== ""
              ? { call: "edit", ...at, content: what.text.slice(0, CONTENT_MAX) }
              : { call: "remove", ...at },
          ),
        );
      }
      case "status":
        return this.#status(link, thread, what);
      default:
        return failed("refused");
    }
  }

  async #status(
    link: Link,
    thread: string,
    what: Extract<ChatSend["what"], { as: "status" }>,
  ): Promise<ChatSendOutcome> {
    const direct = link.audience === "private";
    const bot = link.face.name;
    if (what.status === "failed") {
      const own = failedLine(bot, what, this.#now(), discordTime);
      // Its person ended it by a change of their own: before others that reads as their Stop does.
      if (!direct && what.why === "changed") await this.done(link, thread);
      else await this.#say(link, thread, direct ? own : LINES.serverFailed(named(link.senderId)));
      return { outcome: "posted" };
    }
    const { status } = what;
    if (status === "restarted")
      await this.#say(link, thread, direct ? LINES.restarted(bot) : LINES.serverCouldnt());
    else if (status === "done") await this.done(link, thread);
    else await this.#turnTo(link, thread, status);
    return { outcome: "posted" };
  }
  /** Nothing runs there any more. In a server its line says so, unless an answer comes at once. */
  async done({ audience, linkId }: Link, thread: string): Promise<void> {
    if (audience === "private") return this.#clear(linkId, thread);
    const key = lineKey(linkId, thread);
    const line = this.#kept.get<Line>(key);
    if (!line || line.shows === "done") return;
    this.#kept.put(key, { ...line, shows: "done", at: this.#now() } satisfies Line);
    this.#later(linkId, thread);
  }
  /** The engine can't be reached. */
  async away(link: Link, thread: string): Promise<void> {
    if (this.goesTo(link, thread)) await this.#turnTo(link, thread, "away");
  }
  /** Its line says another thing now, or there is one. */
  async #turnTo(link: Link, thread: string, shows: Shows): Promise<void> {
    const key = lineKey(link.linkId, thread);
    const line = this.#kept.get<Line>(key);
    if (line?.shows === shows) return;
    if (!line || line.message === null) return this.#newLine(link, thread, shows);
    this.#kept.put(key, { ...line, shows, at: this.#now(), posted: false } satisfies Line);
    const words = this.#words(link, thread, shows);
    if (await this.#edit(link, thread, line.message, words)) return;
    this.#kept.delete(key);
    await this.#newLine(link, thread, shows);
  }

  /** Something of the bot's went to everyone there, so its line has done its work. */
  async posted({ linkId, audience }: Link, thread: string): Promise<void> {
    if (audience === "private") return this.#clear(linkId, thread);
    const line = this.#kept.get<Line>(lineKey(linkId, thread));
    if (line) this.#kept.put(lineKey(linkId, thread), { ...line, posted: true } satisfies Line);
    for (const [key, card] of this.#kept.list<Card>("card:")) {
      if (card.linkId !== linkId || card.thread !== thread) continue;
      // Settled before it was posted: this post is what became of it.
      if (card.settled === undefined && !card.over)
        this.#kept.put(key, { ...card, posted: true } satisfies Card);
      else {
        this.#kept.delete(key);
        await this.#remove(card);
      }
    }
  }

  /** A card is settled, here or in Clawtrate, or the copy its person saw ran out. */
  async gone({ card: id, posted }: { card: string; posted?: boolean }): Promise<ChatSendOutcome> {
    const key = cardKey(id);
    const card = this.#kept.get<Card>(key);
    if (!card) return failed("too-late");
    if (card.over) return { outcome: "posted" };
    if (posted === false || (posted === undefined && card.dont)) {
      this.#kept.put(key, { ...card, over: true } satisfies Card);
      await this.#noAnswer(card, key);
    } else if (card.posted) {
      this.#kept.delete(key);
      await this.#remove(card);
    } else {
      const rest = posted ? POSTS_MS : REST_MS;
      this.#kept.put(key, { ...card, settled: this.#now() + rest } satisfies Card);
      this.#later(card.linkId, card.thread, rest);
    }
    return { outcome: "posted" };
  }

  /** Says that there is no answer, unless one comes at once. */
  #later(linkId: string, thread: string, rest = REST_MS): void {
    const due = this.#now() + rest;
    this.#room.plan(due);
    // A short rest is waited out here. The room's own alarm sees to a longer one.
    if (rest > REST_MS) return;
    this.#room.host.background(
      wait(rest).then(() =>
        this.#room.turn(lane(linkId, thread), () => this.#lastWords(linkId, thread, due)),
      ),
    );
  }

  /** Brings every line whose time has come to its last words, and forgets what ended. */
  async tidy(): Promise<void> {
    const now = this.#now();
    const links = this.#room.links();
    const lanes = new Map<string, () => Promise<void>>();
    for (const [, { linkId, thread }] of [
      ...this.#kept.list<Card>("card:"),
      ...this.#kept.list<Line>("line:"),
    ])
      lanes.set(lane(linkId, thread), () => this.#lastWords(linkId, thread));
    for (const [key, thread] of this.#kept.list<Thread>("thread:"))
      if (!links.some((link) => isOf(link, key.slice("thread:".length), thread)))
        this.#kept.delete(key);
    for (const [key, { linkId, at }] of this.#kept.list<Offer>("offer:"))
      if (!links.some((link) => link.linkId === linkId) || at + KEEP_MS <= now)
        this.#kept.delete(key);
      else this.#room.plan(at + KEEP_MS);
    const untold = this.#kept.list<Untold>("untold:");
    await Promise.all([
      ...[...lanes].map(([name, work]) => this.#room.turn(name, work)),
      ...untold.map(([key, { linkId, thread }]) =>
        this.#room.turn(lane(linkId, thread), async () => {
          // It may have had them while this waited its turn.
          const one = this.#kept.get<Untold>(key);
          if (one && one.at + KEEP_MS <= now) this.#kept.delete(key);
          else if (one) await this.#lastly(one, one);
        }),
      ),
    ]);
  }

  /** `due`: a wait until then is over. By the clock its timer may end a little early. */
  async #lastWords(linkId: string, thread: string, due = 0): Promise<void> {
    const now = Math.max(this.#now(), due);
    const linked = this.#room.links().find((link) => link.linkId === linkId);
    let next = Infinity;
    const last: (() => Promise<void>)[] = [];
    for (const [key, card] of this.#kept.list<Card>("card:")) {
      if (card.linkId !== linkId || card.thread !== thread) continue;
      const end = card.at + KEEP_MS;
      const until = Math.min(card.settled ?? Infinity, (card.seen ?? Infinity) + COPY_MS);
      const ended = !linked || end <= now;
      if (!card.over && (ended || until <= now)) last.push(() => this.#noAnswer(card, key));
      else if (linked && !ended && card.message === null)
        last.push(() => {
          const words = readyWords(linked, key.slice("card:".length));
          return this.#learn(key, linked, card.over ? undefined : words);
        });
      if (ended) this.#kept.delete(key);
      else if (card.over) next = Math.min(next, end);
      else if (until > now) next = Math.min(next, end, until);
      else {
        this.#kept.put(key, { ...card, over: true } satisfies Card);
        next = Math.min(next, end);
      }
    }
    const key = lineKey(linkId, thread);
    const line = this.#kept.get<Line>(key);
    if (line) {
      const end = line.at + (line.shows === "done" ? REST_MS : KEEP_MS);
      if (linked && end > now) {
        next = Math.min(next, end);
        const { shows } = line;
        // It goes on standing there, so it says what it said.
        const words = shows === "done" ? undefined : this.#words(linked, thread, shows);
        if (line.message === null) last.push(() => this.#learn(key, linked, words));
      } else {
        this.#kept.delete(key);
        last.push(() => (line.direct || line.posted ? this.#remove(line) : this.#noAnswer(line)));
      }
    }
    if (next < Infinity) this.#room.plan(Math.max(next, now + 1_000));
    for (const work of last) await work();
  }
}

/** What stands in one message: Discord shows the button under it. */
type Words = Pick<Extract<ListenerCall, { call: "post" }>, "content" | "button">;
const readyWords = (link: Link, id: string): Words => ({
  content: LINES.ready(named(link.senderId)),
  button: { press: "see", id },
});
const idOf = (answer: CallAnswer): string | null =>
  answer.ok && snowflake(answer.value.id) ? answer.value.id : null;
/**
 * Stop while it works or waits for its computer. What waits for its person is in Clawtrate, where
 * only they have a way to it.
 */
const buttonOf = ({ audience }: Link, thread: string, shows: Shows): Button | undefined => {
  if (shows === "working" || shows === "held") return { press: "stop", id: thread };
  return shows === "waiting" && audience === "private" ? { press: "open" } : undefined;
};
