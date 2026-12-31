// One person's Discord room. The app keeps no sign-in for them: every command carries its own
// token, good for fifteen minutes, and the engine checks Discord's signature on it itself.
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_FILES_MAX,
  CHAT_PART_MAX,
  CHAT_TEXT_MAX_BYTES,
  utf8Length,
  type ChatDelivery,
  type ChatFileSend,
  type ChatPress,
  type ChatSend,
  type ChatSendOutcome,
  type ChatServiceFile,
  type ChatServicePlace,
} from "@clawtrate/core";
import { digest } from "./crypto.ts";
import {
  answersPath,
  cardText,
  commandToken,
  createDiscord,
  DISCORD_FILES,
  discordTime,
  MESSAGE_MAX,
  opensClawtrate,
  PRIVATE,
  quiet,
  toDiscordText,
  type Discord,
} from "./discord.ts";
import {
  cardId,
  endedLine,
  InstallationRoom,
  isOver,
  outcome,
  pressOf,
  SAID,
  type Hold,
  type Link,
  type Sign,
} from "./installation-room.ts";
import { isBefore, Mentions } from "./listener/mentions.ts";
import { madeAt, type Deleted, type Heard } from "./listener/protocol.ts";
import { DAY, KEEP_MS, MINUTE, minuteLimit } from "./room.ts";
import type { Delivered, FileSource, InstallationPort, Parts, RoomHost } from "./room.ts";
import { record, stableId, type CallAnswer } from "./slack.ts";
import { failedLine, LINES, waitingLine } from "./words.ts";

/** Discord takes answers to a command this long. */
const TOKEN_MS = 15 * MINUTE;
const FILE_MS = 10 * MINUTE;
/** Once a person's day is used up, how often one thread's Stop still goes through. */
const LATE_STOPS = 3;

/** What stands in the first answer of a command: Discord's own "thinking", our line or a post. */
interface First {
  at: number;
  shows: "thinking" | "line" | "post";
  /** The card in it, or the one a press was on. */
  card?: string;
}

export class DiscordRoom extends InstallationRoom {
  protected readonly service = "discord";
  protected override readonly keeps = {
    "seen:": KEEP_MS,
    "day:": DAY,
    "first:": TOKEN_MS,
    "file:": FILE_MS,
  };
  readonly #discord: Discord;
  /**
   * Discord's addresses of the files a delivery named. They hold names, so the store has them
   * sealed alone, for a room that rested before the engine asked.
   */
  readonly #files = new Map<string, { url: string; until: number }>();

  /** Mentions in servers and direct messages, which come and go through the listener. */
  readonly #mentions: Mentions;
  readonly #lateStops: (thread: string) => boolean;

  constructor(id: string, parts: Parts, host: RoomHost) {
    super(id, parts, host);
    this.#discord = createDiscord(parts.fetch);
    this.#lateStops = minuteLimit(LATE_STOPS, parts.now, DAY);
    this.#mentions = new Mentions({
      parts,
      host,
      link: (placeId, senderId) => this.at(placeId, senderId),
      links: () => host.kept.list<Link>("link:").map(([, link]) => link),
      taken: (user, one, full) => this.taken(user, one, full),
      tellUsedUp: (user, whose) => this.tellUsedUp(user, whose),
      events: (linkId) => this.events(linkId),
      named: (files) => this.#named(files),
      hand: (link, delivery) =>
        this.hand(link.engineId, { ...delivery, service: "discord" } as ChatDelivery),
      drop: (link) => this.drop(link),
      turn: (lane, work) => this.turn(lane, work),
      once: (link, call) => this.once(link, call),
      plan: (time) => this.plan(time),
    });
  }
  override async discordHeard(message: Heard, full: boolean): Promise<void> {
    if (this.id === `discord:${message.user}`) this.#mentions.heard(message, full);
  }
  override async discordDeleted(message: Deleted): Promise<void> {
    if (this.id !== `discord:${message.user}`) return;
    const link = this.#mentions.linkOf(message);
    // Not taken when this fails, so the listener sends it again.
    if (link) await this.parts.engine(link.engineId).takeBack(link.linkId, { eventId: message.id });
  }
  protected override async leave(): Promise<null> {
    this.host.background(this.#mentions.tidy());
    return null;
  }
  /** Ends once all of it is done, as a room is deleted then when it keeps nothing. */
  override async wake(): Promise<void> {
    await super.wake();
    await this.#mentions.tidy();
  }

  async install(
    given: Parameters<InstallationPort["install"]>[0],
  ): Promise<ChatServicePlace | null> {
    const { senderId, workspaceId, engineId, request, until } = given;
    this.keepHold(request, { engineId, senderId, workspaceId, until, at: this.parts.now() });
    return this.place(workspaceId, senderId, senderId, "private");
  }

  override async removed(at: number): Promise<void> {
    const { kept } = this.host;
    // An older removal says nothing about a link made since, or once they signed in again.
    const since = [...kept.list<Link>("link:"), ...kept.list<Hold>("hold:")];
    if (since.every(([, one]) => (one.at ?? 0) <= at)) this.endAll("app-removed");
    await this.leave();
  }

  // --- In --------------------------------------------------------------------------------------

  override async discordInteraction(
    given: unknown,
    signed: { body: string; signature: string; timestamp: string },
    full: boolean,
  ): Promise<object | null> {
    const action = record(given);
    const data = record(action?.data);
    const id = stableId(action?.id);
    const user = stableId((record(record(action?.member)?.user) ?? record(action?.user))?.id);
    const channel = stableId(action?.channel_id);
    const token = commandToken(action?.token);
    if (!action || !data || !id || !user || !channel || !token) return null;
    if (this.id !== `discord:${user}`) return null;
    const workspace = stableId(action.guild_id) ?? "@me";
    const now = this.parts.now();
    const say = (content: string) => ({ type: 4, data: quiet(content, PRIVATE) });
    const notLinked = () => ({
      type: 4,
      data: {
        ...quiet(LINES.notLinked(), PRIVATE),
        components: [opensClawtrate(this.parts.settings.origin, true)],
      },
    });
    const usedUp = { over: LINES.today, full: () => LINES.full("Discord") };

    if (action.type === 2 && data.name === "clawtrate") {
      const hold = this.holding(user);
      if (!hold || workspace === "@me") return notLinked();
      const came = this.taken(user, id, full);
      if (came !== "new") return came === "before" ? null : say(usedUp[came]());
      const chosen = await this.choose(hold, channel, workspace, now, channelName(action.channel));
      return say(chosen ? LINES.chosen() : LINES.chosenElsewhere());
    }
    // On a line in a server, where anyone can press.
    const pressed = this.#mentions.pressed(action);
    if (pressed === "not-yours") return say(LINES.notYours());
    if (pressed === "over") return say(LINES.settled());
    const custom = action.type === 3 && typeof data.custom_id === "string" ? data.custom_id : "";
    const press = pressOf(custom.split(" ")[0]);
    if (pressed === "ended") return say(endedLine(press!));
    // An answer that waits for Post is for a place others read, so never the private link's.
    const placed = workspace !== "@me" && (press === "post" || press === "dont");
    const link =
      pressed?.link ?? this.at(channel, user) ?? (placed ? undefined : this.at(user, user));
    if (press && (!link || (!pressed && isBefore(link, action.message))))
      return say(endedLine(press));
    // Nothing is written for someone who has no link.
    if (!link) return notLinked();
    // A press on a card is about an answer that is there already.
    const begins = action.type !== 3 || press === "new-chat";
    const came = this.taken(user, id, full && begins);
    if (came === "before") return null;
    // On a used up day too a stop goes through.
    const late =
      came === "over" && pressed?.what.kind === "stop" && this.#lateStops(pressed.threadId);
    if (came !== "new" && !late) return say(usedUp[came]());
    const what = pressed?.what ?? this.#what(action, data);
    if (!what) return null;
    const bot = link.face.name;
    // A stop always goes through.
    if (what.kind !== "stop" && !this.events(link.linkId)) return say(LINES.busy(bot));
    if ("text" in what && utf8Length(what.text) > CHAT_TEXT_MAX_BYTES)
      return say(LINES.tooLong(bot));
    const until = now + TOKEN_MS;
    // First: what a press plans itself is never due before this, so it plans nothing anew.
    this.plan(until);
    pressed?.heeded?.();
    // "See it" is answered with a new message to this person alone, as a command is.
    const quietly = what.kind === "stop" || (what.kind === "press" && what.press !== "see");
    this.#stands(token, {
      at: now,
      shows: quietly ? "post" : "thinking",
      ...(what.kind === "press" && { card: what.card }),
    });
    this.host.background(
      this.#deliver(link, token, {
        ...this.place(link.workspaceId, link.placeId, link.senderId, link.audience),
        t: "event",
        linkId: link.linkId,
        eventId: id,
        // As a message has it, so what came late still goes before what was sent after it.
        sentAt: madeAt(id),
        threadId: pressed?.threadId ?? id,
        reply: { token, until },
        signed,
        ...what,
      }),
    );
    // "Thinking", to this person alone. A press changes nothing yet.
    return quietly ? { type: 6 } : { type: 5, data: { flags: PRIVATE } };
  }

  #what(action: Record<string, unknown>, data: Record<string, unknown>) {
    if (action.type === 3) {
      const [press, card] = typeof data.custom_id === "string" ? data.custom_id.split(" ") : [];
      const known = pressOf(press);
      return known && cardId(card) ? { kind: "press" as const, card, press: known } : null;
    }
    if (action.type !== 2) return null;
    const resolved = record(data.resolved);
    if (data.type === 3) {
      const message = record(record(resolved?.messages)?.[String(data.target_id)]);
      if (!message) return null;
      const author = stableId(record(message.author)?.id);
      return {
        kind: "ask" as const,
        text: typeof message.content === "string" ? message.content : "",
        files: this.#named(Array.isArray(message.attachments) ? message.attachments : []),
        own: this.id === `discord:${author}`,
        question: "",
      };
    }
    if (data.name !== "ask" || !Array.isArray(data.options)) return null;
    const option = (name: string) =>
      (data.options as unknown[]).map(record).find((one) => one?.name === name)?.value;
    const text = option("question");
    if (typeof text !== "string") return null;
    const file = record(resolved?.attachments)?.[String(option("file"))];
    return { kind: "message" as const, text, files: this.#named(file ? [file] : []) };
  }

  /** The files as the engine hears of them. Their addresses stay here, for ten minutes. */
  #named(files: unknown[]): ChatServiceFile[] {
    const now = this.parts.now();
    for (const [id, one] of this.#files) if (one.until <= now) this.#files.delete(id);
    return files.slice(0, CHAT_FILES_MAX).flatMap((one) => {
      const file = record(one);
      const id = stableId(file?.id);
      if (!file || !id || typeof file.size !== "number") return [];
      const { url, filename, content_type, size } = file;
      if (typeof url !== "string" || URL.parse(url)?.origin !== DISCORD_FILES) return [];
      this.#files.set(id, { url, until: now + FILE_MS });
      this.host.background(
        this.parts.seal.close(url, `${this.id} file ${id}`).then((sealed) => {
          this.host.kept.put(`file:${id}`, { at: now, sealed });
          this.plan(now + FILE_MS);
        }),
      );
      return [
        {
          id,
          name: typeof filename === "string" ? filename.slice(0, 255) : "",
          type: typeof content_type === "string" ? content_type.slice(0, 127) : "",
          size,
        },
      ];
    });
  }

  async #deliver(link: Link, token: string, delivery: ChatDelivery): Promise<void> {
    const result = await this.hand(link.engineId, delivery);
    // Of one that waits for its computer the engine's room tells more (`held`).
    if (result === "running" || result === "held") return;
    if (result === "not-linked") this.drop(link);
    if (result === "duplicate" && delivery.kind !== "press") return;
    if (result === "ended" || result === "taken-back")
      return this.turn(`${link.linkId} ${delivery.threadId}`, () =>
        this.showHeld(link, { threadId: delivery.threadId, reply: token }, result),
      );
    // Whatever the engine says to a stop, what ran there has stopped.
    if (delivery.kind === "stop") {
      if (result !== "away" && result !== "silent") return;
      const { threadId } = delivery;
      // Nobody is there to end the working line.
      await this.turn(`${link.linkId} ${threadId}`, () => this.#mentions.done(link, threadId));
    }
    if (result === "waiting") return void (await this.#showWaiting(link, token));
    await this.#toThem(link, token, "line", SAID[result](link.face.name));
  }
  /** What waits is answered in Clawtrate alone, so the line comes with the way there. */
  #showWaiting(link: Link, token: string, why?: unknown): Promise<CallAnswer> {
    const line = waitingLine(link.face.name, why);
    const row = opensClawtrate(this.parts.settings.origin);
    return this.#toThem(link, token, "line", line, undefined, [row]);
  }

  protected async showAway(link: Link, { reply, threadId }: Sign): Promise<void> {
    if (reply === undefined) return this.#mentions.away(link, threadId);
    await this.#toThem(link, reply, "line", LINES.away(link.face.name));
  }
  protected async showHeld(link: Link, { reply, threadId }: Sign, now: Delivered): Promise<void> {
    if (reply === undefined) return this.#mentions.held(link, threadId, now);
    const bot = link.face.name;
    const stands = this.#first(reply);
    if (now === "waiting") return void (await this.#showWaiting(link, reply));
    if (now === "running") {
      // Discord shows by itself that it works, until a line took the place of that.
      if (stands?.shows === "line") await this.#toThem(link, reply, "line", LINES.working(bot));
      return;
    }
    if (isOver(now)) {
      if (!stands || stands.shows === "post") return;
      this.#stands(reply, { at: stands.at, shows: "post" });
      return void (await this.#answer("remove", reply));
    }
    await this.#toThem(link, reply, "line", now === "held" ? LINES.held(bot) : SAID[now](bot));
  }
  /** What stands in a thread or a direct conversation goes with `leave`. */
  protected override unlinked(link: Link, signs: Sign[], replaced = false): void {
    for (const { reply, threadId } of signs)
      if (reply !== undefined)
        this.host.background(
          this.turn(`${link.linkId} ${threadId}`, () =>
            replaced
              ? this.#toThem(link, reply, "line", LINES.pressEnded())
              : this.#toThem(link, reply, "line", LINES.unlinked(), undefined, [
                  opensClawtrate(this.parts.settings.origin, true),
                ]),
          ),
        );
  }

  /**
   * Something this person alone sees. It takes the place of the command's own "thinking" or of an
   * earlier line there, else it is a new message. A press has no such place: its first answer is
   * the message its button stands on, which others may see too.
   */
  #toThem(
    link: Link,
    token: string,
    shows: "line" | "post",
    content: string,
    card?: { id: string; presses: ChatPress[] },
    components: object[] = card ? [buttons(card.id, card.presses)] : [],
  ) {
    const stands = this.#first(token);
    const first = stands !== undefined && stands.shows !== "post";
    if (first) this.#stands(token, { at: stands.at, shows, ...(card && { card: card.id }) });
    const body = { ...quiet(content, first ? 0 : PRIVATE), components };
    return this.once(link, () => this.#answer(first ? "edit" : "follow", token, body));
  }
  /** Kept by the token's hash: the token itself is in memory only. */
  #first(token: string): First | undefined {
    return this.host.kept.get<First>(`first:${digest(token)}`);
  }
  #stands(token: string, first: First): void {
    this.host.kept.put(`first:${digest(token)}`, first);
  }
  /**
   * Takes the private "thinking" away before something everyone sees: Discord would put that in its
   * place, seen by this person alone. Null once it is gone, else what became of the post.
   */
  async #clear(token: string, stands: First): Promise<ChatSendOutcome | null> {
    if (stands.shows === "post") return null;
    const answer = await this.#answer("remove", token);
    if (!answer.ok)
      return { outcome: "failed", why: answer.ok === false ? answer.why : "slow-down" };
    this.#stands(token, { at: stands.at, shows: "post" });
    return null;
  }
  #answer(call: "edit" | "remove" | "follow", token: string, json?: object) {
    const { applicationId } = this.parts.settings.discord!;
    return this.#discord(call, { answers: { applicationId, token }, ...(json && { json }) });
  }

  // --- Out -------------------------------------------------------------------------------------

  protected async post(link: Link, send: ChatSend): Promise<ChatSendOutcome> {
    const { what } = send;
    if (send.reply === undefined) return this.#mentions.post(link, send);
    // Without the command's token there is no way to answer it.
    const token = commandToken(send.reply);
    if (!token) return { outcome: "failed", why: "too-late" };
    const stands = this.#first(token);
    if (!stands || stands.at + TOKEN_MS <= this.parts.now())
      return { outcome: "failed", why: "too-late" };
    switch (what.as) {
      case "post": {
        if (typeof what.text !== "string" || what.text.trim() === "")
          return { outcome: "failed", why: "refused" };
        if (what.text.length > CHAT_PART_MAX.discord) return { outcome: "failed", why: "too-long" };
        const text = toDiscordText(what.text);
        if (link.audience === "private")
          return outcome(await this.#toThem(link, token, "post", text));
        const kept = await this.#clear(token, stands);
        if (kept) return kept;
        // Taking "thinking" away may have waited for Discord, and the link may have ended since.
        if (this.over(link)) return { outcome: "failed", why: "not-linked" };
        const answer = await this.once(link, () => this.#answer("follow", token, quiet(text)));
        if (answer.ok !== false) await this.#mentions.posted(link, send.threadId);
        return outcome(answer);
      }
      case "card": {
        if (!cardId(what.card) || typeof what.text !== "string")
          return { outcome: "failed", why: "refused" };
        const text = cardText(what.text, what.note);
        if (text === null) return { outcome: "failed", why: "too-long" };
        return outcome(
          await this.#toThem(link, token, "post", text, {
            id: what.card,
            presses: ["post", "dont"],
          }),
        );
      }
      case "offer": {
        if (!cardId(what.card) || typeof what.text !== "string" || what.text.length > MESSAGE_MAX)
          return { outcome: "failed", why: "refused" };
        return outcome(
          await this.#toThem(link, token, "post", what.text, {
            id: what.card,
            presses: ["new-chat"],
          }),
        );
      }
      case "card-gone":
        await this.#mentions.gone(what);
        // With a press's own token the first answer is the message its button stands on.
        if (stands.card !== what.card) return { outcome: "failed", why: "too-late" };
        return outcome(
          await (typeof what.text === "string"
            ? this.#answer("edit", token, {
                ...quiet(what.text.slice(0, MESSAGE_MAX)),
                components: [],
              })
            : this.#answer("remove", token)),
        );
      case "status": {
        const { status } = what;
        const bot = link.face.name;
        if (what.status === "failed") {
          const line = failedLine(bot, what, this.parts.now(), discordTime);
          return outcome(await this.#toThem(link, token, "line", line));
        }
        if (what.status === "waiting")
          return outcome(await this.#showWaiting(link, token, what.why));
        if (status === "restarted")
          return outcome(await this.#toThem(link, token, "line", LINES.restarted(bot)));
        // Only in the place of a line that isn't true any more: Discord shows the rest itself.
        if (status === "working" && stands.shows === "line")
          return outcome(await this.#toThem(link, token, "line", LINES.working(bot)));
        // Discord shows "thinking" by itself. Done without an answer takes it away.
        if (status === "done" && stands.shows !== "post") {
          this.#stands(token, { at: stands.at, shows: "post" });
          return outcome(await this.#answer("remove", token));
        }
        return { outcome: "posted" };
      }
      default:
        // A file goes together with its own post, over HTTPS.
        return { outcome: "failed", why: "refused" };
    }
  }

  // --- Files -----------------------------------------------------------------------------------

  async fileSource(engineId: string, linkId: string, fileId: string): Promise<FileSource | null> {
    if (!this.find(engineId, linkId)) return null;
    const now = this.parts.now();
    const file = this.#files.get(fileId);
    const kept = this.host.kept.get<{ at: number; sealed: string }>(`file:${fileId}`);
    const url =
      file && file.until > now
        ? file.url
        : kept && kept.at + FILE_MS > now
          ? await this.parts.seal.open(kept.sealed, `${this.id} file ${fileId}`)
          : null;
    return url === null ? null : { url, max: CHAT_FILE_MAX_BYTES.discord };
  }

  override async heardFile(engineId: string, linkId: string, threadId: string) {
    const link = this.find(engineId, linkId);
    return link && this.#mentions.goesTo(link, threadId) ? threadId : null;
  }
  override async heardFileSent(engineId: string, linkId: string, threadId: string) {
    const link = this.find(engineId, linkId);
    if (link) await this.turn(`${linkId} ${threadId}`, () => this.#mentions.posted(link, threadId));
  }
  override async discordFile(
    engineId: string,
    linkId: string,
    send: ChatFileSend,
    name: string,
    size: number,
  ): Promise<{ url: string; payload: string } | null> {
    const link = this.find(engineId, linkId);
    const token = commandToken(send.reply);
    const stands = token && this.#first(token);
    if (!link || !stands || size > CHAT_FILE_MAX_BYTES.discord) return null;
    if (link.audience === "shared" && ((await this.#clear(token, stands)) || this.over(link)))
      return null;
    // Discord puts it where "thinking" stood, so the next post goes below it.
    this.#stands(token, { ...stands, shows: "post" });
    const { applicationId } = this.parts.settings.discord!;
    return {
      url: answersPath({ applicationId, token }),
      payload: JSON.stringify({
        ...quiet("", link.audience === "private" ? PRIVATE : 0),
        attachments: [{ id: 0, filename: name }],
      }),
    };
  }
}

/** Signs that don't show, and those that begin a new line. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
/** A channel's name as Discord shows it: only one for text or announcements has the "#". */
function channelName(given: unknown): string {
  const { name, type } = record(given) ?? {};
  // First, as a name of nothing but signs that don't show would leave a "#" alone.
  const said = typeof name === "string" ? name.replace(UNSEEN, " ").trim().slice(0, 100) : "";
  return said && `${type === 0 || type === 5 ? "#" : ""}${said}`;
}
const buttons = (card: string, presses: ChatPress[]) => ({
  type: 1,
  components: presses.map((press) => ({
    type: 2,
    style: press === "dont" ? 2 : 1,
    label: LINES[press](),
    custom_id: `${press} ${card}`,
  })),
});
