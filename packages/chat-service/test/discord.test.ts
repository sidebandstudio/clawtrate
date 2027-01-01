import {
  CHAT_GOT_MS,
  chatFilePath,
  type ChatBegun,
  type ChatDelivery,
  type ChatStarted,
} from "@clawtrate/core";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiscordRoom } from "../src/discord-room.ts";
import { toDiscordText } from "../src/discord.ts";
import { EngineRoom, SAY_MS } from "../src/engine-room.ts";
import { MINUTE } from "../src/room.ts";
import { LINES } from "../src/words.ts";
import { HIDING } from "./links.ts";
import { idAt } from "./listener/server.ts";
import { engineKey, type EngineKey, type StandInEngine } from "./stand-ins.ts";
import { APP, createWorld, FACE, ORIGIN, type World } from "./world.ts";

const BEA = "800000000000000001";
const PERSON = "Bea Example";
const TOKEN = "canary.command-token";
const USERNAME = "canary.command-user";
let world: World;
let own: EngineKey;
let ids: number;
beforeEach(async () => {
  world = await createWorld();
  own = engineKey();
  ids = 0;
});
afterEach(() => world.close());
const later = async (ms: number) => {
  world.pass(ms);
  await world.host.tick();
  await world.host.settled();
};

const EDIT = `PATCH /webhooks/${APP}/T/messages/@original`;
const FOLLOW = `POST /webhooks/${APP}/T`;
const REMOVE = `DELETE /webhooks/${APP}/T/messages/@original`;
const answers = () => world.discord.calls.filter(({ call }) => call.includes("/webhooks/"));

const command = (data: object, more: object = {}, user = BEA) =>
  world.discord.request(
    "/discord/interactions",
    {
      id: `70000000000000000${(ids += 1)}`,
      application_id: APP,
      type: 2,
      token: TOKEN,
      channel_id: "600000000000000001",
      guild_id: "500000000000000001",
      member: { user: { id: user, username: USERNAME } },
      data,
      ...more,
    },
    world.now(),
  );
const ask = (question: string, user = BEA) =>
  command(
    { type: 1, name: "ask", options: [{ type: 3, name: "question", value: question }] },
    {},
    user,
  );
/** What the engine needs to check a command on Discord's own word: every byte as it came. */
const signedBy = ({ init }: { init: RequestInit }) => {
  const headers = new Headers(init.headers);
  return {
    body: init.body,
    signature: headers.get("x-signature-ed25519"),
    timestamp: headers.get("x-signature-timestamp"),
  };
};
const said = async (request: { path: string; init: RequestInit }) => {
  const answer = await world.post(request);
  // Null when it was refused.
  const value = (answer.ok ? await answer.json() : null) as {
    type: number;
    data: { content: string; flags: number };
  };
  return { status: answer.status, value };
};

const signIn = async (engine: StandInEngine) => {
  const started = await engine.call({ kind: "start", service: "discord" });
  const { request, url } = (started as { value: ChatStarted }).value;
  const browser = await world.open(url);
  world.discord.people.set("code-1", { id: BEA, global_name: PERSON });
  const state = browser.there!.searchParams.get("state")!;
  const back = await world.get(
    `/discord/return?${new URLSearchParams({ code: "code-1", state })}`,
    {
      cookie: browser.cookie,
    },
  );
  const code = /code=([A-Za-z0-9_-]+)"/.exec(await back.text())![1]!;
  const finished = await engine.call({ kind: "finish", request, code });
  return { request, finished, there: browser.there! };
};
const link = async (engine: StandInEngine, linkId = "link-1") => {
  const { request } = await signIn(engine);
  const given = { kind: "link", linkId, request, placeId: BEA, face: FACE, instead: true };
  expect(await engine.call(given)).toMatchObject({ ok: true });
};
const shared = async (engine: StandInEngine, linkId = "link-1") => {
  const { request } = await signIn(engine);
  const place = { type: 1, name: "clawtrate", options: [{ type: 1, name: "link" }] };
  expect((await said(command(place))).value.data.content).toBe(LINES.chosen());
  expect(await engine.seen("place")).toMatchObject({
    place: { placeId: "600000000000000001", workspaceId: "500000000000000001", audience: "shared" },
  });
  const given = { kind: "link", linkId, request, face: FACE };
  expect(await engine.call({ ...given, placeId: "600000000000000001" })).toMatchObject({
    ok: true,
  });
};
/** Bea took the app away in Discord at that time, and Discord says so now. */
const takenAway = (at: number) => {
  const event = {
    type: "APPLICATION_DEAUTHORIZED",
    timestamp: new Date(at).toISOString(),
    data: { user: { id: BEA } },
  };
  return world.post(world.discord.request("/discord/events", { type: 1, event }, world.now()));
};
const send = (engine: StandInEngine, delivery: ChatDelivery, what: object, more: object = {}) =>
  engine.call({
    kind: "send",
    sendId: world.sendId(),
    linkId: "link-1",
    threadId: delivery.threadId,
    at: world.now(),
    reply: delivery.reply!.token,
    what,
    ...more,
  });

describe("Discord", () => {
  it("#5426: tells who is linking once, and its sign-in is neither kept nor given back", async () => {
    const engine = await world.engine({}, own);
    const { finished, there } = await signIn(engine);
    expect(there.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/discord/return`);
    expect(finished).toMatchObject({
      ok: true,
      value: { person: PERSON, places: [{ place: { placeId: BEA, audience: "private" } }] },
    });
    expect(world.discord.calls.map(({ call }) => call)).toEqual([
      "POST /oauth2/token",
      "GET /users/@me",
    ]);
    const kept = world.host.everything();
    expect(kept).not.toContain(PERSON);
    expect(kept).not.toMatch(/bearer|renews/);
    expect(world.lines.join() + JSON.stringify(engine.frames)).not.toMatch(/bearer|renews/);
  });

  it("#9201: adding the app to a server asks for the bot and five rights there, and for nothing else", async () => {
    const answer = await world.get("/discord/server?permissions=8&scope=email");
    expect(answer.status).toBe(302);
    expect(answer.headers.get("set-cookie")).toBeNull();
    const { origin, pathname, searchParams } = new URL(answer.headers.get("location")!);
    expect(origin + pathname).toBe("https://discord.com/oauth2/authorize");
    expect([...searchParams]).toEqual([
      ["client_id", APP],
      ["scope", "bot"],
      // View Channels, Send Messages, Attach Files, Create Public Threads, Send Messages in Threads.
      ["permissions", String(1_024 + 2_048 + 32_768 + 34_359_738_368 + 274_877_906_944)],
      ["integration_type", "0"],
    ]);
    expect((await world.post({ path: "/discord/server", init: { method: "POST" } })).status).toBe(
      405,
    );
    expect(world.discord.calls).toEqual([]);
  });

  it("#9201: linking direct messages asks who the person is and for the commands, and for no right in a server", async () => {
    const { there } = await signIn(await world.engine({}, own));
    const { state, ...asked } = Object.fromEntries(there.searchParams);
    expect(state).toBeTruthy();
    expect(asked).toEqual({
      client_id: APP,
      response_type: "code",
      scope: "identify applications.commands",
      integration_type: "1",
      redirect_uri: `${ORIGIN}/discord/return`,
    });
  });

  it("#5450: the sign-in names the app, whose profile leads to the person's conversation with it", async () => {
    const { finished } = await signIn(await world.engine({}, own));
    expect(finished).toMatchObject({ ok: true, value: { appId: APP } });
  });

  it("#5426: linking a second place leaves the first one standing", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    await shared(engine, "link-2");
    expect(world.discord.calls.map(({ call }) => call)).toEqual(
      Array.from({ length: 2 }, () => ["POST /oauth2/token", "GET /users/@me"]).flat(),
    );
    const data = { type: 1, name: "ask", options: [{ type: 3, name: "question", value: "Hello" }] };
    const direct = { guild_id: undefined, member: undefined, user: { id: BEA } };
    await world.post(command(data, { ...direct, channel_id: "600000000000000009" }));
    await world.post(command(data));
    await vi.waitFor(() =>
      expect(engine.deliveries.map(({ linkId }) => linkId)).toEqual(["link-1", "link-2"]),
    );
  });

  it("#4187: the place of the first link command stays, and the engine hears once of a later one", async () => {
    const engine = await world.engine();
    const { request } = await signIn(engine);
    const other = "600000000000000002";
    const data = { type: 1, name: "clawtrate", options: [{ type: 1, name: "link" }] };
    const at = async (channel: string, user = BEA) =>
      (await said(command(data, { channel_id: channel }, user))).value.data.content;
    expect(await at("600000000000000001")).toBe(LINES.chosen());
    expect(await at("600000000000000001")).toBe(LINES.chosen());
    expect(await at(other, "800000000000000002")).toBe(LINES.notLinked());
    expect(await at(other)).toBe(LINES.chosenElsewhere());
    expect(await at(other)).toBe(LINES.chosenElsewhere());
    // Refused, and its answer comes after every frame before it.
    const given = { kind: "link", linkId: "link-1", request, face: FACE };
    expect(await engine.call({ ...given, placeId: other })).toMatchObject({ ok: false });
    const [first, ...more] = engine.frames.filter((frame) => frame.t === "place");
    expect(first).toMatchObject({ request, place: { placeId: "600000000000000001" } });
    expect(first).not.toHaveProperty("later");
    expect(more).toEqual([{ ...first, later: true }]);
    expect(JSON.stringify(engine.frames)).not.toContain(other);
  });

  it("#5450: a channel's name goes to the engine with its link command, and is kept nowhere", async () => {
    const data = { type: 1, name: "clawtrate", options: [{ type: 1, name: "link" }] };
    const id = "600000000000000001";
    // The dot keeps the marker out of random base64url ids, even after truncation.
    const marker = "channel.canary";
    const long = marker.padEnd(300, marker);
    for (const [channel, name] of [
      [{ id, type: 0, name: `${marker}-rota` }, `#${marker}-rota`],
      [{ id, type: 5, name: `${marker}-news` }, `#${marker}-news`],
      [{ id, type: 11, name: `${marker} thread` }, `${marker} thread`],
      [{ id, type: 0, name: long }, `#${long.slice(0, 100)}`],
      [{ id, type: 0, name: " " }, ""],
      [{ id, type: 0, name: "\u200B\u2028" }, ""],
      [{ id, type: 0, name: `\u200B${marker}-dock` }, `#${marker}-dock`],
      [{ id, type: 0, name: { text: marker } }, ""],
      [undefined, ""],
    ] as const) {
      const engine = await world.engine();
      const { request } = await signIn(engine);
      await world.post(command(data, { channel }));
      expect(await engine.seen("place")).toMatchObject({ request, name });
      const recorded = world.host.everything() + world.lines.join();
      for (const secret of [marker, TOKEN, USERNAME]) expect(recorded).not.toContain(secret);
      await engine.call({ kind: "cancel", request });
    }
  });

  describe("a channel, by the link of one's own direct messages", () => {
    const CHANNEL = "600000000000000001";
    const OTHER = "600000000000000002";
    const place = { type: 1, name: "clawtrate", options: [{ type: 1, name: "link" }] };
    const begin = async (engine: StandInEngine, linkId = "link-1") =>
      (await engine.call({ kind: "channel", linkId })) as { ok: boolean; value: ChatBegun };
    /** What the person reads after the command in that channel. */
    const uses = async (channel = CHANNEL, user = BEA) =>
      (await said(command(place, { channel_id: channel }, user))).value.data.content;
    const linking = (request: string, placeId = CHANNEL) =>
      ({ kind: "link", linkId: "link-2", request, placeId, face: FACE }) as const;
    const places = (engine: StandInEngine) => engine.frames.filter(({ t }) => t === "place");

    it("#5460: needs the command there and no new sign-in, and both links stand", async () => {
      const engine = await world.engine({}, own);
      await link(engine);
      world.discord.calls.length = 0;
      const { value } = await begin(engine);
      expect(value).toEqual({
        request: expect.any(String),
        until: expect.closeTo(world.now() + 10 * 60_000, -4),
      });
      const channel = { id: CHANNEL, type: 0, name: "rota" };
      expect((await said(command(place, { channel }))).value.data.content).toBe(LINES.chosen());
      expect(await engine.seen("place")).toMatchObject({
        request: value.request,
        name: "#rota",
        place: {
          placeId: CHANNEL,
          senderId: BEA,
          workspaceId: "500000000000000001",
          audience: "shared",
        },
      });
      // Their own conversation isn't what this is for.
      expect(await engine.call(linking(value.request, BEA))).toMatchObject({ why: "refused" });
      expect(await engine.call(linking(value.request))).toMatchObject({ ok: true });
      expect(world.discord.calls).toEqual([]);
      const data = { type: 1, name: "ask", options: [{ type: 3, name: "question", value: "Hi" }] };
      const direct = { guild_id: undefined, member: undefined, user: { id: BEA } };
      await world.post(command(data, { ...direct, channel_id: "600000000000000009" }));
      await world.post(command(data));
      await vi.waitFor(() =>
        expect(engine.deliveries.map(({ linkId }) => linkId)).toEqual(["link-1", "link-2"]),
      );
    });

    it("#5460: only that person's command counts, in a server and within ten minutes", async () => {
      const engine = await world.engine({}, own);
      await link(engine);
      const { value } = await begin(engine);
      expect(await uses(CHANNEL, "800000000000000002")).toBe(LINES.notLinked());
      const direct = { guild_id: undefined, member: undefined, user: { id: BEA } };
      expect((await said(command(place, direct))).value.data.content).toBe(LINES.notLinked());
      world.pass(11 * 60_000);
      expect(await uses()).toBe(LINES.notLinked());
      expect(await engine.call(linking(value.request))).toMatchObject({ why: "expired" });
      expect(places(engine)).toEqual([]);
    });

    it("#5460: the first channel stays, and a command that comes twice counts once", async () => {
      const engine = await world.engine({}, own);
      await link(engine);
      const { value } = await begin(engine);
      const twice = command(place);
      expect((await said(twice)).value.data.content).toBe(LINES.chosen());
      expect((await said(twice)).status).toBe(400);
      expect(await uses(OTHER)).toBe(LINES.chosenElsewhere());
      expect(await engine.call(linking(value.request, OTHER))).toMatchObject({ why: "refused" });
      const [first, ...more] = places(engine);
      expect(first).toMatchObject({ place: { placeId: CHANNEL } });
      expect(more).toEqual([{ ...first, later: true }]);
      expect(await engine.call(linking(value.request))).toMatchObject({ ok: true });
      // It is used up.
      expect(await uses(OTHER)).toBe(LINES.notLinked());
    });

    it("#5460: an engine can name only its own person's direct messages, and gets nobody else", async () => {
      const engine = await world.engine({}, own);
      const other = await world.engine();
      await link(engine);
      await shared(engine, "link-3");
      const refused = { ok: false, why: "refused" };
      expect(await begin(other)).toMatchObject(refused);
      expect(await begin(engine, "link-3")).toMatchObject(refused);
      expect(await begin(engine, "link-9")).toMatchObject(refused);
      expect(await engine.call({ kind: "channel" })).toMatchObject(refused);
      expect(world.host.everything()).not.toMatch(/hold:|request:/);
      // By the same name, the link of someone else.
      const cai = "800000000000000002";
      await world.linkDiscord(other, cai);
      const given = { kind: "channel", linkId: "link-1", senderId: BEA };
      expect(await other.call(given)).toMatchObject({ ok: true });
      expect(await uses(OTHER)).toBe(LINES.notLinked());
      expect(await uses(OTHER, cai)).toBe(LINES.chosen());
      expect(await other.seen("place")).toMatchObject({ place: { senderId: cai } });
    });

    it.each(["before the command", "after it"])(
      "#5460: is over once the direct messages are unlinked, %s",
      async (when) => {
        const engine = await world.engine({}, own);
        await link(engine);
        const { value } = await begin(engine);
        if (when === "after it") expect(await uses()).toBe(LINES.chosen());
        await engine.call({ kind: "end", linkId: "link-1" });
        expect(await uses()).toBe(LINES.notLinked());
        expect(await engine.call(linking(value.request))).toMatchObject({ why: "expired" });
      },
    );

    it("#5460: begun twice, the command is for the later one", async () => {
      const engine = await world.engine({}, own);
      await link(engine);
      const [first, second] = await Promise.all([begin(engine), begin(engine)]);
      expect(await uses()).toBe(LINES.chosen());
      expect(await engine.seen("place")).toMatchObject({ request: second.value.request });
      expect(places(engine)).toHaveLength(1);
      // The later one ends it before or after its own answer: nothing is linked by it either way.
      const ended = first.ok ? await engine.call(linking(first.value.request)) : first;
      expect(ended).toMatchObject({ ok: false, why: first.ok ? "expired" : "refused" });
      expect(await engine.call(linking(second.value.request))).toMatchObject({ ok: true });
    });

    it("#5460: goes on after the service started again", async () => {
      const before = await world.engine({}, own);
      await link(before);
      const { value } = await begin(before);
      await world.restart();
      expect(await uses()).toBe(LINES.chosen());
      const engine = await world.engine({}, own);
      expect(await engine.seen("place")).toMatchObject({
        request: value.request,
        place: { placeId: CHANNEL },
      });
      expect(await engine.call(linking(value.request))).toMatchObject({ ok: true });
    });
  });

  it("#4187: a request it didn't sign, or signed long ago, is refused", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    const ping = { type: 1 };
    const path = "/discord/interactions";
    expect(await said(world.discord.request(path, ping, world.now()))).toEqual({
      status: 200,
      value: { type: 1 },
    });
    const { privateKey } = generateKeyPairSync("ed25519");
    const forged = world.discord.request(path, ping, world.now(), privateKey);
    expect((await said(forged)).status).toBe(401);
    const stale = world.discord.request(path, ping, world.now() - 6 * 60_000);
    expect((await said(stale)).status).toBe(401);
    const changed = ask("one thing");
    changed.init.body = String(changed.init.body).replace("one", "two");
    expect((await said(changed)).status).toBe(401);
    expect(engine.deliveries).toEqual([]);
  });

  it("#4187: /ask goes to the engine with what Discord signed, and only the person sees the answer", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    const asked = ask("What's next?");
    expect(await said(asked)).toEqual({
      status: 200,
      value: { type: 5, data: { flags: 64 } },
    });
    const delivery = await engine.seen("event");
    expect(delivery).toMatchObject({
      kind: "message",
      text: "What's next?",
      audience: "private",
      signed: signedBy(asked),
      reply: { token: TOKEN },
    });
    await send(engine, delivery, { as: "post", text: "first" });
    await send(engine, delivery, { as: "post", text: "@everyone second" });
    expect(answers()).toMatchObject([
      { call: EDIT, body: { content: "first", allowed_mentions: { parse: [] } } },
      { call: FOLLOW, body: { content: "@everyone second", allowed_mentions: { parse: [] } } },
    ]);
    expect((answers()[1]!.body.flags as number) & 64).toBe(64);
    // The same command again.
    await world.post(asked);
    await world.host.settled();
    expect(engine.deliveries).toHaveLength(1);
  });

  it("#5896: a command and a press that come late carry the time Discord made them", async () => {
    const engine = await world.engine({}, own);
    await shared(engine);
    const at = world.now() - 60_000;
    const asked = { type: 1, name: "ask", options: [{ type: 3, name: "question", value: "Hm?" }] };
    await world.post(command(asked, { id: idAt(at) }));
    const delivery = await engine.seen("event");
    expect(delivery.sentAt).toBe(at);
    const button = { type: 3, data: { component_type: 2, custom_id: "post card-1" } };
    await world.post(command({}, { ...button, id: idAt(at + 1_000) }));
    const pressed = await engine.seen("event", (one) => one.kind === "press");
    expect(pressed).toMatchObject({ card: "card-1", press: "post", sentAt: at + 1_000 });
    // Its answers still have their time from when it came.
    expect(pressed.reply!.until).toBeGreaterThan(at + 15 * 60_000 + 1_000);
  });

  it("#4187: in a server the person sees a card first, and Post makes it everyone's", async () => {
    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("What's next?"));
    const delivery = await engine.seen("event");
    expect(delivery.audience).toBe("shared");
    await send(engine, delivery, { as: "card", card: "card-1", text: "the answer" });
    const card = answers().at(-1)!;
    expect(card.call).toBe(EDIT);
    expect(JSON.stringify(card.body.components)).toContain('"custom_id":"post card-1"');
    const press = { type: 3, data: { component_type: 2, custom_id: "post card-1" } };
    const button = command({}, press);
    expect((await said(button)).value).toEqual({ type: 6 });
    const pressed = await engine.seen("event", (one) => one.kind === "press");
    expect(pressed).toMatchObject({ card: "card-1", press: "post", signed: signedBy(button) });
    await send(engine, pressed, { as: "post", text: "the answer" });
    const post = answers().at(-1)!;
    expect(post.call).toBe(FOLLOW);
    expect((post.body.flags as number) & 64).toBe(0);
    await send(engine, pressed, { as: "card-gone", card: "card-1" });
    expect(answers().at(-1)!.call).toBe(REMOVE);
  });

  /** A press on a card in a message that was made then. */
  const presses = async (custom_id: string, at?: number, more: object = {}) => {
    const message = at !== undefined && { message: { id: idAt(at), flags: 64 } };
    const data = { type: 3, data: { component_type: 2, custom_id }, ...message, ...more };
    return (await said(command({}, data))).value;
  };
  const ended = (content: string) => ({ type: 4, data: { content, flags: 68 } });

  it("#4187: a press on a card says so to its person once its link is gone", async () => {
    const engine = await world.engine({}, own);
    await shared(engine);
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    await world.host.settled();
    const all = async () => {
      for (const button of ["post card-1", "dont card-1"])
        expect(await presses(button)).toMatchObject(ended(LINES.cardEnded()));
    };
    await all();
    expect(await presses("new-chat card-1")).toMatchObject(ended(LINES.pressEnded()));
    // A bot of their own conversation has nothing to do with a card of this channel.
    await link(engine, "link-2");
    await all();
    await world.host.settled();
    expect(engine.deliveries).toEqual([]);
    expect(answers()).toEqual([]);
  });

  it("#4187: and once another bot is linked there, but a settled card still says that it was settled", async () => {
    const engine = await world.engine({ got: () => "duplicate" }, own);
    await shared(engine);
    await link(engine, "link-2");
    const before = world.now();
    world.pass(60_000);
    await shared(engine, "link-3");
    await link(engine, "link-4");
    await world.host.settled();
    expect(await presses("post card-1", before)).toMatchObject(ended(LINES.cardEnded()));
    const direct = { guild_id: undefined, member: undefined, user: { id: BEA } };
    const offer = { ...direct, channel_id: "600000000000000009" };
    expect(await presses("new-chat card-2", before, offer)).toMatchObject(
      ended(LINES.pressEnded()),
    );
    expect(engine.deliveries.filter(({ kind }) => kind === "press")).toEqual([]);
    // The two clocks may be a little apart.
    expect(await presses("post card-3", world.now() - 2_000)).toEqual({ type: 6 });
    await world.host.settled();
    expect(engine.deliveries.at(-1)).toMatchObject({ linkId: "link-3", card: "card-3" });
    expect(answers().map(({ body }) => body.content)).toEqual([LINES.settled()]);
  });

  it("#4187: nothing is posted for everyone once the person unlinked while 'thinking' was taken away", async () => {
    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("What's next?"));
    const delivery = await engine.seen("event");
    const release = world.discord.hold(REMOVE);
    const sent = send(engine, delivery, { as: "post", text: "the answer" });
    await vi.waitFor(() => expect(answers()).toMatchObject([{ call: REMOVE }]), { timeout: 5_000 });
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    release();
    expect(await sent).toMatchObject({ value: { outcome: "failed", why: "not-linked" } });
    await world.host.settled();
    // That no bot is linked is theirs alone to read.
    const [, line, ...more] = answers();
    expect(line!.body.content).toBe(LINES.unlinked());
    expect((line!.body.flags as number) & 64).toBe(64);
    expect(more).toEqual([]);
  });

  it("#4187: nor is a file, when they unlinked while 'thinking' was taken away for it", async () => {
    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("send it"));
    const { threadId } = await engine.seen("event");
    const release = world.discord.hold(REMOVE);
    const given = {
      name: "plan.pdf",
      size: "5",
      send: JSON.stringify({ sendId: "send-1", at: world.now(), threadId, reply: TOKEN }),
    };
    const sent = world.file(own, "POST", chatFilePath("link-1"), given, "hello");
    await vi.waitFor(() => expect(answers()).toMatchObject([{ call: REMOVE }]), { timeout: 5_000 });
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    release();
    expect((await sent).status).toBe(400);
    expect(world.discord.files).toEqual([]);
  });

  it("#4187: 'Ask' on a message says whose words they are, and only a file of their own is read", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    const file = {
      id: "400000000000000001",
      filename: "cat.png",
      content_type: "image/png",
      size: 9,
      url: "https://cdn.discordapp.com/attachments/1/2/cat.png?ex=1",
    };
    const about = (author: string, id: string) =>
      command({
        type: 3,
        name: "Ask my bot",
        target_id: "9",
        resolved: {
          messages: {
            9: { author: { id: author }, content: "look at this", attachments: [{ ...file, id }] },
          },
        },
      });
    const theirs = about("1", file.id);
    await world.post(theirs);
    expect(await engine.seen("event")).toMatchObject({
      signed: signedBy(theirs),
      kind: "ask",
      own: false,
      text: "look at this",
      files: [{ id: file.id, name: "cat.png" }],
    });
    const refused = await world.file(own, "GET", chatFilePath("link-1", file.id));
    expect(refused.status).toBe(404);
    const mine = "400000000000000002";
    await world.post(about(BEA, mine));
    await engine.seen("event", (event) => "own" in event && event.own);
    const read = await world.file(own, "GET", chatFilePath("link-1", mine));
    expect(await read.text()).toBe("a picture");
    expect(world.host.everything()).not.toContain("cat.png");
  });

  it("#4187: a file goes with its own post, once", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    await world.post(ask("send it"));
    const delivery = await engine.seen("event");
    const given = {
      name: "plan.pdf",
      size: "5",
      send: JSON.stringify({
        sendId: "send-1",
        at: world.now(),
        threadId: delivery.threadId,
        reply: TOKEN,
      }),
    };
    const post = () => world.file(own, "POST", chatFilePath("link-1"), given, "hello");
    expect(await (await post()).json()).toEqual({ outcome: "posted" });
    expect(await (await post()).json()).toEqual({ outcome: "posted" });
    expect(world.discord.files).toEqual([{ name: "plan.pdf", size: 5 }]);
    expect(world.host.everything() + world.lines.join()).not.toContain("plan.pdf");
  });

  it("#5375: a file of a question they read won't run isn't posted, and that line stays", async () => {
    const engine = await world.engine({ got: () => null }, own);
    await shared(engine);
    await world.post(ask("send it"));
    const { eventId, threadId } = await engine.seen("event");
    await world.host.settled();
    await later(2 * MINUTE + CHAT_GOT_MS);
    expect(answers().map(({ body }) => body.content)).toEqual([LINES.unreachable(FACE.name)]);
    const at = world.now();
    const given = {
      name: "plan.pdf",
      size: "5",
      send: JSON.stringify({ sendId: "send-1", at, threadId, eventId, reply: TOKEN }),
    };
    const sent = await world.file(own, "POST", chatFilePath("link-1"), given, "hello");
    expect(await sent.json()).toEqual({ outcome: "failed", why: "too-late" });
    expect(answers()).toHaveLength(1);
    expect(world.discord.files).toEqual([]);
  });

  it("#4187: an answer takes the place of 'thinking' also after the service restarted", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    await world.post(ask("a long one"));
    const delivery = await engine.seen("event");
    await world.host.settled();
    await world.restart();
    const again = await world.engine({}, own);
    await send(again, delivery, { as: "post", text: "done" });
    expect(answers().map(({ call }) => call)).toEqual([EDIT]);
  });

  it("#4187: what one person alone may see after a press is new, and leaves the pressed message as it is", async () => {
    const engine = await world.engine(
      { got: (one) => (one.kind === "press" ? "full" : "running") },
      own,
    );
    await shared(engine);
    const press = { type: 3, data: { component_type: 2, custom_id: "post card-1" } };
    await world.post(command({}, press));
    const pressed = await engine.seen("event");
    await world.host.settled();
    await send(engine, pressed, { as: "card", card: "card-2", text: "the answer" });
    await send(engine, pressed, { as: "status", status: "waiting" });
    expect(
      answers().map(({ call, body }) => [call, body.content, (body.flags as number) & 64]),
    ).toEqual(
      [LINES.busy("Otto"), "the answer", LINES.waiting("Otto")].map((line) => [FOLLOW, line, 64]),
    );
  });

  it("#4187: a run that waits in Clawtrate says so with a way there, in one line until its answer comes", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    await world.post(ask("go"));
    const delivery = await engine.seen("event");
    await send(engine, delivery, { as: "status", status: "waiting" });
    await send(engine, delivery, { as: "status", status: "working" });
    await send(engine, delivery, { as: "status", status: "waiting" });
    await send(engine, delivery, { as: "post", text: "done" });
    const button = { type: 2, style: 5, label: "Open Clawtrate", url: `${ORIGIN}/open` };
    const waiting = [EDIT, LINES.waiting("Otto"), [{ type: 1, components: [button] }]];
    expect(answers().map(({ call, body }) => [call, body.content, body.components])).toEqual([
      waiting,
      [EDIT, LINES.working("Otto"), []],
      waiting,
      [EDIT, "done", []],
    ]);
  });

  it("#4187: an answer too long for its card says that to its person, and where to read it", async () => {
    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("go"));
    const delivery = await engine.seen("event");
    await send(engine, delivery, { as: "status", status: "waiting", why: "too-long" });
    expect(answers().map(({ body }) => body.content)).toEqual([
      "Otto's answer is too long to show here. Read it in Clawtrate before you post it.",
    ]);
  });

  it("#4187: no post shows a preview, whatever kind it is", async () => {
    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("What's next?"));
    const delivery = await engine.seen("event");
    const text = "https://example.com/cat.png";
    await send(engine, delivery, { as: "status", status: "waiting" });
    await send(engine, delivery, { as: "card", card: "card-1", text });
    await send(engine, delivery, { as: "post", text });
    await send(engine, delivery, { as: "offer", card: "offer-1", text });
    // The offer is a message of its own, so what is in the first answer stays.
    expect(await send(engine, delivery, { as: "card-gone", card: "offer-1", text })).toMatchObject({
      value: { outcome: "failed", why: "too-late" },
    });
    await send(engine, delivery, { as: "card-gone", card: "card-1", text });
    const given = {
      name: "cat.png",
      size: "5",
      send: JSON.stringify({
        sendId: "send-1",
        at: world.now(),
        threadId: delivery.threadId,
        reply: TOKEN,
      }),
    };
    await world.file(own, "POST", chatFilePath("link-1"), given, "hello");
    expect(answers().map(({ call }) => call)).toEqual([EDIT, EDIT, FOLLOW, FOLLOW, EDIT, FOLLOW]);
    for (const { body } of answers()) {
      expect((body.flags as number) & 4).toBe(4);
      expect(body).not.toHaveProperty("embeds");
    }
    // The service's own first line answers the command itself.
    const stranger = await said(ask("let me in", "800000000000000002"));
    expect(stranger.value.data.flags & 4).toBe(4);
    expect(stranger.value.data).not.toHaveProperty("embeds");
  });

  it("#4187: a post for everyone doesn't end up where only the asking person sees it", async () => {
    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("What's next?"));
    const delivery = await engine.seen("event");
    await send(engine, delivery, { as: "post", text: "for all" });
    await send(engine, delivery, { as: "post", text: "and this" });
    expect(answers().map(({ call }) => call)).toEqual([REMOVE, FOLLOW, FOLLOW]);
    expect((answers()[1]!.body.flags as number) & 64).toBe(0);
    // Where "thinking" can't be taken away, nothing is said to be posted.
    await world.post(ask("And then?"));
    const next = await engine.seen("event", ({ eventId }) => eventId !== delivery.eventId);
    world.discord.next.push(new Response(null, { status: 500 }));
    expect(await send(engine, next, { as: "post", text: "lost" })).toMatchObject({
      value: { outcome: "failed" },
    });
    expect(answers().at(-1)!.call).toBe(REMOVE);
  });

  it("#4187: a file is read for ten minutes also after the service restarted, and its address is kept sealed", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    const url = "https://cdn.discordapp.com/attachments/1/2/canary.png?ex=1";
    const file = { id: "400000000000000001", filename: "canary.png", size: 9, url };
    const options = [
      { type: 3, name: "question", value: "what is it?" },
      { type: 11, name: "file", value: file.id },
    ];
    const resolved = { attachments: { [file.id]: file } };
    await world.post(command({ type: 1, name: "ask", options, resolved }));
    await engine.seen("event");
    await world.host.settled();
    await world.restart();
    expect(world.host.everything()).not.toMatch(/canary|cdn\.discordapp/);
    const path = chatFilePath("link-1", file.id);
    expect(await (await world.file(own, "GET", path)).text()).toBe("a picture");
    world.pass(10 * 60_000 + 1);
    expect((await world.file(own, "GET", path)).status).toBe(404);
  });

  it("#4187: a link named like another address shows where it really goes, and the rest stays", async () => {
    const real = "slack.com (<https://evil.example/a_(b)>)";
    for (const link of [
      "[slack.com](https://evil.example/a_(b))",
      "[slack.com](<https://evil.example/a_(b)>)",
      '[slack.com](https://evil.example/a_(b) "Slack")',
    ])
      expect(toDiscordText(`[1] see ${link}.`), link).toBe(`[1] see ${real}.`);
    expect(toDiscordText("[[slack.com]](HTTPS://evil.example)")).toBe(
      "[slack.com] (<HTTPS://evil.example>)",
    );
    for (const same of [
      "https://example.com and <https://example.com>",
      "[the plan](https://example.com) [example.com](https://www.example.com)",
      "[the plan](https://example.com/a_(b_(c))) `npm i` and `cells[a.b](c)`",
      "[1.2.3.4](https://1.2.3.4/a) [v1.2.3.4](https://example.com) [1.2.3](https://example.com)",
      "[10:30:45](https://example.com) [std::vector](https://example.com)",
      "`a` and **b**\n```md\n[slack.com](https://evil.example)\n```\n```\n[slack.com](https://evil.example)\n```",
      "```\n[slack.com](https://evil.example)\n```",
    ])
      expect(toDiscordText(same)).toBe(same);
    // Discord shows only ``` as code.
    expect(toDiscordText("~~~ts\n[slack.com](https://evil.example)\n~~~\nso")).toBe(
      "```ts\n[slack.com](https://evil.example)\n```\nso",
    );
    const began = performance.now();
    for (const text of [
      "[".repeat(1_900),
      "[a](https://x".repeat(140),
      "[a](https://x ".repeat(135),
      "](https://".repeat(190),
      "```\n".repeat(475),
    ])
      toDiscordText(text);
    expect(performance.now() - began).toBeLessThan(300);

    const engine = await world.engine({}, own);
    await link(engine);
    await world.post(ask("where?"));
    const delivery = await engine.seen("event");
    await send(engine, delivery, { as: "post", text: "[slack.com](https://evil.example)" });
    expect(answers().at(-1)!.body.content).toBe("slack.com (<https://evil.example>)");
  });

  it("#4187: nor does a link that touches code, has an odd address or an odd sign in its name hide where it goes, on the card and in the post", async () => {
    for (const [markdown, there] of Object.entries(HIDING))
      expect(toDiscordText(markdown), markdown).toBe(there);

    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("where?"));
    const delivery = await engine.seen("event");
    const text = "[`slack.com`](https://evil.example) and ```\n[slack.com](https://evil.example)";
    const there =
      "`slack.com` (<https://evil.example>) and ```\nslack.com (<https://evil.example>)";
    await send(engine, delivery, { as: "card", card: "card-1", text });
    expect(answers().at(-1)!.body).toMatchObject({ content: there, components: [{ type: 1 }] });
    await send(engine, delivery, { as: "post", text });
    expect(answers().at(-1)!).toMatchObject({ call: FOLLOW, body: { content: there } });
  });

  it("#4187: a card says a file's name exactly, whatever Discord would make of it", async () => {
    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("where?"));
    const delivery = await engine.seen("event");
    const note = "With a_b_c.txt, [plan](https://evil.example)\n*.txt.";
    await send(engine, delivery, { as: "card", card: "card-1", text: "the answer", note });
    expect(answers().at(-1)!.body).toMatchObject({
      content: "the answer\n-# With a\\_b\\_c.txt, \\[plan](https\\://evil.example) \\*.txt.",
    });
  });

  it("#4187: nothing is written for someone who has no link", async () => {
    await world.post(ask("let me in"));
    await world.host.settled();
    expect(world.host.inRooms()).toBe("");
  });

  it("#4187: an engine that lost a command's address ends it by its event, once, and nowhere else", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    await world.post(ask("where?"));
    const delivery = await engine.seen("event");
    const ends = (alone: string) =>
      send(engine, delivery, { as: "status", status: "restarted", alone }, { reply: undefined });
    const late = { value: { outcome: "failed", why: "too-late" } };
    expect(await ends("another")).toMatchObject(late);
    expect(answers()).toEqual([]);
    expect(await ends(delivery.eventId)).toMatchObject({ value: { outcome: "posted" } });
    expect(answers()).toMatchObject([{ call: EDIT, body: { content: LINES.restarted("Otto") } }]);
    expect(await ends(delivery.eventId)).toMatchObject(late);
    expect(answers()).toHaveLength(1);
  });

  it("#4187: a run that failed is said in the command's own answer, to its person alone", async () => {
    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("where?"));
    const delivery = await engine.seen("event", (one) => one.kind === "message");
    const until = Math.floor(world.now() / 1000) * 1000 + 60 * 60_000;
    const failed = { as: "status", status: "failed", why: "limit", until };
    const before = answers().length;
    expect(await send(engine, delivery, failed)).toMatchObject({ value: { outcome: "posted" } });
    // The answer it changes was begun for this person alone.
    expect(answers().slice(before)).toMatchObject([
      {
        call: EDIT,
        body: {
          content: `Otto couldn't answer because of a usage limit. It resets <t:${until / 1000}:f>. Ask again after that.`,
        },
      },
    ]);
  });

  it.each([
    ["changed", "This stopped because the bot's settings here changed in Clawtrate. Ask again."],
    // One that an engine newer than this service gives.
    ["canary", "Otto couldn't answer this. Ask again."],
  ])("#4187: why a command has no answer is said in its own answer (%s)", async (why, line) => {
    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("where?"));
    const delivery = await engine.seen("event", (one) => one.kind === "message");
    const failed = { as: "status", status: "failed", why };
    expect(await send(engine, delivery, failed)).toMatchObject({ value: { outcome: "posted" } });
    expect(answers().at(-1)).toMatchObject({ call: EDIT, body: { content: line } });
  });

  it("#4187: after fifteen minutes a command can't be answered any more", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    await world.post(ask("later"));
    const delivery = await engine.seen("event");
    world.pass(15 * 60_000 + 1);
    expect(await send(engine, delivery, { as: "post", text: "too late" })).toMatchObject({
      value: { outcome: "failed", why: "too-late" },
    });
    expect(answers()).toEqual([]);
  });

  it("#4187: someone who isn't linked gets a line at once, and of an engine that is away after two minutes", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    const stranger = await said(ask("me too", "800000000000000002"));
    expect(stranger.value).toMatchObject({
      type: 4,
      data: {
        content: LINES.notLinked(),
        flags: 68,
        components: [
          {
            type: 1,
            components: [
              { type: 2, style: 5, label: "Open Clawtrate", url: `${ORIGIN}/open/discord` },
            ],
          },
        ],
      },
    });
    engine.socket.close();
    await engine.closed;
    await world.post(ask("anyone?"));
    await world.host.settled();
    expect(answers()).toEqual([]);
    await later(2 * MINUTE);
    expect(answers().map(({ body }) => body.content)).toEqual([LINES.unreachable("Otto")]);
    expect(engine.deliveries).toEqual([]);
  });

  it("#5721: another engine that takes the place over ends a command that waits there, and it says so", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    engine.socket.close();
    await engine.closed;
    await world.post(ask("anyone?"));
    await world.host.settled();
    expect(world.waiting()).toHaveLength(1);
    const other = await world.engine();
    await link(other, "link-2");
    await world.host.settled();
    expect(world.waiting()).toEqual([]);
    expect(answers().map(({ body }) => body.content)).toEqual([LINES.pressEnded()]);
    await later(5 * MINUTE);
    expect(answers()).toHaveLength(1);
    expect([...other.deliveries, ...(await world.engine({}, own)).deliveries]).toEqual([]);
  });

  it.each([
    "as it is said again",
    "though its engine came back before",
    "though the first answer to that was lost",
  ])(
    "#6381: a command that waits where another engine took the place over has its end there %s",
    async (when) => {
      const engine = await world.engine({}, own);
      await link(engine);
      engine.socket.close();
      await engine.closed;
      await world.post(ask("anyone?"));
      await later(SAY_MS);
      const fails = when.endsWith("answer to that was lost") ? "unanswered" : "lost";
      world.host[fails].add("ended");
      const other = await world.engine();
      await link(other, "link-2");
      await world.host.settled();
      world.host[fails].clear();
      const back = when.includes("came back") ? await world.engine({}, own) : undefined;
      expect(answers().map(({ body }) => body.content)).toEqual([LINES.held("Otto")]);
      await later(MINUTE);
      const said = [LINES.held("Otto"), LINES.pressEnded()];
      expect(answers().map(({ body }) => body.content)).toEqual(said);
      await later(5 * MINUTE);
      expect(answers()).toHaveLength(2);
      expect([...other.deliveries, ...(back?.deliveries ?? [])]).toEqual([]);
      expect(await other.call({ kind: "start", service: "discord" })).toMatchObject({ ok: true });
    },
  );

  it("#4187: a question too long for a bot is told so, and doesn't reach it", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    expect((await said(ask("€".repeat(3_000)))).value.data.content).toBe(
      "This is too long for Otto. Send it shorter or in parts.",
    );
    expect(engine.deliveries).toEqual([]);
  });

  it("#4187: the app taken away there ends its links", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    world.pass(2_000);
    expect((await takenAway(world.now())).status).toBe(204);
    expect(await engine.seen("event")).toMatchObject({ kind: "removed", why: "app-removed" });
  });

  it("#6381: the app taken away there ends its links, also when the first word of that is lost", async () => {
    const linkId = "link-1";
    await link(await world.engine({}, own));
    world.pass(2_000);
    world.host.lost.add("ended");
    await takenAway(world.now());
    await world.host.settled();
    world.host.lost.clear();
    await later(MINUTE);
    const { ready } = await world.engine({}, own);
    expect(ready).toMatchObject({ links: [], ended: [{ linkId, why: "app-removed" }] });
    expect(world.host.inRooms()).not.toContain('"gone:');
  });

  it("#6381: Discord's late word that the app was taken away ends what was linked before that, and nothing since", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    engine.socket.close();
    await engine.closed;
    await world.post(ask("Is the light on?"));
    await world.host.settled();
    expect(world.waiting()).toHaveLength(1);
    world.pass(2_000);
    const earlier = world.now();
    world.pass(2_000);
    const other = await world.engine();
    await shared(other, "link-2");
    await takenAway(earlier);
    await world.host.settled();
    const again = await world.engine({}, own);
    expect(again.ready).toMatchObject({
      links: [],
      ended: [{ linkId: "link-1", why: "app-removed" }],
    });
    expect(again.deliveries).toEqual([]);
    await world.post(ask("And here?"));
    expect(await other.seen("event", (one) => "text" in one)).toMatchObject({ linkId: "link-2" });
  });

  it.each([
    ["leaves a linking begun since", LINES.chosen()],
    ["ends one begun before", LINES.notLinked()],
  ])("#5531: Discord's late word that the app was taken away %s", async (does, line) => {
    const engine = await world.engine({}, own);
    await link(engine);
    world.pass(2_000);
    const earlier = world.now();
    world.pass(2_000);
    await signIn(engine);
    world.pass(2_000);
    await takenAway(does.startsWith("leaves") ? earlier : world.now());
    const place = { type: 1, name: "clawtrate", options: [{ type: 1, name: "link" }] };
    expect((await said(command(place))).value.data.content).toBe(line);
  });

  it("#4187: neither a token of a command nor a word or a name is kept or logged", async () => {
    const engine = await world.engine({}, own);
    await link(engine);
    await world.post(ask("canary-question"));
    const delivery = await engine.seen("event");
    world.discord.next.push(new Response("canary-error", { status: 500 }));
    const answer = await send(engine, delivery, { as: "post", text: "canary-answer" });
    expect(answer).toMatchObject({ value: { outcome: "uncertain" } });
    await world.host.settled();
    expect(world.host.everything() + world.lines.join()).not.toContain("canary");
  });
});

it("#5897: a server command confirms a new chat in the private original without a button", async () => {
  const engine = await world.engine({}, own);
  await shared(engine);
  expect((await said(ask("new chat"))).value).toEqual({ type: 5, data: { flags: 64 } });
  const delivery = await engine.seen("event");
  const eventId = delivery.eventId;
  const text = "New chat. What should Otto do?";
  await send(engine, delivery, { as: "offer", card: eventId, text }, { eventId });
  expect(answers()).toMatchObject([
    { call: EDIT, body: { content: text, allowed_mentions: { parse: [] }, components: [] } },
  ]);
  await send(
    engine,
    delivery,
    { as: "offer", card: "new-chat-1", text: "Begin again?" },
    { eventId },
  );
  expect(answers()[1]?.body.components).toMatchObject([
    { components: [{ label: "Start a new chat" }] },
  ]);
});

it("#5897: Ask my bot names either person's file and keeps only the sender's own address", async () => {
  const engine = await world.engine({}, own);
  await link(engine);
  const heard = vi.spyOn(DiscordRoom.prototype, "discordInteraction");
  try {
    for (const [author, id] of [
      ["1", "81"],
      [BEA, "82"],
    ] as const) {
      const file = {
        id,
        filename: "notes.txt",
        size: 7,
        url: "https://cdn.discordapp.com/attachments/1/2/notes.txt",
      };
      const message = { author: { id: author }, content: "Read this.", attachments: [file] };
      await world.post(
        command({
          type: 3,
          name: "Ask my bot",
          target_id: "9",
          resolved: { messages: { 9: message } },
        }),
      );
      const mine = author === BEA;
      expect(
        await engine.seen("event", (one) => one.kind === "ask" && one.own === mine),
      ).toMatchObject({ files: [{ id, name: file.filename }] });
      await world.host.settled();
      const room = heard.mock.contexts.at(-1) as DiscordRoom;
      const source = await room.fileSource(own.id, "link-1", id);
      expect(source?.url).toBe(mine ? file.url : undefined);
      expect(world.host.everything().includes(`file:${id}`)).toBe(mine);
    }
  } finally {
    heard.mockRestore();
  }
});

it("#5897: an idle Discord room forgets command addresses at their individual wakes", async () => {
  const engine = await world.engine({}, own);
  await shared(engine);
  const heard = vi.spyOn(DiscordRoom.prototype, "discordInteraction");
  try {
    const begin = async (token: string) => {
      const data = {
        type: 1,
        name: "ask",
        options: [{ type: 3, name: "question", value: "Where?" }],
      };
      await world.post(command(data, { token }));
      const delivery = await engine.seen("event", (one) => one.reply?.token === token);
      await world.host.settled();
      return {
        linkId: delivery.linkId,
        eventId: delivery.eventId,
        threadId: delivery.threadId,
        at: world.now(),
        alone: true as const,
      };
    };
    const [first, second] = ["token-one", "token-two"] as const;
    const earlier = await begin(first);
    await later(3 * MINUTE);
    const laterOne = await begin(second);
    await later(13 * MINUTE);
    // Look before either deadline again. An away line can use a remembered address
    // even when the original message's stored record has expired.
    world.pass(-4 * MINUTE);
    const room = heard.mock.contexts[0] as DiscordRoom;
    await room.away(own.id, earlier);
    expect(answers()).toEqual([]);
    await room.away(own.id, laterOne);
    expect(answers()).toMatchObject([{ call: EDIT, token: second }]);
    await later(7 * MINUTE);
    world.pass(-4 * MINUTE);
    await room.away(own.id, laterOne);
    expect(answers()).toHaveLength(1);
  } finally {
    heard.mockRestore();
  }
});

it.each(["refused", "duplicate", "waiting"] as const)(
  "#5897: only an open command keeps a fallback address after delivery (%s)",
  async (result) => {
    const engine = await world.engine({ got: () => result }, own);
    await shared(engine);
    await world.post(ask(result === "duplicate" ? "new chat" : "Where?"));
    const delivery = await engine.seen("event");
    await world.host.settled();
    const what = { as: "status", status: "restarted", alone: delivery.eventId };
    const sent = await send(engine, delivery, what, { reply: undefined });
    expect(sent).toMatchObject({
      value: result === "waiting" ? { outcome: "posted" } : { outcome: "failed", why: "too-late" },
    });
  },
);

it("#5897: a command handed over twice keeps its address, as it may run since the first time", async () => {
  const engine = await world.engine({ got: () => "duplicate" }, own);
  await shared(engine);
  const deliver = vi.spyOn(EngineRoom.prototype, "deliver");
  try {
    deliver.mockRejectedValueOnce(new Error("The line was cut."));
    await world.post(ask("Where?"));
    const delivery = await engine.seen("event");
    await world.host.settled();
    expect(deliver).toHaveBeenCalledTimes(2);
    const what = { as: "status", status: "restarted", alone: delivery.eventId };
    expect(await send(engine, delivery, what, { reply: undefined })).toMatchObject({
      value: { outcome: "posted" },
    });
  } finally {
    deliver.mockRestore();
  }
});

it.each(["posted", "not posted", "an offer beside it"])(
  "#5897: a command's address is forgotten once its answer's card is settled (%s)",
  async (how) => {
    const engine = await world.engine({}, own);
    await shared(engine);
    await world.post(ask("Where?"));
    const delivery = await engine.seen("event");
    await send(engine, delivery, { as: "card", card: "card-1", text: "On the pier." });
    // Only an answer's own card is the last of it.
    const offer = how === "an offer beside it";
    const gone = offer ? { card: "offer-1", text: "New chat." } : { card: "card-1", posted: false };
    await send(engine, delivery, {
      as: "card-gone",
      ...gone,
      ...(how === "posted" && { posted: true }),
    });
    const before = answers().length;
    const what = { as: "status", status: "restarted", alone: delivery.eventId };
    expect(await send(engine, delivery, what, { reply: undefined })).toMatchObject({
      value: offer ? { outcome: "posted" } : { outcome: "failed", why: "too-late" },
    });
    expect(answers()).toHaveLength(before + (offer ? 1 : 0));
  },
);
