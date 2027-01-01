// What the channel service hands over, read field by field (#4187). Slack's requests are checked
// at the service. Discord's commands and presses are signed by Discord, and everything the engine
// goes by is taken from the signed bytes, so an invented one starts nothing whoever sends it.
import {
  CHAT_FILES_MAX,
  type ChatDelivery,
  type ChatEnded,
  type ChatPress,
  type ChatServiceFile,
} from "@clawtrate/core/chat-service";
import { createPublicKey, verify } from "node:crypto";
import { stable, stableWorkspace, type ChatPlace } from "./chat.ts";
import type { ReplyToken } from "./service-out.ts";

type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Fields)
    : undefined;

/** A delivery with every field checked. */
export interface Delivered {
  linkId: string;
  eventId: string;
  place: ChatPlace & { threadId: string };
  sentAt: number;
  reply?: ReplyToken;
  /** Sent in the person's own direct messages with the app, not only answered privately. */
  direct: boolean;
  /** Written there in no thread, so it goes on with the last chat there. */
  follows?: true;
  /** What the linked channel is called, where Slack said so. */
  placeName?: string;
  what:
    | { kind: "message"; text: string; files: ChatServiceFile[] }
    | { kind: "ask"; text: string; files: ChatServiceFile[]; own: boolean; question: string }
    | { kind: "press"; card: string; press: ChatPress; until?: number }
    | { kind: "stop" }
    | { kind: "removed"; why: ChatEnded };
}

export const isChatEnded = (why: unknown): why is ChatEnded =>
  why === "app-removed" || why === "sign-in-ended" || why === "place-gone" || why === "moved";

function filesOf(value: unknown): ChatServiceFile[] | undefined {
  if (!Array.isArray(value) || value.length > CHAT_FILES_MAX) return undefined;
  const files = value.map((each) => {
    const { id, name, others, size, type, unreadable } = fields(each) ?? {};
    return stable(id) &&
      typeof name === "string" &&
      name.length <= 1024 &&
      typeof type === "string" &&
      type.length <= 256 &&
      Number.isSafeInteger(size) &&
      (size as number) >= 0
      ? {
          id,
          name,
          type,
          size: size as number,
          ...(others === true && { others }),
          ...(unreadable === true && { unreadable }),
        }
      : undefined;
  });
  return files.some((each) => each === undefined) ? undefined : (files as ChatServiceFile[]);
}

const isPress = (press: unknown): press is ChatPress =>
  press === "post" || press === "dont" || press === "new-chat" || press === "see";

function whatOf(frame: Fields): Delivered["what"] | undefined {
  const { kind } = frame;
  if (kind === "stop") return { kind };
  if (kind === "message" || kind === "ask") {
    const files = filesOf(frame.files);
    if (typeof frame.text !== "string" || files === undefined) return undefined;
    if (kind === "message") return { kind, text: frame.text, files };
    const { own, question, text } = frame;
    if (typeof own !== "boolean" || typeof question !== "string") return undefined;
    return { kind, text, files, own, question };
  }
  if (kind === "press") {
    const { card, press, until } = frame;
    if (!stable(card) || !isPress(press)) return undefined;
    if (press !== "post" && press !== "dont") return { kind, card, press };
    return Number.isSafeInteger(until) ? { kind, card, press, until: Number(until) } : undefined;
  }
  if (kind === "removed") {
    const { why } = frame;
    if (isChatEnded(why)) return { kind, why };
  }
  return undefined;
}

/** The delivery, or undefined for one that isn't as the service and the engine agreed. */
export function deliveredOf(delivery: ChatDelivery): Delivered | undefined {
  const frame = delivery as unknown as Fields;
  const { audience, eventId, linkId, service, threadId } = frame;
  // Slack's times have parts of a millisecond.
  const sentAt = typeof frame.sentAt === "number" ? Math.floor(frame.sentAt) : undefined;
  const { installationId, placeId, senderId, workspaceId } = frame;
  const what = whatOf(frame);
  const reply = fields(frame.reply);
  if (
    what === undefined ||
    (service !== "slack" && service !== "discord") ||
    (audience !== "private" && audience !== "shared") ||
    !stable(linkId) ||
    !stable(eventId) ||
    // A press on a card in the place itself is in no thread, as an end is.
    !(
      stable(threadId) ||
      (threadId === "" && (what.kind === "press" || what.kind === "removed"))
    ) ||
    !stable(installationId) ||
    !stable(placeId) ||
    !stable(senderId) ||
    !stableWorkspace(service, workspaceId) ||
    !Number.isSafeInteger(sentAt) ||
    (frame.reply !== undefined &&
      !(
        typeof reply?.token === "string" &&
        /^[\x21-\x7e]{1,2048}$/.test(reply.token) &&
        Number.isSafeInteger(reply.until)
      ))
  )
    return undefined;
  return {
    linkId,
    eventId,
    place: {
      service,
      installationId,
      workspaceId,
      placeId,
      threadId: String(threadId),
      senderId,
      audience,
    },
    sentAt: sentAt as number,
    direct: service === "slack" ? frame.direct === true : frame.unsigned === "direct",
    ...(service === "slack" && frame.follows === true && { follows: true }),
    ...(service === "slack" &&
      typeof frame.placeName === "string" && { placeName: frame.placeName }),
    ...(reply && { reply: { token: String(reply.token), until: Number(reply.until) } }),
    what,
  };
}

/** Discord's ids carry the time they were made, from the start of 2015. */
const DISCORD_EPOCH = 1_420_070_400_000n;
const SNOWFLAKE = /^\d{15,20}$/;
const madeAt = (id: string): number => Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
const SPKI = Buffer.from("302a300506032b6570032100", "hex");

/** What Discord calls the app's own direct messages, beside a server and a group of people. */
const BOT_DM = 1;

/** Whether Discord signed `body` at `timestamp` with the app's `key`. */
export function discordSigned(
  key: string,
  { body, signature, timestamp }: { body: string; signature: string; timestamp: string },
): boolean {
  if (!/^[0-9a-f]{128}$/i.test(signature) || !/^\d{1,16}$/.test(timestamp)) return false;
  try {
    return verify(
      null,
      Buffer.from(timestamp + body),
      createPublicKey({
        key: Buffer.concat([SPKI, Buffer.from(key, "hex")]),
        format: "der",
        type: "spki",
      }),
      Buffer.from(signature, "hex"),
    );
  } catch {
    return false;
  }
}

/** What a signed Discord request says, in Discord's own words. */
interface DiscordSays {
  eventId: string;
  senderId: string;
  placeId: string;
  /** The channel a thread is in. */
  parentId: unknown;
  guildId: string | undefined;
  /** Sent in the app's own direct messages, as Discord names the place it was used in. */
  direct: boolean;
  sentAt: number;
  token: string;
  data: Fields;
  type: number;
  app: unknown;
}

function discordSays(body: string): DiscordSays | undefined {
  let frame: Fields | undefined;
  try {
    frame = fields(JSON.parse(body));
  } catch {
    return undefined;
  }
  const user = fields(fields(frame?.member)?.user) ?? fields(frame?.user);
  const { channel_id: placeId, context, guild_id: guildId, id, token, type } = frame ?? {};
  const data = fields(frame?.data);
  if (
    typeof id !== "string" ||
    !SNOWFLAKE.test(id) ||
    !stable(user?.id) ||
    !stable(placeId) ||
    typeof token !== "string" ||
    typeof type !== "number" ||
    data === undefined
  )
    return undefined;
  return {
    eventId: id,
    senderId: user.id,
    placeId,
    parentId: fields(frame?.channel)?.parent_id,
    guildId: stable(guildId) ? guildId : undefined,
    direct: context === BOT_DM && guildId === undefined,
    sentAt: madeAt(id),
    token,
    data,
    type,
    app: frame?.application_id,
  };
}

/** Discord's own files, each as the engine hears of one. */
const discordFiles = (files: unknown[]): ChatServiceFile[] =>
  files.slice(0, CHAT_FILES_MAX).flatMap((each) => {
    const { content_type: type, filename: name, id, size } = fields(each) ?? {};
    return stable(id) && typeof name === "string" && Number.isSafeInteger(size)
      ? [{ id, name, type: typeof type === "string" ? type : "", size: Number(size) }]
      : [];
  });

/** What "/ask" was given. */
function questionOf(data: Fields): { text: string; files: ChatServiceFile[] } | undefined {
  const all = Array.isArray(data.options) ? data.options.map(fields) : [];
  const given = (name: string) => all.find((each) => each?.name === name)?.value;
  const text = given("question");
  const file = fields(fields(data.resolved)?.attachments)?.[String(given("file"))];
  return data.name === "ask" && typeof text === "string"
    ? { text, files: discordFiles(file === undefined ? [] : [file]) }
    : undefined;
}

/**
 * The one message "Ask my bot" was used on, and whether the person wrote it. Of the one it answers,
 * where Discord says it too, the files are only named. The app's own its bot knows.
 */
function targetOf(data: Fields, senderId: string, app: unknown) {
  const target = fields(fields(fields(data.resolved)?.messages)?.[String(data.target_id)]);
  if (typeof target?.content !== "string") return undefined;
  const filesOn = (message: Fields | undefined) =>
    discordFiles(Array.isArray(message?.attachments) ? message.attachments : []);
  const answered = fields(target.referenced_message);
  const by = fields(answered?.author)?.id;
  const quoted = (by === app ? [] : filesOn(answered)).map((file) => ({
    ...file,
    size: 0,
    ...(by !== senderId && { others: true as const }),
    unreadable: true as const,
  }));
  const files = [...filesOn(target), ...quoted].slice(0, CHAT_FILES_MAX);
  return { text: target.content, files, own: fields(target.author)?.id === senderId };
}

/**
 * A Discord delivery as Discord itself signed it: who, when, where and in which words. Undefined
 * for one with no valid signature, or that says something else.
 */
export function discordChecked(
  key: string,
  delivery: ChatDelivery,
  given: Delivered,
): Delivered | undefined {
  // Said by the service alone, and all it can do is end a link.
  if (given.what.kind === "removed") return given;
  const { signed } = delivery;
  // Discord signs no message a person writes, a mention or a direct one. It is taken as Slack's
  // are, at the time its own id carries, and it has no address of its own to answer at. One they
  // forwarded in their direct conversation holds someone else's words.
  const { what: said } = given;
  const forwarded = said.kind === "ask" && !said.own && given.place.audience === "private";
  if (signed === undefined && (said.kind === "message" || forwarded) && given.reply === undefined)
    return SNOWFLAKE.test(given.eventId) ? { ...given, sentAt: madeAt(given.eventId) } : undefined;
  if (
    typeof signed?.body !== "string" ||
    typeof signed.signature !== "string" ||
    typeof signed.timestamp !== "string" ||
    !discordSigned(key, signed)
  )
    return undefined;
  const says = discordSays(signed.body);
  const { audience, placeId, senderId, workspaceId } = given.place;
  // A private link answers its person wherever they ask: it goes by their own id.
  const there =
    audience === "private" && placeId === senderId
      ? true
      : (says?.placeId === placeId || says?.parentId === placeId) && says.guildId === workspaceId;
  if (
    says === undefined ||
    !there ||
    says.eventId !== given.eventId ||
    says.senderId !== given.place.senderId
  )
    return undefined;
  const reply = { token: says.token, until: says.sentAt + 15 * 60_000 };
  const checked = { ...given, sentAt: says.sentAt, reply, direct: says.direct };
  const { what } = given;
  if (what.kind === "press")
    return says.type === 3 && says.data.custom_id === `${what.press} ${what.card}`
      ? checked
      : undefined;
  // The button on the working line.
  if (what.kind === "stop")
    return says.type === 3 && says.data.custom_id === `stop ${given.place.threadId}`
      ? checked
      : undefined;
  if (says.type !== 2) return undefined;
  if (what.kind === "message") {
    const asked = questionOf(says.data);
    return asked && { ...checked, what: { ...what, ...asked } };
  }
  if (what.kind !== "ask") return undefined;
  const target = targetOf(says.data, says.senderId, says.app);
  return target && { ...checked, what: { ...what, question: "", ...target } };
}

/** Slack's codes in a person's words as what they stand for. */
export const slackWords = (text: string): string =>
  text
    .replace(/<((?:https?|mailto):[^<>|]+)(?:\|([^<>]*))?>/g, (_, url: string, name?: string) =>
      name === undefined || url.endsWith(name) ? (name ?? url) : `${name} (${url})`,
    )
    .replace(/<[#!@][^<>|]*\|([^<>]*)>/g, "$1")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
