// What the channel service and an engine say to each other about Slack and Discord (#4187). The
// service holds the official apps' sign-ins and passes messages on; the engine decides everything
// else: who is linked, what a message may start and what may be posted. The service never stores or
// logs `text`, a file or a `reply` token. Nothing connects to it yet.
//
// One WebSocket for each engine, opened by the engine, one JSON frame a message. The engine shows
// who it is by signing the service's first frame, so knowing an engine's id gives nothing.
import { fromBase64, sha256Hex, toBase64 } from "./bytes.ts";

/**
 * Raised with every change that one side alone would misread. An engine signs in with its own, also
 * at a newer service, which decides. At an older one it doesn't.
 */
export const CHAT_PROTOCOL = 7;
/** The close code for an engine whose version is too old. It stays the same in every version. */
export const CHAT_OUTDATED = 4426;
/** A frame is refused above this, and `text` above its own bound. */
export const CHAT_FRAME_MAX_BYTES = 256 * 1024;
export const CHAT_TEXT_MAX_BYTES = 8 * 1024;
/** The service says "working" or "not reachable" within this, whatever the engine does. */
export const CHAT_SIGN_MS = 2_500;
/**
 * The engine has recorded a delivery by then. If not, a question waits for its computer for two
 * minutes, and of anything else the person is told that it won't run.
 */
export const CHAT_GOT_MS = 2_000;
/**
 * The same for Post and Don't post, whose person looks at the card meanwhile. A computer that wakes
 * needs some seconds to connect again, and the service's host lets work go on for thirty.
 */
export const CHAT_PRESS_MS = 15_000;
/** One post's text, by `chatLength`. Slack itself cuts a post after about 4,000, wherever that is. */
export const CHAT_PART_MAX = { slack: 3_500, discord: 1_900 } as const;
/**
 * The text of a card, by `chatLength`. It is shown whole or not at all, as its press is for all of it.
 */
export const CHAT_CARD_MAX = { slack: 11_500, discord: 1_900 } as const;
export const CHAT_FILE_MAX_BYTES = { slack: 32 * 1024 * 1024, discord: 20 * 1024 * 1024 } as const;
export const CHAT_FILES_MAX = 10;
/**
 * A send is refused this long after the engine wrote its `sendId` down. The service forgets an id
 * after a day, so an older one could no longer be told from a new one.
 */
export const CHAT_SEND_MAX_AGE_MS = 12 * 60 * 60_000;
/**
 * How long the service keeps the id of a send, and what an engine that is away has to hear: a Stop
 * too. A day at most, with time for its alarm to come late.
 */
export const CHAT_KEPT_MS = 23 * 60 * 60_000;

export type ChatServiceName = "slack" | "discord";
/** Every service this build knows. A newer engine may name others. */
export const CHAT_SERVICES: readonly ChatServiceName[] = ["slack", "discord"];

/**
 * How long a bot's words are at most as the service sends them. Slack counts `&`, `<` and `>` as
 * they are sent, `&amp;` and so on, and an address stands between two signs there.
 */
export function chatLength(service: ChatServiceName, text: string): number {
  let length = text.length;
  if (service === "slack")
    for (const [sign] of text.matchAll(/[&<>]|https?:\/\//g))
      length += sign === "&" ? 4 : sign === "<" || sign === ">" ? 3 : 2;
  return length;
}

/**
 * A place and the one person heard there, each by the service's own stable id. A private Slack
 * conversation goes by its person's id. A place shared with another company is always `shared`.
 */
export interface ChatServicePlace {
  service: ChatServiceName;
  installationId: string;
  workspaceId: string;
  placeId: string;
  senderId: string;
  /** `private` only where the service guarantees that this person alone sees a reply. */
  audience: "private" | "shared";
}

/**
 * A file named by a delivery. The engine may fetch it, by `id`, for ten minutes, when the linked
 * person attached it themselves. One of someone else's has only its name told.
 */
export interface ChatServiceFile {
  id: string;
  name: string;
  type: string;
  size: number;
  /** Someone else put it there, though the message is the linked person's. It is never fetched. */
  others?: true;
  /**
   * Only its name is told, and "" when not even that is known: the message quotes the one it is on,
   * or the service was given none of its details. It is never fetched.
   */
  unreadable?: true;
}

/** Whether the whole message is the person asking for a new chat. */
export const wantsNewChat = (text: string): boolean => /^\s*new chat\s*\.?\s*$/i.test(text);

/**
 * Whether the linked person attached the file themselves, the only one that is ever fetched. Where
 * they ask about a message that isn't theirs, no file on it is. Both ends hold to this.
 */
export const chatFileIsTheirs = (
  on: { kind: "message" } | { kind: "ask"; own: boolean },
  file: Pick<ChatServiceFile, "others">,
): boolean => !file.others && (on.kind === "message" || on.own);

/** Slack's ids for a workspace and a channel, and Discord's for a server and a channel. */
const SLACK_ID = /^[A-Z0-9]{2,32}$/;
const DISCORD_ID = /^\d{15,20}$/;
const SLACK_APP_ID = /^A[A-Z0-9]{1,31}$/;

/**
 * A linked channel at its service, made from its ids alone, for the person's browser or the
 * service's own app. Null where the ids aren't the service's, and for the person's own conversation:
 * a link knows that one by the person's id, which leads to no conversation (`chatDirectAddress`).
 */
export function chatPlaceAddress(at: {
  service: ChatServiceName;
  workspaceId: string;
  placeId?: string;
  direct: boolean;
}): string | null {
  const { direct, placeId = "", service, workspaceId } = at;
  if (direct) return null;
  const id = service === "slack" ? SLACK_ID : service === "discord" ? DISCORD_ID : null;
  if (!id?.test(workspaceId) || !id.test(placeId)) return null;
  return service === "slack"
    ? `https://slack.com/app_redirect?team=${workspaceId}&channel=${placeId}`
    : `https://discord.com/channels/${workspaceId}/${placeId}`;
}

/**
 * The person's own conversation with the app. In Slack it is made from the app's id and the
 * workspace's alone (https://docs.slack.dev/interactivity/deep-linking/), and null where either isn't
 * Slack's. In Discord it is the app's profile, where Message opens the conversation: the address of
 * the conversation itself opens nothing before its first message. Without an id of Discord's it is
 * the page of the person's own messages.
 */
export function chatDirectAddress(at: {
  service: ChatServiceName;
  workspaceId: string;
  appId?: string | undefined;
}): string | null {
  const { appId = "", service, workspaceId } = at;
  if (service === "discord")
    return DISCORD_ID.test(appId)
      ? `https://discord.com/users/${appId}`
      : "https://discord.com/channels/@me";
  return service === "slack" && SLACK_ID.test(workspaceId) && SLACK_APP_ID.test(appId)
    ? `https://slack.com/app_redirect?app=${appId}&team=${workspaceId}`
    : null;
}

/** The service's page that leads to Discord's own, where the app is added to a server. */
export const CHAT_SERVER_PATH = "/discord/server";

/** How a bot looks on its replies: a name, and one of the pictures on Clawtrate's website. */
export interface ChatFace {
  name: string;
  picture: string | null;
}

/**
 * First, from the service. These four fields, `ChatSignIn` and `chatSignInText` stay as they are in
 * every later version, as an older engine has to be able to say that it is one.
 */
export interface ChatHello {
  t: "hello";
  protocol: number;
  /** The service's own origin, which the signature binds. */
  origin: string;
  nonce: string;
}
/**
 * The engine's answer: its Ed25519 public key (raw, base64url), and its signature over
 * `chatSignInText`. `engineId` is `chatEngineId(key)`, so it can't be chosen.
 */
export interface ChatSignIn {
  t: "engine";
  /** The engine's own. */
  protocol: number;
  key: string;
  signature: string;
}
/** SHA-256 of the raw key, base64url; null when `key` isn't a raw Ed25519 public key. */
export function chatEngineId(key: string): string | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return null;
  const raw = fromBase64(`${key.replaceAll("-", "+").replaceAll("_", "/")}=`);
  if (raw?.length !== 32) return null;
  const digest = sha256Hex(raw)
    .match(/../g)!
    .map((pair) => Number.parseInt(pair, 16));
  return toBase64(Uint8Array.from(digest))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
/** Where an engine opens its socket. The key it signs with must be the one this id is made from. */
export const chatEnginePath = (engineId: string): string => `/engine/${engineId}`;
/** `protocol` is the engine's own version. */
export const chatSignInText = (
  { origin, nonce }: Pick<ChatHello, "origin" | "nonce">,
  protocol = CHAT_PROTOCOL,
): string => `clawtrate chat service ${protocol}\n${origin}\n${nonce}`;
/**
 * The service's answer to a sign-in: the links it holds for this engine. The engine ends each of
 * its own that isn't there, and sends `end` for each it doesn't know.
 */
export interface ChatReady {
  t: "ready";
  engineId: string;
  /** The service's own time, which the `until` of a press goes by. */
  at: number;
  links: string[];
  /** Links that ended while the engine was away, in the last day, with the reason. */
  ended: { linkId: string; why: ChatEnded }[];
  /**
   * The threads where their person pressed Stop while the engine was away. Before it sends anything
   * it ends what it has there, an answer that is ready included. Said again until its next frame.
   */
  stopped: { linkId: string; threadId: string }[];
  /**
   * What was given up in the last day, the newest ones (`ChatLate`). The engine goes by them
   * before it sends anything, as with `stopped`. Not said: there is none.
   */
  late?: { linkId: string; eventId: string }[];
  /**
   * The requests that keep what their person writes next in a place for linking it. The engine
   * cancels each that it isn't at any more, as after it started again. Not said: there is none.
   */
  requests?: string[];
  /** This service lets a bot read the last messages of its linked Slack channel, where it may. */
  reads?: true;
  /** With `reads`: the links it holds that for. What only one end has as on is off at both. */
  reading?: string[];
}
/**
 * Slack no longer lets the app read this link's channel: the app was removed from it, it is private,
 * archived or gone, or the permission is. The link itself goes on. An engine that was away reads it
 * from `reading`.
 */
export interface ChatReadOver {
  t: "read-over";
  linkId: string;
}
/**
 * The browser came back from Slack or Discord with nothing allowed: the person cancelled there, or
 * their admin has to approve the app first. Sent once, so that Clawtrate says so also when nobody
 * presses the button on that page. An engine that misses it, or is older, hears the same from
 * `finish`, or the request runs out.
 */
export interface ChatDeclined {
  t: "declined";
  request: string;
  why: "declined" | "refused" | "admin";
}
/**
 * After the last link of a workspace went: Slack never confirmed the end of the app's sign-in there.
 * The service has deleted it, and only removing the app at Slack ends it for certain. Sent again
 * after each `ready`, for a day.
 */
export interface ChatUnrevoked {
  t: "unrevoked";
  service: ChatServiceName;
  workspaceId: string;
}
/**
 * After an `end` that was answered with `revoking`: Slack has confirmed the end of that sign-in now,
 * or someone linked the workspace again and it is theirs. Sent again after each `ready`, for a day.
 */
export interface ChatRevoked {
  t: "revoked";
  service: ChatServiceName;
  workspaceId: string;
}
/** `moved`: the same person linked that place from another engine. */
export type ChatEnded = "app-removed" | "sign-in-ended" | "place-gone" | "moved";

/** `reply` answers the call with this `id`; every call gets one. */
export type ChatCall =
  /**
   * Someone wants to link. Answered with an address to open in that person's browser on the device
   * that asked. It works once, in the browser that opened it, for ten minutes.
   */
  | { t: "call"; id: string; kind: "start"; service: ChatServiceName }
  /**
   * The person of `linkId`, whose direct messages are linked, wants a channel too: of that workspace
   * in Slack, of any server in Discord. No page is opened: answered with `ChatBegun`, and `place`
   * follows once that same person mentions the app in a channel, or uses `/clawtrate link` in one.
   * Person and workspace are the link's own, as the service holds them. It lasts ten minutes, takes
   * the place of the person's request before it, ends with that link, and only a shared place can be
   * linked with it. A service that can't do it answers `refused`, and the person signs in as for a
   * first link.
   */
  | { t: "call"; id: string; kind: "channel"; linkId: string }
  /**
   * The one-use `code` that browser brought back to the device. Answered with who it was and which
   * places they may link. Another engine's code, or a second use, is refused.
   */
  | { t: "call"; id: string; kind: "finish"; request: string; code: string }
  /**
   * The person confirmed one bot for one place. From now on it is delivered. Answered with
   * `ChatLinked` where a server's name is known, else with null. `keeps`: this engine has that
   * place of theirs already, as `linkId`. It stays that link's, and only `request` is over: which
   * bot answers there is for the engine to change. A place they have on another engine is answered
   * `elsewhere`, and nothing has changed. With `instead`, once they said yes to that, the link
   * there ends.
   */
  | {
      t: "call";
      id: string;
      kind: "link";
      linkId: string;
      request: string;
      placeId: string;
      face: ChatFace;
      keeps?: true;
      instead?: true;
    }
  | { t: "call"; id: string; kind: "face"; linkId: string; face: ChatFace }
  /**
   * Unlinked, or a request given up. The answer comes once the link is gone everywhere here, and the
   * same for one that was gone already: ask again after a lost answer. The last link of an
   * installation revokes its sign-in. The answer is `ChatRevoking` while Slack hasn't confirmed that:
   * the service keeps the sign-in and tries again, until `revoked` or `unrevoked` follows.
   */
  | { t: "call"; id: string; kind: "end"; linkId: string }
  | { t: "call"; id: string; kind: "cancel"; request: string }
  /**
   * The person of `linkId`, a shared Slack channel, wants its bot to be able to read it. Answered
   * with an address, as `start` is, where Slack asks for what the app has and for reading public
   * channels. The code that comes back goes in a `finish`, which is answered with `ChatReadsOn`. A
   * sign-in by anyone else is answered `not-yours`, and one without the permission `refused`: then
   * nothing has changed for the link. Refused where the service doesn't say `reads`.
   */
  | { t: "call"; id: string; kind: "read-on"; linkId: string }
  /** Off, or what `read-on` began is given up. A read under way is answered with nothing of it. */
  | { t: "call"; id: string; kind: "read-off"; linkId: string }
  | ChatReadCall
  | ChatSend;

/**
 * One read, for one question the linked person asked there. That it is for one is the engine's to
 * keep. The service checks the link, that its channel may be read, and the form of each part.
 */
export interface ChatReadCall {
  t: "call";
  id: string;
  kind: "read";
  linkId: string;
  of: ChatReadOf;
  /** The thread to read, by its first message; null for the channel. */
  threadId: string | null;
  /** The question's own time. Only what came before it is read. */
  before: string;
  /** For a thread alone: the time of the last message given before, to go on after it. */
  after?: string;
}
export type ChatReadOf = "channel" | "thread";
/** The most messages of one read, which is Slack's own bound. */
export const CHAT_READ_MAX = 15;
/** Slack lets the app read so often, for each workspace and each of `ChatReadOf`. */
export const CHAT_READ_EVERY_MS = 60_000;
/** All the words of one read together, in UTF-8, and those of one message in characters. */
export const CHAT_READ_MAX_BYTES = 48 * 1024;
export const CHAT_READ_TEXT_MAX = 4_000;
export interface ChatReadsOn {
  reading: string;
  /** The channel's name, with no `#`. */
  name: string;
}
/**
 * One message of a read, with no id of a person. `by` is `you` for the linked person, `app` for the
 * app itself, else a number that is one person's within this one answer.
 */
export interface ChatReadMessage {
  /** Slack's own time of it. */
  at: string;
  by: "you" | "app" | number;
  text: string;
  /** Its text goes on, and isn't given. */
  cut?: true;
  /** The names of its files. */
  files?: string[];
}
/**
 * What a read gave, oldest first: the last messages of a channel, or a thread's from its beginning
 * or from `after` on. `more`: the thread goes on after them. `left`: how many of the oldest were
 * left out, as all of them together were too long. None at all, with `why`, where nothing was read:
 * `slow-down` when the workspace was read less than a minute ago, `off` when this link may not.
 */
export type ChatRead =
  | { messages: ChatReadMessage[]; more?: true; left?: number }
  | { messages: null; why: "slow-down" | "off" | "no-answer" };

export interface ChatRevoking {
  revoking: true;
}
/** A request that is under way, for ten minutes. */
export interface ChatBegun {
  request: string;
  until: number;
}
export interface ChatStarted extends ChatBegun {
  url: string;
}
export interface ChatFinished {
  workspace: string;
  person: string;
  /** The app's own id at the service, which leads to the person's conversation with it. */
  appId?: string;
  /**
   * The private conversation first. A shared place comes later, as `place`, once the person uses the
   * app there. A name is empty where the service gives none.
   */
  places: { place: ChatServicePlace; name: string }[];
}
/**
 * What the Discord server of the channel just linked is called: only where the app was added to that
 * server, and Discord said it in time. The service keeps it nowhere and never sends it again.
 */
export interface ChatLinked {
  server: string;
}
/**
 * The shared place of a link being made: where the person first mentioned the app, and when. It
 * stays the first one until `link` or `cancel`. Sent again after each `ready` until then, with no
 * name: the service keeps none. Once the person mentioned the app in another place since, it is
 * sent once more with `later`: still the first place, and nothing of the other. The engine then says
 * that a later mention was ignored. It is also sent again with the channel's `name`, once a press
 * there gave it: Slack names none with a mention.
 */
export interface ChatPlaceSeen {
  t: "place";
  request: string;
  place: ChatServicePlace;
  name: string;
  at: number;
  later?: true;
}

/**
 * Something the linked person did. Sent once for each `eventId`, the provider's own, however often
 * the provider repeats it. The engine answers `got` once it is in its record. A question it gave no
 * word of comes again after each `ready` for two minutes, with the same `eventId`, and runs once.
 */
export type ChatDelivery = ChatServicePlace & {
  t: "event";
  linkId: string;
  eventId: string;
  sentAt: number;
  /** The thread to answer in; the message itself when it began none. */
  threadId: string;
  /**
   * How to answer so that this person alone sees it: a Discord command's token, or Slack's address
   * for an "Ask" on a message. Kept in memory alone, and handed back with each send. Slack takes
   * five answers there at most, the service's own line among them.
   */
  reply?: { token: string; until: number };
  /**
   * What Discord signed, byte for byte, with every command and press. The engine checks it against
   * Discord's key for the app and reads the command from it alone. Discord signs no mention and no
   * direct message, so those come without it and without `reply`: their `threadId` is the thread or
   * the direct channel, where every send without `reply` goes. One forwarded to the app in a direct
   * message is an "ask" with `own` false.
   */
  signed?: { body: string; signature: string; timestamp: string };
  /** What a Discord delivery without `signed` is. It is never a command or a press. */
  unsigned?: "mention" | "direct";
  /**
   * From Slack: sent in the linked person's own direct messages with the app, not only answered
   * privately. Not said: it was sent anywhere else. Discord says it itself, in what it signed.
   */
  direct?: true;
  /**
   * From Slack: a direct message written in the conversation itself, in no thread. Its answer starts
   * a thread under it, and it goes on with what was said there last. Not said by an older service.
   */
  follows?: true;
  /**
   * From Slack: what the linked channel is called, with its `#`, where Slack said so with a press.
   * It says it with no message. The service keeps it nowhere.
   */
  placeName?: string;
} & (
    | { kind: "message"; text: string; files: ChatServiceFile[] }
    /** "Ask" on one message. `own`: the linked person wrote it; else its words are a stranger's. */
    | { kind: "ask"; text: string; files: ChatServiceFile[]; own: boolean; question: string }
    /**
     * Pressed on a card by the person it was shown to. Post and Don't post come with `until`, in the
     * service's time: from then on the engine doesn't take them, and says no `got`. Until then the
     * same one comes again after a `ready`, and is taken once.
     */
    | { kind: "press"; card: string; press: ChatPress; until?: number }
    | { kind: "stop" }
    /** The app was removed there, or its sign-in ended. The link is over at the service. */
    | { kind: "removed"; why: ChatEnded }
  );
/**
 * Post and Don't post stand on a card, "Start a new chat" on an offer. "See it" stands on the line
 * a Discord thread shows for a card, and its press brings the `reply` to show that card with.
 */
export type ChatPress = "post" | "dont" | "new-chat" | "see";
export interface ChatGot {
  t: "got";
  linkId: string;
  eventId: string;
  /**
   * `running` keeps the working line. Each other one is said in the service's fixed words.
   * `changed`: it was asked before its person linked or changed the bot there, or what that may do.
   * `let-go`: pressed on a card whose answer waits no more, though nobody pressed there before.
   * Of a Stop, `refused` says that it ended something, and `duplicate` that there was nothing to end.
   */
  result: "running" | "waiting" | "refused" | "changed" | "duplicate" | "let-go" | "full" | "gone";
}
/**
 * The answer to a `got` nobody waits for any more, because it took too long, its person took it back
 * or the service started again meanwhile: the person was told this won't run. The engine doesn't
 * start it by itself, and stops it if it did. One its person started in Clawtrate goes on, and its
 * answer stays there. Never sent for a `duplicate`, for `removed` or for a second `got` of something the
 * service has as running. The engine sends one `got` for each delivery.
 *
 * The `got` may be lost too. So a question that was handed over is also named as it is given up,
 * where the engine is connected, and after each `ready` for a day. For that day the service answers
 * all that names it and would show there with `too-late`, and takes its sign away without a word. A
 * send that names a question whose `got` hasn't come yet counts as its `running`.
 *
 * Post and Don't post are given up the same way after `CHAT_PRESS_MS`, and a Post also by a no that
 * comes after it. Then every send that names the press is `too-late`, `card-gone` too, so its card
 * still stands. The engine has the answer wait again. The service writes a press down before it hands it over, so one that a restart
 * of its own cut off counts as given up.
 */
export interface ChatLate {
  t: "late";
  linkId: string;
  eventId: string;
}

/**
 * While something runs the service asks now and then whether the engine is still there, and the
 * engine answers with the same frame: a computer that fell asleep closes no connection.
 */
export interface ChatHere {
  t: "here";
}

// A file travels over HTTPS beside the socket, streamed through and never kept. Each request is
// signed with the engine's key: `x-clawtrate-key`, `x-clawtrate-at` and `x-clawtrate-signature`
// over `chatFileText`, with the engine's own version in `x-clawtrate-protocol`. A GET of
// `chatFilePath(linkId, id)` reads one a delivery named. A POST to `chatFilePath(linkId)` hands one
// over, with its name in `x-clawtrate-name`, percent-encoded, and its size in `x-clawtrate-size`.
// For Slack it answers `ChatFileHandedOver`, whose id a `files` send then posts. Discord takes a
// file only with its post, so there the request is the send: `x-clawtrate-send` holds a
// `ChatFileSend` as JSON, and the answer is a `ChatSendOutcome`. Its `eventId` counts as that of
// any other send, also for what was given up.

export const chatFilePath = (linkId: string, fileId?: string): string =>
  fileId === undefined ? `/file/${linkId}` : `/file/${linkId}/${fileId}`;
/** `protocol` is the engine's own version. */
export const chatFileText = (
  given: {
    origin: string;
    method: "GET" | "POST";
    path: string;
    at: number;
    /** The three headers of a POST as they are sent, empty where there is none. */
    name?: string;
    size?: string;
    send?: string;
  },
  protocol = CHAT_PROTOCOL,
): string =>
  [
    `clawtrate chat file ${protocol}`,
    given.origin,
    `${given.method} ${given.path}`,
    given.at,
    given.name ?? "",
    given.size ?? "",
    given.send ?? "",
  ].join("\n");
export interface ChatFileHandedOver {
  id: string;
}
export type ChatFileSend = Pick<ChatSend, "sendId" | "at" | "threadId" | "eventId" | "reply">;

/**
 * One post at most, for ever: the service consumes `sendId` before it calls the provider, and gives
 * a repeat the outcome it kept, so the engine asks again after a lost answer, with the same `sendId`
 * and `at`. The service never tries a post again by itself. `card-gone` is no post and
 * names its card: its id isn't kept, and a repeat of it changes nothing.
 */
export interface ChatSend {
  t: "call";
  id: string;
  kind: "send";
  sendId: string;
  /** When the engine wrote `sendId` down: `too-late` once `CHAT_SEND_MAX_AGE_MS` have passed. */
  at: number;
  linkId: string;
  threadId: string;
  /**
   * The delivery this is about. The service has one that was answered with `running` as open until a
   * card or a `status` other than `working` comes for it. All that a press on Post or Don't post
   * brings about names that press, and nothing else does.
   */
  eventId?: string;
  reply?: string;
  /**
   * The answer to `eventId` is there whole once this is posted. The engine may never hear that it
   * was, so from then on the service says nothing more of that one: not that the engine is gone, nor
   * that some of the answer is in Clawtrate alone. A file that Discord takes with its post has no
   * such word, as what became of it comes beside the connection.
   */
  last?: true;
  what:
    /** To everyone in the place. For a shared one the engine has its person's yes. */
    | { as: "post"; text: string }
    /** Slack: files handed over before, by the ids it got for them, as a post of their own. */
    | { as: "files"; files: string[] }
    /**
     * Shown to the linked person alone, with Post and Don't post. In the place itself when the
     * thread has no reply yet, as nobody would find it there. A shared Discord place without
     * `reply` gets one fixed line with "See it", and nothing of the text. After that press the same
     * card comes again with its `reply`.
     */
    | { as: "card"; card: string; text: string; note?: string }
    /**
     * One line with one button, "Start a new chat", for the linked person alone. In a private
     * conversation it is an ordinary post that stays. One whose card is its own `eventId` says that
     * the new chat has begun: a shared Discord place shows it with no button.
     */
    | { as: "offer"; card: string; text: string }
    /**
     * Settled, here or in Clawtrate: a card goes, or `text` replaces it privately with the result
     * of Post. An offer keeps its line, `text`, and loses its button. `posted` is false after
     * Don't post or once the copy ran out. True means approved, not confirmed.
     */
    | { as: "card-gone"; card: string; text?: string; posted?: boolean }
    /** The working line and its Stop. */
    | { as: "status"; status: "working" }
    /** It waits for the person in Clawtrate. `too-long`: no card there can hold the answer. */
    | { as: "status"; status: "waiting"; why?: "too-long" }
    /**
     * `done` takes either away. `restarted` too, and the person is told to ask again, as the run
     * ended with an engine that stopped. `alone` is its event's id, when only the address that came
     * with it may be used: this engine no longer has that one, and the service may.
     */
    | { as: "status"; status: "done" | "restarted"; alone?: string }
    /** The run ended with no answer there, and the person is told what they can do. */
    | ({ as: "status"; status: "failed"; alone?: string } & ChatFailed);
}
/**
 * Why an answer isn't there, for the service's fixed words. `limit`: a usage limit is reached, until
 * `until` when that is known. `signed-out`: the bot's agent program is. `model`: its model isn't
 * available. `look`: Clawtrate says what to change first. `again`: asking again may do. `kept`:
 * there is an answer, and all of it is in Clawtrate. `changed`: its person changed there what the
 * bot may do in this place, or which bot it is.
 */
export interface ChatFailed {
  why: "limit" | "signed-out" | "model" | "look" | "again" | "kept" | "changed";
  until?: number;
}
export type ChatSendOutcome =
  | { outcome: "posted" }
  /** It surely didn't go: `why` is one of a fixed list, never the provider's words. */
  | { outcome: "failed"; why: ChatSendFailure }
  /** It may have gone. Never sent again under another id. */
  | { outcome: "uncertain" };
export type ChatSendFailure =
  | "not-linked"
  | "app-removed"
  | "sign-in-ended"
  | "permission-missing"
  | "place-gone"
  | "too-long"
  | "too-late"
  | "slow-down"
  /** The person isn't there now, so a card would not be seen. */
  | "away"
  | "refused";

const WHY: Record<ChatSendFailure, (name: string, place: string | null) => string> = {
  "not-linked": () => "This chat isn't linked any more.",
  "app-removed": (name) => `Clawtrate was removed in ${name}.`,
  "sign-in-ended": (name) => `Clawtrate's sign-in to ${name} ended.`,
  "permission-missing": (name) => `Clawtrate is missing a permission in ${name}.`,
  "place-gone": (name, place) =>
    `${place === "this channel" ? "This channel" : (place ?? "The place")} is gone in ${name}.`,
  "too-long": (name) => `It's too long for ${name}.`,
  "too-late": (name) => `${name} stopped waiting for it.`,
  "slow-down": (name) => `${name} asked Clawtrate to slow down.`,
  away: (name) => `${name} couldn't deliver it.`,
  refused: (name) => `${name} refused it.`,
};

export function chatPostWords(
  outcome: "posted" | "uncertain" | "failed" | "ended",
  name: string,
  place: string | null,
  { part, why }: { part: boolean; why: ChatSendFailure | null } = { part: false, why: null },
  again = false,
): { title: string; line: string | null } {
  if (outcome === "posted") return { title: `Posted in ${place ?? name}.`, line: null };
  if (outcome === "uncertain")
    return {
      title: `${name} didn't confirm it`,
      line: `Look ${place === null ? "there" : `in ${place}`} before you post it yourself.`,
    };
  const title = `Only part of this was posted in ${place ?? name}`;
  const look = "Look there before you post the rest.";
  if (outcome === "ended")
    return part ? { title, line: look } : { title: "Not posted.", line: null };
  const reason =
    why !== null && Object.hasOwn(WHY, why) ? WHY[why](name, place) : `It didn't get to ${name}.`;
  if (!part) return { title: "Not posted", line: reason };
  return {
    title,
    line: `${reason} ${again ? "Try again sends only what isn't there yet." : look}`,
  };
}

export type ChatAnswer =
  | {
      t: "answer";
      id: string;
      ok: true;
      value:
        | ChatStarted
        | ChatBegun
        | ChatFinished
        | ChatLinked
        | ChatSendOutcome
        | ChatRevoking
        | ChatReadsOn
        | ChatRead
        | null;
    }
  | {
      t: "answer";
      id: string;
      ok: false;
      /**
       * `admin`, for `finish` alone: someone who runs that Slack workspace has to allow the app
       * first. `declined`, for it too: the person pressed Cancel there. `elsewhere`, for `link`
       * alone: another engine has that place of theirs. `unsure`, for one with `instead`: whether the
       * link there ended isn't known. This one isn't made.
       */
      why:
        | "expired"
        | "used"
        | "not-yours"
        | "full"
        | "refused"
        | "admin"
        | "declined"
        | "elsewhere"
        | "unsure";
    };

export type ChatFromService =
  | ChatHello
  | ChatReady
  | ChatPlaceSeen
  | ChatDelivery
  | ChatLate
  | ChatHere
  | ChatRevoked
  | ChatUnrevoked
  | ChatReadOver
  | ChatDeclined
  | ChatAnswer;
export type ChatFromEngine = ChatSignIn | ChatGot | ChatHere | ChatCall;
