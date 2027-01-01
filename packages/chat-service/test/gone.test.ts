// A computer that goes while its bot works (#4187): the service keeps the ids of what is open,
// asks an engine that says nothing whether it is there, and tells the person once.
import type { ChatDelivery, ChatFromService } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AWAY_MS, BACK_MS, CLOSED } from "../src/engine-room.ts";
import { KEEP_MS, MINUTE } from "../src/room.ts";
import { LINES } from "../src/words.ts";
import { engineKey, type EngineKey, type StandInEngine } from "./stand-ins.ts";
import { ANA, createWorld, FACE, type World } from "./world.ts";

const AWAY = LINES.away(FACE.name);
const DONE = { as: "status", status: "done" };
const ANSWER = { as: "post", text: "the answer" };
const FAILED = { as: "status", status: "failed", why: "again" };

let world: World;
let own: EngineKey;
let asleep: boolean;
beforeEach(async () => {
  world = await createWorld();
  own = engineKey();
  asleep = false;
});
afterEach(() => world.close());

const start = (options: Parameters<World["engine"]>[0] = {}) =>
  world.engine({ asleep: () => asleep, ...options }, own);
const later = async (ms: number) => {
  world.pass(ms);
  await world.host.tick();
  await world.host.settled();
};
const leaves = async (engine: StandInEngine) => {
  engine.socket.terminate();
  await engine.closed;
  await new Promise((resolve) => setTimeout(resolve, 50));
  await world.host.settled();
};
const asks = async (engine: StandInEngine, text = "What's next?", more: object = {}) => {
  const message = world.direct(text, more);
  await world.post(world.event(message, { event_id: `Ev.question.${message.ts}` }));
  const delivery = await engine.seen("event", (one) => "text" in one && one.text === text);
  await world.host.settled();
  return delivery;
};
/** What the engine sends about one delivery. */
const send = (engine: StandInEngine, delivery: ChatDelivery, what: object, more: object = {}) =>
  engine.call({
    kind: "send",
    sendId: world.sendId(),
    linkId: delivery.linkId,
    threadId: delivery.threadId,
    eventId: delivery.eventId,
    at: world.now(),
    what,
    ...more,
  });
/** Every line of the service's own and of the bot's, and the ones that went. */
const texts = () =>
  world.slack.calls.flatMap(({ method, body }) =>
    method === "chat.delete" ? ["(gone)"] : body.text === undefined ? [] : [String(body.text)],
  );
const signs = () => world.slack.of("agents.sessions.setStatus").map(({ body }) => body.status);
const costs = () => ({ requests: world.host.requests(), written: world.host.rows().written });

describe("an engine that is gone while something runs", () => {
  it("#4187: after two minutes its person reads that once, in the place of the sign, however often it comes and goes", async () => {
    let engine = await start();
    await world.link(engine);
    const delivery = await asks(engine);
    expect(signs()).toEqual(["processing"]);
    await leaves(engine);
    await later(AWAY_MS - 5_000);
    expect(texts()).toEqual([]);
    // The room may rest, or start again, meanwhile.
    await world.restart();
    await later(5_000);
    expect(texts()).toEqual([AWAY]);
    expect(signs()).toEqual(["processing", "active"]);
    expect(world.slack.of("chat.postMessage").at(-1)!.body).toMatchObject({
      channel: "D0ANA",
      thread_ts: delivery.threadId,
    });
    await later(10 * MINUTE);
    engine = await start();
    await later(5 * MINUTE);
    await leaves(engine);
    await later(5 * MINUTE);
    expect(texts()).toEqual([AWAY]);
    engine = await start();
    await send(engine, delivery, ANSWER);
    await send(engine, delivery, DONE);
    expect(texts()).toEqual([AWAY, ANSWER.text, "(gone)"]);
  });

  it("#5721: a day later that line says that the computer wasn't back in time, once", async () => {
    const engine = await start();
    await world.link(engine);
    await asks(engine);
    await leaves(engine);
    await later(AWAY_MS);
    expect(texts()).toEqual([AWAY]);
    await later(KEEP_MS + MINUTE);
    const over = [AWAY, LINES.wasAway(FACE.name)];
    expect(texts()).toEqual(over);
    const [posted] = world.slack.of("chat.postMessage").slice(-1);
    expect(world.slack.of("chat.update").map(({ body }) => body)).toMatchObject([
      { channel: "D0ANA", ts: posted!.answer!.ts },
    ]);
    await later(KEEP_MS);
    expect(texts()).toEqual(over);
  });

  it("#4187: nothing is said of one that is back within two minutes, nor of what ended before it went", async () => {
    let engine = await start();
    await world.link(engine);
    const ended = await asks(engine, "one");
    await send(engine, ended, FAILED);
    const told = texts();
    await leaves(engine);
    await later(5 * MINUTE);
    expect(texts()).toEqual(told);
    engine = await start();
    await asks(engine, "two");
    await leaves(engine);
    await later(AWAY_MS - 5_000);
    engine = await start();
    await later(5 * MINUTE);
    expect(texts()).toEqual(told);
  });

  it("#4187: a computer that fell asleep closes no connection, so its engine is asked and its person reads it half a minute later", async () => {
    const engine = await start();
    await world.link(engine);
    await asks(engine);
    asleep = true;
    await later(AWAY_MS);
    expect(await engine.closed).toBe(CLOSED.silent);
    await later(BACK_MS - 5_000);
    expect(texts()).toEqual([]);
    await later(5_000);
    expect(texts()).toEqual([AWAY]);
  }, 20_000);

  it("#4187: nothing is said of one that didn't answer in time but is back within half a minute", async () => {
    let engine = await start();
    await world.link(engine);
    await asks(engine);
    asleep = true;
    await later(AWAY_MS);
    expect(await engine.closed).toBe(CLOSED.silent);
    asleep = false;
    await later(BACK_MS - 5_000);
    engine = await start();
    await later(5 * MINUTE);
    expect(texts()).toEqual([]);
  }, 20_000);

  it("#4187: only a card, or a word that it is over, ends the wait: not a part of the answer", async () => {
    const engine = await start();
    await world.link(engine);
    const [one, two, three] = [
      await asks(engine, "one"),
      await asks(engine, "two"),
      await asks(engine, "three"),
    ];
    await send(engine, one, { as: "status", status: "waiting" });
    await send(engine, two, { as: "status", status: "working" });
    await send(engine, two, ANSWER);
    await send(engine, three, { as: "card", card: "card-3", text: "the answer" });
    const before = texts().length;
    await leaves(engine);
    await later(AWAY_MS);
    expect(texts().slice(before)).toEqual([AWAY]);
    expect(world.slack.of("chat.postMessage").at(-1)!.body.thread_ts).toBe(two.threadId);
  });

  it("#4187: two questions in one thread get one line", async () => {
    const engine = await start();
    await world.link(engine);
    const { threadId } = await asks(engine, "one");
    await asks(engine, "two", { thread_ts: threadId });
    await leaves(engine);
    await later(AWAY_MS);
    expect(texts()).toEqual([AWAY]);
  });

  it("#4187: an 'Ask' is told of at its own address alone, and so is its unlinking", async () => {
    let engine = await start();
    await world.link(engine);
    const address = "https://hooks.slack.com/actions/T0/1/abc";
    await world.post(
      world.slackAction({
        type: "message_action",
        callback_id: "ask",
        trigger_id: "trigger-1",
        response_url: address,
        channel: { id: "C0ELSE" },
        message: { user: ANA, text: "this", ts: "1700000009.000200" },
      }),
    );
    await engine.seen("event");
    await world.host.settled();
    await leaves(engine);
    await later(AWAY_MS);
    engine = await start();
    expect(await engine.call({ kind: "end", linkId: "link-1" })).toMatchObject({ ok: true });
    await world.host.settled();
    const said = world.slack.of("respond").map((one) => [one.address, one.body.text]);
    expect(said).toEqual([
      [address, LINES.working(FACE.name)],
      [address, LINES.away(FACE.name)],
      [address, LINES.unlinked()],
    ]);
    expect(signs()).toEqual([]);
  });

  it("#4187: a new chat that its person began with a press is watched like a message", async () => {
    const engine = await start();
    await world.link(engine);
    const delivery = await asks(engine);
    await send(engine, delivery, { as: "offer", card: "offer-1", text: "Closed." });
    await send(engine, delivery, DONE);
    const press = (action_id: string, card: string) =>
      world.post(
        world.slackAction({
          type: "block_actions",
          channel: { id: "D0ANA" },
          response_url: "https://hooks.slack.com/actions/T0/2/press",
          container: { thread_ts: delivery.threadId },
          actions: [{ action_id, value: `link-1 ${card}`, action_ts: world.stamp() }],
        }),
      );
    // Post begins nothing.
    await press("post", "card-1");
    await engine.seen("event", (one) => one.kind === "press" && one.press === "post");
    await press("new-chat", "offer-1");
    await engine.seen("event", (one) => one.kind === "press" && one.press === "new-chat");
    await world.host.settled();
    await leaves(engine);
    expect(world.host.everything()).not.toContain(delivery.eventId);
    await later(AWAY_MS);
    expect(texts()).toEqual(["Closed.", AWAY]);
  });

  it("#5897: nothing is said of a typed new chat whose line came before the engine's word of it", async () => {
    const engine = await start({ got: () => null });
    await world.link(engine);
    await world.post(world.event(world.direct("new chat"), { event_id: "Ev.new-chat" }));
    const delivery = await engine.seen("event");
    const line = "New chat. What should Otto do?";
    // As after a cut: the engine says the line again by itself, and is then handed the message again.
    await send(engine, delivery, { as: "post", text: line });
    const { eventId, linkId } = delivery;
    engine.send({ t: "got", linkId, eventId, result: "duplicate" });
    await send(engine, delivery, { as: "post", text: "The next." }, { eventId: undefined });
    expect(world.host.running()).toEqual([]);
    await leaves(engine);
    await later(AWAY_MS);
    expect(texts()).toEqual([line, "The next."]);
  });

  it("#4187: a link that another engine took over leaves no line that promises an answer", async () => {
    const engine = await start();
    await world.link(engine);
    await asks(engine);
    await leaves(engine);
    await later(AWAY_MS);
    expect(texts()).toEqual([AWAY]);
    await world.link(await world.engine(), { linkId: "link-2" });
    await world.host.settled();
    expect(texts()).toEqual([AWAY, "(gone)"]);
    await later(5 * MINUTE);
    expect(texts()).toEqual([AWAY, "(gone)"]);
  });
});

describe("a question that waits for its computer", () => {
  const waits = async () => {
    await world.link(await start());
    await leaves(await start());
    await world.post(world.event(world.direct("What's next?")));
    await world.host.settled();
    expect(world.waiting()).toHaveLength(1);
  };

  it("#5721: another engine that takes the place over leaves nothing there that says it waits, and never has it", async () => {
    await waits();
    await later(20_000);
    expect(texts()).toEqual([LINES.held(FACE.name)]);
    const other = await world.engine();
    await world.link(other, { linkId: "link-2" });
    await world.host.settled();
    expect(world.waiting()).toEqual([]);
    expect(texts()).toEqual([LINES.held(FACE.name), "(gone)"]);
    expect((await start()).deliveries).toEqual([]);
    expect(other.deliveries).toEqual([]);
    await later(5 * MINUTE);
    expect(texts()).toHaveLength(2);
  });

  it("#5721: one that Slack hands over twice is held once and runs once", async () => {
    await world.link(await start());
    await leaves(await start());
    const event = world.event(world.direct("What's next?"));
    await world.post(event);
    await world.post(event);
    await world.host.settled();
    expect(world.waiting()).toHaveLength(1);
    const engine = await start();
    await world.post(event);
    await world.host.settled();
    expect(engine.deliveries).toHaveLength(1);
  });

  it("#5721: a deletion in someone else's conversation, or of another message, changes nothing", async () => {
    await waits();
    const deletes = async (channel: string, deleted_ts: string, user = ANA) => {
      const event = { type: "message", subtype: "message_deleted", channel_type: "im", channel };
      const previous_message = { user, ts: deleted_ts };
      await world.post(world.event({ ...event, deleted_ts, previous_message }));
      await world.host.settled();
    };
    const [{ threadId }] = world.waiting() as [{ threadId: string }];
    await deletes("D0EVE", threadId);
    await deletes("D0ANA", "1700000001.000100");
    await deletes("D0ANA", threadId, "U0BOT");
    expect(world.waiting()).toHaveLength(1);
    await deletes("D0ANA", threadId);
    expect(world.waiting()).toEqual([]);
  });

  it("#5721: one with replies that is deleted at Slack is over too", async () => {
    await waits();
    const [{ threadId: ts }] = world.waiting() as [{ threadId: string }];
    const event = { type: "message", subtype: "message_changed", channel_type: "im" };
    const message = { subtype: "tombstone", ts };
    const previous_message = { user: ANA, ts };
    await world.post(world.event({ ...event, channel: "D0ANA", message, previous_message }));
    await world.host.settled();
    expect(world.waiting()).toEqual([]);
    expect((await start()).deliveries).toEqual([]);
  });
});

describe("Stop while the engine is gone", () => {
  const stops = async (threadId: string) => {
    const stop = { type: "agent_session_stopped", channel: "D0ANA", user: ANA };
    await world.post(world.event({ ...stop, thread_ts: threadId }));
    await world.host.settled();
  };

  const stopped = ({ linkId, threadId }: ChatDelivery) => [{ linkId, threadId }];

  it.each(["gone", "asleep"])(
    "#4187: the engine hears of it as it signs in, until it has said something (%s)",
    async (how) => {
      let engine = await start();
      expect(engine.ready.stopped).toEqual([]);
      await world.link(engine);
      const delivery = await asks(engine);
      const other = await asks(engine, "another");
      if (how === "gone") await leaves(engine);
      else asleep = true;
      await stops(delivery.threadId);
      const line = LINES.unreachable(FACE.name);
      expect(texts()).toEqual([line]);
      // One that is asleep would say on this connection what it has before it reads of the Stop.
      if (how === "asleep") expect(await engine.closed).toBe(CLOSED.silent);
      await later(AWAY_MS);
      // The other one still waits for its answer.
      expect(texts()).toEqual([line, AWAY]);
      asleep = false;
      await world.restart();
      expect((await start()).ready.stopped).toEqual(stopped(delivery));
      engine = await start();
      expect(engine.ready.stopped).toEqual(stopped(delivery));
      const posted = { value: { outcome: "posted" } };
      expect(await send(engine, other, ANSWER)).toMatchObject(posted);
      expect((await start()).ready.stopped).toEqual([]);
    },
    20_000,
  );

  it("#4187: also of one whose run the service no longer knew, as it had started again", async () => {
    let engine = await start();
    await world.link(engine);
    const delivery = await asks(engine);
    await world.restart();
    engine = await start();
    await leaves(engine);
    await stops(delivery.threadId);
    expect((await start()).ready.stopped).toEqual(stopped(delivery));
  });

  it("#4187: a day later nothing of it is kept", async () => {
    const engine = await start();
    await world.link(engine);
    const delivery = await asks(engine);
    await leaves(engine);
    await stops(delivery.threadId);
    await later(KEEP_MS);
    await later(2 * MINUTE);
    expect((await start()).ready.stopped).toEqual([]);
  });
});

describe("what the watch costs", () => {
  it("#4187: an engine that is there is asked once in two minutes, and only while something runs", async () => {
    const engine = await start();
    await world.link(engine);
    // What was kept for the linking goes first.
    await later(11 * MINUTE);
    const delivery = await asks(engine);
    let before = costs();
    for (let i = 0; i < 5; i += 1) await later(AWAY_MS);
    const here = engine.frames.filter(({ t }: ChatFromService) => t === "here");
    expect(here).toHaveLength(5);
    let now = costs();
    expect(now.requests - before.requests).toBeCloseTo(5 * 1.05);
    expect(now.written - before.written).toBe(5);
    expect(texts()).toEqual([]);
    await send(engine, delivery, DONE);
    await world.host.settled();
    before = costs();
    for (let i = 0; i < 5; i += 1) await later(AWAY_MS);
    now = costs();
    expect(now).toEqual(before);
  });

  it("#4187: nobody is asked for ever about a run whose end never came", async () => {
    const engine = await start();
    await world.link(engine);
    await asks(engine);
    await later(KEEP_MS);
    await later(2 * MINUTE);
    const before = world.host.requests();
    for (let i = 0; i < 5; i += 1) await later(AWAY_MS);
    expect(world.host.requests()).toBe(before);
  });

  it("#4187: what is open is kept as ids alone, and only once its engine is gone", async () => {
    const engine = await start();
    await world.link(engine);
    const marker = "canary.question";
    const { eventId } = await asks(engine, `${marker} for the bot`);
    const open = () =>
      world.host
        .everything()
        .split("\n")
        .filter((row) => row.includes(`"away"`));
    expect(open()).toEqual([]);
    await leaves(engine);
    expect(open()).toHaveLength(1);
    expect(open()[0]).toContain(eventId);
    expect(world.host.everything()).not.toContain(marker);
    const again = await start();
    await again.seen("ready");
    expect(open()).toEqual([]);
  });
});
