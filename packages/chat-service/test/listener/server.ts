// A Discord server with a linked person in it: the service on its Node host, the listener beside it
// and the stand-in gateway, with the steps most tests begin with.
import { generateKeyPairSync, sign } from "node:crypto";
import type { ChatDelivery, ChatGot, ChatStarted } from "@clawtrate/core";
import { expect, vi } from "vitest";
import { startListener, type Listener, type Resume } from "../../src/listener/listener.ts";
import { engineKey, type StandInEngine } from "../stand-ins.ts";
import { APP, createWorld, FACE, ORIGIN } from "../world.ts";
import { AGAIN, createGatewayStandIn, LOGIN, ME } from "./gateway-stand-in.ts";

export const BEA = "800000000000000001";
export const EVE = "800000000000000002";
export const SERVER = "500000000000000001";
export const CHANNEL = "600000000000000001";
export const OTHER_CHANNEL = "600000000000000002";
export const DIRECT = "610000000000000001";

export const soon = (check: () => void) => vi.waitFor(check, { timeout: 8_000, interval: 10 });

let count = 0;
/** An id of Discord's, which carries its time. */
export const idAt = (ms: number) =>
  String((BigInt(ms - 1_420_070_400_000) << 22n) + BigInt((count += 1) % 4_096));

export async function createServer({
  origin = ORIGIN,
  reads,
}: { origin?: string; reads?: true } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const world = await createWorld({
    listenerKey: publicKey.export({ format: "jwk" }).x!,
    origin,
    ...(reads && { reads }),
  });
  const gateway = await createGatewayStandIn();
  const pauses: number[] = [];
  const listeners: Listener[] = [];
  const opened: WebSocket[] = [];
  let presses = 0;

  const server = {
    world,
    gateway,
    pauses,
    /** The sockets the listener opened to the service. */
    opened,
    listen(
      given: {
        session?: Resume | null;
        key?: typeof privateKey;
        login?: string;
        /** Where something else stands in the service's place. */
        port?: number;
        /** In place of the short waits. */
        pause?: () => Promise<unknown>;
        /** How far its own clock is behind. */
        behind?: number;
      } = {},
    ) {
      const listener = startListener({
        origin,
        login: given.login ?? LOGIN,
        sign: (text) =>
          sign(null, Buffer.from(text), given.key ?? privateKey).toString("base64url"),
        open(url) {
          const { hostname, pathname, search } = new URL(url);
          const discord = hostname.endsWith(".discord.gg");
          const gone = gateway.control.gone && hostname === new URL(AGAIN).hostname;
          const port = discord ? (gone ? 1 : gateway.port) : (given.port ?? world.host.port);
          const socket = new WebSocket(`ws://127.0.0.1:${port}${pathname}${search}`);
          if (!discord) opened.push(socket);
          return socket;
        },
        fetch: ((input: string, init: RequestInit) =>
          gateway.fetch(new URL(input), init)) as typeof fetch,
        // Waits are written down, and are short.
        pause: (ms) => {
          pauses.push(ms);
          return given.pause?.() ?? new Promise((resolve) => setTimeout(resolve, 20));
        },
        random: () => 0.5,
        now: () => world.now() - (given.behind ?? 0),
        log: (line) => void world.lines.push(line),
        session: given.session ?? null,
      });
      listeners.push(listener);
      return listener;
    },
    ready: (listener: Listener) =>
      soon(() => expect(listener.health()).toContain("discord=1 service=1")),

    async signIn(engine: StandInEngine, user = BEA) {
      const started = await engine.call({ kind: "start", service: "discord" });
      const { request, url } = (started as { value: ChatStarted }).value;
      const browser = await world.open(url);
      const code = `code-${user}`;
      world.discord.people.set(code, { id: user, global_name: "canary-person" });
      const state = browser.there!.searchParams.get("state")!;
      const back = await world.get(`/discord/return?${new URLSearchParams({ code, state })}`, {
        cookie: browser.cookie,
      });
      const own = /code=([A-Za-z0-9_-]+)"/.exec(await back.text())![1]!;
      expect(await engine.call({ kind: "finish", request, code: own })).toMatchObject({ ok: true });
      return request;
    },
    /**
     * A sign-in and, for a channel of the server, its command: what is left is to say yes, also
     * where another engine has the place.
     */
    async linking(
      engine: StandInEngine,
      where: "direct" | "channel",
      linkId = "link-1",
      user = BEA,
    ) {
      const request = await server.signIn(engine, user);
      if (where === "channel") await server.uses(engine, user);
      const placeId = where === "channel" ? CHANNEL : user;
      return { kind: "link", linkId, request, placeId, face: FACE, instead: true };
    },
    /** The person types the link command in the channel. */
    async uses(engine: StandInEngine, user = BEA) {
      const data = { type: 1, name: "clawtrate", options: [{ type: 1, name: "link" }] };
      await world.post(server.interaction({ type: 2, channel_id: CHANNEL, data }, user));
      await engine.seen("place");
    },
    /** Links the person's direct conversation, or a channel of the server. */
    async link(engine: StandInEngine, where: "direct" | "channel", linkId = "link-1", user = BEA) {
      const given = await server.linking(engine, where, linkId, user);
      expect(await engine.call(given)).toMatchObject({ ok: true });
    },
    engine: (got?: (delivery: ChatDelivery) => ChatGot["result"] | null, own = engineKey()) =>
      world.engine(got ? { got } : {}, own),

    interaction: (more: object, user = BEA) =>
      world.discord.request(
        "/discord/interactions",
        {
          id: idAt(world.now()),
          application_id: APP,
          token: `canary-press-${(presses += 1)}`,
          guild_id: SERVER,
          member: { user: { id: user, username: "canary-name" } },
          ...more,
        },
        world.now(),
      ),
    /**
     * A press on a button that stands in a thread, and what the person sees at once. `message` is
     * for one on a message that everyone there sees, or the message itself.
     */
    async press(custom_id: string, thread: string, user = BEA, message?: string | object) {
      const answer = await world.post(
        server.interaction(
          {
            type: 3,
            channel_id: thread,
            channel: { id: thread, parent_id: CHANNEL },
            ...(message && {
              message: typeof message === "string" ? { id: message, flags: 4 } : message,
            }),
            data: { component_type: 2, custom_id },
          },
          user,
        ),
      );
      return (await answer.json()) as { type: number; data?: { content: string; flags: number } };
    },

    message: (more: Record<string, unknown> = {}, at = world.now()) => ({
      id: idAt(at),
      type: 0,
      channel_id: CHANNEL,
      guild_id: SERVER,
      author: { id: BEA, username: "canary-name", global_name: "canary-global" },
      content: `<@${ME}> canary-question`,
      mentions: [{ id: ME }],
      mention_roles: [],
      mention_everyone: false,
      attachments: [],
      edited_timestamp: null,
      channel_type: 0,
      ...more,
    }),
    direct: (content: string, more: Record<string, unknown> = {}) => {
      const { guild_id: _, ...message } = server.message({
        channel_id: DIRECT,
        channel_type: 1,
        mentions: [],
        content,
        ...more,
      });
      return message;
    },
    /** What the engine wants said about a delivery, with no address but its thread. */
    send: (engine: StandInEngine, delivery: ChatDelivery, what: object, more: object = {}) =>
      engine.call({
        kind: "send",
        sendId: world.sendId(),
        linkId: delivery.linkId,
        threadId: delivery.threadId,
        eventId: delivery.eventId,
        at: world.now(),
        what,
        ...more,
      }),
    /** What only the person sees: the answers to their own presses. */
    theirs: () => world.discord.calls.filter(({ call }) => call.includes("/webhooks/")),

    async close() {
      for (const one of listeners) one.stop();
      await gateway.close();
      await world.close();
      await Promise.all(listeners.map(({ done }) => done));
    },
  };
  return server;
}
export type Server = Awaited<ReturnType<typeof createServer>>;
