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
import { dayOf } from "./day.ts";
import { DAY, ENDED, KEEP_MS, minuteLimit, sweep } from "./room.ts";
import type { Delivered, FileSource, InstallationPort, Parts, RoomHost } from "./room.ts";
import type { CallAnswer } from "./slack.ts";

export const EVENTS_A_MINUTE = 30;
/**
 * What one person may send in a day. The host gives all of them together 100,000 written rows, and
 * one message with ten files costs about sixty: nobody can use up more than a fifth.
 */
export const EVENTS_A_DAY = 300;
/** The longest a service may ask to wait before the one second try. */
const MAX_WAIT_MS = 10_000;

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
  face: ChatFace;
  at: number;
}
export interface Hold {
  engineId: string;
  senderId: string;
  workspaceId: string;
  until: number;
  /** Where the person first mentioned the app while linking. */
  shared?: { placeId: string; workspaceId: string; at: number };
}
interface Day {
  at: number;
  count: number;
  told?: true;
  /** The host's day on which they heard that everybody's is used up. */
  full?: number;
}

const linkKey = (placeId: string, senderId: string) => `link:${placeId}:${senderId}`;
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
  /** False when there is no sign-in to link with. */
  protected ready(): boolean {
    return true;
  }

  // One service's own; the other one has nothing to say to it.
  async slackEvent(..._: Parameters<InstallationPort["slackEvent"]>): Promise<void> {}
  async slackAction(..._: Parameters<InstallationPort["slackAction"]>): Promise<void> {}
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

  // --- Links ---------------------------------------------------------------------------------

  protected place(
    workspaceId: string,
    placeId: string,
    senderId: string,
    audience: "private" | "shared",
  ): ChatServicePlace {
    const { service } = this;
    return { service, installationId: this.id, workspaceId, placeId, senderId, audience };
  }

  async link(given: Parameters<InstallationPort["link"]>[0]): Promise<boolean> {
    const { linkId, engineId, request, placeId, face } = given;
    const { kept } = this.host;
    const hold = kept.get<Hold>(`hold:${request}`);
    if (!this.ready() || hold?.engineId !== engineId) return false;
    const { senderId, shared } = hold;
    if (placeId !== senderId && placeId !== shared?.placeId) return false;
    const name = linkKey(placeId, senderId);
    const before = kept.get<Link>(name);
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
      this.tellEnded(before, "moved");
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

  async end(engineId: string, linkId: string): Promise<{ revoking: string } | null> {
    const found = this.find(engineId, linkId);
    if (found) this.host.kept.delete(linkKey(found.placeId, found.senderId));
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
    if (this.host.kept.get<Link>(name)?.linkId === link.linkId) this.host.kept.delete(name);
  }

  /** Every link here ends, at its engine too. */
  protected endAll(why: ChatEnded): void {
    const { kept } = this.host;
    for (const [name, link] of kept.list<Link>("link:")) {
      kept.delete(name);
      this.tellEnded(link, why);
    }
    for (const [name] of kept.list("hold:")) kept.delete(name);
  }
  protected tellEnded(link: Link, why: ChatEnded): void {
    const at = this.parts.now();
    this.host.background(
      this.parts
        .engine(link.engineId)
        .ended({
          ...this.place(link.workspaceId, link.placeId, link.senderId, link.audience),
          t: "event",
          linkId: link.linkId,
          eventId: `${ENDED}${at}`,
          sentAt: at,
          threadId: "",
          kind: "removed",
          why,
        })
        .catch(() => {}),
    );
  }

  /** The request this person is in the middle of, if any. */
  protected holding(senderId: string): [request: string, hold: Hold] | undefined {
    const now = this.parts.now();
    const found = this.host.kept
      .list<Hold>("hold:")
      .find(([, one]) => one.senderId === senderId && one.until > now);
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
  ): Promise<boolean> {
    const first = hold.shared ?? { placeId, workspaceId, at };
    const later = first.placeId !== placeId;
    if (!hold.shared)
      this.host.kept.put(`hold:${request}`, { ...hold, shared: first } satisfies Hold);
    else if (!later) return true;
    const place = this.place(first.workspaceId, first.placeId, hold.senderId, "shared");
    await this.parts
      .engine(hold.engineId)
      .placeSeen(request, place, first.at, later)
      .catch(() => {});
    return !later;
  }

  // --- In --------------------------------------------------------------------------------------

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
  /** True once a day: the person hasn't heard yet that theirs is used up. */
  protected tellUsedUp(user: string): boolean {
    const day = this.#day(user);
    if (day.told) return false;
    this.host.kept.put(`day:${user}`, { ...day, told: true } satisfies Day);
    return true;
  }
  /** The same for everybody's day. */
  protected tellFull(user: string): boolean {
    const day = this.#day(user);
    const today = dayOf(this.parts.now());
    if (day.full === today) return false;
    this.host.kept.put(`day:${user}`, { ...day, full: today } satisfies Day);
    this.plan(day.at + DAY);
    return true;
  }
  protected hand(engineId: string, delivery: ChatDelivery): Promise<Delivered> {
    return this.parts
      .engine(engineId)
      .deliver(delivery)
      .catch(() => "away" as const);
  }

  // --- Out -------------------------------------------------------------------------------------

  /** Later calls of this lane wait for `work`, which waits for none of them. */
  protected join<T>(lane: string, work: Promise<T>): Promise<T> {
    const both = Promise.allSettled([this.#lanes.get(lane), work]);
    this.#lanes.set(lane, both);
    void both.then(() => this.#lanes.get(lane) === both && this.#lanes.delete(lane));
    return work;
  }
  async send(engineId: string, send: ChatSend): Promise<ChatSendOutcome> {
    const link = this.find(engineId, send.linkId);
    if (!link) return { outcome: "failed", why: "not-linked" };
    return this.turn(`${link.linkId} ${send.threadId}`, async () => {
      // It may have ended, or have a new face, since this began to wait its turn.
      const now = this.find(engineId, send.linkId);
      return now ? this.post(now, send) : { outcome: "failed", why: "not-linked" };
    });
  }
  /** Begins once everything before it in this lane is done. */
  protected turn<T>(lane: string, work: () => Promise<T>): Promise<T> {
    return this.join(lane, (this.#lanes.get(lane) ?? Promise.resolve()).then(work));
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

  // --- What goes in time -------------------------------------------------------------------------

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
    let next = sweep(kept, this.keeps, now);
    let engineId: string | undefined;
    for (const [name, hold] of kept.list<Hold>("hold:"))
      if (hold.until <= now) {
        kept.delete(name);
        engineId = hold.engineId;
      } else next = Math.min(next, hold.until);
    if (next < Infinity) this.plan(Math.max(next, now + 1_000), true);
    else kept.delete("wake");
    await this.leave(engineId);
  }
}

export const outcome = (answer: CallAnswer): ChatSendOutcome =>
  answer.ok
    ? { outcome: "posted" }
    : answer.ok === false
      ? { outcome: "failed", why: answer.why }
      : { outcome: "uncertain" };

/** What stands on a button of ours, or null for anything else. */
export const pressOf = (value: unknown): ChatPress | null =>
  value === "post" || value === "dont" || value === "new-chat" || value === "see" ? value : null;
export const cardId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
