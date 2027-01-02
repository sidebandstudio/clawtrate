// A small stand-in of the channel service (#4187), true to `@clawtrate/core/chat-service` and to
// what the service itself does: the ids it uses, what it says again and until when, and what it
// refuses. It signs an engine in, links, delivers and posts. A test can have it cut, repeat, delay,
// reorder and lie, and then says so.
// And an engine to stand it before: a whole one, on a scripted agent and a clock a test can move.
import {
  CHAT_FILE_MAX_BYTES,
  CHAT_FRAME_MAX_BYTES,
  CHAT_OUTDATED,
  CHAT_PRESS_MS,
  CHAT_PROTOCOL,
  CHAT_CARD_MAX,
  CHAT_PART_MAX,
  CHAT_SEND_MAX_AGE_MS,
  chatEngineId,
  chatLength,
  chatFileText,
  chatEnginePath,
  chatSignInText,
  type ChatAnswer,
  type ChatCall,
  type ChatDelivery,
  type ChatEnded,
  type ChatFileSend,
  type ChatGot,
  type ChatRead,
  type ChatReadCall,
  type ChatRevoked,
  type ChatSend,
  type ChatSendOutcome,
  type ChatServiceName,
  type ChatServicePlace,
  type ChatUnrevoked,
} from "@clawtrate/core/chat-service";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentCapabilities,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, onTestFinished, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { OWN_HOME, tempDir } from "../../../test/temp-dir.ts";
import type { ChatServiceConfig } from "../src/chat/service-config.ts";
import type { GoogleOptions } from "../src/connections/accounts.ts";
import { startEngine, type ServerClock } from "../src/index.ts";
import type { PersonFolders } from "../src/tools/check-folder.ts";
import type { Snapshot } from "../src/types.ts";
import type { ServiceWaiting, ShellServiceLinks } from "../src/wire/frames.ts";
import { ENGINE_PROTOCOL } from "../src/wire/frames.ts";
import { connect, markOwn, owner, SECRET, type Frame, type Peer } from "./socket.ts";

/** Waits for what a test expects of the other side, less than a test's own time so it says what. */
export const soon = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { timeout: 12_000, interval: 5 });

export const DIRECT: ChatServicePlace = {
  service: "slack",
  installationId: "slack:W1",
  workspaceId: "W1",
  placeId: "U1",
  senderId: "U1",
  audience: "private",
};
export const CHANNEL: ChatServicePlace = { ...DIRECT, placeId: "C1", audience: "shared" };
/** The same person's in another workspace, where they have another id. */
export const OTHER_DIRECT: ChatServicePlace = {
  ...DIRECT,
  installationId: "slack:W2",
  workspaceId: "W2",
  placeId: "U2",
  senderId: "U2",
};
export const OTHER_CHANNEL: ChatServicePlace = {
  ...OTHER_DIRECT,
  placeId: "C2",
  audience: "shared",
};

/** A person's own conversation on Discord goes by their own id, and is in no server. */
export const DISCORD_DIRECT: ChatServicePlace = {
  service: "discord",
  installationId: "discord:100000000000000001",
  workspaceId: "@me",
  placeId: "100000000000000001",
  senderId: "100000000000000001",
  audience: "private",
};
/** The app's own id at Discord, as a sign-in there gives it. */
export const DISCORD_APP = "400000000000000004";
export const DISCORD_CHANNEL: ChatServicePlace = {
  ...DISCORD_DIRECT,
  workspaceId: "200000000000000002",
  placeId: "300000000000000003",
  audience: "shared",
};

/** Discord as far as an engine can tell: what it signs, with a key made for the test. */
export function discord() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url");
  let made = 0;
  const signed = (body: string) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString("hex");
    return { body, signature, timestamp };
  };
  return {
    key: raw.toString("hex"),
    signed,
    /** A command or a press as it comes from the service, for the link's own person. */
    interaction(over: Record<string, unknown> = {}, at = Date.now()) {
      const id = String((BigInt(at - 1_420_070_400_000) << 22n) + BigInt(++made));
      const token = `token-${made}`;
      const body = JSON.stringify({
        id,
        token,
        type: 2,
        channel_id: DISCORD_CHANNEL.placeId,
        guild_id: DISCORD_CHANNEL.workspaceId,
        member: { user: { id: DISCORD_CHANNEL.senderId } },
        data: { name: "ask", options: [{ name: "question", value: "Is the light on?" }] },
        ...over,
      });
      return {
        eventId: id,
        threadId: id,
        reply: { token, until: at + 15 * 60_000 },
        signed: signed(body),
      };
    },
  };
}

type Refusal = { refused: Extract<ChatAnswer, { ok: false }>["why"] };
type Fields<T> = T extends unknown ? Partial<Omit<T, "t" | "linkId">> : never;
type Later = { place: ChatServicePlace; at: number; later?: true };
/** A link being made, from the browser's return to the link. */
interface Request {
  service: ChatServiceName;
  finished?: true;
  /** The direct-message link it goes by, where nobody signed in for it. */
  through?: string;
  /** The link whose channel a bot is to read, in place of a link being made. */
  reads?: string;
  shared?: Later;
}
/** How the event of a link's end is named. */
const ENDED = "ended-";

/** An answer as others in a Discord channel read it, to what `interaction` asks. */
export const underQuestion = (answer: string, question = "Is the light on?") =>
  `**Maple**\n${question && `> ${question}\n`}\n${answer}`;

/** `atEnd` is told how to stop it: the running test, or an end-to-end test that stops it itself. */
export async function chatService(atEnd: (stop: () => void) => unknown = onTestFinished) {
  const http = createServer((request, response) => {
    fileAsked(request, response).catch(() => response.destroy());
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: CHAT_FRAME_MAX_BYTES });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  let events = 0;
  let requests = 0;
  const asked = new Map<string, Request>();
  /** Each delivery whose `got` hasn't come, and each that has: one may come twice. */
  const open = new Set<string>();
  const taken = new Set<string>();
  /** The deliveries that begin something. */
  const runs = new Set<string>();
  /** The files a delivery named, by link: no other is ever given. */
  const named = new Set<string>();
  /** The Slack cards that can still be changed: an offer it keeps, and any that was pressed. */
  const kept = new Set<string>();
  const seen = (request: string, shared: Later) =>
    s.frame({ t: "place", request, name: s.placeName, ...shared });
  const s = {
    origin,
    /** Says no to every connection, as while it is away. */
    away: false,
    /** The version it speaks. An engine of an older one is told so. */
    protocol: CHAT_PROTOCOL as number,
    /** What it says first instead of the truth. */
    hello: {} as Record<string, unknown>,
    ready: {} as Record<string, unknown>,
    /** Every connection tried, and the engine ids that signed in, in order. */
    tried: 0,
    signedIn: [] as string[],
    /** The same at Slack; undefined from a service that doesn't say it. */
    appId: "A0CLAWTRATE" as string | undefined,
    /** The Slack workspace the person signs in to: its name, and their own conversation there. */
    slack: { workspace: "Harbour", direct: DIRECT },
    /** What the place a person uses the app in is called there. */
    placeName: "",
    discordAccount: { person: "Ana", place: DISCORD_DIRECT },
    /** What it answers once a place is linked: with a Discord channel, its server's name. */
    linkedAs: null as unknown,
    socket: undefined as WebSocket | undefined,
    links: new Map<string, ChatServicePlace>(),
    /** The places another engine has, by their ids. */
    elsewhere: new Set<string>(),
    faces: new Map<string, string>(),
    /** Each end the engine hasn't said it has, told at every sign-in until then. */
    ended: new Map<string, ChatEnded>(),
    /** Whether Slack leaves the end of a sign-in open, and what became of it, told at each sign-in. */
    revoking: false,
    revoked: [] as (ChatRevoked | ChatUnrevoked)[],
    /** How far its clock is ahead, for a test that moves the engine's. */
    ahead: 0,
    /** Whether a bot may read its linked Slack channel, the links that do, and what a read gives. */
    canRead: false,
    reading: new Set<string>(),
    messages: (_call: ChatReadCall): ChatRead | Promise<ChatRead> => ({ messages: [] }),
    /** Gives up on each delivery at once, so that every word of one comes too late. */
    slow: false,
    calls: [] as ChatCall[],
    /** The reads it was asked for, refused ones too. */
    reads: () => s.calls.flatMap((call) => (call.kind === "read" ? [call] : [])),
    gots: [] as ChatGot[],
    /** What the engine took as running, by event, until it says what came of it. */
    running: new Set<string>(),
    /** How often it said that it is there. */
    here: 0,
    /** Each send in the order it came, and the ones it passed on: a `sendId` once, for ever. */
    sends: [] as ChatSend[],
    posted: [] as ChatSend[],
    consumed: new Map<string, ChatSendOutcome>(),
    /**
     * What becomes of a send. Slack took it with each word of these: `lost` cuts the line before the
     * answer, `unknown` does too and the service doesn't know later either, `silent` never answers.
     */
    sending: (
      _send: ChatSend,
    ): ChatSendOutcome | "lost" | "unknown" | "silent" | Promise<ChatSendOutcome> => ({
      outcome: "posted",
    }),
    /** Refuses a call, or holds it until the promise ends. */
    calling: (_call: ChatCall): Refusal | undefined | Promise<Refusal | undefined> => undefined,
    frame: (frame: unknown) => s.socket?.send(JSON.stringify(frame)),
    cut: () => s.socket?.terminate(),
    /** The person used the app in a place: the first is the request's, a later one is only said. */
    mention(request: string, place: ChatServicePlace, at = Date.now() + 0.25): void {
      const one = asked.get(request);
      if (one?.finished !== true) return;
      if (one.shared === undefined) one.shared = { place, at };
      else if (one.shared.later || one.shared.place.placeId === place.placeId) return;
      else one.shared.later = true;
      seen(request, one.shared);
    },
    /** The link is over there: said now, and at each sign-in until the engine has it. */
    end(linkId: string, why: ChatEnded): void {
      const place = s.links.get(linkId);
      if (place === undefined) return;
      s.links.delete(linkId);
      s.ended.set(linkId, why);
      const at = Date.now();
      const eventId = `${ENDED}${at}`;
      const removed = { kind: "removed", why, linkId, eventId, sentAt: at, threadId: "" };
      s.frame({ t: "event", ...place, ...removed });
    },
    /** Only the newest word of a workspace is kept. */
    ends(t: "revoked" | "unrevoked", workspaceId = DIRECT.workspaceId): void {
      s.revoking = false;
      s.revoked = s.revoked.filter((one) => one.workspaceId !== workspaceId);
      s.revoked.push({ t, service: "slack", workspaceId });
      s.frame(s.revoked.at(-1));
    },
    /** Hands the engine one thing that happened in the link's place, and gives its event's id. */
    deliver(linkId: string, over: Fields<ChatDelivery> = {}): string {
      const eventId = (over.eventId as string | undefined) ?? `Ev${++events}`;
      const place = s.links.get(linkId) ?? DIRECT;
      if (!s.slow) open.add(`${linkId} ${eventId}`);
      const { press } = over as { press?: string };
      if (
        press === "new-chat" ||
        !("kind" in over) ||
        over.kind === "message" ||
        over.kind === "ask"
      )
        runs.add(eventId);
      if ("files" in over) for (const { id } of over.files ?? []) named.add(`${linkId} ${id}`);
      if ("card" in over) kept.add(String(over.card));
      // What is asked about one message at Slack is answered at an address of its own.
      const token = `https://slack.example/answers/${eventId}`;
      const own = place.service === "slack" && "kind" in over && over.kind === "ask";
      s.frame({
        t: "event",
        ...place,
        ...(own && { audience: "private", reply: { token, until: Date.now() + 30 * 60_000 } }),
        linkId,
        eventId,
        // Slack's times have parts of a millisecond.
        sentAt: Date.now() + s.ahead + (place.service === "slack" ? 0.25 : 0),
        threadId: `100.${events}`,
        // A plain message of a person's own conversation is written in it.
        ...(place.service === "slack" &&
          place.audience === "private" &&
          !("kind" in over) && { direct: true }),
        kind: "message",
        text: "Is the light on?",
        files: [],
        ...((press === "post" || press === "dont") && {
          until: Date.now() + s.ahead + CHAT_PRESS_MS,
        }),
        ...over,
      });
      return eventId;
    },
    got: (eventId: string) =>
      soon(() => {
        const got = s.gots.find((each) => each.eventId === eventId);
        if (got === undefined) throw new Error(`No word of ${eventId}.`);
        return got.result;
      }),
    /** The words posted for everyone in the place, in order. */
    texts: () => s.posted.flatMap(({ what }) => (what.as === "post" ? [what.text] : [])),
    cards: () => s.posted.flatMap(({ what }) => (what.as === "card" ? [what] : [])),
    /** A person's files by their id, and those an engine handed over, with what each was for. */
    files: new Map<string, string | Uint8Array>(),
    handed: [] as { linkId: string; id: string; name: string; text: string; send?: ChatFileSend }[],
    /** How it answers a request for a file, or a file handed over, instead of taking it. */
    filing: (_method: string): number | undefined | Promise<undefined> => undefined,
  };

  const fileAsked = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { headers, method = "", url = "" } = request;
    const of = (name: string) => String(headers[`x-clawtrate-${name}`] ?? "");
    const pieces: Buffer[] = [];
    for await (const piece of request) pieces.push(piece as Buffer);
    const [, , linkId = "", fileId] = url.split("/");
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: of("key") },
      format: "jwk",
    });
    const said = chatFileText(
      {
        origin,
        method: method as "GET" | "POST",
        path: url,
        at: Number(of("at")),
        name: of("name"),
        size: of("size"),
        send: of("send"),
      },
      Number(of("protocol")),
    );
    const known = verify(null, Buffer.from(said), key, Buffer.from(of("signature"), "base64url"));
    const late = Math.abs(Date.now() + s.ahead - Number(of("at"))) > 5 * 60_000;
    if (!known || late || !s.links.has(linkId)) return void response.writeHead(401).end();
    const refused = await s.filing(method);
    if (refused !== undefined) return void response.writeHead(refused).end();
    if (method === "GET") {
      const bytes = named.has(`${linkId} ${fileId}`) ? s.files.get(fileId ?? "") : undefined;
      return void response.writeHead(bytes === undefined ? 404 : 200).end(bytes);
    }
    const text = Buffer.concat(pieces).toString();
    if (Buffer.byteLength(text) !== Number(of("size"))) return void response.writeHead(400).end();
    if (Buffer.byteLength(text) > CHAT_FILE_MAX_BYTES[s.links.get(linkId)!.service])
      return void response.writeHead(413).end();
    const id = `F-out-${s.handed.length + 1}`;
    const send = of("send") === "" ? undefined : (JSON.parse(of("send")) as ChatFileSend);
    if (send && Math.abs(Date.now() + s.ahead - send.at) > CHAT_SEND_MAX_AGE_MS)
      return void response.end(JSON.stringify({ outcome: "failed", why: "too-late" }));
    s.handed.push({
      linkId,
      id,
      name: decodeURIComponent(of("name")),
      text,
      ...(send && { send }),
    });
    response.end(JSON.stringify(send ? { outcome: "posted" } : { id }));
  };

  /** Why it takes a send no further, whatever Slack or Discord would do. */
  const failure = ({ at, linkId, reply, what }: ChatSend): string | undefined => {
    if (!(Math.abs(Date.now() + s.ahead - at) <= CHAT_SEND_MAX_AGE_MS)) return "too-late";
    const place = s.links.get(linkId);
    if (place === undefined) return "not-linked";
    const slack = place.service === "slack";
    if (slack && reply !== undefined && !reply.startsWith("https://slack.example/answers/"))
      return "too-late";
    switch (what.as) {
      case "post":
      case "card":
        if (what.as === "post" && what.text.trim() === "") return "refused";
        return chatLength(place.service, what.text) >
          (what.as === "card" ? CHAT_CARD_MAX : CHAT_PART_MAX)[place.service]
          ? "too-long"
          : undefined;
      case "files":
        return what.files.every((id) => s.handed.some((each) => each.id === id))
          ? undefined
          : "refused";
      case "offer":
        if (slack && what.text.length > 500) return "refused";
        kept.add(what.card);
        return undefined;
      case "card-gone":
        // Slack lets only a press change what one person alone sees.
        return slack && !kept.delete(what.card) ? "too-late" : undefined;
      default:
        return undefined;
    }
  };

  const answer = async (socket: WebSocket, call: ChatCall): Promise<void> => {
    s.calls.push(call);
    const { id } = call;
    const say = (value: unknown) =>
      socket.readyState === socket.OPEN &&
      socket.send(JSON.stringify({ t: "answer", id, ok: true, value }));
    const refuse = (why: Refusal["refused"]) =>
      socket.send(JSON.stringify({ t: "answer", id, ok: false, why }));
    const refused = await s.calling(call);
    if (refused) return refuse(refused.refused);
    switch (call.kind) {
      case "start": {
        const request = `${s.signedIn.at(-1)}.r${++requests}`;
        asked.set(request, { service: call.service });
        return void say({
          request,
          url: `${origin}/link/${request}`,
          until: Date.now() + s.ahead + 600_000,
        });
      }
      case "channel": {
        // Whose it is comes from the link: only their direct messages here prove a person.
        const by = s.links.get(call.linkId);
        if (by?.audience !== "private") return refuse("refused");
        const request = `${s.signedIn.at(-1)}.r${++requests}`;
        asked.set(request, { service: by.service, finished: true, through: call.linkId });
        return void say({ request, until: Date.now() + s.ahead + 600_000 });
      }
      case "finish": {
        const request = asked.get(call.request);
        if (request === undefined) return refuse("expired");
        if (request.finished) return refuse("used");
        if (call.code !== "good") return refuse("refused");
        if (request.reads !== undefined) {
          asked.delete(call.request);
          s.reading.add(request.reads);
          return void say({ reading: request.reads, name: s.placeName });
        }
        request.finished = true;
        // The person's own conversation alone, and no name of any place. Discord names the person.
        return void say(
          request.service === "slack"
            ? {
                workspace: s.slack.workspace,
                person: "",
                ...(s.appId !== undefined && { appId: s.appId }),
                places: [{ place: s.slack.direct, name: "" }],
              }
            : {
                ...{ workspace: "", person: s.discordAccount.person, appId: DISCORD_APP },
                places: [{ place: s.discordAccount.place, name: "" }],
              },
        );
      }
      case "link": {
        const request = asked.get(call.request);
        const own = request?.service === "slack" ? s.slack.direct : s.discordAccount.place;
        const places = [request?.through === undefined ? own : undefined, request?.shared?.place];
        const place = places.find((one) => one?.placeId === call.placeId);
        if (request === undefined) return refuse("expired");
        if (request.through !== undefined && !s.links.has(request.through))
          return refuse("expired");
        if (!request.finished || place === undefined) return refuse("refused");
        const there = s.links.get(call.linkId);
        if (call.keeps) {
          if (there?.placeId !== place.placeId || there.senderId !== place.senderId)
            return refuse("refused");
          asked.delete(call.request);
          return void say(s.linkedAs);
        }
        if (there !== undefined) return refuse("used");
        if (s.elsewhere.has(place.placeId) && !call.instead) return refuse("elsewhere");
        s.elsewhere.delete(place.placeId);
        // The person's place goes to its newer link, and the engine of the older one hears of it
        // before this is answered.
        for (const [linkId, each] of s.links)
          if (each.placeId === place.placeId && each.senderId === place.senderId)
            s.end(linkId, "moved");
        asked.delete(call.request);
        s.links.set(call.linkId, place);
        s.faces.set(call.linkId, call.face.name);
        return void say(s.linkedAs);
      }
      case "face":
        if (!s.links.has(call.linkId)) return refuse("refused");
        s.faces.set(call.linkId, call.face.name);
        return void say(null);
      case "end":
        s.links.delete(call.linkId);
        return void say(s.revoking && s.links.size === 0 ? { revoking: true } : null);
      case "read-on": {
        const place = s.links.get(call.linkId);
        if (!s.canRead || place?.service !== "slack" || place.audience !== "shared")
          return refuse("refused");
        const request = `${s.signedIn.at(-1)}.r${++requests}`;
        asked.set(request, { service: "slack", reads: call.linkId });
        return void say({
          request,
          url: `${origin}/link/${request}`,
          until: Date.now() + s.ahead + 600_000,
        });
      }
      case "read-off":
        s.reading.delete(call.linkId);
        return void say(null);
      case "read":
        if (!s.reading.has(call.linkId)) return void say({ messages: null, why: "off" });
        return void say(await s.messages(call));
      case "cancel":
        asked.delete(call.request);
        return void say(null);
      case "send": {
        s.sends.push(call);
        const { as } = call.what;
        const over = as === "status" && call.what.status !== "working";
        if (call.eventId !== undefined && (as === "card" || over)) s.running.delete(call.eventId);
        const before = s.consumed.get(call.sendId);
        if (before) return void say(before);
        s.consumed.set(call.sendId, { outcome: "uncertain" });
        const why = failure(call);
        if (why !== undefined) {
          const failed = { outcome: "failed", why } as ChatSendOutcome;
          s.consumed.set(call.sendId, failed);
          return void say(failed);
        }
        const sent = await s.sending(call);
        if (sent === "lost" || sent === "unknown" || sent === "silent") {
          s.posted.push(call);
          if (sent === "lost") s.consumed.set(call.sendId, { outcome: "posted" });
          return void (sent !== "silent" && socket.terminate());
        }
        if (sent.outcome === "posted") s.posted.push(call);
        s.consumed.set(call.sendId, sent);
        return void say(sent);
      }
    }
  };

  /** An end is told until the engine names one. Its word of a delivery given up on is too late. */
  const heard = (got: ChatGot): void => {
    s.gots.push(got);
    const { eventId, linkId, result } = got;
    if (eventId.startsWith(ENDED)) return void s.ended.delete(linkId);
    const name = `${linkId} ${eventId}`;
    if (open.delete(name)) {
      taken.add(name);
      if (result === "running" && runs.has(eventId)) s.running.add(eventId);
    } else if (result !== "duplicate" && !taken.has(name)) s.frame({ t: "late", linkId, eventId });
  };

  http.on("upgrade", (request, tcp, head) => {
    s.tried++;
    if (s.away) return tcp.destroy();
    wss.handleUpgrade(request, tcp, head, (socket) => {
      const nonce = randomBytes(24).toString("base64url");
      let engineId: string | undefined;
      socket.on("error", () => {});
      socket.send(JSON.stringify({ t: "hello", protocol: s.protocol, origin, nonce, ...s.hello }));
      socket.on("message", (data) => {
        const frame = JSON.parse(String(data)) as Record<string, unknown>;
        if (engineId !== undefined) {
          if (frame.t === "got") return heard(frame as unknown as ChatGot);
          if (frame.t === "here") return void (s.here += 1);
          return void answer(socket, frame as unknown as ChatCall);
        }
        const key = String(frame.key);
        const known = verify(
          null,
          Buffer.from(chatSignInText({ origin, nonce }, Number(frame.protocol))),
          createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key }, format: "jwk" }),
          Buffer.from(String(frame.signature), "base64url"),
        );
        if (!known || request.url !== chatEnginePath(chatEngineId(key)!)) return socket.terminate();
        if (Number(frame.protocol) < s.protocol) return socket.close(CHAT_OUTDATED);
        engineId = chatEngineId(key)!;
        s.signedIn.push(engineId);
        s.socket = socket;
        const ended = [...s.ended].map(([linkId, why]) => ({ linkId, why }));
        const links = [...s.links.keys()];
        socket.send(
          JSON.stringify({
            t: "ready",
            engineId,
            at: Date.now() + s.ahead,
            links,
            ended,
            stopped: [],
            ...(s.canRead && { reads: true, reading: [...s.reading] }),
            ...s.ready,
          }),
        );
        for (const [request, { shared }] of asked) if (shared) seen(request, shared);
        for (const word of s.revoked) s.frame(word);
      });
    });
  });
  atEnd(() => {
    for (const each of wss.clients) each.terminate();
    http.closeAllConnections();
    http.close();
  });
  return s;
}

export type ChatStandIn = Awaited<ReturnType<typeof chatService>>;

/** What a run says: its one message, or each step of it. */
export type Said = string | readonly ScriptStep[];

/** The real time and timers, and any step ahead of them a test takes. */
export function steppedClock(): ServerClock & {
  advance(ms: number): void;
  /** The times something is set for. */
  due(): number[];
} {
  let ahead = 0;
  const timers = new Set<{ at: number; fire: () => void }>();
  const now = () => Date.now() + ahead;
  return {
    now,
    after(ms, fn) {
      const timer = {
        at: now() + ms,
        fire: () => {
          clearTimeout(real);
          if (timers.delete(timer)) fn();
        },
      };
      const real = setTimeout(timer.fire, Math.min(ms, 2 ** 31 - 1)).unref();
      timers.add(timer);
      return () => {
        clearTimeout(real);
        timers.delete(timer);
      };
    },
    due: () => [...timers].map(({ at }) => at),
    advance(ms) {
      ahead += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at))
        if (timer.at <= now()) timer.fire();
    },
  };
}

/** A client's side of its socket: the newest shell it was sent, and what it asks. */
function talk(peer: Peer) {
  let shell: Frame = {};
  let ids = 0;
  const answers = new Map<string, (frame: Frame) => void>();
  void (async () => {
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "shell") shell = frame;
      else if (frame.t === "task.snapshot") answers.get(`task ${String(frame.taskId)}`)?.(frame);
      else if (typeof frame.id === "string") answers.get(frame.id)?.(frame);
    }
    // It reads until the connection closes.
  })().catch(() => {});
  peer.send({ t: "follow", stream: "shell" });
  return {
    shell: () => shell,
    /** The tasks made since, without the main one each bot has. */
    tasks: () =>
      (
        (shell.tasks ?? []) as { id: string; botId: string; title: string; isMain: boolean }[]
      ).filter(({ isMain }) => !isMain),
    /** A task as it is now. */
    snapshot: (taskId: string) =>
      new Promise<Pick<Snapshot, "messages" | "turns" | "items" | "requests">>((resolve) => {
        answers.set(`task ${taskId}`, (frame) => resolve(frame as never));
        peer.send({ t: "follow", stream: "task", taskId });
        peer.send({ t: "unfollow", stream: "task", taskId });
      }),
    ask: (t: "call" | "command" | "read", kind: string, payload: object = {}) =>
      new Promise<Frame>((resolve) => {
        const id = `ask-${++ids}`;
        answers.set(id, resolve);
        peer.send({ t, id, kind, payload });
      }),
  };
}

/** A whole engine before the stand-in, with two ready bots, Maple and Cedar. */
export async function chatEngine(
  service: ChatStandIn,
  {
    home = tempDir("chat-service-"),
    clock = steppedClock(),
    config,
    pushUrl,
    google,
    answer = () => "The light is on.",
    stoppable = true,
    can = () => ({}),
    program,
    opening,
    look,
    serial,
    personFolders,
  }: {
    home?: string;
    clock?: ReturnType<typeof steppedClock>;
    /** The service alone, with work from direct messages, when left out. */
    config?: ChatServiceConfig | null;
    pushUrl?: string;
    /** A stand-in for Google, for an engine whose bots may use an account. */
    google?: GoogleOptions;
    /** One it has to wait for holds its run until then. */
    answer?: (given: string) => Said | Promise<Said>;
    /** False for a program that doesn't take a Stop: the run then ends as failed. */
    stoppable?: boolean;
    /** What its agent can, as its program was last looked at. */
    can?: () => Partial<AgentCapabilities>;
    /** Opens its sessions in place of the scripted agent. */
    program?: Pick<AgentAdapter, "openSession">;
    /** What a session waits for before it opens. */
    opening?: (input: OpenSessionInput) => Promise<void> | undefined;
    /** What a look at its agent's program finds. */
    look?: AgentAdapter["look"];
    /** The serial number of the Mac it is on, by which a copied home is found. */
    serial?: string;
    /** The folders macOS asks about, for an engine in the app on a Mac. */
    personFolders?: PersonFolders;
  } = {},
) {
  const opened: OpenSessionInput[] = [];
  const agent: AgentAdapter = {
    kind: "codex",
    capabilities: () => ({
      ...new ScriptedAgent({ turns: [] }).capabilities(),
      answersOnly: true as const,
      ...can(),
    }),
    ...(look !== undefined && { look }),
    async openSession(input) {
      opened.push(input);
      await opening?.(input);
      if (program !== undefined) return program.openSession(input);
      // Each turn's script is made as it starts, from what the turn is given.
      const turns: (readonly ScriptStep[])[] = [];
      const session = await new ScriptedAgent({
        turns,
        sessionId: `s${opened.length}`,
        clock: { sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()) },
      }).openSession(input);
      const start = session.startTurn.bind(session);
      return Object.assign(session, {
        startTurn: async (given: Parameters<typeof start>[0]) => {
          const said = await answer(JSON.stringify(given));
          turns.push(typeof said === "string" ? [{ type: "say", pieces: [said] }] : said);
          return start(given);
        },
        ...(!stoppable && {
          interruptTurn: () => Promise.reject(new Error("It can't be stopped.")),
        }),
      });
    },
  };
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([["codex", agent]]),
    env: OWN_HOME,
    clock,
    ...(pushUrl !== undefined && { pushUrl }),
    ...(google !== undefined && { google }),
    ...(serial !== undefined && { serial: async () => serial }),
    ...(personFolders && { personFolders }),
    ...(config !== null && { chat: config ?? { origin: service.origin, work: true } }),
  });
  let closed = false;
  const close = async () => {
    if (!closed) await engine.close();
    closed = true;
  };
  onTestFinished(close);
  const me = await owner(engine.port);
  const { ask, shell, snapshot, tasks } = talk(me);
  const call = async <T = null>(kind: string, payload: object = {}): Promise<T> => {
    const answered = await ask("call", `serviceLinks.${kind}`, payload);
    if (answered.ok !== true) throw new Error(String(answered.reason));
    return answered.value as T;
  };
  const f = {
    home,
    clock,
    engine,
    close,
    opened,
    ask,
    call,
    shell,
    snapshot,
    tasks,
    /** A phone paired with the owner's code, which nobody said is theirs. */
    async device() {
      const made = await ask("call", "device.code.create");
      const { code } = made.value as { code: string };
      const peer = await connect(engine.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Phone" } });
      const welcome = await peer.next();
      expect(welcome).toMatchObject({ t: "welcome" });
      return {
        ...talk(peer),
        deviceId: String((welcome.device as Frame).id),
        leave: () => peer.socket.close(),
        /** The owner's app says it is theirs, with the code it shows. */
        marked: () => markOwn(me, peer, String((welcome.device as Frame).id)),
      };
    },
    links: () => shell().serviceLinks as ShellServiceLinks | undefined,
    waiting: () => call<ServiceWaiting[]>("waiting"),
    /** Cancel, pressed beside the linking this app shows. */
    cancel: () => call("cancel", { linkingId: f.links()?.linkingId }),
    /** Links the bot to `placeId`, step by step as a person does, and gives the link's id. */
    async link(placeId = DIRECT.placeId, botId = "maple", replaces: string | null = null) {
      const place = [CHANNEL, OTHER_CHANNEL, DISCORD_DIRECT, DISCORD_CHANNEL].find(
        (each) => each.placeId === placeId,
      );
      const { request } = await call<{ request: string; url: string }>("start", {
        service: place?.service ?? "slack",
      });
      await call("finish", { request, code: "good" });
      if (place?.audience === "shared") service.mention(request, place);
      await soon(() => expect(f.links()?.linking).toMatchObject({ step: "confirm", placeId }));
      const was = f.links()?.links.find(({ id }) => id === replaces)?.botId ?? null;
      const confirm = { request, placeId, botId, replaces, was };
      const made = await call<{ linkId: string }>("confirm", confirm);
      return made.linkId;
    },
  };
  await soon(() => expect(shell().t).toBe("shell"));
  const made = (shell().bots as unknown[] | undefined) ?? [];
  if (made.length === 0)
    for (const name of ["Maple", "Cedar"])
      await ask("command", "bot.create", { name, job: `Is ${name}.`, agent: "codex" });
  await soon(() =>
    expect((shell().bots as { status: string }[]).map((bot) => bot.status)).toEqual([
      "ready",
      "ready",
    ]),
  );
  return f;
}
