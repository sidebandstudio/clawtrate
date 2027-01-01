import type { ChatBegun, ChatDelivery, ChatGot } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_OPEN_DELIVERIES } from "../../src/engine-room.ts";
import { EVENTS_A_DAY } from "../../src/installation-room.ts";
import { HEARD_A_DAY } from "../../src/listener/listener.ts";
import { ASK_MS, DAY_REQUESTS, FULL_AT } from "../../src/day.ts";
import { DAY, KEEP_MS, MINUTE } from "../../src/room.ts";
import { LINES } from "../../src/words.ts";
import { engineKey, type StandInEngine } from "../stand-ins.ts";
import { APP, FACE, ORIGIN } from "../world.ts";
import { ME } from "./gateway-stand-in.ts";
import {
  BEA,
  CHANNEL,
  createServer,
  DIRECT,
  EVE,
  idAt,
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
/** What the engine says to each thing it is handed. */
type Got = Parameters<Server["engine"]>[0];
/** From a mention to the line that says its answer is ready. */
const ready = async (answer = "canary-answer", got?: Got) => {
  const { engine, listener, message, delivery } = await mentioned(got);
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
const mentioned = async (got?: Got, own = engineKey()) => {
  const engine = await server.engine(got, own);
  await server.link(engine, "channel");
  const listener = server.listen();
  await server.ready(listener);
  const message = server.message();
  server.gateway.happen("MESSAGE_CREATE", message);
  return { engine, listener, message, delivery: await engine.seen("event") };
};
type Ready = Awaited<ReturnType<typeof ready>>;
const see = async ({ engine, card, thread }: Pick<Ready, "engine" | "card" | "thread">) => {
  const seen = engine.deliveries.length;
  expect(await server.press("see card-1", thread)).toEqual({ type: 5, data: { flags: 64 } });
  await soon(() => expect(engine.deliveries).toHaveLength(seen + 1));
  const pressed = engine.deliveries.at(-1) as ChatDelivery;
  await server.send(engine, pressed, card, { reply: pressed.reply!.token });
  return pressed;
};

/** Gives a thread a link of its own. */
const linkThread = async (engine: StandInEngine, thread: string, linkId = "link-2") => {
  const request = await server.signIn(engine);
  const data = { type: 1, name: "clawtrate", options: [{ type: 1, name: "link" }] };
  await server.world.post(server.interaction({ type: 2, channel_id: thread, data }));
  await engine.seen("place", (one) => one.request === request);
  const link = { kind: "link", linkId, request, placeId: thread, face: FACE };
  expect(await engine.call(link)).toMatchObject({ ok: true });
};

/** Early in a day of the host's, so that a test doesn't run into the next one. */
const early = () => server.world.pass(DAY - (server.world.now() % DAY) + MINUTE);
const everybodysDayIsUsedUp = async () => {
  await server.world.host.day.report({ written: FULL_AT * DAY_REQUESTS });
  server.world.pass(ASK_MS);
};

describe("A mention in a server", () => {
  it("#5897: a bare mention gets one hint in the channel without opening a thread or starting a run", async () => {
    const engine = await server.engine();
    await server.link(engine, "channel");
    await server.ready(server.listen());
    const message = server.message({ content: `  <@!${ME}>  ` });
    server.gateway.happen("MESSAGE_CREATE", message);
    await soon(() => expect(server.gateway.texts(CHANNEL)).toEqual([LINES.askQuestion()]));
    expect(server.gateway.asked.some(({ call }) => call.endsWith("/threads"))).toBe(false);
    expect(engine.deliveries).toEqual([]);
  });

  it("#5897: a hint takes no other line's hour, so a question that fails after it is still told", async () => {
    const engine = await server.engine();
    await server.link(engine, "channel");
    await server.ready(server.listen());
    const write = (content?: string) =>
      server.gateway.happen("MESSAGE_CREATE", server.message(content ? { content } : {}));
    write(`<@${ME}>`);
    await soon(() => expect(server.gateway.texts(CHANNEL)).toEqual([LINES.askQuestion()]));
    // More than a link takes in a minute.
    for (let one = 0; one < 33; one += 1) write();
    await soon(() =>
      expect(server.gateway.texts(CHANNEL)).toEqual([LINES.askQuestion(), LINES.serverCouldnt()]),
    );
  });

  it("#5897: a mention with just a file still reaches the bot in a thread", async () => {
    const engine = await server.engine();
    await server.link(engine, "channel");
    await server.ready(server.listen());
    const id = "710000000000000001";
    const message = server.message({
      content: `<@${ME}>`,
      attachments: [
        {
          id,
          filename: "notes.txt",
          size: 1,
          url: "https://cdn.discordapp.com/attachments/1/2/notes.txt",
        },
      ],
    });
    server.gateway.happen("MESSAGE_CREATE", message);
    expect(await engine.seen("event")).toMatchObject({
      kind: "message",
      threadId: message.id,
      text: "",
      files: [{ id }],
    });
  });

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
  });

  it("#5846: a press on a copy that ran out is the engine's to answer, and a post takes the line away", async () => {
    let says: ChatGot["result"] = "let-go";
    const at = await ready(undefined, (one) =>
      one.kind === "press" && one.press === "post" ? says : "running",
    );
    await see(at);
    server.world.pass(16 * 60_000);
    await server.world.host.tick();
    await soon(() => expect(server.gateway.texts(at.thread)).toEqual([LINES.noAnswer()]));
    // The copy may still stand open at its person.
    expect(await server.press("post card-1", at.thread)).toEqual({ type: 6 });
    await soon(() => expect(server.theirs().at(-1)?.body.content).toBe(LINES.letGo()));
    // It still waits, so this posts it.
    says = "running";
    await server.press("post card-1", at.thread);
    const posts = () =>
      at.engine.deliveries.filter((one) => one.kind === "press" && one.press === "post");
    await soon(() => expect(posts()).toHaveLength(2));
    await server.send(at.engine, posts()[1]!, { as: "post", text: "canary-answer" });
    expect(server.gateway.texts(at.thread)).toEqual(["canary-answer"]);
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

  it("#4187: 'Start a new chat' in such a thread isn't taken for a settled answer", async () => {
    const { thread } = await ready();
    // It comes from the person's own bot, which they asked there with a command.
    const own = await server.engine();
    await server.link(own, "direct", "link-2");
    const offer = { id: idAt(server.world.now()), flags: 64 };
    expect(await server.press("new-chat offer-1", thread, BEA, offer)).toMatchObject({ type: 6 });
    expect(await own.seen("event", (one) => one.kind === "press")).toMatchObject({
      linkId: "link-2",
      press: "new-chat",
      card: "offer-1",
      senderId: BEA,
    });
  });

  it.each(["post", "dont"])(
    "#4187: '%s' on a command's card counts in such a thread that has a link of its own",
    async (press) => {
      const { thread } = await ready();
      const own = await server.engine();
      await linkThread(own, thread);
      const data = {
        type: 1,
        name: "ask",
        options: [{ type: 3, name: "question", value: "canary-question" }],
      };
      await server.world.post(server.interaction({ type: 2, channel_id: thread, data }));
      const asked = await own.seen("event");
      const card = { as: "card", card: "card-9", text: "canary-answer" };
      expect(await server.send(own, asked, card, { reply: asked.reply!.token })).toMatchObject({
        value: { outcome: "posted" },
      });
      const copy = { id: idAt(server.world.now()), flags: 64 };
      expect(await server.press(`${press} card-9`, thread, BEA, copy)).toEqual({ type: 6 });
      expect(await own.seen("event", (one) => one.kind === "press")).toMatchObject({
        linkId: "link-2",
        card: "card-9",
        press,
      });
    },
  );

  const opened = () => server.gateway.asked.filter(({ call }) => call.endsWith("/threads"));
  it("#4187: a mention in such a thread goes to its own bot, and the channel's bot goes on there", async () => {
    const { delivery, engine, thread } = await ready();
    const own = await server.engine();
    await linkThread(own, thread);
    const mention = (words: string) => {
      const message = server.message({
        channel_id: thread,
        channel_type: 11,
        content: `<@${ME}> ${words}`,
      });
      server.gateway.happen("MESSAGE_CREATE", message);
      return message.id;
    };
    const eventId = mention("canary-more");
    const asked = await own.seen("event");
    expect(asked).toMatchObject({ linkId: "link-2", eventId, placeId: thread, threadId: thread });
    await soon(() =>
      expect(server.gateway.texts(thread)).toEqual([LINES.ready(PERSON), LINES.serverWorking()]),
    );
    expect(engine.deliveries).toHaveLength(1);
    expect(opened()).toHaveLength(1);
    // What the channel's bot was asked there before still gets its answer.
    const posted = { value: { outcome: "posted" } };
    const gone = { as: "card-gone", card: "card-1", posted: true };
    await server.send(engine, delivery, gone);
    expect(
      await server.send(engine, delivery, { as: "post", text: "canary-answer" }),
    ).toMatchObject(posted);
    expect(await server.send(own, asked, { as: "post", text: "canary-own" })).toMatchObject(posted);
    expect(server.gateway.texts(thread)).toContain("canary-own");
    // Without its own link the thread is the channel's again, and the other way round.
    expect(await own.call({ kind: "end", linkId: "link-2" })).toMatchObject({ ok: true });
    await server.world.host.settled();
    const again = mention("canary-again");
    expect(await engine.seen("event", (one) => one.eventId === again)).toMatchObject({
      placeId: CHANNEL,
      threadId: thread,
    });
    await linkThread(own, thread, "link-3");
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    await server.world.host.settled();
    const last = mention("canary-last");
    await own.seen("event", (one) => one.eventId === last);
    expect(opened()).toHaveLength(1);
  });

  it("#4187: Stop there stops the bot whose line it stands on", async () => {
    const { engine, message } = await mentioned();
    const thread = message.id;
    const lines = () => [...server.gateway.shown.values()].filter((one) => one.channel === thread);
    await soon(() => expect(lines()).toHaveLength(1));
    const own = await server.engine();
    await linkThread(own, thread);
    server.gateway.happen("MESSAGE_CREATE", server.message({ channel_id: thread }));
    await own.seen("event");
    await soon(() => expect(lines()).toHaveLength(2));
    const [first, second] = lines();
    expect(await server.press(`stop ${thread}`, thread, BEA, second!.id)).toEqual({ type: 6 });
    expect(await own.seen("event", (one) => one.kind === "stop")).toMatchObject({
      linkId: "link-2",
    });
    expect(engine.deliveries).toHaveLength(1);
    expect(await server.press(`stop ${thread}`, thread, BEA, first!.id)).toEqual({ type: 6 });
    expect(await engine.seen("event", (one) => one.kind === "stop")).toMatchObject({
      linkId: "link-1",
    });
  });

  it("#4187: a thread that a person opened and linked is answered in, and none is opened in it", async () => {
    const thread = "620000000000000001";
    const own = await server.engine();
    await linkThread(own, thread);
    await server.ready(server.listen());
    server.gateway.happen(
      "MESSAGE_CREATE",
      server.message({ channel_id: thread, channel_type: 11 }),
    );
    const asked = await own.seen("event");
    expect(asked).toMatchObject({ placeId: thread, threadId: thread, unsigned: "mention" });
    await soon(() => expect(server.gateway.texts(thread)).toEqual([LINES.serverWorking()]));
    expect(await server.send(own, asked, { as: "post", text: "canary-own" })).toMatchObject({
      value: { outcome: "posted" },
    });
    expect(opened()).toEqual([]);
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

  it("#4187: 'See it' stands only under an answer that its person can then be shown whole", async () => {
    const { delivery, engine, message } = await mentioned();
    const link = "[slack.com](https://evil.example) ";
    for (const long of [
      { text: "x".repeat(1_880), note: `With ${"a_".repeat(50)}` },
      { text: `${link.repeat(30)}${"x".repeat(1_880 - 30 * link.length)}`, note: "y".repeat(100) },
    ]) {
      const card = { as: "card", card: "card-1", ...long };
      expect(await server.send(engine, delivery, card)).toMatchObject({
        value: { outcome: "failed", why: "too-long" },
      });
      expect(server.gateway.texts(message.id)).not.toContain(LINES.ready(PERSON));
    }
    // As long as Discord takes it.
    const text = "x".repeat(1_891);
    const card = { as: "card", card: "card-1", text, note: "a_".repeat(35) };
    expect(await server.send(engine, delivery, card)).toMatchObject({
      value: { outcome: "posted" },
    });
    await see({ engine, card, thread: message.id });
    const shown = server.theirs().at(-1)!.body.content;
    expect(shown).toBe(`${text}\n-# ${"a\\_".repeat(35)}`);
    expect(shown).toHaveLength(2_000);
  });

  const world = () => server.world.now();
  /** The line of "See it", made then, as it may still stand on a screen. */
  const lineOf = (at: number) => ({ id: idAt(at), flags: 4, content: LINES.ready(PERSON) });
  /** What the person reads who presses a button of an answer whose link is gone, and only they. */
  const saysEnded = async (thread: string, at: number) => {
    const says = (content: string) => ({ type: 4, data: { content, flags: 64 + 4 } });
    const line = lineOf(at);
    expect(await server.press("see card-1", thread, BEA, line)).toMatchObject(
      says(LINES.pressEnded()),
    );
    for (const button of ["post card-1", "dont card-1"])
      expect(await server.press(button, thread, BEA, { id: idAt(at), flags: 64 })).toMatchObject(
        says(LINES.cardEnded()),
      );
    expect(await server.press("see card-1", thread, EVE, line)).toMatchObject(
      says(LINES.notYours()),
    );
  };

  it("#4187: a press on an answer that was settled says that, while its bot is still there", async () => {
    const at = await ready();
    await server.send(at.engine, at.delivery, { as: "card-gone", card: "card-1", posted: true });
    await server.send(at.engine, at.delivery, { as: "post", text: "canary-answer" });
    await soon(() => expect(server.gateway.texts(at.thread)).toEqual(["canary-answer"]));
    const before = at.engine.deliveries.length;
    const copy = { id: idAt(world()), flags: 64 };
    for (const [button, message] of [
      ["see card-1", lineOf(world())],
      ["post card-1", copy],
    ] as const)
      expect(await server.press(button, at.thread, BEA, message)).toMatchObject({
        type: 4,
        data: { content: LINES.settled() },
      });
    expect(at.engine.deliveries).toHaveLength(before);
  });

  it("#4187: after an unlink the lines say so, and no press or mention starts anything", async () => {
    const { engine, thread } = await ready();
    const before = engine.deliveries.length;
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    await soon(() => expect(server.gateway.texts(thread)).toEqual([LINES.noAnswer()]));
    await saysEnded(thread, world());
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
    const shown = world();
    server.world.pass(MINUTE);
    await server.link(await server.engine(), "channel", "link-2");
    await soon(() => expect(server.gateway.texts(thread)).toEqual([LINES.noAnswer()]));
    await saysEnded(thread, shown);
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

  it("#4187: what failed is one fixed line that names no bot and no reason", async () => {
    const { delivery, engine } = await mentioned();
    const thread = delivery.threadId;
    await soon(() => expect(server.gateway.texts(thread)).toEqual([LINES.serverWorking()]));
    for (const why of ["limit", "signed-out"]) {
      await server.send(engine, delivery, { as: "status", status: "failed", why });
      expect(server.gateway.texts(thread).at(-1)).toBe(
        `Clawtrate couldn't answer this. ${PERSON} can see why in Clawtrate.`,
      );
    }
    expect(server.gateway.texts(thread)).not.toContain(LINES.serverWorking());
    expect(JSON.stringify(server.gateway.asked)).not.toContain(FACE.name);
  });

  it("#4187: a run that a change in Clawtrate ended leaves its line saying that no answer was posted, also when the listener was away", async () => {
    const { delivery, engine, listener } = await mentioned();
    const thread = delivery.threadId;
    await soon(() => expect(server.gateway.texts(thread)).toEqual([LINES.serverWorking()]));
    listener.stop();
    await listener.done;
    await server.send(engine, delivery, { as: "status", status: "failed", why: "changed" });
    await server.world.host.settled();
    expect(server.gateway.texts(thread)).toEqual([LINES.serverWorking()]);
    await server.ready(server.listen());
    server.world.pass(MINUTE);
    await server.world.host.tick();
    expect(server.gateway.texts(thread)).toEqual(["No answer was posted."]);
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

  it("#9162: a Stop that didn't reach the engine says so to whoever pressed it", async () => {
    const own = engineKey();
    const got: Got = ({ eventId }) => (eventId.startsWith("open-") ? null : "running");
    const { engine, message, delivery } = await mentioned(got, own);
    // The engine has answered the question, so that one takes no place among the open ones. Its line
    // alone doesn't say so: it comes after a moment also without an answer.
    await server.world.host.settled();
    for (let i = 0; i < MAX_OPEN_DELIVERIES; i += 1)
      void server.world.host
        .engine(own.id)
        .deliver({ ...delivery, eventId: `open-${i}`, threadId: `open-${i}` } as ChatDelivery)
        .catch(() => {});
    await soon(() => expect(engine.deliveries).toHaveLength(1 + MAX_OPEN_DELIVERIES));
    const before = server.world.discord.calls.length;
    expect(await server.press(`stop ${message.id}`, message.id)).toEqual({ type: 6 });
    await soon(() =>
      expect(server.world.discord.calls.slice(before).map(({ body }) => body)).toMatchObject([
        { content: "Stop didn't get through. Press it again.", flags: 68 },
      ]),
    );
    expect(server.gateway.texts(message.id)).toEqual([LINES.serverWorking()]);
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
    expect(server.gateway.asked.at(-1)!.body.components).toEqual([
      {
        type: 1,
        components: [{ type: 2, style: 5, label: "Open Clawtrate", url: `${ORIGIN}/open/discord` }],
      },
    ]);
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
    const { engine, listener, message } = await mentioned();
    const stop = () => server.press(`stop ${message.id}`, message.id);
    // Presses count too, and so did the command that linked the channel.
    for (let one = 2; one < EVENTS_A_DAY; one += 1) expect(await stop()).toEqual({ type: 6 });
    await server.world.host.settled();
    const before = engine.deliveries.length;
    server.gateway.happen("MESSAGE_CREATE", server.message());
    await soon(() => expect(server.gateway.texts(CHANNEL)).toEqual([LINES.serverCouldnt()]));
    const { written } = server.world.host.rows();
    server.gateway.happen("MESSAGE_CREATE", server.message());
    await soon(() => expect(listener.health()).toContain("heard=3 "));
    await soon(() => expect(listener.health()).toContain("waiting=0"));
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
    const line = async (expected: string, more?: { content: string }) => {
      const message = server.message(more);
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
    await line(LINES.serverCouldnt(), { content: `<@${ME}> ${"€".repeat(3_000)}` });
    engine.socket.terminate();
    await engine.closed;
    // The engine never had it, so there is nothing to see in Clawtrate.
    const message = server.message();
    server.gateway.happen("MESSAGE_CREATE", message);
    await soon(() => expect(server.gateway.texts(message.id)).toEqual([LINES.serverWorking()]));
    await soon(() => expect(server.world.waiting()).toHaveLength(1));
    server.world.pass(2 * MINUTE);
    await server.world.host.tick();
    await soon(() => expect(server.gateway.texts(message.id)).toEqual([LINES.serverCouldnt()]));
  });

  it("#6435: a mention that comes two minutes after it was written opens no thread and starts nothing, and what runs goes on", async () => {
    const at = await ready();
    const before = at.engine.deliveries.length;
    // Its machine's clock is wrong, so it takes them for new.
    await server.ready(server.listen({ behind: 5 * MINUTE }));
    const heard = (ms: number) =>
      server.gateway.happen("MESSAGE_CREATE", server.message({}, server.world.now() - ms));
    heard(2 * MINUTE);
    await soon(() => expect(server.gateway.texts(CHANNEL)).toEqual([LINES.serverCouldnt()]));
    await server.world.host.settled();
    expect(server.gateway.asked.filter(({ call }) => call.endsWith("/threads"))).toHaveLength(1);
    expect(server.gateway.texts(at.thread)).toEqual([LINES.ready(PERSON)]);
    expect(at.engine.deliveries).toHaveLength(before);
    heard(MINUTE);
    await soon(() => expect(at.engine.deliveries).toHaveLength(before + 1));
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

describe("The name of a linked channel's server", () => {
  const NAME = "canary-server";
  const looked = () =>
    server.gateway.asked.filter(({ call }) => call === `GET /guilds/${SERVER}`).length;
  const listens = async () => {
    await server.ready(server.listen());
    server.gateway.names.set(SERVER, NAME);
  };
  /** The engine's next message there is the one just asked, so the link stands. */
  const answers = async (engine: Awaited<ReturnType<typeof server.engine>>) => {
    server.gateway.happen("MESSAGE_CREATE", server.message());
    await soon(() => expect(engine.deliveries).toHaveLength(1));
  };

  it("#5485: is asked once as the channel is linked, goes to that engine and is kept nowhere", async () => {
    await listens();
    const engine = await server.engine();
    const direct = await engine.call(await server.linking(engine, "direct"));
    expect(direct).toMatchObject({ ok: true, value: null });
    expect(looked()).toBe(0);
    const channel = await server.linking(engine, "channel", "link-2");
    expect(looked()).toBe(0);
    expect(await engine.call(channel)).toMatchObject({ ok: true, value: { server: NAME } });
    await answers(engine);
    expect(looked()).toBe(1);
    const { host, lines } = server.world;
    expect(host.everything() + lines.join()).not.toContain(NAME);
    expect(JSON.stringify(engine.deliveries)).not.toContain(NAME);
  });

  it("#5485: a channel is linked all the same where the name can't be had", async () => {
    await listens();
    const headers = { "retry-after": "1" };
    const cases = [
      [undefined, null],
      ["", null],
      [{ text: NAME }, null],
      [new Response("{}", { status: 429, headers }), null],
      ["x".repeat(300), { server: "x".repeat(100) }],
    ] as const;
    for (const [at, [said, value]] of cases.entries()) {
      server.gateway.names.set(SERVER, said);
      if (said === undefined) server.gateway.names.delete(SERVER);
      const engine = await server.engine();
      const given = await server.linking(engine, "channel", `link-${at}`);
      expect(await engine.call(given)).toMatchObject({ ok: true, value });
      await answers(engine);
      server.world.pass(MINUTE);
    }
  });

  it("#5485: a listener that is away, or a Discord that doesn't answer, holds up no link for long", async () => {
    const first = await server.engine();
    expect(await first.call(await server.linking(first, "channel"))).toMatchObject({
      ok: true,
      value: null,
    });
    await listens();
    const { promise, resolve } = Promise.withResolvers<string>();
    server.gateway.names.set(SERVER, promise);
    const engine = await server.engine();
    const given = await server.linking(engine, "channel", "link-2");
    const from = performance.now();
    expect(await engine.call(given)).toMatchObject({ ok: true, value: null });
    expect(performance.now() - from).toBeLessThan(4_000);
    resolve(NAME);
    await answers(engine);
  });

  it.each(["unlinked", "given up", "begun with a link that went"])(
    "#5485: what is %s while Discord is asked isn't linked after it",
    async (how) => {
      await listens();
      const { promise, resolve } = Promise.withResolvers<string>();
      server.gateway.names.set(SERVER, promise);
      const engine = await server.engine();
      await server.link(engine, "direct");
      const given = await server.linking(engine, "channel", "link-2");
      if (how === "begun with a link that went") {
        const begun = await engine.call({ kind: "channel", linkId: "link-1" });
        given.request = (begun as { value: ChatBegun }).value.request;
        await server.uses(engine);
      }
      const linked = engine.call(given);
      await soon(() => expect(looked()).toBe(1));
      expect(
        await engine.call(
          how === "given up"
            ? { kind: "cancel", request: given.request }
            : { kind: "end", linkId: how === "unlinked" ? "link-2" : "link-1" },
        ),
      ).toMatchObject({ ok: true });
      resolve(NAME);
      expect(await linked).toMatchObject({ ok: false, why: "expired" });
      expect(server.world.host.everything()).not.toContain("link-2");
      server.gateway.happen("MESSAGE_CREATE", server.message());
      await soon(() => expect(server.gateway.texts(CHANNEL)).toHaveLength(1));
      expect(engine.deliveries).toEqual([]);
    },
  );
});

describe("The role Discord made for the app", () => {
  const OWN = "700000000000000001";
  const OTHER = "700000000000000002";
  /** Discord gives no text of a message that doesn't name the app itself. */
  const names = (role: string, more: Record<string, unknown> = {}) =>
    server.gateway.happen(
      "MESSAGE_CREATE",
      server.message({ content: "", mentions: [], mention_roles: [role], ...more }),
    );
  const asks = (more: Record<string, unknown> = {}) =>
    server.gateway.happen("MESSAGE_CREATE", server.message(more));
  const texts = () => server.gateway.texts(CHANNEL);
  const looked = () =>
    server.gateway.asked.filter(({ call }) => call === `GET /guilds/${SERVER}/roles`);
  const listens = async () => {
    const listener = server.listen();
    await server.ready(listener);
    server.gateway.roles.set(SERVER, [
      { id: SERVER },
      { id: OTHER, tags: { bot_id: EVE } },
      { id: OWN, tags: { bot_id: ME } },
    ]);
    return listener;
  };

  it("#5461: whoever names it reads once an hour how to ask, and still what comes of asking", async () => {
    const engine = await server.engine();
    await server.link(engine, "channel");
    await listens();
    const eve = { author: { id: EVE } };
    names(OWN, eve);
    await soon(() => expect(texts()).toEqual([LINES.pickApp()]));
    names(OWN, eve);
    asks(eve);
    await soon(() =>
      expect(texts()).toEqual([LINES.pickApp(), LINES.serverNotLinked(`<@${EVE}>`)]),
    );
    // Its own person reads it too, and only what names the app gets to their bot.
    names(OWN, { type: 19 });
    await soon(() => expect(texts()).toHaveLength(3));
    expect(texts()[2]).toBe(LINES.pickApp());
    asks();
    await soon(() => expect(engine.deliveries).toHaveLength(1));
    server.world.pass(61 * MINUTE);
    names(OWN, eve);
    await soon(() => expect(texts()).toHaveLength(4));
    expect(engine.deliveries).toHaveLength(1);
  });

  it("#5461: another role, a bot, a changed message and one that names the app too get no such line", async () => {
    const engine = await server.engine();
    await server.link(engine, "channel");
    await listens();
    names(OTHER);
    names(OWN, { author: { id: EVE, bot: true } });
    names(OWN, { webhook_id: "77" });
    names(OWN, { type: 7 });
    names(OWN, { edited_timestamp: "2026-12-22T20:00:00Z" });
    asks({ mention_roles: [OWN] });
    await soon(() => expect(engine.deliveries).toHaveLength(1));
    expect(texts()).toEqual([]);
    expect(looked()).toHaveLength(1);
  });

  it("#5461: a server is asked for its roles once an hour", async () => {
    await listens();
    names(OWN);
    await soon(() => expect(texts()).toHaveLength(1));
    server.world.pass(50 * MINUTE);
    names(OWN, { author: { id: EVE } });
    await soon(() => expect(texts()).toHaveLength(2));
    expect(looked()).toHaveLength(1);
    server.world.pass(11 * MINUTE);
    names(OWN);
    await soon(() => expect(texts()).toHaveLength(3));
    expect(looked()).toHaveLength(2);
  });

  it("#5461: where Discord can't say a server's roles it is asked again a minute later, or once it wants to be", async () => {
    const listener = await listens();
    const all = server.gateway.roles.get(SERVER)!;
    for (const [index, refusal, after] of [
      [1, { status: 503 }, 2],
      [2, { status: 429, headers: { "retry-after": "300" } }, 6],
    ] as const) {
      server.gateway.roles.set(SERVER, new Response("{}", refusal));
      names(OWN);
      await soon(() => expect(looked()).toHaveLength(index * 2 - 1));
      server.gateway.roles.set(SERVER, all);
      server.world.pass((after / 2 - 1) * MINUTE);
      names(OWN);
      // Last, so that everything before it was seen.
      asks({ channel_id: OTHER_CHANNEL });
      await soon(() => expect(listener.health()).toContain(`heard=${index} `));
      expect([looked().length, texts().length]).toEqual([index * 2 - 1, index - 1]);
      server.world.pass(after * MINUTE);
      names(OWN);
      await soon(() => expect(texts()).toHaveLength(index));
      expect(looked()).toHaveLength(index * 2);
      server.world.pass(61 * MINUTE);
    }
  });

  it("#5461: while Discord wants no calls at all, no server is asked for its roles", async () => {
    const listener = await listens();
    const headers = { "retry-after": "300", "x-ratelimit-global": "true" };
    server.gateway.roles.set(SERVER, new Response("{}", { status: 429, headers }));
    names(OWN);
    await soon(() => expect(looked()).toHaveLength(1));
    const elsewhere = { guild_id: "500000000000000009" };
    const calls = () => server.gateway.asked.filter(({ call }) => call.endsWith("/roles"));
    names(OWN, elsewhere);
    // Last, so that everything before it was seen.
    asks({ channel_id: OTHER_CHANNEL });
    await soon(() => expect(listener.health()).toContain("heard=1 "));
    expect(calls()).toHaveLength(1);
    server.world.pass(6 * MINUTE);
    names(OWN, elsewhere);
    await soon(() => expect(calls()).toHaveLength(2));
  });

  it("#5461: the same message heard again after a restart gets no second line", async () => {
    await listens();
    const { d } = names(OWN);
    await soon(() => expect(texts()).toEqual([LINES.pickApp()]));
    await listens();
    server.gateway.happen("MESSAGE_CREATE", d);
    names(OWN, { author: { id: EVE }, channel_id: OTHER_CHANNEL });
    await soon(() => expect(server.gateway.texts(OTHER_CHANNEL)).toHaveLength(1));
    expect(texts()).toHaveLength(1);
  });

  it("#6435: of two that came while the listener was away, one deleted since gets no line, and the other gets its own", async () => {
    const first = await listens();
    const session = first.session();
    first.stop();
    await first.done;
    // Discord takes its time over what was missed, and tells of the deletion last.
    server.gateway.control.replays = false;
    const { d } = names(OWN, { author: { id: EVE } });
    names(OWN, { channel_id: OTHER_CHANNEL });
    server.gateway.happen("MESSAGE_DELETE", { id: (d as { id: string }).id, channel_id: CHANNEL });
    const next = server.listen({ session });
    await soon(() => expect(server.gateway.said.at(-1)?.op).toBe(6));
    server.gateway.replay(2);
    await soon(() => expect(next.session()!.seen).toBeGreaterThan(session!.seen + 1));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(server.gateway.asked.filter(({ body }) => body?.content !== undefined)).toEqual([]);
    server.gateway.replay();
    await soon(() => expect(server.gateway.texts(OTHER_CHANNEL)).toEqual([LINES.pickApp()]));
    expect(texts()).toEqual([]);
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

  it.each([
    ["changed", "This stopped because the bot's settings here changed in Clawtrate. Ask again."],
    // One that an engine newer than this service gives.
    ["canary", `${FACE.name} couldn't answer this. Ask again.`],
  ])("#4187: says why there is no answer (%s)", async (why, line) => {
    const engine = await direct();
    server.gateway.happen("MESSAGE_CREATE", server.direct("canary-hello"));
    const delivery = await engine.seen("event");
    await soon(() => expect(server.gateway.texts(DIRECT)).toEqual([LINES.working(FACE.name)]));
    await server.send(engine, delivery, { as: "status", status: "failed", why });
    expect(server.gateway.texts(DIRECT)).toEqual([line]);
  });

  it("#4187: too long for a bot is told so, and doesn't reach it", async () => {
    const engine = await server.engine();
    await server.link(engine, "direct");
    await server.ready(server.listen());
    server.gateway.happen("MESSAGE_CREATE", server.direct("€".repeat(3_000)));
    await soon(() =>
      expect(server.gateway.texts(DIRECT)).toEqual([
        "This is too long for Otto. Send it shorter or in parts.",
      ]),
    );
    expect(engine.deliveries).toEqual([]);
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

  it("#4187: a run that waits in Clawtrate says so with a way there, in the place of its line", async () => {
    const engine = await direct();
    server.gateway.happen("MESSAGE_CREATE", server.direct("canary-long"));
    const delivery = await engine.seen("event");
    await soon(() => expect(server.gateway.texts(DIRECT)).toEqual([LINES.working(FACE.name)]));
    const shown = () => [...server.gateway.shown.values()].map(({ body }) => body);
    await server.send(engine, delivery, { as: "status", status: "waiting" });
    expect(shown().map(({ content }) => content)).toEqual([LINES.waiting(FACE.name)]);
    const button = { type: 2, style: 5, label: "Open Clawtrate", url: `${ORIGIN}/open` };
    expect(shown()[0]!.components).toEqual([{ type: 1, components: [button] }]);
    await server.send(engine, delivery, { as: "status", status: "working" });
    expect(shown().map(({ content }) => content)).toEqual([LINES.working(FACE.name)]);
    expect(JSON.stringify(shown()[0]!.components)).toContain(`"stop ${DIRECT}"`);
    await server.send(engine, delivery, { as: "post", text: "canary-there" });
    expect(server.gateway.texts(DIRECT)).toEqual(["canary-there"]);
  });

  it("#4187: in a server a line that waits stays as everyone may read it, whatever the reason", async () => {
    const { delivery, engine, message } = await mentioned();
    const waits = { as: "status", status: "waiting", why: "too-long" };
    await server.send(engine, delivery, waits);
    await soon(() =>
      expect(server.gateway.texts(message.id)).toEqual([LINES.serverWaiting(PERSON)]),
    );
    expect(JSON.stringify([...server.gateway.shown.values()])).not.toContain("Open Clawtrate");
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

  it("#4187: a file on the message it answers is only named, and one the app posted isn't", async () => {
    const engine = await direct();
    const id = "710000000000000001";
    const answers = (author: string) => ({
      type: 19,
      referenced_message: {
        author: { id: author },
        attachments: [{ id, filename: "canary.pdf", content_type: "application/pdf", size: 9 }],
      },
    });
    const file = { id, name: "canary.pdf", type: "", size: 0, unreadable: true };
    const cases: [string, object[]][] = [
      [EVE, [{ ...file, others: true }]],
      [BEA, [file]],
      [ME, []],
    ];
    for (const [author, files] of cases) {
      const text = `canary-${author}`;
      server.gateway.happen("MESSAGE_CREATE", server.direct(text, answers(author)));
      const delivery = await engine.seen("event", (one) => "text" in one && one.text === text);
      expect(delivery, text).toMatchObject({ kind: "message", files });
    }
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

describe("A line whose message Discord never told of", () => {
  const texts = () => server.gateway.texts(DIRECT);
  const posts = () => server.gateway.asked.filter(({ body }) => body.nonce !== undefined);
  const kept = (kind: string) =>
    server.world.host
      .everything()
      .split("\n")
      .flatMap((row) => {
        const { key, value } = JSON.parse(row) as { key: string; value: string };
        return key.startsWith(kind) ? [JSON.parse(value) as object] : [];
      });
  const minute = async () => {
    server.world.pass(MINUTE);
    await server.world.host.tick();
    await server.world.host.settled();
  };
  /** A direct message whose working line `turn` happens to. */
  const direct = async (turn: Server["gateway"]["next"][number], own = engineKey()) => {
    const engine = await server.world.engine({}, own);
    await server.link(engine, "direct");
    const listener = server.listen();
    await server.ready(listener);
    server.gateway.next.push(turn);
    server.gateway.happen("MESSAGE_CREATE", server.direct("canary-question"));
    const delivery = await engine.seen("event");
    await soon(() => expect(server.gateway.next).toEqual([]));
    return { engine, listener, delivery };
  };
  const answer = { as: "post", text: "canary-answer" };

  it("#4187: what is kept to find it again holds no word and no name", async () => {
    const { engine, delivery } = await direct("taken-and-gone");
    await server.world.host.settled();
    expect(texts()).toEqual([LINES.working(FACE.name)]);
    const at = expect.any(Number);
    const asked = { nonce: expect.stringMatching(/^[A-Za-z0-9_-]{16}$/), at };
    const line = { linkId: "link-1", thread: DIRECT, message: null, asked, at };
    expect(kept("line:")).toEqual([{ ...line, shows: "working", direct: true }]);
    // Nobody hears of the second one either.
    server.gateway.next.push(null, "drop");
    await server.send(engine, delivery, answer);
    expect(kept("line:")).toEqual([]);
    expect(kept("untold:")).toEqual([{ ...line, remove: true }]);
    await minute();
    expect(texts()).toEqual(["canary-answer"]);
    expect(kept("untold:")).toEqual([]);
    expect(posts().at(-1)!.body.content).toBe(LINES.serverWorking());
  });

  it("#4187: a line that Discord refused leaves nothing kept, and isn't asked for again", async () => {
    await direct(new Response("{}", { status: 403 }));
    await server.world.host.settled();
    expect(kept("line:")).toEqual([]);
    await minute();
    expect(posts()).toEqual([]);
  });

  it("#4187: a line whose message is known is never asked for again", async () => {
    await direct(null);
    await server.world.host.settled();
    expect(kept("line:")).toMatchObject([{ message: expect.any(String) }]);
    expect(kept("line:")[0]).not.toHaveProperty("asked");
    await minute();
    await minute();
    expect(posts()).toHaveLength(1);
    expect(texts()).toEqual([LINES.working(FACE.name)]);
  });

  it("#4187: while the bot still works, one that never arrived stands there after a minute, with Stop", async () => {
    const { engine, delivery } = await direct("drop");
    await server.world.host.settled();
    expect(texts()).toEqual([]);
    await minute();
    expect(texts()).toEqual([LINES.working(FACE.name)]);
    expect(JSON.stringify([...server.gateway.shown.values()])).toContain(`"stop ${DIRECT}"`);
    await server.send(engine, delivery, answer);
    expect(texts()).toEqual(["canary-answer"]);
  });

  it("#4187: once Discord may have forgotten it, it isn't posted a second time", async () => {
    await direct("taken-and-gone");
    await server.world.host.settled();
    server.gateway.forgets();
    server.world.pass(4 * MINUTE);
    await server.world.host.tick();
    await server.world.host.settled();
    expect(posts()).toHaveLength(1);
    expect(texts()).toEqual([LINES.working(FACE.name)]);
  });

  it("#4187: it still turns into another line, and one alone stands there", async () => {
    const { engine, delivery } = await direct("taken-and-gone");
    await server.send(engine, delivery, { as: "status", status: "waiting" });
    expect(texts()).toEqual([LINES.waiting(FACE.name)]);
    await server.send(engine, delivery, answer);
    expect(texts()).toEqual(["canary-answer"]);
  });

  it("#4187: it is asked for once more after Discord's own wait, and then goes", async () => {
    const { engine, delivery } = await direct("taken-and-gone");
    const busy = new Response("{}", { status: 429, headers: { "retry-after": "0.05" } });
    server.gateway.next.push(null, busy);
    await server.send(engine, delivery, answer);
    expect(texts()).toEqual(["canary-answer"]);
    expect(kept("untold:")).toEqual([]);
  });

  it("#4187: it goes when its link ends", async () => {
    const { engine } = await direct("taken-and-gone");
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    await server.world.host.settled();
    expect(texts()).toEqual([]);
  });

  it("#4187: the alarm waits its turn while the same line is being asked for", async () => {
    const { engine, delivery } = await direct("taken-and-gone");
    const { promise, resolve } = Promise.withResolvers<void>();
    server.gateway.next.push(null, promise);
    const sent = server.send(engine, delivery, answer);
    await soon(() => expect(posts()).toHaveLength(2));
    server.world.pass(MINUTE);
    const ticked = server.world.host.tick();
    // Long enough for a call that didn't wait.
    await new Promise((done) => setTimeout(done, 200));
    resolve();
    await Promise.all([sent, ticked]);
    await server.world.host.settled();
    expect(posts()).toHaveLength(2);
    expect(texts()).toEqual(["canary-answer"]);
  });

  /** In a server, where the line's and then its card's own message stay unknown. */
  const lostCard = async () => {
    server.gateway.next.push(null, "taken-and-gone");
    const { engine, message, delivery } = await mentioned();
    await soon(() => expect(server.gateway.next).toEqual([]));
    // The line is asked for and goes before the card comes.
    server.gateway.next.push(null, null, "taken-and-gone");
    const card = { as: "card", card: "card-1", text: "canary-answer" };
    expect(await server.send(engine, delivery, card)).toMatchObject({
      value: { outcome: "uncertain" },
    });
    expect(server.gateway.texts(message.id)).toEqual([LINES.ready(PERSON)]);
    return { engine, delivery, thread: message.id };
  };

  it("#4187: a card whose message nobody told of goes with the post", async () => {
    const { engine, delivery, thread } = await lostCard();
    await server.send(engine, delivery, { as: "card-gone", card: "card-1", posted: true });
    await server.send(engine, delivery, answer);
    expect(server.gateway.texts(thread)).toEqual(["canary-answer"]);
  });

  it("#4187: such a card says that no answer was posted, and a late post still takes it away", async () => {
    const { engine, delivery, thread } = await lostCard();
    await server.send(engine, delivery, { as: "card-gone", card: "card-1", posted: false });
    expect(server.gateway.texts(thread)).toEqual([LINES.noAnswer()]);
    server.gateway.forgets();
    server.world.pass(5 * MINUTE);
    await server.send(engine, delivery, answer);
    expect(server.gateway.texts(thread)).toEqual(["canary-answer"]);
  });

  const offer = { as: "offer", card: "offer-1", text: "canary-offer" };
  const settled = { as: "card-gone", card: "offer-1", text: "canary-settled" };
  const buttons = () => JSON.stringify([...server.gateway.shown.values()]);
  /** An offer of a new chat in the direct conversation, whose own message stays unknown. */
  const lostOffer = async () => {
    const { engine, delivery } = await direct(null);
    await server.world.host.settled();
    // The line goes first, and nobody hears what became of the offer.
    await server.send(engine, delivery, { as: "status", status: "done" });
    server.gateway.next.push("taken-and-gone");
    expect(await server.send(engine, delivery, offer)).toMatchObject({
      value: { outcome: "uncertain" },
    });
    expect(texts()).toEqual(["canary-offer"]);
    return { engine, delivery };
  };

  it("#4187: the service stops while Discord's answer to an offer of a new chat is on its way, and once it is settled elsewhere no offer stands there", async () => {
    const own = engineKey();
    const { engine, delivery, listener } = await direct(null, own);
    await server.world.host.settled();
    await server.send(engine, delivery, { as: "status", status: "done" });
    const { promise, resolve } = Promise.withResolvers<void>();
    server.gateway.next.push(promise);
    void server.send(engine, delivery, offer).catch(() => {});
    await soon(() => expect(texts()).toEqual(["canary-offer"]));
    expect(buttons()).toContain("new-chat offer-1");
    const before = server.opened.length;
    await server.world.restart();
    resolve();
    await soon(() => expect(server.opened.length).toBeGreaterThan(before));
    await server.ready(listener);
    const again = await server.world.engine({}, own);
    await soon(async () =>
      expect(await server.send(again, delivery, settled)).toMatchObject({
        value: { outcome: "posted" },
      }),
    );
    expect(texts()).toEqual(["canary-settled"]);
    expect(buttons()).not.toContain("new-chat");
  });

  it("#4187: an offer of a new chat whose message nobody told of stands no more once it is settled elsewhere", async () => {
    const { engine, delivery } = await lostOffer();
    const at = expect.any(Number);
    const asked = { nonce: expect.stringMatching(/^[A-Za-z0-9_-]{16}$/), at };
    // No word of it is kept.
    const unknown = { linkId: "link-1", thread: DIRECT, message: null, asked, at };
    expect(kept("offer:")).toEqual([unknown]);
    expect(await server.send(engine, delivery, settled)).toMatchObject({
      value: { outcome: "posted" },
    });
    expect(texts()).toEqual(["canary-settled"]);
    expect(buttons()).not.toContain("new-chat");
    expect([kept("offer:"), kept("untold:")]).toEqual([[], []]);
  });

  it("#4187: an offer of a new chat that nobody pressed is forgotten in the end", async () => {
    const { engine, delivery } = await direct(null);
    await server.world.host.settled();
    await server.send(engine, delivery, { as: "status", status: "done" });
    server.world.pass(10 * MINUTE);
    await server.send(engine, delivery, offer);
    await minute();
    // What came before the offer is gone first, so nothing else wakes the room when it is due.
    server.world.pass(KEEP_MS - 5 * MINUTE);
    await server.world.host.tick();
    expect(kept("offer:")).toHaveLength(1);
    server.world.pass(5 * MINUTE);
    await server.world.host.tick();
    expect(kept("offer:")).toEqual([]);
  });

  it("#4187: such an offer goes a minute later where Discord didn't answer as it was settled", async () => {
    const { engine, delivery } = await lostOffer();
    server.gateway.next.push("drop", "drop");
    await server.send(engine, delivery, settled);
    expect(texts()).toEqual(["canary-offer"]);
    expect(kept("offer:")).toEqual([]);
    await minute();
    expect(texts()).toEqual([]);
    expect(kept("untold:")).toEqual([]);
  });

  it("#4187: such a card is found by the alarm, and goes with a post long after", async () => {
    const { engine, delivery, thread } = await lostCard();
    await minute();
    server.gateway.forgets();
    for (let one = 0; one < 5; one += 1) await minute();
    expect(server.gateway.texts(thread)).toEqual([LINES.ready(PERSON)]);
    await server.send(engine, delivery, { as: "card-gone", card: "card-1", posted: true });
    await server.send(engine, delivery, answer);
    expect(server.gateway.texts(thread)).toEqual(["canary-answer"]);
  });

  it("#4187: a card sent again after its message was lost stands there once", async () => {
    const { engine, delivery, thread } = await lostCard();
    const card = { as: "card", card: "card-1", text: "canary-answer" };
    expect(await server.send(engine, delivery, card)).toMatchObject({
      value: { outcome: "posted" },
    });
    expect(server.gateway.texts(thread)).toEqual([LINES.ready(PERSON)]);
  });
});

it.each(["direct", "channel"] as const)(
  "#5897: a bare mention gets one prompt an hour and a file alone reaches the bot (%s)",
  async (where) => {
    const engine = await server.engine();
    await server.link(engine, where);
    const listener = server.listen();
    await server.ready(listener);
    const { gateway } = server;
    const channel = where === "direct" ? DIRECT : CHANNEL;
    const content = `  <@${ME}>  <@!${ME}>  `;
    const write = (attachments: object[] = []) =>
      gateway.happen(
        "MESSAGE_CREATE",
        where === "direct"
          ? server.direct(content, { attachments })
          : server.message({ content, attachments }),
      );
    const prompt = "Write your question after @Clawtrate.";
    const first = write();
    await soon(() => expect(gateway.texts(channel)).toEqual([prompt]));
    gateway.repeat(first);
    write([{ id: "711", filename: "notes.txt", size: 9, url: "https://example.com/notes.txt" }]);
    await soon(() => expect(listener.health()).toMatch(/heard=3 .*waiting=0/));
    await server.world.host.settled();
    expect(engine.deliveries).toEqual([]);
    expect(gateway.asked.filter(({ call }) => call.startsWith("POST"))).toMatchObject([
      { body: { content: prompt, components: [], allowed_mentions: { parse: [] } } },
    ]);
    server.world.pass(60 * MINUTE + 1);
    write();
    await soon(() => expect(gateway.texts(channel)).toEqual([prompt, prompt]));
    write([
      {
        id: "712",
        filename: "notes.txt",
        size: 9,
        url: "https://cdn.discordapp.com/attachments/1/2/notes.txt",
      },
    ]);
    expect(await engine.seen("event")).toMatchObject({
      kind: "message",
      text: "",
      files: [{ id: "712" }],
    });
    expect(engine.deliveries).toHaveLength(1);
  },
);

it("#5897: a prompt in a thread leaves its working line in place", async () => {
  const { engine, message } = await mentioned();
  const { gateway } = server;
  await soon(() => expect(gateway.texts(message.id)).toEqual([LINES.serverWorking()]));
  gateway.happen(
    "MESSAGE_CREATE",
    server.message({ channel_id: message.id, channel_type: 11, content: `<@${ME}>` }),
  );
  await soon(() =>
    expect(gateway.texts(message.id)).toEqual([LINES.serverWorking(), LINES.askQuestion()]),
  );
  expect(engine.deliveries).toHaveLength(1);
});

const denied = () => new Response("{}", { status: 403 });
const threadNotice =
  "Clawtrate can't write in threads here. Someone who runs this server can allow it.";

it.each(["line", "card", "parent"])(
  "#5897: a denied thread write gets one notice attempt in its parent, even after a restart (%s)",
  async (where) => {
    const own = engineKey();
    const engine = await server.world.engine({}, own);
    await server.link(engine, "channel");
    const listener = server.listen();
    await server.ready(listener);
    const { gateway, world } = server;
    const first = server.message();
    gateway.next.push(null, where === "card" ? new Response("{}", { status: 404 }) : denied());
    if (where === "parent") gateway.next.push(denied());
    gateway.happen("MESSAGE_CREATE", first);
    const delivery = await engine.seen("event");
    await world.host.settled();
    const notice = where === "parent" ? [] : [threadNotice];
    expect(gateway.texts(CHANNEL)).toEqual(where === "card" ? [] : notice);
    gateway.next.push(denied());
    const card = { as: "card", card: "card-1", text: "canary-answer" };
    expect(await server.send(engine, delivery, card)).toMatchObject({
      value: { outcome: "failed", why: "permission-missing" },
    });
    expect(gateway.next).toEqual([]);
    expect(gateway.texts(CHANNEL)).toEqual(notice);
    expect(gateway.texts(first.id)).toEqual([]);
    if (where !== "parent")
      expect(gateway.asked.at(-1)?.body).toMatchObject({
        content: threadNotice,
        components: [],
        allowed_mentions: { parse: [] },
      });
    const before = server.opened.length;
    await world.restart();
    await soon(() => expect(server.opened.length).toBeGreaterThan(before));
    await server.ready(listener);
    const again = await world.engine({}, own);
    gateway.next.push(denied());
    gateway.happen("MESSAGE_CREATE", server.message({ channel_id: first.id, channel_type: 11 }));
    await again.seen("event");
    await world.host.settled();
    expect(gateway.next).toEqual([]);
    expect(gateway.texts(CHANNEL)).toEqual(notice);
    expect(gateway.texts(first.id)).toEqual([]);
  },
);

it.each(["refused", "new chat"])(
  "#5897: a denied first line that would stay gets the same notice, once (%s)",
  async (how) => {
    const { gateway } = server;
    const refused = how === "refused";
    gateway.next.push(null, ...(refused ? [denied()] : []));
    const { engine, delivery, message } = await mentioned(() => (refused ? how : "duplicate"));
    await server.world.host.settled();
    if (!refused)
      for (let times = 0; times < 2; times += 1) {
        gateway.next.push(denied());
        const offer = { as: "offer", card: delivery.eventId, text: "canary-answer" };
        expect(await server.send(engine, delivery, offer)).toMatchObject({
          value: { outcome: "failed", why: "permission-missing" },
        });
      }
    expect(gateway.next).toEqual([]);
    expect(gateway.texts(CHANNEL)).toEqual([threadNotice]);
    expect(gateway.texts(message.id)).toEqual([]);
  },
);

it.each(["unknown", "existing", "missing", "edit", "answer"])(
  "#5897: only a denied line or card post in a thread the app opened gets a notice (%s)",
  async (which) => {
    const { gateway } = server;
    const opened =
      which === "existing"
        ? Response.json({ code: 160004 }, { status: 400 })
        : which === "unknown"
          ? "drop"
          : null;
    const write =
      which === "missing"
        ? new Response("{}", { status: 404 })
        : which === "edit" || which === "answer"
          ? null
          : denied();
    gateway.next.push(opened, write);
    const { engine, delivery } = await mentioned();
    await server.world.host.settled();
    if (which === "edit" || which === "answer") {
      gateway.next.push(denied());
      const as = which === "edit" ? "card" : "post";
      expect(
        await server.send(engine, delivery, { as, card: "card-1", text: "canary-answer" }),
      ).toMatchObject({ value: { outcome: "failed", why: "permission-missing" } });
    }
    expect(gateway.next).toEqual([]);
    expect(gateway.texts(CHANNEL)).toEqual([]);
  },
);

it("#5897: a forwarded file is named without keeping its address", async () => {
  const engine = await server.engine();
  await server.link(engine, "direct");
  await server.ready(server.listen());
  const file = {
    id: "710000000000000001",
    filename: "notes.txt",
    size: 7,
    url: "https://cdn.discordapp.com/attachments/1/2/notes.txt",
  };
  const forwarded = server.direct("", {
    message_reference: { type: 1, message_id: "1", channel_id: OTHER_CHANNEL },
    message_snapshots: [{ message: { content: "", attachments: [file] } }],
  });
  server.gateway.happen("MESSAGE_CREATE", forwarded);
  expect(await engine.seen("event")).toMatchObject({
    kind: "ask",
    own: false,
    files: [{ id: file.id, name: file.filename }],
  });
  await server.world.host.settled();
  expect(server.world.host.everything()).not.toContain(`file:${file.id}`);
});
