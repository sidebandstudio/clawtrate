import type { ChatDelivery, ChatGot } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVENTS_A_DAY } from "../../src/installation-room.ts";
import { HEARD_A_DAY } from "../../src/listener/listener.ts";
import { ASK_MS, DAY_REQUESTS, FULL_AT } from "../../src/day.ts";
import { DAY, MINUTE } from "../../src/room.ts";
import { LINES } from "../../src/words.ts";
import type { StandInEngine } from "../stand-ins.ts";
import { APP, FACE } from "../world.ts";
import { ME } from "./gateway-stand-in.ts";
import {
  BEA,
  CHANNEL,
  createServer,
  DIRECT,
  EVE,
  OTHER_CHANNEL,
  SERVER,
  soon,
  type Server,
} from "./server.ts";

let server: Server;
beforeEach(async () => {
  server = await createServer();
});
afterEach(() => server.close());

const PERSON = `<@${BEA}>`;
/** From a mention to the line that says its answer is ready. */
const ready = async (answer = "canary-answer") => {
  const { engine, listener, message, delivery } = await mentioned();
  const thread = message.id;
  await soon(() => expect(server.gateway.texts(thread)).toEqual([LINES.serverWorking()]));
  // Its id carries when it was written.
  const written = Number(BigInt(message.id) >> 22n) + 1_420_070_400_000;
  expect(server.world.now() - written).toBeLessThan(3_000);
  const card = { as: "card", card: "card-1", text: answer };
  expect(await server.send(engine, delivery, card)).toMatchObject({
    value: { outcome: "posted" },
  });
  return { engine, listener, delivery, thread, card };
};
/** A mention that an engine has. */
const mentioned = async () => {
  const engine = await server.engine();
  await server.link(engine, "channel");
  const listener = server.listen();
  await server.ready(listener);
  const message = server.message();
  server.gateway.happen("MESSAGE_CREATE", message);
  return { engine, listener, message, delivery: await engine.seen("event") };
};
const see = async ({ engine, card, thread }: Awaited<ReturnType<typeof ready>>) => {
  const seen = engine.deliveries.length;
  expect(await server.press("see card-1", thread)).toEqual({ type: 5, data: { flags: 64 } });
  await soon(() => expect(engine.deliveries).toHaveLength(seen + 1));
  const pressed = engine.deliveries.at(-1) as ChatDelivery;
  await server.send(engine, pressed, card, { reply: pressed.reply!.token });
  return pressed;
};

/** Early in a day of the host's, so that a test doesn't run into the next one. */
const early = () => server.world.pass(DAY - (server.world.now() % DAY) + MINUTE);
const everybodysDayIsUsedUp = async () => {
  await server.world.host.day.report({ written: FULL_AT * DAY_REQUESTS });
  server.world.pass(ASK_MS);
};

describe("A mention in a server", () => {
  it("#4187: opens a thread, says it works, and only its person sees the answer before Post", async () => {
    const at = await ready();
    const { delivery, engine, thread } = at;
    expect(delivery).toMatchObject({
      kind: "message",
      text: "canary-question",
      audience: "shared",
      placeId: CHANNEL,
      workspaceId: SERVER,
      senderId: BEA,
      eventId: thread,
      threadId: thread,
      unsigned: "mention",
    });
    expect(delivery).not.toHaveProperty("signed");
    expect(delivery).not.toHaveProperty("reply");
    expect(server.gateway.asked[0]).toEqual({
      call: `POST /channels/${CHANNEL}/messages/${thread}/threads`,
      body: { name: "Clawtrate", auto_archive_duration: 1_440 },
    });
    // Nothing that everyone there reads names the bot.
    expect(JSON.stringify(server.gateway.asked)).not.toContain(FACE.name);
    expect(server.gateway.texts(thread)).toEqual([LINES.ready(PERSON)]);
    expect(JSON.stringify([...server.gateway.shown.values()])).toContain('"see card-1"');

    const pressed = await see(at);
    expect(pressed).toMatchObject({ kind: "press", press: "see", card: "card-1" });
    const copy = server.theirs().at(-1)!;
    expect(copy.call).toBe(`PATCH /webhooks/${APP}/T/messages/@original`);
    expect(copy.body.content).toBe("canary-answer");
    expect(JSON.stringify(copy.body.components)).toContain('"post card-1"');
    // Nobody else has seen a word of it.
    expect(JSON.stringify(server.gateway.asked)).not.toContain("canary-answer");

    expect(await server.press("post card-1", thread)).toEqual({ type: 6 });
    const post = await engine.seen("event", (one) => one.kind === "press" && one.press === "post");
    expect(post.threadId).toBe(thread);
    const gone = { as: "card-gone", card: "card-1", posted: true };
    await server.send(engine, delivery, gone);
    await server.send(engine, pressed, gone, { reply: pressed.reply!.token });
    await server.send(engine, delivery, { as: "post", text: "canary-answer" });
    expect(server.gateway.texts(thread)).toEqual(["canary-answer"]);
    // The copy goes too.
    expect(server.theirs().at(-1)!.call).toBe(`DELETE /webhooks/${APP}/T/messages/@original`);
  });

  it("#4187: a card said to be gone twice, before the post and after it, changes nothing", async () => {
    const { delivery, engine, thread } = await ready();
    const gone = { as: "card-gone", card: "card-1", posted: true };
    const say = () => server.send(engine, delivery, gone, { sendId: "gone-1" });
    await say();
    await say();
    await server.send(engine, delivery, { as: "post", text: "canary-answer" });
    await say();
    expect(server.gateway.texts(thread)).toEqual(["canary-answer"]);
    expect(server.world.host.everything()).not.toContain('"key":"send:gone-1"');
  });

  it("#4187: an answer that is there at once stands alone, with no 'Working on it' under it", async () => {
    const sent: Promise<unknown>[] = [];
    const card = { as: "card", card: "card-1", text: "canary-answer" };
    // Its answer leaves before it has even said that it runs.
    const engine: StandInEngine = await server.engine((delivery) => {
      sent.push(server.send(engine, delivery, card));
      return "running";
    });
    await server.link(engine, "channel");
    await server.ready(server.listen());
    const message = server.message();
    server.gateway.happen("MESSAGE_CREATE", message);
    await engine.seen("event");
    expect(await Promise.all(sent)).toMatchObject([{ value: { outcome: "posted" } }]);
    await server.world.host.settled();
    expect(server.gateway.texts(message.id)).toEqual([LINES.ready(PERSON)]);
  });

  it("#4187: Don't post leaves 'No answer was posted.' and no button", async () => {
    const at = await ready();
    await see(at);
    await server.press("dont card-1", at.thread);
    const no = await at.engine.seen("event", (one) => one.kind === "press" && one.press === "dont");
    await server.send(at.engine, no, { as: "card-gone", card: "card-1" });
    await soon(() => expect(server.gateway.texts(at.thread)).toEqual(["No answer was posted."]));
    expect([...server.gateway.shown.values()].at(-1)!.body.components).toEqual([]);
  });

  it("#4187: the engine's word on a card decides its line, and a late post still takes it away", async () => {
    const at = await ready();
    await see(at);
    // The copy ran out. The answer can still be posted in Clawtrate.
    const over = { as: "card-gone", card: "card-1", posted: false };
    await server.send(at.engine, at.delivery, over);
    expect(server.gateway.texts(at.thread)).toEqual([LINES.noAnswer()]);
    await server.send(at.engine, at.delivery, { as: "post", text: "canary-late" });
    expect(server.gateway.texts(at.thread)).toEqual(["canary-late"]);
  });

  it("#4187: a copy nobody answered runs out by itself, also with the engine away", async () => {
    const at = await ready();
    await see(at);
    at.engine.socket.terminate();
    server.world.pass(16 * 60_000);
    await server.world.host.tick();
    await soon(() => expect(server.gateway.texts(at.thread)).toEqual([LINES.noAnswer()]));
    // The copy may still stand open at its person.
    for (const button of ["post card-1", "see card-1"])
      expect(await server.press(button, at.thread)).toMatchObject({
        type: 4,
        data: { content: LINES.settled() },
      });
  });

  it("#4187: someone else's press shows nothing and reaches no engine", async () => {
    const { engine, thread } = await ready();
    // With a bot of their own, which hears nothing of this either.
    const theirs = await server.engine();
    await server.link(theirs, "direct", "link-2", EVE);
    const before = engine.deliveries.length;
    const line = [...server.gateway.shown.values()].at(-1)!.id;
    for (const button of ["see card-1", `stop ${thread}`, "post card-1", "dont card-1"])
      expect(await server.press(button, thread, EVE, line)).toMatchObject({
        type: 4,
        data: { content: LINES.notYours(), flags: 64 + 4 },
      });
    await server.world.host.settled();
    expect(engine.deliveries).toHaveLength(before);
    expect(theirs.deliveries).toEqual([]);
    expect(server.theirs()).toEqual([]);
    expect(server.gateway.texts(thread)).toEqual([LINES.ready(PERSON)]);
  });

  it("#4187: pressed twice, 'See it' shows it twice, to that person alone", async () => {
    const at = await ready();
    const first = await see(at);
    const second = await see(at);
    expect(second.reply!.token).not.toBe(first.reply!.token);
    expect(server.theirs().map(({ body }) => body.content)).toEqual([
      "canary-answer",
      "canary-answer",
    ]);
    expect(server.gateway.texts(at.thread)).toEqual([LINES.ready(PERSON)]);
    // Sent again without a press, only the line stands there.
    await server.send(at.engine, at.delivery, at.card);
    expect(server.gateway.texts(at.thread)).toEqual([LINES.ready(PERSON)]);
  });

  it("#4187: after an unlink the lines say so, and no press or mention starts anything", async () => {
    const { engine, thread } = await ready();
    const before = engine.deliveries.length;
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    await soon(() => expect(server.gateway.texts(thread)).toEqual([LINES.noAnswer()]));
    expect(await server.press("see card-1", thread)).toMatchObject({ type: 4 });
    server.gateway.happen("MESSAGE_CREATE", server.message({ channel_id: thread }));
    server.gateway.happen("MESSAGE_CREATE", server.message());
    await soon(() =>
      expect(server.gateway.asked.at(-1)!.body.content).toContain("No bot of yours"),
    );
    expect(engine.deliveries).toHaveLength(before);
  });

  it("#4187: once another bot takes the channel over, an answer that waited there is over", async () => {
    const { engine, thread } = await ready();
    const before = engine.deliveries.length;
    await server.link(await server.engine(), "channel", "link-2");
    await soon(() => expect(server.gateway.texts(thread)).toEqual([LINES.noAnswer()]));
    expect(await server.press("see card-1", thread)).toMatchObject({ type: 4 });
    await soon(() => expect(engine.deliveries.length).toBeGreaterThan(before));
    expect(engine.deliveries.slice(before)).toMatchObject([{ kind: "removed", why: "moved" }]);
  });

  it("#4187: Stop stops it, and the line says that no answer was posted", async () => {
    const { engine, message } = await mentioned();
    await soon(() => expect(server.gateway.texts(message.id)).toEqual([LINES.serverWorking()]));
    expect(await server.press(`stop ${message.id}`, message.id)).toEqual({ type: 6 });
    const stop = await engine.seen("event", (one) => one.kind === "stop");
    expect(stop).toMatchObject({ threadId: message.id, linkId: "link-1", placeId: CHANNEL });
    await server.send(engine, stop, { as: "status", status: "done" });
    await soon(() => expect(server.gateway.texts(message.id)).toEqual([LINES.noAnswer()]));
  });

  it("#4187: after Stop the line says so too when the wait for it ends a little early by the clock", async () => {
    const { engine, message, delivery } = await mentioned();
    await soon(() => expect(server.gateway.texts(message.id)).toEqual([LINES.serverWorking()]));
    await server.send(engine, delivery, { as: "status", status: "done" });
    server.world.pass(-50);
    await server.world.host.settled();
    expect(server.gateway.texts(message.id)).toEqual([LINES.noAnswer()]);
  });

  it("#4187: a line whose last words found the listener away still gets them", async () => {
    const { engine, listener, message, delivery } = await mentioned();
    await soon(() => expect(server.gateway.texts(message.id)).toEqual([LINES.serverWorking()]));
    listener.stop();
    await listener.done;
    await server.send(engine, delivery, { as: "status", status: "done" });
    await server.world.host.settled();
    expect(server.gateway.texts(message.id)).toEqual([LINES.serverWorking()]);
    await server.ready(server.listen());
    server.world.pass(MINUTE);
    await server.world.host.tick();
    expect(server.gateway.texts(message.id)).toEqual([LINES.noAnswer()]);
    // Once is enough.
    const asked = server.gateway.asked.length;
    server.world.pass(MINUTE);
    await server.world.host.tick();
    expect(server.gateway.asked).toHaveLength(asked);
  });

  it("#4187: a line that should have gone while the listener was away still goes", async () => {
    const at = await ready();
    await server.send(at.engine, at.delivery, { as: "post", text: "canary-answer" });
    at.listener.stop();
    await at.listener.done;
    await server.send(at.engine, at.delivery, { as: "card-gone", card: "card-1", posted: true });
    await server.world.host.settled();
    expect(server.gateway.texts(at.thread)).toEqual([LINES.ready(PERSON), "canary-answer"]);
    await server.ready(server.listen());
    server.world.pass(MINUTE);
    await server.world.host.tick();
    expect(server.gateway.texts(at.thread)).toEqual(["canary-answer"]);
  });

  it("#4187: Stop goes through however much was asked that minute", async () => {
    const { message } = await mentioned();
    await soon(() => expect(server.gateway.texts(message.id)).toEqual([LINES.serverWorking()]));
    for (let one = 0; one < 35; one += 1)
      expect(await server.press(`stop ${message.id}`, message.id)).toEqual({ type: 6 });
  });

  it("#4187: after an unlink and a day, nothing says that its person was ever there", async () => {
    const { engine } = await ready();
    expect(server.world.host.everything()).toContain(`discord:${BEA}`);
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    for (let hour = 0; hour < 26; hour += 1) {
      server.world.pass(60 * 60_000);
      await server.world.host.tick();
      await server.world.host.settled();
    }
    expect(server.world.host.everything()).not.toContain(BEA);
  });

  it("#4187: a mention by someone else, or in another channel, gets one line and starts nothing", async () => {
    const engine = await server.engine();
    await server.link(engine, "channel");
    await server.ready(server.listen());
    const eve = { author: { id: EVE, username: "canary-eve" } };
    server.gateway.happen("MESSAGE_CREATE", server.message(eve));
    const line = LINES.serverNotLinked(`<@${EVE}>`);
    await soon(() => expect(server.gateway.texts(CHANNEL)).toEqual([line]));
    server.gateway.happen("MESSAGE_CREATE", server.message(eve));
    server.gateway.happen("MESSAGE_CREATE", server.message({ channel_id: OTHER_CHANNEL }));
    await soon(() =>
      expect(server.gateway.texts(OTHER_CHANNEL)).toEqual([LINES.serverNotLinked(PERSON)]),
    );
    // The same channel under another server's name isn't the one that was linked.
    server.gateway.happen("MESSAGE_CREATE", server.message({ guild_id: "500000000000000009" }));
    // In a thread of the linked channel that the app didn't make.
    server.gateway.happen("MESSAGE_CREATE", server.message({ channel_id: "620000000000000001" }));
    // Last, so that everything before it was seen.
    const last = server.message();
    server.gateway.happen("MESSAGE_CREATE", last);
    await soon(() => expect(engine.deliveries).toHaveLength(1));
    expect(engine.deliveries[0]).toMatchObject({ eventId: last.id });
    // Nothing is kept of someone without a link, not even that they were there.
    expect(server.world.host.everything()).not.toContain(EVE);
    // Told once an hour, however often they ask.
    expect(server.gateway.texts(CHANNEL)).toEqual([line]);
    expect(server.gateway.texts("620000000000000001")).toEqual([]);
  });

  it("#4187: sent twice and out of order, each is taken once", async () => {
    const engine = await server.engine();
    await server.link(engine, "channel");
    const listener = server.listen();
    await server.ready(listener);
    const [first, second] = [server.message(), server.message()];
    const two = server.gateway.happen("MESSAGE_CREATE", second);
    const one = server.gateway.happen("MESSAGE_CREATE", first);
    // Again while they wait for the service, and once more after it has taken them.
    for (const again of [one, two]) server.gateway.repeat(again);
    await soon(() => expect(engine.deliveries).toHaveLength(2));
    await soon(() => expect(listener.health()).toContain("waiting=0"));
    for (const again of [one, two]) server.gateway.repeat(again);
    // An older one doesn't take the listener back: a resume goes on after the newest.
    server.gateway.send({ op: 1, d: null });
    const beats = () => server.gateway.said.filter(({ op }) => op === 1);
    await soon(() => expect(beats()).toHaveLength(1));
    expect(beats()[0]!.d).toBe(one.s);
    server.gateway.cut();
    server.gateway.happen("MESSAGE_CREATE", server.message());
    await soon(() => expect(engine.deliveries).toHaveLength(3));
    await soon(() => expect(listener.health()).toContain("waiting=0"));
    await server.world.host.settled();
    expect(engine.deliveries).toHaveLength(3);
    const ids = engine.deliveries.slice(0, 2).map(({ eventId }) => eventId);
    expect(ids.toSorted()).toEqual([first.id, second.id].toSorted());
    const threads = server.gateway.asked.filter(({ call }) => call.endsWith("/threads"));
    expect(threads).toHaveLength(3);
  });

  it("#4187: a second question in the thread goes on there", async () => {
    const at = await ready();
    const more = server.message({ channel_id: at.thread, content: `<@${ME}> canary-more` });
    server.gateway.happen("MESSAGE_CREATE", more);
    const next = await at.engine.seen("event", (one) => one.eventId === more.id);
    expect(next).toMatchObject({ threadId: at.thread, placeId: CHANNEL, text: "canary-more" });
    await soon(() =>
      expect(server.gateway.texts(at.thread)).toEqual([LINES.ready(PERSON), LINES.serverWorking()]),
    );
    expect(server.gateway.asked.filter(({ call }) => call.endsWith("/threads"))).toHaveLength(1);
    // Without a mention it is only talk between people.
    const talk = server.message({ channel_id: at.thread, content: "canary-talk", mentions: [] });
    server.gateway.happen("MESSAGE_CREATE", talk);
    await server.world.host.settled();
    expect(at.engine.deliveries).toHaveLength(2);
  });

  it("#4187: an answer that waited for Discord's limit isn't posted once its link is over", async () => {
    const { engine, delivery, thread } = await ready();
    const headers = { "retry-after": "0.5" };
    server.gateway.next.push(new Response("{}", { status: 429, headers }));
    const sent = server.send(engine, delivery, { as: "post", text: "canary-answer" });
    await soon(() => expect(server.gateway.next).toEqual([]));
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    expect(await sent).toMatchObject({ value: { outcome: "failed", why: "not-linked" } });
    await soon(() => expect(server.gateway.texts(thread)).toEqual([LINES.noAnswer()]));
    expect(JSON.stringify(server.gateway.asked)).not.toContain("canary-answer");
  });

  it("#4187: where the app may open no thread, it says so and nothing runs", async () => {
    const engine = await server.engine();
    await server.link(engine, "channel");
    await server.ready(server.listen());
    server.gateway.next.push(new Response("{}", { status: 403 }));
    server.gateway.happen("MESSAGE_CREATE", server.message());
    await soon(() => expect(server.gateway.texts(CHANNEL)).toEqual([LINES.noThread()]));
    // Only then is it for someone who runs the server.
    server.gateway.next.push(new Response("{}", { status: 400 }));
    server.gateway.happen("MESSAGE_CREATE", server.message());
    await soon(() =>
      expect(server.gateway.texts(CHANNEL)).toEqual([LINES.noThread(), LINES.serverCouldnt()]),
    );
    expect(engine.deliveries).toEqual([]);
  });

  it("#4187: more than a link takes in a minute opens no thread and leaves one line", async () => {
    const engine = await server.engine();
    await server.link(engine, "channel");
    const listener = server.listen();
    await server.ready(listener);
    const messages = Array.from({ length: 33 }, () => server.message());
    for (const one of messages) server.gateway.happen("MESSAGE_CREATE", one);
    await soon(() => expect(engine.deliveries).toHaveLength(30));
    await soon(() => expect(listener.health()).toContain("waiting=0"));
    await server.world.host.settled();
    expect(server.gateway.texts(CHANNEL)).toEqual([LINES.serverCouldnt()]);
    const threads = server.gateway.asked.filter(({ call }) => call.endsWith("/threads"));
    expect(threads).toHaveLength(30);
    const kept = server.world.host.everything();
    expect(kept).toContain(`thread:${messages[0]!.id}`);
    expect(kept).not.toContain(`thread:${messages.at(-1)!.id}`);
  });

  it("#4187: a whole day of one person's takes less than a fifth of what the service has for one", async () => {
    const { engine } = await ready();
    const { host, pass } = server.world;
    /** What `work` and everything it left to delete later costs, `times` a day. */
    const dayOf = async (times: number, work: () => Promise<void>) => {
      await host.settled();
      const before = { rows: host.rows().written, requests: host.requests() };
      await work();
      for (const ms of [60_000, 16 * 60_000, DAY, DAY]) {
        pass(ms);
        await host.tick();
        await host.settled();
      }
      const [rows, requests] = [host.rows().written, host.requests()];
      return {
        rows: (rows - before.rows) * times,
        requests: (requests - before.requests) * times,
      };
    };
    const asked = async (card: string, attachments: object[] = []) => {
      const message = server.message({ attachments });
      server.gateway.happen("MESSAGE_CREATE", message);
      const delivery = await engine.seen("event", (one) => one.eventId === message.id);
      await soon(() => expect(server.gateway.texts(message.id)).toEqual([LINES.serverWorking()]));
      const what = { as: "card", card, text: "canary-answer" };
      expect(await server.send(engine, delivery, what)).toMatchObject({
        value: { outcome: "posted" },
      });
      return { delivery, thread: message.id, what };
    };
    // The most a mention alone can cost: with ten files, and an answer that nobody looks at.
    const files = Array.from({ length: 10 }, (_, n) => ({
      id: `71000000000000000${n}`,
      filename: "a",
      size: 1,
      url: "https://cdn.discordapp.com/attachments/1/2/a",
    }));
    const mentions = await dayOf(HEARD_A_DAY, async () => void (await asked("card-2", files)));
    // The rest of the day can go to commands, with as many files each.
    const attachments = files;
    const message = { author: { id: BEA }, content: "look", attachments };
    const data = {
      type: 3,
      name: "Ask my bot",
      target_id: "9",
      resolved: { messages: { 9: message } },
    };
    const commands = await dayOf(EVENTS_A_DAY - HEARD_A_DAY, async () => {
      await server.world.post(server.interaction({ type: 2, channel_id: CHANNEL, data }));
      await engine.seen("event", (one) => one.kind === "ask");
    });
    // Two presses go with a mention to its answer, and all three count toward the person's day.
    const answers = await dayOf(EVENTS_A_DAY / 3, async () => {
      const { delivery, thread, what } = await asked("card-3");
      await server.press("see card-3", thread);
      const seen = await engine.seen("event", (one) => one.kind === "press" && one.press === "see");
      const { token } = seen.reply!;
      await server.send(engine, seen, what, { reply: token });
      await server.press("post card-3", thread);
      await engine.seen("event", (one) => one.kind === "press" && one.press === "post");
      const gone = { as: "card-gone", card: "card-3", posted: true };
      await server.send(engine, delivery, gone);
      await server.send(engine, seen, gone, { reply: token });
      await server.send(engine, delivery, { as: "post", text: "canary-answer" });
      expect(server.gateway.texts(thread)).toEqual(["canary-answer"]);
    });
    const worst = {
      rows: mentions.rows + commands.rows,
      requests: mentions.requests + commands.requests,
    };
    for (const { rows, requests } of [worst, answers]) {
      expect(rows).toBeGreaterThan(1_000);
      expect(rows).toBeLessThan(100_000 / 5);
      expect(requests).toBeLessThan(100_000 / 5);
    }
  });

  it("#4187: once a person's day is used up a mention leaves one line, and Stop still goes through", async () => {
    const { engine, message } = await mentioned();
    const stop = () => server.press(`stop ${message.id}`, message.id);
    // Presses count too, and so did the command that linked the channel.
    for (let one = 2; one < EVENTS_A_DAY; one += 1) expect(await stop()).toEqual({ type: 6 });
    await server.world.host.settled();
    const before = engine.deliveries.length;
    server.gateway.happen("MESSAGE_CREATE", server.message());
    await soon(() => expect(server.gateway.texts(CHANNEL)).toEqual([LINES.serverCouldnt()]));
    const { written } = server.world.host.rows();
    server.gateway.happen("MESSAGE_CREATE", server.message());
    // A few times, so that pressing it all day costs nothing.
    for (let one = 0; one < 3; one += 1) expect(await stop()).toEqual({ type: 6 });
    await soon(() => expect(engine.deliveries).toHaveLength(before + 3));
    expect(await stop()).toMatchObject({ type: 4, data: { content: LINES.today() } });
    await server.world.host.settled();
    expect(server.world.host.rows().written - written).toBeLessThan(20);
    expect(server.gateway.texts(CHANNEL)).toHaveLength(1);
    expect(server.gateway.asked.filter(({ call }) => call.endsWith("/threads"))).toHaveLength(1);
  });

  it("#4187: once everybody's day is used up a mention gets one line and starts nothing, and what runs goes on", async () => {
    early();
    const at = await ready();
    await everybodysDayIsUsedUp();
    const before = at.engine.deliveries.length;
    server.gateway.happen("MESSAGE_CREATE", server.message());
    server.gateway.happen("MESSAGE_CREATE", server.message());
    // Everyone there reads it, so it says nothing of the reason.
    await soon(() => expect(server.gateway.texts(CHANNEL)).toEqual([LINES.serverCouldnt()]));
    await soon(() => expect(at.listener.health()).toContain("waiting=0"));
    // The answer that was ready can still be looked at, and Stop still works.
    await see(at);
    expect(await server.press(`stop ${at.thread}`, at.thread)).toEqual({ type: 6 });
    await soon(() => expect(at.engine.deliveries).toHaveLength(before + 2));
    // A new day of the host's.
    server.world.pass(DAY);
    const next = server.message();
    server.gateway.happen("MESSAGE_CREATE", next);
    await at.engine.seen("event", (one) => one.eventId === next.id);
    expect(at.engine.deliveries).toHaveLength(before + 3);
    expect(server.gateway.texts(CHANNEL)).toHaveLength(1);
    expect(server.gateway.asked.filter(({ call }) => call.endsWith("/threads"))).toHaveLength(2);
  });

  it("#4187: what won't run is said at once, with no reason for everyone to read", async () => {
    let result: ChatGot["result"] = "refused";
    const engine = await server.engine(() => result);
    await server.link(engine, "channel");
    await server.ready(server.listen());
    const line = async (expected: string) => {
      const message = server.message();
      server.gateway.happen("MESSAGE_CREATE", message);
      await soon(() => expect(server.gateway.texts(message.id)).toEqual([expected]));
    };
    for (const no of ["refused", "gone"] as const) {
      result = no;
      await line(LINES.serverNot(PERSON));
    }
    // The service itself says this one too, and then the engine knows of nothing.
    result = "full";
    await line(LINES.serverCouldnt());
    result = "waiting";
    await line(LINES.serverWaiting(PERSON));
    engine.socket.terminate();
    await engine.closed;
    // The engine never had it, so there is nothing to see in Clawtrate.
    await line(LINES.serverCouldnt());
  });

  it("#4187: an engine can post nowhere but where its person was heard", async () => {
    const { engine, delivery } = await ready();
    const before = server.gateway.asked.length;
    for (const threadId of [CHANNEL, OTHER_CHANNEL, DIRECT, "../../guilds/1"])
      for (const what of [
        { as: "post", text: "canary" },
        { as: "card", card: "card-2", text: "canary" },
        { as: "status", status: "working" },
      ])
        expect(await server.send(engine, delivery, what, { threadId })).toMatchObject({
          value: { outcome: "failed" },
        });
    expect(server.gateway.asked).toHaveLength(before);
  });

  it("#4187: nothing anyone wrote and no name is in a log or in what is kept", async () => {
    const at = await ready();
    await see(at);
    await server.press("post card-1", at.thread);
    await server.send(at.engine, at.delivery, { as: "card-gone", card: "card-1", posted: true });
    await server.send(at.engine, at.delivery, { as: "post", text: "canary-answer" });
    const eve = server.message({ author: { id: EVE, username: "canary-eve" } });
    server.gateway.happen("MESSAGE_CREATE", eve);
    server.gateway.next.push("drop", new Response("canary-error", { status: 500 }));
    await server.world.host.settled();
    expect(server.world.host.everything()).toContain(at.thread);
    expect(server.world.host.everything()).not.toContain("canary");
    expect(server.world.lines.join("\n")).not.toContain("canary");
  });

  it("#4187: no post of the app's has a preview, a picture by its address or a notification", async () => {
    const at = await ready("canary https://example.com/picture.png");
    await see(at);
    await server.press("post card-1", at.thread);
    await server.send(at.engine, at.delivery, { as: "card-gone", card: "card-1", posted: true });
    await server.send(at.engine, at.delivery, {
      as: "post",
      text: "https://example.com @everyone",
    });
    const posts = [...server.gateway.asked, ...server.theirs()].filter(
      ({ call }) => /^(POST|PATCH) /.test(call) && !call.endsWith("/threads"),
    );
    expect(posts.length).toBeGreaterThanOrEqual(4);
    for (const { body } of posts) {
      expect(Number(body.flags) & 4).toBe(4);
      expect(body.allowed_mentions).toEqual({ parse: [] });
      expect(body).not.toHaveProperty("embeds");
      expect(body).not.toHaveProperty("attachments");
    }
  });
});

describe("A direct message", () => {
  const direct = async (got?: Parameters<Server["engine"]>[0]) => {
    const engine = await server.engine(got);
    await server.link(engine, "direct");
    await server.ready(server.listen());
    return engine;
  };

  it("#4187: is answered right there, with no mention and no press", async () => {
    const engine = await direct();
    const message = server.direct("canary-hello");
    server.gateway.happen("MESSAGE_CREATE", message);
    const delivery = await engine.seen("event");
    expect(delivery).toMatchObject({
      kind: "message",
      text: "canary-hello",
      audience: "private",
      placeId: BEA,
      eventId: message.id,
      threadId: DIRECT,
      unsigned: "direct",
    });
    expect(delivery).not.toHaveProperty("signed");
    await soon(() => expect(server.gateway.texts(DIRECT)).toEqual([LINES.working(FACE.name)]));
    await server.send(engine, delivery, { as: "post", text: "canary-there" });
    expect(server.gateway.texts(DIRECT)).toEqual(["canary-there"]);
    await server.send(engine, delivery, { as: "status", status: "done" });
    expect(server.gateway.texts(DIRECT)).toEqual(["canary-there"]);
  });

  it("#4187: a late repeat of 'done' leaves the line of the next question", async () => {
    const engine = await direct();
    const texts = () => server.gateway.texts(DIRECT);
    const ask = async (words: string) => {
      const message = server.direct(words);
      server.gateway.happen("MESSAGE_CREATE", message);
      const delivery = await engine.seen("event", (one) => one.eventId === message.id);
      await soon(() => expect(texts()).toEqual([LINES.working(FACE.name)]));
      return delivery;
    };
    const first = await ask("canary-one");
    const done = () =>
      server.send(engine, first, { as: "status", status: "done" }, { sendId: "done-1" });
    await done();
    expect(texts()).toEqual([]);
    await ask("canary-two");
    expect(await done()).toMatchObject({ value: { outcome: "posted" } });
    expect(texts()).toEqual([LINES.working(FACE.name)]);
  });

  it("#4187: gets the plain line once everybody's day is used up, and starts nothing", async () => {
    early();
    const engine = await server.engine();
    await server.link(engine, "direct");
    const listener = server.listen();
    await server.ready(listener);
    await everybodysDayIsUsedUp();
    for (const words of ["canary-one", "canary-two"])
      server.gateway.happen("MESSAGE_CREATE", server.direct(words));
    const line = LINES.full("Discord");
    await soon(() => expect(server.gateway.texts(DIRECT)).toEqual([line]));
    await soon(() => expect(listener.health()).toContain("waiting=0"));
    server.world.pass(61 * MINUTE);
    for (const words of ["canary-later", "canary-last"])
      server.gateway.happen("MESSAGE_CREATE", server.direct(words));
    await soon(() => expect(server.gateway.texts(DIRECT)).toEqual([line, line]));
    await soon(() => expect(listener.health()).toContain("waiting=0"));
    server.world.pass(DAY);
    server.gateway.happen("MESSAGE_CREATE", server.direct("canary-three"));
    expect(await engine.seen("event")).toMatchObject({ text: "canary-three" });
    expect(server.gateway.texts(DIRECT).slice(0, 2)).toEqual([line, line]);
    expect(server.gateway.texts(DIRECT).slice(2)).not.toContain(line);
  });

  it("#4187: can be stopped, and then its line goes", async () => {
    const engine = await direct();
    server.gateway.happen("MESSAGE_CREATE", server.direct("canary-long"));
    await soon(() => expect(server.gateway.texts(DIRECT)).toHaveLength(1));
    expect(await server.press(`stop ${DIRECT}`, DIRECT)).toEqual({ type: 6 });
    const stop = await engine.seen("event", (one) => one.kind === "stop");
    await server.send(engine, stop, { as: "status", status: "done" });
    expect(server.gateway.texts(DIRECT)).toEqual([]);
  });

  it("#4187: a forwarded one counts as somebody else's words", async () => {
    const engine = await direct();
    const forwarded = server.direct("", {
      message_reference: { type: 1, message_id: "1", channel_id: OTHER_CHANNEL },
      message_snapshots: [{ message: { content: "canary-forwarded", attachments: [] } }],
    });
    server.gateway.happen("MESSAGE_CREATE", forwarded);
    expect(await engine.seen("event")).toMatchObject({
      kind: "ask",
      own: false,
      text: "canary-forwarded",
      audience: "private",
    });
  });

  it("#4187: its files come from Discord's own file host and no other", async () => {
    const engine = await direct();
    const file = (id: string, url: string) => ({
      id,
      filename: `canary-${id}.pdf`,
      content_type: "application/pdf",
      size: 9,
      url,
    });
    const attachments = [
      file("710000000000000001", "https://cdn.discordapp.com/attachments/1/2/a.pdf"),
      file("710000000000000002", "https://cdn.discordapp.com.example.com/a.pdf"),
      file("710000000000000003", "http://cdn.discordapp.com/a.pdf"),
    ];
    server.gateway.happen("MESSAGE_CREATE", server.direct("read it", { attachments }));
    const delivery = await engine.seen("event");
    expect(delivery.kind === "message" && delivery.files.map(({ id }) => id)).toEqual([
      "710000000000000001",
    ]);
    expect(JSON.stringify(delivery)).not.toContain("https:");
  });

  it("#4187: from someone with no link gets one line and starts nothing", async () => {
    const engine = await direct();
    const place = { author: { id: EVE }, channel_id: "610000000000000002" };
    server.gateway.happen("MESSAGE_CREATE", server.direct("canary-a", place));
    server.gateway.happen("MESSAGE_CREATE", server.direct("canary-b", place));
    await soon(() =>
      expect(server.gateway.texts("610000000000000002")).toEqual([LINES.notLinked()]),
    );
    await server.world.host.settled();
    expect(engine.deliveries).toEqual([]);
  });
});
