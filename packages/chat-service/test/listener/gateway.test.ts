import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gatewayUrl } from "../../src/listener/gateway.ts";
import { heardIn } from "../../src/listener/heard.ts";
import { LOGIN, ME } from "./gateway-stand-in.ts";
import { BEA, createServer, EVE, soon, type Server } from "./server.ts";
import type { StandInEngine } from "../stand-ins.ts";

let server: Server;
let engine: StandInEngine;
beforeEach(async () => {
  server = await createServer();
  engine = await server.engine();
  await server.link(engine, "direct");
});
afterEach(() => server.close());

const ops = (op: number) => server.gateway.said.filter((one) => one.op === op);
const texts = () =>
  engine.deliveries.map((one) => (one.kind === "message" ? one.text : one.kind)).toSorted();
const say = (text: string) => server.gateway.happen("MESSAGE_CREATE", server.direct(text));

describe("Discord's gateway", () => {
  it("#4187: the listener asks for messages in servers and direct ones, and for no message content", async () => {
    await server.ready(server.listen());
    expect(ops(2)).toHaveLength(1);
    expect(ops(2)[0]).toMatchObject({ d: { token: LOGIN, intents: 512 + 4_096 } });
    expect(ops(2)[0]!.url).toBe("/?v=10&encoding=json");
  });

  it("#4187: a cut connection is resumed, and what was said meanwhile comes once", async () => {
    const listener = server.listen();
    await server.ready(listener);
    say("one");
    await soon(() => expect(texts()).toEqual(["one"]));
    for (const code of [undefined, 4000, 4001, 4002, 4005, 4008]) {
      const before = ops(6).length;
      server.gateway.cut(code);
      say(`while ${code ?? "cut"} was away`);
      await soon(() => expect(ops(6).length).toBeGreaterThan(before));
      await soon(() => expect(texts()).toContain(`while ${code ?? "cut"} was away`));
    }
    // Discord itself asks for it.
    server.gateway.send({ op: 7, d: null });
    await soon(() => expect(ops(6)).toHaveLength(7));
    await soon(() => expect(listener.health()).toContain("discord=1"));
    expect(ops(2)).toHaveLength(1);
    expect(texts()).toHaveLength(7);
  });

  it("#4187: cut at every point of its beginning, the listener still gets there", async () => {
    server.gateway.control.closeNext = [0, 4000, 0];
    const listener = server.listen();
    await server.ready(listener);
    say("after all");
    await soon(() => expect(texts()).toEqual(["after all"]));
    // Each wait is longer than the last while nothing works.
    const waits = server.pauses.filter((ms) => ms > 0).slice(0, 3);
    expect(waits).toEqual(waits.toSorted((a, b) => a - b));
  });

  it("#4187: a session Discord has ended is begun anew", async () => {
    await server.ready(server.listen());
    server.gateway.control.resumes = false;
    server.gateway.cut();
    await soon(() => expect(ops(2)).toHaveLength(2));
    for (const [index, code] of [4003, 4007, 4009].entries()) {
      await soon(() => expect(server.gateway.connected).toBe(true));
      server.gateway.cut(code);
      await soon(() => expect(ops(2)).toHaveLength(3 + index));
    }
    expect(ops(6)).toHaveLength(1);
    say("in the new one");
    await soon(() => expect(texts()).toEqual(["in the new one"]));
  });

  it("#4187: a session whose address no longer works is given up for a new one, also after a restart", async () => {
    const first = server.listen();
    await server.ready(first);
    server.gateway.control.gone = true;
    server.gateway.cut();
    await soon(() => expect(ops(2)).toHaveLength(2));
    await soon(() => expect(first.session()?.id).toBe("session-2"));
    say("in the new one");
    await soon(() => expect(texts()).toEqual(["in the new one"]));
    const session = first.session();
    first.stop();
    await first.done;
    const second = server.listen({ session });
    await soon(() => expect(second.session()?.id).toBe("session-3"));
    expect(ops(6)).toEqual([]);
  });

  it("#4187: a session is kept while Discord can't be reached at all, and nothing said meanwhile is lost", async () => {
    await server.ready(server.listen());
    server.gateway.control.gone = true;
    server.gateway.control.status = 503;
    server.gateway.cut();
    say("while nothing could be reached");
    // Many more than it takes to give up an address that doesn't answer.
    const before = server.pauses.length;
    await soon(() => expect(server.pauses.length).toBeGreaterThan(before + 12));
    server.gateway.control.gone = false;
    server.gateway.control.status = 200;
    await soon(() => expect(texts()).toEqual(["while nothing could be reached"]));
    expect(ops(2)).toHaveLength(1);
  });

  it("#4187: a login refused at a post ends the listener, and it says why", async () => {
    const listener = server.listen();
    await server.ready(listener);
    server.gateway.next.push(new Response("{}", { status: 401 }));
    say("hello");
    expect(await listener.done).toBe(4004);
    expect(listener.health()).toContain("discord=0 service=0");
  });

  it("#4187: the codes that mean 'never' end it, with no second try", async () => {
    for (const code of [4004, 4010, 4011, 4012, 4013, 4014]) {
      const before = ops(2).length;
      server.gateway.control.closeNext = [code];
      expect(await server.listen().done).toBe(code);
      expect(ops(2)).toHaveLength(before + 1);
    }
    expect(await server.listen({ login: "another" }).done).toBe(4004);
    expect(ops(2)).toHaveLength(6);
  });

  it("#4187: heartbeats carry the last number, and a silent connection is left for a new one", async () => {
    server.gateway.control.heartbeatMs = 60;
    await server.ready(server.listen());
    const { s } = say("one");
    await soon(() => expect(ops(1).at(-1)!.d).toBe(s));
    // Discord may ask for one at any time.
    const before = ops(1).length;
    server.gateway.send({ op: 1, d: null });
    await soon(() => expect(ops(1).length).toBeGreaterThan(before));
    server.gateway.control.acks = false;
    await soon(() => expect(ops(6).length).toBeGreaterThan(0));
    server.gateway.control.acks = true;
    say("two");
    await soon(() => expect(texts()).toEqual(["one", "two"]));
  });

  it("#4187: with few sessions left for the day, none is begun", async () => {
    server.gateway.control.limit = { ...server.gateway.control.limit, remaining: 50 };
    server.gateway.control.limit.reset_after = 3_600_000;
    const listener = server.listen();
    await soon(() => expect(server.pauses).toContain(3_600_000));
    expect(ops(2)).toEqual([]);
    server.gateway.control.limit = { ...server.gateway.control.limit, remaining: 900 };
    await server.ready(listener);
  });

  it("#4187: the login goes to Discord's own gateway and nowhere else", () => {
    expect(gatewayUrl("wss://gateway-us-east1-b.discord.gg")).toBe(
      "wss://gateway-us-east1-b.discord.gg/?v=10&encoding=json",
    );
    for (const url of [
      "ws://gateway.discord.gg",
      "wss://gateway.discord.gg.example.com",
      "wss://notdiscord.gg",
      "wss://gateway.discord.gg:8443",
      "https://gateway.discord.gg",
      "no address",
    ])
      expect(gatewayUrl(url)).toBeNull();
  });
});

describe("What counts as said to the app", () => {
  const heard = (more: Record<string, unknown>) => heardIn(server.message(more), ME);

  it("#4187: a mention by name counts, and nothing that only looks like one", () => {
    expect(heard({})).toMatchObject({ user: BEA, text: "canary-question" });
    expect(heard({ content: `hey <@!${ME}> now` })).toMatchObject({ text: "hey   now" });
    // A role, everyone, and somebody else.
    expect(heard({ content: "<@&9> hi", mentions: [], mention_roles: ["9"] })).toBeNull();
    expect(heard({ content: "@everyone hi", mentions: [], mention_everyone: true })).toBeNull();
    expect(heard({ content: `<@${EVE}> hi`, mentions: [{ id: EVE }] })).toBeNull();
    // A reply mentions its author by itself. Only the text says whether the app is meant.
    expect(heard({ type: 19, content: "thanks" })).toBeNull();
    expect(heard({ type: 19 })).not.toBeNull();
    // In a piece of code it is only text, and Discord lists no mention.
    expect(heard({ content: `\`<@${ME}>\``, mentions: [] })).toBeNull();
  });

  it("#4187: a bot, a webhook, a notice of Discord's and an edited message never count", () => {
    expect(heard({ author: { id: EVE, bot: true } })).toBeNull();
    expect(heard({ webhook_id: "77" })).toBeNull();
    expect(heard({ type: 7 })).toBeNull();
    expect(heard({ edited_timestamp: "2026-12-22T20:00:00Z" })).toBeNull();
  });

  it("#4187: a message edited to mention the app later starts nothing", async () => {
    await server.ready(server.listen());
    const message = server.direct("later");
    server.gateway.happen("MESSAGE_UPDATE", message);
    say("now");
    await soon(() => expect(texts()).toEqual(["now"]));
  });

  it("#4187: only a conversation with one person is a direct one", () => {
    expect(heardIn(server.direct("hi"), ME)).toMatchObject({ server: null, text: "hi" });
    expect(heardIn(server.direct("hi", { channel_type: 3 }), ME)).toBeNull();
  });

  it("#4187: a message in a thread says so", () => {
    for (const channel_type of [10, 11, 12]) expect(heard({ channel_type })?.thread).toBe(true);
    for (const more of [{}, { channel_type: 0 }]) expect(heard(more)).not.toHaveProperty("thread");
  });
});
