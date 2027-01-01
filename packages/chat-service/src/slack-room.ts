// A Slack workspace's room: its encrypted sign-in, every event of that workspace and every post to
// it.
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_FILES_MAX,
  CHAT_READ_EVERY_MS,
  CHAT_READ_MAX,
  CHAT_TEXT_MAX_BYTES,
  chatFileIsTheirs,
  utf8Length,
  wantsNewChat,
  type ChatDelivery,
  type ChatEnded,
  type ChatPress,
  type ChatRead,
  type ChatReadCall,
  type ChatReadOf,
  type ChatSend,
  type ChatSendOutcome,
  type ChatServiceFile,
  type ChatServicePlace,
} from "@clawtrate/core";
import { digest } from "./crypto.ts";
import {
  cardId,
  endedLine,
  EVENTS_A_DAY,
  pressOf,
  InstallationRoom,
  isOver,
  outcome,
  SAID,
  TOLD_MS,
  wait,
  type Link,
  type Sign,
} from "./installation-room.ts";
import {
  DAY,
  KEEP_MS,
  MINUTE,
  minuteLimit,
  SLACK_LINK_PATH,
  WAITING_PATH,
  within,
} from "./room.ts";
import type { Delivered, FileSource, InstallationPort, Parts, RoomHost } from "./room.ts";
import { newer, readOf } from "./slack-read.ts";
import {
  createSlack,
  dressed,
  plain,
  record,
  SLACK_TIMEOUT_MS,
  stableId,
  tooLong,
  tooLongForCard,
  toSlackText,
  type CallAnswer,
  type Slack,
  type SlackMethod,
} from "./slack.ts";
import { FAILED, failedLine, LINES, waitingLine } from "./words.ts";

/** The status call's share of the time a visible sign has. */
const STATUS_MS = 1_200;
/** A quick engine's own answer comes first, so nothing shows "working" that isn't. */
const QUICK_MS = 250;
/** Slack takes answers to an "Ask" or a press this long. */
const RESPONSE_MS = 30 * MINUTE;
export const ASK_CALLBACK = "ask";
/** The button that opens Clawtrate. */
const OPENS = "open";
/** In the place of a name, for a conversation that Slack doesn't name. */
const UNNAMED = /^(?:privategroup|directmessage|mpdm-.*|)$/;
/** How long Slack lets a press open a window. */
const TRIGGER_MS = 3_000;
/** The most characters Slack holds for a window. */
const METADATA_MAX = 3_000;
const QUESTION_MAX = 1_000;
/** A person's own messages: with a file, and an answer in a thread shown in the conversation too. */
const SUBTYPES = new Set<unknown>(["file_share", "thread_broadcast"]);
const MAX_REVOKES = 12;
/** What revoking waits at most for the lines before it. */
const LAST_LINE_MS = 1_500;
/** How often a minute one person gets a line about something of which nothing is kept. */
const UNKEPT_A_MINUTE = 5;
/** The longest line that comes with a button of its own. */
const LINE_MAX = 500;
/** How long after an upload Slack shows the file under its link. */
const UPLOAD_REST_MS = 2_000;
/** The public channels the app is in are looked through for a name this many pages at most. */
const CHANNEL_PAGES = 10;

interface SignIn {
  sealed: string;
  botUserId: string;
  appId?: string;
  workspaceId: string;
  at: number;
  /** The last link is gone and Slack hasn't confirmed the end yet: how often it was asked. */
  revoking?: number;
  /** The engine that had it. */
  engineId?: string;
  /** The engine that was told it isn't over yet, and waits to hear that it is. */
  waits?: string;
  /** When this workspace was last read each way: all its links share what Slack allows. */
  read?: { [of in ChatReadOf]?: number };
}
/** What an engine is still to hear about a sign-in that was this room's: nobody else knows. */
interface Tell {
  at: number;
  word: "revoked" | "unrevoked";
  workspaceId: string;
  tries: number;
  next: number;
}
/** A line of ours in a private conversation that goes once something comes in its place. */
interface Line {
  at: number;
  channel: string;
  ts: string;
  says?: "working" | "held" | "away";
}
/** Where something happened, and how a line of the service's own gets there. */
interface Spot {
  channel: string;
  user: string;
  /** Absent in a channel whose thread nobody would look into yet. */
  thread?: string;
  audience: "private" | "shared";
  /** Slack's address for an answer to this person alone. In memory only. */
  response?: string;
}

export class SlackRoom extends InstallationRoom {
  protected readonly service = "slack";
  protected override readonly keeps = {
    "seen:": KEEP_MS,
    "day:": DAY,
    "thread:": KEEP_MS,
    "waiting:": KEEP_MS,
    "offer:": KEEP_MS,
    "upload:": KEEP_MS,
    "told:": TOLD_MS,
    "tell:": KEEP_MS,
    "response:": RESPONSE_MS,
  };
  readonly #slack: Slack;
  /** Once the result goes, only the expiry stays so another press can't replace it. */
  readonly #cards = new Map<string, { response?: string; until: number }>();
  /** The notices that wait until Slack takes messages again, by question. */
  readonly #notices = new Map<string, symbol>();
  /** The lines about links that just ended, until each was said or given up. */
  #saying: Promise<void> = Promise.resolve();
  /** In memory too: of a card whose link is gone, and of "Ask" with no bot, nothing is kept. */
  readonly #unkept: ReturnType<typeof minuteLimit>;
  readonly #unkeptToday: ReturnType<typeof minuteLimit>;

  constructor(id: string, parts: Parts, host: RoomHost) {
    super(id, parts, host);
    this.#slack = createSlack(parts.fetch);
    this.#unkept = minuteLimit(UNKEPT_A_MINUTE, parts.now);
    this.#unkeptToday = minuteLimit(EVENTS_A_DAY, parts.now, DAY);
  }

  expire(): void {
    const now = this.parts.now();
    this.#unkept.expire(now);
    this.#unkeptToday.expire(now);
    for (const [key, card] of this.#cards) if (card.until <= now) this.#cards.delete(key);
  }

  async install(
    given: Parameters<InstallationPort["install"]>[0],
  ): Promise<ChatServicePlace | null> {
    const { token, botUserId, appId, senderId, workspaceId, engineId, request, until } = given;
    if (token === undefined || botUserId === undefined) return null;
    const sealed = await this.parts.seal.close(token, this.id);
    const { kept } = this.host;
    // The newest one replaces what is there: Slack gives one sign-in for each workspace.
    const { read, waits } = kept.get<SignIn>("sign-in") ?? {};
    kept.put("sign-in", {
      sealed,
      botUserId,
      ...(appId && { appId }),
      workspaceId,
      at: this.parts.now(),
      ...(waits !== undefined && { waits }),
      ...(read && { read }),
    } satisfies SignIn);
    const reads = given.reads && { reads: given.reads };
    this.keepHold(request, {
      engineId,
      senderId,
      workspaceId,
      until,
      at: this.parts.now(),
      ...reads,
    });
    return this.place(workspaceId, senderId, senderId, "private");
  }
  protected override ready(): boolean {
    return this.host.kept.get("sign-in") !== undefined;
  }

  /** The sign-in is someone's again. */
  override async link(
    given: Parameters<InstallationPort["link"]>[0],
  ): ReturnType<InstallationPort["link"]> {
    const linked = await super.link(given);
    if (linked !== true) return linked;
    // That was of the sign-in before this one.
    const old = `tell:${given.engineId}`;
    if (this.host.kept.get<Tell>(old)?.word === "unrevoked") this.host.kept.delete(old);
    const signIn = this.host.kept.get<SignIn>("sign-in");
    if (signIn && signIn.waits !== undefined) {
      const { waits: _, ...theirs } = signIn;
      this.host.kept.put("sign-in", theirs satisfies SignIn);
      this.#tellRevoked(signIn);
    }
    const theirs = linked && this.find(given.engineId, given.linkId);
    // One that stays as it was has said it, and its engine may put another bot there.
    if (theirs && theirs.audience === "private" && !given.keeps)
      this.host.background(this.#hello(theirs));
    return linked;
  }
  /** Tried once: the link stands also when Slack doesn't take it. */
  #hello(link: Link): Promise<void> {
    const spot: Spot = { channel: channelOf(link), user: link.senderId, audience: "private" };
    return this.#say(spot, LINES.hello(link.face.name), link);
  }
  #tellRevoked({ waits, workspaceId }: SignIn): void {
    if (waits !== undefined) this.#tell(waits, "revoked", workspaceId);
  }
  #tell(engineId: string, word: Tell["word"], workspaceId: string): void {
    this.#tryTell(`tell:${engineId}`, { at: this.parts.now(), word, workspaceId, tries: 0 });
  }
  /** Kept until that engine's room has it, and tried again in a while. */
  #tryTell(name: string, tell: Omit<Tell, "next">): void {
    const { kept } = this.host;
    const tries = tell.tries + 1;
    const next = this.parts.now() + tries * MINUTE;
    kept.put(name, { ...tell, tries, next } satisfies Tell);
    this.plan(next);
    const engine = this.parts.engine(name.slice("tell:".length));
    this.host.background(
      engine[tell.word]("slack", tell.workspaceId).then(
        () => {
          // Not a newer one.
          if (kept.get<Tell>(name)?.at === tell.at) kept.delete(name);
        },
        () => {},
      ),
    );
  }
  override async wake(): Promise<void> {
    this.expire();
    await this.#wasAway();
    await super.wake();
    for (const [name, tell] of this.host.kept.list<Tell>("tell:"))
      if (tell.next > this.parts.now()) this.plan(tell.next);
      else this.#tryTell(name, tell);
  }

  /** After a day a line that promises an answer says that none comes. */
  async #wasAway(): Promise<void> {
    const { kept } = this.host;
    for (const [name, line] of kept.list<Line>("waiting:")) {
      if (line.says !== "away" || line.at + KEEP_MS > this.parts.now()) continue;
      kept.delete(name);
      const link = kept
        .list<Link>("link:")
        .find(([, { linkId }]) => name.startsWith(`waiting:${linkId}:`))?.[1];
      if (!link) continue;
      const { channel, ts } = line;
      const text = plain(LINES.wasAway(link.face.name));
      await this.#call("chat.update", { channel, ts, text, ...QUIET });
    }
  }

  /**
   * What still says there that the bot works, waits or answers later goes, and its person reads
   * that no bot is linked, there and alone. Not once another one is, or while they are linking it.
   * Tried once and for a short time, and whatever comes of it changes nothing.
   */
  protected override unlinked(link: Link, signs: Sign[], replaced = false): void {
    const { audience, face, linkId, senderId } = link;
    for (const { reply } of signs)
      if (reply !== undefined) {
        const line = replaced ? LINES.pressEnded() : LINES.unlinked();
        this.host.background(
          this.#toAddress(link, reply, line, replaced ? {} : this.#opens(SLACK_LINK_PATH)),
        );
      }
    const { kept } = this.host;
    const signIn = kept.get<SignIn>("sign-in");
    if (!signIn) return;
    const channel = channelOf(link);
    const calls: [SlackMethod, Record<string, unknown>][] = [];
    for (const { reply, threadId } of signs)
      if (reply === undefined && stableId(threadId))
        calls.push(["agents.sessions.setStatus", statusOf(face, channel, threadId, "active")]);
    for (const [name, line] of kept.list<Line>(`waiting:${linkId}:`)) {
      kept.delete(name);
      calls.push(["chat.delete", { channel: line.channel, ts: line.ts }]);
    }
    if (!replaced && !this.holding(senderId)) {
      const [method, body] = lineAt({ channel, user: senderId, audience }, LINES.unlinked());
      calls.push([method, { ...body, ...this.#opens(SLACK_LINK_PATH) }]);
    }
    if (calls.length === 0) return;
    const say = async () => {
      const token = await this.parts.seal.open(signIn.sealed, this.id);
      if (!token) return;
      await Promise.all(
        calls.map(([method, body]) =>
          this.#slack(method, body, { token, timeoutMs: LAST_LINE_MS }),
        ),
      );
    };
    const said = say();
    this.#saying = Promise.allSettled([this.#saying, said]).then(() => {});
    this.host.background(said);
  }

  /** With no link and nobody linking, the sign-in is revoked at Slack and deleted here. */
  protected override async leave(engineId?: string, waits = false): Promise<string | null> {
    const { kept } = this.host;
    const signIn = kept.get<SignIn>("sign-in");
    if (!signIn || kept.list("link:").length > 0 || kept.list("hold:").length > 0) return null;
    const tries = (signIn.revoking ?? 0) + 1;
    const last = engineId ?? signIn.engineId;
    const asked: SignIn = {
      ...signIn,
      revoking: tries,
      ...(last !== undefined && { engineId: last }),
      ...(waits && engineId !== undefined && { waits: engineId }),
    };
    kept.put("sign-in", asked);
    // Someone may begin linking meanwhile: then it is theirs.
    const theirs = () => kept.get<SignIn>("sign-in")?.sealed !== signIn.sealed;
    // Nothing can be said or taken away once it is revoked.
    await Promise.all([this.#saying, this.quiet()]);
    if (theirs()) return null;
    const answer = await this.#call("auth.revoke", {});
    if (theirs()) return null;
    if (answer.ok || (answer.ok === false && answer.why === "sign-in-ended")) {
      kept.delete("sign-in");
      // Only the one that asked before: this one has its answer.
      this.#tellRevoked(signIn);
      return null;
    }
    if (tries < MAX_REVOKES) {
      this.plan(this.parts.now() + tries * MINUTE);
      return signIn.workspaceId;
    }
    kept.delete("sign-in");
    this.parts.log("A Slack sign-in wasn't revoked.");
    for (const engine of new Set([last, asked.waits]))
      if (engine !== undefined) this.#tell(engine, "unrevoked", signIn.workspaceId);
    return null;
  }

  /** The sign-in is over at Slack: every link here ends, at its engine too. */
  #over(why: ChatEnded): void {
    const signIn = this.host.kept.get<SignIn>("sign-in");
    this.host.kept.delete("sign-in");
    if (signIn) this.#tellRevoked(signIn);
    this.endAll(why);
  }

  /** Slack says that the app, or its sign-in, went at that time. It counts in seconds. */
  #wentAt(why: ChatEnded, at: number, signIn: SignIn): void {
    const by = at + 999;
    if (signIn.at <= by) return this.#over(why);
    // The app was added again since. What was linked before that is over all the same.
    this.endAll(why, by);
    this.host.background(this.leave());
  }

  /** One call with this workspace's sign-in. One that ended there ends here. */
  async #call(
    method: SlackMethod,
    body: Record<string, unknown>,
    timeoutMs?: number,
    still?: () => boolean,
  ): Promise<CallAnswer> {
    const signIn = this.host.kept.get<SignIn>("sign-in");
    const token = signIn && (await this.parts.seal.open(signIn.sealed, this.id));
    // One that can't be opened any more may well live on at Slack.
    if (!token) return { ok: false, why: method === "auth.revoke" ? "refused" : "sign-in-ended" };
    if (still && !still()) return { ok: false, why: "not-linked" };
    const answer = await this.#slack(method, body, {
      token,
      ...(timeoutMs !== undefined && { timeoutMs }),
    });
    if (
      answer.ok === false &&
      answer.why === "sign-in-ended" &&
      method !== "auth.revoke" &&
      this.host.kept.get<SignIn>("sign-in")?.sealed === signIn.sealed
    )
      this.#over("sign-in-ended");
    return answer;
  }

  override async slackEvent(envelope: unknown, full: boolean): Promise<void> {
    const { event_id, event_time, event: raw } = record(envelope) ?? {};
    const event = record(raw);
    const eventId = stableId(event_id);
    const signIn = this.host.kept.get<SignIn>("sign-in");
    if (!event || !eventId || !signIn) return;
    const at = typeof event_time === "number" ? event_time * 1000 : 0;
    if (event.type === "app_uninstalled") return this.#wentAt("app-removed", at, signIn);
    if (event.type === "tokens_revoked") {
      const bots = record(event.tokens)?.bot;
      if (Array.isArray(bots) && bots.includes(signIn.botUserId))
        this.#wentAt("sign-in-ended", at, signIn);
      return;
    }
    const channel = stableId(event.channel);
    if (channel && event.type === "message") this.#deleted(channel, event);
    const user = stableId(event.user);
    if (!channel || !user || user === signIn.botUserId) return;
    const outside = sharedOutside(envelope, event);
    if (event.type === "agent_session_stopped") {
      const thread = stableId(event.thread_ts);
      const link = this.at(channel.startsWith("D") ? user : channel, user);
      // It gets through also when the day is used up.
      if (!thread || !link || this.taken(user, eventId, full) === "before") return;
      return this.host.background(
        this.#deliver(link, { channel, user, thread, audience: link.audience }, outside, {
          eventId,
          sentAt: at,
          threadId: thread,
          kind: "stop",
        }),
      );
    }
    const direct = event.type === "message" && event.channel_type === "im";
    if (!direct && event.type !== "app_mention") return;
    // A bot's message, ours too, an edit, a join and every other notice.
    if (
      (event.subtype !== undefined && !SUBTYPES.has(event.subtype)) ||
      event.bot_id !== undefined ||
      event.app_id !== undefined ||
      event.edited !== undefined ||
      typeof event.text !== "string"
    )
      return;
    const ts = stableId(event.ts);
    if (!ts) return;
    const thread = stableId(event.thread_ts) ?? ts;
    const spot: Spot = {
      channel,
      user,
      audience: direct ? "private" : "shared",
      ...((direct || thread !== ts) && { thread }),
    };
    const linked = this.at(direct ? user : channel, user);
    const hold = direct && linked ? undefined : this.holding(user);
    // While they choose a channel their next mention does, also where a bot of theirs is already.
    const link = !direct && hold && !hold[1].shared ? undefined : linked;
    // Someone with a bot in their own conversation is always told what is missing in this channel.
    const own = !direct && !link && !hold ? this.at(user, user) : undefined;
    // Little is written for someone who has no link and is making none.
    if (!link && !hold && !own) return this.host.background(this.#stranger(spot, ts));
    // Slack may send one message both as a mention and as a direct message.
    const came = this.taken(user, `${channel}-${ts}`, full);
    if (came === "before") return;
    if (came !== "new") return this.host.background(this.#usedUp(came, spot, link));
    if (own) return this.host.background(this.#sayNotLinked(spot, LINES.channelNotLinked()));
    if (thread !== ts) this.#answered(spot.audience, channel, thread);
    if (!link) return this.host.background(this.#stranger(spot, ts));
    // Only a message to the app itself says which conversation is theirs. A press says nothing of
    // someone from outside, so the link remembers that too.
    if ((direct && link.channelId !== channel) || (outside && !link.outside))
      this.keepLink({
        ...link,
        ...(direct && { channelId: channel }),
        ...(outside && { outside }),
      });
    this.host.background(
      this.#deliver(
        link,
        spot,
        outside,
        {
          eventId,
          sentAt: Number(ts) * 1000 || at,
          threadId: thread,
          ...(direct && { direct }),
          ...(direct && thread === ts && { follows: true as const }),
          kind: "message",
          text: event.text,
          files: slackFiles(event, user, signIn.botUserId),
        },
        signIn.botUserId,
      ),
    );
  }

  /**
   * Its person deleted a message of their own conversation. One with replies stays there as a
   * "tombstone". Slack tells the app nothing of what is deleted in a channel.
   */
  #deleted(channel: string, event: Record<string, unknown>): void {
    const tombstone =
      event.subtype === "message_changed" && record(event.message)?.subtype === "tombstone";
    if (event.subtype !== "message_deleted" && !tombstone) return;
    const before = record(event.previous_message);
    const ts = stableId(event.deleted_ts) ?? stableId(record(event.message)?.ts);
    const link = this.host.kept
      .list<Link>("link:")
      .map(([, one]) => one)
      .find(
        (one) =>
          one.audience === "private" &&
          (one.channelId === channel ||
            // The first message there brings the channel. Until then its person alone tells.
            (one.channelId === undefined &&
              event.channel_type === "im" &&
              before?.user === one.senderId)),
      );
    // The app's own lines go there too.
    if (!link || !ts || (before && before.user !== link.senderId)) return;
    const question = { sentAt: Number(ts) * 1000 };
    this.host.background(this.parts.engine(link.engineId).takeBack(link.linkId, question));
  }

  /** With a button to the page that opens Clawtrate: Slack's own open only web addresses. */
  async #sayNotLinked(spot: Spot, line: string): Promise<void> {
    await this.#line(spot, line, undefined, this.#opens(SLACK_LINK_PATH));
  }
  #opens(path: string) {
    const url = `${this.parts.settings.origin}${path}`;
    const text = { type: "plain_text", text: LINES.openClawtrate() };
    const button = { type: "button", action_id: OPENS, url, text };
    return { attachments: [{ blocks: [{ type: "actions", elements: [button] }] }] };
  }

  /** They go back to Clawtrate from the channel they are linking, so its question can name it. */
  #namedThere(user: string, channel: string, name: string): void {
    const [request, hold] = this.holding(user) ?? [];
    const { shared } = hold ?? {};
    if (!name || !request || !hold || shared?.placeId !== channel || !this.#unkept(user)) return;
    const place = this.place(shared.workspaceId, channel, user, "shared");
    const engine = this.parts.engine(hold.engineId);
    this.host.background(engine.placeSeen(request, place, shared.at, false, name).catch(() => {}));
  }

  /** Someone with no link here: the first mention of a link being made, or one fixed line an hour. */
  async #stranger(spot: Spot, ts: string): Promise<void> {
    const { kept } = this.host;
    const now = this.parts.now();
    const hold = this.holding(spot.user);
    if (hold && spot.audience === "shared") {
      const { workspaceId } = hold[1];
      const chosen = await this.choose(hold, spot.channel, workspaceId, Number(ts) * 1000 || now);
      const replaces = this.at(spot.channel, spot.user) !== undefined;
      if (!chosen) return this.#say(spot, LINES.chosenElsewhere());
      // The way back, and a press on it brings the channel's name.
      return this.#sayNotLinked(spot, replaces ? LINES.chosenLinked() : LINES.chosen());
    }
    if (hold) return this.#say(spot, LINES.linking());
    const told = `told:${digest(`${this.id} ${spot.user}`)}`;
    const before = kept.get<{ at: number }>(told);
    if (before && before.at + TOLD_MS > now) return;
    kept.put(told, { at: now });
    this.plan(now + TOLD_MS);
    await this.#sayNotLinked(spot, LINES.notLinked());
  }

  /** Once an hour, and always to a press or an "Ask": whoever made one is looking for an answer. */
  async #usedUp(whose: "over" | "full", spot: Spot, link?: Link): Promise<void> {
    const first = this.tellUsedUp(spot.user, whose);
    const line = whose === "full" ? LINES.full("Slack") : LINES.today();
    if (first || spot.response !== undefined) await this.#say(spot, line, link);
  }

  /**
   * What they want of the message, in a window over it. Slack holds the message meanwhile, as this
   * service keeps none. One too long for that, or a window that doesn't open, is asked as it is.
   */
  async #asksWhat(link: Link, spot: Spot, trigger: string, asked: Asked): Promise<void> {
    const view = askView(asked);
    if (view.private_metadata.length <= METADATA_MAX) {
      const answer = await this.#call("views.open", { trigger_id: trigger, view }, TRIGGER_MS);
      // With no word of it the window may stand there, and then the question comes from it.
      if (answer.ok === null) return this.#say(spot, LINES.askUnsure(), link);
      if (answer.ok) return;
    }
    await this.#asks(link, spot, asked, "");
  }
  #asks(link: Link, spot: Spot, asked: Asked, question: string): Promise<void> {
    const { at, channel, eventId, files, outside, own, response, text, thread } = asked;
    return this.#deliver(link, spot, outside, {
      eventId,
      // They may have written for a while.
      sentAt: this.parts.now(),
      threadId: thread,
      reply: { token: response, until: at + RESPONSE_MS },
      // The conversation their own messages to the app come from.
      ...(link.audience === "private" && link.channelId === channel && { direct: true as const }),
      ...{ kind: "ask", text, files, own, question },
    });
  }
  /**
   * They wrote what they want and pressed Ask. Slack hands back what the window was given. Gives what
   * is wrong, which Slack shows in the window, over the words that else would be lost.
   */
  #askedFor(user: string, view: Record<string, unknown> | null): object | void {
    const asked = askedIn(view);
    if (!asked) return;
    const { channel, response } = asked;
    const spot: Spot = { channel, user, audience: "private", response };
    const link = this.at(channel, user) ?? this.at(user, user);
    const isSame = link?.linkId === asked.linkId && link.face.name === asked.bot;
    // A minute before Slack takes no answer there any more, so that a first word still goes.
    const isLate = this.parts.now() >= asked.at + RESPONSE_MS - MINUTE;
    if (!isSame || isLate) {
      const wrong = isSame ? LINES.askLate() : LINES.askChanged();
      return { response_action: "errors", errors: { [ASK_CALLBACK]: wrong } };
    }
    if (!this.first(`${asked.eventId}-said`)) return;
    if (!this.#isGiven(link, response)) this.#given(link, response);
    this.host.background(this.#asks(link, spot, asked, wroteIn(view)));
  }

  override async slackAction(payload: unknown, full: boolean): Promise<object | void> {
    const action = record(payload);
    const user = stableId(record(action?.user)?.id);
    if (action?.type === "view_submission" && user)
      return this.#askedFor(user, record(action.view));
    const channel = stableId(record(action?.channel)?.id);
    const signIn = this.host.kept.get<SignIn>("sign-in");
    const response = responseUrl(action?.response_url);
    if (!action || !user || !channel || !response) return;
    const now = this.parts.now();
    if (action.type === "message_action" && action.callback_id === ASK_CALLBACK) {
      const message = record(action.message);
      const ts = stableId(message?.ts);
      const trigger = action.trigger_id;
      if (!message || !ts || typeof trigger !== "string") return;
      const eventId = `ask-${digest(trigger)}`;
      const spot: Spot = { channel, user, audience: "private", response };
      // The link of that place, or else the person's private one: the answer is theirs alone.
      const link = signIn && (this.at(channel, user) ?? this.at(user, user));
      if (!link) {
        return this.#sayUnkept(spot, () => {
          if (!signIn) return this.#sayNotLinked(spot, LINES.askNotLinked());
          if (this.holding(user)) return this.#say(spot, LINES.linking());
          const elsewhere = this.host.kept
            .list<Link>("link:")
            .some(
              ([, other]) =>
                other.senderId === user &&
                other.workspaceId === signIn.workspaceId &&
                other.audience === "shared",
            );
          return this.#sayNotLinked(spot, elsewhere ? LINES.askElsewhere() : LINES.askNotLinked());
        });
      }
      const came = this.taken(user, eventId, full);
      if (came === "before") return;
      if (came !== "new") return this.host.background(this.#usedUp(came, spot, link));
      this.#given(link, response);
      const asked: Asked = {
        ...{ channel, eventId, response, linkId: link.linkId, bot: link.face.name },
        at: now,
        thread: stableId(message.thread_ts) ?? ts,
        outside: sharedOutside(action, action.channel),
        text: typeof message.text === "string" ? message.text : "",
        files: slackFiles(message, user, signIn?.botUserId),
        own: message.user === user && message.bot_id === undefined,
      };
      return this.host.background(this.#asksWhat(link, spot, trigger, asked));
    }
    if (action.type !== "block_actions" || !Array.isArray(action.actions)) return;
    const pressed = record(action.actions[0]);
    const placeName = channelNamed(action.channel);
    if (pressed?.action_id === OPENS) return this.#namedThere(user, channel, placeName);
    const [linkId, card, of] = typeof pressed?.value === "string" ? pressed.value.split(" ") : [];
    const press = pressOf(pressed?.action_id);
    if (!press || !cardId(linkId) || !cardId(card)) return;
    const link = this.host.kept
      .list<Link>("link:")
      .map(([, one]) => one)
      .find((one) => one.linkId === linkId);
    if (!link) {
      // Only its person was ever shown it. The press brings the address, so no sign-in is needed.
      const spot: Spot = { channel, user, audience: "private", response };
      return this.#sayUnkept(spot, () => this.#say(spot, endedLine(press)));
    }
    // Shown to the linked person alone; anyone else's press counts for nothing.
    if (link.senderId !== user) return;
    if (link.audience === "shared" && link.placeId !== channel) return;
    const pressId = `press-${digest(`${card} ${String(pressed?.action_ts)} ${press}`)}`;
    const container = record(action.container);
    const thread = stableId(container?.thread_ts);
    const spot: Spot = {
      channel,
      user,
      audience: link.audience,
      response,
      ...(thread && { thread }),
    };
    // Post and Don't post are about an answer that is there already.
    const came = this.taken(user, pressId, full && press === "new-chat");
    if (came === "before") return;
    if (came !== "new") return this.host.background(this.#usedUp(came, spot, link));
    this.#given(link, response);
    const key = `${linkId} ${card}`;
    if ((this.#cards.get(key)?.until ?? 0) <= now)
      this.#cards.set(key, { response, until: now + RESPONSE_MS });
    this.host.background(
      this.#deliver(link, spot, sharedOutside(action, action.channel), {
        eventId: pressId,
        sentAt: now,
        threadId: thread ?? stableId(of) ?? "",
        ...(placeName && link.audience === "shared" && { placeName }),
        kind: "press",
        card,
        press,
      }),
    );
  }

  /** Hands one thing to its engine, and shows the person a sign of what came of it. */
  async #deliver(
    link: Link,
    spot: Spot,
    outside: boolean,
    what: Omit<
      Extract<ChatDelivery, { kind: "message" }>,
      keyof ChatServicePlace | "t" | "linkId" | "kind" | "text" | "files"
    > &
      (
        | { kind: "message"; text: string; files: ChatServiceFile[] }
        | { kind: "ask"; text: string; files: ChatServiceFile[]; own: boolean; question: string }
        | { kind: "press"; card: string; press: ChatPress }
        | { kind: "stop" }
      ),
    botUserId?: string,
  ): Promise<void> {
    const bot = link.face.name;
    const works = what.kind === "message" || what.kind === "ask";
    // A stop always gets through, also after many messages.
    if (what.kind !== "stop" && !this.events(link.linkId))
      return this.#say(spot, LINES.busy(bot), link);
    const question = "question" in what ? what.question : "";
    if ("text" in what && utf8Length(what.text + question) > CHAT_TEXT_MAX_BYTES)
      return this.#say(spot, LINES.tooLong(bot), link);
    if (what.kind === "message" && botUserId !== undefined) {
      what.text = questionOf(what.text, botUserId);
      if (
        !what.text.trim() &&
        !what.files.some((file) => chatFileIsTheirs(what, file) && !file.unreadable)
      )
        return this.#say(spot, LINES.askQuestion(), link);
    }
    const audience =
      outside || link.outside ? "shared" : spot.response && works ? "private" : link.audience;
    const place = this.place(link.workspaceId, link.placeId, link.senderId, audience);
    const delivery = { ...place, t: "event", linkId: link.linkId, ...what } as ChatDelivery;
    const thread = what.threadId;
    const answer = this.hand(link.engineId, delivery);
    const soon = Promise.race([answer, wait(QUICK_MS).then(() => null)]);
    // A typed reset takes the place of the held questions in this thread.
    const lane = `${link.linkId} ${thread}`;
    const reset =
      what.kind === "message" &&
      what.files.every((file) => file.unreadable) &&
      wantsNewChat(what.text);
    // Whatever the engine sends for it waits for the sign, however quick it is: shown after a "done"
    // the sign would never end. The sign itself waits for nothing, a reset's for the lines it takes away.
    const show = async () => {
      // A deleted reset ends no question, so the line of one that waits there stays. Which it is may
      // come only after the sign. Of one that waits itself that sign is all there is until its person
      // reads so (`showHeld`), which takes it away.
      const replaces = async (result: Delivered) => {
        if (reset && result !== "taken-back")
          await this.#clearLine(
            link,
            thread,
            undefined,
            "question",
            result === "held" && what.eventId,
          );
      };
      const quick = await soon;
      if (quick !== null) await replaces(quick);
      const sign =
        quick === null || quick === "running" || quick === "held"
          ? await this.#showWorking(link, spot, thread, what.eventId)
          : null;
      if (quick === null && reset) await replaces(await answer);
      return sign;
    };
    const sign = works ? (reset ? this.turn(lane, show) : this.join(lane, show())) : null;
    const quick = await soon;
    const result = quick ?? (await answer);
    // Of one that waits for its computer the engine's room tells more (`held`).
    if (result === "running" || result === "held") return void (await sign);
    if (what.kind === "press") {
      const key = `${link.linkId} ${what.card}`;
      // A second press must not overwrite the result of the first.
      if (this.#cards.get(key)?.response === spot.response) this.#cards.delete(key);
      else if (result === "duplicate") return;
    }
    const shown = await sign;
    if (shown === "status") await this.#status(link, spot.channel, thread, "active");
    // A repeat had its sign the first time.
    if (isOver(result) && works) {
      // A deleted one leaves the line of the others that wait there.
      const only = result === "taken-back" ? "working" : "question";
      return this.#clearLine(link, thread, what.eventId, only);
    }
    if (shown === "working") await this.#clearLine(link, thread, what.eventId, "working");
    if (result === "not-linked") {
      this.drop(link);
      await this.#say(spot, LINES.gone(bot), link);
      return void (await this.leave());
    }
    if (result === "spent") return this.#usedUp("over", spot, link);
    if (what.kind === "stop") {
      const line =
        result === "refused" ? LINES.stopped() : result === "full" ? LINES.stopLost() : undefined;
      if (line !== undefined) return this.turn(lane, () => this.#say(spot, line, link));
      if (result !== "away" && result !== "silent") return;
      // Nobody is there to end the working line, nor one still on its way to Slack.
      await this.turn(lane, async () => {
        await this.#status(link, spot.channel, thread, "active");
        await this.#clearLine(link, thread);
      });
    }
    if (result === "ended" || result === "taken-back") return;
    const line = SAID[result];
    if (result === "waiting") return this.#showWaiting(link, spot, thread, what.eventId);
    // Settled in Clawtrate, and only a press lets the card itself say so (see "card-gone").
    if (
      (result === "duplicate" || result === "let-go") &&
      what.kind === "press" &&
      what.press !== "new-chat" &&
      spot.response
    )
      return void (await this.#respond(spot.response, {
        text: line(bot),
        replace_original: true,
        attachments: [],
      }));
    await this.#say(spot, line(bot), link);
  }

  /** Slack's own working line with Stop, or the service's line where Slack doesn't take it. */
  async #showWorking(
    link: Link,
    spot: Spot,
    thread: string,
    eventId: string,
  ): Promise<"status" | "working" | "line"> {
    const line = LINES.working(link.face.name);
    if (spot.response === undefined) {
      const answer = await this.#status(link, spot.channel, thread, "processing", STATUS_MS);
      if (answer.ok) return "status";
      if (spot.audience === "private") {
        await this.#showLine(link, spot, thread, line, {}, "working", eventId);
        return "working";
      }
    }
    await this.#say(spot, line, link);
    return "line";
  }
  #status(
    link: Link,
    channel: string,
    thread: string,
    status: "processing" | "active",
    timeoutMs?: number,
  ): Promise<CallAnswer> {
    return this.#call(
      "agents.sessions.setStatus",
      statusOf(link.face, channel, thread, status),
      timeoutMs,
    );
  }
  /**
   * Slack's own line can only say that a bot works. Any other sign is one of ours and goes once it
   * is settled. Each question has a working line of its own, and a thread one line of any other kind.
   */
  async #showLine(
    link: Link,
    spot: Spot,
    thread: string,
    line: string,
    more: Record<string, unknown> = {},
    says?: Line["says"],
    eventId?: string,
  ): Promise<void> {
    if (says !== "working") await this.#clearLine(link, thread, eventId);
    const answer = await this.#line(spot, line, link, more);
    const ts = answer.ok && spot.audience === "private" ? stableId(answer.value.ts) : null;
    const channel = answer.ok ? stableId(answer.value.channel) : null;
    if (!ts || !channel) return;
    const at = this.parts.now();
    const kept: Line = { at, channel, ts, ...(says && { says }) };
    if (this.over(link)) return void (await this.#call("chat.delete", { channel, ts }));
    const suffix = says === "working" ? `:${eventId}` : "";
    this.host.kept.put(`waiting:${link.linkId}:${thread}${suffix}`, kept);
    this.plan(at + KEEP_MS);
  }
  /** What waits is answered in Clawtrate alone, so the line comes with the way there. */
  #showWaiting(
    link: Link,
    spot: Spot,
    thread: string,
    eventId?: string,
    why?: unknown,
  ): Promise<void> {
    const line = waitingLine(link.face.name, why);
    return this.#showLine(link, spot, thread, line, this.#opens(WAITING_PATH), undefined, eventId);
  }
  async #clearLine(
    link: Link,
    thread: string,
    eventId?: string,
    only?: "question" | "working" | "waiting",
    /** The question whose own working line stays. */
    but: string | false = false,
  ): Promise<void> {
    const prefix = `waiting:${link.linkId}:${thread}`;
    const calls = [];
    for (const [name, line] of this.host.kept.list<Line>(prefix)) {
      if (line.says === "working") {
        if (
          only === "waiting" ||
          !name.startsWith(`${prefix}:`) ||
          name === `${prefix}:${but}` ||
          (eventId !== undefined && name !== `${prefix}:${eventId}`)
        )
          continue;
      } else if (
        name !== prefix ||
        only === "working" ||
        (only === "question" && line.says !== "held")
      )
        continue;
      this.host.kept.delete(name);
      calls.push(this.#call("chat.delete", { channel: line.channel, ts: line.ts }));
    }
    await Promise.all(calls);
  }
  protected async showAway(link: Link, { reply, threadId }: Sign): Promise<void> {
    const bot = link.face.name;
    if (reply !== undefined) return this.#toAddress(link, reply, LINES.away(bot));
    const thread = stableId(threadId);
    if (!thread) return;
    const spot = this.#spot(link, thread);
    await this.#status(link, spot.channel, thread, "active");
    await this.#showLine(link, spot, thread, LINES.away(bot), {}, "away");
  }
  protected async showHeld(
    link: Link,
    { eventId, reply, threadId }: Sign,
    now: Delivered,
  ): Promise<void> {
    const bot = link.face.name;
    const response = reply === undefined ? undefined : responseUrl(reply);
    if (response !== undefined) {
      // Slack takes few answers there and none of them back, so nothing is said twice.
      if (response === null || !this.#isGiven(link, response)) return;
      if (now === "running" || now === "silent" || isOver(now)) return;
      const spot: Spot = { ...this.#spot(link, threadId), audience: "private", response };
      return this.#say(spot, now === "held" ? LINES.held(bot) : SAID[now](bot), link);
    }
    const thread = stableId(threadId);
    if (!thread) return;
    const spot = this.#spot(link, thread);
    if (now === "running") {
      if (
        eventId === undefined ||
        this.host.kept.get(`waiting:${link.linkId}:${thread}:${eventId}`)
      )
        return;
      await this.#clearLine(link, thread, eventId, "question");
      return void (await this.#showWorking(link, spot, thread, eventId));
    }
    await this.#status(link, spot.channel, thread, "active");
    if (now === "held")
      return this.#showLine(link, spot, thread, LINES.held(bot), {}, "held", eventId);
    await this.#clearLine(link, thread, eventId, "question");
    if (isOver(now)) return;
    if (now === "waiting") return this.#showWaiting(link, spot, thread, eventId);
    if (now === "spent") return this.#usedUp("over", spot, link);
    await this.#say(spot, SAID[now](bot), link);
  }
  /** One line where Slack takes an answer to one "Ask". */
  async #toAddress(
    link: Link,
    reply: string,
    line: string,
    more: Record<string, unknown> = {},
  ): Promise<void> {
    const response = responseUrl(reply);
    if (response && this.#isGiven(link, response))
      await this.#respond(response, { text: plain(line), replace_original: false, ...more });
  }
  /** Where a line about a thread goes: in it, or in a channel only once people look into it. */
  #spot(link: Link, thread: string): Spot {
    const { audience, senderId: user } = link;
    const channel = channelOf(link);
    const seen = audience === "private" || this.#hasAnswer(channel, thread);
    return { channel, user, audience, ...(seen && { thread }) };
  }

  /** Remembers, by its hash, an address Slack gave: an answer goes to no other one. */
  #given(link: Link, response: string): void {
    const now = this.parts.now();
    this.host.kept.put(`response:${digest(response)}`, { at: now, linkId: link.linkId });
    this.plan(now + RESPONSE_MS);
  }
  #isGiven(link: Link, response: string): boolean {
    const given = this.host.kept.get<{ at: number; linkId: string }>(
      `response:${digest(response)}`,
    );
    return given?.linkId === link.linkId && given.at + RESPONSE_MS > this.parts.now();
  }

  /** The same where nothing is kept, so that many of them don't become many calls. */
  #sayUnkept(spot: Spot, say: () => Promise<void>): void {
    if (this.#unkept(spot.user) && this.#unkeptToday(spot.user)) this.host.background(say());
  }
  /** One fixed line for this person, tried once. In a channel nobody else sees it. */
  async #say(spot: Spot, line: string, link?: Link): Promise<void> {
    await this.#line(spot, line, link);
  }
  #line(
    spot: Spot,
    line: string,
    link?: Link,
    more: Record<string, unknown> = {},
  ): Promise<CallAnswer> {
    if (spot.response !== undefined)
      return this.#respond(spot.response, { text: plain(line), replace_original: false, ...more });
    const [method, body] = lineAt(spot, line, link);
    return this.#call(method, { ...body, ...more });
  }

  /** What stays there once a run ended with no answer, as Slack writes it; null for any other end. */
  #ended({ face }: Link, what: Extract<ChatSend["what"], { as: "status" }>): string | null {
    const bot = plain(face.name);
    if (what.status === "restarted") return LINES.restarted(bot);
    return what.status === "failed" ? failedLine(bot, what, this.parts.now(), this.#time) : null;
  }
  /**
   * Only the notice waits in memory. Each timed refusal shares the first one's deadline. A later
   * word on the same question takes its place.
   */
  #retryKept(
    link: Link,
    thread: string,
    question: string,
    answer: CallAnswer,
    until = this.parts.now() + 5 * MINUTE,
  ): void {
    this.#notices.delete(question);
    if (answer.ok !== false || answer.why !== "slow-down") return;
    const delay = answer.retryAfterMs;
    if (delay === undefined || this.parts.now() + delay >= until) return;
    const { engineId, linkId, face } = link;
    const mine = Symbol(question);
    this.#notices.set(question, mine);
    const still = () => {
      const now = this.at(link.placeId, link.senderId);
      return (
        this.#notices.get(question) === mine &&
        this.parts.now() < until &&
        now?.engineId === engineId &&
        now.linkId === linkId &&
        now.at === link.at &&
        channelOf(now) === channelOf(link) &&
        now.face.name === face.name &&
        now.face.picture === face.picture
      );
    };
    const retry = async () => {
      if (!still() || (await this.parts.engine(engineId).fileOf(linkId, null)) !== this.id) return;
      const spot = this.#spot(link, thread);
      const [method, body] = textAt(spot, FAILED.kept(plain(face.name)), link);
      const next = await this.#call(method, body, undefined, still);
      if (this.#notices.get(question) === mine)
        this.#retryKept(link, thread, question, next, until);
    };
    // After what is being posted there: with the rest of the answer in the chat it isn't said.
    const lane = `${linkId} ${thread}`;
    this.host.after(delay, () => this.host.background(this.turn(lane, retry)));
  }
  /** A time in the reader's own zone, or how long until then where Slack can't show that. */
  readonly #time = (until: number): string => {
    const minutes = Math.ceil((until - this.parts.now()) / MINUTE);
    const hours = Math.round(minutes / 60);
    const days = Math.round(hours / 24);
    const [n, unit] =
      minutes < 60 ? [minutes, "minute"] : hours < 48 ? [hours, "hour"] : [days, "day"];
    const span = `in about ${n} ${unit}${n === 1 ? "" : "s"}`;
    return `<!date^${Math.ceil(until / 1000)}^{date_short_pretty} at {time}|${span}>`;
  };

  /** An answer at the address Slack gave for one press or one "Ask": seen by that person alone. */
  async #respond(address: string, body: Record<string, unknown>): Promise<CallAnswer> {
    try {
      const response = await within(SLACK_TIMEOUT_MS, (signal) =>
        this.parts.fetch(address, {
          method: "POST",
          headers: { "content-type": "application/json; charset=utf-8" },
          body: JSON.stringify({ response_type: "ephemeral", ...QUIET, ...body }),
          redirect: "manual",
          signal,
        }),
      );
      await response.body?.cancel();
      if (response.status === 200) return { ok: true, value: {} };
      if (response.status === 429) return { ok: false, why: "slow-down" };
      return response.status >= 400 && response.status < 500
        ? { ok: false, why: "too-late" }
        : { ok: null };
    } catch {
      return { ok: null };
    }
  }

  protected async post(link: Link, send: ChatSend): Promise<ChatSendOutcome> {
    const { what, threadId } = send;
    const thread = stableId(threadId);
    const response = send.reply === undefined ? undefined : responseUrl(send.reply);
    if (response === null) return { outcome: "failed", why: "refused" };
    if (response !== undefined && !this.#isGiven(link, response))
      return { outcome: "failed", why: "too-late" };
    const channel = channelOf(link);
    const look = { ...QUIET, ...dressed(link.face) };
    const inThread = thread !== null && { thread_ts: thread };
    switch (what.as) {
      case "status": {
        const { status } = what;
        if (response !== undefined) {
          if (status === "working" || status === "done") return { outcome: "posted" };
          const ended = this.#ended(link, what);
          const why = what.status === "waiting" ? what.why : undefined;
          const body =
            ended === null
              ? { text: plain(waitingLine(link.face.name, why)), ...this.#opens(WAITING_PATH) }
              : { text: ended };
          return outcome(await this.#respond(response, { ...body, replace_original: false }));
        }
        if (!thread) return { outcome: "failed", why: "refused" };
        const spot = this.#spot(link, thread);
        // What still works keeps the line it has where Slack takes no status.
        const only = status === "working" ? "waiting" : undefined;
        if (status !== "waiting") await this.#clearLine(link, thread, send.eventId, only);
        const answer = await this.#status(
          link,
          channel,
          thread,
          status === "working" ? "processing" : "active",
        );
        if (what.status === "waiting")
          await this.#showWaiting(link, spot, thread, send.eventId, what.why);
        const text = this.#ended(link, what);
        if (text === null) return outcome(answer);
        const posted = await this.#call(...textAt(spot, text, link));
        if (what.status === "failed" && what.why === "kept")
          this.#retryKept(link, thread, questionIn(send), posted);
        return outcome(posted);
      }
      case "post": {
        if (typeof what.text !== "string" || what.text.trim() === "")
          return { outcome: "failed", why: "refused" };
        if (tooLong(what.text)) return { outcome: "failed", why: "too-long" };
        const text = toSlackText(what.text);
        if (response !== undefined)
          return outcome(await this.#respond(response, { text, replace_original: false }));
        const answer = await this.once(link, () =>
          this.#call("chat.postMessage", { channel, text, ...inThread, ...look }),
        );
        if (answer.ok !== false) this.#answered(link.audience, channel, thread);
        if (answer.ok) this.#posted(link, send, thread);
        return outcome(answer);
      }
      case "files": {
        const names = await this.#uploaded(link, what.files);
        if ("outcome" in names) return names;
        if (this.over(link)) return { outcome: "failed", why: "not-linked" };
        // The only post with previews: they show the files, and its text is links to them alone.
        const text = names.links.join("\n");
        const answer = await this.once(link, () =>
          this.#call("chat.postMessage", {
            channel,
            text,
            ...inThread,
            ...look,
            unfurl_links: true,
            unfurl_media: true,
          }),
        );
        if (answer.ok !== false) this.#answered(link.audience, channel, thread);
        if (answer.ok) this.#posted(link, send, thread);
        return outcome(answer);
      }
      case "card": {
        if (!cardId(what.card) || typeof what.text !== "string")
          return { outcome: "failed", why: "refused" };
        if (tooLongForCard(what.text)) return { outcome: "failed", why: "too-long" };
        const seen =
          link.audience === "private" || (thread !== null && this.#hasAnswer(channel, thread));
        const note = typeof what.note === "string" ? what.note.slice(0, 500) : "";
        return outcome(
          await this.once(link, () =>
            this.#call("chat.postEphemeral", {
              channel,
              user: link.senderId,
              text: toSlackText(what.text),
              attachments: [
                // A card that stands beside its thread, and not in it, still says which that is.
                {
                  blocks: [
                    onlyYou(note),
                    buttons(link.linkId, what.card, ["post", "dont"], thread),
                  ],
                },
              ],
              ...(seen && inThread),
              ...look,
            }),
          ),
        );
      }
      case "offer": {
        if (!cardId(what.card) || typeof what.text !== "string" || what.text.length > LINE_MAX)
          return { outcome: "failed", why: "refused" };
        const body = {
          text: plain(what.text),
          attachments: [{ blocks: [buttons(link.linkId, what.card, ["new-chat"])] }],
        };
        if (response !== undefined)
          return outcome(await this.#respond(response, { ...body, replace_original: false }));
        if (link.audience === "shared") {
          const seen = thread !== null && this.#hasAnswer(channel, thread);
          const to = { channel, user: link.senderId, ...(seen && inThread) };
          return outcome(
            await this.once(link, () =>
              this.#call("chat.postEphemeral", { ...body, ...to, ...look }),
            ),
          );
        }
        const answer = await this.once(link, () =>
          this.#call("chat.postMessage", { channel, ...body, ...inThread, ...look }),
        );
        const ts = answer.ok ? stableId(answer.value.ts) : null;
        const at = answer.ok ? stableId(answer.value.channel) : null;
        if (ts && at) {
          this.host.kept.put(`offer:${link.linkId}:${what.card}`, {
            at: this.parts.now(),
            channel: at,
            ts,
          });
          this.plan(this.parts.now() + KEEP_MS);
        }
        return outcome(answer);
      }
      case "card-gone": {
        const name = `offer:${link.linkId}:${String(what.card)}`;
        const offer = this.host.kept.get<{ channel: string; ts: string }>(name);
        const text = typeof what.text === "string" ? plain(what.text.slice(0, LINE_MAX)) : null;
        if (offer && text !== null) {
          this.host.kept.delete(name);
          const { channel: at, ts } = offer;
          return outcome(
            await this.#call("chat.update", { channel: at, ts, text, attachments: [], ...QUIET }),
          );
        }
        const key = `${link.linkId} ${what.card}`;
        const card = this.#cards.get(key);
        // Slack lets only a press change what one person alone sees.
        if (!card?.response || card.until <= this.parts.now()) {
          // A restart loses the response address, but the link still names just one reader.
          if (
            link.audience === "shared" &&
            thread &&
            what.posted === true &&
            text &&
            typeof send.eventId === "string" &&
            send.eventId.startsWith("press-") &&
            this.host.kept.get(`seen:${send.eventId}`)
          )
            return outcome(
              await this.#call("chat.postEphemeral", {
                channel,
                thread_ts: thread,
                user: link.senderId,
                text,
                ...look,
              }),
            );
          return { outcome: "failed", why: "too-late" };
        }
        if (what.posted && text) this.#cards.set(key, { until: card.until });
        else this.#cards.delete(key);
        return outcome(
          await this.#respond(
            card.response,
            text === null
              ? { delete_original: true }
              : { replace_original: true, text, attachments: [] },
          ),
        );
      }
      default:
        return { outcome: "failed", why: "refused" };
    }
  }

  override async readOn(
    engineId: string,
    linkId: string,
    senderId: string,
  ): Promise<string | false | null> {
    const link = this.find(engineId, linkId);
    if (link?.audience !== "shared") return null;
    if (link.senderId !== senderId) return false;
    const name = await this.#channelName(link.placeId);
    const now = name === null ? undefined : this.find(engineId, linkId);
    if (name === null || !now) return null;
    this.keepLink({ ...now, reads: true });
    return name;
  }
  /** Slack names a channel only in the list of those the app is in. A private one isn't there. */
  async #channelName(channel: string): Promise<string | null> {
    let cursor = "";
    for (let page = 0; page < CHANNEL_PAGES; page += 1) {
      const answer = await this.#call("users.conversations", {
        types: "public_channel",
        exclude_archived: "true",
        limit: "200",
        ...(cursor && { cursor }),
      });
      if (!answer.ok) return null;
      const { channels, response_metadata } = answer.value;
      const found = (Array.isArray(channels) ? channels : [])
        .map(record)
        .find((one) => one?.id === channel);
      if (found)
        return found.is_private === true || found.is_archived === true
          ? null
          : typeof found.name === "string"
            ? found.name.slice(0, 80)
            : "";
      const next = record(response_metadata)?.next_cursor;
      if (typeof next !== "string" || next === "") return null;
      cursor = next;
    }
    return null;
  }

  override async readOff(engineId: string, linkId: string): Promise<void> {
    const link = this.find(engineId, linkId);
    if (link?.reads) this.#unread(link);
  }
  #unread({ reads: _, ...link }: Link): void {
    this.keepLink(link);
  }

  /**
   * The last messages of this link's own channel, or of one thread in it: never of another one, as
   * the engine names none. Nothing of it is kept, but when it was.
   */
  override async read(engineId: string, call: ChatReadCall): Promise<ChatRead> {
    const { after, before, linkId, of } = call;
    const { kept } = this.host;
    const link = this.find(engineId, linkId);
    const signIn = kept.get<SignIn>("sign-in");
    if (!link?.reads || link.audience !== "shared" || !signIn)
      return { messages: null, why: "off" };
    const now = this.parts.now();
    if (now - (signIn.read?.[of] ?? -Infinity) < CHAT_READ_EVERY_MS)
      return { messages: null, why: "slow-down" };
    kept.put("sign-in", { ...signIn, read: { ...signIn.read, [of]: now } } satisfies SignIn);
    const thread = of === "thread" ? stableId(call.threadId) : null;
    const answer = await this.#call(
      thread === null ? "conversations.history" : "conversations.replies",
      {
        channel: link.placeId,
        ...(thread !== null && { ts: thread }),
        ...(after !== undefined && { oldest: after }),
        latest: before,
        inclusive: "false",
        limit: String(CHAT_READ_MAX),
      },
    );
    // Turned off or unlinked while Slack was answering: nothing of it is passed on.
    const still = this.find(engineId, linkId);
    if (!still?.reads) return { messages: null, why: "off" };
    if (
      answer.ok === false &&
      (answer.why === "place-gone" || answer.why === "permission-missing")
    ) {
      this.#unread(still);
      await this.parts
        .engine(engineId)
        .readOver(linkId)
        .catch(() => {});
      return { messages: null, why: "off" };
    }
    if (!answer.ok)
      return {
        messages: null,
        why: answer.ok === false && answer.why === "slow-down" ? "slow-down" : "no-answer",
      };
    const { has_more, messages } = answer.value;
    const came = (Array.isArray(messages) ? messages : [])
      .map(record)
      .filter((one) => one !== null && one !== undefined);
    const asked = came.filter(({ thread_ts, ts }) => {
      const at = stableId(ts);
      if (at === null || !newer(before, at)) return false;
      // Slack gives a thread's first message with every part of it.
      if (after !== undefined && !newer(at, after)) return false;
      return thread === null || at === thread || thread_ts === thread;
    });
    return readOf(asked.slice(0, CHAT_READ_MAX), {
      you: link.senderId,
      app: { user: signIn.botUserId, id: signIn.appId },
      more: thread !== null && has_more === true,
    });
  }

  async fileSource(engineId: string, linkId: string, fileId: string): Promise<FileSource | null> {
    if (!this.find(engineId, linkId)) return null;
    const info = await this.#call("files.info", { file: fileId });
    const url = info.ok ? record(info.value.file)?.url_private_download : null;
    const signIn = this.host.kept.get<SignIn>("sign-in");
    const token = signIn && (await this.parts.seal.open(signIn.sealed, this.id));
    return typeof url === "string" && isSlackFiles(url) && token
      ? { url, token, max: CHAT_FILE_MAX_BYTES.slack }
      : null;
  }

  override async fileTarget(
    engineId: string,
    linkId: string,
    name: string,
    size: number,
  ): Promise<{ url: string; id: string } | null> {
    if (!this.find(engineId, linkId) || size > CHAT_FILE_MAX_BYTES.slack) return null;
    const answer = await this.#call("files.getUploadURLExternal", {
      filename: name,
      length: String(size),
    });
    if (!answer.ok) return null;
    const { upload_url: url, file_id } = answer.value;
    const id = stableId(file_id);
    return id && typeof url === "string" && isSlackFiles(url) ? { url, id } : null;
  }
  /** Finished without a place: shared by the upload itself, it would not be the bot's post. */
  override async fileArrived(engineId: string, linkId: string, id: string): Promise<boolean> {
    if (!this.find(engineId, linkId)) return false;
    const answer = await this.#call("files.completeUploadExternal", { files: [{ id }] });
    if (!answer.ok) return false;
    this.host.kept.put(`upload:${linkId}:${id}`, { at: this.parts.now() });
    this.plan(this.parts.now() + KEEP_MS);
    return true;
  }

  /** The links of files this link handed over. Slack needs a moment to know a new one. */
  async #uploaded(link: Link, files: unknown): Promise<{ links: string[] } | ChatSendOutcome> {
    const refused = { outcome: "failed", why: "refused" } as const;
    if (!Array.isArray(files) || files.length === 0 || files.length > CHAT_FILES_MAX)
      return refused;
    let newest = 0;
    for (const id of files) {
      const upload = this.host.kept.get<{ at: number }>(`upload:${link.linkId}:${String(id)}`);
      if (!upload) return refused;
      newest = Math.max(newest, upload.at);
    }
    const rest = newest + UPLOAD_REST_MS - this.parts.now();
    if (rest > 0) await wait(Math.min(rest, UPLOAD_REST_MS));
    if (this.over(link)) return { outcome: "failed", why: "not-linked" };
    const links: string[] = [];
    for (const id of files as string[]) {
      const info = await this.once(link, () => this.#call("files.info", { file: id }));
      const file = info.ok ? record(info.value.file) : null;
      const address = typeof file?.permalink === "string" ? URL.parse(file.permalink) : null;
      // Nothing is posted yet, so whatever went wrong here is no doubt about a post.
      if (!address || address.protocol !== "https:" || !address.hostname.endsWith(".slack.com"))
        return info.ok === false ? { outcome: "failed", why: info.why } : refused;
      const name = typeof file?.name === "string" ? plain(file.name).replaceAll("|", " ") : "";
      links.push(`<${address.href.replaceAll("|", "%7C")}|${name || id}>`);
    }
    return { links };
  }

  /** A thread with a reply is one people look into. A private conversation is one thread anyway. */
  #answered(audience: Spot["audience"], channel: string, thread: string | null): void {
    if (audience === "private" || thread === null) return;
    this.host.kept.put(`thread:${channel}:${thread}`, { at: this.parts.now() });
    this.plan(this.parts.now() + KEEP_MS);
  }
  /** What was missing comes after all, and beside the whole answer nothing says that a bot works. */
  #posted(link: Link, send: ChatSend, thread: string | null): void {
    this.#notices.delete(questionIn(send));
    if (send.last && send.eventId !== undefined && thread !== null)
      this.host.background(this.#clearLine(link, thread, send.eventId, "working"));
  }
  #hasAnswer(channel: string, thread: string): boolean {
    return this.host.kept.get(`thread:${channel}:${thread}`) !== undefined;
  }
}

/** What an answer or its notice is about. */
const questionIn = ({ eventId, linkId, threadId }: ChatSend) => `${linkId} ${eventId ?? threadId}`;

/** Only the app's own mentions at the start address the question to it. */
function questionOf(text: string, botUserId: string): string {
  for (;;) {
    const mention = /^\s*<@([^<>|]+)(?:\|[^<>]*)?>\s*/.exec(text);
    if (mention?.[1] !== botUserId) return text;
    text = text.slice(mention[0].length);
  }
}

/** No link previews, and no name in the text becomes a mention. */
const QUIET = { unfurl_links: false, unfurl_media: false, link_names: false, parse: "none" };

const channelOf = ({ audience, channelId, placeId }: Link): string =>
  audience === "private" ? (channelId ?? placeId) : placeId;
const statusOf = (
  face: Link["face"],
  channel: string,
  thread: string,
  status: "processing" | "active",
) => ({ channel_id: channel, thread_ts: thread, status, ...dressed(face) });
/** One line there for this person, which in a channel nobody else sees. */
const lineAt = (spot: Spot, line: string, link?: Link) => textAt(spot, plain(line), link);
/** The same for a text as Slack writes one. */
const textAt = (spot: Spot, text: string, link?: Link): [SlackMethod, Record<string, unknown>] => {
  const body = {
    channel: spot.channel,
    text,
    ...(spot.thread !== undefined && { thread_ts: spot.thread }),
    ...QUIET,
    ...(link && dressed(link.face)),
  };
  return spot.audience === "private"
    ? ["chat.postMessage", body]
    : ["chat.postEphemeral", { ...body, user: spot.user }];
};

/** A message someone wants to ask about, from their choosing it until they said what they want. */
interface Asked {
  at: number;
  /** The link it was chosen for, and its bot's name as the window shows it. */
  bot: string;
  channel: string;
  eventId: string;
  files: ChatServiceFile[];
  linkId: string;
  outside: boolean;
  own: boolean;
  response: string;
  text: string;
  thread: string;
}
const askView = (asked: Asked) => ({
  type: "modal",
  callback_id: ASK_CALLBACK,
  private_metadata: JSON.stringify(asked),
  title: { type: "plain_text", text: LINES.askTitle() },
  submit: { type: "plain_text", text: LINES.ask() },
  close: { type: "plain_text", text: LINES.cancel() },
  blocks: [
    {
      type: "input",
      block_id: ASK_CALLBACK,
      optional: true,
      label: { type: "plain_text", text: LINES.askWhat(asked.bot) },
      hint: { type: "plain_text", text: LINES.askHint(asked.bot) },
      element: {
        type: "plain_text_input",
        action_id: ASK_CALLBACK,
        multiline: true,
        max_length: QUESTION_MAX,
        focus_on_load: true,
      },
    },
  ],
});
/** What `askView` gave the window, which comes back in what Slack signs. */
function askedIn(view: Record<string, unknown> | null): Asked | null {
  if (view?.callback_id !== ASK_CALLBACK || typeof view.private_metadata !== "string") return null;
  const asked = record(JSON.parse(view.private_metadata));
  return asked && responseUrl(asked.response) ? (asked as unknown as Asked) : null;
}
function wroteIn(view: Record<string, unknown> | null): string {
  const field = record(record(record(view?.state)?.values)?.[ASK_CALLBACK])?.[ASK_CALLBACK];
  const value = record(field)?.value;
  return typeof value === "string" ? value.trim() : "";
}

/** What Slack calls a channel in a press, with its "#". It doesn't name a private one. */
function channelNamed(channel: unknown): string {
  const name = record(channel)?.name;
  return typeof name === "string" && !UNNAMED.test(name) ? `#${name.slice(0, 80)}` : "";
}

const onlyYou = (note: string) => ({
  type: "context",
  elements: [{ type: "plain_text", text: `${LINES.onlyYou()}${note && ` ${note}`}` }],
});
const buttons = (linkId: string, card: string, presses: ChatPress[], thread?: string | null) => ({
  type: "actions",
  elements: presses.map((press) => ({
    type: "button",
    action_id: press,
    value: [linkId, card, thread].filter(Boolean).join(" "),
    text: { type: "plain_text", text: LINES[press]() },
    ...(press !== "dont" && { style: "primary" }),
  })),
});

/** Someone of another company is in this conversation, also in one between two people. */
const sharedOutside = (...given: unknown[]): boolean =>
  given
    .map(record)
    .some((one) => one?.is_ext_shared_channel === true || one?.is_ext_shared === true);

/** Slack's own address for an answer, or null for any other. */
function responseUrl(value: unknown): string | null {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url?.origin === "https://hooks.slack.com" ? url.href : null;
}

/**
 * The files on a message, then those on one it quotes, where Slack says them with it. One of a quote
 * or without its details is only named.
 */
function slackFiles(
  message: Record<string, unknown>,
  person: string,
  app: string | undefined,
): ChatServiceFile[] {
  const files = new Map<string, ChatServiceFile>();
  const add = (value: unknown, quoted?: { by: unknown }) => {
    for (const one of Array.isArray(value) ? value : []) {
      const file = record(one);
      const id = stableId(file?.id);
      if (!file || !id || files.has(id)) continue;
      const { mimetype, size } = file;
      const by = file.user ?? quoted?.by;
      // The bot handed that one over itself.
      if (quoted && by === app) continue;
      const name = typeof file.name === "string" ? file.name.slice(0, 255) : "";
      const told = typeof size === "number" && Number.isSafeInteger(size) && size >= 0;
      // Slack may give an id and nothing more, not even whose it is.
      const bare = !quoted && !told && by === undefined && name === "";
      files.set(id, {
        id,
        name,
        type: typeof mimetype === "string" ? mimetype.slice(0, 127) : "",
        size: told && !quoted ? size : 0,
        // A link to a file puts it on the message too, whoever's it is.
        ...(by !== person && !bare && { others: true as const }),
        ...((quoted || !told) && { unreadable: true as const }),
      });
    }
  };
  add(message.files);
  for (const one of Array.isArray(message.attachments) ? message.attachments : []) {
    const quote = record(one);
    add(quote?.files, { by: quote?.author_id });
  }
  return [...files.values()].slice(0, CHAT_FILES_MAX);
}

const isSlackFiles = (url: string): boolean => URL.parse(url)?.origin === "https://files.slack.com";
