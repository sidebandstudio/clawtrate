// One service on the Node host with its stand-ins, and the steps most tests begin with.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sign } from "node:crypto";
import { CHAT_PROTOCOL, chatFileText, type ChatFinished, type ChatStarted } from "@clawtrate/core";
import { expect, vi } from "vitest";
import { startNodeHost, type NodeHost } from "./node-host.ts";
import {
  connectEngine,
  createDiscordStandIn,
  createSlackStandIn,
  engineKey,
  SIGNING_SECRET,
  slackRequest,
  type EngineKey,
  type StandInEngine,
} from "./stand-ins.ts";
import { LINES } from "../src/words.ts";

export const ORIGIN = "https://chat.example.com";
export const FACE = {
  name: "Otto",
  picture: "https://clawtrate.dev/assets/bots/otto.png",
};
export const APP = "900000000000000001";
export const TEAM = "T0TEAM";
export const TEAM_NAME = "Canary Team";
export const ANA = "U0ANA";

/** The two values the browser hands back to the app when the person declines. */
export async function declined(back: Response) {
  const page = await back.text();
  expect(page).toContain("<h1>Nothing was linked</h1>");
  const href = /href="(clawtrate:\/\/chat-link\?[^"]+)">Go back to Clawtrate<\/a>/.exec(page)?.[1];
  expect(href).toBeDefined();
  const values = new URL(href!.replaceAll("&amp;", "&")).searchParams;
  expect([...values.keys()]).toEqual(["request", "code"]);
  expect(values.get("code")).toBeTruthy();
  return { request: values.get("request")!, code: values.get("code")! };
}

export async function createWorld({
  origin = ORIGIN,
  reads,
  ...more
}: { listenerKey?: string; origin?: string; reads?: true } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "chat-service-"));
  const discord = createDiscordStandIn();
  const slack = createSlackStandIn(discord.fetch);
  const lines: string[] = [];
  let shift = 0;
  let still: number | undefined;
  // Each look at the clock is a millisecond after the one before, as on a slow machine, so what two
  // of them decide between comes out the same on every one.
  const now = () => (still ?? Date.now()) + (shift += 1);
  let host: NodeHost;
  const start = async (seal = 7) => {
    host = await startNodeHost({
      database: join(folder, "kept.sqlite"),
      sealKey: Buffer.alloc(32, seal).toString("base64url"),
      settings: {
        origin,
        slack: {
          clientId: "stand-in-client",
          clientSecret: "stand-in-client-secret",
          signingSecret: SIGNING_SECRET,
          ...(reads && { reads }),
        },
        discord: {
          applicationId: APP,
          publicKey: discord.publicKey,
          clientSecret: "stand-in-discord-secret",
          ...more,
        },
      },
      fetch: slack.fetch,
      now,
      log: (line) => lines.push(line),
      pressMs: () => world.pressMs,
      protocol: () => world.protocol,
    });
  };
  await start();
  const engines: StandInEngine[] = [];
  let events = 0;
  let stamp = 1_700_000_000;

  const world = {
    /** How long a press waits for its engine, in place of the real time. */
    pressMs: undefined as number | undefined,
    /** The version the service speaks, when that isn't the engine's. */
    protocol: undefined as number | undefined,
    slack,
    discord,
    lines,
    now,
    /** Moves the clock; nothing waits. */
    pass: (ms: number) => void (shift += ms),
    /** From now on only `pass` moves it, so what a slow machine takes for a step doesn't count. */
    still: () => void (still = Date.now()),
    /** What the store has of the questions that wait for their computer. */
    waiting: (): Record<string, unknown>[] =>
      host
        .inRooms()
        .split("\n")
        .flatMap((row) => {
          const { key, value } = JSON.parse(row || "{}") as { key?: string; value: string };
          return key === "held" ? (JSON.parse(value) as Record<string, unknown>[]) : [];
        }),
    get host() {
      return host;
    },
    /** With another `seal` nothing that was sealed before can be opened. */
    restart: async (seal?: number) => {
      await host.close();
      await start(seal);
    },
    get: (path: string, headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${host.port}${path}`, { headers, redirect: "manual" }),
    post: ({ path, init }: { path: string; init: RequestInit }) =>
      fetch(`http://127.0.0.1:${host.port}${path}`, init),
    engine: async (
      options: Parameters<typeof connectEngine>[2] = {},
      own: EngineKey = engineKey(),
    ) => {
      const made = await connectEngine(host.port, own, options);
      engines.push(made);
      return made;
    },
    /** A person in Slack says yes: what Slack sends their browser back with. */
    approve(user = ANA, team = TEAM, name = TEAM_NAME, token = `xoxb-${team}`) {
      const code = `slack-code-${slack.codes.size}-${Math.random().toString(36).slice(2)}`;
      slack.codes.set(code, { team, name, user, token });
      return code;
    },
    /** Opens a request's address in a new browser, as far as Slack's own page. */
    async open(url: string) {
      const opened = await world.get(new URL(url).pathname);
      const cookie = opened.headers.get("set-cookie")?.split(";")[0] ?? "";
      const there = opened.headers.get("location");
      return {
        status: opened.status,
        cookie,
        header: opened.headers.get("set-cookie") ?? "",
        there: there === null ? null : new URL(there),
      };
    },
    async comeBack(state: string, cookie: string, code: string) {
      const back = await world.get(`/slack/return?${new URLSearchParams({ code, state })}`, {
        cookie,
      });
      const page = await back.text();
      const link = /href="(clawtrate:[^"]+)"/.exec(page)?.[1]?.replaceAll("&amp;", "&");
      const values = link === undefined ? null : new URL(link).searchParams;
      return { status: back.status, page, code: values?.get("code") ?? null };
    },
    /** From `start` to what `finish` answers. */
    async signIn(engine: StandInEngine, user = ANA, team = TEAM) {
      const started = await engine.call({ kind: "start", service: "slack" });
      const { request, url } = (started as { value: ChatStarted }).value;
      const browser = await world.open(url);
      const code = world.approve(user, team);
      const back = await world.comeBack(
        browser.there!.searchParams.get("state")!,
        browser.cookie,
        code,
      );
      const finished = await engine.call({ kind: "finish", request, code: back.code });
      expect(finished.ok).toBe(true);
      return { request, finished: (finished as { value: ChatFinished }).value };
    },
    /** Links a person's own conversation, with their yes to it where another engine has it. */
    async link(
      engine: StandInEngine,
      { user = ANA, team = TEAM, linkId = "link-1", face = FACE } = {},
    ) {
      const { request, finished } = await world.signIn(engine, user, team);
      const { placeId } = finished.places[0]!.place;
      const given = { kind: "link", linkId, request, placeId, face, instead: true };
      expect(await engine.call(given)).toMatchObject({ ok: true });
      await world.greeted(face.name);
      return linkId;
    },
    /** The hello in a conversation just linked is there, and isn't counted among what follows. */
    async greeted(bot = FACE.name) {
      const { calls } = world.slack;
      const at = () => calls.findIndex(({ body }) => body.text === LINES.hello(bot));
      await vi.waitFor(() => expect(at()).not.toBe(-1));
      await world.host.settled();
      return calls.splice(at(), 1)[0]!;
    },
    /** A person at Discord and their bot, in their own messages or, with `channel`, in a server. */
    async linkDiscord(engine: StandInEngine, person: string, channel?: string) {
      const started = await engine.call({ kind: "start", service: "discord" });
      const { request, url } = (started as { value: ChatStarted }).value;
      const { there, cookie } = await world.open(url);
      discord.people.set("code-1", { id: person, global_name: "Bea" });
      const state = there!.searchParams.get("state")!;
      const back = await world.get(
        `/discord/return?${new URLSearchParams({ code: "code-1", state })}`,
        { cookie },
      );
      const code = /code=([A-Za-z0-9_-]+)"/.exec(await back.text())![1]!;
      expect(await engine.call({ kind: "finish", request, code })).toMatchObject({ ok: true });
      if (channel !== undefined) {
        const data = { type: 1, name: "clawtrate", options: [{ type: 1, name: "link" }] };
        await world.discordCommand(person, data, { channel_id: channel, guild_id: "5000000001" });
        await engine.seen("place");
      }
      const link = { kind: "link", linkId: "link-1", request, face: FACE, instead: true };
      expect(await engine.call({ ...link, placeId: channel ?? person })).toMatchObject({
        ok: true,
      });
    },
    /** What Discord sends for a command or a press, and what it is answered. */
    async discordCommand(person: string, data: object, more: object = {}) {
      const given = {
        id: `7${String((events += 1)).padStart(17, "0")}`,
        application_id: APP,
        type: 2,
        token: `token-${events}`,
        channel_id: "600000000000000001",
        user: { id: person, username: "canary-name" },
        data,
        ...more,
      };
      const answer = await world.post(discord.request("/discord/interactions", given, now()));
      return (await answer.json()) as { type: number; data?: { content?: string } };
    },
    event: (event: object, more: object = {}) =>
      slackRequest(
        "/slack/events",
        {
          type: "event_callback",
          team_id: TEAM,
          event_id: `Ev${(events += 1)}`,
          event_time: Math.floor(now() / 1000),
          event,
          ...more,
        },
        now(),
      ),
    slackAction: (payload: object, user = ANA) =>
      slackRequest(
        "/slack/actions",
        { team: { id: TEAM }, user: { id: user, name: "canary-7f3a" }, ...payload },
        now(),
      ),
    /** A file's own request, signed with the engine's key as the contract says. */
    file(
      own: EngineKey,
      method: "GET" | "POST",
      path: string,
      given: { name?: string; size?: string; send?: string } = {},
      body?: RequestInit["body"],
      at = now(),
      /** The version it is signed for, and the one it says, if any. */
      [signed, said = String(signed)]: [number, (string | null)?] = [CHAT_PROTOCOL],
    ) {
      const text = chatFileText({ origin, method, path, at, ...given }, signed);
      const headers: Record<string, string> = {
        ...(said !== null && { "x-clawtrate-protocol": said }),
        "x-clawtrate-key": own.key,
        "x-clawtrate-at": String(at),
        "x-clawtrate-signature": sign(null, Buffer.from(text), own.privateKey).toString(
          "base64url",
        ),
      };
      for (const [name, value] of Object.entries(given)) headers[`x-clawtrate-${name}`] = value;
      return fetch(`http://127.0.0.1:${host.port}${path}`, {
        method,
        headers,
        ...(body !== undefined && { body, duplex: "half" }),
      } as RequestInit);
    },
    stamp: () => `${(stamp += 1)}.000200`,
    /** A message to the app in the person's private conversation. */
    direct: (text: string, more: object = {}, user = ANA) => {
      slack.joined.add(`D${user.slice(1)}`);
      return {
        type: "message",
        channel_type: "im",
        channel: `D${user.slice(1)}`,
        user,
        text,
        ts: world.stamp(),
        ...more,
      };
    },
    mention: (text: string, more: object = {}, user = ANA) => {
      const mention = {
        type: "app_mention",
        channel: "C0GENERAL",
        user,
        text,
        ts: world.stamp(),
        ...more,
      };
      slack.joined.add(mention.channel);
      return mention;
    },
    sendId: () => `send-${Math.random().toString(36).slice(2)}`,
    async close() {
      for (const engine of engines) engine.socket.terminate();
      await host.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
  return world;
}
export type World = Awaited<ReturnType<typeof createWorld>>;
