// One installation's room: a Slack workspace's encrypted sign-in and which place belongs to which
// link. Every event of that workspace comes through here, and every post to it leaves from here.
// It keeps ids alone. A message, a file, a name of a person or a channel and an answer address
// live in memory for as long as one call takes.
import {
  CHAT_FILES_MAX,
  CHAT_TEXT_MAX_BYTES,
  utf8Length,
  type ChatDelivery,
  type ChatEnded,
  type ChatFace,
  type ChatSend,
  type ChatSendOutcome,
  type ChatServiceFile,
  type ChatServicePlace,
} from "@clawtrate/core";
import { digest } from "./crypto.ts";
import { KEEP_MS, MINUTE, minuteLimit } from "./room.ts";
import type { Delivered, InstallationPort, Parts, RoomHost } from "./room.ts";
import {
  createSlack,
  dressed,
  plain,
  record,
  stableId,
  tooLong,
  toSlackText,
  type Slack,
  type SlackAnswer,
  type SlackMethod,
} from "./slack.ts";
import { LINES } from "./words.ts";

/** The status call's share of the time a visible sign has. */
const STATUS_MS = 1_200;
/** A quick engine's own answer comes first, so nothing shows "working" that isn't. */
const QUICK_MS = 250;
export const EVENTS_A_MINUTE = 30;
const TOLD_MS = 60 * MINUTE;
/** Slack takes answers to an "Ask" or a press this long. */
const RESPONSE_MS = 30 * MINUTE;
export const ASK_CALLBACK = "ask";
const MAX_REVOKES = 12;

interface SignIn {
  sealed: string;
  botUserId: string;
  workspaceId: string;
  at: number;
  /** The last link is gone and Slack hasn't confirmed the end yet. */
  revoking?: number;
}
interface Link {
  linkId: string;
  engineId: string;
  senderId: string;
  /** The person's id for their private conversation. */
  placeId: string;
  audience: "private" | "shared";
  /** Slack's id of the private conversation, known from its first message. */
  channelId?: string;
  face: ChatFace;
}
interface Hold {
  engineId: string;
  senderId: string;
  until: number;
  shared?: string;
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

const linkKey = (placeId: string, senderId: string) => `link:${placeId}:${senderId}`;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class InstallationRoom implements InstallationPort {
  readonly #id: string;
  readonly #parts: Parts;
  readonly #host: RoomHost;
  readonly #slack: Slack;
  readonly #events: (key?: string) => boolean;
  /** The calls of one thread go one after the other; another thread's don't wait for them. */
  readonly #lanes = new Map<string, Promise<unknown>>();
  /** A pressed card's answer address, until the card is settled. */
  readonly #cards = new Map<string, { response: string; until: number }>();

  constructor(id: string, parts: Parts, host: RoomHost) {
    this.#id = id;
    this.#parts = parts;
    this.#host = host;
    this.#slack = createSlack(parts.fetch);
    this.#events = minuteLimit(EVENTS_A_MINUTE, parts.now);
  }

  // --- The sign-in ---------------------------------------------------------------------------

  async install(
    given: Parameters<InstallationPort["install"]>[0],
  ): Promise<ChatServicePlace | null> {
    const { token, botUserId, senderId, workspaceId, engineId, request, until } = given;
    const sealed = await this.#parts.seal.close(token, this.#id);
    const { kept } = this.#host;
    // The newest one replaces what is there: Slack gives one sign-in for each workspace.
    kept.put("sign-in", { sealed, botUserId, workspaceId, at: this.#parts.now() } satisfies SignIn);
    kept.put(`hold:${request}`, { engineId, senderId, until } satisfies Hold);
    this.#wake(until);
    return this.#place(workspaceId, senderId, senderId, "private");
  }
  #place(
    workspaceId: string,
    placeId: string,
    senderId: string,
    audience: "private" | "shared",
  ): ChatServicePlace {
    return {
      service: "slack",
      installationId: this.#id,
      workspaceId,
      placeId,
      senderId,
      audience,
    };
  }

  async link(given: Parameters<InstallationPort["link"]>[0]): Promise<boolean> {
    const { linkId, engineId, request, placeId, face } = given;
    const { kept } = this.#host;
    const signIn = kept.get<SignIn>("sign-in");
    const hold = kept.get<Hold>(`hold:${request}`);
    if (!signIn || hold?.engineId !== engineId) return false;
    const { senderId } = hold;
    if (placeId !== senderId && placeId !== hold.shared) return false;
    const name = linkKey(placeId, senderId);
    const before = kept.get<Link>(name);
    kept.put(name, {
      linkId,
      engineId,
      senderId,
      placeId,
      audience: placeId === senderId ? "private" : "shared",
      ...(before?.channelId !== undefined && { channelId: before.channelId }),
      face,
    } satisfies Link);
    kept.delete(`hold:${request}`);
    if (before && before.linkId !== linkId) this.#tellEnded(before, "moved");
    return true;
  }

  async face(engineId: string, linkId: string, face: ChatFace): Promise<boolean> {
    const found = this.#find(engineId, linkId);
    if (!found) return false;
    this.#host.kept.put(linkKey(found.placeId, found.senderId), { ...found, face });
    return true;
  }

  async end(engineId: string, linkId: string): Promise<void> {
    const found = this.#find(engineId, linkId);
    if (found) this.#host.kept.delete(linkKey(found.placeId, found.senderId));
    await this.#leave();
  }
  async release(engineId: string, request: string): Promise<void> {
    if (this.#host.kept.get<Hold>(`hold:${request}`)?.engineId === engineId)
      this.#host.kept.delete(`hold:${request}`);
    await this.#leave();
  }

  #find(engineId: string, linkId: string): Link | undefined {
    return this.#host.kept
      .list<Link>("link:")
      .map(([, link]) => link)
      .find((link) => link.linkId === linkId && link.engineId === engineId);
  }

  /** With no link and nobody linking, the sign-in is revoked at Slack and deleted here. */
  async #leave(): Promise<void> {
    const { kept } = this.#host;
    const signIn = kept.get<SignIn>("sign-in");
    if (!signIn || kept.list("link:").length > 0 || kept.list("hold:").length > 0) return;
    const tries = (signIn.revoking ?? 0) + 1;
    kept.put("sign-in", { ...signIn, revoking: tries } satisfies SignIn);
    const answer = await this.#call("auth.revoke", {});
    // Someone began linking meanwhile: it is theirs now.
    if (kept.get<SignIn>("sign-in")?.sealed !== signIn.sealed) return;
    if (
      answer.ok ||
      (answer.ok === false && answer.why === "sign-in-ended") ||
      tries >= MAX_REVOKES
    ) {
      if (!answer.ok && tries >= MAX_REVOKES) this.#parts.log("A Slack sign-in wasn't revoked.");
      kept.delete("sign-in");
    } else this.#wake(this.#parts.now() + tries * MINUTE);
  }

  /** The sign-in is over at Slack: every link here ends, at its engine too. */
  #over(why: ChatEnded): void {
    const { kept } = this.#host;
    kept.delete("sign-in");
    for (const [name, link] of kept.list<Link>("link:")) {
      kept.delete(name);
      this.#tellEnded(link, why);
    }
    for (const [name] of kept.list("hold:")) kept.delete(name);
  }
  #tellEnded(link: Link, why: ChatEnded): void {
    const at = this.#parts.now();
    this.#host.background(
      this.#parts
        .engine(link.engineId)
        .ended({
          ...this.#place(
            this.#id.slice("slack:".length),
            link.placeId,
            link.senderId,
            link.audience,
          ),
          t: "event",
          linkId: link.linkId,
          eventId: `ended-${at}`,
          sentAt: at,
          threadId: "",
          kind: "removed",
          why,
        })
        .catch(() => {}),
    );
  }

  /** One call with this workspace's sign-in. One that ended there ends here. */
  async #call(
    method: SlackMethod,
    body: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<SlackAnswer> {
    const signIn = this.#host.kept.get<SignIn>("sign-in");
    const token = signIn && (await this.#parts.seal.open(signIn.sealed, this.#id));
    if (!token) return { ok: false, why: "sign-in-ended" };
    const answer = await this.#slack(method, body, {
      token,
      ...(timeoutMs !== undefined && { timeoutMs }),
    });
    if (
      answer.ok === false &&
      answer.why === "sign-in-ended" &&
      method !== "auth.revoke" &&
      this.#host.kept.get<SignIn>("sign-in")?.sealed === signIn.sealed
    )
      this.#over("sign-in-ended");
    return answer;
  }

  // --- In ------------------------------------------------------------------------------------

  /** True the first time. Written down before anything is done with it, for a day. */
  #first(id: string): boolean {
    const { kept } = this.#host;
    if (kept.get(`seen:${id}`) !== undefined) return false;
    kept.put(`seen:${id}`, { at: this.#parts.now() });
    this.#wake(this.#parts.now() + KEEP_MS);
    return true;
  }

  async slackEvent(envelope: unknown): Promise<void> {
    const { event_id, event_time, event: raw, is_ext_shared_channel } = record(envelope) ?? {};
    const event = record(raw);
    const eventId = stableId(event_id);
    const signIn = this.#host.kept.get<SignIn>("sign-in");
    if (!event || !eventId || !signIn || !this.#first(eventId)) return;
    const at = typeof event_time === "number" ? event_time * 1000 : 0;
    // An older installation's end says nothing about this one. Slack counts in seconds.
    const current = at + 1000 > signIn.at;
    if (event.type === "app_uninstalled") return void (current && this.#over("app-removed"));
    if (event.type === "tokens_revoked") {
      const bots = record(event.tokens)?.bot;
      if (current && Array.isArray(bots) && bots.includes(signIn.botUserId))
        this.#over("sign-in-ended");
      return;
    }
    const channel = stableId(event.channel);
    const user = stableId(event.user);
    if (!channel || !user || user === signIn.botUserId) return;
    const outside = is_ext_shared_channel === true || event.is_ext_shared_channel === true;
    if (event.type === "agent_session_stopped") {
      const thread = stableId(event.thread_ts);
      const link = this.#linkAt(channel, user, channel.startsWith("D"));
      if (!thread || !link) return;
      return this.#host.background(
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
      (event.subtype !== undefined && event.subtype !== "file_share") ||
      event.bot_id !== undefined ||
      event.app_id !== undefined ||
      event.edited !== undefined ||
      typeof event.text !== "string"
    )
      return;
    const ts = stableId(event.ts);
    // Slack may send one message both as a mention and as a direct message.
    if (!ts || !this.#first(`${channel}-${ts}`)) return;
    const thread = stableId(event.thread_ts) ?? ts;
    if (thread !== ts) this.#answered(channel, thread);
    const spot: Spot = {
      channel,
      user,
      audience: direct ? "private" : "shared",
      ...((direct || thread !== ts) && { thread }),
    };
    const link = this.#linkAt(channel, user, direct);
    if (!link) return this.#host.background(this.#stranger(spot, ts));
    this.#host.background(
      this.#deliver(link, spot, outside, {
        eventId,
        sentAt: Number(ts) * 1000 || at,
        threadId: thread,
        kind: "message",
        text: event.text,
        files: slackFiles(event.files),
      }),
    );
  }

  /** The person's link in this place. Their private conversation goes by their own id. */
  #linkAt(channel: string, user: string, direct: boolean): Link | undefined {
    const { kept } = this.#host;
    const name = linkKey(direct ? user : channel, user);
    const link = kept.get<Link>(name);
    if (link && direct && link.channelId !== channel) {
      const known = { ...link, channelId: channel };
      kept.put(name, known);
      return known;
    }
    return link;
  }

  /** Someone with no link here: the first mention of a link being made, or one fixed line an hour. */
  async #stranger(spot: Spot, ts: string): Promise<void> {
    const { kept } = this.#host;
    const now = this.#parts.now();
    const hold = kept
      .list<Hold>("hold:")
      .find(([, one]) => one.senderId === spot.user && one.until > now);
    if (hold && spot.audience === "shared") {
      const [name, held] = hold;
      if (held.shared === undefined) {
        kept.put(name, { ...held, shared: spot.channel } satisfies Hold);
        const { workspaceId } = kept.get<SignIn>("sign-in")!;
        await this.#parts
          .engine(held.engineId)
          .placeSeen(
            name.slice("hold:".length),
            this.#place(workspaceId, spot.channel, spot.user, "shared"),
            Number(ts) * 1000 || now,
          )
          .catch(() => {});
        return this.#say(spot, LINES.chosen());
      }
      return this.#say(
        spot,
        held.shared === spot.channel ? LINES.chosen() : LINES.chosenElsewhere(),
      );
    }
    const told = `told:${digest(`${this.#id} ${spot.user}`)}`;
    const before = kept.get<{ at: number }>(told);
    if (before && before.at + TOLD_MS > now) return;
    kept.put(told, { at: now });
    this.#wake(now + TOLD_MS);
    await this.#say(spot, LINES.notLinked());
  }

  async slackAction(payload: unknown): Promise<void> {
    const action = record(payload);
    const user = stableId(record(action?.user)?.id);
    const channel = stableId(record(action?.channel)?.id);
    const signIn = this.#host.kept.get<SignIn>("sign-in");
    const response = responseUrl(action?.response_url);
    if (!action || !user || !channel || !signIn || !response) return;
    const now = this.#parts.now();
    if (action.type === "message_action" && action.callback_id === ASK_CALLBACK) {
      const message = record(action.message);
      const ts = stableId(message?.ts);
      const trigger = action.trigger_id;
      if (!message || !ts || typeof trigger !== "string") return;
      const eventId = `ask-${digest(trigger)}`;
      if (!this.#first(eventId)) return;
      const direct = channel.startsWith("D");
      const spot: Spot = { channel, user, audience: "private", response };
      // The link of that place, or else the person's private one: the answer is theirs alone.
      const link = this.#linkAt(channel, user, direct) ?? this.#linkAt(user, user, false);
      if (!link) return this.#host.background(this.#stranger(spot, ts));
      return this.#host.background(
        this.#deliver(link, spot, false, {
          eventId,
          sentAt: now,
          threadId: stableId(message.thread_ts) ?? ts,
          reply: { token: response, until: now + RESPONSE_MS },
          kind: "ask",
          text: typeof message.text === "string" ? message.text : "",
          files: slackFiles(message.files),
          own: message.user === user && message.bot_id === undefined,
          question: "",
        }),
      );
    }
    if (action.type !== "block_actions" || !Array.isArray(action.actions)) return;
    const pressed = record(action.actions[0]);
    const [linkId, card] = typeof pressed?.value === "string" ? pressed.value.split(" ") : [];
    const press = pressed?.action_id;
    const link = this.#linkAt(channel, user, channel.startsWith("D"));
    // Shown to the linked person alone; anyone else's press counts for nothing.
    if (!link || link.linkId !== linkId || !card || (press !== "post" && press !== "dont")) return;
    const pressId = `press-${digest(`${card} ${String(pressed?.action_ts)} ${press}`)}`;
    if (!this.#first(pressId)) return;
    const container = record(action.container);
    const thread = stableId(container?.thread_ts);
    this.#cards.set(card, { response, until: now + RESPONSE_MS });
    const spot: Spot = {
      channel,
      user,
      audience: link.audience,
      response,
      ...(thread && { thread }),
    };
    this.#host.background(
      this.#deliver(link, spot, false, {
        eventId: pressId,
        sentAt: now,
        threadId: thread ?? "",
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
        | { kind: "press"; card: string; press: "post" | "dont" }
        | { kind: "stop" }
      ),
  ): Promise<void> {
    const bot = link.face.name;
    const works = what.kind === "message" || what.kind === "ask";
    if (!this.#events(link.linkId)) return this.#say(spot, LINES.busy(bot), link);
    if ("text" in what && utf8Length(what.text) > CHAT_TEXT_MAX_BYTES)
      return this.#say(spot, LINES.refused(bot), link);
    const { workspaceId } = this.#host.kept.get<SignIn>("sign-in") ?? {};
    if (workspaceId === undefined) return;
    const audience = outside ? "shared" : spot.response && works ? "private" : link.audience;
    const place = this.#place(workspaceId, link.placeId, link.senderId, audience);
    const answer: Promise<Delivered> = this.#parts
      .engine(link.engineId)
      .deliver({ ...place, t: "event", linkId: link.linkId, ...what } as ChatDelivery)
      .catch(() => "away" as const);
    const quick = await Promise.race([answer, wait(QUICK_MS).then(() => null)]);
    const thread = "threadId" in what ? what.threadId : "";
    const lane = `${link.linkId} ${thread}`;
    // Later calls of this thread wait for the sign, and the sign waits for none of them.
    const sign =
      works && (quick === null || quick === "running")
        ? this.#join(lane, this.#showWorking(link, spot, thread))
        : null;
    const result = quick ?? (await answer);
    if (result === "not-linked") {
      // The engine's own room says it is over, so it is.
      const name = linkKey(link.placeId, link.senderId);
      if (this.#host.kept.get<Link>(name)?.linkId === link.linkId) this.#host.kept.delete(name);
      this.#host.background(this.#leaveLater(this.#say(spot, LINES.gone(bot), link)));
      return;
    }
    if (result === "running") return void (await sign);
    if (sign && (await sign) === "status") await this.#status(link, spot.channel, thread, "active");
    // A repeat had its sign the first time.
    if (result === "duplicate" && works) return;
    if (what.kind === "stop") {
      if (result !== "away" && result !== "silent") return;
      // Nobody is there to end the working line.
      await this.#status(link, spot.channel, thread, "active");
    }
    const line = {
      waiting: LINES.waiting,
      refused: LINES.refused,
      full: LINES.busy,
      gone: LINES.gone,
      away: LINES.unreachable,
      silent: LINES.unreachable,
      duplicate: LINES.settled,
    }[result];
    if (result === "waiting") return this.#showWaiting(link, spot, thread);
    await this.#say(spot, line(bot), link);
  }
  async #leaveLater(first: Promise<void>): Promise<void> {
    await first;
    await this.#leave();
  }

  // --- Signs and lines -------------------------------------------------------------------------

  /** Slack's own working line with Stop, or the service's line where Slack doesn't take it. */
  async #showWorking(link: Link, spot: Spot, thread: string): Promise<"status" | "line"> {
    if (spot.response === undefined) {
      const answer = await this.#status(link, spot.channel, thread, "processing", STATUS_MS);
      if (answer.ok) return "status";
    }
    await this.#say(spot, LINES.working(link.face.name), link);
    return "line";
  }
  #status(
    link: Link,
    channel: string,
    thread: string,
    status: "processing" | "active",
    timeoutMs?: number,
  ): Promise<SlackAnswer> {
    return this.#call(
      "agents.sessions.setStatus",
      { channel_id: channel, thread_ts: thread, status, ...dressed(link.face) },
      timeoutMs,
    );
  }
  /** Waiting shows nothing in Slack's own line, so it is one of ours, gone once it is settled. */
  async #showWaiting(link: Link, spot: Spot, thread: string): Promise<void> {
    const answer = await this.#line(spot, LINES.waiting(link.face.name), link);
    const ts = answer.ok && spot.audience === "private" ? stableId(answer.value.ts) : null;
    const channel = answer.ok ? stableId(answer.value.channel) : null;
    if (!ts || !channel) return;
    this.#host.kept.put(`waiting:${link.linkId}:${thread}`, { at: this.#parts.now(), channel, ts });
    this.#wake(this.#parts.now() + KEEP_MS);
  }
  async #clearWaiting(link: Link, thread: string): Promise<void> {
    const name = `waiting:${link.linkId}:${thread}`;
    const line = this.#host.kept.get<{ channel: string; ts: string }>(name);
    if (!line) return;
    this.#host.kept.delete(name);
    await this.#call("chat.delete", { channel: line.channel, ts: line.ts });
  }

  /** One fixed line for this person, tried once. In a channel nobody else sees it. */
  async #say(spot: Spot, line: string, link?: Link): Promise<void> {
    await this.#line(spot, line, link);
  }
  #line(spot: Spot, line: string, link?: Link): Promise<SlackAnswer> {
    if (spot.response !== undefined)
      return this.#respond(spot.response, { text: plain(line), replace_original: false });
    const body = {
      channel: spot.channel,
      text: plain(line),
      ...(spot.thread !== undefined && { thread_ts: spot.thread }),
      ...QUIET,
      ...(link && dressed(link.face)),
    };
    return spot.audience === "private"
      ? this.#call("chat.postMessage", body)
      : this.#call("chat.postEphemeral", { ...body, user: spot.user });
  }

  /** An answer at the address Slack gave for one press or one "Ask": seen by that person alone. */
  async #respond(address: string, body: Record<string, unknown>): Promise<SlackAnswer> {
    try {
      const response = await this.#parts.fetch(address, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ response_type: "ephemeral", ...QUIET, ...body }),
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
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

  // --- Out -------------------------------------------------------------------------------------

  #join<T>(lane: string, work: Promise<T>): Promise<T> {
    const both = Promise.allSettled([this.#lanes.get(lane), work]);
    this.#lanes.set(lane, both);
    void both.then(() => this.#lanes.get(lane) === both && this.#lanes.delete(lane));
    return work;
  }
  #queue<T>(lane: string, work: () => Promise<T>): Promise<T> {
    const before = this.#lanes.get(lane) ?? Promise.resolve();
    return this.#join(lane, before.then(work));
  }

  async send(engineId: string, send: ChatSend): Promise<ChatSendOutcome> {
    const link = this.#find(engineId, send.linkId);
    if (!link) return { outcome: "failed", why: "not-linked" };
    return this.#queue(`${link.linkId} ${send.threadId}`, () => this.#post(link, send));
  }

  async #post(link: Link, send: ChatSend): Promise<ChatSendOutcome> {
    const { what, threadId } = send;
    // The link may have ended while this waited its turn.
    if (!this.#find(link.engineId, link.linkId)) return { outcome: "failed", why: "not-linked" };
    const thread = stableId(threadId);
    const response = send.reply === undefined ? undefined : responseUrl(send.reply);
    if (response === null) return { outcome: "failed", why: "refused" };
    const channel = link.audience === "private" ? (link.channelId ?? link.placeId) : link.placeId;
    const look = { ...QUIET, ...dressed(link.face) };
    const inThread = thread !== null && { thread_ts: thread };
    switch (what.as) {
      case "status": {
        if (!thread) return { outcome: "failed", why: "refused" };
        const { status } = what;
        if (response !== undefined) return { outcome: "posted" };
        const spot: Spot = {
          channel,
          user: link.senderId,
          audience: link.audience,
          ...((link.audience === "private" || this.#hasAnswer(channel, thread)) && { thread }),
        };
        if (status !== "waiting") await this.#clearWaiting(link, thread);
        const answer = await this.#status(
          link,
          channel,
          thread,
          status === "working" ? "processing" : "active",
        );
        if (status === "waiting") await this.#showWaiting(link, spot, thread);
        return outcome(answer);
      }
      case "post": {
        if (typeof what.text !== "string" || what.text.trim() === "")
          return { outcome: "failed", why: "refused" };
        if (tooLong(what.text)) return { outcome: "failed", why: "too-long" };
        const text = toSlackText(what.text);
        if (response !== undefined)
          return outcome(await this.#respond(response, { text, replace_original: false }));
        const answer = await this.#once(() =>
          this.#call("chat.postMessage", { channel, text, ...inThread, ...look }),
        );
        if (answer.ok !== false && thread) this.#answered(channel, thread);
        return outcome(answer);
      }
      case "card": {
        // In the private conversation nobody else reads, so there is nothing to ask.
        if (link.audience === "private" || !cardId(what.card) || typeof what.text !== "string")
          return { outcome: "failed", why: "refused" };
        if (tooLong(what.text)) return { outcome: "failed", why: "too-long" };
        const seen = thread !== null && this.#hasAnswer(channel, thread);
        const note = typeof what.note === "string" ? what.note.slice(0, 500) : "";
        return outcome(
          await this.#once(() =>
            this.#call("chat.postEphemeral", {
              channel,
              user: link.senderId,
              text: toSlackText(what.text),
              attachments: [{ blocks: cardBlocks(link.linkId, what.card, note) }],
              ...(seen && inThread),
              ...look,
            }),
          ),
        );
      }
      case "card-gone": {
        const card = this.#cards.get(what.card);
        this.#cards.delete(what.card);
        // Slack lets only a press take away what one person alone sees.
        if (!card || card.until <= this.#parts.now()) return { outcome: "failed", why: "too-late" };
        return outcome(await this.#respond(card.response, { delete_original: true }));
      }
      default:
        return { outcome: "failed", why: "refused" };
    }
  }

  /** Once more only where Slack said that it took nothing, and only while there is time. */
  async #once(call: () => Promise<SlackAnswer>): Promise<SlackAnswer> {
    const first = await call();
    if (first.ok !== false || first.why !== "slow-down" || first.retryAfterMs === undefined)
      return first;
    if (first.retryAfterMs > MAX_WAIT_MS) return first;
    await wait(first.retryAfterMs);
    return call();
  }

  /** A thread with a reply is one people look into. */
  #answered(channel: string, thread: string): void {
    this.#host.kept.put(`thread:${channel}:${thread}`, { at: this.#parts.now() });
    this.#wake(this.#parts.now() + KEEP_MS);
  }
  #hasAnswer(channel: string, thread: string): boolean {
    return this.#host.kept.get(`thread:${channel}:${thread}`) !== undefined;
  }

  // --- What goes in time -------------------------------------------------------------------------

  #wake(time: number): void {
    const { kept } = this.#host;
    const planned = kept.get<number>("wake");
    if (planned !== undefined && planned > this.#parts.now() && planned <= time) return;
    kept.put("wake", time);
    kept.wakeAt(time);
  }

  async wake(): Promise<void> {
    const { kept } = this.#host;
    const now = this.#parts.now();
    kept.delete("wake");
    let next = Infinity;
    for (const [prefix, keep] of [
      ["seen:", KEEP_MS],
      ["thread:", KEEP_MS],
      ["waiting:", KEEP_MS],
      ["told:", TOLD_MS],
    ] as const)
      for (const [name, { at }] of kept.list<{ at: number }>(prefix))
        if (at + keep <= now) kept.delete(name);
        else next = Math.min(next, at + keep);
    next = Math.max(next, now + 5 * MINUTE);
    for (const [name, { until }] of kept.list<Hold>("hold:"))
      if (until <= now) kept.delete(name);
      else next = Math.min(next, until);
    if (next < Infinity) this.#wake(Math.max(next, now + 1_000));
    await this.#leave();
  }
}

/** The longest Slack may ask to wait before the one second try. */
const MAX_WAIT_MS = 10_000;
/** No link previews, and no name in the text becomes a mention. */
const QUIET = { unfurl_links: false, unfurl_media: false, link_names: false, parse: "none" };

const outcome = (answer: SlackAnswer): ChatSendOutcome =>
  answer.ok
    ? { outcome: "posted" }
    : answer.ok === false
      ? { outcome: "failed", why: answer.why }
      : { outcome: "uncertain" };

const cardId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);

function cardBlocks(linkId: string, card: string, note: string) {
  const button = (press: "post" | "dont", style?: "primary") => ({
    type: "button",
    action_id: press,
    value: `${linkId} ${card}`,
    text: { type: "plain_text", text: LINES[press]() },
    ...(style && { style }),
  });
  return [
    {
      type: "context",
      elements: [{ type: "plain_text", text: `${LINES.onlyYou()}${note && ` ${note}`}` }],
    },
    { type: "actions", elements: [button("post", "primary"), button("dont")] },
  ];
}

/** Slack's own address for an answer, or null for any other. */
function responseUrl(value: unknown): string | null {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url?.origin === "https://hooks.slack.com" ? url.href : null;
}

function slackFiles(value: unknown): ChatServiceFile[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, CHAT_FILES_MAX).flatMap((one) => {
    const file = record(one);
    const id = stableId(file?.id);
    if (!file || !id || typeof file.size !== "number") return [];
    const { name, mimetype, size } = file;
    return [
      {
        id,
        name: typeof name === "string" ? name.slice(0, 255) : "",
        type: typeof mimetype === "string" ? mimetype.slice(0, 127) : "",
        size,
      },
    ];
  });
}
