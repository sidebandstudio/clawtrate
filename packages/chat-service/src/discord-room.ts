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
  commandToken,
  createDiscord,
  DISCORD_FILES,
  PRIVATE,
  quiet,
  type Discord,
} from "./discord.ts";
import {
  cardId,
  InstallationRoom,
  outcome,
  pressOf,
  type Hold,
  type Link,
} from "./installation-room.ts";
import { KEEP_MS, MINUTE } from "./room.ts";
import type { FileSource, InstallationPort, Parts, RoomHost } from "./room.ts";
import { record, stableId } from "./slack.ts";
import { LINES } from "./words.ts";

/** Discord takes answers to a command this long. */
const TOKEN_MS = 15 * MINUTE;
const FILE_MS = 10 * MINUTE;
/** Discord's own bound on one message. */
const MESSAGE_MAX = 2_000;

/** What stands in the first answer of a command: Discord's own "thinking", our line or a post. */
interface First {
  at: number;
  shows: "thinking" | "line" | "post";
  /** The card in it, or the one a press was on. */
  card?: string;
}

export class DiscordRoom extends InstallationRoom {
  protected readonly service = "discord";
  protected override readonly keeps = { "seen:": KEEP_MS, "first:": TOKEN_MS };
  readonly #discord: Discord;
  /** Discord's addresses of the files a delivery named. They hold names, so only in memory. */
  readonly #files = new Map<string, { url: string; until: number }>();

  constructor(id: string, parts: Parts, host: RoomHost) {
    super(id, parts, host);
    this.#discord = createDiscord(parts.fetch);
  }

  async install(
    given: Parameters<InstallationPort["install"]>[0],
  ): Promise<ChatServicePlace | null> {
    const { senderId, workspaceId, engineId, request, until } = given;
    this.host.kept.put(`hold:${request}`, {
      engineId,
      senderId,
      workspaceId,
      until,
    } satisfies Hold);
    this.plan(until);
    return this.place(workspaceId, senderId, senderId, "private");
  }

  override async removed(at: number): Promise<void> {
    // An older removal says nothing about a link made since.
    if (this.host.kept.list<Link>("link:").every(([, link]) => link.at <= at))
      this.endAll("app-removed");
  }

  // --- In --------------------------------------------------------------------------------------

  override async discordInteraction(
    given: unknown,
    signed: { body: string; signature: string; timestamp: string },
  ): Promise<object | null> {
    const action = record(given);
    const data = record(action?.data);
    const id = stableId(action?.id);
    const user = stableId((record(record(action?.member)?.user) ?? record(action?.user))?.id);
    const channel = stableId(action?.channel_id);
    const token = commandToken(action?.token);
    if (!action || !data || !id || !user || !channel || !token) return null;
    if (this.id !== `discord:${user}` || !this.first(id)) return null;
    const workspace = stableId(action.guild_id) ?? "@me";
    const now = this.parts.now();
    const say = (content: string) => ({ type: 4, data: quiet(content, PRIVATE) });

    if (action.type === 2 && data.name === "clawtrate") {
      const hold = this.holding(user);
      if (!hold || workspace === "@me") return say(LINES.notLinked());
      const chosen = await this.choose(hold, channel, workspace, now);
      return say(chosen ? LINES.chosen() : LINES.chosenElsewhere());
    }
    const link = this.at(channel, user) ?? this.at(user, user);
    if (!link) return say(LINES.notLinked());
    const what = this.#what(action, data);
    if (!what) return null;
    const bot = link.face.name;
    if (!this.events(link.linkId)) return say(LINES.busy(bot));
    if ("text" in what && utf8Length(what.text) > CHAT_TEXT_MAX_BYTES)
      return say(LINES.refused(bot));
    const until = now + TOKEN_MS;
    const press = what.kind === "press";
    this.#stands(token, {
      at: now,
      shows: press ? "post" : "thinking",
      ...(what.kind === "press" && { card: what.card }),
    });
    this.plan(until);
    this.host.background(
      this.#deliver(link, token, {
        ...this.place(link.workspaceId, link.placeId, link.senderId, link.audience),
        t: "event",
        linkId: link.linkId,
        eventId: id,
        sentAt: now,
        threadId: id,
        reply: { token, until },
        signed,
        ...what,
      }),
    );
    // "Thinking", to this person alone. A press changes nothing yet.
    return press ? { type: 6 } : { type: 5, data: { flags: PRIVATE } };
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
    if (result === "running") return;
    if (result === "not-linked") this.drop(link);
    if (result === "duplicate" && delivery.kind !== "press") return;
    const line = {
      waiting: LINES.waiting,
      refused: LINES.refused,
      full: LINES.busy,
      gone: LINES.gone,
      "not-linked": LINES.gone,
      away: LINES.unreachable,
      silent: LINES.unreachable,
      duplicate: LINES.settled,
    }[result];
    await this.#toThem(link, token, "line", line(link.face.name));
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
  ) {
    const stands = this.#first(token);
    const first = stands !== undefined && stands.shows !== "post";
    if (first) this.#stands(token, { at: stands.at, shows, ...(card && { card: card.id }) });
    const components = card ? [buttons(card.id, card.presses)] : [];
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
  #answer(call: "edit" | "remove" | "follow", token: string, json?: object) {
    const { applicationId } = this.parts.settings.discord!;
    return this.#discord(call, { answers: { applicationId, token }, ...(json && { json }) });
  }

  // --- Out -------------------------------------------------------------------------------------

  protected async post(link: Link, send: ChatSend): Promise<ChatSendOutcome> {
    const { what } = send;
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
        // The first answer of a command is private, so what everyone sees never goes there.
        return outcome(
          link.audience === "private"
            ? await this.#toThem(link, token, "post", what.text)
            : await this.once(link, () => this.#answer("follow", token, quiet(what.text))),
        );
      }
      case "card": {
        if (!cardId(what.card) || typeof what.text !== "string")
          return { outcome: "failed", why: "refused" };
        const note = typeof what.note === "string" && what.note ? `\n-# ${what.note}` : "";
        if (
          what.text.length > CHAT_PART_MAX.discord ||
          what.text.length + note.length > MESSAGE_MAX
        )
          return { outcome: "failed", why: "too-long" };
        return outcome(
          await this.#toThem(link, token, "post", `${what.text}${note}`, {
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
        if (what.status === "waiting")
          return outcome(await this.#toThem(link, token, "line", LINES.waiting(link.face.name)));
        // Discord shows "thinking" by itself. Done without an answer takes it away.
        if (what.status === "done" && stands.shows !== "post") {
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
    const file = this.#files.get(fileId);
    if (!file || file.until <= this.parts.now() || !this.find(engineId, linkId)) return null;
    return { url: file.url, max: CHAT_FILE_MAX_BYTES.discord };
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

const buttons = (card: string, presses: ChatPress[]) => ({
  type: 1,
  components: presses.map((press) => ({
    type: 2,
    style: press === "dont" ? 2 : 1,
    label: LINES[press](),
    custom_id: `${press} ${card}`,
  })),
});
