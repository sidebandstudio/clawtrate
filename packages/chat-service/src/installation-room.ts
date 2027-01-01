// What every installation's room does alike: which place belongs to which link, what is held for a
// link being made, what already came, and the order of one thread's calls. It keeps ids alone. A
// message, a file, a name of a person or a channel and an answer address live in memory for as
// long as one call takes.
import type {
  ChatDelivery,
  ChatEnded,
  ChatFace,
  ChatPress,
  ChatSend,
  ChatSendOutcome,
  ChatServiceName,
  ChatServicePlace,
} from "@clawtrate/core";
import { begins, DAY, ENDED, KEEP_MS, MINUTE, minuteLimit, settles, sweep } from "./room.ts";
import type {
  ChatRemoved,
  Delivered,
  FileSource,
  HeldRun,
  InstallationPort,
  Parts,
  RoomHost,
  Run,
} from "./room.ts";
import type { CallAnswer } from "./slack.ts";
import { FAILED, LINES } from "./words.ts";

export const EVENTS_A_MINUTE = 30;
/**
 * What one person may send in a day. The host gives all of them together 100,000 written rows, and
 * one message with ten files costs about sixty: nobody can use up more than a fifth.
 */
export const EVENTS_A_DAY = 300;
/** The longest a service may ask to wait before the one second try. */
const MAX_WAIT_MS = 10_000;
/** How long someone who read why nothing runs doesn't read it again. */
export const TOLD_MS = 60 * MINUTE;

export interface Link {
  linkId: string;
  engineId: string;
  senderId: string;
  /** The person's id for their private conversation. */
  placeId: string;
  workspaceId: string;
  audience: "private" | "shared";
  /** Slack's id of the private conversation, known from its first message. */
  channelId?: string;
  /** Someone of another company was seen there: nothing said there is private any more. */
  outside?: boolean;
  /** Its person lets the bot read this channel, and Slack was asked. A new link starts without. */
  reads?: true;
  face: ChatFace;
  at: number;
}
export interface Hold {
  engineId: string;
  senderId: string;
  workspaceId: string;
  until: number;
  /** When they signed in for it. */
  at?: number;
  /** Their own link that proved who they are, when they didn't sign in again. */
  through?: string;
  /** It keeps the sign-in while Read channel is turned on, and chooses no place. */
  reads?: true;
  /** Where the person first mentioned the app while linking. */
  shared?: { placeId: string; workspaceId: string; at: number };
}
/** Where the sign of something that runs stands: in its thread, or at its own address alone. */
export interface Sign {
  threadId: string;
  eventId?: string;
  reply?: string;
}
/** A link that is over here, until its engine's room has that. */
interface Gone {
  why: ChatEnded;
  at: number;
  /** How often its engine's room was told, and when it is again. */
  tries: number;
  next: number;
}
interface Day {
  at: number;
  count: number;
  /** When they last read that theirs is used up, and that everybody's is. */
  over?: number;
  full?: number;
}

const linkKey = (placeId: string, senderId: string) => `link:${placeId}:${senderId}`;
const goneKey = (engineId: string, linkId: string) => `gone:${engineId}:${linkId}`;
export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export abstract class InstallationRoom implements InstallationPort {
  protected abstract readonly service: ChatServiceName;
  protected readonly id: string;
  protected readonly parts: Parts;
  protected readonly host: RoomHost;
  protected readonly events: (key?: string) => boolean;
  /** The calls of one thread go one after the other; another thread's don't wait for them. */
  readonly #lanes = new Map<string, Promise<unknown>>();
  /** Where each link was last found: a workspace may have many, and each call looks for one. */
  readonly #names = new Map<string, string>();
  /** The address each message is answered at, for an engine that stopped and lost its own. */
  readonly #addresses = new Map<string, { token: string; until: number }>();
  /** Links that moved, until their engine's room has that and says what still waited there. */
  readonly #moved = new Map<string, Link>();

  constructor(id: string, parts: Parts, host: RoomHost) {
    this.id = id;
    this.parts = parts;
    this.host = host;
    this.events = minuteLimit(EVENTS_A_MINUTE, parts.now);
  }

  abstract install(
    given: Parameters<InstallationPort["install"]>[0],
  ): Promise<ChatServicePlace | null>;
  protected abstract post(link: Link, send: ChatSend): Promise<ChatSendOutcome>;
  abstract fileSource(engineId: string, linkId: string, fileId: string): Promise<FileSource | null>;
  /**
   * Called when a link or a request went: the last one takes the sign-in with it. Says the workspace
   * while its service hasn't confirmed that. With `waits` that engine hears once it has.
   */
  protected async leave(_engineId?: string, _waits = false): Promise<string | null> {
    return null;
  }
  /**
   * Called when a link was ended from Clawtrate, before `leave`, with the signs of what still ran.
   * `replaced`: another one took its place.
   */
  protected unlinked(_link: Link, _signs: Sign[], _replaced = false): void {}
  protected abstract showAway(link: Link, sign: Sign): Promise<void>;
  protected abstract showHeld(link: Link, sign: Sign, now: Delivered): Promise<void>;
  /** False when there is no sign-in to link with. */
  protected ready(): boolean {
    return true;
  }

  // One service's own; the other one has nothing to say to it.
  async slackEvent(..._: Parameters<InstallationPort["slackEvent"]>): Promise<void> {}
  async slackAction(
    ..._: Parameters<InstallationPort["slackAction"]>
  ): ReturnType<InstallationPort["slackAction"]> {}
  async fileTarget(
    ..._: Parameters<InstallationPort["fileTarget"]>
  ): Promise<null | { url: string; id: string }> {
    return null;
  }
  async fileArrived(..._: Parameters<InstallationPort["fileArrived"]>): Promise<boolean> {
    return false;
  }
  async discordInteraction(
    ..._: Parameters<InstallationPort["discordInteraction"]>
  ): Promise<object | null> {
    return null;
  }
  async discordHeard(..._: Parameters<InstallationPort["discordHeard"]>): Promise<void> {}
  async discordDeleted(..._: Parameters<InstallationPort["discordDeleted"]>): Promise<void> {}
  async heardFile(
    ..._: Parameters<InstallationPort["heardFile"]>
  ): ReturnType<InstallationPort["heardFile"]> {
    return null;
  }
  async heardFileSent(..._: Parameters<InstallationPort["heardFileSent"]>): Promise<void> {}
  async discordFile(
    ..._: Parameters<InstallationPort["discordFile"]>
  ): Promise<null | { url: string; payload: string }> {
    return null;
  }
  async removed(_: number): Promise<void> {}
  async readOn(..._: Parameters<InstallationPort["readOn"]>): Promise<string | false | null> {
    return null;
  }
  async readOff(..._: Parameters<InstallationPort["readOff"]>): Promise<void> {}
  async read(..._: Parameters<InstallationPort["read"]>): ReturnType<InstallationPort["read"]> {
    return { messages: null, why: "off" };
  }

  protected place(
    workspaceId: string,
    placeId: string,
    senderId: string,
    audience: "private" | "shared",
  ): ChatServicePlace {
    const { service } = this;
    return { service, installationId: this.id, workspaceId, placeId, senderId, audience };
  }

  /** Someone whose own conversation is linked here needs no new sign-in for another place. */
  async hold(given: Parameters<InstallationPort["hold"]>[0]): Promise<boolean> {
    const { engineId, linkId, request, until } = given;
    const link = this.find(engineId, linkId);
    if (link?.audience !== "private" || link.placeId !== link.senderId || !this.ready())
      return false;
    const { senderId, workspaceId } = link;
    this.keepHold(request, { engineId, senderId, workspaceId, until, through: linkId });
    return true;
  }
  /**
   * In the place of an older one of theirs from the same engine, which was given up. One for Read
   * channel takes the place of none: Slack may answer for it once they are linking something else.
   */
  protected keepHold(request: string, hold: Hold): void {
    const { kept } = this.host;
    for (const [name, { engineId, senderId }] of hold.reads ? [] : kept.list<Hold>("hold:"))
      if (engineId === hold.engineId && senderId === hold.senderId) kept.delete(name);
    kept.put(`hold:${request}`, hold);
    this.plan(hold.until);
  }
  /** What this link proved is over with it. */
  #unhold({ engineId, linkId }: Link): void {
    const { kept } = this.host;
    for (const [name, hold] of kept.list<Hold>("hold:"))
      if (hold.through === linkId && hold.engineId === engineId) kept.delete(name);
  }

  async link(given: Parameters<InstallationPort["link"]>[0]): ReturnType<InstallationPort["link"]> {
    const { linkId, engineId, request, placeId, face, instead, keeps } = given;
    const { kept } = this.host;
    const hold = kept.get<Hold>(`hold:${request}`);
    if (!this.ready() || hold?.engineId !== engineId) return false;
    const { senderId, shared } = hold;
    if (placeId !== senderId && placeId !== shared?.placeId) return false;
    const name = linkKey(placeId, senderId);
    const before = kept.get<Link>(name);
    if (keeps) {
      // Its engine alone changes the bot: until then the one before answers, under its own name.
      if (before?.linkId !== linkId || before.engineId !== engineId) return false;
      kept.delete(`hold:${request}`);
      return true;
    }
    if (before && before.engineId !== engineId && !instead) return "elsewhere";
    kept.put(name, {
      linkId,
      engineId,
      senderId,
      placeId,
      workspaceId: placeId === senderId ? hold.workspaceId : shared!.workspaceId,
      audience: placeId === senderId ? "private" : "shared",
      ...(before?.channelId !== undefined && { channelId: before.channelId }),
      face,
      at: this.parts.now(),
    } satisfies Link);
    kept.delete(`hold:${request}`);
    if (before && before.linkId !== linkId) {
      this.#unhold(before);
      this.tellEnded(before, "moved");
      this.unlinked(before, [], true);
      // What the one before it showed there is over too.
      await this.leave();
    }
    return true;
  }

  async face(engineId: string, linkId: string, face: ChatFace): Promise<boolean> {
    const found = this.find(engineId, linkId);
    if (!found) return false;
    this.host.kept.put(linkKey(found.placeId, found.senderId), { ...found, face });
    return true;
  }

  async gone(engineId: string, linkId: string): Promise<{ why?: ChatEnded } | null> {
    if (this.ready() && this.find(engineId, linkId)) return null;
    const why = this.host.kept.get<Gone>(goneKey(engineId, linkId))?.why;
    return why === undefined ? {} : { why };
  }

  async end(engineId: string, linkId: string, runs: Run[]): Promise<{ revoking: string } | null> {
    const found = this.find(engineId, linkId);
    if (found) {
      this.host.kept.delete(linkKey(found.placeId, found.senderId));
      this.#unhold(found);
      this.unlinked(
        found,
        runs.flatMap((run) => this.#signOf(run) ?? []),
      );
      this.#forgetLink(found);
    }
    const revoking = await this.leave(engineId, true);
    return revoking === null ? null : { revoking };
  }
  async release(engineId: string, request: string): Promise<void> {
    if (this.host.kept.get<Hold>(`hold:${request}`)?.engineId === engineId)
      this.host.kept.delete(`hold:${request}`);
    await this.leave(engineId);
  }

  protected find(engineId: string, linkId: string): Link | undefined {
    const { kept } = this.host;
    const own = (link?: Link) => link?.linkId === linkId && link.engineId === engineId;
    const id = `${engineId} ${linkId}`;
    const known = this.#names.get(id);
    const link = known === undefined ? undefined : kept.get<Link>(known);
    if (own(link)) return link;
    const found = kept.list<Link>("link:").find(([, one]) => own(one));
    if (found) this.#names.set(id, found[0]);
    else this.#names.delete(id);
    return found?.[1];
  }
  /** The person's link in this place. Their private conversation goes by their own id. */
  protected at(placeId: string, senderId: string): Link | undefined {
    return this.host.kept.get<Link>(linkKey(placeId, senderId));
  }
  protected keepLink(link: Link): void {
    this.host.kept.put(linkKey(link.placeId, link.senderId), link);
  }
  /** The engine's own room says this link is over, so it is. */
  protected drop(link: Link): void {
    const name = linkKey(link.placeId, link.senderId);
    if (this.host.kept.get<Link>(name)?.linkId !== link.linkId) return;
    this.host.kept.delete(name);
    this.#unhold(link);
    this.#forgetLink(link);
  }

  /**
   * Every link here ends, at its engine too. Of a removal that is told late only what there was by
   * then: a later sign-in has nothing to do with it.
   */
  protected endAll(why: ChatEnded, by = Infinity): void {
    const { kept } = this.host;
    const over = new Set<string>();
    for (const [name, link] of kept.list<Link>("link:")) {
      if (link.at > by) continue;
      kept.delete(name);
      over.add(`${link.engineId} ${link.linkId}`);
      this.tellEnded(link, why);
    }
    // One without a sign-in of its own goes with the link that it goes by.
    for (const [name, { at = Infinity, engineId, through }] of kept.list<Hold>("hold:"))
      if (at <= by || over.has(`${engineId} ${through}`)) kept.delete(name);
  }
  protected tellEnded(link: Link, why: ChatEnded): void {
    const at = this.parts.now();
    const name = goneKey(link.engineId, link.linkId);
    if (why === "moved") this.#moved.set(name, link);
    this.host.background(
      this.#tellGone(
        name,
        { why, at, tries: 0 },
        {
          ...this.place(link.workspaceId, link.placeId, link.senderId, link.audience),
          t: "event",
          linkId: link.linkId,
          eventId: `${ENDED}${at}`,
          sentAt: at,
          threadId: "",
          kind: "removed",
          why,
        },
      ).finally(() => this.#forgetLink(link)),
    );
  }
  /**
   * Kept until that engine's room has it, and tried again in a while, for a day at most. What is
   * kept names no person and no place.
   */
  async #tellGone(
    name: string,
    { at, tries, why }: Omit<Gone, "next">,
    removed?: ChatRemoved,
  ): Promise<void> {
    const { kept } = this.host;
    const next = Math.min(this.parts.now() + (tries + 1) * MINUTE, at + KEEP_MS);
    kept.put(name, { why, at, tries: tries + 1, next } satisfies Gone);
    this.plan(next);
    const [, engineId, linkId] = name.split(":") as [string, string, string];
    let held: HeldRun[];
    try {
      held = await this.parts.engine(engineId).ended(removed ?? { linkId, why });
    } catch {
      return;
    }
    kept.delete(name);
    const moved = this.#moved.get(name);
    this.#moved.delete(name);
    // What waited for its computer has an end there too, though another bot is there now.
    if (moved && held.length > 0)
      this.unlinked(
        moved,
        held.flatMap((run) => this.#signOf(run) ?? []),
        true,
      );
  }
  #tellGoneAgain(now: number): void {
    const { kept } = this.host;
    for (const [name, gone] of kept.list<Gone>("gone:"))
      if (gone.at + KEEP_MS <= now) {
        kept.delete(name);
        this.#moved.delete(name);
      } else if (gone.next > now) this.plan(gone.next);
      else this.host.background(this.#tellGone(name, gone));
  }

  /** The request this person is in the middle of, if any: the newest, as engines don't know of each other. */
  protected holding(senderId: string): [request: string, hold: Hold] | undefined {
    const now = this.parts.now();
    const found = this.host.kept
      .list<Hold>("hold:")
      .filter(([, one]) => one.senderId === senderId && one.until > now && !one.reads)
      .toSorted(([, a], [, b]) => b.until - a.until)[0];
    return found && [found[0].slice("hold:".length), found[1]];
  }
  /**
   * Fixes the shared place of a request, once. False when another one was first: the engine hears
   * that there was a later one, and not which.
   */
  protected async choose(
    [request, hold]: [string, Hold],
    placeId: string,
    workspaceId: string,
    at: number,
    name = "",
  ): Promise<boolean> {
    const first = hold.shared ?? { placeId, workspaceId, at };
    const later = first.placeId !== placeId;
    if (!hold.shared)
      this.host.kept.put(`hold:${request}`, { ...hold, shared: first } satisfies Hold);
    else if (!later) return true;
    const place = this.place(first.workspaceId, first.placeId, hold.senderId, "shared");
    await this.parts
      .engine(hold.engineId)
      .placeSeen(request, place, first.at, later, later ? "" : name)
      .catch(() => {});
    return !later;
  }

  /** True the first time. Written down before anything is done with it, for a day. */
  protected first(id: string): boolean {
    const { kept } = this.host;
    if (kept.get(`seen:${id}`) !== undefined) return false;
    kept.put(`seen:${id}`, { at: this.parts.now() });
    this.plan(this.parts.now() + KEEP_MS);
    return true;
  }
  /**
   * Counts one thing this person sent. In the store, since a room that rests forgets. What came
   * before isn't counted again, and nothing is written once their day is used up, or everybody's
   * (`full`).
   */
  protected taken(user: string, id: string, full = false): "new" | "before" | "over" | "full" {
    const { kept } = this.host;
    if (kept.get(`seen:${id}`) !== undefined) return "before";
    if (full) return "full";
    const day = this.#day(user);
    if (day.count >= EVENTS_A_DAY) return "over";
    kept.put(`day:${user}`, { ...day, count: day.count + 1 } satisfies Day);
    this.plan(day.at + DAY);
    this.first(id);
    return "new";
  }
  #day(user: string): Day {
    const now = this.parts.now();
    const day = this.host.kept.get<Day>(`day:${user}`);
    return day && now - day.at < DAY ? day : { at: now, count: 0 };
  }
  /** True once an hour: the person is to read that their day is used up, or everybody's. */
  protected tellUsedUp(user: string, whose: "over" | "full"): boolean {
    const day = this.#day(user);
    const now = this.parts.now();
    if (now - (day[whose] ?? -Infinity) < TOLD_MS) return false;
    this.host.kept.put(`day:${user}`, { ...day, [whose]: now } satisfies Day);
    this.plan(day.at + DAY);
    return true;
  }
  #expireAddresses(now: number): void {
    for (const [event, { until }] of this.#addresses)
      if (until <= now) this.#addresses.delete(event);
  }

  #finishAddress({ linkId, eventId }: Pick<Run, "linkId" | "eventId">, result: Delivered): void {
    if (
      this.service === "discord" &&
      result !== "running" &&
      result !== "waiting" &&
      result !== "held"
    )
      this.#addresses.delete(`${linkId} ${eventId}`);
  }

  #forgetLink(link: Link): void {
    if (this.service !== "discord") return;
    for (const event of this.#addresses.keys())
      if (event.startsWith(`${link.linkId} `)) this.#addresses.delete(event);
  }

  protected hand(engineId: string, delivery: ChatDelivery): Promise<Delivered> {
    const { eventId, linkId, reply } = delivery;
    this.#expireAddresses(this.parts.now());
    const addressed = reply && begins(delivery);
    if (addressed) this.#addresses.set(`${linkId} ${eventId}`, reply);
    let twice = false;
    const answer = this.parts
      .engine(engineId)
      .deliver(delivery)
      // It may have got there all the same. Of a press on a card nothing is said then, as it may
      // still count, and the card stands to be pressed again.
      .catch((): Delivered | Promise<Delivered> => {
        if (settles(delivery)) return "running";
        if (delivery.kind !== "message" && delivery.kind !== "ask") return "away";
        // The link may have ended meanwhile, and its engine's room not know that yet.
        if (!this.find(engineId, linkId)) return "not-linked";
        // The engine takes a question by its id, once.
        twice = true;
        return this.parts
          .engine(engineId)
          .deliver(delivery)
          .catch(() => "away" as const);
      });
    if (!addressed || this.service !== "discord") return answer;
    return answer.then((result) => {
      // Handed over twice, it may be running since the first time.
      if (!twice || result !== "duplicate") this.#finishAddress(delivery, result);
      return result;
    });
  }

  /** Later calls of this lane wait for `work`, which waits for none of them. */
  protected join<T>(lane: string, work: Promise<T>): Promise<T> {
    const both = Promise.allSettled([this.#lanes.get(lane), work]);
    this.#lanes.set(lane, both);
    void both.then(() => this.#lanes.get(lane) === both && this.#lanes.delete(lane));
    return work;
  }
  async send(engineId: string, given: ChatSend): Promise<ChatSendOutcome> {
    const send = this.#addressed(given);
    if (!send) return { outcome: "failed", why: "too-late" };
    const link = this.find(engineId, send.linkId);
    if (!link) return { outcome: "failed", why: "not-linked" };
    return this.turn(`${link.linkId} ${send.threadId}`, async () => {
      // It may have ended, or have a new face, since this began to wait its turn.
      const now = this.find(engineId, send.linkId);
      return now ? this.post(now, send) : { outcome: "failed", why: "not-linked" };
    });
  }
  async away(engineId: string, run: Run): Promise<void> {
    await this.turn(`${run.linkId} ${run.threadId}`, async () => {
      const link = this.find(engineId, run.linkId);
      const sign = this.#signOf(run);
      if (link && sign) await this.showAway(link, sign);
    });
  }
  async held(engineId: string, run: HeldRun, now: Delivered): Promise<void> {
    await this.turn(`${run.linkId} ${run.threadId}`, async () => {
      const link = this.find(engineId, run.linkId);
      const sign = this.#signOf(run);
      this.#finishAddress(run, now);
      if (link && sign) await this.showHeld(link, sign, now);
    });
  }
  /** Null once its own address is over or forgotten: then it is nowhere. */
  #signOf({ alone, eventId, linkId, reply, threadId }: HeldRun): Sign | null {
    if (!alone) return { threadId, eventId };
    if (reply !== undefined) return { threadId, reply };
    const address = this.#addresses.get(`${linkId} ${eventId}`);
    const open = address !== undefined && address.until > this.parts.now();
    return open ? { threadId, reply: address.token } : null;
  }
  /** The same send with its address. Null when it has none: it never goes to everyone instead. */
  #addressed(send: ChatSend): ChatSend | null {
    const { linkId, what } = send;
    // An answer's card that goes was the last of it, also where the result of Post takes its place.
    // One that doesn't say `posted` is an offer, whose press began something anew.
    if (what.as === "card-gone" && what.posted !== undefined) this.#used(send.reply);
    if (what.as !== "status" || what.status === "working" || what.status === "waiting") return send;
    const event = "alone" in what ? `${linkId} ${what.alone}` : undefined;
    const address = event === undefined ? undefined : this.#addresses.get(event);
    const reply = address && address.until > this.parts.now() ? address.token : send.reply;
    this.#used(reply);
    if (event === undefined) return send;
    return reply === undefined ? null : { ...send, reply };
  }
  /** Nothing more comes for it. */
  #used(reply: string | undefined): void {
    for (const [open, { token }] of this.#addresses)
      if (token === reply) this.#addresses.delete(open);
  }
  /** Begins once everything before it in this lane is done. */
  protected turn<T>(lane: string, work: () => Promise<T>): Promise<T> {
    return this.join(lane, (this.#lanes.get(lane) ?? Promise.resolve()).then(work));
  }
  /** Once all that is under way in any lane is done. */
  protected quiet(): Promise<unknown> {
    return Promise.allSettled(this.#lanes.values());
  }
  /** Whether it ended, or its place moved to another one, while something of it waited. */
  protected over(link: Link): boolean {
    return this.find(link.engineId, link.linkId) === undefined;
  }
  /**
   * Once more only where the service said that it took nothing, only while there is time, and only
   * while the link is still there. Null is for a line about no link, or about one that ended.
   */
  protected async once(link: Link | null, call: () => Promise<CallAnswer>): Promise<CallAnswer> {
    const first = await call();
    if (first.ok !== false || first.why !== "slow-down" || first.retryAfterMs === undefined)
      return first;
    if (first.retryAfterMs > MAX_WAIT_MS) return first;
    await wait(first.retryAfterMs);
    return link && this.over(link) ? { ok: false, why: "not-linked" } : call();
  }

  /** How long each kind of kept id stays. */
  protected readonly keeps: Record<string, number> = { "seen:": KEEP_MS, "day:": DAY };

  protected plan(time: number, anew = false): void {
    const { kept } = this.host;
    const planned = kept.get<number>("wake");
    if (!anew && planned !== undefined && planned > this.parts.now() && planned <= time) return;
    kept.put("wake", time);
    kept.wakeAt(time);
  }

  async wake(): Promise<void> {
    const { kept } = this.host;
    const now = this.parts.now();
    this.#expireAddresses(now);
    let next = sweep(kept, this.keeps, now);
    let engineId: string | undefined;
    for (const [name, hold] of kept.list<Hold>("hold:"))
      if (hold.until <= now) {
        kept.delete(name);
        engineId = hold.engineId;
      } else next = Math.min(next, hold.until);
    if (next < Infinity) this.plan(Math.max(next, now + 1_000), true);
    else kept.delete("wake");
    this.#tellGoneAgain(now);
    await this.leave(engineId);
  }
}

export const outcome = (answer: CallAnswer): ChatSendOutcome =>
  answer.ok
    ? { outcome: "posted" }
    : answer.ok === false
      ? { outcome: "failed", why: answer.why }
      : { outcome: "uncertain" };

/** What a person reads of something that doesn't run, or that waits for them. */
export const SAID = {
  waiting: LINES.waiting,
  refused: LINES.refused,
  changed: FAILED.changed,
  full: LINES.busy,
  gone: LINES.gone,
  "not-linked": LINES.gone,
  away: LINES.unreachable,
  silent: LINES.unreachable,
  outdated: LINES.outdated,
  duplicate: LINES.settled,
  "let-go": LINES.letGo,
  spent: LINES.today,
} as const;
/** What leaves no word where it stood: it is over, or its answer is there. */
export const isOver = (result: Delivered): result is "duplicate" | "ended" | "taken-back" =>
  result === "duplicate" || result === "ended" || result === "taken-back";

/** What stands on a button of ours, or null for anything else. */
export const pressOf = (value: unknown): ChatPress | null =>
  value === "post" || value === "dont" || value === "new-chat" || value === "see" ? value : null;
/** What its person reads after a press on a card whose link is gone or was replaced. */
export const endedLine = (press: ChatPress): string =>
  press === "post" || press === "dont" ? LINES.cardEnded() : LINES.pressEnded();
export const cardId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
